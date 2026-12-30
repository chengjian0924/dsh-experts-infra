/**
 * dsh-experts — Web client module (M7-1b read-only expert panel).
 *
 * Loaded by the host module table (the `dsh.client` section of package.json):
 * the lazy factory id equals the package name. React comes from the browser
 * module table — no bundler, no CDN, no second React. Zero build step, plain
 * ESM; locale dictionaries are inlined because the browser module table has
 * no JSON loader.
 *
 * Registers:
 * - `sidebar.panellist` icon (ownerProps: {size, active}) that selects
 * - the `main` panel keyed `dsh-experts` rendering the roster served by
 *   src/web.js at GET /api/dsh-experts/teams.
 *
 * M7-1b (2026-12-17) redesign — overview/detail two-level UI, roster search,
 * skeleton loading, escalation matrix, TEAM.md conventions, avatar stack.
 * Interaction patterns borrowed from the community dsh-agency-agents panel
 * (card grid + drill-down detail); all styling re-expressed with host theme
 * tokens per the dsh-doc client-module rules.
 *
 * M8 (2026-12-18) — the sidebar panel becomes a dsh-agency-agents-style
 * replica: stacked team rows, a host-Modal team detail, and per-team /
 * per-expert enable switches plus an edit dialog writing back through
 * ctx.configForms (seam S13: whole-array writes of disabledTeams /
 * disabledExperts / teamEdits, plus the M12 scalar write of collectorEnabled;
 * snapshot status 'unavailable' or a missing
 * configForms service degrades the panel to read-only). The engine folds
 * writes back into GET /api/dsh-experts/teams (disabled / edited /
 * disabledExperts fields); the form subscription refetches on every fold.
 *
 * Rules honored (docs/seams.md M7-1/S10/S12 台账): host theme tokens only
 * (--dsw-alias-*), every visible string through ctx.locale (zh/en inline),
 * effects owned by apply with disposers, no DOM outside this component, fetch
 * failure surfaces loudly with retry. One verified host client-package
 * import — the primitives Menu (declared in package.json dsh.client.external
 * so the module graph materializes it first; seam S12) — carries the
 * composer dropdown's portal, anchor positioning, outside-click and Escape
 * dismissal. Its body is custom children (the host cannot stack a tab bar
 * above its own search box), so the only local keyboard code is a native
 * arrow-key shield on the search field.
 * The composer '@' team menu (inputTriggers source below) is the one
 * deliberate exception to loud failure: the panel already owns error
 * reporting for the same route, so a failed menu fetch just yields an empty
 * list for that keystroke and is retried on the next '@'.
 * Namespaced CSS classes carry only what inline styles cannot (hover,
 * focus-visible, line-clamp, skeleton animation).
 */

window.__ModuleLoader__.load({
  id: 'dsh-experts',
  factory(require) {
    const React = require('react')
    const { createElement: h, Fragment, useEffect, useRef, useState } = React
    // Host dropdown primitive — the package.json dsh.client.external entry
    // makes the module graph arrive this package before this factory runs
    // (seam S12); icons inherit currentColor from the ui-theme sprite. The
    // host only registers these UI components as a plugin browser module from
    // 0.2.3 onward (`@deepseek-ai/dsh-client-ui-primitives/client`): on
    // 0.2.2-rc.5 the primitives package exports no `./client` bundle and never
    // declares `dsh.client`, so the require throws. That is a supported
    // degrade (plan A+), not a crash: the engine, sidebar icon, and the '@'
    // team menu keep working; only the rich management panel and the composer
    // tool-row chip need these host components, and both are gated on HOST_UI.
    let Menu, Button, Switch, Input, Modal
    let IconCloseOutlineRegular, IconChevronDownOutlineRegular
    let PRIMITIVES_CLIENT = null
    let HOST_UI = false
    try {
      PRIMITIVES_CLIENT = require('@deepseek-ai/dsh-client-ui-primitives/client')
      Menu = PRIMITIVES_CLIENT.Menu
      Button = PRIMITIVES_CLIENT.Button
      Switch = PRIMITIVES_CLIENT.Switch
      Input = PRIMITIVES_CLIENT.Input
      Modal = PRIMITIVES_CLIENT.Modal
      IconCloseOutlineRegular = PRIMITIVES_CLIENT.IconCloseOutlineRegular
      IconChevronDownOutlineRegular = PRIMITIVES_CLIENT.IconChevronDownOutlineRegular
      HOST_UI = typeof Menu === 'function' && typeof Modal === 'function'
    } catch {
      PRIMITIVES_CLIENT = null
      HOST_UI = false
    }
    // Multi-person team glyph, resolved with a version ladder: `IconAgentsOutlineMedium`
    // is 0.3.0-only, 0.2.3 ships `IconAgentPresetOutlineMedium`, and hosts with
    // neither (0.2.2, or a primitives bundle lacking both) fall back to an inline
    // SVG so the badge and the '@' menu team rows render on every supported version.
    const TeamIcon = pickHostIcon('IconAgentsOutlineMedium')
      || pickHostIcon('IconAgentPresetOutlineMedium')
      || TeamGlyphInline
    // A host icon component from the primitives/client module, or undefined when
    // that module is absent (0.2.2) — never a non-function that would break h().
    function pickHostIcon(name) {
      const icon = PRIMITIVES_CLIENT === null ? undefined : PRIMITIVES_CLIENT[name]
      return typeof icon === 'function' ? icon : undefined
    }
    // Inline two-person glyph, currentColor-driven, mirrors the host sprite icons.
    // Function declaration so TeamIcon above can reference it before this line.
    function TeamGlyphInline({ size = 16 }) {
      const s = Math.round(size)
      return h('svg', {
        viewBox: '0 0 24 24', width: s, height: s, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': 'true',
        style: { display: 'block' },
      },
        h('circle', { cx: 9, cy: 8, r: 3.2 }),
        h('path', { d: 'M3.5 19c0-3 2.5-4.8 5.5-4.8s5.5 1.8 5.5 4.8' }),
        h('circle', { cx: 17, cy: 9, r: 2.6 }),
        h('path', { d: 'M15.5 14.4c2.9.1 5 1.9 5 4.6' }))
    }

    const NS = 'dsh-experts'
    const API_URL = '/api/dsh-experts/teams'

    // ---------- inline dictionaries (flat dotted keys) ----------
    const ZH = {
      'panel.title': '专家团队',
      'panel.loading': '正在加载团队…',
      'panel.errorTitle': '团队加载失败',
      'panel.retry': '重试',
      'panel.refresh': '刷新',
      'filter.label': '状态筛选',
      'filter.all': '全部专家',
      'filter.enabled': '已启用',
      'filter.disabled': '已停用',
      'panel.expertCount': '位专家',
      'panel.noTeams': '暂未发现任何团队',
      'panel.noTeamsHint': '未发现任何内置团队：本面板只读取插件包内 teams/ 目录，请检查插件安装是否完整（或联系维护方）。',
      'panel.noMatch': '没有匹配的团队',
      'panel.noMatchHint': '换个关键词，或清空搜索查看全部团队。',
      'panel.noMatchExperts': '没有匹配的专家',
      'panel.noMatchExpertsHint': '换个关键词，或清空搜索查看全部专家。',
      'panel.degradedTitle': '需要更新 DeepSeek Harness',
      'panel.degradedBody': '专家团队管理面板依赖较新宿主提供的界面组件（DeepSeek Harness 0.2.3 起提供）。当前宿主版本较低，面板已降级为提示页。',
      'panel.degradedHint': '引擎与团队不受影响：在会话输入框键入 @ 仍可唤出专家团派遣菜单。升级 DeepSeek Harness 后，本页面自动恢复完整功能。',
      'panel.incomplete': '扫描被中断，下方列表可能不完整。',
      'panel.searchPlaceholder': '搜索团队、专家、职责…',
      'panel.searchClear': '清除搜索',
      'panel.searchHint': '按 / 聚焦搜索',
      'panel.headerHint': '在对话中输入 @ 召唤专家团队，或由任务按需自动推荐；本页可启停团队与专家、编辑人设卡。',
      'panel.tabExperts': '专家',
      'panel.tabTeams': '专家团',
      'panel.tabEnabled': '已启用',
      'ops.collector': '知识库缓存采集（experts-kb）',
      'ops.collectorOn': '开启后：专家调用结束由负责人惰性派遣 collector 子会话，把知识库摘要缓存进 experts-kb 空间，后续调用先读缓存；关闭则一切直查源知识库。三个空间（experts-kb / experts-wiki / experts-kb-state）由模型首用自动创建，无需手动预建；新建当轮只建不采，下一条消息起开始缓存',
      'ops.collectorNeedsSink': '需 wikiSink=mnemon（缓存写入依赖记忆空间）后才可开启',
      'ops.wikiLabel': '纪要写入：',
      'ops.wiki.none': '本会话尚无写入尝试（未出现专家轮次，或 wikiEnabled=false）',
      'ops.wiki.written': '最近一次已写入',
      'ops.wiki.chars': '（总结 {n} 字）',
      'ops.wiki.failed': '最近一次写入失败（记忆空间或 mnemon CLI 不可用，见 README P4）',
      'ops.wiki.rejected-redaction': '最近一次被脱敏规则拦下（未入库）',
      'ops.wiki.skipped-no-model': '最近一次跳过：无可用模型选择',
      'ops.wiki.skipped-no-trigger': '最近一次跳过：本轮未触发专家流程（累计 {n} 次）',
      'ops.wiki.skipped-turn-not-completed': '最近一次跳过：本轮未完成（中止或超时）',
      'ops.wiki.other': '最近一次：{outcome}',
      'ops.gateTitle': '需要 dsh-mnemon 插件',
      'ops.gateMissing': '知识库缓存采集要把摘要写入 dsh-mnemon 的记忆空间，但当前环境未安装 dsh-mnemon 插件。请先在「插件管理」安装 dsh-mnemon，再开启本开关；本次未写入任何配置。',
      'ops.gateDisabled': 'dsh-mnemon 插件已安装，但在当前环境中未启用。请先在「插件管理」启用 dsh-mnemon，再开启本开关；本次未写入任何配置。',
      'ops.gateUnknown': '无法查询插件清单（remote.pluginInventory 不可用），不能确认 dsh-mnemon 是否已安装并启用。为避免写入引擎必然拒绝的配置，本次未开启；请在「插件管理」确认 dsh-mnemon 后重试。',
      'ops.gateClose': '知道了',
      'ops.gateGo': '前往插件管理',
      'panel.viewTeam': '查看所属团队',
      'panel.workflow': '工作流',
      'panel.source': '来源',
      'panel.coordinator': '主持',
      'panel.specialist': '专家',
      'panel.modelHint': '模型',
      'panel.badPayload': '接口响应格式不符',
      'panel.readonly': '当前部署未开放插件配置写入：面板为只读模式。',
      'panel.writeFailed': '写入失败：{reason}',
      'panel.writeRejected': '宿主拒绝了本次写入，请稍后重试。',
      'panel.busy': '正在写入…',
      'team.enabled': '启用团队',
      'team.disabled': '已停用',
      'team.edited': '已编辑',
      'team.disableHint': '停用后，@ 提及与专家菜单不再出现。',
      'team.edit': '编辑团队',
      'team.view': '查看团队',
      'expert.edit': '编辑专家',
      'expert.editTitle': '编辑专家：{name}',
      'expert.bio': '简介',
      'expert.roster': '团队成员',
      'modal.close': '关闭',
      'detail.disabledExperts': '已停用专家',
      'detail.disabledExpertsEmpty': '没有已停用的专家。',
      'detail.reenable': '重新启用',
      'detail.expertEnabled': '启用专家',
      'detail.coordinatorLock': '团队负责人不可停用。',
      'edit.title': '编辑团队：{team}',
      'edit.intro': '团队简介',
      'edit.introEmpty': '该团队未填写描述。',
      'edit.rosterHint': '点击成员可打开其人设卡进行编辑。',
      'edit.whenToUse': '适用场景（单行）',
      'edit.expertCard': '{name} 人设卡',
      'edit.save': '保存',
      'edit.saving': '保存中…',
      'edit.cancel': '取消',
      'edit.overriddenChip': '提示词已覆盖',
      'edit.overriddenHint': '当前提示词是面板覆盖版，团队文件卡（experts/*.md）已被遮蔽；点「恢复文件卡」重新以文件为准。',
      'edit.restoreFileCard': '恢复文件卡',
      'edit.err.empty': '不能为空。',
      'edit.err.line': '只能单行，且不能包含竖线 |。',
      'edit.err.cardBytes': '人设卡超过 32768 字节上限。',
      'edit.err.cardFence': '人设卡不得包含 4 个及以上连续反引号开头的行。',
      'card.hit': '命中',
      'detail.roster': '花名册',
      'detail.rosterEmpty': '本团队没有专家数据。',
      'detail.escalation': '升级矩阵',
      'detail.escEmpty': '本团队未声明升级路由（单专家或平铺协作）。',
      'detail.conventions': '团队约定',
      'detail.knowledge': '知识通道',
      'detail.reportLanguage': '报告语言',
      'detail.skill': '技能',
      'detail.routes': '条升级路由',
      'detail.from': '触发专家',
      'detail.to': '升级到',
      'detail.when': '条件',
      'detail.priority': '优先级',
      'detail.invoke': '在会话中 @提及团队名，或输入技能名 {skill} 即可派遣本团队。',
      'composer.label': '专家',
      'composer.expertCount': '{count} 位专家',
      'composer.title': '选择专家团队，插入 @ 提及',
      'composer.searchPlaceholder': '搜索名称、领域或关键词',
      'composer.loading': '正在加载菜单…',
      'composer.emptyExperts': '暂无已启用专家，输入关键词查找。',
      'composer.emptyTeams': '暂无已启用专家团，输入关键词查找。',
      'composer.errorDetail': '菜单加载失败：{reason}',
      'composer.retryLoad': '重试',
      'composer.insertFailed': '未能插入：草稿已变化或正在提交',
      'composer.retryInsert': '重试插入',
      'lang.zh': '中文',
      'lang.en': 'English',
    }
    const EN = {
      'panel.title': 'Expert Teams',
      'panel.loading': 'Loading teams…',
      'panel.errorTitle': 'Failed to load teams',
      'panel.retry': 'Retry',
      'panel.refresh': 'Refresh',
      'filter.label': 'Status filter',
      'filter.all': 'All experts',
      'filter.enabled': 'Enabled',
      'filter.disabled': 'Disabled',
      'panel.expertCount': 'expert(s)',
      'panel.noTeams': 'No teams discovered',
      'panel.noTeamsHint': 'No bundled teams found: this panel only reads the plugin package teams/ directory. Check the plugin installation (or contact the maintainer).',
      'panel.noMatch': 'No matching teams',
      'panel.noMatchHint': 'Try different keywords, or clear the search to see all teams.',
      'panel.noMatchExperts': 'No matching experts',
      'panel.noMatchExpertsHint': 'Try different keywords, or clear the search to see all experts.',
      'panel.degradedTitle': 'Update DeepSeek Harness to open this panel',
      'panel.degradedBody': 'The expert-team management panel relies on UI components the host only exposes from DeepSeek Harness 0.2.3 onward. On this older host it is degraded to a notice.',
      'panel.degradedHint': 'The engine and teams are unaffected: typing @ in the composer still opens the expert-team dispatch menu. Upgrading DeepSeek Harness restores this page in full.',
      'panel.incomplete': 'The scan was interrupted; the list below may be incomplete.',
      'panel.searchPlaceholder': 'Search teams, experts, roles…',
      'panel.searchClear': 'Clear search',
      'panel.searchHint': 'Press / to focus search',
      'panel.headerHint': 'Type @ in a conversation to summon an expert team, or let tasks recommend one; enable, disable and edit teams and experts here.',
      'panel.tabExperts': 'Experts',
      'panel.tabTeams': 'Teams',
      'panel.tabEnabled': 'enabled',
      'ops.collector': 'KB cache collector (experts-kb)',
      'ops.collectorOn': 'When on: after an expert call the director lazily dispatches a collector sub-session that caches knowledge-base summaries into the experts-kb space; later calls read the cache first. When off, every query goes to the source library. The three spaces (experts-kb / experts-wiki / experts-kb-state) are auto-created by the model on first use — no manual provisioning; the first-use turn only provisions, caching starts on the next message',
      'ops.collectorNeedsSink': 'Requires wikiSink=mnemon (the cache writes through the memory-space sink)',
      'ops.wikiLabel': 'Digest writes: ',
      'ops.wiki.none': 'no write attempt in this session (no expert turn, or wikiEnabled=false)',
      'ops.wiki.written': 'last attempt written',
      'ops.wiki.chars': ' ({n}-char summary)',
      'ops.wiki.failed': 'last write failed (memory space or mnemon CLI unavailable — see README P4)',
      'ops.wiki.rejected-redaction': 'last summary blocked by redaction rules (not stored)',
      'ops.wiki.skipped-no-model': 'last attempt skipped: no model selection available',
      'ops.wiki.skipped-no-trigger': 'last attempt skipped: no expert trigger this turn ({n} so far)',
      'ops.wiki.skipped-turn-not-completed': 'last attempt skipped: turn did not complete (aborted or timed out)',
      'ops.wiki.other': 'last attempt: {outcome}',
      'ops.gateTitle': 'dsh-mnemon plugin required',
      'ops.gateMissing': 'The KB collector caches summaries into the dsh-mnemon memory spaces, but the dsh-mnemon plugin is not installed here. Install dsh-mnemon in the Plugin Manager first, then turn this switch on — no configuration was written.',
      'ops.gateDisabled': 'The dsh-mnemon plugin is installed but not enabled in this environment. Enable dsh-mnemon in the Plugin Manager first, then turn this switch on — no configuration was written.',
      'ops.gateUnknown': 'The plugin inventory could not be queried (remote.pluginInventory unavailable), so dsh-mnemon cannot be confirmed installed and enabled. The switch stayed off to avoid a write the engine would reject — verify dsh-mnemon in the Plugin Manager and retry.',
      'ops.gateClose': 'Got it',
      'ops.gateGo': 'Open Plugin Manager',
      'panel.viewTeam': 'View team',
      'panel.workflow': 'workflow',
      'panel.source': 'source',
      'panel.coordinator': 'lead',
      'panel.specialist': 'specialist',
      'panel.modelHint': 'model',
      'panel.badPayload': 'unexpected response shape',
      'panel.readonly': 'This deployment does not expose plugin settings writing: the panel is read-only.',
      'panel.writeFailed': 'Write failed: {reason}',
      'panel.writeRejected': 'The host refused this write; please retry shortly.',
      'panel.busy': 'Writing…',
      'team.enabled': 'Enable team',
      'team.disabled': 'Disabled',
      'team.edited': 'Edited',
      'team.disableHint': 'Disabled teams disappear from @ mentions and the expert menu.',
      'team.edit': 'Edit team',
      'team.view': 'View team',
      'expert.edit': 'Edit expert',
      'expert.editTitle': 'Edit expert: {name}',
      'expert.bio': 'Profile',
      'expert.roster': 'Team members',
      'modal.close': 'Close',
      'detail.disabledExperts': 'Disabled experts',
      'detail.disabledExpertsEmpty': 'No disabled experts.',
      'detail.reenable': 'Re-enable',
      'detail.expertEnabled': 'Enable expert',
      'detail.coordinatorLock': 'The team coordinator cannot be disabled.',
      'edit.title': 'Edit team: {team}',
      'edit.intro': 'Team intro',
      'edit.introEmpty': 'This team has no description yet.',
      'edit.rosterHint': 'Click a member to open their persona card.',
      'edit.whenToUse': 'When to use (single line)',
      'edit.expertCard': '{name} persona card',
      'edit.save': 'Save',
      'edit.saving': 'Saving…',
      'edit.cancel': 'Cancel',
      'edit.overriddenChip': 'Card overridden',
      'edit.overriddenHint': 'This persona is a panel override; the team file card is masked. Use “Restore file card” to follow the file again.',
      'edit.restoreFileCard': 'Restore file card',
      'edit.err.empty': 'Must not be empty.',
      'edit.err.line': 'Must be a single line without the pipe character |.',
      'edit.err.cardBytes': 'Persona card exceeds the 32768-byte limit.',
      'edit.err.cardFence': 'Persona card must not contain lines starting with 4+ backticks.',
      'card.hit': 'Matched',
      'detail.roster': 'Roster',
      'detail.rosterEmpty': 'No expert data for this team.',
      'detail.escalation': 'Escalation matrix',
      'detail.escEmpty': 'No escalation routes declared (single expert or flat collaboration).',
      'detail.conventions': 'Team conventions',
      'detail.knowledge': 'Knowledge channel',
      'detail.reportLanguage': 'Report language',
      'detail.skill': 'Skill',
      'detail.routes': 'escalation route(s)',
      'detail.from': 'From',
      'detail.to': 'To',
      'detail.when': 'When',
      'detail.priority': 'Priority',
      'detail.invoke': 'Mention the team name in the conversation, or type the skill name {skill} to dispatch it.',
      'composer.label': 'Experts',
      'composer.expertCount': '{count} experts',
      'composer.title': 'Pick an expert team and insert an @ mention',
      'composer.searchPlaceholder': 'Search names, domains or keywords',
      'composer.loading': 'Loading menu…',
      'composer.emptyExperts': 'No experts enabled yet — type keywords to search.',
      'composer.emptyTeams': 'No expert teams enabled yet — type keywords to search.',
      'composer.errorDetail': 'Menu failed to load: {reason}',
      'composer.retryLoad': 'Retry',
      'composer.insertFailed': 'Could not insert: draft changed or submitting',
      'composer.retryInsert': 'Retry insert',
      'lang.zh': 'Chinese',
      'lang.en': 'English',
    }

    // Live-bound translate; replaced by ctx.locale.bind(NS) in apply().
    let t = (key) => ZH[key] ?? key
    // npm identity of the memory-space plugin the collector writes through
    // (verified on this machine: ~/.dsh/profiles/desktop/node_modules/dsh-mnemon).
    const MNEMON_PLUGIN_ID = 'dsh-mnemon'
    // M12 plugin-gate probe; replaced in apply() with the ctx-bound version.
    let probeMnemonPlugin = async () => 'unknown'
    // M12.2 jump entry (2026-12-21 user ruling: navigate, never re-install):
    // bound in apply() only when the host provides the pluginNavigation
    // service; stays null otherwise and the gate modal renders without the
    // button — an honest degrade, never a dead control.
    let openMnemonPage = null

    /** t() with {placeholder} interpolation. */
    function tfmt(key, vars) {
      return t(key).replace(/\{(\w+)\}/g, (_, name) => (vars[name] === undefined ? `{${name}}` : String(vars[name])))
    }

    /** Locale-neutral diagnostics line for the engine-side schemastery probe
     *  (payload.liveConfig.probe): paths and outcomes are raw values. */
    function formatLiveConfigDetail(liveConfig) {
      if (liveConfig === null || typeof liveConfig !== 'object') return null
      if (liveConfig.available !== false) return null
      const probe = liveConfig.probe
      if (probe === null || typeof probe !== 'object') return null
      const parts = [`dshHome=${probe.dshHome ?? '?'}`]
      for (const candidate of Array.isArray(probe.candidates) ? probe.candidates : []) {
        if (candidate === null || typeof candidate !== 'object') continue
        const detail = candidate.error === undefined ? '' : ` (${candidate.error})`
        parts.push(`${candidate.path ?? '?'} → ${candidate.outcome ?? '?'}${detail}`)
      }
      return `schemastery: ${parts.join('；')}`
    }

    // ---------- card text helpers (plain string ops, no markdown engine) ----------
    /** User-facing team label: the Chinese displayName when the team declares
     *  one, else the kebab id. Locators (@mention code, keys) keep team.team. */
    function teamLabel(team) {
      return typeof team.displayName === 'string' && team.displayName !== '' ? team.displayName : team.team
    }

    function cardTitle(card) {
      if (typeof card !== 'string') return ''
      const first = card.split('\n', 1)[0] ?? ''
      const match = first.match(/[（(]\s*([^）)]*?)\s*[）)]\s*$/)
      return match ? match[1] : ''
    }

    function personaExcerpt(card, maxChars = 300) {
      if (typeof card !== 'string') return ''
      const marker = card.search(/^##\s+\S/m)
      const body = marker >= 0 ? card.slice(marker) : card
      const blocks = body.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean)
      const text = blocks.find((block) => !block.startsWith('#')) ?? ''
      return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text
    }

    /** Card summaries: one sentence, ≤50 chars, rendered in full (2026-12-18
     *  user request — cards carry a single short gist the card has room for;
     *  no "when to use" prose, no line-clamp cutting the sentence off; full
     *  text stays in the detail modal). Cuts at the first sentence ender
     *  (CJK 。！？…, latin ./!/? only when not inside a number), else falls
     *  back to a hard maxChars trim. */
    function oneSentence(text, maxChars = 50) {
      if (typeof text !== 'string') return ''
      let flat = text.replace(/\s+/g, ' ').trim()
      if (flat.startsWith('（') && flat.endsWith('）')) flat = flat.slice(1, -1).trim()
      let end = -1
      for (let i = 0; i < flat.length; i++) {
        const ch = flat[i]
        if (ch === '。' || ch === '！' || ch === '？' || ch === '…') { end = i; break }
        if ((ch === '.' || ch === '!' || ch === '?')
          && (i + 1 === flat.length || /\s/.test(flat[i + 1]))
          && !(ch === '.' && /\d/.test(flat[i - 1] ?? ''))) { end = i; break }
      }
      if (end < 0) {
        return flat.length > maxChars ? `${flat.slice(0, maxChars).trimEnd()}…` : flat
      }
      const sentence = flat.slice(0, end + 1).trim()
      return sentence.length > maxChars ? `${sentence.slice(0, maxChars).trimEnd()}…` : sentence
    }

    // ---------- shared styles (host tokens only) ----------
    const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
    // Host contract (AppFrame.module.css, 2026-12-18): the center column is
    // `overflow: hidden` and .mainPanel does not scroll — every main-slot
    // occupant owns its scroll container. PANEL is that container.
    const PANEL = {
      height: '100%', overflowY: 'auto', overscrollBehavior: 'contain', boxSizing: 'border-box',
      background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'inherit', fontSize: 14, lineHeight: 1.6,
    }
    // M13（2026-12-21，内网实拍 m00080）：原 920 居中列在 1920 屏 + 侧栏展开时
    // 主区约 1645px，两侧各空 360px，用户报「界面左右两侧有空隙」。改为流式铺满：
    // 宽度跟随主区，仅保留超宽屏的可读上限；卡片网格（GRID/TEAM_GRID）按宽度自动增列。
    // 宿主自己的插件页是 960 居中（dsh-client-ui-plugin-manager lib/client.js
    // .w6M7KW_page>*{max-width:960px}），本页是卡片工作台不是表单页，铺满更贴合用途。
    const SHELL = {
      width: '100%', maxWidth: 1680, margin: '0 auto',
      padding: '0 24px 40px', boxSizing: 'border-box',
    }
    const TITLE = { margin: 0, fontSize: 20, fontWeight: 700, color: 'var(--dsw-alias-label-primary)' }
    const MUTED = { color: 'var(--dsw-alias-label-secondary)', fontSize: 13 }
    const CHIP = {
      display: 'inline-block', fontSize: 11, lineHeight: '16px', padding: '2px 8px',
      borderRadius: 999, whiteSpace: 'nowrap',
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-secondary)',
    }
    const KBD = {
      fontSize: 10.5, lineHeight: '15px', padding: '0 5px', borderRadius: 4,
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-secondary)', fontFamily: MONO_FONT,
    }
    const BUTTON = {
      cursor: 'pointer', fontSize: 12, padding: '4px 10px', borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit',
    }
    const LINK_BUTTON = {
      cursor: 'pointer', border: 'none', background: 'none', padding: 0,
      color: 'var(--dsw-alias-brand-primary)', fontSize: 12, fontFamily: 'inherit',
    }
    const SEARCH = {
      display: 'flex', alignItems: 'center', gap: 6, width: 250, maxWidth: '100%',
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '3px 8px',
    }
    const GRID = {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 12,
    }
    // 专家团卡片专用网格（2026-12-18 用户「放大一点，一行两列就行」）：
    // M13 起改 auto-fill——旧 880 内容宽下仍是两列（880/436→2，保留该拍板），
    // 流式铺满后的宽屏自动增到三列；min(420px,100%) 下限防窄窗溢出。
    const TEAM_GRID = {
      display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(420px, 100%), 1fr))', gap: 16,
    }
    const EXPERT_ROW = { borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: 12, paddingTop: 12 }
    const CARD_BLOCK = {
      margin: '8px 0 0', padding: '10px 12px', borderRadius: 6,
      background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)',
      whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12.5, maxHeight: 360, overflow: 'auto',
    }
    const STATUS_BOX = {
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '18px 20px',
    }
    const ERROR_TEXT = { color: 'var(--dsw-alias-state-error-primary)', margin: '0 0 10px' }
    const WARN_TEXT = { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 13, margin: '0 0 12px' }
    // M8 team-row / dialog atoms (dsh-agency-agents replica, host tokens only)
    // M9 (2026-12-18, user mock image): header card + experts/teams tab cards.
    const HEADER_CARD = {
      margin: '16px 0 12px', padding: '18px 20px 16px', borderRadius: 12, boxSizing: 'border-box',
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)',
    }
    const HEADER_SUB = { ...MUTED, margin: '8px 0 0', fontSize: 12.5, maxWidth: 560 }
    const TABS_CARD = { display: 'flex', gap: 10, marginBottom: 12 }
    const TAB_BTN = {
      flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
      padding: '9px 14px', borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5,
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
    }
    const TAB_BTN_ON = {
      border: '1px solid var(--dsw-alias-brand-primary)', background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-brand-primary)',
    }
    const TAB_COUNT = { fontSize: 15, fontWeight: 700 }
    const TAB_ENABLED = { ...MUTED, fontSize: 12 }
    const FILTER_ROW = {
      display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '8px 10px', marginBottom: 14,
    }
    const EXPERT_CARD = {
      display: 'flex', flexDirection: 'column', gap: 10, boxSizing: 'border-box',
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '14px',
    }
    const EXPERT_HEAD = { display: 'flex', alignItems: 'flex-start', gap: 10 }
    const EXPERT_AVATAR = {
      width: 38, height: 38, borderRadius: 999, flexShrink: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }
    const CARD_FOOT = {
      display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
      marginTop: 'auto', paddingTop: 10, borderTop: '1px solid var(--dsw-alias-border-l1)',
    }
    const TEAM_ROW = {
      display: 'flex', alignItems: 'flex-start', gap: 14,
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 12,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '18px 20px',
    }
    // 2026-12-18 用户「团队卡片高度增大一点，现在有点不协调」：行高下限向专家卡
    // （头部+简介+底栏约 150px）看齐，描述段见 renderTeamRow 的两行 clamp。
    const TEAM_ROW_MIN_HEIGHT = 138
    const TEAM_ROW_META = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }
    const TEXTAREA = {
      display: 'block', width: '100%', boxSizing: 'border-box', margin: '6px 0 0',
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8,
      background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
      fontFamily: MONO_FONT, fontSize: 12, lineHeight: 1.55, padding: '8px 10px',
      resize: 'vertical', minHeight: 120,
    }
    const FIELD_LABEL = {
      display: 'block', margin: '16px 0 0', fontSize: 12.5, fontWeight: 600,
      color: 'var(--dsw-alias-label-primary)',
    }
    const FIELD_ERROR = { margin: '4px 0 0', fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }
    const NOTICE_BAR = {
      margin: '0 0 12px', padding: '8px 12px', borderRadius: 8, fontSize: 12.5,
      border: '1px solid var(--dsw-alias-state-warn-primary)',
      color: 'var(--dsw-alias-state-warn-primary)',
      background: 'var(--dsw-alias-bg-layer-1)',
    }
    const DISABLED_CHIP = { ...CHIP, fontStyle: 'italic' }
    const EDITED_CHIP = {
      ...CHIP, color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)',
    }
    // 编辑团队弹窗名单（2026-12-18 用户改版）：两列图标卡，头像底盘与专家卡
    // 同款（AVATAR_BASE + 彩色 tint 沿用 EXPERT_ICONS 的字面 hex 决定）。
    const EDIT_ROSTER_GRID = {
      display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, margin: '12px 0 0',
    }
    const EDIT_ROSTER_CELL = {
      display: 'flex', gap: 10, alignItems: 'flex-start', boxSizing: 'border-box',
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '10px 12px',
    }
    // Intro panel (edit dialog): badge + read-only description in one card.
    const INTRO_PANEL = {
      display: 'flex', gap: 12, alignItems: 'flex-start', boxSizing: 'border-box',
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 12,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '14px 16px',
    }

    // ---------- composer expert chip (M7-2b, conversation.input.left seam S11) ----------
    // Trigger mirrors the host permission-select chip idiom (height 28,
    // radius-sm, transparent background, hover fill, focus ring); the
    // dropdown is the host primitives Menu (seam S12), which owns portal
    // placement, outside-click and Escape dismissal; its body is custom
    // children (a tab bar above a search field), so the only local key code is
    // the search field's arrow shield. No local positioning or portal code.
    const COMPOSER_CHIP = {
      display: 'inline-flex', alignItems: 'center', gap: 4, height: 28,
      padding: '0 6px 0 12px', border: 'none', borderRadius: 'var(--dsw-radius-sm)',
      background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
      fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', fontWeight: 500,
      cursor: 'pointer', whiteSpace: 'nowrap', maxWidth: 180,
    }
    const COMPOSER_CHIP_LABEL = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }
    const ITEM_LINE = { display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }
    const ITEM_NAME = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
    const ITEM_CHIP = {
      ...CHIP, flexShrink: 0, color: 'var(--dsw-alias-brand-primary)',
      borderColor: 'var(--dsw-alias-brand-primary)',
    }
    // ---------- composer popover body (host Menu shell + custom children) ----------
    // The host primitives Menu (seam S12) supplies the portal, CSS-anchor
    // placement, outside-click and Escape dismissal; it cannot render a tab bar
    // above its own search box, so the body is custom children: a segmented
    // 专家/专家团 tab bar, a search field, then the filtered list. Only these
    // three blocks are rendered here; dismissal and placement stay the host's.
    const POPOVER = {
      display: 'flex', flexDirection: 'column', width: 288, height: 372,
      boxSizing: 'border-box', fontFamily: 'inherit',
      color: 'var(--dsw-alias-label-primary)',
    }
    const SEG = {
      display: 'flex', gap: 4, padding: 4, marginBottom: 8, borderRadius: 10,
      background: 'var(--dsw-alias-bg-layer-2)',
      border: '1px solid var(--dsw-alias-border-l1)', flexShrink: 0,
    }
    const SEG_BTN = {
      flex: '1 1 0', height: 30, border: 'none', borderRadius: 7, cursor: 'pointer',
      background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
      fontFamily: 'inherit', fontSize: 13, fontWeight: 600,
    }
    const SEG_BTN_ON = {
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
      boxShadow: '0 1px 3px rgba(0,0,0,.12)',
    }
    const POPOVER_SEARCH = {
      display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexShrink: 0,
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '5px 9px',
    }
    const POPOVER_INPUT = {
      flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent',
      color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit', fontSize: 13,
    }
    const POPOVER_LIST = {
      flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain',
      display: 'flex', flexDirection: 'column', gap: 2,
    }
    const POPOVER_HEAD = {
      padding: '8px 8px 3px', fontSize: 11.5, fontWeight: 700, letterSpacing: 0.2,
      color: 'var(--dsw-alias-label-caption)',
    }
    const POPOVER_ROW = {
      display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
      padding: '7px 8px', border: 'none', borderRadius: 8, cursor: 'pointer',
      background: 'transparent', color: 'inherit', fontFamily: 'inherit', fontSize: 13,
    }
    const POPOVER_EMPTY = { padding: '22px 10px', textAlign: 'center', ...MUTED }
    // ---------- namespaced CSS (hover/focus/clamp/animation only) ----------
    const CSS = [
      '@keyframes dsh-experts-pulse{0%,100%{opacity:.45}50%{opacity:1}}',
      '.dsh-experts-skel{animation:dsh-experts-pulse 1.15s ease-in-out infinite}',
      '.dsh-experts-tab:hover{border-color:var(--dsw-alias-border-l2)}',
      '.dsh-experts-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsh-experts-prow:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dsh-experts-prow:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.dsh-experts-pseg:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsh-experts-card{transition:transform .12s ease,border-color .12s ease,box-shadow .12s ease}',
      '.dsh-experts-card:hover{border-color:var(--dsw-alias-border-l2);transform:translateY(-1px);box-shadow:0 4px 14px rgba(0,0,0,.08)}',
      '.dsh-experts-card:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsh-experts-input:focus-within{border-color:var(--dsw-alias-brand-primary)}',
      '.dsh-experts-input input::placeholder{color:var(--dsw-alias-label-secondary)}',
      '.dsh-experts-btn:focus-visible,.dsh-experts-link:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dsh-experts-roster > .dsh-experts-row:first-child{border-top:none;margin-top:0;padding-top:0}',
      '.dsh-experts-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.dsh-experts-chip:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));outline:none}',
      '.dsh-experts-chip .dsh-experts-chevron{display:inline-flex;transition:transform .15s ease;color:var(--dsw-alias-label-caption)}',
      '.dsh-experts-chip[aria-expanded="true"] .dsh-experts-chevron{transform:rotate(180deg)}',
      '.dsh-experts-teamrow{transition:border-color .12s ease,opacity .12s ease}',
      '.dsh-experts-editcell{-webkit-appearance:none;appearance:none;font:inherit;color:inherit;text-align:left;cursor:pointer}',
      '.dsh-experts-editcell:hover{border-color:var(--dsw-alias-border-l2)}',
      '.dsh-experts-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      // Host Modal ships a min(380px,100%) card (Modal.module.css .dialog); the
      // className prop lands on that shell. Widen detail/edit dialogs so the
      // 13-expert roster and persona cards breathe; max-height:100% keeps the
      // card inside the root padding box per the host sizing contract.
      '.dsh-experts-modal{width:min(920px,100%);max-height:100%}',
      // Scroll contract: inside the host .content (edit dialogs) and inside the
      // headless wrapper's content stand-in (detail dialog) the body is the
      // flexed middle child — flex sizing beats the old 74vh cap so tall
      // rosters never outgrow the card shell.
      '.dsh-experts-modal-body{flex:1 1 auto;overflow:auto;min-height:0}',
      // M12.2 headless detail dialog: the host close button (28px rounded
      // square, transparent, secondary label, hover bg) mirrored exactly from
      // Modal.module.css .UClBqW_close — headless mode drops the host chrome,
      // the owner draws its own (asar evidence 2026-12-21).
      '.dsh-experts-modal-close{border-radius:var(--dsw-radius-sm);cursor:pointer;width:28px;height:28px;color:var(--dsw-alias-label-secondary);background:0 0;border:none;justify-content:center;align-items:center;padding:0;flex:none;display:inline-flex}',
      '@media (hover:hover){.dsh-experts-modal-close:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
    ].join('\n')

    // ---------- glyphs ----------
    function SidebarIcon(owner = {}) {
      const size = Number(owner.size) > 0 ? Number(owner.size) : 24
      const active = owner.active === true
      const color = active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)'
      const stroke = { fill: 'none', stroke: color, strokeWidth: 1.7, strokeLinecap: 'round' }
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true', style: { display: 'block' } },
        h('circle', { cx: 8.6, cy: 8.2, r: 3.3, ...stroke }),
        h('path', { d: 'M2.6 19.6c0-3.3 2.7-6 6-6s6 2.7 6 6', ...stroke }),
        h('circle', { cx: 16.6, cy: 9, r: 2.6, ...stroke }),
        h('path', { d: 'M16.3 14.5c2.8.4 4.9 2.5 4.9 5.1', ...stroke }),
      )
    }

    /**
     * Colored lucide glyph for one expert, keyed by internal expert id.
     * Unknown ids (other teams) fall back to a neutral user glyph. Display
     * text stays the Chinese persona title; the id only picks the picture.
     */
    function ExpertGlyph({ expertId, size = 16 }) {
      const glyph = EXPERT_ICONS[expertId] ?? FALLBACK_ICON
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: glyph.color, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', style: { display: 'block', flexShrink: 0 },
      }, glyph.elems.map(([tag, attrs]) => h(tag, attrs)))
    }

    // 专家图标：lucide-static v1.94.0（ISC 许可，https://lucide.dev/），
    // 2026-12-18 用户拍板为每位专家配彩色图标；按专家 id 映射（id 为内部协议）。
    const EXPERT_ICONS = {
      'director': { icon: 'crown', color: '#f59e0b', elems: [["path",{"d":"M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"}],["path",{"d":"M5 21h14"}]] },
      'general-admin': { icon: 'clipboard-list', color: '#6366f1', elems: [["rect",{"width":"8","height":"4","x":"8","y":"2","rx":"1","ry":"1"}],["path",{"d":"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"}],["path",{"d":"M12 11h4"}],["path",{"d":"M12 16h4"}],["path",{"d":"M8 11h.01"}],["path",{"d":"M8 16h.01"}]] },
      'platform-rd': { icon: 'layers', color: '#3b82f6', elems: [["path",{"d":"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"}],["path",{"d":"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"}],["path",{"d":"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"}]] },
      'data-arch': { icon: 'network', color: '#06b6d4', elems: [["rect",{"x":"16","y":"16","width":"6","height":"6","rx":"1"}],["rect",{"x":"2","y":"16","width":"6","height":"6","rx":"1"}],["rect",{"x":"9","y":"2","width":"6","height":"6","rx":"1"}],["path",{"d":"M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"}],["path",{"d":"M12 12V8"}]] },
      'retail-data': { icon: 'store', color: '#ec4899', elems: [["path",{"d":"M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5"}],["path",{"d":"M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244"}],["path",{"d":"M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05"}]] },
      'corp-data': { icon: 'building-2', color: '#1e40af', elems: [["path",{"d":"M10 12h4"}],["path",{"d":"M10 8h4"}],["path",{"d":"M14 21v-3a2 2 0 0 0-4 0v3"}],["path",{"d":"M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"}],["path",{"d":"M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"}]] },
      'public-data': { icon: 'globe', color: '#10b981', elems: [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"}],["path",{"d":"M2 12h20"}]] },
      'ai-innovation': { icon: 'brain-circuit', color: '#a855f7', elems: [["path",{"d":"M12 13h4"}],["path",{"d":"M12 18h6a2 2 0 0 1 2 2v1"}],["path",{"d":"M12 8h8"}],["path",{"d":"M12 9a4.17 4.17 0 0 1-3 4"}],["path",{"d":"M16 8V5a2 2 0 0 1 2-2"}],["path",{"d":"M6 18a4 4 0 0 1-2-7.465"}],["path",{"d":"M6.004 5.125a4 4 0 0 0-2.526 5.77"}],["path",{"d":"M6.294 6.294A3 3 0 1 1 12 5v13a4 4 0 1 1-7.967-.518"}],["circle",{"cx":"16","cy":"13","r":".5","fill":"currentColor"}],["circle",{"cx":"18","cy":"3","r":".5","fill":"currentColor"}],["circle",{"cx":"20","cy":"21","r":".5","fill":"currentColor"}],["circle",{"cx":"20","cy":"8","r":".5","fill":"currentColor"}]] },
      'data-product': { icon: 'package', color: '#f97316', elems: [["path",{"d":"M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"}],["path",{"d":"M12 22V12"}],["polyline",{"points":"3.29 7 12 12 20.71 7"}],["path",{"d":"m7.5 4.27 9 5.15"}]] },
      'data-analytics': { icon: 'chart-column', color: '#22c55e', elems: [["path",{"d":"M3 3v16a2 2 0 0 0 2 2h16"}],["path",{"d":"M18 17V9"}],["path",{"d":"M13 17V5"}],["path",{"d":"M8 17v-3"}]] },
      'data-governance': { icon: 'shield-check', color: '#ef4444', elems: [["path",{"d":"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"}],["path",{"d":"m9 12 2 2 4-4"}]] },
      'data-asset': { icon: 'database', color: '#eab308', elems: [["path",{"d":"M3 5v14a9 3 0 0 0 18 0V5"}],["path",{"d":"M3 12a9 3 0 0 0 18 0"}]] },
      'data-model': { icon: 'boxes', color: '#8b5cf6', elems: [["path",{"d":"M2.97 12.92A2 2 0 0 0 2 14.63v3.24a2 2 0 0 0 .97 1.71l3 1.8a2 2 0 0 0 2.06 0L12 19v-5.5l-5-3z"}],["path",{"d":"m7 16.5-4.74-2.85"}],["path",{"d":"m7 16.5 5-3"}],["path",{"d":"M7 16.5v5.17"}],["path",{"d":"M12 13.5V19l3.97 2.38a2 2 0 0 0 2.06 0l3-1.8a2 2 0 0 0 .97-1.71v-3.24a2 2 0 0 0-.97-1.71L17 10.5z"}],["path",{"d":"m17 16.5-5-3"}],["path",{"d":"m17 16.5 4.74-2.85"}],["path",{"d":"M17 16.5v5.17"}],["path",{"d":"M7.97 4.42A2 2 0 0 0 7 6.13v4.37l5 3 5-3V6.13a2 2 0 0 0-.97-1.71l-3-1.8a2 2 0 0 0-2.06 0z"}],["path",{"d":"M12 8 7.26 5.15"}],["path",{"d":"m12 8 4.74-2.85"}],["path",{"d":"M12 13.5V8"}]] },
    }
    const FALLBACK_ICON = { icon: 'user-round', color: '#94a3b8', elems: [["circle",{"cx":"12","cy":"8","r":"5"}],["path",{"d":"M20 21a8 8 0 0 0-16 0"}]] }

    /** Small status glyphs for the empty / no-match / error notices. */
    function NoticeGlyph({ kind }) {
      const color = kind === 'error' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-secondary)'
      const stroke = { fill: 'none', stroke: color, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }
      return h('svg', { viewBox: '0 0 24 24', width: 30, height: 30, 'aria-hidden': 'true', style: { display: 'block', margin: '0 auto' } },
        kind === 'error'
          ? h('path', { d: 'M12 4 21 19.5 H3 Z', ...stroke })
          : kind === 'nomatch'
            ? h('path', { d: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z M15.5 15.5 20 20 M4 20 20 4', ...stroke })
            : h('circle', { cx: 12, cy: 12, r: 9, ...stroke, strokeDasharray: '3 3' }),
        kind === 'error' ? h('path', { d: 'M12 10v4.5 M12 17.2v.1', ...stroke }) : null,
      )
    }

    // ---------- small pieces ----------
    // One badge per team instead of an expert avatar stack: the stack ate ~150px
    // of the title row and squeezed the name to a vertical sliver (user report
    // 2026-12-18). Literal hex gradient — alias tokens carry no team palette
    // (same precedent as EXPERT_ICONS); IconAgentsOutlineMedium is the host
    // multi-person glyph (seam S12). Shared by the sidebar team cards (46px)
    // and the composer dropdown team rows (20px, 2026-12-18 user request: the
    // dropdown icon must match the card icon — TeamGlyph is gone).
    function TeamBadgeMark({ size = 46, title }) {
      return h('span', {
        style: {
          width: size, height: size, borderRadius: Math.round(size * 0.26), flexShrink: 0,
          boxSizing: 'border-box',
          display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ffffff',
          background: 'linear-gradient(135deg, #6a7cf5, #22b8cf)',
        },
        title: title === undefined || title === '' ? undefined : title,
        'aria-hidden': 'true',
      }, h(TeamIcon, { size: Math.round(size * 0.52) }))
    }

    function renderTeamBadge(experts) {
      const list = Array.isArray(experts) ? experts : []
      const roster = list.map((expert) => cardTitle(expert?.card) || expert?.id).filter(Boolean).join(' · ')
      return h(TeamBadgeMark, { size: 46, title: roster })
    }

    const PRIORITY_COLORS = {
      P0: 'var(--dsw-alias-state-error-primary)',
      P1: 'var(--dsw-alias-state-warn-primary)',
      P2: 'var(--dsw-alias-brand-primary)',
    }

    function PriorityBadge({ priority }) {
      const color = PRIORITY_COLORS[priority] ?? 'var(--dsw-alias-label-secondary)'
      return h('span', {
        style: {
          display: 'inline-block', fontSize: 10.5, fontWeight: 600, lineHeight: '16px',
          padding: '1px 8px', borderRadius: 999, whiteSpace: 'nowrap',
          border: `1px solid ${color}`, color,
        },
      }, String(priority))
    }

    function SearchIcon() {
      const stroke = { fill: 'none', stroke: 'var(--dsw-alias-label-secondary)', strokeWidth: 1.7, strokeLinecap: 'round' }
      return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': 'true', style: { flexShrink: 0, display: 'block' } },
        h('circle', { cx: 6.8, cy: 6.8, r: 4.6, ...stroke }),
        h('path', { d: 'M10.4 10.4 14 14', ...stroke }),
      )
    }

    function SearchBox({ query, onQuery, inputRef }) {
      return h('div', { className: 'dsh-experts-input', style: SEARCH },
        h(SearchIcon),
        h('input', {
          ref: inputRef, type: 'text', value: query,
          placeholder: t('panel.searchPlaceholder'), 'aria-label': t('panel.searchPlaceholder'),
          onChange: (event) => onQuery(event.target.value),
          style: {
            flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent',
            color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit', fontSize: 13,
          },
        }),
        query === '' ? null : h('button', {
          type: 'button', className: 'dsh-experts-link', style: { ...LINK_BUTTON, fontSize: 14, lineHeight: 1 },
          'aria-label': t('panel.searchClear'), onClick: () => onQuery(''),
        }, '×'),
        h('kbd', { style: KBD, title: t('panel.searchHint'), 'aria-hidden': 'true' }, '/'),
      )
    }

    /** M9 header card: title + usage hint, no external badges or feedback links. */
    function HeaderCard() {
      return h('div', { style: HEADER_CARD },
        h('h1', { style: TITLE }, t('panel.title')),
        h('p', { style: HEADER_SUB }, t('panel.headerHint')),
      )
    }

    /** M9 tab cards: experts / teams, each with total + enabled counts. */
    function TabsCard({ tab, onTab, counts }) {
      const tabButton = (key, label, total, enabled) => h('button', {
        type: 'button',
        className: 'dsh-experts-tab',
        'data-tab': key,
        style: tab === key ? { ...TAB_BTN, ...TAB_BTN_ON } : TAB_BTN,
        'aria-pressed': tab === key,
        onClick: () => onTab(key),
      },
        h('span', { style: { fontWeight: 600 } }, label),
        h('span', { style: TAB_COUNT }, String(total)),
        h('span', { style: TAB_ENABLED }, `${t('panel.tabEnabled')} ${enabled}`),
      )
      return h('div', { style: TABS_CARD, role: 'group', 'aria-label': t('panel.title') },
        tabButton('experts', t('panel.tabExperts'), counts.expertTotal, counts.expertEnabled),
        tabButton('teams', t('panel.tabTeams'), counts.teamTotal, counts.teamEnabled),
      )
    }

    /** M12 ops row: the experts-kb collector master switch (live volatile key,
     *  src/schema.js Config). Read value comes from the settings snapshot —
     *  after a write the form subscription refetches and the switch follows.
     *  Gated on wikiSink=mnemon, read from the TEAMS PAYLOAD, never the
     *  snapshot: the host projects only volatile fields into a settings-form
     *  snapshot (volatileForm/projectForm, seam S13), so snapshot.value.wikiSink
     *  is structurally undefined and the switch would stay grey forever — the
     *  server echoes its effective config as `wikiSink` instead (src/web.js).
     *  A payload without the key (old server) fails closed: not ready. The
     *  engine would fail loud at compose time (config.js liveCollectorEnabled)
     *  anyway, but the panel never offers a write it knows the engine will
     *  reject (宪法红线 2 surfaces as a clear tooltip).
     *  M12.1 (2026-12-21): turning it on additionally probes the plugin
     *  inventory — a missing/disabled dsh-mnemon opens the gate modal instead
     *  of writing, and `probing` keeps the switch from double-firing mid-probe. */
    function OpsBar({ writable, busy, collectorOn, sinkReady, probing, onToggle }) {
      // Read-only deployments show no write affordances anywhere (same rule as
      // the row switches); the readonly notice line covers the why.
      if (!writable) return null
      return h('div', {
        style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '2px 2px 10px' },
      },
        h(Switch, {
          checked: collectorOn === true,
          // Belt on top of the host's disabled guard: a write the engine would
          // reject (config.js liveCollectorEnabled) never leaves the panel.
          onChange: (next) => {
            if (sinkReady) onToggle(next)
          },
          label: t('ops.collector'),
          title: sinkReady ? t('ops.collectorOn') : t('ops.collectorNeedsSink'),
          disabled: busy === true || !sinkReady || probing === true,
        }),
      h('span', { style: { ...MUTED, fontSize: 12 } },
        sinkReady ? t('ops.collectorOn') : t('ops.collectorNeedsSink')),
    )
  }

    /** M3 ops hint (2026-12-23): the last wiki write outcome plus per-outcome
     *  counters, served as `wikiOps` by src/web.js. It answers the internal-network
     *  question「为什么记忆空间里没有东西」at a glance — a hint only: it never
     *  gates anything and an absent key renders nothing. */
    const WIKI_OUTCOME_KEYS = {
      written: 'ops.wiki.written',
      failed: 'ops.wiki.failed',
      'rejected-redaction': 'ops.wiki.rejected-redaction',
      'skipped-no-model': 'ops.wiki.skipped-no-model',
      'skipped-no-trigger': 'ops.wiki.skipped-no-trigger',
      'skipped-turn-not-completed': 'ops.wiki.skipped-turn-not-completed',
    }

    function WikiOpsLine({ wikiOps }) {
      if (wikiOps === undefined || wikiOps === null || typeof wikiOps !== 'object') return null
      const counts = wikiOps.counts && typeof wikiOps.counts === 'object' ? wikiOps.counts : {}
      const outcome = typeof wikiOps.lastOutcome === 'string' ? wikiOps.lastOutcome : ''
      const attempts = Object.keys(WIKI_OUTCOME_KEYS).reduce((sum, key) => sum + (Number(counts[key]) || 0), 0)
      const style = { ...MUTED, fontSize: 12, margin: '0 2px 8px' }
      if (attempts === 0 && outcome === '') {
        return h('p', { style }, `${t('ops.wikiLabel')}${t('ops.wiki.none')}`)
      }
      const text = tfmt(WIKI_OUTCOME_KEYS[outcome] ?? 'ops.wiki.other', {
        n: String(Number(counts['skipped-no-trigger']) || 0),
        outcome: outcome || 'unknown',
      })
      // 只有成功写入才有正文字数可言；`lastChars` 缺席（旧载荷）时不显示括号，
      // 绝不把 null 当 0 渲染成「（0 字）」。
      const chars = outcome === 'written' && typeof wikiOps.lastChars === 'number' && Number.isFinite(wikiOps.lastChars)
        ? tfmt('ops.wiki.chars', { n: String(wikiOps.lastChars) })
        : ''
      return h('p', { style }, `${t('ops.wikiLabel')}${text}${chars}`)
    }

    /** M9 filter card: the search box plus the refresh action. */
    /** Status filter dropdown right of the search box (host Menu primitive,
     *  seam S12). Open state lives in ExpertsPanel so the hook order of this
     *  direct-call component tree stays constant across render phases. */
    function StatusFilter({ value, open, onToggleOpen, onChange }) {
      const label = value === 'enabled' ? t('filter.enabled')
        : value === 'disabled' ? t('filter.disabled')
        : t('filter.all')
      const anchor = h('button', {
        type: 'button', className: 'dsh-experts-btn',
        style: { ...BUTTON, display: 'inline-flex', alignItems: 'center', gap: 6 },
        'aria-haspopup': 'menu', 'aria-expanded': open === true,
        'aria-label': t('filter.label'), title: t('filter.label'),
        onClick: () => onToggleOpen(),
      },
        h('span', null, label),
        h(IconChevronDownOutlineRegular, { size: 14, className: 'dsh-experts-chevron' }),
      )
      return h(Menu, {
        open: open === true,
        anchor,
        onClose: () => onToggleOpen(),
        onSelect: (id) => {
          if (id === 'all' || id === 'enabled' || id === 'disabled') onChange(id)
          onToggleOpen()
        },
        items: [
          { id: 'all', label: t('filter.all') },
          { id: 'enabled', label: t('filter.enabled') },
          { id: 'disabled', label: t('filter.disabled') },
        ],
        side: 'bottom',
        align: 'start',
        portal: true,
      })
    }

    function FilterRow({ query, onQuery, onReload, inputRef, busy, statusFilter, statusOpen, onToggleStatusOpen, onStatusFilter }) {
      return h('div', { style: FILTER_ROW },
        SearchBox({ query, onQuery, inputRef }),
        StatusFilter({
          value: statusFilter, open: statusOpen,
          onToggleOpen: onToggleStatusOpen, onChange: onStatusFilter,
        }),
        h('div', { style: { flex: 1 } }),
        h('button', {
          type: 'button', className: 'dsh-experts-btn', style: BUTTON,
          onClick: onReload, disabled: busy === true,
        }, t('panel.refresh')),
      )
    }

    function SkeletonGrid() {
      return h('div', { role: 'status', 'aria-label': t('panel.loading'), style: GRID },
        Array.from({ length: 6 }, (_, index) => h('div', {
          key: index, className: 'dsh-experts-skel',
          style: {
            height: 152, borderRadius: 10,
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
          },
        })),
      )
    }

    function NoticeBox({ kind, title, hint, action }) {
      return h('div', { style: { ...STATUS_BOX, textAlign: 'center', padding: '30px 20px' } },
        h(NoticeGlyph, { kind }),
        h('h2', { style: { margin: '12px 0 0', fontSize: 14.5, fontWeight: 600 } }, title),
        hint === undefined ? null
          : h('p', { style: { ...MUTED, margin: '6px auto 0', maxWidth: 420, fontSize: 12.5 } }, hint),
        action === undefined ? null : h('div', { style: { marginTop: 14 } }, action),
      )
    }

    // ---------- M8 write-layer helpers (configForms seam S13) ----------
    // Whole-array writes only: the engine contract has no incremental
    // mutation, so every toggle or edit-dialog commit rewrites the full
    // disabledTeams / disabledExperts / teamEdits value from the snapshot.
    const EXPERT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/
    const CARD_MAX_BYTES = 32768
    const CARD_FENCE_RE = /^`{4,}/m

    function expertKey(teamId, expertId) {
      return `${teamId}/${expertId}`
    }

    /** Protocol field gate: non-empty, single line, no pipe. */
    function validateLineField(value) {
      if (value === '') return 'edit.err.empty'
      if (/\r|\n/.test(value) || value.includes('|')) return 'edit.err.line'
      return null
    }

    /** Persona-card gate: non-empty, byte budget, no 4+ backtick fences. */
    function validateCard(card) {
      if (card === '') return 'edit.err.empty'
      if (new TextEncoder().encode(card).length > CARD_MAX_BYTES) return 'edit.err.cardBytes'
      if (CARD_FENCE_RE.test(card)) return 'edit.err.cardFence'
      return null
    }

    /** Team-level draft: only fields whose value diverges from the payload are
     *  validated and sent — untouched fields never block a save. The team
     *  description left this dialog on 2026-12-18 (user redesign: the dialog
     *  carries whenToUse only); persona cards are validated per-expert in the
     *  expert dialog instead. */
    function validateDraft(draft) {
      const errors = {}
      if (draft.whenToUse !== draft.origWhenToUse) {
        const err = validateLineField(draft.whenToUse)
        if (err !== null) errors.whenToUse = err
      }
      return errors
    }

    function nextDisabledList(current, key, disable) {
      const list = Array.isArray(current) ? current.filter((item) => item !== key) : []
      return disable ? [...list, key] : list
    }

    function upsertTeamEdit(current, teamId, patch) {
      const list = Array.isArray(current) ? [...current] : []
      const index = list.findIndex((item) => item?.team === teamId)
      if (index === -1) return [...list, { team: teamId, ...patch }]
      list[index] = { ...list[index], ...patch, team: teamId }
      return list
    }

    /** Per-expert card write: merges {id, card} into the team's existing
     *  experts list by id (upsertTeamEdit would replace the whole array and
     *  silently drop other experts' stored edits — this must not). */
    function upsertExpertEdit(current, teamId, expertId, card) {
      const list = Array.isArray(current) ? [...current] : []
      const index = list.findIndex((item) => item?.team === teamId)
      const entry = index === -1 ? { team: teamId } : list[index]
      const kept = (Array.isArray(entry.experts) ? entry.experts : []).filter((edit) => edit?.id !== expertId)
      const next = { ...entry, experts: [...kept, { id: expertId, card }] }
      if (index === -1) return [...list, next]
      list[index] = next
      return list
    }

    /** Per-expert card restore (2026-12-22 user ruling: overrides must be
     *  reversible from the panel): drops this expert's {id, card} entry so the
     *  file card becomes the source again. Removing the last expert edit also
     *  drops a now-fieldless team entry — a bare {team} object would still
     *  flip the team's `edited` chip (overlay.js `edited: overlay !== null`). */
    function removeExpertEdit(current, teamId, expertId) {
      const list = Array.isArray(current) ? [...current] : []
      const index = list.findIndex((item) => item?.team === teamId)
      if (index === -1) return list
      const entry = list[index]
      const stored = Array.isArray(entry.experts) ? entry.experts : []
      const kept = stored.filter((edit) => edit?.id !== expertId)
      if (kept.length === stored.length) return list
      const next = { ...entry }
      if (kept.length === 0) delete next.experts
      else next.experts = kept
      if (Object.keys(next).length === 1) {
        list.splice(index, 1)
        return list
      }
      list[index] = next
      return list
    }

    // ---------- M8 panel atoms (plain render helpers) ----------
    // Every interactive atom (Switch / Button / Input / textarea / the Modal
    // nodes themselves) is produced directly by these helpers into the
    // ExpertsPanel tree: the in-repo test harness expands one component
    // deep, and the panel tests drive exactly those atoms.

    const AVATAR_BASE = {
      width: 26, height: 26, borderRadius: 999, flexShrink: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }

    function renderRosterRow(expert, opts) {
      const isLead = expert.role === 'coordinator'
      const title = cardTitle(expert.card)
      const excerpt = personaExcerpt(expert.card)
      const glyph = EXPERT_ICONS[expert.id] ?? FALLBACK_ICON
      return h('div', { className: 'dsh-experts-row', style: EXPERT_ROW },
        h('div', { style: { display: 'flex', gap: 10, alignItems: 'flex-start' } },
          h('span', {
            style: {
              ...AVATAR_BASE,
              // Per-expert identity tint: the alias tokens carry no per-expert
              // palette, so the colored icons (user 2026-12-18) use literal hex.
              background: `${glyph.color}1F`,
              ...(isLead ? { border: `1.5px solid ${glyph.color}` } : { border: `1px solid ${glyph.color}55` }),
            },
            'aria-hidden': 'true',
          }, h(ExpertGlyph, { expertId: expert.id, size: 15 })),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: 13.5 } }, title !== '' ? title : expert.id),
              h('span', {
                style: isLead
                  ? { ...CHIP, color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' }
                  : CHIP,
              }, isLead ? t('panel.coordinator') : t('panel.specialist')),
              expert.modelHint === undefined ? null
                : h('span', { style: CHIP }, `${t('panel.modelHint')}: ${expert.modelHint}`),
              expert.overridden === true ? h('span', { style: EDITED_CHIP }, t('edit.overriddenChip')) : null,
            ),
            excerpt === '' ? null : h('p', { style: { ...MUTED, margin: '6px 0 0' } }, excerpt),
          ),
          opts.writable ? h(Switch, {
            checked: true,
            onChange: (next) => opts.onToggle(expert.id, next),
            label: t('detail.expertEnabled'),
            title: isLead ? t('detail.coordinatorLock') : t('team.disableHint'),
            disabled: isLead || opts.busy === true,
          }) : null,
        ),
      )
    }

    function renderDisabledRow(entry, opts) {
      const glyph = EXPERT_ICONS[entry.id] ?? FALLBACK_ICON
      // Display layer is Chinese-first (2026-12-18 user ruling): the payload
      // carries the persona card for disabled entries too; the raw id is the
      // last-resort fallback for card-less legacy payloads only.
      const title = cardTitle(entry.card)
      const label = title !== '' ? title
        : (typeof entry.role === 'string' && entry.role !== '' ? entry.role : String(entry.id))
      const excerpt = personaExcerpt(entry.card)
      return h('div', { className: 'dsh-experts-row', style: { ...EXPERT_ROW, opacity: 0.6 } },
        h('div', { style: { display: 'flex', gap: 10, alignItems: 'flex-start' } },
          h('span', {
            style: { ...AVATAR_BASE, background: `${glyph.color}1F`, border: `1px dashed ${glyph.color}55` },
            'aria-hidden': 'true',
          }, h(ExpertGlyph, { expertId: entry.id, size: 15 })),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: 13.5 } }, label),
              h('span', { style: DISABLED_CHIP }, t('team.disabled')),
            ),
            excerpt === '' ? null : h('p', { style: { ...MUTED, margin: '6px 0 0' } }, excerpt),
          ),
          opts.writable ? h(Switch, {
            checked: false,
            onChange: (next) => opts.onEnable(entry.id, next),
            label: t('detail.reenable'),
            disabled: opts.busy === true,
          }) : null,
        ),
      )
    }

    function EscalationTable({ escalations }) {
      const rows = Array.isArray(escalations) ? escalations : []
      if (rows.length === 0) {
        return h('p', { style: { ...MUTED, margin: 0 } }, t('detail.escEmpty'))
      }
      const th = {
        textAlign: 'left', fontWeight: 500, color: 'var(--dsw-alias-label-secondary)',
        fontSize: 12, padding: '6px 12px 6px 0', borderBottom: '1px solid var(--dsw-alias-border-l2)',
      }
      const td = {
        padding: '8px 12px 8px 0', borderBottom: '1px solid var(--dsw-alias-border-l1)',
        fontSize: 12.5, verticalAlign: 'top',
      }
      return h('div', { style: { overflowX: 'auto' } },
        h('table', { style: { width: '100%', borderCollapse: 'collapse' } },
          h('thead', null, h('tr', null,
            h('th', { style: th }, t('detail.from')),
            h('th', { style: th }, t('detail.to')),
            h('th', { style: th }, t('detail.when')),
            h('th', { style: th }, t('detail.priority')),
          )),
          h('tbody', null, rows.map((row, index) => h('tr', { key: `${row?.from}-${row?.to}-${index}` },
            h('td', { style: td }, String(row?.from ?? '?')),
            h('td', { style: td }, String(row?.to ?? '?')),
            h('td', { style: td }, String(row?.when ?? '')),
            h('td', { style: td }, row?.priority === undefined ? '?' : h(PriorityBadge, { priority: row.priority })),
          ))),
        ),
      )
    }

    const SECTION_HEAD = {
      margin: '24px 0 10px', fontSize: 13.5, fontWeight: 600,
      color: 'var(--dsw-alias-label-primary)',
    }
    const CHIP_ROW = { display: 'flex', flexWrap: 'wrap', gap: 6, margin: '10px 0 0' }
    const OK_CHIP = {
      color: 'var(--dsw-alias-state-success-primary)',
      borderColor: 'var(--dsw-alias-state-success-primary)',
    }

    /** Team detail dialog (host Modal). Roster rows and disabled-expert rows
     *  carry per-expert switches; the footer owns edit / reset / close. */
    function renderDetailModal(team, opts) {
      const experts = Array.isArray(team.experts) ? team.experts : []
      const disabledExperts = Array.isArray(team.disabledExperts) ? team.disabledExperts : []
      // Display layer: the roster is always title-first. The coordinator line
      // and the escalation matrix render persona titles; ids stay internal.
      const titleOf = (id) => {
        const found = experts.find((expert) => expert.id === id)
        return found === undefined ? String(id) : (cardTitle(found.card) || String(id))
      }
      const escalations = (Array.isArray(team.escalations) ? team.escalations : []).map((row) => ({
        ...row,
        ...(row?.from === undefined ? {} : { from: titleOf(row.from) }),
        ...(row?.to === undefined ? {} : { to: titleOf(row.to) }),
      }))
      // m03659: the count line lives under the title now (icon + title + count
      // form one 44px-tall header block); the body keeps its original order.
      const countLine = `${experts.length} ${t('panel.expertCount')}`
        + (escalations.length > 0 ? ` · ${escalations.length} ${t('detail.routes')}` : '')
        + ` · ${t('panel.coordinator')}: ${titleOf(team.coordinator)}`
      return h(Modal, {
        open: true,
        onClose: opts.onClose,
        // Host Modal declares `title: string` and feeds it straight to the
        // dialog's aria-label (ModalBaseProps JSDoc, asar 2026-12-21 — the old
        // JSX title leaked "[object Object]" there). The badge header below is
        // self-drawn in headless mode instead; headless keeps mask, Escape and
        // footer, drops only the host header/close chrome (closeLabel must go).
        title: `${teamLabel(team)} · ${countLine}`,
        headless: true,
        className: 'dsh-experts-modal',
        footer: h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
          opts.writable
            ? h(Button, { variant: 'primary', onClick: opts.onEdit }, t('team.edit'))
            : null,
          h(Button, { variant: 'ghost', onClick: opts.onClose }, t('modal.close')),
        ),
      },
        // .content stand-in: the host renders header+body inside one column
        // (no gap between them; the .dialog gap:20 only spaces footer), so the
        // self-drawn header and the scrolling body share this wrapper.
        h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0, flex: '1 1 auto', minHeight: 0 } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '22px 24px 12px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 } },
            h(TeamBadgeMark, { size: 44 }),
            h('div', { style: { display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 4, height: 44, minWidth: 0 } },
              h('span', { style: { fontSize: 16, fontWeight: 600, lineHeight: 1.25, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                teamLabel(team)),
              h('span', { style: { ...MUTED, fontSize: 12.5, lineHeight: 1.25 } }, countLine),
            ),
          ),
          h('button', { type: 'button', className: 'dsh-experts-modal-close', onClick: opts.onClose, 'aria-label': t('modal.close') },
            h(IconCloseOutlineRegular, { size: 14 })),
        ),
        h('div', { className: 'dsh-experts-modal-body', style: { padding: '0 24px', display: 'flex', flexDirection: 'column', minWidth: 0 } },
        team.description === undefined || team.description === '' ? null
          : h('p', { style: { margin: 0, fontSize: 13.5, lineHeight: 1.7, wordBreak: 'break-word' } },
            team.description),
        h('div', { style: CHIP_ROW },
          h('span', { style: CHIP }, `${t('panel.workflow')}: ${team.workflow ?? '?'}`),
          team.skillName === undefined ? null : h('span', { style: CHIP }, `${t('detail.skill')}: ${team.skillName}`),
          team.source === undefined ? null : h('span', { style: CHIP }, `${t('panel.source')}: ${team.source}`),
          typeof team.rank === 'number' ? h('span', { style: CHIP }, `rank ${team.rank}`) : null,
          team.reportLanguage === undefined ? null
            : h('span', { style: { ...CHIP, ...OK_CHIP } }, `${t('detail.reportLanguage')}: ${t(`lang.${team.reportLanguage}`)}`),
          team.knowledge?.mcp?.server === undefined ? null
            : h('span', { style: { ...CHIP, ...OK_CHIP } }, `${t('detail.knowledge')}: ${team.knowledge.mcp.server}`),
          team.edited === true ? h('span', { style: EDITED_CHIP }, t('team.edited')) : null,
          team.disabled === true ? h('span', { style: DISABLED_CHIP }, t('team.disabled')) : null,
        ),
        team.whenToUse === undefined || team.whenToUse === '' ? null
          : h('p', { style: { ...MUTED, margin: '10px 0 0', fontStyle: 'italic' } }, team.whenToUse),
        h('h3', { style: SECTION_HEAD }, t('detail.roster')),
        experts.length === 0
          ? h('p', { style: { ...MUTED, margin: 0 } }, t('detail.rosterEmpty'))
          : h('div', { className: 'dsh-experts-roster' },
            experts.map((expert) => renderRosterRow(expert, {
              writable: opts.writable, busy: opts.busy === true,
              onToggle: (expertId, next) => opts.onToggleExpert(team, expertId, next),
            }))),
        opts.writable ? h(Fragment, null,
          h('h3', { style: SECTION_HEAD }, t('detail.disabledExperts')),
          disabledExperts.length === 0
            ? h('p', { style: { ...MUTED, margin: 0 } }, t('detail.disabledExpertsEmpty'))
            : h('div', { className: 'dsh-experts-roster' },
              disabledExperts.map((entry) => renderDisabledRow(entry, {
                writable: opts.writable, busy: opts.busy === true,
                onEnable: (expertId, next) => opts.onEnableExpert(team, expertId, next),
              }))),
        ) : null,
        h('h3', { style: SECTION_HEAD }, t('detail.escalation')),
        h(EscalationTable, { escalations }),
        team.teamProse === undefined || team.teamProse === '' ? null : h(Fragment, null,
          h('h3', { style: SECTION_HEAD }, t('detail.conventions')),
          h('pre', { style: CARD_BLOCK }, team.teamProse),
        ),
        team.skillName === undefined ? null
          : h('p', { style: { ...MUTED, fontSize: 12, margin: '18px 0 0' } }, tfmt('detail.invoke', { skill: team.skillName })),
        ),
        ),
      )
    }

    /** Edit dialog (2026-12-18 second-round redesign): Chinese team name in the
     *  title; team intro (read-only) on top, whenToUse below it, then the roster
     *  as a two-column icon grid. Clicking a member opens that expert's persona
     *  dialog on top of this one — the team draft stays alive underneath. */
    function renderEditModal(draft, errors, opts) {
      const nameOf = (expert) => cardTitle(expert.card) || expert.id
      return h(Modal, {
        open: true,
        onClose: opts.onCancel,
        title: tfmt('edit.title', { team: draft.teamName }),
        closeLabel: t('modal.close'),
        className: 'dsh-experts-modal',
        contentClassName: 'dsh-experts-modal-body',
        footer: h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
          h(Button, { variant: 'ghost', onClick: opts.onCancel }, t('edit.cancel')),
          h(Button, { variant: 'primary', onClick: opts.onSave, disabled: opts.saving === true },
            opts.saving === true ? t('edit.saving') : t('edit.save')),
        ),
      },
        // Intro panel (2026-12-18): same gradient team mark as the sidebar
        // cards (TeamBadgeMark, the one badge shared with the composer rows),
        // heading + read-only description in a bordered panel mirroring the
        // roster cells below.
        h('div', { style: { ...INTRO_PANEL, margin: '2px 0 0' } },
          h(TeamBadgeMark, { size: 40 }),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('h3', { style: { ...SECTION_HEAD, margin: 0 } }, t('edit.intro')),
            draft.description === ''
              ? h('p', { style: { ...MUTED, margin: '6px 0 0', fontSize: 12, lineHeight: 1.6 } },
                t('edit.introEmpty'))
              : h('p', { style: { margin: '6px 0 0', fontSize: 13, lineHeight: 1.65, wordBreak: 'break-word' } },
                draft.description),
          ),
        ),
        h('label', { style: FIELD_LABEL }, t('edit.whenToUse')),
        h(Input, {
          type: 'text', value: draft.whenToUse,
          onChange: (event) => opts.onField('whenToUse', event.target.value),
          'aria-label': t('edit.whenToUse'),
        }),
        errors?.whenToUse === undefined ? null : h('p', { style: FIELD_ERROR }, t(errors.whenToUse)),
        h('h3', { style: { ...SECTION_HEAD, margin: '18px 0 0' } }, t('expert.roster')),
        h('p', { style: { ...MUTED, margin: '6px 0 0', fontSize: 12 } }, t('edit.rosterHint')),
        draft.experts.length === 0
          ? h('p', { style: { ...MUTED, margin: '10px 0 0' } }, '—')
          : h('div', { style: EDIT_ROSTER_GRID },
            draft.experts.map((expert) => {
              const glyph = EXPERT_ICONS[expert.id] ?? FALLBACK_ICON
              const isLead = expert.role === 'coordinator'
              const gist = oneSentence(personaExcerpt(expert.card) || String(expert.role ?? ''))
              return h('button', {
                key: expert.id,
                type: 'button',
                className: 'dsh-experts-editcell',
                style: EDIT_ROSTER_CELL,
                'data-open-expert': expert.id,
                onClick: () => opts.onOpenExpert(expert),
              },
                h('span', {
                  style: {
                    ...AVATAR_BASE, width: 34, height: 34,
                    background: `${glyph.color}1F`,
                    ...(isLead ? { border: `1.5px solid ${glyph.color}` } : { border: `1px solid ${glyph.color}55` }),
                  },
                  'aria-hidden': 'true',
                }, h(ExpertGlyph, { expertId: expert.id, size: 17 })),
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                    h('strong', { style: { fontSize: 13, wordBreak: 'break-word' } }, nameOf(expert)),
                    isLead ? h('span', {
                      style: { ...CHIP, color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' },
                    }, t('panel.coordinator')) : null,
                  ),
                  gist === '' ? null : h('p', {
                    style: { ...MUTED, margin: '4px 0 0', fontSize: 12, lineHeight: 1.55 },
                  }, gist),
                ),
              )
            }),
          ),
      )
    }

    /** Per-expert dialog (2026-12-18 user request): profile chips + excerpt on
     *  top, this expert's own config (persona card) below — nothing about the
     *  rest of the roster. Save writes one {id, card} merged into the team's
     *  teamEdits entry via upsertExpertEdit. */
    function renderExpertEditModal(draft, error, opts) {
      const glyph = EXPERT_ICONS[draft.expertId] ?? FALLBACK_ICON
      return h(Modal, {
        open: true,
        onClose: opts.onCancel,
        title: tfmt('expert.editTitle', { name: draft.title }),
        closeLabel: t('modal.close'),
        className: 'dsh-experts-modal',
        contentClassName: 'dsh-experts-modal-body',
        footer: h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
          // 2026-12-22: the card override must be reversible from the panel —
          // restoring drops this expert's teamEdits entry (file card wins again).
          draft.overridden === true
            ? h('div', { style: { marginRight: 'auto' } },
              h(Button, { variant: 'ghost', onClick: opts.onRestore, disabled: opts.saving === true },
                t('edit.restoreFileCard')))
            : null,
          h(Button, { variant: 'ghost', onClick: opts.onCancel }, t('edit.cancel')),
          h(Button, { variant: 'primary', onClick: opts.onSave, disabled: opts.saving === true },
            opts.saving === true ? t('edit.saving') : t('edit.save')),
        ),
      },
        // 简介区：彩色头像（与专家卡同款 glyph 底盘）+ 名字 + 状态 chips，
        // 2026-12-18 用户「删掉该专家配置标题与提示行，重新排版美化，复用卡片图标」。
        h('h3', { style: SECTION_HEAD }, t('expert.bio')),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 10 } },
          h('span', {
            style: {
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 46, height: 46, borderRadius: '50%', flexShrink: 0,
              background: `${glyph.color}1F`,
              ...(draft.isLead
                ? { border: `1.5px solid ${glyph.color}` }
                : { border: `1px solid ${glyph.color}55` }),
            },
            'aria-hidden': 'true',
          }, h(ExpertGlyph, { expertId: draft.expertId, size: 24 })),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontWeight: 600, fontSize: 16, wordBreak: 'break-word' } }, draft.title),
            h('div', { style: { display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' } },
              h('span', { style: CHIP }, draft.teamName),
              h('span', {
                style: draft.isLead
                  ? { ...CHIP, color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' }
                  : CHIP,
              }, draft.isLead ? t('panel.coordinator') : t('panel.specialist')),
              draft.modelHint === undefined ? null : h('span', { style: CHIP }, `${t('panel.modelHint')}: ${draft.modelHint}`),
              draft.disabled === true ? h('span', { style: DISABLED_CHIP }, t('team.disabled')) : null,
              draft.overridden === true ? h('span', { style: EDITED_CHIP }, t('edit.overriddenChip')) : null,
            ),
          ),
        ),
        h('p', {
          style: { ...MUTED, margin: '12px 0 0', fontSize: 13, lineHeight: 1.7, wordBreak: 'break-word', minHeight: 0 },
          title: draft.origCard,
        }, personaExcerpt(draft.card || draft.origCard, 600)),
        draft.overridden === true
          ? h('p', {
            style: { ...MUTED, margin: '12px 0 0', fontSize: 12.5, lineHeight: 1.6, wordBreak: 'break-word', minHeight: 0 },
          }, t('edit.overriddenHint'))
          : null,
        h('div', { style: { height: 1, background: 'var(--dsw-alias-border-l1)', margin: '18px 0 0' } }),
        h('label', { style: { ...FIELD_LABEL, display: 'flex', alignItems: 'center', gap: 7 } },
          h('span', {
            'aria-hidden': 'true',
            style: { width: 8, height: 8, borderRadius: '50%', background: glyph.color, flexShrink: 0 },
          }),
          tfmt('edit.expertCard', { name: draft.title }),
        ),
        h('textarea', {
          className: 'dsh-experts-textarea', style: TEXTAREA, rows: 12,
          value: draft.card,
          onChange: (event) => opts.onCard(event.target.value),
          'aria-label': tfmt('expert.editTitle', { name: draft.title }),
        }),
        error === null || error === undefined ? null : h('p', { style: FIELD_ERROR }, t(error)),
      )
    }

    // ---------- overview ----------
    /**
     * M9 expert card (experts tab): one roster expert or one individually
     * disabled entry of its team. Disabled entries carry no card in the
     * payload, so the body falls back to the role text — same convention as
     * renderDisabledRow in the detail modal; display stays Chinese-first.
     */
    function renderExpertCard(row, opts) {
      const team = row.team
      const expert = row.expert
      const isLead = expert.role === 'coordinator'
      const teamDisabled = team.disabled === true
      const off = row.disabled === true || teamDisabled
      const name = cardTitle(expert.card) || expert.id
      // Disabled cards carry their persona card too (overlay.js), so the body
      // is the gist for every row; card-less legacy payloads render no body.
      // One sentence on the card (2026-12-18 user request); full persona text
      // remains in the detail modal and the hover title.
      const excerpt = personaExcerpt(expert.card)
      const body = oneSentence(excerpt)
      const glyph = EXPERT_ICONS[expert.id] ?? FALLBACK_ICON
      return h('div', {
        key: `${team.team}/${expert.id}`,
        className: 'dsh-experts-card',
        style: { ...EXPERT_CARD, ...(off ? { opacity: 0.6 } : {}) },
      },
        h('div', { style: EXPERT_HEAD },
          h('span', {
            style: {
              ...EXPERT_AVATAR,
              // Per-expert identity tint: alias tokens carry no per-expert
              // palette, so the colored icons use literal hex (as in roster rows).
              background: `${glyph.color}1F`,
              ...(isLead ? { border: `1.5px solid ${glyph.color}` } : { border: `1px solid ${glyph.color}55` }),
            },
            'aria-hidden': 'true',
          }, h(ExpertGlyph, { expertId: expert.id, size: 18 })),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontWeight: 600, fontSize: 14, wordBreak: 'break-word' } }, name),
            h('div', { style: { display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' } },
              h('span', {
                style: isLead
                  ? { ...CHIP, color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' }
                  : CHIP,
              }, isLead ? t('panel.coordinator') : t('panel.specialist')),
              expert.modelHint === undefined ? null : h('span', { style: CHIP }, `${t('panel.modelHint')}: ${expert.modelHint}`),
              row.disabled === true ? h('span', { style: DISABLED_CHIP }, t('team.disabled')) : null,
              expert.overridden === true ? h('span', { style: EDITED_CHIP }, t('edit.overriddenChip')) : null,
            ),
          ),
          opts.writable ? h(Switch, {
            checked: !teamDisabled && row.disabled !== true,
            onChange: (next) => opts.onToggle(team, expert.id, next),
            label: t('detail.expertEnabled'),
            title: isLead ? t('detail.coordinatorLock') : t('team.disableHint'),
            disabled: isLead || teamDisabled || opts.busy === true,
          }) : null,
        ),
        body === '' ? null : h('p', { style: { ...MUTED, margin: 0, minHeight: 0, wordBreak: 'break-word' }, title: excerpt }, body),
        h('div', { style: CARD_FOOT },
          h('span', { style: CHIP }, teamLabel(team)),
          h('div', { style: { flex: 1 } }),
          // 2026-12-18 用户：底栏应是「编辑专家」（打开该专家自己的弹窗），
          // 查看团队只保留给只读态。
          opts.writable === true && typeof opts.onEditExpert === 'function'
            ? h(Button, { variant: 'ghost', size: 'sm', onClick: () => opts.onEditExpert(row) }, t('expert.edit'))
            : h(Button, { variant: 'ghost', size: 'sm', onClick: () => opts.onOpenTeam(team.team) }, t('panel.viewTeam')),
        ),
      )
    }

    /** Overview row (2026-12-18 用户 m03448: 卡片主体不再可点): a static card
     *  with a right-side enable switch (configForms writes) and a bottom-row
     *  查看团队 button that opens the detail modal — editing lives inside the
     *  modal footer only. Disabled teams render dimmed. */
    function renderTeamRow(team, matchedExpertNames, opts) {
      const experts = Array.isArray(team.experts) ? team.experts : []
      const escalations = Array.isArray(team.escalations) ? team.escalations : []
      const disabled = team.disabled === true
      return h('div', {
        className: 'dsh-experts-teamrow',
        style: { ...TEAM_ROW, flexDirection: 'column', alignItems: 'stretch', gap: 12, minHeight: TEAM_ROW_MIN_HEIGHT, ...(disabled ? { opacity: 0.55 } : {}) },
      },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 } },
              renderTeamBadge(experts),
              h('span', {
                style: {
                  flex: '0 1 auto', minWidth: 0, fontSize: 17, fontWeight: 600,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                },
              }, teamLabel(team)),
              team.edited === true ? h('span', { style: { ...EDITED_CHIP, flexShrink: 0 } }, t('team.edited')) : null,
              disabled ? h('span', { style: { ...DISABLED_CHIP, flexShrink: 0 } }, t('team.disabled')) : null,
              h('span', { style: { ...CHIP, flexShrink: 0 } }, team.workflow ?? '?'),
            ),
            // Full description, clamped to two lines (2026-12-18 用户：卡片太矮不
            // 协调)；hover title 兜全文。meta 行 flex 推底让等高卡片内容对齐。
            team.description === undefined || team.description === '' ? null : h('p', {
              style: {
                ...MUTED, margin: '8px 0 0', wordBreak: 'break-word', fontSize: 13.5, lineHeight: 1.6,
                display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
              },
              title: team.description,
            }, team.description),
          ),
          opts.writable ? h('span', { style: { flexShrink: 0, display: 'inline-flex' } }, h(Switch, {
            checked: !disabled,
            onChange: (next) => opts.onToggle(next),
            label: t('team.enabled'),
            title: t('team.disableHint'),
            disabled: opts.busy === true,
          })) : null,
        ),
        h('div', { style: { ...TEAM_ROW_META, marginTop: 'auto' } },
          h('span', { style: { ...MUTED, fontSize: 13 } },
            `${experts.length} ${t('panel.expertCount')}`
            + (escalations.length > 0 ? ` · ${escalations.length} ${t('detail.routes')}` : '')),
          matchedExpertNames.length === 0 ? null
            : matchedExpertNames.map((name) => h('span', {
              key: name,
              style: { ...CHIP, color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' },
            }, `${t('card.hit')}: ${name}`)),
          // 查看团队 is available read-only too — it only opens the detail
          // modal; the edit entry lives there (writable-gated) per m03448.
          h('span', { style: { marginLeft: 'auto', display: 'inline-flex' } }, h(Button, {
            variant: 'ghost', size: 'sm', onClick: opts.onOpen,
          }, t('team.view'))),
        ),
      )
    }

    // ---------- search ----------
    function buildIndex(teams) {
      return (Array.isArray(teams) ? teams : []).map((team) => {
        const experts = (Array.isArray(team?.experts) ? team.experts : []).map((expert) => ({
          id: expert?.id,
          name: cardTitle(expert?.card) || expert?.id,
          hay: [
            String(expert?.role ?? ''),
            typeof expert?.card === 'string' ? expert.card : '',
          ].join('\n').toLowerCase(),
        }))
        return {
          team,
          teamText: [
            String(team?.team ?? ''), String(team?.skillName ?? ''),
            String(team?.description ?? ''), String(team?.whenToUse ?? ''),
            String(team?.workflow ?? ''), String(team?.knowledge?.mcp?.server ?? ''),
            typeof team?.teamProse === 'string' ? team.teamProse : '',
          ].join('\n').toLowerCase(),
          experts,
        }
      })
    }

    /** A team matches when every token hits the team text, or at least one
     *  expert's haystack; matched experts surface as hit chips carrying the
     *  persona title, never the hidden id. */
    function matchEntry(entry, tokens) {
      if (tokens.length === 0) return { matched: true, expertNames: [] }
      const teamHit = tokens.every((token) => entry.teamText.includes(token))
      const expertHits = entry.experts.filter((expert) => tokens.every((token) => expert.hay.includes(token)))
      return { matched: teamHit || expertHits.length > 0, expertNames: expertHits.map((expert) => expert.name) }
    }

    /** M12 plugin-gate modal (2026-12-21): explains why turning the collector
     *  on was refused — kind is the probe verdict ('missing' | 'disabled' |
     *  'unknown'). Nothing was written; the panel stays as the user found it. */
    function renderCollectorGateModal(kind, opts) {
      // 'unknown:<reason>' carries the exact refusal branch (m02367 lesson):
      // the gate text explains the consequence, the suffix names the cause.
      const unknown = typeof kind === 'string' && kind.indexOf('unknown') === 0
      const body = kind === 'disabled' ? t('ops.gateDisabled')
        : unknown ? t('ops.gateUnknown')
          : t('ops.gateMissing')
      return h(Modal, {
        open: true,
        onClose: opts.onClose,
        title: t('ops.gateTitle'),
        description: unknown ? `${body}（诊断：${kind.slice('unknown:'.length)}）` : body,
        closeLabel: t('ops.gateClose'),
        className: 'dsh-experts-modal',
        // M12.2: one generic jump button for all three states — openBundle
        // lands on the bundle detail when installed (enable switch there) and
        // falls back to the plugin list otherwise, whose Discover tab is the
        // market install entry (same host flow, never a copy of it). Close
        // first so no stale overlay survives the panel switch.
        footer: openMnemonPage === null ? null
          : h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
            h(Button, {
              variant: 'primary',
              onClick: () => {
                opts.onClose()
                openMnemonPage()
              },
            }, t('ops.gateGo'))),
      })
    }

    // ---------- root ----------
    function ExpertsPanel({ form } = {}) {
      const [state, setState] = useState({ phase: 'loading' })
      const [reloadKey, setReloadKey] = useState(0)
      const [query, setQuery] = useState('')
      const [tab, setTab] = useState('experts')
      const [statusFilter, setStatusFilter] = useState('all')
      const [statusOpen, setStatusOpen] = useState(false)
      const [collectorGate, setCollectorGate] = useState(null)
      const [probingCollector, setProbingCollector] = useState(false)
      const [formTick, setFormTick] = useState(0)
      const [selectedTeamId, setSelectedTeamId] = useState(null)
      const [editDraft, setEditDraft] = useState(null)
      const [editErrors, setEditErrors] = useState(null)
      const [expertDraft, setExpertDraft] = useState(null)
      const [expertError, setExpertError] = useState(null)
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState(false)
      const inputRef = useRef(null)
      const queryRef = useRef(query)
      queryRef.current = query

      // Read side of the settings seam (S13): snapshot per render. The
      // subscription below bumps formTick whenever the engine folds one of
      // our writes back, which refetches the teams payload.
      const snapshot = form !== null && form !== undefined && typeof form.getSnapshot === 'function'
        ? form.getSnapshot()
        : null
      const writable = snapshot !== null && snapshot.status === 'ready' && snapshot.writable === true
      // Fail-loud closure (2026-12-21 dead-code audit): EVERY non-writable
      // state shows the read-only notice — a ready snapshot with
      // writable:false used to render neither switches nor notice (silent).

      useEffect(() => {
        if (form === null || form === undefined || typeof form.subscribe !== 'function') return undefined
        const off = form.subscribe(() => setFormTick((value) => value + 1))
        return () => { off() }
      }, [form])

      useEffect(() => {
        const controller = new AbortController()
        setState({ phase: 'loading' })
        fetch(API_URL, { signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) {
              let message = `HTTP ${response.status}`
              try {
                const body = await response.json()
                if (body?.error?.message) message = `${message}: ${body.error.message}`
              } catch { /* body unreadable: keep the status line */ }
              throw new Error(message)
            }
            return response.json()
          })
          .then((data) => {
            if (data === null || typeof data !== 'object' || !Array.isArray(data.teams)) {
              throw new Error(`${t('panel.badPayload')}: ${JSON.stringify(data).slice(0, 160)}`)
            }
            if (!data.teams.every((team) => team !== null && typeof team === 'object'
              && typeof team.team === 'string' && Array.isArray(team.experts))) {
              throw new Error(`${t('panel.badPayload')}: team entry shape`)
            }
            setState({ phase: 'ready', data, index: buildIndex(data.teams) })
          })
          .catch((error) => {
            if (error?.name === 'AbortError') return
            setState({ phase: 'error', message: String(error?.message ?? error) })
          })
        return () => controller.abort()
      }, [reloadKey, formTick])

      // '/' focuses search; Escape clears the query, then blurs. The Modal
      // primitives own Escape handling while a dialog is open.
      useEffect(() => {
        const onKey = (event) => {
          if (event.defaultPrevented) return
          const typing = document.activeElement instanceof HTMLInputElement
            || document.activeElement instanceof HTMLTextAreaElement
          if (event.key === '/' && !typing) {
            event.preventDefault()
            inputRef.current?.focus()
            return
          }
          if (event.key === 'Escape') {
            if (queryRef.current !== '') setQuery('')
            else if (document.activeElement === inputRef.current) inputRef.current?.blur()
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [])

      const reload = () => setReloadKey((value) => value + 1)
      const onQuery = (value) => setQuery(value)

      /** One whole-array write; loud on reject and on throw. */
      async function writeField(field, value) {
        setNotice(null)
        setBusy(true)
        try {
          const accepted = await form.set(field, value)
          if (accepted !== true) setNotice(t('panel.writeRejected'))
          return accepted === true
        } catch (error) {
          setNotice(tfmt('panel.writeFailed', { reason: String(error?.message ?? error) }))
          return false
        } finally {
          setBusy(false)
        }
      }

      async function toggleTeam(team, nextEnabled) {
        await writeField('disabledTeams', nextDisabledList(snapshot?.value?.disabledTeams, team.team, !nextEnabled))
      }

      async function toggleExpert(team, expertId, nextEnabled) {
        const key = expertKey(team.team, expertId)
        if (!EXPERT_KEY_RE.test(key)) {
          setNotice(t('panel.writeRejected'))
          return
        }
        await writeField('disabledExperts', nextDisabledList(snapshot?.value?.disabledExperts, key, !nextEnabled))
      }

      async function toggleCollector(nextEnabled) {
        if (nextEnabled !== true) {
          await writeField('collectorEnabled', false)
          return
        }
        // Turning the collector on is refused — loudly, with the exact next
        // step — unless the Loader inventory shows dsh-mnemon installed and
        // enabled (seam S15). Turning it off never needs the plugin.
        setProbingCollector(true)
        let verdict = 'unknown'
        try {
          verdict = await probeMnemonPlugin()
        } catch (error) {
          // A throwing probe is a refused probe: same visible 'unknown' gate
          // as a hanging one, never a silently rejected void-promise.
          verdict = `unknown:探针异常 ${String(error && error.message !== undefined ? error.message : error)}`
        } finally {
          setProbingCollector(false)
        }
        if (verdict === 'ready') {
          await writeField('collectorEnabled', true)
          return
        }
        setCollectorGate(verdict)
      }

      function openEdit(team) {
        setSelectedTeamId(null)
        setExpertDraft(null)
        setExpertError(null)
        setEditErrors(null)
        setEditDraft({
          teamId: team.team,
          // Chinese-first title (2026-12-18 ruling): the dialog never shows
          // the kebab id — teamLabel carries the displayName when declared.
          teamName: teamLabel(team),
          // Read-only intro line (2026-12-18 second round): shown on top, the
          // panel no longer edits it; teamRef powers roster→persona shortcuts.
          description: typeof team.description === 'string' ? team.description : '',
          teamRef: team,
          // Read-only roster for the icon grid; editing moved to the
          // per-expert dialog (2026-12-18).
          experts: Array.isArray(team.experts) ? team.experts : [],
          whenToUse: typeof team.whenToUse === 'string' ? team.whenToUse : '',
          origWhenToUse: typeof team.whenToUse === 'string' ? team.whenToUse : '',
        })
      }

      function onDraftField(field, value) {
        setEditDraft((draft) => (draft === null ? draft : { ...draft, [field]: value }))
        setEditErrors(null)
      }

      function buildExpertDraft(team, expert, disabled) {
        const card = typeof expert.card === 'string' ? expert.card : ''
        return {
          teamId: team.team,
          teamName: teamLabel(team),
          expertId: expert.id,
          title: cardTitle(card) || expert.id,
          isLead: expert.role === 'coordinator',
          modelHint: typeof expert.modelHint === 'string' ? expert.modelHint : undefined,
          disabled,
          overridden: expert.overridden === true,
          card,
          origCard: card,
        }
      }

      function openExpertEdit(team, expert, row) {
        setSelectedTeamId(null)
        setEditDraft(null)
        setEditErrors(null)
        setExpertError(null)
        setExpertDraft(buildExpertDraft(team, expert, row.disabled === true || team.disabled === true))
      }

      /** Roster click inside the team dialog: the persona card opens on top and
       *  the team edit draft stays alive underneath (dismiss expert → back to it). */
      function openExpertFromRoster(expert) {
        const draft = editDraft
        if (draft === null || draft.teamRef === undefined) return
        setExpertError(null)
        setExpertDraft(buildExpertDraft(draft.teamRef, expert, draft.teamRef.disabled === true))
      }

      function onExpertCard(value) {
        setExpertDraft((draft) => (draft === null ? draft : { ...draft, card: value }))
        setExpertError(null)
      }

      async function saveExpertEdit() {
        const draft = expertDraft
        if (draft === null) return
        if (draft.card === draft.origCard) {
          setExpertDraft(null)
          setExpertError(null)
          return
        }
        const err = validateCard(draft.card)
        if (err !== null) {
          setExpertError(err)
          return
        }
        const ok = await writeField(
          'teamEdits',
          upsertExpertEdit(snapshot?.value?.teamEdits, draft.teamId, draft.expertId, draft.card),
        )
        if (ok) {
          setExpertDraft(null)
          setExpertError(null)
        }
      }

      /** Restore the file card: drop this expert's teamEdits override so the
       *  bundled persona md becomes the source again (2026-12-22). */
      async function restoreExpertCard() {
        const draft = expertDraft
        if (draft === null) return
        const ok = await writeField(
          'teamEdits',
          removeExpertEdit(snapshot?.value?.teamEdits, draft.teamId, draft.expertId),
        )
        if (ok) {
          setExpertDraft(null)
          setExpertError(null)
        }
      }

      async function saveEdits() {
        const draft = editDraft
        if (draft === null) return
        const errors = validateDraft(draft)
        if (Object.keys(errors).length > 0) {
          setEditErrors(errors)
          return
        }
        const patch = {}
        if (draft.whenToUse !== draft.origWhenToUse) patch.whenToUse = draft.whenToUse
        if (Object.keys(patch).length === 0) {
          // Nothing changed: close without a write.
          setEditDraft(null)
          setEditErrors(null)
          return
        }
        const ok = await writeField('teamEdits', upsertTeamEdit(snapshot?.value?.teamEdits, draft.teamId, patch))
        if (ok) {
          setEditDraft(null)
          setEditErrors(null)
        }
      }

      if (state.phase === 'loading') {
        return h('div', { style: PANEL },
          h(StyleRules),
          h('div', { style: SHELL },
            HeaderCard(),
            SkeletonGrid(),
          ),
        )
      }

      if (state.phase === 'error') {
        return h('div', { style: PANEL },
          h(StyleRules),
          h('div', { style: SHELL },
            HeaderCard(),
            NoticeBox({
              kind: 'error', title: t('panel.errorTitle'), hint: state.message,
              action: h('button', { type: 'button', className: 'dsh-experts-btn', style: BUTTON, onClick: reload }, t('panel.retry')),
            }),
          ),
        )
      }

      const { data, index } = state
      const liveConfigDetail = formatLiveConfigDetail(data.liveConfig)
      const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
      const results = index
        .map((entry) => ({ entry, ...matchEntry(entry, tokens) }))
        .filter((result) => result.matched)
      // M9: flat expert rows across every team — live roster first, then the
      // individually disabled entries (the payload carries their persona card
      // since 2026-12-18 so every surface renders Chinese titles).
      const expertRows = []
      for (const team of data.teams) {
        for (const expert of Array.isArray(team.experts) ? team.experts : []) {
          expertRows.push({ team, expert, disabled: false })
        }
        for (const entry of Array.isArray(team.disabledExperts) ? team.disabledExperts : []) {
          expertRows.push({ team, expert: entry, disabled: true })
        }
      }
      const counts = {
        expertTotal: expertRows.length,
        expertEnabled: expertRows.filter((row) => !row.disabled && row.team.disabled !== true).length,
        teamTotal: data.teams.length,
        teamEnabled: data.teams.filter((team) => team.disabled !== true).length,
      }
      // Status filter (2026-12-18): an expert counts as off when individually
      // disabled or when its whole team is disabled — same semantics as the
      // dimmed card rendering (renderExpertCard `off`).
      const isOff = (row) => row.disabled === true || row.team.disabled === true
      const statusRows = statusFilter === 'enabled'
        ? expertRows.filter((row) => !isOff(row))
        : statusFilter === 'disabled'
          ? expertRows.filter(isOff)
          : expertRows
      const filteredExperts = tokens.length === 0
        ? statusRows
        : statusRows.filter((row) => {
          const hay = [
            String(row.expert.role ?? ''),
            typeof row.expert.card === 'string' ? row.expert.card : '',
            cardTitle(row.expert.card) || row.expert.id,
          ].join('\n').toLowerCase()
          return tokens.every((token) => hay.includes(token))
        })
      const selectedTeam = selectedTeamId === null
        ? null
        : (data.teams.find((team) => team.team === selectedTeamId) ?? null)
      // A refetch may drop the selected team; the view button falls back to
      // the list silently in that case (selectedTeam === null). At most one
      // dialog renders at a time (edit / expert-edit / detail).
      const showDetail = editDraft === null && expertDraft === null && selectedTeam !== null

      return h('div', { style: PANEL },
        h(StyleRules),
        h('div', { style: SHELL },
          HeaderCard(),
          TabsCard({ tab, onTab: setTab, counts }),
          OpsBar({
            writable, busy,
            collectorOn: snapshot?.value?.collectorEnabled === true,
            sinkReady: data.wikiSink === 'mnemon',
            probing: probingCollector,
            onToggle: (next) => { void toggleCollector(next) },
          }),
          // Hint only (never a gate, renders even when the panel is read-only).
          WikiOpsLine({ wikiOps: data.wikiOps }),
          FilterRow({
            query, onQuery, onReload: reload, inputRef, busy,
            statusFilter, statusOpen,
            onToggleStatusOpen: () => setStatusOpen((was) => !was),
            onStatusFilter: setStatusFilter,
          }),
          data.complete === false ? h('p', { style: WARN_TEXT }, t('panel.incomplete')) : null,
          notice !== null ? h('div', { role: 'alert', style: NOTICE_BAR }, notice) : null,
          busy ? h('p', { style: { ...MUTED, fontSize: 12, margin: '0 0 8px' } }, t('panel.busy')) : null,
          writable ? null : h('div', { style: NOTICE_BAR },
            t('panel.readonly'),
            liveConfigDetail === null ? null : h('div', {
              style: { marginTop: 6, fontSize: 12, lineHeight: 1.5, opacity: 0.85, wordBreak: 'break-all' },
            }, liveConfigDetail)),
          data.teams.length === 0
            ? NoticeBox({ kind: 'empty', title: t('panel.noTeams'), hint: t('panel.noTeamsHint') })
            : tab === 'experts'
              ? filteredExperts.length === 0
                ? NoticeBox({ kind: 'nomatch', title: t('panel.noMatchExperts'), hint: t('panel.noMatchExpertsHint') })
                : h('div', { style: GRID }, filteredExperts.map((row) => renderExpertCard(row, {
                  writable, busy,
                  onToggle: (team, expertId, next) => { void toggleExpert(team, expertId, next) },
                  onOpenTeam: (teamId) => setSelectedTeamId(teamId),
                  onEditExpert: (target) => openExpertEdit(target.team, target.expert, target),
                })))
              : results.length === 0
                ? NoticeBox({ kind: 'nomatch', title: t('panel.noMatch'), hint: t('panel.noMatchHint') })
                : h('div', { style: TEAM_GRID },
                  results.map(({ entry, expertNames }) => renderTeamRow(entry.team, expertNames, {
                    writable, busy,
                    onOpen: () => setSelectedTeamId(entry.team.team),
                    onToggle: (next) => { void toggleTeam(entry.team, next) },
                  }))),
        ),
        showDetail && selectedTeam !== null
          ? renderDetailModal(selectedTeam, {
            writable, busy,
            onToggleExpert: (team, expertId, next) => { void toggleExpert(team, expertId, next) },
            onEnableExpert: (team, expertId, next) => { void toggleExpert(team, expertId, next) },
            onEdit: () => openEdit(selectedTeam),
            onClose: () => setSelectedTeamId(null),
          })
          : null,
        editDraft !== null
          ? renderEditModal(editDraft, editErrors, {
            onField: onDraftField,
            onSave: () => { void saveEdits() },
            onCancel: () => { setEditDraft(null); setEditErrors(null) },
            saving: busy,
            onOpenExpert: (expert) => openExpertFromRoster(expert),
          })
          : null,
        expertDraft !== null
          ? renderExpertEditModal(expertDraft, expertError, {
            onCard: onExpertCard,
            onSave: () => { void saveExpertEdit() },
            onRestore: () => { void restoreExpertCard() },
            onCancel: () => { setExpertDraft(null); setExpertError(null) },
            saving: busy,
          })
          : null,
        collectorGate !== null
          ? renderCollectorGateModal(collectorGate, { onClose: () => setCollectorGate(null) })
          : null,
      )
    }

    /** One <style> element carrying the namespaced class rules. */
    function StyleRules() {
      return h('style', null, CSS)
    }

    // ---------- composer '@' team menu (P3, inputTriggers seam S10) ----------

    // The route payload is derived server-side from the same mention.js
    // pure functions the engine's agent/pre-step matches against, so this
    // client stays a dumb cache + filter: no card parsing, no lexicon
    // building, and the menu can never disagree with what '@<term>' claims.
    const MENTION_MENU_URL = '/api/dsh-experts/mention-menu'
    const MENU_TTL_MS = 10000

    let menuInFlight = null // Promise<{teams, lexicon}> while a fetch runs
    let menuSettled = null // { at, menu } last successful snapshot
    const menuListeners = new Set() // subscribeLexicon listeners

    function notifyMenuListeners() {
      for (const listener of menuListeners) {
        try {
          listener()
        } catch {
          // A broken listener must never break the source.
        }
      }
    }

    function fetchMenu() {
      if (menuInFlight !== null) return menuInFlight
      const promise = fetch(MENTION_MENU_URL)
        .then(async (response) => {
          if (!response.ok) throw new Error('HTTP ' + response.status)
          return response.json()
        })
        .then((data) => {
          if (data === null || typeof data !== 'object' || !Array.isArray(data.teams) || !Array.isArray(data.lexicon)) {
            throw new Error('mention-menu payload is not shaped {teams, lexicon}')
          }
          const teams = []
          for (const entry of data.teams) {
            if (entry === null || typeof entry !== 'object' || typeof entry.name !== 'string' || entry.name === '') continue
            // Roster for the composer button menu; absent on older payloads
            // (the '@' dropdown source ignores it either way).
            const experts = []
            if (Array.isArray(entry.experts)) {
              for (const expert of entry.experts) {
                if (expert === null || typeof expert !== 'object' || typeof expert.id !== 'string' || expert.id === '') continue
                experts.push({
                  id: expert.id,
                  coordinator: expert.coordinator === true,
                  label: typeof expert.label === 'string' && expert.label !== '' ? expert.label : undefined,
                })
              }
            }
            teams.push({
              name: entry.name,
              label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : undefined,
              displayName: typeof entry.displayName === 'string' && entry.displayName !== '' ? entry.displayName : undefined,
              description: typeof entry.description === 'string' ? entry.description : undefined,
              search: String(entry.search ?? '').toLowerCase(),
              experts,
            })
          }
          const lexicon = data.lexicon.filter((term) => typeof term === 'string' && term !== '')
          return { teams, lexicon }
        })
      menuInFlight = promise
      const settle = () => {
        if (menuInFlight === promise) menuInFlight = null
      }
      promise.then((menu) => {
        menuSettled = { at: Date.now(), menu }
        settle()
        notifyMenuListeners()
      }, settle)
      return promise
    }

    function freshMenu() {
      if (menuSettled !== null && Date.now() - menuSettled.at < MENU_TTL_MS) return Promise.resolve(menuSettled.menu)
      return fetchMenu()
    }

    /**
     * Safe JSON parse of a drill-encoded candidate/crumb `value`. The host
     * treats `value` as an opaque pick payload (reference source JSON-encodes
     * `{kind,fileKind,mention}` the same way), so we round-trip our drill state
     * through it. Returns null on anything unparseable so onPick degrades to the
     * legacy plain-text path instead of throwing inside the host menu.
     */
    function parseValue(value) {
      if (typeof value !== 'string' || value === '') return null
      try {
        const parsed = JSON.parse(value)
        return parsed !== null && typeof parsed === 'object' ? parsed : null
      } catch {
        return null
      }
    }

    /** Team lookup for drill paths: the kebab id or the Chinese displayName
     *  (2026-12-18 — inserts are Chinese, so a typed '@中文团队名/' path must
     *  resolve to the same roster row as '@<id>/'). */
    function findMenuTeam(menu, key) {
      const needle = String(key ?? '').trim().toLowerCase()
      if (needle === '') return undefined
      return menu.teams.find((tm) => String(tm.name).toLowerCase() === needle
        || String(tm.displayName ?? '').toLowerCase() === needle)
    }

    const mentionSource = {
      trigger: '@',
      name: 'dsh-experts',
      // S10 order semantics: ascending, lower = higher in the list (default 0).
      // -1 seats the experts group above the host's reference (0) and plugin (1)
      // '@' sources, per the user's request to pin dsh-experts at the top.
      order: -1,
      async candidates(_session, req) {
        if (req?.signal?.aborted === true) return []
        let menu
        try {
          menu = await freshMenu()
        } catch {
          // Menu fetch failed: report nothing this keystroke; the panel owns
          // loud failure reporting for the same webServer route.
          return []
        }
        const raw = String(req?.query ?? '')
        const slash = raw.lastIndexOf('/')
        // Query-PATH drives the listing (directory-descend model, the host
        // input-trigger `drill` seam — CLAUDE.md 台账「浏览器输入触发源」):
        //   no '/'            → the COLLAPSED team list (each row drill:true, so
        //                       Tab / its chevron expands the roster in place);
        //   '<teamKey>/<tail>' → that team's roster, filtered by <tail> tokens.
        // Keying off the query shape (not `req.drilled`) makes a Tab-drill and a
        // manually typed path behave identically. A 13-expert team no longer
        // floods the default list — that was the complaint this addresses.
        if (slash >= 0) {
          const teamKey = raw.slice(0, slash).trim().toLowerCase()
          const tail = raw.slice(slash + 1).trim().toLowerCase()
          const tailTokens = tail === '' ? [] : tail.split(/\s+/).filter((x) => x !== '')
          const entry = findMenuTeam(menu, teamKey)
          if (entry === undefined) return []
          const out = []
          for (const expert of entry.experts) {
            const title = expert.label
            if (title === undefined) continue
            if (tailTokens.length > 0 && !tailTokens.every((token) => title.toLowerCase().includes(token))) continue
            // The breadcrumb (header) already states the team, so expert rows
            // carry no `section`/`description` — matching the host reference
            // source's drilled-directory rows. `name` holds the Chinese persona
            // title (shown, and the pre-step claim key); the id rides in value.
            out.push({ name: title, value: JSON.stringify({ k: 'e', team: entry.name, title }) })
          }
          return out
        }
        // Collapsed team list. `name` = Chinese display name (shown); `value`
        // JSON-encodes the kebab id (whole-team dispatch claim key) and the drill
        // mention '@<id>/'. `drill:true` makes the host render a chevron + a
        // <kbd>Tab</kbd> hint and route Tab to onPick(action:'drill').
        const query = raw.trim().toLowerCase()
        const tokens = query === '' ? [] : query.split(/\s+/).filter((x) => x !== '')
        const teamSection = t('panel.tabTeams')
        const out = []
        for (const entry of menu.teams) {
          if (tokens.length > 0 && !tokens.every((token) => entry.search.includes(token))) continue
          out.push({
            name: entry.displayName ?? entry.label ?? entry.name,
            value: JSON.stringify({
              k: 't', team: entry.name,
              label: entry.displayName ?? entry.label ?? entry.name,
              mention: '@' + (entry.displayName ?? entry.name) + '/',
            }),
            section: teamSection,
            drill: true,
          })
        }
        return out
      },
      /**
       * Breadcrumb pinned above the drilled roster (host `header` seam): a
       * clickable root crumb (back to the team list) + the current team
       * (disabled). Only while a drill is active AND the query holds a path —
       * mirroring the host reference source's crumbsFor. pickCrumb routes the
       * root crumb through onPick(action:'drill'), which resets the query to '@'.
       */
      header(_session, req) {
        if (req?.drilled !== true) return undefined
        const raw = String(req?.query ?? '')
        const slash = raw.lastIndexOf('/')
        if (slash < 0) return undefined
        const teamKey = raw.slice(0, slash).trim()
        const menu = menuSettled === null ? null : menuSettled.menu
        const entry = menu === null
          ? undefined
          : findMenuTeam(menu, teamKey)
        const teamLabel = entry === undefined ? teamKey : (entry.displayName ?? entry.label ?? entry.name)
        return [
          { label: t('panel.tabTeams'), value: JSON.stringify({ k: 'root', mention: '@' }) },
          { label: teamLabel, value: JSON.stringify({ k: 't', team: teamKey, mention: '@' + teamKey + '/', label: teamLabel }), current: true },
        ]
      },
      warm() {
        freshMenu().catch(() => {})
      },
      lexicon() {
        return menuSettled === null ? undefined : menuSettled.menu.lexicon
      },
      subscribeLexicon(_session, listener) {
        menuListeners.add(listener)
        return () => {
          menuListeners.delete(listener)
        }
      },
      onPick({ candidate, action }) {
        const parsed = parseValue(candidate?.value)
        if (action === 'drill') {
          // Drill keeps the menu OPEN and refines the query in place: the root
          // crumb resets to '@' (team list), a team row/crumb descends to
          // '@<id>/'. `continue:true` is the host's drill signal (no trailing
          // space — the caret stays right after the path so typing filters it).
          const mention = parsed !== null && typeof parsed.mention === 'string' ? parsed.mention : '@'
          return { text: mention, continue: true }
        }
        // Settling pick (Enter / click / space): insert the plain-text mention
        // the engine's M1 pre-step claims — the Chinese displayName for
        // whole-team dispatch (a lexicon term since 2026-12-18; kebab id only
        // as fallback for teams without one), the persona title for an expert.
        if (parsed !== null && parsed.k === 't' && typeof parsed.team === 'string') {
          const label = typeof parsed.label === 'string' && parsed.label !== '' ? parsed.label : parsed.team
          return { text: '@' + label + ' ' }
        }
        if (parsed !== null && parsed.k === 'e' && typeof parsed.title === 'string') return { text: '@' + parsed.title + ' ' }
        return { text: '@' + (candidate?.value ?? candidate?.name ?? '') + ' ' }
      },
    }

    // ---------- composer expert button (M7-2a, conversation.input.left seam S11) ----------

    /**
     * 专家 tab body: sections grouped by team so the popover states the
     * team→expert containment. Unlike the old flat list, the team row is NOT
     * here — it lives in the 专家团 tab — so every row in a section is a single
     * expert (the coordinator included, since picking the lead differs from
     * dispatching the whole team). A team heads the list when it or any of its
     * experts matches; with no match on experts (team-name hit only) the section
     * renders no rows and the 专家 tab simply omits it — the 专家团 tab covers it.
     */
    function composerSections(menu, query) {
      const text = String(query ?? '').trim().toLowerCase()
      const tokens = text === '' ? [] : text.split(/\s+/).filter((token) => token !== '')
      const sections = []
      for (const team of menu.teams) {
        const roster = team.experts ?? []
        const experts = roster.filter((expert) => {
          if (tokens.length === 0) return true
          // Expert ids stay hidden from every display, including search:
          // the roster filters on the persona title only.
          const haystack = `${expert.label ?? ''}`.toLowerCase()
          return tokens.every((token) => haystack.includes(token))
        })
        if (experts.length > 0) sections.push({ team, experts })
      }
      return sections
    }

    /**
     * 专家团 tab body: whole-team dispatch rows, filtered on the team's search
     * haystack (name + Chinese displayName + domains — ids are never indexed).
     */
    function composerTeamRows(menu, query) {
      const text = String(query ?? '').trim().toLowerCase()
      const tokens = text === '' ? [] : text.split(/\s+/).filter((token) => token !== '')
      if (tokens.length === 0) return menu.teams
      return menu.teams.filter((team) => tokens.every((token) => team.search.includes(token)))
    }

    /** Insert text for a row — the exact token the M1 pre-step claims at send
     *  time (displayName first: the composer shows Chinese, the engine lexicon
     *  carries the term; the kebab id stays the fallback). */
    function composerPickText(row) {
      // Expert picks insert the persona title: the cardTitle is an engine
      // lexicon term, so the M1 pre-step claims it at expert level and no id
      // ever becomes visible. Rows without a title fall back to the plain
      // team mention.
      if (row.kind === 'team') return `@${row.team.displayName ?? row.team.label ?? row.team.name} `
      const label = row.expert.label
      return typeof label === 'string' && label !== '' ? `@${label} ` : `@${row.team.displayName ?? row.team.label ?? row.team.name} `
    }

    /** Stable row id — an internal handle for React keys; never user-visible. */
    function composerRowId(row) {
      return row.kind === 'team' ? `team:${row.team.name}` : `expert:${row.team.name}/${row.expert.id}`
    }

    /** One expert row button (专家 tab): colored glyph + persona title, lead chip. */
    function composerExpertRow(row, onPick) {
      return h('button', {
        type: 'button', key: composerRowId(row), role: 'menuitem',
        className: 'dsh-experts-prow', style: POPOVER_ROW,
        onClick: () => onPick(row),
      },
        h(ExpertGlyph, { expertId: row.expert.id, size: 16 }),
        h('span', { style: { ...ITEM_LINE, flex: '1 1 auto' } },
          h('span', { style: ITEM_NAME }, row.expert.label ?? row.expert.id),
        ),
        row.expert.coordinator === true ? h('span', { style: ITEM_CHIP }, t('panel.coordinator')) : null,
      )
    }

    /** One whole-team dispatch row button (专家团 tab): team glyph + name + count. */
    function composerTeamRow(team, onPick) {
      const row = { kind: 'team', team }
      return h('button', {
        type: 'button', key: composerRowId(row), role: 'menuitem',
        className: 'dsh-experts-prow', style: POPOVER_ROW,
        onClick: () => onPick(row),
      },
        h(TeamBadgeMark, { size: 20 }),
        h('span', { style: { ...ITEM_LINE, flex: '1 1 auto' } },
          h('span', { style: ITEM_NAME }, team.displayName ?? team.name),
        ),
        h('span', { style: ITEM_CHIP }, tfmt('composer.expertCount', { count: (team.experts ?? []).length })),
      )
    }

    /**
     * Chip trigger + dropdown for the composer tool row. The host injects the
     * session standard props; only `inputActions` is consumed. The host
     * primitives Menu (seam S12) is the shell — it portals the body into
     * document.body with CSS-anchor placement and closes on outside click or
     * Escape — but its own search/items layout (search on top, children at the
     * bottom) cannot express the requested "专家 / 专家团" tab bar above the
     * search field, so the entire body is custom `children` and the search prop
     * is left unset. This component owns open/query/tab state and what a pick
     * does — the plain-text span-CAS insertion (VoiceInput precedent) whose
     * token the agent/pre-step claims at send time, the same contract as the
     * '@' dropdown. The Menu's document-level keydown walks every
     * `button:not(:disabled)` in the body, so tabs and rows are arrow-reachable
     * for free; the search field shields its own arrow keys so typing does not
     * steal focus out of the input.
     */
    function ExpertsComposerButton({ inputActions }) {
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [tab, setTab] = useState('experts')
      const [menu, setMenu] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [reloadKey, setReloadKey] = useState(0)
      const [pending, setPending] = useState('')
      const searchRef = useRef(null)

      function close() {
        setOpen(false)
        setQuery('')
        setTab('experts')
        setPending('')
      }

      function insertMention(text) {
        if (inputActions === null || inputActions === undefined) return false
        if (typeof inputActions.insertText !== 'function') return false
        if (typeof inputActions.captureInsertion !== 'function') return false
        return inputActions.insertText(text, inputActions.captureInsertion())
      }

      function handlePick(row) {
        const text = composerPickText(row)
        if (insertMention(text)) {
          close()
          return
        }
        // Span CAS lost (draft changed mid-pick or submission locked the
        // editor): keep the text and offer an explicit retry in the footer.
        setPending(text)
      }

      function retryLoad() {
        setLoadError(null)
        setReloadKey((key) => key + 1)
      }

      function retryInsert() {
        if (insertMention(pending)) close()
      }

      // Menu data while open: module-level single-flight fetch + TTL cache,
      // same source the '@' dropdown and the panel read.
      useEffect(() => {
        if (open !== true) return undefined
        let cancelled = false
        setLoadError(null)
        freshMenu().then(
          (loaded) => {
            if (!cancelled) setMenu(loaded)
          },
          (error) => {
            if (!cancelled) {
              setMenu(null)
              setLoadError(String(error?.message ?? 'request failed'))
            }
          },
        )
        return () => {
          cancelled = true
        }
      }, [open, reloadKey])

      // On open, focus the search field and shield its arrow/Home/End keys from
      // the host Menu's document-level walk (seam S12): a native listener on the
      // input runs before the document bubble listener, so stopPropagation keeps
      // caret/typing behaviour in the box instead of hopping focus to a row.
      useEffect(() => {
        if (open !== true) return undefined
        const input = searchRef.current
        if (input !== null && input !== undefined && typeof input.focus === 'function') input.focus()
        if (input === null || input === undefined || typeof input.addEventListener !== 'function') return undefined
        const shield = (event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
            event.stopPropagation()
          }
        }
        input.addEventListener('keydown', shield)
        return () => input.removeEventListener('keydown', shield)
      }, [open])

      const sections = menu === null ? [] : composerSections(menu, query)
      const teamRows = menu === null ? [] : composerTeamRows(menu, query)

      // Body list: the active tab decides whether experts or whole teams show,
      // which is the whole point of the split — a user never sees the two kinds
      // interleaved as they did in the flat and section-grouped layouts.
      const body = []
      if (loadError !== null) {
        body.push(h('div', { key: 'err', style: POPOVER_EMPTY }, tfmt('composer.errorDetail', { reason: loadError })))
        body.push(h('div', { key: 'retry', style: { textAlign: 'center', paddingBottom: 8 } },
          h('button', { type: 'button', className: 'dsh-experts-prow', style: { ...BUTTON, margin: '0 auto' }, onClick: retryLoad }, t('composer.retryLoad'))))
      } else if (menu === null) {
        body.push(h('div', { key: 'load', style: POPOVER_EMPTY }, t('composer.loading')))
      } else if (tab === 'teams') {
        if (teamRows.length === 0) body.push(h('div', { key: 'empty', style: POPOVER_EMPTY }, t('composer.emptyTeams')))
        for (const team of teamRows) body.push(composerTeamRow(team, handlePick))
      } else {
        if (sections.length === 0) body.push(h('div', { key: 'empty', style: POPOVER_EMPTY }, t('composer.emptyExperts')))
        for (const section of sections) {
          body.push(h('div', { key: `h:${section.team.name}`, style: POPOVER_HEAD }, section.team.displayName ?? section.team.name))
          for (const expert of section.experts) body.push(composerExpertRow({ kind: 'expert', team: section.team, expert }, handlePick))
        }
      }

      const segBtn = (key, active) => h('button', {
        type: 'button',
        key,
        role: 'tab',
        'aria-selected': active === true,
        className: 'dsh-experts-pseg',
        style: active === true ? { ...SEG_BTN, ...SEG_BTN_ON } : SEG_BTN,
        onClick: () => setTab(key),
      }, t(key === 'teams' ? 'panel.tabTeams' : 'panel.tabExperts'))

      let footerBar = null
      if (pending !== '') {
        footerBar = h('div', { style: { ...POPOVER_EMPTY, padding: '6px 8px', textAlign: 'center' } },
          h('span', null, t('composer.insertFailed')),
          h('button', { type: 'button', style: { ...LINK_BUTTON, marginLeft: 6 }, onClick: retryInsert }, t('composer.retryInsert')),
        )
      }

      const anchor = h('button', {
        type: 'button',
        className: 'dsh-experts-chip',
        style: COMPOSER_CHIP,
        'aria-haspopup': 'menu',
        'aria-expanded': open === true,
        title: t('composer.title'),
        onClick: () => setOpen((wasOpen) => !wasOpen),
      },
        h(TeamIcon, { size: 16 }),
        h('span', { style: COMPOSER_CHIP_LABEL }, t('composer.label')),
        h(IconChevronDownOutlineRegular, { size: 16, className: 'dsh-experts-chevron' }),
      )

      return h(Menu, {
        open: open === true,
        anchor,
        onClose: close,
        side: 'top',
        portal: true,
        align: 'start',
        autoFocus: false,
        children: h('div', { style: POPOVER, role: 'presentation' },
          h('div', { style: SEG, role: 'tablist' }, segBtn('experts', tab === 'experts'), segBtn('teams', tab === 'teams')),
          h('div', { style: POPOVER_SEARCH },
            h('span', { 'aria-hidden': 'true', style: { color: 'var(--dsw-alias-label-caption)', display: 'inline-flex' } },
              h(TeamIcon, { size: 14 })),
            h('input', {
              ref: searchRef,
              type: 'text',
              value: query,
              placeholder: t('composer.searchPlaceholder'),
              'aria-label': t('composer.searchPlaceholder'),
              style: POPOVER_INPUT,
              onChange: (event) => setQuery(String(event?.target?.value ?? '')),
            }),
          ),
          h('div', { style: POPOVER_LIST, role: 'menu', 'aria-label': t('composer.title') }, body),
          footerBar,
        ),
      })
    }

    // Degraded main panel for hosts without the primitives/client browser
    // module (0.2.2-rc.5, plan A+): pure inline styles + theme tokens only,
    // renders on every host. The team itself stays fully usable through the
    // '@' dispatch menu (inputTriggers, host-drawn) and the skills engine.
    function DegradedPanel() {
      return h('div', {
        style: { height: '100%', overflowY: 'auto', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 },
      },
        h('div', {
          style: {
            ...SHELL, maxWidth: 480, margin: 0, padding: 24, borderRadius: 12,
            border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)',
          },
        },
          h('div', { style: { color: 'var(--dsw-alias-brand-primary)', display: 'inline-flex' } }, h(TeamIcon, { size: 34 })),
          h('h2', { style: { margin: '12px 0 8px', fontSize: 16, fontWeight: 600 } }, t('panel.degradedTitle')),
          h('p', { style: { ...MUTED, margin: '0 0 8px', lineHeight: 1.6 } }, t('panel.degradedBody')),
          h('p', { style: { ...MUTED, margin: 0, lineHeight: 1.6 } }, t('panel.degradedHint'))))
    }

    return {
      // 2026-12-22 (m02412): the strict client proxy allowlists by FULL PATH —
      // reading ctx.remote.pluginInventory with only 'remote' declared throws
      // `cannot get property "remote.pluginInventory" without inject`. The
      // host's own plugin manager declares the path the same way (asar
      // dsh-client-ui-plugin-manager/lib/client.js inject list). Cordis
      // blocking still keys on the service root ('remote'), so declaring the
      // path costs nothing on hosts lacking the gateway: the read returns
      // undefined and the probe degrades to a visible 'unknown' gate.
      inject: ['slots', 'locale', 'inputTriggers', 'configForms', 'remote', 'remote.pluginInventory'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-experts: dictionaries')
        t = ctx.locale.bind(NS)
        // Settings form (seam S13): the configForms service arrives with the
        // '@deepseek-ai/dsh-client-ui-settings' dsh.client.inject entry; the
        // form id matches the cordis.patch.yml insert entry id. Service or
        // entry absent → form stays null and the panel degrades read-only.
        const settingsForm = ctx.configForms !== null && ctx.configForms !== undefined
          && typeof ctx.configForms.get === 'function'
          ? ctx.configForms.get(NS)
          : null
        // M12 plugin gate (2026-12-21, seam S15): live Loader-entry snapshot via
        // the remote.pluginInventory namespace — the same source the plugin
        // manager page reads. The namespace is read lazily (NOT declared as a
        // path inject) so hosts that carry `remote` but no inventory gateway
        // keep rendering the panel; a refused collector-on then honestly says
        // "cannot verify" instead of pretending (fail loud, never silent).
        probeMnemonPlugin = async () => {
          // 2026-12-22 (m02367): every refusal now carries its exact branch as
          // an `unknown:<reason>` suffix shown in the gate modal — "cannot
          // verify" without a reason is still half-silent. Verdict vocabulary:
          // 'ready' | 'missing' | 'disabled' | 'unknown:<reason>'.
          if (ctx.remote === null || ctx.remote === undefined) return 'unknown:ctx.remote 服务缺席'
          const inventory = ctx.remote.pluginInventory
          if (inventory === null || inventory === undefined) return 'unknown:pluginInventory 命名空间未挂载'
          if (typeof inventory.list !== 'function') return 'unknown:pluginInventory.list 非函数'
          let snap
          try {
            // 2026-12-22 hang guard (红线2): a remote whose gateway never
            // answers used to leave this await pending forever — probing stuck
            // true, switch dead, no modal, no error. Bound it: silence past
            // the deadline is itself an answer, and it surfaces as 'unknown'.
            snap = await Promise.race([
              inventory.list(),
              new Promise((_resolve, reject) => {
                setTimeout(() => reject(new Error('pluginInventory.list timeout')), 3000)
              }),
            ])
          } catch (error) {
            const msg = String(error && error.message !== undefined ? error.message : error)
            return msg.indexOf('timeout') >= 0
              ? 'unknown:list() 3 秒无响应（超时）'
              : `unknown:list() 抛出 ${msg}`
          }
          // 2026-12-22 (m02475): the remote transport answers with a
          // ConnectionRpcResult envelope, NOT the snapshot —
          // `{ok:true,value} | {ok:false,error:{code,message,details}}`
          // (dsh-cordis-client-runner/lib/client.js type declarations; host
          // plugin-manager bundle reads `inventory.ok && inventory.value.…`).
          // Ledger S15 corrected the same day.
          if (snap === null || snap === undefined || typeof snap !== 'object' || snap.ok !== true) {
            const err = snap !== null && typeof snap === 'object' ? snap.error : undefined
            return err && err.message
              ? `unknown:list() 被拒 ${err.code ? `[${err.code}] ` : ''}${err.message}`
              : 'unknown:list() 回执非 {ok,value} 信封'
          }
          const snapshot = snap.value
          if (!Array.isArray(snapshot && snapshot.entries)) return 'unknown:list() value 缺 entries 数组'
          const hit = snapshot.entries.find((entry) => typeof entry?.moduleName === 'string'
            && (entry.moduleName === MNEMON_PLUGIN_ID || entry.moduleName.endsWith(`/${MNEMON_PLUGIN_ID}`)))
          if (hit === undefined) return 'missing'
          return hit.enabled === true ? 'ready' : 'disabled'
        }
        // M12.2: optional service probe via ctx.get — pluginNavigation ships
        // with the host's Plugin Manager client module (seam ledger S16), but
        // declaring it in `inject` would block this module's wiring on hosts
        // that lack it. Absent service ⇒ openMnemonPage stays null ⇒ no jump
        // button. Never guess the shape: openBundle is verified before bind.
        const pluginNav = ctx.get('pluginNavigation')
        openMnemonPage = pluginNav !== null && pluginNav !== undefined
          && typeof pluginNav.openBundle === 'function'
          ? () => { pluginNav.openBundle(MNEMON_PLUGIN_ID) }
          : null
        // Sidebar entry id and main panel key are both `dsh-experts`, matching
        // the panellist→main addressing convention. `locale: NS` keeps the
        // label thunk and injected props fresh on language switches.
        ctx.slots.inject('main', () => {
          const off = ctx.slots.register(
            { name: 'main', key: NS, locale: NS, inject: () => ({ t, form: settingsForm }) },
            HOST_UI ? ExpertsPanel : DegradedPanel,
          )
          return typeof off === 'function' ? off : () => {}
        })
        ctx.slots.inject('sidebar.panellist', () => {
          const off = ctx.slots.register(
            { name: 'sidebar.panellist', id: NS, order: 40, label: () => t('panel.title'), locale: NS },
            SidebarIcon,
          )
          return typeof off === 'function' ? off : () => {}
        })
        // Composer tool-row expert chip (conversation.input.left): the host
        // primitives Menu renders the dropdown; the mention itself stays a
        // plain-text span-CAS insert through the session standard props,
        // claimed by the M1 pre-step at send time — same contract as the
        // '@' dropdown source. Needs the primitives Menu (0.2.3+ only): on
        // 0.2.2 the chip is absent and the '@' menu carries all dispatch.
        if (HOST_UI) {
          ctx.slots.inject('conversation.input.left', () => {
            const off = ctx.slots.register(
              { name: 'conversation.input.left', id: NS, order: 40, label: () => t('composer.label'), locale: NS },
              ExpertsComposerButton,
            )
            return typeof off === 'function' ? off : () => {}
          })
        }
        // Composer '@' team menu: the inputTriggers service owns the dropdown
        // UI; this source supplies candidates, pick text and decoration
        // lexicon from the same webServer route the panel reads.
        const inputTriggers = ctx.get('inputTriggers')
        ctx.effect(() => {
          const unregister = inputTriggers.registerSource(mentionSource)
          return () => {
            unregister()
            menuListeners.clear()
          }
        }, 'dsh-experts: mention menu source')
      },
    }
  },
})
