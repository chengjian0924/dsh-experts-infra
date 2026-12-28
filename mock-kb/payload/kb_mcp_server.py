#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""njcb-kb 模拟知识库 MCP 桥接（kb-config 1.7.2 同形镜像）。

工具面——名称、描述、inputSchema、返回字段、分页与 hint 语义、错误文案、参数
优先级——逐字对齐内网真实插件 kb-config 1.7.2 的 payload/kb_mcp_server.py，
只把「星火 V1.1.3 适配服务的 HTTP 调用」换成本地 `data/njcb-kb` 目录的确定性
读取，用于真实知识库接入前跑通数字银行专家团的知识通道。

与真实版的有意差异只有四处（详见 mock-kb/docs/KB-CONFIG-MIRROR.md）：
  1) 零网络：http_request/call_authed 落到本地语料；token 由配置三要素确定性
     散列得到，只为复现「未配置 → 报错」与「配置变更 → 重载」的行为；
  2) 语料是脚本生成的假数据，kb_ask 的回答尾部固定标注模拟来源；
  3) 写侧工具（upload / import / delete）把状态写进 KB_MOCK_STATE_DIR，
     「先 upload 拿 filePath → import 轮询 docImportId → 可被检索到 → delete
     轮询 batchId」的往返语义与真实一致；
  4) 额外支持 `--cli <tool> --json '<args>'` 单次调用模式，供宿主设置页的
     「测试连接」「文件范围检索」按钮复用同一套实现（不额外起 MCP 会话）。

配置优先级与真实版一致：本次调用参数 > settings.json（前端表单）> 环境变量
（cordis.patch.yml 的 env）> 内置默认值。

启动（正常由 MCP 客户端拉起，不必手工跑）：
    python3 payload/kb_mcp_server.py
自检：
    python3 payload/kb_mcp_server.py --cli health
    KB_ENABLED=true python3 payload/kb_mcp_server.py --cli find_files --json '{"keyword":"2026-11"}'
"""

import calendar
import difflib
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import time
import uuid
from datetime import datetime
from urllib.parse import quote

SERVER_NAME = "spark-kbms-mock"
SERVER_VERSION = "1.1.0-mock"
SUPPORTED_PROTOCOLS = ("2024-11-05", "2025-03-26", "2025-06-18")
DEFAULT_PROTOCOL = "2024-11-05"

# 召回参数默认值（与真实版 1.6.0+ 完全一致）：本次调用 > 前端表单/环境变量 > 这里。
RECALL_SPECS = {
    "pageSize": {
        "env": "KB_PAGE_SIZE", "default": 20, "min": 1, "max": 100,
        "integer": True, "label": "每页显示检索结果的最大数量",
    },
    "embeddingTop": {
        "env": "KB_EMBEDDING_TOP", "default": 20, "min": 1, "max": 50,
        "integer": True, "label": "向量检索召回数量",
    },
    "esTop": {
        "env": "KB_ES_TOP", "default": 10, "min": 0, "max": 50,
        "integer": True, "label": "关键词检索召回数量",
    },
    "thresholdScore": {
        "env": "KB_THRESHOLD_SCORE", "default": 0.3, "min": 0.0, "max": 1.0,
        "integer": False, "label": "文档召回阈值",
    },
}
ASK_PARAMS = ("embeddingTop", "esTop", "thresholdScore")
SEARCH_PARAMS = ("pageSize", "embeddingTop", "esTop", "thresholdScore")

KEYWORD_OPERATORS = ("and", "or")
FIND_DEFAULTS = {"pageSize": 20, "limit": 50}
FIND_MAX_SPACES = 20
FIND_MAX_LIMIT = 200

# 上游格式枚举（kb_search.fileTypes / kb_query_knowledge.format 共用）
FILE_FORMATS = {
    1: "Word", 2: "Excel", 3: "PPT", 4: "PDF", 5: "TXT", 6: "HTML",
    7: "Markdown", 8: "图片", 9: "FAQ", 10: "OFD", 11: "视频", 12: "音频",
}
FORMAT_MARKDOWN = 7

# 模拟专有
SPACE_NAME = "数字银行管理部（模拟）"
DEPT_ROOT_NAME = "部门月报"
MACRO_FOLDER = "宏观战略"
PARSE_DELAY_SECONDS = 3.0          # 导入轮询：先「0 处理中」再「1 成功」
DELETE_DELAY_SECONDS = 1.0
MAX_UPLOAD_BYTES = 200 * 1024 * 1024
MOCK_NOTE = "（以上为本地模拟知识库检索结果，非行内真实数据）"
PART_MAX_CHARS = 900

# ---------------------------------------------------------------------------
# 配置
# ---------------------------------------------------------------------------

_SETTINGS_CACHE = {"key": None, "values": {}}


def _settings_path():
    explicit = os.environ.get("KB_SETTINGS_FILE")
    if explicit:
        return explicit
    # 默认与脚本同目录：宿主半把脚本同步到 $DSH_HOME/kb-mcp-mock/，
    # 设置页把表单写到同一个目录，两者天然一致。
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "settings.json")


def _settings_overlay():
    """读取前端表单写入的 settings.json；按 mtime_ns+size 缓存，变更即重载。"""
    path = _settings_path()
    try:
        stat = os.stat(path)
    except OSError:
        return {}
    key = (stat.st_mtime_ns, stat.st_size)
    if _SETTINGS_CACHE["key"] == key:
        return _SETTINGS_CACHE["values"]
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError) as exc:
        sys.stderr.write("[%s] 读取 settings.json 失败：%s\n" % (SERVER_NAME, exc))
        return _SETTINGS_CACHE["values"] or {}
    values = {}
    if isinstance(data, dict):
        for name, value in data.items():
            if isinstance(value, bool):
                # 只有总开关用布尔；其它键的布尔值仍按历史行为忽略。
                if name == "KB_ENABLED":
                    values[str(name)] = "true" if value else "false"
                continue
            if isinstance(value, list):
                # 列表字段（KB_LIB_IDS / KB_CATEGORY_IDS）统一序列化成 JSON 文本；
                # 空列表也要保留，表示用户明确清空了默认范围（优先于 env）。
                items = [str(item).strip() for item in value
                         if isinstance(item, (str, int, float)) and not isinstance(item, bool)]
                values[str(name)] = json.dumps([item for item in items if item], ensure_ascii=False)
                continue
            if isinstance(value, (str, int, float)) and not isinstance(value, bool):
                text = str(value).strip()
                if text:
                    values[str(name)] = text
    _SETTINGS_CACHE["key"] = key
    _SETTINGS_CACHE["values"] = values
    return values


def _env(name, default=""):
    """优先级：settings.json（前端表单）> 环境变量（cordis.patch.yml env）> 默认值。"""
    value = _settings_overlay().get(name)
    if value is None or value == "":
        value = os.environ.get(name)
    return default if value is None or value == "" else value


_TRUTHY = ("true", "1", "yes", "on", "enabled")


def _enabled():
    """总开关：settings.json 的 KB_ENABLED 优先，其次环境变量；缺省视为关闭。"""
    raw = _env("KB_ENABLED", "").strip().lower()
    return raw in _TRUTHY


def _dedupe_ids(items, limit=50):
    """ID 列表去空、去重、保序，最多保留 limit 个。"""
    result = []
    for item in items:
        text = str(item).strip()
        if not text or text in result:
            continue
        result.append(text)
        if len(result) >= limit:
            break
    return result


def _env_list(name):
    """读取 ID 列表配置：JSON 数组 / JSON 数组字符串 / 逗号（含中文标点）分隔串。"""
    raw = _env(name, "").strip()
    if not raw:
        return []
    if raw.startswith("["):
        try:
            data = json.loads(raw)
        except ValueError:
            data = None
        if isinstance(data, list):
            return _dedupe_ids(data)
    return _dedupe_ids(re.split(r"[\s,，;；、]+", raw))


def _normalize_key(text):
    """规范化公钥文本：去 BOM/首尾空白，把字面 \\n 还原成换行。"""
    if not text:
        return ""
    text = str(text).lstrip("﻿").replace("\r\n", "\n").strip()
    if "\\n" in text and "\n" not in text:
        text = text.replace("\\n", "\n")
    return text.strip()


def _public_key():
    """公钥优先级：前端表单（KB_PUBLIC_KEY）> 公钥文件（KB_PUBLIC_KEY_FILE）> 空。"""
    inline = _normalize_key(_env("KB_PUBLIC_KEY"))
    if inline:
        return inline
    path = _env("KB_PUBLIC_KEY_FILE")
    if not path:
        return ""
    try:
        with open(path, "r", encoding="utf-8") as handle:
            content = _normalize_key(handle.read())
    except OSError as exc:
        sys.stderr.write("[%s] 读取公钥文件失败 %s: %s\n" % (SERVER_NAME, path, exc))
        return ""
    if not content:
        sys.stderr.write("[%s] 公钥文件为空：%s\n" % (SERVER_NAME, path))
    return content


class KbError(Exception):
    """知识库调用失败（配置缺失、路径非法、业务 success=false 或参数问题）。"""


def base_url():
    """真实版用它拼上游；模拟版只在健康检查与预览链接里回显，不发请求。"""
    return _env("KB_BASE_URL", "http://127.0.0.1:8082").rstrip("/")


def http_timeout():
    try:
        return float(_env("KB_HTTP_TIMEOUT", "120"))
    except ValueError:
        return 120.0


def get_token(force=False):
    """模拟 token：三要素齐全才给，用来复现真实版的「没配就报」门槛。"""
    app_code = _env("KB_APP_CODE").strip()
    login_name = _env("KB_LOGIN_NAME").strip()
    public_key = _public_key()
    missing = []
    if not app_code:
        missing.append("KB_APP_CODE")
    if not login_name:
        missing.append("KB_LOGIN_NAME")
    if not public_key:
        missing.append("KB_PUBLIC_KEY（或 KB_PUBLIC_KEY_FILE）")
    if missing:
        raise KbError("缺少登录要素：%s；请在「设置 → 知识库配置（模拟）」填写，"
                      "或在 cordis.patch.yml 的 env 中提供" % "、".join(missing))
    seed = "|".join([app_code, login_name, public_key[:64]])
    return "mock-token-" + hashlib.sha1(seed.encode("utf-8")).hexdigest()[:24]


# ---------------------------------------------------------------------------
# 参数辅助（与真实版逐字同语义）
# ---------------------------------------------------------------------------

def _pick(args, *names):
    """只把调用方实际传入的可选字段放进结果。"""
    return {name: args[name] for name in names if name in args and args[name] is not None}


def _as_list(value):
    """数组字段对单值宽容：传字符串按一个元素处理。

    上游 `docId`（单数字段名）收的是 ID 列表，模型很容易传成裸字符串；若按字符串
    直接 set() 会变成字符集合，过滤后静默返回空结果——比报错更难查。真实网关按值
    过滤，单值同样命中，所以这里归一是贴合行为，不是放宽契约。
    """
    if value is None or value == "":
        return []
    return [value] if isinstance(value, str) else list(value)


def _require(args, name):
    value = args.get(name)
    if value is None or value == "":
        raise KbError("缺少必填参数 %s" % name)
    return value


def _coerce_recall(name, raw):
    """把召回参数转成数字并校验范围；非法值给出可读的错误。"""
    spec = RECALL_SPECS[name]
    try:
        value = float(raw)
    except (TypeError, ValueError):
        raise KbError("参数 %s 必须是数字（%s），收到：%r" % (name, spec["label"], raw))
    if value != value:  # NaN
        raise KbError("参数 %s 必须是数字（%s），收到：%r" % (name, spec["label"], raw))
    if spec["integer"]:
        if value != int(value):
            raise KbError("参数 %s 必须是整数（%s），收到：%r" % (name, spec["label"], raw))
        value = int(value)
    if value < spec["min"] or value > spec["max"]:
        raise KbError("参数 %s 超出范围 %g~%g（%s），收到：%r"
                      % (name, spec["min"], spec["max"], spec["label"], raw))
    return value


def recall_param(name, args):
    """解析一个召回参数：本次调用 > 前端表单/环境变量 > 内置默认值。"""
    if name in args and args[name] is not None and args[name] != "":
        return _coerce_recall(name, args[name])
    configured = _env(RECALL_SPECS[name]["env"], "")
    if configured != "":
        try:
            return _coerce_recall(name, configured)
        except KbError as exc:
            sys.stderr.write("[%s] 前端配置无效，改用默认值：%s\n" % (SERVER_NAME, exc))
    return RECALL_SPECS[name]["default"]


def apply_recall_defaults(picked, args, names):
    """补上调用方没传的召回参数，并校验显式传入的值。"""
    for name in names:
        if picked.get(name) is None or picked.get(name) == "":
            picked[name] = recall_param(name, args)
        else:
            picked[name] = _coerce_recall(name, picked[name])


def keyword_operator(args):
    """多关键词逻辑：本次调用 > 前端表单/环境变量；空串表示不传。"""
    raw = args.get("keywordOperator")
    source = "参数 keywordOperator"
    if raw is None or raw == "":
        raw = _env("KB_KEYWORD_OPERATOR", "")
        source = "前端配置 KB_KEYWORD_OPERATOR"
    text = str(raw).strip().lower()
    if not text:
        return ""
    if text not in KEYWORD_OPERATORS:
        raise KbError("%s 只能是 and 或 or，收到：%r" % (source, raw))
    return text


def _int_arg(args, name, default, lo=None, hi=None):
    try:
        value = int(args.get(name) if args.get(name) not in (None, "") else default)
    except (TypeError, ValueError):
        value = default
    if lo is not None:
        value = max(lo, value)
    if hi is not None:
        value = min(hi, value)
    return value


# ---------------------------------------------------------------------------
# 参数校验（模拟件对真实 kb-config 1.7.2 的有意加强，见 docs/KB-CONFIG-MIRROR.md §7）
# ---------------------------------------------------------------------------

_TRUE_WORDS = ("true", "1", "yes", "on", "y", "是")
_FALSE_WORDS = ("false", "0", "no", "off", "n", "否")


def _bool_arg(name, raw):
    """布尔参数按值归一，不按「有没有值」归一。

    真实版对 extract 一类参数直接 bool(参数值)：字符串 "false" 被认成真、显式 null
    被认成假，模型写的意图与上游收到的恰好相反。这里认常见等价写法，认不了就报错——
    布尔值猜错不留痕迹，只会让结论静默变向。
    """
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)):
        if raw in (0, 1):
            return bool(raw)
    elif isinstance(raw, str):
        text = raw.strip().lower()
        if text in _TRUE_WORDS:
            return True
        if text in _FALSE_WORDS:
            return False
    raise KbError("参数 %s 需要布尔值（true/false，也接受 1/0、yes/no、是/否），收到：%r" % (name, raw))


def _coerce_value(name, raw, spec):
    """按 inputSchema 声明的类型归一单个参数值：等价写法宽容，认不了就报错。

    真实版除召回数量（embeddingTop/esTop/qaTop/thresholdScore）外一律原样透传，
    "1700000000000" 这类字符串时间戳、裸单值数组都带着错误类型打到上游。
    """
    kind = spec.get("type")
    if kind == "boolean":
        return _bool_arg(name, raw)
    if kind in ("integer", "number"):
        wanted = "整数" if kind == "integer" else "数字"
        if isinstance(raw, bool):
            raise KbError("参数 %s 需要%s，收到布尔值 %r" % (name, wanted, raw))
        if isinstance(raw, (int, float)):
            value = raw
        else:
            try:
                value = float(str(raw).strip())
            except (TypeError, ValueError):
                raise KbError("参数 %s 需要%s，收到：%r" % (name, wanted, raw))
        if kind == "integer" and value != int(value):
            raise KbError("参数 %s 需要整数，收到：%r" % (name, raw))
        return int(value) if kind == "integer" else value
    if kind == "array":
        if isinstance(raw, (list, tuple)):
            return list(raw)
        if isinstance(raw, dict):
            return [raw]  # 单条对象（如 spaces）与单元素数组等效
        if isinstance(raw, str) and not raw.strip():
            return []
        return [raw]  # 单值宽容：docId:"d1" 与 docId:["d1"] 等效（见 docs/DETAIL.md §2）
    if kind == "object":
        if isinstance(raw, dict):
            return raw
        raise KbError("参数 %s 需要对象，收到：%r" % (name, raw))
    enum = spec.get("enum")
    if isinstance(enum, list) and isinstance(raw, str) and raw.strip():
        # 空串不参与枚举校验：本桥约定「留空不传」（见 keywordOperator 描述）
        if raw in enum:
            return raw
        folded = raw.strip().lower()
        if folded in enum:
            return folded  # 大小写宽容：真实版 keyword_operator() 会 .lower()
        raise KbError("参数 %s 只能是 %s，收到：%r" % (name, " / ".join(map(str, enum)), raw))
    if kind == "string" and isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return str(raw)  # 数字形态的 id 仍按字符串送（真实版上游如此）
    return raw


def validate_arguments(name, args):
    """按该工具 inputSchema 校验并归一参数；未知参数名报错，不静默丢弃。

    真实 kb-config 1.7.2 的 handler 只读自己点名的字段，声明里的
    additionalProperties:false 没有任何执行者：把 kb_search 的 docId 写成 docIds，
    调用会退回「全库检索」并正常返回一批切片——模型以为范围已限定，据此给出的
    「本份月报的结论」实际来自全库。字段名近似不等于有效，猜出来的范围比报错危险。
    """
    schema = TOOL_SCHEMAS.get(name)
    if schema is None or not isinstance(args, dict):
        return args
    props = schema.get("properties") or {}
    unknown = [key for key in args if key not in props]
    if unknown:
        hints = []
        for key in unknown:
            near = difflib.get_close_matches(key, list(props), 1, 0.4)
            hints.append("%s%s" % (key, "（可用参数里最接近的是 %s）" % near[0] if near else ""))
        raise KbError("工具 %s 不接受参数：%s。该工具的参数：%s"
                      % (name, "、".join(hints), "、".join(props) or "（无参数）"))
    out = {}
    for key, value in args.items():
        if value is None:  # 显式 null 视作未传（走默认值）；空数组是有效值（＝显式不限定）
            continue
        out[key] = _coerce_value(key, value, props[key])
    for key in schema.get("required") or ():
        if key not in out:
            raise KbError("缺少必填参数 %s" % key)
    return out


# ---------------------------------------------------------------------------
# 本地语料（替代上游 HTTP）
# ---------------------------------------------------------------------------

_CJK = re.compile(r"[\u4e00-\u9fff]")
# 分词只切空白与中文标点：保留 2026-11 这类期间串的整体性（与真实 ES 分词行为接近）
_TERM_SPLIT = re.compile(r"[\s,，。、；;：:！!？?（）()【】\[\]/\\|「」『』\"'`~^*#>+—–]+")
_CORPUS = {"key": None, "spaces": None, "categories": None, "docs": None}


def _sid(kind, text):
    """确定性 ID：真实库是雪花 ID，模拟库用 sha1 前缀，形状同为不透明字符串。"""
    digest = hashlib.sha1(("njcb-kb-mock:" + kind + ":" + text).encode("utf-8")).hexdigest()
    return kind + "-" + digest[:12]


# 安装态侧车：lib/index.js 把桥接脚本复制到 $DSH_HOME/kb-mcp-mock/ 时同批写 mock.json，
# 记录语料与状态目录的绝对位置。这样无论是仓库内直接跑、还是被复制到 DSH_HOME 后跑，
# 解释器都能找到同一份数据，不依赖插件的安装方式（link / npm / 手工拷贝）。
def _sidecar():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mock.json")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


_SIDECAR = {"key": None, "values": None}


def sidecar():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mock.json")
    try:
        stamp = os.stat(path)
        key = (stamp.st_mtime_ns, stamp.st_size)
    except OSError:
        return {}
    if _SIDECAR["key"] != key:
        _SIDECAR["key"] = key
        _SIDECAR["values"] = _sidecar()
    return _SIDECAR["values"] or {}


def data_dir():
    """语料目录优先级：表单/env 的 KB_MOCK_DATA_DIR > 侧车 > 脚本包内默认。"""
    root = _env("KB_MOCK_DATA_DIR") or sidecar().get("dataDir") or os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "njcb-kb")
    return os.path.abspath(os.path.expanduser(str(root)))


def state_dir():
    """写侧状态目录：默认落在脚本旁边（安装态即 $DSH_HOME/kb-mcp-mock/state），
    绝不写回仓库数据目录，避免模拟语料被导入/删除操作污染。
    开发态没有侧车时落临时目录，同样的理由——导入状态是演练用的，不该进版本库。"""
    root = (_env("KB_MOCK_STATE_DIR") or sidecar().get("stateDir")
            or os.path.join(tempfile.gettempdir(), "njcb-kb-mock", "state"))
    return os.path.abspath(os.path.expanduser(str(root)))


def _state_path():
    return os.path.join(state_dir(), "state.json")


def _load_state():
    try:
        with open(_state_path(), "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    for key in ("uploads", "batches", "deletions", "docs"):
        if not isinstance(data.get(key), (dict, list)):
            data[key] = {} if key in ("uploads", "batches", "docs") else []
    if isinstance(data["docs"], list):
        data["docs"] = {item.get("id"): item for item in data["docs"] if isinstance(item, dict)}
    return data


def _save_state(state):
    directory = state_dir()
    try:
        os.makedirs(directory, exist_ok=True)
        docs = state.get("docs")
        state = dict(state)
        state["docs"] = list(docs.values()) if isinstance(docs, dict) else docs
        tmp = os.path.join(directory, ".state-%s.json" % uuid.uuid4().hex[:8])
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(state, handle, ensure_ascii=False, indent=1, sort_keys=True)
        os.replace(tmp, _state_path())
    except OSError as exc:
        raise KbError("模拟知识库状态目录不可写：%s（%s）" % (directory, exc))


def _ts_ms(text):
    """把「2026-12-25 10:00」/「2026-12-25」转成毫秒时间戳（本地时区）。"""
    if not text:
        return None
    match = re.search(r"(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?", str(text))
    if not match:
        return None
    year, month, day, hour, minute = match.groups()
    try:
        stamp = datetime(int(year), int(month), int(day),
                         int(hour or 0), int(minute or 0)).timestamp()
    except ValueError:
        return None
    return int(stamp * 1000)


def _month_bounds(period):
    """「2026-11」→（当月 1 日, 当月最后一日）的 ISO 日期串，用作知识有效期。"""
    match = re.match(r"(\d{4})-(\d{2})$", str(period or ""))
    if not match:
        return "", ""
    year, month = int(match.group(1)), int(match.group(2))
    if not 1 <= month <= 12:
        return "", ""
    return "%d-%02d-01" % (year, month), "%d-%02d-%02d" % (
        year, month, calendar.monthrange(year, month)[1])


def split_parts(doc_id, text):
    """把整篇 md 切成 part（真实上游由解析器切片，这里按标题与长度确定性切分）。"""
    lines = str(text or "").replace("\r\n", "\n").split("\n")
    parts, buf = [], []
    holder = {"section": "标题与基本信息", "chars": 0}

    def flush():
        if not buf:
            return
        chunk = "\n".join(buf).strip()
        del buf[:]
        holder["chars"] = 0
        if chunk:
            parts.append({"partId": "%s-p%02d" % (doc_id, len(parts)),
                          "seq": len(parts), "section": holder["section"], "text": chunk})

    for line in lines:
        if line.startswith("## "):
            flush()
            holder["section"] = line[3:].strip()
        elif line.startswith("# "):
            flush()
            holder["section"] = "标题与基本信息"
        if holder["chars"] + len(line) > PART_MAX_CHARS and buf:
            flush()
        buf.append(line)
        holder["chars"] += len(line) + 1
    flush()
    if not parts:
        parts = [{"partId": doc_id + "-p00", "seq": 0, "section": "正文", "text": "（空文档）"}]
    for part in parts:
        part["content"] = part["text"]
        part["lower"] = part["text"].lower()
    return parts


def _doc_from_markdown(folder, category_id, category_name, space_id, name, path, stat):
    title = name[:-3] if name.lower().endswith(".md") else name
    try:
        with open(path, "r", encoding="utf-8") as handle:
            text = handle.read()
    except (OSError, UnicodeDecodeError) as exc:
        sys.stderr.write("[%s] 跳过不可读文件 %s: %s\n" % (SERVER_NAME, path, exc))
        return None
    doc_id = _sid("doc", folder + "/" + name)
    period = ""
    match = re.search(r"统计周期：\s*(\d{4}-\d{2})", text)
    if match:
        period = match.group(1)
    else:
        match = re.search(r"(\d{4})\s*年", title)
        if match:
            period = match.group(1)
    stamp = re.search(r"上传时间：\s*([0-9]{4}-[0-9]{2}-[0-9]{2}[ T0-9:]*)", text)
    upload = _ts_ms(stamp.group(1)) if stamp else int(stat.st_mtime * 1000)
    if upload is None:
        upload = int(stat.st_mtime * 1000)
    labels = ["部门:" + folder] + (["期:" + period] if period else [])
    start, end = _month_bounds(period if re.match(r"^\d{4}-\d{2}$", period or "") else "")
    return {
        "id": doc_id,
        "title": title,
        "folder": folder,
        "format": FORMAT_MARKDOWN,
        "formatName": FILE_FORMATS[FORMAT_MARKDOWN],
        "spaceId": space_id,
        "docqaId": LIB_ID,
        "categoryId": category_id,
        "categoryName": category_name,
        "authorId": _sid("user", folder),
        "authorName": folder,
        "deliverTime": upload,
        "startTime": start,
        "endTime": end,
        "knowledgeStatus": 2,
        "effectStatus": [1],
        "labels": labels,
        "tagIds": [_sid("tag", label) for label in labels],
        "period": period,
        "size": stat.st_size,
        "path": path,
        "mtime": stat.st_mtime,
        "parts": split_parts(doc_id, text),
    }


SPACE_ID = _sid("space", SPACE_NAME)
LIB_ID = _sid("lib", SPACE_NAME + ":docqa")


def build_corpus():
    """扫描数据目录 → 空间 / 分类树 / 条目（含切片），叠加写侧状态里的导入与删除。"""
    root = data_dir()
    if not os.path.isdir(root):
        raise KbError("模拟知识库数据目录不存在：%s（用 KB_MOCK_DATA_DIR 指定）" % root)

    folders, newest, total = [], 0, 0
    for entry in sorted(os.listdir(root)):
        path = os.path.join(root, entry)
        if not os.path.isdir(path) or entry.startswith((".", "_")):
            continue
        names = [n for n in sorted(os.listdir(path)) if n.lower().endswith(".md")]
        if not names:
            continue
        stamp = 0
        for name in names:
            try:
                stamp = max(stamp, os.stat(os.path.join(path, name)).st_mtime_ns)
            except OSError:
                continue
        folders.append((entry, path, names))
        total += len(names)
        newest = max(newest, stamp)

    state = _load_state()
    key = (root, len(folders), total, newest, len(state["docs"]), len(state["deletions"]))
    if _CORPUS["key"] == key:
        return _CORPUS

    deleted = set(str(item) for item in state["deletions"])
    dept_root = {"id": _sid("cat", DEPT_ROOT_NAME), "name": DEPT_ROOT_NAME,
                 "parentId": "0", "children": []}
    categories = [dept_root]
    docs = []

    for folder, path, names in folders:
        if folder == MACRO_FOLDER:
            node = {"id": _sid("cat", "root:" + folder), "name": folder,
                    "parentId": "0", "children": []}
            categories.append(node)
            category_id, category_name = node["id"], folder
        else:
            node = {"id": _sid("cat", folder), "name": folder,
                    "parentId": dept_root["id"], "children": []}
            dept_root["children"].append(node)
            category_id, category_name = node["id"], folder
        for name in names:
            try:
                stat = os.stat(os.path.join(path, name))
            except OSError:
                continue
            doc = _doc_from_markdown(folder, category_id, category_name, SPACE_ID,
                                     name, os.path.join(path, name), stat)
            if doc:
                docs.append(doc)

    for doc_id, doc in state["docs"].items():
        if doc_id in deleted:
            continue
        clone = dict(doc)
        clone["parts"] = split_parts(doc_id, clone.get("content") or "")
        clone.pop("content", None)
        docs.append(clone)

    docs = [doc for doc in docs if doc["id"] not in deleted]
    docs.sort(key=lambda doc: (doc["folder"], doc["title"]))
    _CORPUS["key"] = key
    _CORPUS["categories"] = categories
    _CORPUS["docs"] = docs
    _CORPUS["spaces"] = [{"spaceId": SPACE_ID, "docqaId": LIB_ID, "name": SPACE_NAME,
                          "categoryTree": categories}]
    return _CORPUS


def corpus():
    return build_corpus()


# ---------------------------------------------------------------------------
# 检索（模拟向量/关键词召回：命中度确定、可复算）
# ---------------------------------------------------------------------------

def terms_of(query):
    """关键词拆分：空格/标点分词，中文长词另备二元组兜底。"""
    terms = []
    for raw in _TERM_SPLIT.split(str(query or "")):
        term = raw.strip()
        if term and term not in terms:
            terms.append(term)
    return terms[:12]


def term_hit(term, low):
    """返回 (是否命中, 命中强度, 是否精确子串)。"""
    needle = term.lower()
    if not needle:
        return False, 0.0, False
    count = low.count(needle)
    if count:
        return True, 1.0 + min(count, 5) * 0.15, True
    if _CJK.search(needle) and len(needle) >= 3:
        grams = [needle[i:i + 2] for i in range(len(needle) - 1)]
        matched = sum(1 for gram in grams if gram in low)
        if matched >= max(2, int(math.ceil(len(grams) * 0.6))):
            return True, 0.45 + 0.45 * matched / len(grams), False
    return False, 0.0, False


def scope_docs(store, space_ids=None, category_ids=None, doc_ids=None, lib_ids=None,
               file_types=None, start_time=None, end_time=None, tags=None, labels=None):
    """按检索范围过滤条目（与真实版的 spaces/categoryIds/docId/labels 过滤同位）。"""
    out = []
    space_ids = set(_as_list(space_ids))
    category_ids = set(_as_list(category_ids))
    doc_ids = set(_as_list(doc_ids))
    lib_ids = set(_as_list(lib_ids))
    file_types = set(_as_list(file_types))
    tags = set(_as_list(tags))
    labels = set(_as_list(labels))
    for doc in store["docs"]:
        if space_ids and doc["spaceId"] not in space_ids:
            continue
        if lib_ids and doc.get("docqaId") not in lib_ids:
            continue
        if category_ids and doc["categoryId"] not in category_ids:
            continue
        if doc_ids and doc["id"] not in doc_ids:
            continue
        if file_types and doc["format"] not in file_types:
            continue
        if start_time and (doc.get("deliverTime") or 0) < int(start_time):
            continue
        if end_time and (doc.get("deliverTime") or 0) > int(end_time):
            continue
        if tags and not (tags & set(doc.get("tagIds") or [])):
            continue
        if labels and not (labels & set(doc.get("labels") or [])):
            continue
        out.append(doc)
    return out


def rank(docs, terms, operator):
    """对 part 打分：and 要求全部命中，or 任一命中；分数归一到 0~1 供阈值过滤。"""
    if not terms:
        return []
    scored = []
    for doc in docs:
        per_doc = []
        for part in doc["parts"]:
            hits, exact, strength = 0, 0, 0.0
            for term in terms:
                ok, value, is_exact = term_hit(term, part["lower"])
                if ok:
                    hits += 1
                    strength += value * max(len(term), 1)
                    exact += 1 if is_exact else 0
            if hits == 0:
                continue
            if operator == "and" and hits < len(terms):
                continue
            per_doc.append((strength, part, hits, exact))
        per_doc.sort(key=lambda item: (-item[0], item[1]["seq"]))
        scored.extend([(strength, doc, part, hits, exact)
                       for strength, part, hits, exact in per_doc[:3]])
    scored.sort(key=lambda item: (-item[0], item[1]["id"], item[2]["seq"]))
    top = scored[0][0] if scored else 1.0
    result = []
    for strength, doc, part, hits, exact in scored:
        result.append({
            "doc": doc, "part": part, "terms": hits, "exact": exact,
            "score": round(strength / top, 6) if top else 0.0,
        })
    return result


def part_record(hit, index):
    """把命中 part 组装成 kb_search 的 records 元素（真实上游字段名以 docPartItem 为前缀）。"""
    doc = hit["doc"]
    part = hit["part"]
    return {
        "knowledgeId": doc["id"],
        "docId": doc["id"],
        "docTitle": doc["title"],
        "title": doc["title"],
        "partId": part["partId"],
        "partIndex": part["seq"],
        "partContent": part["text"],
        "content": part["text"],
        "sectionName": part["section"],
        "score": hit["score"],
        "format": doc["format"],
        "formatName": doc.get("formatName"),
        "spaceId": doc["spaceId"],
        "categoryId": doc["categoryId"],
        "categoryName": doc.get("categoryName"),
        "docqaId": doc.get("docqaId"),
        "deliverTime": doc.get("deliverTime"),
        "authorName": doc.get("authorName"),
        "labels": doc.get("labels") or [],
        "rank": index + 1,
        "mock": True,
    }


def _ipage(records, total, page_size, page_num):
    size = max(1, int(page_size or 1))
    pages = int(math.ceil(total / size)) if total else 0
    return {"records": records, "total": total, "size": size,
            "current": max(1, int(page_num or 1)), "pages": pages}


# ---------------------------------------------------------------------------
# 工具实现
# ---------------------------------------------------------------------------

def tool_health(args):
    store = corpus()
    parts = sum(len(doc["parts"]) for doc in store["docs"])
    return {
        "status": "UP",
        "server": SERVER_NAME,
        "version": SERVER_VERSION,
        "baseurl": base_url(),
        "transport": "local-directory",
        "mock": {
            "dataDir": data_dir(),
            "stateDir": state_dir(),
            "spaces": len(store["spaces"]),
            "categories": len(store["categories"]),
            "docs": len(store["docs"]),
            "parts": parts,
            "enabled": _enabled(),
        },
    }


def tool_list_spaces(args):
    get_token()
    count = _int_arg(args, "count", 500, lo=1, hi=100000)
    return corpus()["spaces"][:count]


def tool_ask(args):
    content = _require(args, "content")
    login_name = args.get("loginName") or _env("KB_LOGIN_NAME")
    user_id = args.get("userId") or _env("KB_USER_ID")
    model = args.get("model") or _env("KB_MODEL")
    if not login_name:
        raise KbError("缺少 loginName（参数或 KB_LOGIN_NAME 配置）")
    if not user_id:
        raise KbError("缺少 userId（参数或 KB_USER_ID 配置）")
    if not model:
        raise KbError("缺少 model（参数或 KB_MODEL 配置，取值由 V1.1.3 环境决定）")
    extract = args.get("extract", True)
    get_token()

    store = corpus()
    picked = _pick(args, "libIds", "categoryIds", "docIds", "labels")
    if "docIds" not in picked:
        default_docs = _env_list("KB_DOC_IDS")
        if default_docs:
            picked["docIds"] = default_docs
    if "libIds" not in picked:
        default_libs = _env_list("KB_LIB_IDS")
        if default_libs:
            picked["libIds"] = default_libs
    if "categoryIds" not in picked:
        default_categories = _env_list("KB_CATEGORY_IDS")
        if default_categories:
            picked["categoryIds"] = default_categories
    for name in ("libIds", "categoryIds", "docIds"):
        if picked.get(name) == []:
            picked.pop(name, None)
    recall = {}
    apply_recall_defaults(recall, args, ASK_PARAMS)

    docs = scope_docs(store, lib_ids=picked.get("libIds"), category_ids=picked.get("categoryIds"),
                      doc_ids=picked.get("docIds"), labels=picked.get("labels"))
    operator = keyword_operator(args) or "and"
    ranked = [hit for hit in rank(docs, terms_of(content), operator)
              if hit["score"] >= recall["thresholdScore"]]
    if not ranked:
        ranked = [hit for hit in rank(docs, terms_of(content), "or")
                  if hit["score"] >= recall["thresholdScore"]]
    ranked = ranked[:max(1, int(recall["embeddingTop"]))]

    frames = _ask_frames(content, model, ranked, recall, picked)
    if not extract:
        return {"frames": frames}
    final = frames[-1]
    result = {"content": final["content"]}
    if final.get("reasoningContent"):
        result["reasoningContent"] = final["reasoningContent"]
    if final.get("endModel"):
        result["endModel"] = final["endModel"]
    result["status"] = final.get("status")
    return result


def _ask_frames(question, model, ranked, recall, scope):
    """把命中 part 拼成一段抽取式回答（真实版是上游大模型生成，这里是确定性拼装）。"""
    scope_text = "、".join(
        "%s=%d 项" % (name, len(scope[name]))
        for name in ("docIds", "libIds", "categoryIds") if scope.get(name)) or "前端默认范围"
    if not ranked:
        answer = ("知识库中未检索到与该问题相关的条目，无法据库内口径作答。"
                  "建议：确认检索范围（libIds/categoryIds/docIds）是否正确，"
                  "或改用 kb_search 放宽 keyword；确实无相关材料时按「需人工复核」处理。")
        trace = "召回 0 条（范围：%s，阈值 %s）。" % (scope_text, recall["thresholdScore"])
    else:
        lines = ["根据知识库检索到的 %d 条内容（检索范围：%s）：" % (len(ranked), scope_text)]
        for index, hit in enumerate(ranked[:5], start=1):
            doc, part = hit["doc"], hit["part"]
            excerpt = re.sub(r"[#*`>]+", "", part["text"]).strip().replace("\n", " ")
            if len(excerpt) > 220:
                excerpt = excerpt[:220] + "…"
            stamp = _iso_date(doc.get("deliverTime"))
            lines.append("%d. 《%s》（%s · %s · 相关度 %.2f）：%s"
                         % (index, doc["title"], doc.get("categoryName") or doc["folder"],
                            ("上传 " + stamp) if stamp else "上传时间未记录", hit["score"], excerpt))
        tail = ""
        if len(ranked) > 5:
            tail = "\n（另有 %d 条命中未展开，可用 kb_search 分页取原文切片。）" % (len(ranked) - 5)
        answer = "\n".join(lines) + tail + "\n\n引用时请注明来源条目与所属期间。"
        trace = "命中术语：%s；召回切片 %d（阈值 %s，向量召回上限 %s）。" % (
            "、".join(terms_of(question)[:6]) or "-", len(ranked),
            recall["thresholdScore"], recall["embeddingTop"])
    chunks = [answer[i:i + 40] for i in range(0, len(answer), 40)] or [""]
    frames = [{"status": 0, "content": "", "reasoningContent": "检索中…", "endModel": model}]
    for chunk in chunks:
        frames.append({"status": 0, "content": chunk, "endModel": model})
    frames.append({"status": 1, "content": answer + "\n" + MOCK_NOTE,
                   "reasoningContent": trace, "endModel": model})
    return frames


def _iso_date(ms):
    if not ms:
        return ""
    try:
        return datetime.fromtimestamp(int(ms) / 1000).strftime("%Y-%m-%d %H:%M")
    except (ValueError, OSError, OverflowError):
        return ""


def tool_search(args):
    keyword = _require(args, "keyword")
    get_token()
    store = corpus()
    picked = _pick(args, "fileTypes", "startTime", "endTime", "spaces", "spaceIds",
                   "docId", "categoryIds", "tagIds", "labels", "pageNum", "pageSize",
                   "searchId", "userId", "ifInternet", "retrieveSource")
    apply_recall_defaults(picked, args, SEARCH_PARAMS)
    operator = keyword_operator(args)
    if "docId" not in picked:
        default_docs = _env_list("KB_DOC_IDS")
        if default_docs:
            picked["docId"] = default_docs
    if "spaces" not in picked and "spaceIds" not in picked:
        default_libs = _env_list("KB_LIB_IDS")
        if default_libs:
            picked["spaces"] = [{"libId": lib_id, "version": 1} for lib_id in default_libs]
    if "categoryIds" not in picked:
        default_categories = _env_list("KB_CATEGORY_IDS")
        if default_categories:
            picked["categoryIds"] = default_categories
    for name in ("spaces", "spaceIds", "categoryIds", "docId"):
        if picked.get(name) == []:
            picked.pop(name, None)

    lib_ids, space_ids = set(), set()
    for item in picked.get("spaces") or []:
        if not isinstance(item, dict):
            continue
        if item.get("spaceId"):
            space_ids.add(str(item["spaceId"]))
        if item.get("libId"):
            lib_ids.add(str(item["libId"]))
    space_ids |= set(str(item) for item in (picked.get("spaceIds") or []))
    file_types = set(int(item) for item in (picked.get("fileTypes") or [])
                     if str(item).strip().lstrip("-").isdigit())
    tag_ids = [str(item) for item in (picked.get("tagIds") or [])]
    label_values = [str(item) for item in (picked.get("labels") or [])]
    docs = scope_docs(store,
                      space_ids=sorted(space_ids), lib_ids=sorted(lib_ids),
                      category_ids=picked.get("categoryIds"), doc_ids=picked.get("docId"),
                      file_types=file_types, start_time=picked.get("startTime"),
                      end_time=picked.get("endTime"), tags=tag_ids or None,
                      labels=None if tag_ids else (label_values or None))

    terms = terms_of(keyword)
    ranked = rank(docs, terms, operator or "or")
    threshold = float(picked["thresholdScore"])
    vector = [hit for hit in ranked if hit["score"] >= threshold][:int(picked["embeddingTop"])]
    keyword_hits = [hit for hit in vector if hit["exact"]][:int(picked["esTop"])]
    merged, seen = [], set()
    for hit in vector + keyword_hits:
        pid = hit["part"]["partId"]
        if pid in seen:
            continue
        seen.add(pid)
        merged.append(hit)
    merged.sort(key=lambda hit: -hit["score"])

    page_num = max(1, int(picked.get("pageNum") or 1))
    page_size = int(picked["pageSize"])
    total = len(merged)
    window = merged[(page_num - 1) * page_size:page_num * page_size]
    records = [part_record(hit, (page_num - 1) * page_size + index)
               for index, hit in enumerate(window)]
    return {
        "searchId": picked.get("searchId") or _sid("search", keyword + str(page_num)),
        "keyword": keyword,
        "keywordOperator": operator or None,
        "docPartItemIPage": _ipage(records, total, page_size, page_num),
        "faqItemIPage": _ipage([], 0, page_size, 1),
        "thresholdScore": threshold,
        "embeddingTop": int(picked["embeddingTop"]),
        "esTop": int(picked["esTop"]),
        "ifInternet": int(picked.get("ifInternet") or 0),
    }


def _knowledge_item(doc):
    return {
        "id": doc["id"],
        "title": doc["title"],
        "format": doc["format"],
        "formatName": doc.get("formatName"),
        "spaceId": doc["spaceId"],
        "categoryId": doc["categoryId"],
        "categoryName": doc.get("categoryName"),
        "docqaId": doc.get("docqaId"),
        "authorId": doc.get("authorId"),
        "authorName": doc.get("authorName"),
        "deliverTime": doc.get("deliverTime"),
        "deliverTimeText": _iso_date(doc.get("deliverTime")),
        "startTime": doc.get("startTime"),
        "endTime": doc.get("endTime"),
        "knowledgeStatus": doc.get("knowledgeStatus"),
        "effectStatus": doc.get("effectStatus"),
        "labels": doc.get("labels") or [],
        "partCount": len(doc.get("parts") or []),
        "size": doc.get("size"),
        "period": doc.get("period"),
    }


def _filter_knowledge(store, args):
    category_id = args.get("categoryId")
    title = str(args.get("title") or "").strip().lower()
    fmt = args.get("format")
    knowledge_status = args.get("knowledgeStatus")
    effect_status = args.get("effectStatus")
    author_ids = args.get("authorIds")
    start = args.get("deliveryStartTime")
    end = args.get("deliveryEndTime")
    out = []
    for doc in store["docs"]:
        if category_id and doc["categoryId"] != str(category_id):
            continue
        if title and title not in doc["title"].lower():
            continue
        if fmt not in (None, "") and doc["format"] != int(fmt):
            continue
        if knowledge_status not in (None, "") and doc.get("knowledgeStatus") != int(knowledge_status):
            continue
        if effect_status and not (set(int(x) for x in effect_status)
                                  & set(doc.get("effectStatus") or [])):
            continue
        if author_ids and not (set(str(x) for x in author_ids) & {doc.get("authorId")}):
            continue
        stamp = doc.get("deliverTime") or 0
        if start and stamp < int(start):
            continue
        if end and stamp > int(end):
            continue
        out.append(doc)
    reverse = str(args.get("deliverTimeSort") or "").lower() != "asc"
    out.sort(key=lambda doc: (doc.get("deliverTime") or 0, doc["title"]), reverse=reverse)
    return out


def tool_query_knowledge(args):
    space_id = _require(args, "spaceId")
    get_token()
    store = corpus()
    picked = _pick(args, "pageNum", "pageSize", "categoryId", "title", "format",
                   "knowledgeStatus", "effectStatus", "authorIds", "deliveryStartTime",
                   "deliveryEndTime", "deliverTimeSort")
    page_num = max(1, int(picked.get("pageNum") or 1))
    page_size = int(picked.get("pageSize") or 20)
    page_size = max(1, min(100, page_size))
    matched = [doc for doc in _filter_knowledge(store, picked) if doc["spaceId"] == str(space_id)]
    total = len(matched)
    window = matched[(page_num - 1) * page_size:page_num * page_size]
    return {"list": [_knowledge_item(doc) for doc in window], "total": total,
            "pageNum": page_num, "pageSize": page_size,
            "pages": int(math.ceil(total / page_size)) if total else 0}


def _space_ids_for_find(args):
    """确定要按标题模糊检索的空间：显式 spaceId > KB_SPACE_ID > 全部个人空间。"""
    explicit = args.get("spaceId") or _env("KB_SPACE_ID")
    if explicit:
        return [str(explicit)]
    ids = [str(item.get("spaceId")) for item in corpus()["spaces"] if item.get("spaceId")]
    ids = _dedupe_ids(ids, FIND_MAX_SPACES)
    if not ids:
        raise KbError("没有可检索的个人空间：请先在知识库创建空间，"
                      "或在前端「知识库配置（模拟）」填写默认空间 ID（KB_SPACE_ID）")
    return ids


def tool_find_files(args):
    """按文件名模糊检索知识文件，返回可直接喂给 kb_ask / kb_search 的 id 列表。"""
    keyword = _require(args, "keyword")
    get_token()
    page_size = _int_arg(args, "pageSize", FIND_DEFAULTS["pageSize"], 1, 100)
    limit = _int_arg(args, "limit", FIND_DEFAULTS["limit"], 1, FIND_MAX_LIMIT)
    page_num = _int_arg(args, "pageNum", 1, 1, 10000)
    space_ids = _space_ids_for_find(args)

    # 与真实版同位：除 spaceId/title/pageNum/pageSize 外，只透传这几个附加过滤字段
    extra = _pick(args, "categoryId", "format", "knowledgeStatus", "effectStatus",
                  "authorIds", "deliveryStartTime", "deliveryEndTime", "deliverTimeSort")
    extra["title"] = keyword
    found, seen, total = [], set(), 0
    per_space = []
    for space_id in space_ids:
        docs = [doc for doc in _filter_knowledge(corpus(), extra)
                if doc["spaceId"] == str(space_id)]
        window = docs[(page_num - 1) * page_size:page_num * page_size]
        count = 0
        for doc in window:
            if doc["id"] in seen:
                continue
            seen.add(doc["id"])
            record = _knowledge_item(doc)
            record.setdefault("spaceId", space_id)
            found.append(record)
            count += 1
        total += len(docs)
        per_space.append({"spaceId": space_id, "count": count})
    return {
        "keyword": keyword,
        "spaceIds": space_ids,
        "perSpace": per_space,
        "total": total,
        "count": len(found),
        "list": found[:limit],
        "hint": "把 list[].id 作为 docIds 传给 kb_ask（或作为 docId 传给 kb_search），"
                "即可只在这些文件里检索；也可在前端「文件范围」里勾选保存为默认范围。",
    }


def tool_upload_files(args):
    files = _require(args, "files")
    if not isinstance(files, list) or not files:
        raise KbError("files 必须是非空本地文件路径数组")
    get_token()
    state = _load_state()
    uploads = state["uploads"]
    out = []
    for path in files:
        path = os.path.abspath(os.path.expanduser(str(path)))
        if not os.path.isfile(path):
            raise KbError("本地文件不存在：%s" % path)
        size = os.path.getsize(path)
        if size > MAX_UPLOAD_BYTES:
            raise KbError("单文件超过 200MB 上限：%s" % path)
        filename = os.path.basename(path)
        upload_id = uuid.uuid4().hex[:12]
        file_path = "mock-upload/%s/%s" % (upload_id, filename)
        text = None
        if filename.lower().endswith((".md", ".txt")) and size <= 4 * 1024 * 1024:
            try:
                with open(path, "r", encoding="utf-8") as handle:
                    text = handle.read()
            except (OSError, UnicodeDecodeError):
                text = None
        uploads[file_path] = {
            "uploadId": upload_id, "fileName": filename, "localPath": path,
            "size": size, "sha1": _sha1_file(path), "text": text,
            "uploadedAt": int(time.time() * 1000), "path": args.get("path") or "",
        }
        out.append({"fileName": filename, "filePath": file_path, "size": size,
                    "sha1": uploads[file_path]["sha1"]})
    state["uploads"] = uploads
    _save_state(state)
    return out


def _sha1_file(path):
    digest = hashlib.sha1()
    try:
        with open(path, "rb") as handle:
            for block in iter(lambda: handle.read(65536), b""):
                digest.update(block)
    except OSError:
        return ""
    return digest.hexdigest()


def tool_import_docs(args):
    if isinstance(args.get("docInfo"), list) and args["docInfo"]:
        doc_info = args["docInfo"]  # 完整透传模式
    else:
        files = args.get("files")
        if files is None:
            raise KbError("缺少必填参数 files")
        if not isinstance(files, list) or not files:
            raise KbError("files 必须是非空数组，元素含 filePath（upload 返回值）")
        file_info = []
        for item in files:
            if isinstance(item, str):
                item = {"filePath": item}
            if not item.get("filePath"):
                raise KbError("files 元素缺少 filePath（必须先 upload 并原样使用返回值）")
            entry = {"filePath": item["filePath"]}
            entry.update({k: item[k] for k in ("sourceFileId", "docId", "isFaq")
                          if item.get(k) is not None})
            file_info.append(entry)
        group = {"fileInfo": file_info}
        group.update(_pick(args, "spaceId", "spaceName", "categoryId", "categoryName",
                           "tagList", "tagNameList", "sourceSystem", "startTime",
                           "endTime", "hasAiSummary", "analyticMode", "separatorType",
                           "separatorCustom", "customMenu", "isDefaultEditConf",
                           "downTime", "authorizedType", "authorizedUserIds",
                           "authorizedOrgIds", "extend"))
        if not (group.get("spaceId") or group.get("spaceName")):
            raise KbError("需要 spaceId 或 spaceName")
        doc_info = [group]
    get_token()
    state = _load_state()
    doc_import_id = "imp-" + uuid.uuid4().hex[:12]
    items = []
    for group in doc_info:
        if not isinstance(group, dict):
            continue
        category_id = group.get("categoryId") or ""
        if not category_id and group.get("categoryName"):
            category_id = _sid("cat", str(group["categoryName"]).split("|")[-1])
        for entry in group.get("fileInfo") or []:
            file_path = entry.get("filePath") if isinstance(entry, dict) else str(entry)
            items.append({"filePath": file_path,
                          "sourceFileId": (entry or {}).get("sourceFileId") if isinstance(entry, dict) else None,
                          "categoryId": category_id,
                          "spaceId": group.get("spaceId") or SPACE_ID,
                          "tags": group.get("tagList") or group.get("tagNameList") or [],
                          "startTime": group.get("startTime") or "",
                          "endTime": group.get("endTime") or "",
                          "hasAiSummary": group.get("hasAiSummary")})
    if not items:
        raise KbError("docInfo 里没有可导入的 fileInfo（每项需 filePath）")
    state["batches"][doc_import_id] = {"created": time.time(), "items": items,
                                       "results": []}
    _save_state(state)
    return {"docImportId": doc_import_id,
            "hint": "用 kb_import_result 轮询该 docImportId，直到每项 status 不为 \"0\""}


def tool_import_result(args):
    doc_import_id = _require(args, "docImportId")
    get_token()
    state = _load_state()
    batch = state["batches"].get(doc_import_id)
    if not batch:
        raise KbError("未找到 docImportId：%s（导入批次只保留在模拟状态目录 %s）"
                      % (doc_import_id, state_dir()))
    ready = (time.time() - float(batch.get("created") or 0)) >= PARSE_DELAY_SECONDS
    uploads = state["uploads"]
    results, changed = [], False
    for item in batch["items"]:
        file_path = item.get("filePath") or ""
        upload = uploads.get(file_path)
        if upload is None:
            results.append({"filePath": file_path, "status": "-1",
                            "message": "filePath 无效：请先 kb_upload_files 并原样使用返回的 filePath",
                            "docId": None})
            continue
        doc_id = _sid("doc", "upload:" + (item.get("sourceFileId") or file_path))
        entry = {"filePath": file_path, "fileName": upload["fileName"],
                 "sourceFileId": item.get("sourceFileId"), "docId": None, "status": "0",
                 "message": "解析中"}
        if not ready:
            results.append(entry)
            continue
        title = upload["fileName"]
        dot = title.rfind(".")
        if dot > 0:
            title = title[:dot]
        doc = {
            "id": doc_id, "title": title, "folder": "（模拟导入）",
            "format": _format_of_name(upload["fileName"]),
            "formatName": FILE_FORMATS.get(_format_of_name(upload["fileName"]), "其他"),
            "spaceId": item.get("spaceId") or SPACE_ID, "docqaId": LIB_ID,
            "categoryId": item.get("categoryId") or _sid("cat", SPACE_NAME),
            "categoryName": (item.get("categoryId") and None) or "",
            "authorId": _sid("user", "mock-import"), "authorName": "kb-config 导入",
            "deliverTime": upload.get("uploadedAt"), "startTime": item.get("startTime") or "",
            "endTime": item.get("endTime") or "", "knowledgeStatus": 2, "effectStatus": [1],
            "labels": list(item.get("tags") or []) + ["类型:模拟导入"],
            "period": "", "size": upload.get("size"), "path": upload.get("localPath"),
            "mtime": 0, "content": upload.get("text") or "",
        }
        if not doc["categoryId"] or doc["categoryId"] == _sid("cat", SPACE_NAME):
            doc["categoryName"] = DEPT_ROOT_NAME
        state["docs"][doc_id] = doc
        entry["docId"] = doc_id
        entry["knowledgeId"] = doc_id
        entry["status"] = "1"
        entry["message"] = "解析成功"
        changed = True
        results.append(entry)
    batch["results"] = results
    if changed and ready:
        state["batches"][doc_import_id] = batch
    _save_state(state)
    return results


def _format_of_name(name):
    ext = os.path.splitext(str(name or "").lower())[1]
    return {".doc": 1, ".docx": 1, ".xls": 2, ".xlsx": 2, ".csv": 2, ".ppt": 3, ".pptx": 3,
            ".pdf": 4, ".txt": 5, ".html": 6, ".htm": 6, ".md": 7, ".markdown": 7,
            ".png": 8, ".jpg": 8, ".jpeg": 8, ".gif": 8, ".faq": 9, ".ofd": 10,
            ".mp4": 11, ".mov": 11, ".mp3": 12, ".wav": 12}.get(ext, 5)


def tool_delete_docs(args):
    ids = _require(args, "sourceFileIds")
    if not isinstance(ids, list) or not ids:
        raise KbError("sourceFileIds 必须是非空数组")
    get_token()
    state = _load_state()
    batch_id = "del-" + uuid.uuid4().hex[:12]
    state["deletions"] = state["deletions"] + [str(item) for item in ids]
    state["batches"][batch_id] = {"created": time.time(), "ids": [str(item) for item in ids]}
    _save_state(state)
    return {"batchId": batch_id, "hint": "用 kb_delete_result 查询该 batchId 的删除结果"}


def tool_delete_result(args):
    batch_id = _require(args, "batchId")
    get_token()
    state = _load_state()
    batch = state["batches"].get(batch_id)
    if not batch:
        raise KbError("未找到 batchId：%s（删除批次只保留在 %s）" % (batch_id, state_dir()))
    ready = (time.time() - float(batch.get("created") or 0)) >= DELETE_DELAY_SECONDS
    known = set(state["docs"].keys()) | set(doc["id"] for doc in corpus()["docs"])
    out = []
    for doc_id in batch.get("ids") or []:
        if not ready:
            out.append({"sourceFileId": doc_id, "knowledgeId": doc_id, "status": 0,
                        "message": "删除处理中"})
            continue
        hit = doc_id in known
        out.append({"sourceFileId": doc_id, "knowledgeId": doc_id,
                    "status": 1 if hit else -1,
                    "message": "已删除" if hit else "标识在库内不存在（删除幂等，可忽略）"})
    return out


def tool_preview_url(args):
    knowledge_id = _require(args, "knowledgeId")
    get_token()
    text = quote(str(knowledge_id), safe="")  # 段值必须转义，否则 ../ 能改写 URL 指向别的路由
    return {"previewUrl": base_url() + "/mock-preview/" + text}


# ---------------------------------------------------------------------------
# 工具声明（MCP tools/list）——名称/描述/inputSchema 与真实版逐字一致；
# 例外集中在参数声明与参数校验，见 docs/KB-CONFIG-MIRROR.md §7「有意偏离」
# ---------------------------------------------------------------------------

def _schema(properties, required=()):
    return {"type": "object", "properties": properties,
            "required": list(required), "additionalProperties": False}


_STR = {"type": "string"}
_INT = {"type": "integer"}
_NUM = {"type": "number"}
_BOOL = {"type": "boolean"}
_STR_ARRAY = {"type": "array", "items": {"type": "string"}}
_OBJ = {"type": "object"}

TOOLS = [
    {
        "name": "kb_health",
        "description": "知识库适配服务健康检查（GET /compatibility/health）。只表示适配进程可响应，不验证上游 V1.1.3。",
        "inputSchema": _schema({}),
        "handler": tool_health,
    },
    {
        "name": "kb_list_spaces",
        "description": "查询个人空间与分类树，返回 spaceId、docqaId(知识库/libId)、名称与 categoryTree(分类 id/name/parentId/children)。用于在问答/检索/导入前确定空间、分类、知识库 ID。",
        "inputSchema": _schema({"count": dict(_INT, description="最多返回空间数，默认 500")}),
        "handler": tool_list_spaces,
    },
    {
        "name": "kb_ask",
        "description": "知识库 RAG 问答（POST /robot-njyh-xunfei/ask）。默认 extract=true 并已二次反序列化，直接返回最终回答 content。可用 libIds/categoryIds/docIds 限定知识范围；未传 libIds/categoryIds 时自动使用前端「知识库配置」里保存的默认检索范围，显式传参（含空数组）可覆盖。loginName/userId/model 默认取服务端配置。",
        "inputSchema": _schema({
            "content": dict(_STR, description="用户问题"),
            "libIds": dict(_STR_ARRAY, description="知识库/文档库 ID（来自 kb_list_spaces 的 docqaId）"),
            "categoryIds": dict(_STR_ARRAY, description="限定分类 ID"),
            "docIds": dict(_STR_ARRAY, description="限定知识/文档 ID（来自 kb_find_files 的 list[].id）"),
            "labels": dict(_STR_ARRAY, description="标签 ID 或标签值"),
            "embeddingTop": dict(_INT, description="向量召回数量，默认 20（1~50）；前端配置 KB_EMBEDDING_TOP 可改默认值"),
            "esTop": dict(_INT, description="关键词召回数量，默认 10（0~50）；前端配置 KB_ES_TOP 可改默认值"),
            "qaTop": dict(_INT, description="FAQ 召回数量，默认 1"),
            "qaThresholdScore": dict(_NUM, description="FAQ 相似度阈值，默认 0.9"),
            "thresholdScore": dict(_NUM, description="文档召回阈值，默认 0.3（0~1）；前端配置 KB_THRESHOLD_SCORE 可改默认值"),
            "internetEnable": dict(_BOOL, description="是否启用互联网检索，内网环境保持 false"),
            "extract": dict(_BOOL, description="是否聚合最终回答，默认 true；false 返回原始 SSE 帧数组"),
            "type": dict(_STR, description="问答类型，默认 answer"),
            "model": dict(_STR, description="模型标识，覆盖服务端 KB_MODEL"),
            "userId": dict(_STR, description="用户 ID，覆盖服务端 KB_USER_ID"),
            "loginName": dict(_STR, description="登录名，覆盖服务端 KB_LOGIN_NAME"),
        }, required=("content",)),
        "handler": tool_ask,
    },
    {
        "name": "kb_search",
        "description": "知识检索（POST /ckb/spark-knowledge/openapi/v1/search），返回原始召回记录分页 docPartItemIPage.records。适合先检索原文再自行归纳；未传 spaces/spaceIds 时自动用前端保存的默认 libId 生成检索空间，未传 categoryIds 时使用默认分类。fileTypes: 1 Word 2 Excel 3 PPT 4 PDF 5 TXT 6 HTML 7 Markdown 8 图片 9 FAQ 10 OFD 11 视频 12 音频。",
        "inputSchema": _schema({
            "keyword": dict(_STR, description="检索关键词"),
            "fileTypes": {"type": "array", "items": {"type": "integer"}, "description": "文件类型过滤"},
            "spaces": {"type": "array", "items": {"type": "object"}, "description": "空间范围，每项 {libId, version:1}"},
            "spaceIds": dict(_STR_ARRAY, description="空间 ID 列表"),
            "categoryIds": dict(_STR_ARRAY, description="分类 ID 列表"),
            "docId": dict(_STR_ARRAY, description="知识/文档 ID 列表（上游单数字段名）"),
            "tagIds": dict(_STR_ARRAY, description="标签 ID 列表"),
            "labels": dict(_STR_ARRAY, description="旧标签字段，仅当 tagIds 缺失时生效"),
            "startTime": dict(_INT, description="筛选开始时间，毫秒时间戳"),
            "endTime": dict(_INT, description="筛选结束时间，毫秒时间戳"),
            "pageNum": dict(_INT, description="页码，从 1 开始"),
            "pageSize": dict(_INT, description="每页数量，默认 20（1~100）；前端配置 KB_PAGE_SIZE 可改默认值"),
            "embeddingTop": dict(_INT, description="向量召回数量，默认 20（1~50）；前端配置 KB_EMBEDDING_TOP 可改默认值"),
            "esTop": dict(_INT, description="关键词召回数量，默认 10（0~50）；前端配置 KB_ES_TOP 可改默认值"),
            "qaTop": dict(_INT, description="FAQ 召回数量，建议 0~50"),
            "thresholdScore": dict(_NUM, description="文档召回阈值，默认 0.3（0~1）；前端配置 KB_THRESHOLD_SCORE 可改默认值"),
            "qaThresholdScore": dict(_NUM, description="FAQ 召回阈值"),
            "searchId": dict(_STR, description="检索链路标识，分页可沿用"),
            "userId": dict(_STR, description="用户 ID"),
            "ifInternet": dict(_INT, description="检索来源：0 知识库问答 1 互联网 2 关键词检索；内网建议 0 或 2"),
            "keywordOperator": dict(_STR, enum=["and", "or"],
                                    description="多关键词逻辑，常用 and 或 or；留空不传（前端配置 KB_KEYWORD_OPERATOR 可设默认值）"),
            "retrieveSource": dict(_INT, description="检索来源（真实版代码支持但 1.7.2 未在 tools/list 声明，此处补齐；与 ifInternet 语义重叠，优先用 ifInternet）"),
        }, required=("keyword",)),
        "handler": tool_search,
    },
    {
        "name": "kb_query_knowledge",
        "description": "按空间/分类分页查询知识条目（POST /ckb/spark-knowledge/openapi/v1/category/personal/queryByPage），返回 list(id/title/format...) 与 total。",
        "inputSchema": _schema({
            "spaceId": dict(_STR, description="空间 ID（必填）"),
            "categoryId": dict(_STR, description="分类 ID"),
            "title": dict(_STR, description="标题模糊查询"),
            "pageNum": dict(_INT, description="页码，从 1 开始"),
            "pageSize": dict(_INT, description="每页数量"),
            "format": dict(_INT, description="格式：1 Word 2 Excel 3 PPT 4 PDF 5 TXT 6 HTML 7 Markdown 9 FAQ"),
            "knowledgeStatus": dict(_INT, description="知识处理/发布状态，枚举以环境为准"),
            "effectStatus": {"type": "array", "items": {"type": "integer"}, "description": "生效状态列表，常见 0/1/2"},
            "authorIds": dict(_STR_ARRAY, description="作者 ID 列表"),
            "deliveryStartTime": dict(_INT, description="投递开始时间，毫秒时间戳"),
            "deliveryEndTime": dict(_INT, description="投递结束时间，毫秒时间戳"),
            "deliverTimeSort": dict(_STR, description="投递时间排序 asc/desc"),
        }, required=("spaceId",)),
        "handler": tool_query_knowledge,
    },
    {
        "name": "kb_find_files",
        "description": "按文件名模糊检索知识文件（POST /ckb/spark-knowledge/openapi/v1/category/personal/queryByPage，title 模糊查询），返回 list(id/title/format/spaceId) 与 total。把 list[].id 作为 docIds 传给 kb_ask、作为 docId 传给 kb_search，即可把检索范围限定到这些文件。未传 spaceId 时用前端保存的默认空间（KB_SPACE_ID），没有则遍历全部个人空间并合并结果。",
        "inputSchema": _schema({
            "keyword": dict(_STR, description="文件名/标题片段，支持模糊匹配"),
            "spaceId": dict(_STR, description="个人空间 ID；不传则用默认空间或全部空间"),
            "categoryId": dict(_STR, description="限定分类 ID"),
            "pageNum": dict(_INT, description="页码，从 1 开始，默认 1"),
            "pageSize": dict(_INT, description="每个空间每页数量，默认 20，最大 100"),
            "limit": dict(_INT, description="最多返回多少条，默认 50，最大 200"),
            "format": dict(_INT, description="格式：1 Word 2 Excel 3 PPT 4 PDF 5 TXT 6 HTML 7 Markdown 9 FAQ"),
            "knowledgeStatus": dict(_INT, description="知识处理/发布状态，枚举以环境为准"),
            "effectStatus": {"type": "array", "items": {"type": "integer"}, "description": "生效状态列表，常见 0/1/2"},
            "authorIds": dict(_STR_ARRAY, description="作者 ID 列表"),
            "deliveryStartTime": dict(_INT, description="投递开始时间，毫秒时间戳"),
            "deliveryEndTime": dict(_INT, description="投递结束时间，毫秒时间戳"),
            "deliverTimeSort": dict(_STR, description="投递时间排序 asc/desc"),
        }, required=("keyword",)),
        "handler": tool_find_files,
    },
    {
        "name": "kb_upload_files",
        "description": "暂存上传本地文件（multipart POST /ckb/spark-knowledge/open/api/doc/upload）。返回 [{fileName, filePath}]；filePath 必须原样用于 kb_import_docs。单文件≤200MB。这是导入的第一步，不能跳过。",
        "inputSchema": _schema({
            "files": dict(_STR_ARRAY, description="本机文件绝对路径数组"),
            "path": dict(_STR, description="旧文件路径前缀，影响返回的兼容 filePath"),
        }, required=("files",)),
        "handler": tool_upload_files,
    },
    {
        "name": "kb_import_docs",
        "description": "提交文档导入（POST /ckb/spark-knowledge/open/api/doc/import）。必须先 kb_upload_files 并原样使用返回的 filePath。返回 docImportId，随后用 kb_import_result 轮询。优先传 spaceId/categoryId/tagList 避免重名歧义；也可传完整 docInfo 数组透传全部高级字段。",
        "inputSchema": _schema({
            "files": {"type": "array", "description": "文件数组，元素为 filePath 字符串或 {filePath, sourceFileId?, docId?, isFaq?}；sourceFileId 建议稳定传值便于更新/删除", "items": {"type": ["string", "object"]}},
            "spaceId": dict(_STR, description="空间 ID（与 spaceName 二选一）"),
            "spaceName": dict(_STR, description="空间名称，按名称解析"),
            "categoryId": dict(_STR, description="分类 ID"),
            "categoryName": dict(_STR, description="分类名称，支持 一级|二级 路径"),
            "tagList": dict(_STR_ARRAY, description="标签 ID 列表，优先使用"),
            "tagNameList": dict(_STR_ARRAY, description="标签名称列表，按名称解析"),
            "sourceSystem": dict(_STR, description="来源系统编码，默认 legacy-adapter"),
            "startTime": dict(_STR, description="有效期开始日期，自动截取前 10 位"),
            "endTime": dict(_STR, description="有效期结束日期；起止均空为永久有效"),
            "hasAiSummary": dict(_INT, description="是否自动摘要 0/1，默认 0"),
            "analyticMode": dict(_INT, description="解析/切分模式，默认 7"),
            "separatorType": dict(_INT, description="分隔方式，默认 1"),
            "authorizedType": dict(_INT, description="旧版 1(公开)→新版 0；其他→新版 1(私有)"),
            "authorizedUserIds": dict(_STR_ARRAY, description="授权用户 ID"),
            "authorizedOrgIds": dict(_STR_ARRAY, description="授权机构 ID"),
            "bathId": dict(_STR, description="旧版批次 ID（字段拼写就是 bathId），不传自动生成"),
            "docInfo": {"type": "array", "items": {"type": "object"}, "description": "完整 docInfo 透传模式；提供后忽略上面的扁平字段"},
            "separatorCustom": dict(_STR, description="自定义分隔串（需自定义切分时使用；真实版代码支持但 1.7.2 未声明，此处补齐）"),
            "customMenu": dict(_STR, description="自定义切分菜单标识（真实版代码支持但 1.7.2 未声明，此处补齐）"),
            "isDefaultEditConf": dict(_INT, description="是否使用默认编辑配置 0/1（真实版代码支持但 1.7.2 未声明，此处补齐）"),
            "downTime": dict(_STR, description="下线/失效时间（真实版代码支持但 1.7.2 未声明，此处补齐）"),
            "extend": dict(_OBJ, description="上游扩展字段，原样透传（真实版代码支持但 1.7.2 未声明，此处补齐）"),
        }),
        "handler": tool_import_docs,
    },
    {
        "name": "kb_import_result",
        "description": "查询导入结果（POST /ckb/spark-knowledge/open/api/doc/getImportResult）。data[] 每项 status 为字符串：\"1\" 成功、\"0\" 处理中、\"-1\" 失败；成功后 docId 即 knowledgeId。应轮询直到所有项不为 \"0\"，并设最大次数。",
        "inputSchema": _schema({
            "docImportId": dict(_STR, description="kb_import_docs 返回的 docImportId"),
        }, required=("docImportId",)),
        "handler": tool_import_result,
    },
    {
        "name": "kb_delete_docs",
        "description": "批量删除文档（POST /ckb/spark-knowledge/open/api/doc/batchDelete）。元素可为 sourceFileId、已记录文档标识或 knowledgeId。返回 batchId，用 kb_delete_result 查询结果。",
        "inputSchema": _schema({
            "sourceFileIds": dict(_STR_ARRAY, description="要删除的标识数组"),
        }, required=("sourceFileIds",)),
        "handler": tool_delete_docs,
    },
    {
        "name": "kb_delete_result",
        "description": "查询删除结果（POST /ckb/spark-knowledge/open/api/doc/getDeleteResult）。data[] 每项 status：1 成功、-1 失败。",
        "inputSchema": _schema({
            "batchId": dict(_STR, description="kb_delete_docs 返回的 batchId"),
        }, required=("batchId",)),
        "handler": tool_delete_result,
    },
    {
        "name": "kb_preview_url",
        "description": "获取知识预览地址（GET /ckb/spark-knowledge/open/api/doc/getPreviewPath/{knowledgeId}）。knowledgeId 通常取导入成功结果中的 docId。",
        "inputSchema": _schema({
            "knowledgeId": dict(_STR, description="V1.1.3 知识 ID"),
        }, required=("knowledgeId",)),
        "handler": tool_preview_url,
    },
]

TOOL_HANDLERS = {tool["name"]: tool["handler"] for tool in TOOLS}
TOOL_SCHEMAS = {tool["name"]: tool["inputSchema"] for tool in TOOLS}


def public_tools():
    return [{k: tool[k] for k in ("name", "description", "inputSchema")} for tool in TOOLS]


# ---------------------------------------------------------------------------
# MCP stdio JSON-RPC 循环
# ---------------------------------------------------------------------------

def _log(message):
    sys.stderr.write("[%s] %s\n" % (SERVER_NAME, message))
    sys.stderr.flush()


def _result(request_id, result):
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def _error(request_id, code, message):
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _text(request_id, text, is_error):
    return _result(request_id, {"content": [{"type": "text", "text": text}],
                                "isError": is_error})


def handle_message(msg):
    """处理一条 JSON-RPC 消息，返回响应 dict；通知类返回 None。"""
    if not isinstance(msg, dict):
        return _error(None, -32600, "Invalid Request")
    method = msg.get("method")
    request_id = msg.get("id")
    params = msg.get("params") or {}
    is_notification = "id" not in msg

    if method == "initialize":
        requested = params.get("protocolVersion")
        version = requested if requested in SUPPORTED_PROTOCOLS else DEFAULT_PROTOCOL
        return _result(request_id, {
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        })
    if method in ("notifications/initialized", "initialized",
                  "notifications/cancelled", "notifications/roots/list_changed"):
        return None
    if method == "ping":
        return _result(request_id, {})
    if method == "tools/list":
        return _result(request_id, {"tools": public_tools()})
    if method == "tools/call":
        name = params.get("name")
        arguments = params.get("arguments") or {}
        handler = TOOL_HANDLERS.get(name)
        if handler is None:
            return _text(request_id, "未知工具：%s" % name, True)
        if not _enabled():
            return _text(request_id, (
                "知识库插件当前未启用：请在 DSH「设置 → 知识库配置（模拟）」"
                "打开“启用知识库插件”开关并保存后再试。"), True)
        try:
            value = handler(validate_arguments(name, arguments))
            return _text(request_id, json.dumps(value, ensure_ascii=False, indent=2,
                                                default=str), False)
        except KbError as exc:
            return _text(request_id, "知识库调用失败：%s" % exc, True)
        except Exception as exc:  # noqa: BLE001 - 任何异常都转为工具错误而非崩溃
            _log("工具 %s 异常：%r" % (name, exc))
            return _text(request_id, "工具执行异常：%r" % exc, True)
    if is_notification:
        return None
    return _error(request_id, -32601, "Method not found: %s" % method)


def main():
    for stream in (sys.stdin, sys.stdout):
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    _log("启动：KB_BASE_URL=%s，工具 %d 个（数据目录 %s）"
         % (base_url(), len(TOOLS), data_dir()))
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            _send(_error(None, -32700, "Parse error"))
            continue
        messages = msg if isinstance(msg, list) else [msg]
        for item in messages:
            response = handle_message(item)
            if response is not None:
                _send(response)
    _log("stdin 关闭，退出")


def _send(response):
    sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
    sys.stdout.flush()


# ---------------------------------------------------------------------------
# 单次调用模式（模拟专有）：宿主设置页复用同一套实现
# 用法：kb_mcp_server.py --cli <tool> [--json '<arguments>']
# 输出：{"ok":true,"tool":...,  "data":...} 或 {"ok":false,"error":"..."}
# 退出码：0 成功 / 1 业务失败 / 2 用法或未知工具 / 3 插件未启用
# ---------------------------------------------------------------------------

def run_cli(argv):
    name = None
    raw = "{}"
    index = 0
    while index < len(argv):
        item = argv[index]
        if item == "--cli" and index + 1 < len(argv):
            name = argv[index + 1]
            index += 2
            continue
        if item == "--json" and index + 1 < len(argv):
            raw = argv[index + 1]
            index += 2
            continue
        index += 1
    if not name:
        sys.stderr.write("用法：--cli <tool> [--json '<args>']；可用工具：%s\n"
                         % "、".join(TOOL_HANDLERS))
        return 2
    name = name if name.startswith("kb_") else "kb_" + name
    name = {"kb_health": "kb_health"}.get(name, name)
    if name == "kb_health":
        name = "kb_health"
    handler = TOOL_HANDLERS.get(name)
    if handler is None:
        sys.stderr.write("未知工具：%s\n" % name)
        return 2
    try:
        arguments = json.loads(raw) if raw.strip() else {}
    except ValueError as exc:
        sys.stderr.write("--json 不是合法 JSON：%s\n" % exc)
        return 2
    if not isinstance(arguments, dict):
        sys.stderr.write("--json 必须是对象\n")
        return 2
    if not _enabled():
        sys.stdout.write(json.dumps({
            "ok": False, "code": "DISABLED",
            "error": "知识库插件当前未启用：请在 DSH「设置 → 知识库配置（模拟）」"
                     "打开“启用知识库插件”开关并保存后再试。",
        }, ensure_ascii=False) + "\n")
        return 3
    try:
        value = handler(validate_arguments(name, arguments))
    except KbError as exc:
        sys.stdout.write(json.dumps({"ok": False, "code": "KB_ERROR", "error": str(exc)},
                                    ensure_ascii=False) + "\n")
        return 1
    except Exception as exc:  # noqa: BLE001
        sys.stdout.write(json.dumps({"ok": False, "code": "CRASH", "error": repr(exc)},
                                    ensure_ascii=False) + "\n")
        return 1
    sys.stdout.write(json.dumps({"ok": True, "tool": name, "data": value},
                                ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    if "--cli" in sys.argv:
        sys.exit(run_cli(sys.argv[1:]))
    main()
