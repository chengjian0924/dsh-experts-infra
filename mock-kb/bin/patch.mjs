#!/usr/bin/env node
/**
 * njcb-kb-mock-patch —— 安装「知识库接入」（模拟库镜像）插件后的一次性收尾命令。
 *
 *   npx njcb-kb-mock-patch                写入当前 DSH profile 的 cordis.patch.yml，并把桥接脚本铺到 $DSH_HOME/kb-mcp-mock/（Windows 下为反斜杠路径）
 *   npx njcb-kb-mock-patch --dry-run      只看会改什么，不动文件
 *   npx njcb-kb-mock-patch --remove       把两条补丁删掉（卸载用）
 *   npx njcb-kb-mock-patch --profile DIR   指定 profile 目录（默认从本包所在位置推断）
 *   npx njcb-kb-mock-patch --dsh-home DIR  指定 DSH_HOME（默认 %DSH_HOME% 或 profile 的上一级）
 *
 * 纯 Node 标准库，不联网、不装依赖。
 *
 * Python 解释器发现序（模拟库改动，与 patch/rows-mcp.yml 的 command 对应）：
 *   KB_PYTHON 环境变量 → $DSH_HOME/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3
 *   （win32 为 .../bin/python.exe，并接着试 .../python.exe）→ PATH 上的 python3 / python。
 *   本命令只做只读探测并打印结果，不写文件；补丁行的 command 同样优先 KB_PYTHON，
 *   探测结果不满意时导出 KB_PYTHON 为解释器绝对路径即可。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = resolve(HERE, "..");

function die(msg) {
  console.error(`\n[错误] ${msg}\n`);
  process.exit(2);
}

function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
}

function parseArgs(argv) {
  const out = { dryRun: false, remove: false, profile: "", dshHome: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run" || a === "-n") out.dryRun = true;
    else if (a === "--remove") out.remove = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--profile") out.profile = argv[++i] || "";
    else if (a === "--dsh-home") out.dshHome = argv[++i] || "";
    else if (a.startsWith("--profile=")) out.profile = a.slice(10);
    else if (a.startsWith("--dsh-home=")) out.dshHome = a.slice(11);
    else die(`不认识的参数：${a}（--help 看用法）`);
  }
  return out;
}

/** 从本包位置推断 profile 目录：<profile>/node_modules/<name> */
function inferProfile(pkgName) {
  // 依次向上找：包含 package.json 且带 dsh.profile 字段，或包含 cordis.yml 的目录
  let dir = PKG_DIR;
  for (let i = 0; i < 6; i++) {
    dir = dirname(dir);
    if (!dir || dir === dirname(dir)) break;
    const pkg = join(dir, "package.json");
    if (existsSync(pkg)) {
      try {
        const meta = readJson(pkg);
        if (meta && typeof meta === "object" && meta.dsh && meta.dsh.profile) return dir;
      } catch {
        /* 忽略坏 JSON，继续向上 */
      }
    }
    if (existsSync(join(dir, "cordis.yml"))) return dir;
  }
  const envProfile = process.env.DSH_PROFILE_DIR;
  if (envProfile && existsSync(envProfile)) return resolve(envProfile);
  const home = process.env.DSH_HOME || (process.env.USERPROFILE ? join(process.env.USERPROFILE, ".dsh") : "");
  if (home) {
    const p = join(home, "profiles", process.env.DSH_PROFILE || "desktop");
    if (existsSync(p)) return p;
  }
  die(`找不到 DSH profile 目录（本包位置：${PKG_DIR}）。用 --profile "C:\\Users\\你\\.dsh\\profiles\\desktop" 指定。`);
}

function inferDshHome(profileDir) {
  // profile 一定是 <DSH_HOME>\profiles\<name>：以 profile 位置为准，
  // 不能先信 DSH_HOME——测试/临时 profile 会被写到真实 home 里去。
  const parent = dirname(profileDir);
  if (basename(parent).toLowerCase() === "profiles") return dirname(parent);
  if (process.env.DSH_HOME && existsSync(process.env.DSH_HOME)) return resolve(process.env.DSH_HOME);
  return parent;
}

/**
 * 只读探测 Python 解释器（模拟库改动）。发现序：
 *   1. KB_PYTHON 环境变量；
 *   2. $DSH_HOME/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3
 *      （win32 为 bin/python.exe，并接着试 dependencies/python/python.exe）；
 *   3. PATH 上的 python3 / python。
 * 候选一律要求实际存在（isFile）才算命中；KB_PYTHON 设了却不在位时另行告警。
 * 返回 { found, probed }，probed 为依次探测过的路径（供告警时回显）。
 */
function discoverPython(dshHome, env = process.env, platform = process.platform) {
  const pyDir = join(dshHome, "dsh-runtimes", "dsh-primary-runtime", "dependencies", "python");
  const candidates = [env.KB_PYTHON || ""];
  candidates.push(join(pyDir, "bin", platform === "win32" ? "python.exe" : "python3"));
  candidates.push(join(pyDir, "python.exe"));
  const pathVar = platform === "win32" ? env.Path || env.PATH || "" : env.PATH || "";
  const names = platform === "win32" ? ["python.exe", "python"] : ["python3", "python"];
  for (const name of names) {
    for (const dir of pathVar.split(delimiter)) {
      if (dir) candidates.push(join(dir, name));
    }
  }
  const probed = [];
  for (const c of candidates) {
    if (!c || probed.includes(c)) continue;
    probed.push(c);
    let st = null;
    try {
      st = statSync(c);
    } catch {
      /* 不存在就下一个 */
    }
    if (st && st.isFile()) return { found: c, probed };
  }
  return { found: "", probed };
}

/** 把 rows-*.yml 里的一条补丁块读出来（形如 "    - id: xxx" 开始到文件末尾） */
function loadBlocks() {
  const dir = join(PKG_DIR, "patch");
  const files = ["rows-mcp.yml", "rows-config.yml"];
  const blocks = [];
  for (const f of files) {
    const p = join(dir, f);
    if (!existsSync(p)) die(`安装包不完整：缺少 ${p}`);
    let text = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
    if (!text.endsWith("\n")) text += "\n";
    const m = /- id:\s*([^\s#]+)/.exec(text);
    if (!m) die(`${p} 里找不到 id`);
    blocks.push({ id: m[1], text });
  }
  return blocks;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^\/\*\*?/, "").replace(/^\s*\* ?/gm, ""));
    return;
  }

  const meta = readJson(join(PKG_DIR, "package.json"));
  const profileDir = args.profile ? resolve(args.profile) : inferProfile(meta.name);
  const patchFile = join(profileDir, "cordis.patch.yml");

  // 市场是用 `dsh plugin add` 装“组合包”的：包自带 cordis.patch.yml 会作为一个
  // profile 层自动应用，用户什么都不用做。这时再往用户补丁里写一遍就是重复劳动，
  // 而且以后在市场里关掉插件，旧行会残留。
  const asBundle = (() => {
    const profilePkg = join(profileDir, "package.json");
    if (!existsSync(profilePkg)) return false;
    try {
      const list = readJson(profilePkg)?.dsh?.profile?.bundles;
      if (!Array.isArray(list)) return false;
      return list.some((b) => (typeof b === "string" ? b === meta.name : b && b.name === meta.name));
    } catch {
      return false;
    }
  })();

  console.log(`插件      ：${meta.name}@${meta.version}`);
  console.log(`profile   ：${profileDir}`);
  console.log(`安装方式  ：${asBundle ? "组合包（自带补丁，已由 DSH 应用）" : "手工补丁"}`);
  if (!asBundle) console.log(`补丁文件  ：${patchFile}${existsSync(patchFile) ? "" : "（不存在，将新建）"}`);

  if (asBundle) {
    console.log("\n本包装在 profile 的 dsh.profile.bundles 里，补丁行由 DSH 自动应用，不需要再写 cordis.patch.yml。");
    console.log("下面只同步桥接脚本（内容相同会跳过），然后重启 DSH 即可。");
  } else {
  const blocks = loadBlocks();
  const current = existsSync(patchFile) ? readFileSync(patchFile, "utf8") : "";
  const hasId = (id) => new RegExp(`^\\s*-\\s*id:\\s*${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m").test(current);

  if (args.remove) {
    if (!current) {
      console.log("\n补丁文件不存在，无需卸载。");
      return;
    }
    // 只做“整块删除”的保守处理：把包含该 id 的行连同其后续 30 行内的块删掉风险大，
    // 因此这里只提示用户手工删，避免误删别的配置。
    const present = blocks.filter((b) => hasId(b.id)).map((b) => b.id);
    if (present.length === 0) {
      console.log("\n补丁里没有本插件的条目，无需卸载。");
      return;
    }
    die(`--remove 只做检测，不自动改写（避免误删你手写的配置）。请手工从 ${patchFile} 里删除这些条目：${present.join(", ")}`);
  }

  const missing = blocks.filter((b) => !hasId(b.id));
  if (missing.length === 0) {
    console.log("\n补丁已存在，无需改动。");
  } else if (args.dryRun) {
    for (const b of missing) console.log(`\n--- 将追加 ${b.id} ---\n${b.text}`);
  } else {
    const head = current === "" || /^\s*\[\s*\]\s*$/.test(current) ? "" : current.replace(/\s*$/, "\n");
    const body = missing.map((b) => `- insert:\n${b.text}`).join("\n");
    writeFileSync(patchFile, `${head}${head ? "\n" : ""}${body}`, "utf8");
    console.log(`\n已写入补丁：${missing.map((b) => b.id).join(", ")}`);
  }
  }

  // 桥接脚本：始终铺到 $DSH_HOME/kb-mcp-mock/kb_mcp_server.py（Windows 下为反斜杠路径；补丁里按这个路径引用）
  const dshHome = args.dshHome ? resolve(args.dshHome) : inferDshHome(profileDir);
  const kbHome = join(dshHome, "kb-mcp-mock");
  // 解释器探测（模拟库改动）：只读检查，不动文件；补丁行的 command 同样优先 KB_PYTHON。
  const py = discoverPython(dshHome);
  if (py.found) console.log(`Python    ：${py.found}`);
  if (process.env.KB_PYTHON && py.found !== process.env.KB_PYTHON) {
    console.log(`\n[警告] KB_PYTHON 指向的文件不存在或不可用：${process.env.KB_PYTHON}`);
  }
  if (!py.found) {
    console.log(`\n[警告] 没找到可用的 Python 解释器，已依次探测：\n${py.probed.map((p) => "  - " + p).join("\n")}`);
    console.log("桥接起不来时，把解释器绝对路径导出为 KB_PYTHON（补丁行的 command 优先用它）。");
  }

  const src = join(PKG_DIR, "payload", "kb_mcp_server.py");
  const dst = join(kbHome, "kb_mcp_server.py");
  if (!existsSync(src)) die(`安装包不完整：缺少 ${src}`);
  if (args.dryRun) {
    console.log(`\n[dry-run] 将把桥接脚本铺到 ${dst}`);
  } else {
    mkdirSync(kbHome, { recursive: true });
    let same = false;
    try {
      same = statSync(dst).size === statSync(src).size && readFileSync(dst).equals(readFileSync(src));
    } catch {
      same = false;
    }
    if (same) {
      console.log(`\n桥接脚本已是最新：${dst}`);
    } else {
      if (existsSync(dst)) copyFileSync(dst, `${dst}.bak-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}`);
      copyFileSync(src, dst);
      console.log(`\n已铺好桥接脚本：${dst}`);
    }
  }

  console.log(`
下一步：
  1. 完全退出 DSH（含托盘图标）再启动一次，让补丁生效；
  2. 打开 设置 → 知识库配置（模拟），填服务地址 / appCode / 登录名 / 公钥，点“测试连接”，保存；
  3. 在对话里让模型调用 kb_health 或 mcp__kb__kb_health 验证。
`);
}

main();
