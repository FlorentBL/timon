/**
 * Browser half of the quota monitor.
 *
 * Written the way a third party must write it: plain ESM, no build step, one
 * React (imported from the platform), components from `@timon/ui`, data from
 * the plugin's own routes (`ctx.api`) — and nothing else. Two surfaces from
 * a single identity: one widget — its rings in a compact zone (side by side on
 * the top bar's line, stacked in a sidebar), the detail opening on click; a
 * tile in a wide zone — and its own settings category.
 */
import React from 'react'
import {
  Tile, BrandMark, Input, Switch, AnchoredPopover,
  cn, createTranslator, getLocale,
} from '@timon/ui'
// The whole module too, for what a newer Timon adds: a name the host lacks,
// listed in the braces above, stops the bundle from loading; read as a member,
// it is only `undefined`.
import * as platform from '@timon/ui'

const t = createTranslator({
  en: {
    title: 'LLM quotas',
    open: 'Open LLM quotas',
    refresh: 'Refresh',
    loading: 'Loading…',
    loadFailed: 'Usage unavailable',
    unknown: 'unknown',
    unsupported: 'no probe for this provider',
    unavailable: 'probe temporarily unavailable',
    notSignedIn: 'Not signed in',
    connectClaude: 'Sign in to Claude Code from the CLI: run claude, then /login.',
    connectGrok: 'Sign in to Grok from the CLI: run grok login.',
    connectCopilot: 'Sign in to GitHub Copilot from the CLI: run copilot login.',
    connectCodex: 'Sign in to Codex from the CLI: run codex login.',
    connect: 'Sign in from this provider’s CLI.',
    stale: 'Last known usage — refresh unavailable',
    errorDetail: '{message}',
    percentUsed: '{value}% used',
    providersAvailable: '{value} providers measured',
    history: 'Trend',
    lastSevenDays: 'last 7 days',
    historyLabel: 'Usage over the last seven days',
    historyHint: 'Hover over the chart or focus it and use the arrow keys to inspect usage.',
    historyEmpty: 'No usage history yet.',
    extraCredits: 'Extra credits',
    resetUnknown: 'reset unknown',
    providers: 'Providers',
    providersHint: 'Hidden providers disappear from the ring, the tile and the trend.',
    thresholds: 'Thresholds',
    thresholdsHint: 'Below the warning threshold the ring stays neutral; above the critical one it turns red.',
    warning: 'Warning (%)',
    critical: 'Critical (%)',
    saveFailed: 'Could not save the setting',
    windows: 'window',
    windowFiveHour: '5 hours',
    windowSevenDay: '7 days',
    windowDaily: 'Daily',
    windowWeekly: 'Weekly',
    windowMonthly: 'Monthly',
    windowSevenDayOpus: '7 days · Opus',
    windowSevenDaySonnet: '7 days · Sonnet',
    networkFailed: 'Network request failed',
    networkTimeout: 'Network request timed out',
    networkAborted: 'Network request was interrupted',
    networkDetail: '{summary} — {message}',
  },
  fr: {
    title: 'Quotas LLM',
    open: 'Ouvrir les quotas LLM',
    refresh: 'Rafraîchir',
    loading: 'Chargement…',
    loadFailed: 'Usage indisponible',
    unknown: 'inconnu',
    unsupported: 'aucune sonde pour ce fournisseur',
    unavailable: 'sonde momentanément indisponible',
    notSignedIn: 'Non connecté',
    connectClaude: 'Connectez-vous à Claude Code depuis le CLI : lancez claude, puis /login.',
    connectGrok: 'Connectez-vous à Grok depuis le CLI : lancez grok login.',
    connectCopilot: 'Connectez-vous à GitHub Copilot depuis le CLI : lancez copilot login.',
    connectCodex: 'Connectez-vous à Codex depuis le CLI : lancez codex login.',
    connect: 'Connectez-vous depuis le CLI de ce fournisseur.',
    stale: 'Dernier usage connu — rafraîchissement indisponible',
    errorDetail: '{message}',
    percentUsed: '{value} % utilisés',
    providersAvailable: '{value} fournisseurs mesurés',
    history: 'Tendance',
    lastSevenDays: '7 derniers jours',
    historyLabel: 'Usage sur les sept derniers jours',
    historyHint: 'Survolez le graphique ou sélectionnez-le et utilisez les flèches pour voir l’usage.',
    historyEmpty: 'Aucun historique d’usage.',
    extraCredits: 'Crédits additionnels',
    resetUnknown: 'réinitialisation inconnue',
    providers: 'Fournisseurs',
    providersHint: "Un fournisseur masqué disparaît de l'anneau, de la tuile et de la tendance.",
    thresholds: 'Seuils',
    thresholdsHint: "Sous le seuil d'avertissement l'anneau reste neutre ; au-delà du critique il passe au rouge.",
    warning: 'Avertissement (%)',
    critical: 'Critique (%)',
    saveFailed: 'Réglage non enregistré',
    windows: 'fenêtre',
    windowFiveHour: '5 heures',
    windowSevenDay: '7 jours',
    windowDaily: 'Quotidien',
    windowWeekly: 'Hebdomadaire',
    windowMonthly: 'Mensuel',
    windowSevenDayOpus: '7 jours · Opus',
    windowSevenDaySonnet: '7 jours · Sonnet',
    networkFailed: 'La requête réseau a échoué',
    networkTimeout: 'La requête réseau a expiré',
    networkAborted: 'La requête réseau a été interrompue',
    networkDetail: '{summary} — {message}',
  },
  'zh-CN': {
    title: 'LLM 配额',
    open: '打开 LLM 配额',
    refresh: '刷新',
    loading: '加载中…',
    loadFailed: '用量暂不可用',
    unknown: '未知',
    unsupported: '此提供商暂无用量探测功能',
    unavailable: '用量探测暂不可用',
    notSignedIn: '未登录',
    connectClaude: '请在 CLI 中登录 Claude Code：运行 claude，然后输入 /login。',
    connectGrok: '请在 CLI 中登录 Grok：运行 grok login。',
    connectCopilot: '请在 CLI 中登录 GitHub Copilot：运行 copilot login。',
    connectCodex: '请在 CLI 中登录 Codex：运行 codex login。',
    connect: '请通过此提供商的 CLI 登录。',
    stale: '上次已知用量 — 暂时无法刷新',
    errorDetail: '{message}',
    percentUsed: '已用 {value}%',
    providersAvailable: '已测量 {value} 个提供商',
    history: '趋势',
    lastSevenDays: '最近 7 天',
    historyLabel: '最近七天的用量',
    historyHint: '将鼠标悬停在图表上，或聚焦后使用方向键查看用量。',
    historyEmpty: '暂无用量历史。',
    extraCredits: '额外额度',
    resetUnknown: '重置时间未知',
    providers: '提供商',
    providersHint: '隐藏的提供商不会出现在配额环、卡片或趋势图中。',
    thresholds: '阈值',
    thresholdsHint: '低于警告阈值时，配额环保持中性色；超过严重阈值时会变红。',
    warning: '警告（%）',
    critical: '严重（%）',
    saveFailed: '无法保存设置',
    windows: '时间窗口',
    windowFiveHour: '5 小时',
    windowSevenDay: '7 天',
    windowDaily: '每日',
    windowWeekly: '每周',
    windowMonthly: '每月',
    windowSevenDayOpus: '7 天 · Opus',
    windowSevenDaySonnet: '7 天 · Sonnet',
    networkFailed: '网络请求失败',
    networkTimeout: '网络请求超时',
    networkAborted: '网络请求已中断',
    networkDetail: '{summary} — {message}',
  },
})

// Same drawing as `icon.svg` (the gallery picto): the widget window shows it.
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8" stroke-opacity=".35"/><path d="M12 4a8 8 0 0 1 7.2 11.5"/><path d="M12 8.5V12l2.5 1.5"/></svg>'
const ACTIVE_REFRESH_MS = 2 * 60_000
const BACKGROUND_REFRESH_MS = 5 * 60_000
const h = React.createElement

/* Small sizes go through `style`: an arbitrary Tailwind value (`text-[10px]`)
   written in a plugin is never compiled — the product scans only its own
   sources. See "No arbitrary Tailwind value" in docs/PLUGINS.md. */
const SMALL = { fontSize: 10 }
const LABEL = { fontSize: 11 }
const PROSE = { maxWidth: '65ch' }

function riskColor(value, warning, critical) {
  if (value === null || value === undefined) return 'hsl(var(--muted-foreground))'
  if (value >= critical) return 'hsl(var(--destructive))'
  if (value >= warning) return 'hsl(var(--warning, 38 92% 50%))'
  return 'hsl(var(--success, 142 71% 45%))'
}

function clamp(value) {
  return Math.max(0, Math.min(100, value))
}

function usageWindows(entry) {
  return (entry.usage && entry.usage.windows) || {}
}

function quotaRisk(entry) {
  const windows = usageWindows(entry)
  const values = Object.values(windows)
    .filter((window) => window && Number.isFinite(window.utilization))
    .map((window) => window.utilization)
  const extra = entry.usage && entry.usage.extra
  if (extra && extra.is_enabled && Number.isFinite(extra.utilization)) values.push(extra.utilization)
  if (values.length) return Math.max(...values)
  if (entry.risk !== null && entry.risk !== undefined) return entry.risk
  const first = Object.values(windows).find(Boolean) || null
  return first ? first.utilization : null
}

function quotaWindows(entry) {
  const windows = usageWindows(entry)
  return Object.entries(windows).filter(([, window]) => window)
}

function quotaRings(entry) {
  const windows = usageWindows(entry)
  const short = windows.five_hour || windows.daily || null
  const long = windows.seven_day || windows.weekly || windows.monthly || null
  if (short && long) {
    return { value: short.utilization, outerValue: long.utilization }
  }
  const only = short || long || null
  if (only) return { value: only.utilization, outerValue: null }
  return { value: quotaRisk(entry), outerValue: null }
}

/** Quotas measure the Claude product, not its parent company. Other providers
 * keep the brand declared by the runtime catalogue, or fall back to matching
 * their backend id or display label when the runtime omits `brand`. */
function quotaBrand(brand, backend = '', label = '') {
  const named = String(brand || '').trim().toLowerCase()
  if (named) return named === 'anthropic' ? 'claude' : named
  const normalized = String(backend || '')
    .trim()
    .toLowerCase()
    .replace(/^acp:/, '')
    .replace(/@.*$/, '')
  const map = {
    antigravity: 'gemini',
    codex: 'openai',
    copilot: 'github',
    claude: 'claude',
    grok: 'grok',
    hermes: 'nous',
    opencode: 'opencode',
  }
  if (map[normalized]) return map[normalized]
  const haystack = `${normalized} ${String(label || '').trim().toLowerCase()}`
  const matchers = [
    ['mistral', 'mistral'],
    ['gemini', 'gemini'],
    ['antigravity', 'gemini'],
    ['deepseek', 'deepseek'],
    ['ollama', 'ollama'],
    ['qwen', 'qwen'],
    ['zhipu', 'zhipu'],
    ['moonshot', 'moonshot'],
    ['grok', 'grok'],
    ['claude', 'claude'],
    ['anthropic', 'claude'],
    ['openai', 'openai'],
    ['codex', 'openai'],
    ['github', 'github'],
    ['copilot', 'github'],
    ['opencode', 'opencode'],
    ['hermes', 'nous'],
  ]
  for (const [needle, resolved] of matchers) {
    if (haystack.includes(needle)) return resolved
  }
  return ''
}

/**
 * One store per plugin instance feeds every surface. Topbar and cockpit mount
 * independently, but must never start two polling loops or two simultaneous
 * quota requests for the same account.
 */
function createQuotaStore(ctx) {
  /** @type {{ data: any, history: any, loading: boolean, failed: string | null }} */
  let snapshot = { data: null, history: null, loading: true, failed: null }
  let request = null
  // A ↻ pressed while a poll is in flight: that poll read the cache, so the
  // forced reading runs right after it instead of being swallowed.
  let forceQueued = false
  let timer = null
  // Bumped when another person signs in: a reading started for the previous
  // account lands after the reset and must not show their quotas.
  let generation = 0
  const listeners = new Set()

  const emit = (patch) => {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) listener()
  }

  /** `force` is the ↻ button's: the daemon then skips the probes' cache. Never the polling loop's. */
  const refresh = (force = false) => {
    // Strictly `true`: a handler wired as `onClick: refresh` would hand an event over.
    const forced = force === true
    if (request) {
      if (forced) forceQueued = true
      return request
    }
    const mine = generation
    request = (async () => {
      try {
        const response = await ctx.api(forced ? 'all?refresh=1' : 'all')
        if (!response.ok) {
          const body = await response.json().catch(() => null)
          throw new Error(body && body.error ? body.error : `usage ${response.status}`)
        }
        const data = await response.json()
        const historyResponse = await ctx.api('history')
        const history = historyResponse.ok ? await historyResponse.json() : snapshot.history
        if (mine === generation) emit({ data, history, loading: false, failed: null })
      } catch (error) {
        if (mine === generation) emit({ loading: false, failed: error && error.message ? error.message : t('loadFailed') })
      } finally {
        if (mine === generation) {
          request = null
          if (forceQueued) {
            forceQueued = false
            void refresh(true)
          } else {
            schedule()
          }
        }
      }
    })()
    return request
  }

  const schedule = () => {
    if (timer) clearTimeout(timer)
    if (!listeners.size) return
    const entries = (snapshot.data && snapshot.data.entries) || []
    // Same rule as quotaShouldKeepPolling in the host half: a missing CLI
    // session will not appear by retrying, even when another backend is
    // only unsupported. Manual refresh and tab focus still re-check.
    if (entries.length && entries.some((entry) => entry.state === 'disconnected')) return
    timer = setTimeout(() => { void refresh() }, document.visibilityState === 'visible' ? ACTIVE_REFRESH_MS : BACKGROUND_REFRESH_MS)
  }
  const onVisibility = () => {
    if (document.visibilityState === 'visible') void refresh()
    else schedule()
  }
  const subscribe = (listener) => {
    listeners.add(listener)
    if (listeners.size === 1) {
      document.addEventListener('visibilitychange', onVisibility)
      void refresh()
    }
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        document.removeEventListener('visibilitychange', onVisibility)
        if (timer) clearTimeout(timer)
        timer = null
      }
    }
  }
  const getSnapshot = () => snapshot

  // Another person signed in on this page: the quotas on screen are the
  // previous account's. Drop them and read this one's.
  const forget = () => {
    generation += 1
    request = null
    forceQueued = false
    if (timer) clearTimeout(timer)
    timer = null
    emit({ data: null, history: null, loading: true, failed: null })
    if (listeners.size) void refresh()
  }

  return {
    refresh,
    forget,
    useQuota() {
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    },
  }
}

/**
 * Risk ring, in SVG.
 *
 * SVG and not a conic gradient in a Tailwind class: the product compiles its
 * CSS from `app/src/**` ONLY, so a class with an arbitrary value written in a
 * plugin (`bg-[conic-gradient(…)]`) never exists in the shipped stylesheet —
 * the ring was invisible, only the number remained. General rule in
 * `docs/PLUGINS.md`: in a plugin, no arbitrary Tailwind value; inline `style`
 * or SVG.
 *
 * The brand logo sits in the centre; the percentage reads next to the ring,
 * not inside it — at 28 px, a number centred under a logo is unreadable.
 */
function QuotaRing({ value, outerValue = null, size = 34, brand, backend, label, stale = false, warning = 70, critical = 90 }) {
  const hasOuter = outerValue !== null && outerValue !== undefined
  const stroke = hasOuter ? 3 : Math.max(3, Math.round(size / 8))
  const outerRadius = (size - stroke) / 2
  const innerRadius = hasOuter ? outerRadius - stroke - 1 : outerRadius
  const ring = (ringValue, radius) => {
    const circumference = 2 * Math.PI * radius
    const known = ringValue !== null && ringValue !== undefined
    return h(React.Fragment, null,
      h('circle', {
        cx: size / 2, cy: size / 2, r: radius, fill: 'none',
        stroke: 'hsl(var(--muted))', strokeWidth: stroke,
      }),
      known ? h('circle', {
        cx: size / 2, cy: size / 2, r: radius, fill: 'none',
        stroke: riskColor(ringValue, warning, critical), strokeWidth: stroke, strokeLinecap: 'round',
        strokeDasharray: `${circumference} ${circumference}`,
        strokeDashoffset: circumference * (1 - clamp(ringValue) / 100),
        transform: `rotate(-90 ${size / 2} ${size / 2})`,
        style: { transition: 'stroke-dashoffset 300ms ease' },
      }) : null)
  }
  const logoBrand = quotaBrand(brand, backend, label)
  const logoSize = size * (hasOuter ? 0.36 : 0.44)
  const knownValues = [value, outerValue].filter((item) => item !== null && item !== undefined)
  const risk = knownValues.length ? Math.max(...knownValues) : null
  return h('span', {
    className: 'relative grid shrink-0 place-items-center',
    style: { width: size, height: size },
    role: 'img',
    'aria-label': risk === null ? t('unknown') : t('percentUsed', { value: Math.round(risk) }),
  },
  h('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' },
    hasOuter ? ring(outerValue, outerRadius) : null,
    ring(value, innerRadius)),
  h('span', { className: 'absolute grid place-items-center', style: { width: logoSize, height: logoSize } },
    h(BrandMark, { brand: logoBrand, className: 'size-full' })),
  stale ? h('span', {
    className: 'absolute -bottom-0.5 -right-0.5 grid size-3 place-items-center rounded-full bg-background',
    style: { color: 'hsl(var(--warning, 38 92% 50%))' },
    title: t('stale'),
    'aria-label': t('stale'),
  }, h(RefreshIcon)) : null)
}
const WINDOW_LABELS = {
  five_hour: 'windowFiveHour',
  seven_day: 'windowSevenDay',
  daily: 'windowDaily',
  weekly: 'windowWeekly',
  monthly: 'windowMonthly',
  seven_day_opus: 'windowSevenDayOpus',
  seven_day_sonnet: 'windowSevenDaySonnet',
}

function windowLabel(name) {
  const key = Object.hasOwn(WINDOW_LABELS, name) ? WINDOW_LABELS[name] : null
  return key ? t(key) : name.replace(/_/g, ' ')
}

/** Add a translated explanation without losing the provider's diagnostic text. */
function errorLabel(error) {
  const message = String(error)
  const key = /\b(?:timeout|timed?\s*out|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)\b/i.test(message)
    ? 'networkTimeout'
    : /\b(?:AbortError|aborted|abort|interrupted)\b/i.test(message)
      ? 'networkAborted'
      : /failed to fetch|fetch failed|failed to perform fetch|NetworkError|network (?:request|connection|error)|(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)|load failed/i.test(message)
        ? 'networkFailed' : null
  return key ? t('networkDetail', { summary: t(key), message }) : message
}


const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1000

function resetLabel(iso, windowName) {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return t('resetUnknown')
  const showCalendarDate = windowName === 'monthly' || date.getTime() - Date.now() > SIX_DAYS_MS
  const options = showCalendarDate
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { weekday: 'short', hour: '2-digit', minute: '2-digit' }
  return new Intl.DateTimeFormat(getLocale(), options).format(date)
}

// The usage endpoint reports credits in minor units (900 = 9.00 EUR).
function money(minorUnits, currency) {
  const value = minorUnits / 100
  const whole = Number.isInteger(value)
  return new Intl.NumberFormat(getLocale(), {
    style: 'currency', currency: currency || 'USD',
    minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  }).format(value)
}

function Bar({ value, warning, critical }) {
  return h('div', { className: 'h-1 overflow-hidden rounded-full bg-muted' },
    h('div', {
      className: 'h-full rounded-full motion-reduce:transition-none',
      style: {
        width: `${clamp(value)}%`,
        backgroundColor: riskColor(value, warning, critical),
        transition: 'width 200ms ease',
      },
    }))
}

function QuotaRows({ entries, compact = false, warning = 70, critical = 90 }) {
  const prepared = entries.map((entry) => {
    const windows = quotaWindows(entry)
    const extra = entry.usage && entry.usage.extra
    const measured = (entry.state === 'available' || entry.state === 'stale')
      && (windows.length > 0 || Boolean(extra && extra.is_enabled))
    return { entry, windows, extra, measured, rings: quotaRings(entry), risk: quotaRisk(entry) }
  })
  const measuredEntries = prepared.filter((item) => item.measured)
  const unmeasuredEntries = prepared.filter((item) => !item.measured)

  return h('div', { className: cn('flex flex-col gap-2', !compact && 'mt-3') },
    measuredEntries.length > 0
      ? h('div', { 'data-quota-grid': 'measured', className: 'grid grid-cols-2 gap-2' },
        measuredEntries.map(({ entry, windows, extra, rings, risk }) => h('div', {
          key: entry.backend,
          'data-quota-tile': entry.backend,
          className: 'flex min-w-0 flex-col gap-2 rounded-lg bg-muted/40 p-2.5',
        },
        h('div', { className: 'flex items-center gap-2' },
          h(QuotaRing, {
            ...rings,
            size: compact ? 32 : 38,
            brand: entry.brand,
            backend: entry.backend,
            label: entry.label,
            stale: entry.stale,
            warning,
            critical,
          }),
          h('span', {
            className: 'min-w-0 flex-1 truncate text-xs font-semibold text-foreground',
            title: entry.label,
          }, entry.label),
          h('span', {
            className: 'shrink-0 font-medium tabular-nums text-muted-foreground',
            style: SMALL,
          }, risk === null ? t('unknown') : `${Math.round(risk)}%`)),
        h('div', { 'data-quota-bars': '', className: 'mt-auto flex flex-col gap-1.5' },
          windows.map(([windowName, window]) => {
            const label = windowLabel(windowName)
            return h('div', { key: windowName },
              h('div', { className: 'mb-0.5 flex items-baseline justify-between gap-1 text-muted-foreground', style: SMALL },
                // Known provider windows are localized; unfamiliar names stay readable.
                h('span', { className: 'min-w-0 truncate', title: label }, label),
                h('span', { className: 'shrink-0 tabular-nums' }, resetLabel(window.resets_at, windowName))),
              h(Bar, { value: window.utilization, warning, critical }))
          }),
          extra && extra.is_enabled
            ? h('div', null,
              h('div', { className: 'mb-0.5 flex items-baseline justify-between gap-1 text-muted-foreground', style: SMALL },
                h('span', { className: 'min-w-0 truncate', title: t('extraCredits') }, t('extraCredits')),
                h('span', { className: 'shrink-0 tabular-nums' },
                  `${money(extra.used_credits, extra.currency)} / ${money(extra.monthly_limit, extra.currency)}`)),
              h(Bar, { value: extra.utilization, warning, critical }))
            : null))))
      : null,
    unmeasuredEntries.length > 0
      ? h('div', { 'data-quota-rows': 'unmeasured', className: 'flex flex-col gap-1.5' },
        // No numbers rather than a zero gauge: an absent probe and an empty
        // quota must never look alike. A missing CLI session is idle, not
        // an error — no destructive colour, no retry copy.
        unmeasuredEntries.map(({ entry, rings, risk }) => h('div', {
          key: entry.backend,
          'data-quota-row': entry.backend,
          className: 'flex items-start gap-2.5 rounded-lg bg-muted/30 px-2.5 py-2',
        },
        h(QuotaRing, {
          ...rings,
          size: 28,
          brand: entry.brand,
          backend: entry.backend,
          label: entry.label,
          stale: entry.stale,
          warning,
          critical,
        }),
        h('div', { className: 'min-w-0 flex-1' },
          h('div', { className: 'flex items-baseline justify-between gap-2' },
            h('span', { className: 'truncate text-xs font-semibold text-foreground', title: entry.label }, entry.label),
            h('span', { className: 'shrink-0 tabular-nums text-muted-foreground', style: SMALL },
              risk === null ? t('unknown') : `${Math.round(risk)}%`)),
          h('div', { className: 'mt-0.5 text-muted-foreground', style: SMALL },
            entry.state === 'disconnected'
              ? h('div', { role: 'status' },
                h('p', null, t('notSignedIn')),
                h('p', { className: 'mt-0.5' }, entry.backend === 'grok' ? t('connectGrok')
                  : entry.backend === 'copilot' ? t('connectCopilot')
                  : entry.backend === 'codex' ? t('connectCodex')
                  : entry.backend === 'claude' ? t('connectClaude') : t('connect')))
              : h('p', null, entry.state === 'unsupported' ? t('unsupported') : t('unavailable')),
            entry.error && entry.state !== 'disconnected'
              ? h('p', { className: 'mt-0.5 break-words text-destructive' },
                t('errorDetail', { message: errorLabel(entry.error) }))
              : null)))))
      : null)
}

const HISTORY_WINDOW_MS = 7 * 24 * 60 * 60_000
const HISTORY_SNAPSHOT_TOLERANCE_MS = 30 * 60_000
// Curated series palette with >= 3:1 WCAG 1.4.11 contrast on both dark (#1d2026) and light (#ffffff) surfaces.
const HISTORY_SERIES_PALETTE = [
  'hsl(217 91% 60%)',
  'hsl(0 84% 60%)',
  'hsl(160 84% 34%)',
  'hsl(271 91% 65%)',
  'hsl(32 95% 44%)',
  'hsl(192 91% 36%)',
]

function historySeriesColor(index) {
  if (index < HISTORY_SERIES_PALETTE.length) return HISTORY_SERIES_PALETTE[index]
  return `hsl(${((217 + index * 137.508) % 360).toFixed(1)} 78% 56%)`
}

function QuotaHistory({ history, entries, className = '' }) {
  const [hoveredAt, setHoveredAt] = React.useState(null)
  const now = Date.now()
  const cutoff = now - HISTORY_WINDOW_MS
  const labels = new Map(entries.map((entry) => [entry.backend, entry.label]))
  const points = ((history && history.points) || []).filter((point) =>
    Number.isFinite(point.at) && Number.isFinite(point.risk)
      && point.at >= cutoff && point.at <= now && labels.has(point.backend))
  const grouped = new Map()
  for (const point of points) grouped.set(point.backend, [...(grouped.get(point.backend) || []), point])
  const series = [...grouped.entries()].map(([backend, values], index) => ({
    backend,
    label: labels.get(backend) || backend,
    values: values.sort((a, b) => a.at - b.at),
    color: historySeriesColor(index),
  }))
  const allPoints = series.flatMap((item) => item.values).sort((a, b) => a.at - b.at)
  const nearest = (values, at) => values.reduce((best, point) =>
    !best || Math.abs(point.at - at) < Math.abs(best.at - at) ? point : best, null)
  const selected = hoveredAt === null ? null : nearest(allPoints, hoveredAt)
  const activePoints = selected
    ? series.map((item) => ({ item, point: nearest(item.values, selected.at) }))
      .filter(({ item, point }) => point && (Math.abs(point.at - selected.at) <= HISTORY_SNAPSHOT_TOLERANCE_MS
        || point.backend === selected.backend))
    : []
  const xFor = (at) => 4 + Math.max(0, Math.min(1, (at - cutoff) / HISTORY_WINDOW_MS)) * 292
  const yFor = (risk) => 56 - clamp(risk) * 0.48
  const tooltipId = React.useId()
  const selectAtPointer = (event) => {
    if (!allPoints.length) return
    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.width <= 0) return
    const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    setHoveredAt(cutoff + fraction * HISTORY_WINDOW_MS)
  }
  const moveByKeyboard = (event) => {
    if (!allPoints.length) return
    const times = [...new Set(allPoints.map((point) => point.at))]
    const current = selected ? times.indexOf(selected.at) : -1
    if (event.key === 'Escape') {
      setHoveredAt(null)
      return
    }
    let next = null
    if (event.key === 'ArrowRight') next = Math.min(times.length - 1, current + 1)
    if (event.key === 'ArrowLeft') next = Math.max(0, current < 0 ? times.length - 1 : current - 1)
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = times.length - 1
    if (next !== null) {
      event.preventDefault()
      setHoveredAt(times[next])
    }
  }
  const formattedAt = selected
    ? new Intl.DateTimeFormat(getLocale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(selected.at))
    : null

  return h('section', { className: cn('mt-4 min-w-0', className) },
    h('div', { className: 'mb-2 flex items-baseline justify-between gap-3' },
      h('span', { className: 'font-medium', style: LABEL }, t('history')),
      h('span', { className: 'text-muted-foreground', style: SMALL }, t('lastSevenDays'))),
    h('div', {
      id: tooltipId,
      role: 'tooltip',
      className: 'mb-1 flex min-h-4 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground',
      style: SMALL,
    },
    selected
      ? h(React.Fragment, null,
        h('span', { className: 'font-medium text-foreground' }, formattedAt),
        activePoints.map(({ item, point }) => h('span', {
          key: item.backend,
          'data-tooltip-item': item.backend,
          className: 'inline-flex min-w-0 items-center gap-1.5 text-foreground',
        },
        h('span', {
          className: 'size-2 shrink-0 rounded-full',
          'aria-hidden': 'true',
          style: { backgroundColor: item.color },
        }),
        h('span', { className: 'break-words text-foreground' },
          `${item.label} `,
          h('span', { className: 'tabular-nums' }, `${Math.round(clamp(point.risk))}%`)))))
      : h('span', { className: 'text-muted-foreground' }, allPoints.length ? t('historyHint') : t('historyEmpty'))),
    h('svg', {
      viewBox: '0 0 300 64',
      preserveAspectRatio: 'none',
      role: 'img',
      tabIndex: 0,
      'aria-label': t('historyLabel'),
      'aria-describedby': tooltipId,
      'aria-keyshortcuts': 'ArrowLeft ArrowRight Home End Escape',
      onPointerMove: selectAtPointer,
      onPointerLeave: () => setHoveredAt(null),
      onClick: selectAtPointer,
      onKeyDown: moveByKeyboard,
      className: 'h-16 w-full touch-pan-y focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    },
    h('rect', { x: 0, y: 0, width: 300, height: 64, fill: 'transparent', pointerEvents: 'all' }),
    [1, 2, 3, 4, 5, 6].map((day) => h('line', {
      key: day,
      x1: 4 + (day / 7) * 292,
      y1: 5,
      x2: 4 + (day / 7) * 292,
      y2: 59,
      stroke: 'currentColor',
      strokeOpacity: 0.12,
    })),
    h('path', { d: 'M0 32H300', stroke: 'currentColor', strokeOpacity: 0.18, strokeDasharray: '3 4' }),
    series.map((item) => h('path', {
      key: item.backend,
      'data-series': item.backend,
      d: item.values.map((point, pointIndex) => {
        const x = xFor(point.at)
        const y = yFor(point.risk)
        return `${pointIndex === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
      }).join(' '),
      fill: 'none',
      stroke: item.color,
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      vectorEffect: 'non-scaling-stroke',
    })),
    series.map((item) => {
      const firstPoint = item.values[0]
      const lastPoint = item.values[item.values.length - 1]
      if (!firstPoint || !lastPoint) return null
      const firstX = xFor(firstPoint.at)
      const lastX = xFor(lastPoint.at)
      const lastY = yFor(lastPoint.risk)
      const collapsed = item.values.length === 1 || Math.abs(lastX - firstX) <= 1
      return h(React.Fragment, { key: item.backend },
        collapsed
          ? h('line', {
            x1: Math.max(4, lastX - 5),
            y1: lastY,
            x2: Math.min(296, lastX + 5),
            y2: lastY,
            stroke: item.color,
            strokeOpacity: 0.45,
            strokeWidth: 1.5,
            strokeLinecap: 'round',
            vectorEffect: 'non-scaling-stroke',
            pointerEvents: 'none',
          })
          : null,
        h('circle', {
          'data-series-point': item.backend,
          cx: lastX,
          cy: lastY,
          r: collapsed ? 3 : 2.5,
          fill: item.color,
          pointerEvents: 'none',
        }))
    }),
    selected ? h('line', {
      'data-hover-guide': '',
      x1: xFor(selected.at),
      y1: 5,
      x2: xFor(selected.at),
      y2: 59,
      stroke: 'currentColor',
      strokeOpacity: 0.65,
      strokeDasharray: '2 2',
      pointerEvents: 'none',
    }) : null,
    activePoints.map(({ item, point }) => h('circle', {
      key: item.backend,
      'data-hover-point': item.backend,
      cx: xFor(point.at),
      cy: yFor(point.risk),
      r: 3,
      fill: item.color,
      stroke: 'hsl(var(--background))',
      strokeWidth: 1.5,
      pointerEvents: 'none',
    }))))
}

/** Circular arrow, inline: a plugin ships its own icons rather than reaching
 *  into the product's icon set, which is not part of the contract. */
function RefreshIcon() {
  return h('svg', {
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
    strokeLinecap: 'round', strokeLinejoin: 'round', className: 'size-3.5', 'aria-hidden': 'true',
  }, h('path', { d: 'M21 12a9 9 0 1 1-3-6.7L21 8' }), h('path', { d: 'M21 3v5h-5' }))
}

function compactPopoverMaxHeight() {
  if (typeof window === 'undefined') return 640
  const viewportHeight = window.visualViewport?.height || window.innerHeight
  return Math.min(viewportHeight * 0.68, 640)
}

/**
 * The rings, in a compact zone: side by side on the top bar's line, stacked in
 * a sidebar. A click opens the detail in the platform's anchored popover —
 * under the rings on the line, beside them in a column — which keeps it inside
 * the window, phone included.
 */
function makeCompact(store) {
  return function QuotaCompact({ vertical = false }) {
    const { data, history, failed } = store.useQuota()
    const [open, setOpen] = React.useState(false)
    const [maxHeight, setMaxHeight] = React.useState(compactPopoverMaxHeight)
    const anchor = React.useRef(null)
    const panelId = React.useId()
    const entries = (data && data.entries) || []
    const risk = (data && data.highestRisk && data.highestRisk.utilization) ?? null
    const thresholds = (data && data.thresholds) || { warning: 70, critical: 90 }
    React.useEffect(() => {
      if (!open) return undefined
      const update = () => {
        setMaxHeight(compactPopoverMaxHeight())
      }
      update()
      window.addEventListener('resize', update)
      window.visualViewport?.addEventListener('resize', update)
      return () => {
        window.removeEventListener('resize', update)
        window.visualViewport?.removeEventListener('resize', update)
      }
    }, [open])
    return h(React.Fragment, null,
      h('button', {
        ref: anchor,
        type: 'button',
        'aria-label': t('open'),
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': open ? panelId : undefined,
        onClick: () => setOpen((value) => !value),
        className: cn(
          'flex items-center gap-1.5 rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          vertical ? 'flex-col p-0.5' : 'h-9 px-1.5',
          open && 'text-foreground',
        ),
      },
      h('span', { 'data-quota-rings': vertical ? 'vertical' : 'horizontal', className: cn('flex items-center gap-1', vertical && 'flex-col') },
        entries.map((entry) => h(QuotaRing, {
          key: entry.backend,
          ...quotaRings(entry),
          size: 34,
          brand: entry.brand,
          backend: entry.backend,
          label: entry.label,
          stale: entry.stale,
          warning: thresholds.warning,
          critical: thresholds.critical,
        }))),
      // A column has no width for the figure; the rings carry it.
      vertical ? null : h('span', { className: 'hidden font-semibold tabular-nums lg:inline', style: LABEL },
        risk === null ? '—' : `${Math.round(risk)}%`)),
      h(AnchoredPopover, {
        open,
        onClose: () => setOpen(false),
        anchorRef: anchor,
        placement: vertical ? 'beside' : 'below',
        width: 472,
        maxHeight,
        id: panelId,
        label: t('title'),
        className: 'p-0',
      },
        h('div', { className: 'flex min-h-0 flex-1 flex-col' },
          h('div', { className: 'flex shrink-0 items-center justify-between gap-3 px-3 pb-2 pt-3' },
            h('span', { className: 'text-sm font-semibold' }, t('title')),
            h('button', {
              type: 'button',
              onClick: () => void store.refresh(true),
              className: 'rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              'aria-label': t('refresh'),
            }, h(RefreshIcon)),
          ),
          h('div', { className: 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3' },
            failed && !data
              ? h('div', { className: 'py-5 text-center text-xs' },
                h('p', { className: 'text-muted-foreground' }, t('loadFailed')),
                h('p', { className: 'mt-1 break-words text-destructive' }, errorLabel(failed)))
              : h(QuotaRows, { entries, compact: true, warning: thresholds.warning, critical: thresholds.critical })),
          failed && !data
            ? null
            : h('div', { className: 'shrink-0 px-3 pb-3 pt-3' },
              h(QuotaHistory, { history, entries, className: 'mt-0' })))))
  }
}

function makeWidget(store) {
  const QuotaCompact = makeCompact(store)
  /** @param {Record<string, never> | import('@timon-ai/sdk').WidgetChromeProps} props */
  // `handle` is the host's grip and gear, given from apiVersion 17 (hence the
  // manifest's 17). An older template read the same object as `poignee`.
  return function QuotaWidget({ handle, className, orientation, compact }) {
    const { data, history, loading, failed } = store.useQuota()
    // In a compact zone the widget is its rings and their popover (the host
    // lays them out on a line or in a column, the grip following); in a wide
    // zone it is the tile. Same store, so both forms show the same reading.
    if (compact || orientation === 'horizontal') {
      return h(React.Fragment, null, h(QuotaCompact, { vertical: orientation !== 'horizontal' }), handle)
    }
    const entries = (data && data.entries) || []
    const measured = entries.filter((entry) => entry.state === 'available').length
    const thresholds = (data && data.thresholds) || { warning: 70, critical: 90 }
    return h(Tile, {
      title: t('title'),
      subtitle: loading ? t('loading') : t('providersAvailable', { value: measured }),
      className,
      actions: h(React.Fragment, null,
        h('button', {
          type: 'button',
          onClick: () => void store.refresh(true),
          className: 'rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          'aria-label': t('refresh'),
        }, h(RefreshIcon)),
        handle),
    }, failed && !data
      ? h('div', { className: 'm-auto px-3 text-center text-xs' },
        h('p', { className: 'text-muted-foreground' }, t('loadFailed')),
        h('p', { className: 'mt-1 break-words text-destructive' }, errorLabel(failed)))
      : h(React.Fragment, null,
        h(QuotaHistory, { history, entries }),
        h(QuotaRows, { entries, warning: thresholds.warning, critical: thresholds.critical })))
  }
}

function makeSettings(ctx) {
  return function QuotaSettings() {
    const [state, setState] = React.useState(null)
    const [saving, setSaving] = React.useState(false)
    const [error, setError] = React.useState(false)

    const load = React.useCallback(async () => {
      const response = await ctx.api('providers')
      if (response.ok) setState(await response.json())
    }, [])
    React.useEffect(() => { void load() }, [load])

    const save = React.useCallback(async (key, value) => {
      setSaving(true)
      const response = await ctx.settings.set(key, value)
      setSaving(false)
      setError(!response.ok)
      if (response.ok) await load()
    }, [load])

    if (!state) return h('p', { className: 'py-6 text-sm text-muted-foreground' }, t('loading'))
    const hidden = state.settings.hiddenBackends

    return h('div', { className: 'flex flex-col gap-2' },
      h('section', { className: 'py-4' },
        h('h3', { className: 'text-sm font-medium' }, t('providers')),
        h('p', { className: 'mt-1 text-xs text-muted-foreground', style: PROSE }, t('providersHint')),
        h('div', { className: 'mt-3 space-y-1' }, state.providers.map((provider) => h('label', {
          key: provider.id,
          className: 'flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/50',
        },
        h(Switch, {
          checked: !hidden.includes(provider.id),
          disabled: saving,
          onCheckedChange: (checked) => void save('hiddenBackends', (checked
            ? hidden.filter((id) => id !== provider.id)
            : [...hidden, provider.id]).join(',')),
        }),
        h('span', { className: 'min-w-0 flex-1 text-sm' }, provider.label),
        provider.measurable
          ? null
          : h('span', { className: 'text-xs text-muted-foreground' }, t('unsupported')))))),
      h('section', { className: 'py-4' },
        h('h3', { className: 'text-sm font-medium' }, t('thresholds')),
        h('p', { className: 'mt-1 text-xs text-muted-foreground', style: PROSE }, t('thresholdsHint')),
        h('div', { className: 'mt-3 flex max-w-sm gap-4' },
          h('label', { className: 'flex-1 text-xs text-muted-foreground' }, t('warning'),
            h(Input, {
              type: 'number', min: 1, max: 99, defaultValue: state.settings.warningAt, className: 'mt-1',
              onBlur: (event) => void save('warningAt', Number(event.target.value)),
            })),
          h('label', { className: 'flex-1 text-xs text-muted-foreground' }, t('critical'),
            h(Input, {
              type: 'number', min: 2, max: 100, defaultValue: state.settings.criticalAt, className: 'mt-1',
              onBlur: (event) => void save('criticalAt', Number(event.target.value)),
            }))),
        error ? h('p', { className: 'mt-2 text-xs text-destructive' }, t('saveFailed')) : null))
  }
}

/** @param {import('@timon-ai/sdk').ClientContext} ctx */
export function apply(ctx) {
  const store = createQuotaStore(ctx)
  const disposeWidget = ctx.slots.register(
    // ONE widget, shaped by its zone (`compact`, `orientation`): the rings on
    // the top bar's line or stacked in a sidebar, the tile in a wide zone. `frame: 'none'`: it paints its
    // own frame, so it receives the drag handle and the rail's classes.
    // `bar`: admitted on the top bar's line. `placedByDefault`: it starts there
    // on every view, where the ring always was, even in a layout saved before.
    // `key: 'quota'` + `formerKeys: ['']`: the old tile was registered without
    // a key (`plugin:quota-monitor`) and sits in the palette of most saved
    // layouts; a new id keeps the ring from inheriting that removal, and `''`
    // hands down the tile's place to whoever had put it on screen.
    {
      slot: 'cockpit.widget',
      key: 'quota',
      widget: {
        title: t('title'), zone: 'topbar.widget', height: 260, minHeight: 160, frame: 'none',
        bar: true, placedByDefault: true, formerKeys: [''], icon: ICON,
      },
    },
    makeWidget(store),
  )
  const disposeSettings = ctx.slots.register({ slot: 'settings.section' }, makeSettings(ctx))
  // The plugin is not loaded again when another person signs in on the page:
  // what the store read belongs to the previous account (client API 20; on an
  // older Timon the next poll replaces it).
  const disposeAccount = typeof platform.onAccountChange === 'function'
    ? platform.onAccountChange(() => store.forget())
    : () => {}
  return () => {
    disposeAccount()
    disposeSettings()
    disposeWidget()
  }
}
