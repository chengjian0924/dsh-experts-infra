/**
 * 知识库接入配置 —— 浏览器半侧（版本 D：总开关 + 公钥 + 默认检索范围；手写 lazy-CJS，无需构建）。
 *
 * 运行方式：DSH Web 前端加载 <profile>/node_modules/@local/njcb-kb-mock/lib/client.js，
 * 脚本执行时只注册工厂；物化时 factory(require) 返回插件表层 { apply, inject }。
 * apply(ctx) 通过 ctx.slots 在「设置 → 知识库配置（模拟）」分区注册页面（DSH 0.3.x 的 settings.section）。
 *
 * 与版本 C 的差异：最上方增加“启用知识库插件”开关（KB_ENABLED）。
 * 关闭时桥接脚本会拒绝每一次知识库工具调用；开启后立即生效，无需重启。
 *
 * 1.6.0 新增“文件范围”：按文件名模糊检索（queryByPage 的 title），勾选后把
 * 文件 id 保存为 KB_DOC_IDS，桥接脚本默认只在这些文件里检索。
 *
 * 1.6.1 新增“召回参数”：pageSize / embeddingTop / esTop / thresholdScore 与
 * keywordOperator，留空即用脚本默认值（占位符写的就是字段含义）。
 *
 * 1.7.1 适配 DeepSeek Harness 0.3.0-rc.3 及以上：DSH 0.2.2-rc.3 起删除了
 * settings.plugins.tab 插槽，改为注册 settings.section（设置左侧出现“知识库配置（模拟）”，
 * 插件页里该插件下也能进入）。组件与路由代码不变。
 *
 * 本文件是内网真实插件 1.7.2「宿主 UI 半」的机械镜像，改名与有意差异见 README-MIRROR.md。
 * 1.7.2 预置默认值：appCode 预填 deepseek-harness、公钥预填内网应用公钥；
 * userId 的空值提示改成“F12 抓 save 接口 payload”的指引。
 */

window.__ModuleLoader__.load({
  id: "@local/njcb-kb-mock",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const h = React.createElement;

    // 首次打开表单时的默认值：内网知识库地址、appCode、公钥是固定的，预填比让人抄一遍更省事。
    // 只在该字段“从未保存过”时生效——用户清空后保存，空值会被如实保留。
    const DEFAULT_VALUES = {
      KB_BASE_URL: "http://127.0.0.1:8082",
      KB_APP_CODE: "njcb-dbh-adptr-01",
      KB_PUBLIC_KEY: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvGD0Cz/6KSM37avsUHHt3rqNgWu9qokDtLxri9IAJ8ZbC4VYcBIG3Qfi5DdVRCjQ5CcMN1YuF2VPwQqVzzeoarJKahXa8sKKyXi0XfUoS0Rmshp+vNLMaVG7zntdZp16V6Jg2azLXqmsfnaDjcjnpwt6h8DiVhRdvo4r75yzKjglX9Ufe4Y6iFk9mV0WCEP3oVG2ltqbG/9anv78f5giWxQNu68bJo/44J7FhvkLJvQnZU2AbraKqGdUdRrC4CSuWQs9752iLatFCNl68MGjF3ouRgNUlD8oZhrRGDKNSL+oBmk9yHq4y2Lsttp4X6+AJH+oeQ42njTPiyndomvv7QIDAQAB",
      // 模拟专有：真实包不预填——本地 mock 身份不校验，预填后 kb_ask 开箱可用。
      KB_LOGIN_NAME: "mock-user",
      // 模拟专有：真实包不预填（kb_ask 的默认用户标识）。
      KB_USER_ID: "mock-0001",
      // 模拟专有：真实包不预填（kb_ask 的默认模型标识）。
      KB_MODEL: "mock-rag-1"
    };

    const TEXT_FIELDS = [
      {
        key: "KB_BASE_URL",
        label: "知识库服务地址",
        placeholder: "例如http://132.1.83.56:7550",
        hint: "适配服务地址，结尾不要带 /；填好后可点“测试连接”验证内网连通性。"
      },
      {
        key: "KB_APP_CODE",
        label: "三方应用编码（appCode）",
        placeholder: "请联系张鹏获取",
        hint: "注册三方应用时由知识库管理员下发，用于自动获取 token。"
      },
      {
        key: "KB_LOGIN_NAME",
        label: "登录用户名（loginName）",
        placeholder: "请联系张鹏获取",
        hint: "用于自动登录获取 token，同时是问答接口的默认用户名。"
      },
      {
        key: "KB_USER_ID",
        label: "默认用户 ID（userId）",
        placeholder: "登录星火知识库前端后，按下F12后在智能助理提问，查看save /ckb/spark..接口的payload字段",
        hint: "问答时使用的用户标识，可在单次调用中覆盖。"
      },
      {
        key: "KB_MODEL",
        label: "默认模型标识（model）",
        placeholder: "可选 'DeepSeek-V4'、'Qwen3.5-35B'、'Qwen3.5-27B'",
        hint: "问答接口的必填字段，取值见上方提示；默认 DeepSeek-V4。"
      },
      {
        key: "KB_SPACE_ID",
        label: "默认空间 ID（spaceId，可选）",
        placeholder: "留空则检索全部个人空间",
        hint: "按文件名检索文件时限定在哪个空间；不知道就留空，会自动遍历全部个人空间。"
      }
    ];

    const LIST_FIELDS = [
      {
        key: "KB_LIB_IDS",
        label: "默认知识空间 libId（可选，0 个或多个）",
        placeholder: "输入 libId 后按回车，例如 0f3a…",
        hint: "填了以后，kb_ask / kb_search 在未显式指定 libIds 时只检索这些空间；留空表示不限定。"
      },
      {
        key: "KB_CATEGORY_IDS",
        label: "默认分类 categoryId（可选，0 个或多个）",
        placeholder: "输入 categoryId 后按回车，例如 7c1b…",
        hint: "对应知识库分类树里的分类 ID；留空表示不限分类。可与上面的 libId 同时使用。"
      },
      {
        key: "KB_DOC_IDS",
        label: "文件范围 docId（可选，0 个或多个）",
        placeholder: "输入 docId 后按回车，或用下方“按文件名检索”勾选添加",
        hint: "kb_ask / kb_search 默认只在这些文件里检索；留空表示不限文件。检索出来的文件 id 就是 docId。"
      }
    ];

    const KEY_HINT = "每个用户的公钥不同：粘贴自己的公钥（-----BEGIN PUBLIC KEY----- 开头），或点“选择公钥文件”选 .pem 文件；公钥只会保存在本机。";
    const SCOPE_HINT = "两项都可以留空：留空表示不限定检索范围，由模型每次调用时自行决定。";

    /** 召回参数（1.6.1）：留空 = 用桥接脚本内置默认值；占位符写的就是字段含义。 */
    const NUMBER_FIELDS = [
      {
        key: "KB_PAGE_SIZE",
        label: "每页显示结果数 pageSize（可选）",
        placeholder: "每页显示检索结果的最大数量",
        hint: "1~100 的整数；留空默认 20。只影响 kb_search 的分页大小。"
      },
      {
        key: "KB_EMBEDDING_TOP",
        label: "向量召回数 embeddingTop（可选）",
        placeholder: "向量检索召回数量",
        hint: "1~50 的整数；留空默认 20。调大召回更全，但更慢。"
      },
      {
        key: "KB_ES_TOP",
        label: "关键词召回数 esTop（可选）",
        placeholder: "关键词检索召回数量",
        hint: "0~50 的整数；留空默认 10。填 0 表示不做关键词召回。"
      },
      {
        key: "KB_THRESHOLD_SCORE",
        label: "文档召回阈值 thresholdScore（可选）",
        placeholder: "文档召回阈值",
        hint: "0~1 之间的小数；留空默认 0.3。调高只保留更相关的片段。"
      }
    ];

    /** 多关键词逻辑（接口文档 5.1）：and / or，留空不传。 */
    const KEYWORD_OPERATOR_FIELD = {
      key: "KB_KEYWORD_OPERATOR",
      label: "多关键词逻辑 keywordOperator（可选）",
      placeholder: "多关键词逻辑，常用 and 或 or。",
      hint: "and 表示关键词都要命中，or 表示命中其一即可；留空则不传，由服务端决定。"
    };

    /** 文件格式编号 → 中文名（与接口文档 5.2 的 format 枚举一致）。 */
    const FORMAT_LABELS = {
      1: "Word", 2: "Excel", 3: "PPT", 4: "PDF", 5: "TXT",
      6: "HTML", 7: "Markdown", 9: "FAQ"
    };

    function formatLabel(format) {
      return FORMAT_LABELS[format] || (format == null ? "" : "格式 " + format);
    }

    const styles = {
      wrap: {
        maxWidth: 720,
        display: "flex",
        flexDirection: "column",
        gap: 16,
        color: "var(--dsw-alias-label-primary)",
        fontSize: 13
      },
      title: { fontSize: 16, fontWeight: 600, margin: 0 },
      ver: { fontSize: 12, color: "var(--dsw-alias-label-tertiary)", margin: "4px 0 10px" },
      desc: { margin: 0, color: "var(--dsw-alias-label-tertiary)", lineHeight: "20px" },
      sectionTitle: { fontSize: 14, fontWeight: 600, margin: "8px 0 0" },
      toggleRow: {
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "12px 14px",
        border: "1px solid var(--dsw-alias-border-l2)",
        borderRadius: 10,
        background: "var(--dsw-alias-bg-layer-1)",
        cursor: "pointer"
      },
      toggle: { width: 18, height: 18, cursor: "pointer", margin: 0 },
      toggleLabel: { fontWeight: 600 },
      toggleState: { marginLeft: "auto", fontSize: 12, color: "var(--dsw-alias-label-tertiary)" },
      field: { display: "flex", flexDirection: "column", gap: 6 },
      label: { fontWeight: 600 },
      hint: { color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px" },
      input: {
        height: 36,
        border: "1px solid var(--dsw-alias-border-l2)",
        borderRadius: 8,
        padding: "0 12px",
        background: "var(--dsw-alias-bg-layer-1)",
        color: "var(--dsw-alias-label-primary)",
        fontSize: 13,
        outline: "none"
      },
      textarea: {
        minHeight: 108,
        border: "1px solid var(--dsw-alias-border-l2)",
        borderRadius: 8,
        padding: "8px 12px",
        background: "var(--dsw-alias-bg-layer-1)",
        color: "var(--dsw-alias-label-primary)",
        fontFamily: "Consolas, Menlo, monospace",
        fontSize: 12,
        lineHeight: "18px",
        resize: "vertical",
        outline: "none",
        boxSizing: "border-box"
      },
      file: { fontSize: 12, color: "var(--dsw-alias-label-tertiary)" },
      row: { display: "flex", gap: 8, alignItems: "center" },
      grow: { flex: 1 },
      chips: { display: "flex", flexWrap: "wrap", gap: 6 },
      chip: {
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 4px 2px 10px",
        borderRadius: 999,
        border: "1px solid var(--dsw-alias-border-l2)",
        background: "var(--dsw-alias-bg-layer-1)",
        fontFamily: "Consolas, Menlo, monospace",
        fontSize: 12
      },
      chipX: {
        border: "none",
        background: "transparent",
        cursor: "pointer",
        color: "var(--dsw-alias-label-tertiary)",
        fontSize: 13,
        lineHeight: 1,
        padding: "2px 6px"
      },
      actions: { display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" },
      primary: {
        height: 34,
        padding: "0 18px",
        borderRadius: 8,
        border: "none",
        cursor: "pointer",
        background: "var(--dsw-alias-state-business-primary)",
        color: "#fff",
        fontSize: 13
      },
      secondary: {
        height: 34,
        padding: "0 18px",
        borderRadius: 8,
        border: "1px solid var(--dsw-alias-border-l2)",
        cursor: "pointer",
        background: "transparent",
        color: "var(--dsw-alias-label-primary)",
        fontSize: 13
      },
      status: { margin: 0, color: "var(--dsw-alias-label-tertiary)" },
      statusError: { margin: 0, color: "var(--dsw-alias-state-error-primary)" },
      resultList: {
        display: "flex",
        flexDirection: "column",
        gap: 6,
        maxHeight: 240,
        overflowY: "auto",
        padding: "2px"
      },
      resultRow: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 10px",
        border: "1px solid var(--dsw-alias-border-l2)",
        borderRadius: 8,
        background: "var(--dsw-alias-bg-layer-1)"
      },
      resultTitle: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      resultMeta: {
        fontSize: 11,
        color: "var(--dsw-alias-label-tertiary)",
        fontFamily: "Consolas, Menlo, monospace"
      },
      checkbox: { width: 16, height: 16, margin: 0, cursor: "pointer" }
    };

    /** 与宿主半侧、Python 侧保持一致：去 BOM、去首尾空白、还原字面 \n。 */
    function normalizeKey(raw) {
      let text = String(raw == null ? "" : raw).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
      if (text.indexOf("\\n") !== -1 && text.indexOf("\n") === -1) {
        text = text.replace(/\\n/g, "\n");
      }
      return text.trim();
    }

    /** 把“逗号/空白分隔”的输入拆成 ID 数组（去空、去重、保序）。 */
    function splitIds(raw) {
      const parts = String(raw == null ? "" : raw).split(/[\s,，;；、]+/);
      const out = [];
      for (const part of parts) {
        const value = part.trim();
        if (!value || out.indexOf(value) !== -1) continue;
        out.push(value);
      }
      return out;
    }

    async function requestJson(path, options) {
      const response = await fetch(path, options);
      return response.json();
    }

    /** 标签式 ID 输入：输入框 + 「添加」，已有项显示为可删除的 chip。 */
    function ListEditor(props) {
      const [draft, setDraft] = React.useState("");
      const items = Array.isArray(props.value) ? props.value : [];
      const disabled = props.disabled;

      const add = () => {
        const adding = splitIds(draft);
        if (adding.length === 0) return;
        const next = items.slice();
        for (const id of adding) if (next.indexOf(id) === -1) next.push(id);
        props.onChange(next);
        setDraft("");
      };

      const removeAt = (index) => {
        props.onChange(items.filter((_, i) => i !== index));
      };

      return h("div", { style: styles.field },
        h("label", { style: styles.label }, props.label),
        items.length > 0
          ? h("div", { style: styles.chips }, items.map((id, index) => h("span", { key: id, style: styles.chip },
            id,
            h("button", {
              type: "button",
              style: styles.chipX,
              disabled,
              title: "移除",
              onClick: () => removeAt(index)
            }, "×")
          )))
          : null,
        h("div", { style: styles.row },
          h("input", {
            style: Object.assign({}, styles.input, styles.grow),
            value: draft,
            placeholder: props.placeholder,
            disabled,
            spellCheck: false,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                add();
              }
            }
          }),
          h("button", { type: "button", style: styles.secondary, disabled, onClick: add }, "添加")
        ),
        h("span", { style: styles.hint }, props.hint)
      );
    }

    /** 按文件名模糊检索文件，勾选后加入“文件范围”。 */
    function FileFinder(props) {
      const [keyword, setKeyword] = React.useState("");
      const [result, setResult] = React.useState(null);
      const [picked, setPicked] = React.useState([]);
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState("");
      const [isError, setIsError] = React.useState(false);
      const disabled = props.disabled;

      const search = async () => {
        const text = keyword.trim();
        if (!text) {
          setMessage("请输入文件名关键字");
          setIsError(true);
          return;
        }
        setBusy(true);
        setMessage("正在检索…");
        setIsError(false);
        try {
          const payload = await requestJson("/njcb-kb-mock/api/files/search", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              keyword: text,
              KB_BASE_URL: props.values.KB_BASE_URL,
              KB_APP_CODE: props.values.KB_APP_CODE,
              KB_LOGIN_NAME: props.values.KB_LOGIN_NAME,
              KB_PUBLIC_KEY: props.values.KB_PUBLIC_KEY,
              KB_SPACE_ID: props.values.KB_SPACE_ID,
              pageSize: 20
            })
          });
          if (payload && payload.ok) {
            setResult(payload);
            setPicked([]);
            setMessage(payload.count
              ? ("找到 " + payload.count + " 个文件，勾选后点“加入文件范围”")
              : "没有匹配的文件，换个关键字试试");
            setIsError(!payload.count);
          } else {
            setResult(null);
            setMessage((payload && payload.error) || "检索失败");
            setIsError(true);
          }
        } catch (error) {
          setResult(null);
          setMessage("检索失败：" + error);
          setIsError(true);
        } finally {
          setBusy(false);
        }
      };

      const toggle = (id) => {
        setPicked((prev) => prev.indexOf(id) === -1
          ? prev.concat(id)
          : prev.filter((item) => item !== id));
      };

      const addPicked = () => {
        if (!picked.length) return;
        props.onPick(picked);
        setPicked([]);
        setMessage("已加入文件范围（还没保存，记得点下方的“保存”）");
        setIsError(false);
      };

      const rows = (result && Array.isArray(result.list)) ? result.list : [];
      return h("div", { style: styles.field },
        h("div", { style: styles.row },
          h("input", {
            style: Object.assign({}, styles.input, styles.grow),
            value: keyword,
            placeholder: "输入文件名的一部分，例如“账户挂失”",
            disabled: disabled || busy,
            spellCheck: false,
            onChange: (event) => setKeyword(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                search();
              }
            }
          }),
          h("button", {
            type: "button",
            style: styles.secondary,
            disabled: disabled || busy,
            onClick: search
          }, busy ? "检索中…" : "检索文件")
        ),
        rows.length > 0
          ? h("div", { style: styles.resultList }, rows.map((item) => h("label", {
            key: String(item.id || item.title),
            style: styles.resultRow
          },
            h("input", {
              type: "checkbox",
              style: styles.checkbox,
              checked: picked.indexOf(String(item.id)) !== -1,
              disabled,
              onChange: () => toggle(String(item.id))
            }),
            h("span", { style: styles.resultTitle }, item.title || "（无标题）"),
            h("span", { style: styles.resultMeta }, formatLabel(item.format)),
            h("span", { style: styles.resultMeta }, String(item.id))
          )))
          : null,
        rows.length > 0
          ? h("div", { style: styles.actions },
            h("button", {
              type: "button",
              style: styles.secondary,
              disabled: disabled || picked.length === 0,
              onClick: addPicked
            }, "加入文件范围" + (picked.length ? "（" + picked.length + "）" : "")))
          : null,
        message ? h("span", { style: isError ? styles.statusError : styles.status }, message) : null,
        result && result.truncated
          ? h("span", { style: styles.hint },
            "结果较多，只显示了前 " + rows.length + " 个，请把关键字写得更具体些。")
          : null
      );
    }

    function KbConfigTab() {
      const [values, setValues] = React.useState(DEFAULT_VALUES);
      const [status, setStatus] = React.useState("");
      const [statusIsError, setStatusIsError] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [loaded, setLoaded] = React.useState(false);

      React.useEffect(() => {
        let alive = true;
        requestJson("/njcb-kb-mock/api/settings")
          .then((payload) => {
            if (alive && payload && payload.ok) {
              const settings = payload.settings || {};
              // 未配置过开关 = 关闭；把存储值统一成布尔，供 checkbox 使用。
              settings.KB_ENABLED = settings.KB_ENABLED === true || settings.KB_ENABLED === "true";
              // 已保存的值优先：settings 里显式写了空串，就保留空串（不把默认值硬塞回去）。
              setValues(Object.assign({}, DEFAULT_VALUES, settings));
            }
          })
          .catch(() => {
            if (alive) setStatus("无法读取现有配置（配置插件未生效？）");
          })
          .finally(() => {
            if (alive) setLoaded(true);
          });
        return () => { alive = false; };
      }, []);

      const update = (key, value) => {
        setValues((prev) => Object.assign({}, prev, { [key]: value }));
      };

      const readKeyFile = (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          update("KB_PUBLIC_KEY", normalizeKey(reader.result));
          setStatus("已从「" + file.name + "」读入公钥，记得点保存。");
          setStatusIsError(false);
        };
        reader.onerror = () => {
          setStatus("读取公钥文件失败：" + file.name);
          setStatusIsError(true);
        };
        reader.readAsText(file);
      };

      const save = async () => {
        setBusy(true);
        setStatus("正在保存…");
        setStatusIsError(false);
        try {
          const payload = await requestJson("/njcb-kb-mock/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(values)
          });
          if (payload && payload.ok) {
            setValues(payload.settings || values);
            setStatus("已保存，立即生效，无需重启 DSH。");
          } else {
            setStatus("保存失败：" + ((payload && payload.error) || "未知错误"));
            setStatusIsError(true);
          }
        } catch (error) {
          setStatus("保存失败：" + error);
          setStatusIsError(true);
        } finally {
          setBusy(false);
        }
      };

      const test = async () => {
        setBusy(true);
        setStatus("正在测试连接…");
        setStatusIsError(false);
        try {
          const payload = await requestJson("/njcb-kb-mock/api/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              KB_BASE_URL: values.KB_BASE_URL,
              KB_APP_CODE: values.KB_APP_CODE,
              KB_LOGIN_NAME: values.KB_LOGIN_NAME,
              KB_PUBLIC_KEY: values.KB_PUBLIC_KEY
            })
          });
          if (payload && payload.ok) {
            setStatus(payload.detail || ("连接成功：适配服务健康检查返回 " + (payload.status || "UP")));
          } else {
            setStatus("连接失败：" + ((payload && payload.error) || "未知错误"));
            setStatusIsError(true);
          }
        } catch (error) {
          setStatus("连接失败：" + error);
          setStatusIsError(true);
        } finally {
          setBusy(false);
        }
      };

      // 把检索到的文件 id 并进“文件范围”，重复的不再追加。
      const addDocs = (ids) => {
        const current = Array.isArray(values.KB_DOC_IDS) ? values.KB_DOC_IDS : [];
        const next = current.slice();
        for (const id of ids) if (next.indexOf(id) === -1) next.push(id);
        update("KB_DOC_IDS", next);
      };

      return h("div", { style: styles.wrap },
        h("h3", { style: styles.title }, "知识库接入配置"),
        h("p", { style: styles.ver }, "版本 D（1.7.2）· 适配 DSH 0.3.0-rc.3 及以上 · 总开关 + 公钥 + 检索范围 + 召回参数"),
        h("p", { style: styles.desc },
          "填写你自己的知识库连接信息（含公钥）。保存后，mcp__kb__* 工具立即使用新配置；",
          "不同用户可以使用不同的公钥与用户名。",
          "模拟库：数据来自本地 md 目录，不访问任何内网服务；工具面与真实 kb-config 1.7.2 一致，用于内网接入前的流程排练。"
        ),
        h("label", { style: styles.toggleRow },
          h("input", {
            type: "checkbox",
            style: styles.toggle,
            checked: !!values.KB_ENABLED,
            disabled: !loaded || busy,
            onChange: (event) => update("KB_ENABLED", event.target.checked)
          }),
          h("span", { style: styles.toggleLabel }, "启用知识库插件"),
          h("span", { style: styles.toggleState }, values.KB_ENABLED ? "已启用" : "已关闭")
        ),
        h("p", { style: styles.hint },
          "关闭后，模型对 mcp__kb__* 的任何调用都会被拒绝（工具仍会显示在列表里，方便随时再打开）；",
          "打开并保存后立即生效，无需重启 DSH。"
        ),
        TEXT_FIELDS.map((field) => h("div", { key: field.key, style: styles.field },
          h("label", { style: styles.label }, field.label),
          h("input", {
            style: styles.input,
            value: values[field.key] || "",
            placeholder: field.placeholder,
            disabled: !loaded || busy,
            spellCheck: false,
            onChange: (event) => update(field.key, event.target.value)
          }),
          h("span", { style: styles.hint }, field.hint)
        )),
        h("div", { key: "KB_PUBLIC_KEY", style: styles.field },
          h("label", { style: styles.label }, "公钥（publicKey）"),
          h("textarea", {
            style: styles.textarea,
            rows: 6,
            value: values.KB_PUBLIC_KEY || "",
            placeholder: "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A...\n-----END PUBLIC KEY-----",
            disabled: !loaded || busy,
            spellCheck: false,
            onChange: (event) => update("KB_PUBLIC_KEY", event.target.value)
          }),
          h("input", {
            type: "file",
            accept: ".pem,.pub,.txt,text/plain",
            style: styles.file,
            disabled: !loaded || busy,
            onChange: readKeyFile
          }),
          h("span", { style: styles.hint }, KEY_HINT)
        ),
        h("h4", { style: styles.sectionTitle }, "默认检索范围（可选）"),
        h("p", { style: styles.hint }, SCOPE_HINT),
        LIST_FIELDS.slice(0, 2).map((field) => h(ListEditor, {
          key: field.key,
          label: field.label,
          placeholder: field.placeholder,
          hint: field.hint,
          value: values[field.key],
          disabled: !loaded || busy,
          onChange: (next) => update(field.key, next)
        })),
        h("h4", { style: styles.sectionTitle }, "文件范围（可选）：按文件名检索"),
        h("p", { style: styles.hint },
          "输入文件名的一部分（如“账户挂失”）模糊检索，勾选后加入文件范围；",
          "保存后，模型默认只在这些文件里检索。检索用当前表单里的连接信息与公钥，可以先检索再保存。"),
        h(FileFinder, {
          values: values,
          disabled: !loaded || busy,
          onPick: addDocs
        }),
        h(ListEditor, {
          key: "KB_DOC_IDS",
          label: LIST_FIELDS[2].label,
          placeholder: LIST_FIELDS[2].placeholder,
          hint: LIST_FIELDS[2].hint,
          value: values.KB_DOC_IDS,
          disabled: !loaded || busy,
          onChange: (next) => update("KB_DOC_IDS", next)
        }),
        h("h4", { style: styles.sectionTitle }, "召回参数（可选）"),
        h("p", { style: styles.hint },
          "留空就用默认值；填了以后，kb_search / kb_ask 没显式传参时按这里的值走。"),
        NUMBER_FIELDS.map((field) => h("div", { key: field.key, style: styles.field },
          h("label", { style: styles.label }, field.label),
          h("input", {
            type: "number",
            style: styles.input,
            value: values[field.key] == null ? "" : String(values[field.key]),
            placeholder: field.placeholder,
            disabled: !loaded || busy,
            onChange: (event) => update(field.key, event.target.value)
          }),
          h("span", { style: styles.hint }, field.hint)
        )),
        h("div", { key: KEYWORD_OPERATOR_FIELD.key, style: styles.field },
          h("label", { style: styles.label }, KEYWORD_OPERATOR_FIELD.label),
          h("input", {
            style: styles.input,
            value: values[KEYWORD_OPERATOR_FIELD.key] || "",
            placeholder: KEYWORD_OPERATOR_FIELD.placeholder,
            disabled: !loaded || busy,
            spellCheck: false,
            onChange: (event) => update(KEYWORD_OPERATOR_FIELD.key, event.target.value)
          }),
          h("span", { style: styles.hint }, KEYWORD_OPERATOR_FIELD.hint)
        ),
        h("div", { style: styles.actions },
          h("button", { style: styles.primary, disabled: busy, onClick: save }, busy ? "请稍候…" : "保存"),
          h("button", { style: styles.secondary, disabled: busy, onClick: test }, "测试连接"),
          h("p", { style: statusIsError ? styles.statusError : styles.status }, status)
        ),
        h("p", { style: styles.hint },
          "说明：公钥只写入本机 $DSH_HOME/kb-mcp-mock/settings.json（Windows 下为反斜杠路径），不会发送到其它服务器；",
          "libId / categoryId / docId 只是默认值，模型单次调用时传参仍可覆盖。"
        )
      );
    }

    /** 注册“知识库配置（模拟）”设置页（DSH 0.3.x 的 settings.section；id 不能与内置页面重复）。 */
    function apply(ctx) {
      ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: "njcb-kb-mock-settings",
        order: 30,
        label: () => "知识库配置（模拟）"
      }, KbConfigTab));
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    return module.exports;
  }
});
