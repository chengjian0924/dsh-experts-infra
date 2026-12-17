/**
 * dsh-experts — Web client module (M7-1 read-only expert panel).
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
 * Rules honored (docs/seams.md M7-1 台账): host theme tokens only
 * (--dsw-alias-*), every visible string through ctx.locale (zh/en inline),
 * effects owned by apply with disposers, no host client-package imports, no
 * DOM outside this component, fetch failure surfaces loudly with retry.
 */

window.__ModuleLoader__.load({
  id: 'dsh-experts',
  factory(require) {
    const React = require('react')
    const { createElement: h, Fragment, useEffect, useState } = React

    const NS = 'dsh-experts'
    const API_URL = '/api/dsh-experts/teams'

    // ---------- inline dictionaries (flat dotted keys) ----------
    const ZH = {
      'panel.title': '专家团队',
      'panel.loading': '正在加载团队…',
      'panel.errorTitle': '团队加载失败',
      'panel.retry': '重试',
      'panel.refresh': '刷新',
      'panel.teamCount': '个团队',
      'panel.noTeams': '暂未发现任何团队',
      'panel.noTeamsHint': '在用户级 experts 目录或 profile 配置的 teamDirs 位置放置符合规范的 team.json，团队即会出现在此面板。',
      'panel.incomplete': '扫描被中断，下方列表可能不完整。',
      'panel.workflow': '工作流',
      'panel.source': '来源',
      'panel.coordinator': '主持',
      'panel.specialist': '专家',
      'panel.modelHint': '模型',
      'panel.expand': '展开人设卡',
      'panel.collapse': '收起',
      'panel.cardTitle': '人设卡',
      'panel.badPayload': '接口响应格式不符',
    }
    const EN = {
      'panel.title': 'Expert Teams',
      'panel.loading': 'Loading teams…',
      'panel.errorTitle': 'Failed to load teams',
      'panel.retry': 'Retry',
      'panel.refresh': 'Refresh',
      'panel.teamCount': 'team(s)',
      'panel.noTeams': 'No teams discovered',
      'panel.noTeamsHint': 'Drop a valid team.json into the user-level experts directory or a teamDirs location from the profile config and the team appears here.',
      'panel.incomplete': 'The scan was interrupted; the list below may be incomplete.',
      'panel.workflow': 'workflow',
      'panel.source': 'source',
      'panel.coordinator': 'lead',
      'panel.specialist': 'specialist',
      'panel.modelHint': 'model',
      'panel.expand': 'Show persona card',
      'panel.collapse': 'Collapse',
      'panel.cardTitle': 'Persona card',
      'panel.badPayload': 'unexpected response shape',
    }

    // Live-bound translate; replaced by ctx.locale.bind(NS) in apply().
    let t = (key) => ZH[key] ?? key

    // ---------- card text helpers (plain string ops, no markdown engine) ----------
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

    // ---------- shared styles (host tokens only) ----------
    const PANEL = {
      minHeight: '100%', boxSizing: 'border-box', padding: '16px 20px 40px',
      background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)',
      fontFamily: 'inherit', fontSize: 14, lineHeight: 1.6,
    }
    const HEADER = {
      display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
      margin: '4px 0 16px',
    }
    const TITLE = { margin: 0, fontSize: 17, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }
    const MUTED = { color: 'var(--dsw-alias-label-secondary)', fontSize: 13 }
    const CHIP = {
      display: 'inline-block', fontSize: 11, lineHeight: '16px', padding: '2px 8px',
      borderRadius: 999, whiteSpace: 'nowrap',
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-secondary)',
    }
    const BUTTON = {
      cursor: 'pointer', fontSize: 12, padding: '4px 10px', borderRadius: 6,
      border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit',
    }
    const TEAM_CARD = {
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
      background: 'var(--dsw-alias-bg-layer-1)', padding: '14px 16px', marginBottom: 16,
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
    const LINK_BUTTON = {
      cursor: 'pointer', border: 'none', background: 'none', padding: 0,
      color: 'var(--dsw-alias-brand-primary)', fontSize: 12, fontFamily: 'inherit',
    }

    // ---------- components ----------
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

    function ExpertRow({ expert }) {
      const [expanded, setExpanded] = useState(false)
      const isLead = expert.role === 'coordinator'
      const roleChip = {
        ...CHIP,
        ...(isLead
          ? { color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' }
          : {}),
      }
      const title = cardTitle(expert.card)
      return h('div', { style: EXPERT_ROW },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13.5 } }, expert.id),
          h('span', { style: roleChip }, isLead ? t('panel.coordinator') : t('panel.specialist')),
          title === '' ? null : h('span', { style: MUTED }, title),
          expert.modelHint === undefined ? null
            : h('span', { style: CHIP }, `${t('panel.modelHint')}: ${expert.modelHint}`),
        ),
        h('p', { style: { ...MUTED, margin: '6px 0 0' } }, personaExcerpt(expert.card)),
        h('button', {
          type: 'button', style: { ...LINK_BUTTON, marginTop: 6 },
          onClick: () => setExpanded((value) => !value),
          'aria-expanded': expanded,
        }, expanded ? t('panel.collapse') : t('panel.expand')),
        expanded ? h('pre', { style: CARD_BLOCK }, expert.card ?? '') : null,
      )
    }

    function TeamCard({ team }) {
      return h('section', { style: TEAM_CARD },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('h2', { style: { margin: 0, fontSize: 15, fontWeight: 600 } }, team.team),
          h('span', { style: CHIP }, `${t('panel.workflow')}: ${team.workflow ?? '?'}`),
          team.source === undefined ? null : h('span', { style: CHIP }, `${t('panel.source')}: ${team.source}`),
        ),
        h('p', { style: { ...MUTED, margin: '8px 0 0' } }, team.description ?? ''),
        team.whenToUse === undefined ? null
          : h('p', { style: { ...MUTED, margin: '6px 0 0', fontStyle: 'italic' } }, `${team.whenToUse}`),
        h('div', { style: { marginTop: 14 } },
          (team.experts ?? []).map((expert) => h(ExpertRow, { key: expert.id, expert })),
        ),
      )
    }

    function ExpertsPanel() {
      const [state, setState] = useState({ phase: 'loading' })
      const [reloadKey, setReloadKey] = useState(0)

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
            setState({ phase: 'ready', data })
          })
          .catch((error) => {
            if (error?.name === 'AbortError') return
            setState({ phase: 'error', message: String(error?.message ?? error) })
          })
        return () => controller.abort()
      }, [reloadKey])

      const reload = () => setReloadKey((value) => value + 1)

      if (state.phase === 'loading') {
        return h('div', { style: PANEL }, h('p', { style: MUTED }, t('panel.loading')))
      }

      if (state.phase === 'error') {
        return h('div', { style: PANEL },
          h('div', { style: STATUS_BOX },
            h('h2', { style: { ...ERROR_TEXT, fontSize: 15, fontWeight: 600 } }, t('panel.errorTitle')),
            h('p', { style: ERROR_TEXT }, state.message),
            h('button', { type: 'button', style: BUTTON, onClick: reload }, t('panel.retry')),
          ),
        )
      }

      const { data } = state
      return h('div', { style: PANEL },
        h('div', { style: HEADER },
          h('h1', { style: TITLE }, t('panel.title')),
          h('span', { style: MUTED },
            `${data.teams.length} ${t('panel.teamCount')} · ${data.provider ?? 'dsh-experts'}`),
          h('button', { type: 'button', style: { ...BUTTON, marginLeft: 'auto' }, onClick: reload }, t('panel.refresh')),
        ),
        data.complete === false ? h('p', { style: WARN_TEXT }, t('panel.incomplete')) : null,
        data.teams.length === 0
          ? h('div', { style: STATUS_BOX },
              h('p', { style: { margin: 0, ...MUTED } }, t('panel.noTeams')),
              h('p', { style: { margin: '6px 0 0', ...MUTED, fontSize: 12.5 } }, t('panel.noTeamsHint')),
            )
          : h(Fragment, null, data.teams.map((team) => h(TeamCard, { key: team.team, team }))),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-experts: dictionaries')
        t = ctx.locale.bind(NS)
        // Sidebar entry id and main panel key are both `dsh-experts`, matching
        // the panellist→main addressing convention. `locale: NS` keeps the
        // label thunk and injected props fresh on language switches.
        ctx.slots.inject('main', () => {
          const off = ctx.slots.register(
            { name: 'main', key: NS, locale: NS, inject: () => ({ t }) },
            ExpertsPanel,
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
      },
    }
  },
})
