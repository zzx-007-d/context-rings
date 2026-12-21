import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextBreakdown, SessionPromptCache, SessionRateLimit, Timer } from 'claude-code'

import type { Cache, Context, Limit, Master } from '../types'

const context = atom({ plugin: 'context-rings', key: 'context' } as const, null)
const limits = atom({ plugin: 'context-rings', key: 'limits' } as const, [] as Limit[])
const cache = atom({ plugin: 'context-rings', key: 'cache' } as const, null)
// The time the cache countdown and the limits' time to reset are measured
// from, moved on as their figures change.
const now = atom({ plugin: 'context-rings', key: 'now' } as const, 0)
const isShown = atom({ plugin: 'context-rings', key: 'isShown' } as const, true)
const master = atom({ plugin: 'context-rings', key: 'master' } as const, 'idle' as Master)
// A /compact one of the buttons ran hasn't ended yet.
const isCompacting = atom({ plugin: 'context-rings', key: 'isCompacting' } as const, false)

// Persisted across sessions, so the row stays hidden once turned off.
const SHOWN_KEY = 'isShown'
const TICK_MS = 60_000
// Model requests that end within this long of each other share one reading.
const REFRESH_DELAY_MS = 2_000
// How long after a compaction the context is read a second time.
const COMPACT_SETTLE_MS = 3_000
let refreshTimer: Timer | undefined
// Each reading is numbered when it starts; one that comes back after a newer
// one started is dropped, so a slow reading never replaces a fresher one.
let latestReading = 0
// When the desktop app's usage card last gave no figures: its tool failed, or
// it answered without the plan's limits. Outside the desktop app it isn't
// there, in a new chat it may not answer at first, and an account without a
// plan has no limits on it, so it's asked again a minute later, not at every
// reading. A little under the minute tick, so the next tick always asks again
// even when it runs a moment early.
const APP_RETRY_MS = 55_000
let appMissedAt = Number.NEGATIVE_INFINITY
// True while the limits come from the app's usage card; the session's own
// reports are then left aside.
let isAppLimits = false
// The card now and then can't read the numbers. Its last ones are kept for this
// long meanwhile: the session's own are older, and a new chat has none.
const APP_KEEP_MS = 10 * 60_000
let lastAppAnswer = Number.NEGATIVE_INFINITY
// The card is read at most this often, the minute tick included, so it's still
// read about once a minute.
const APP_READ_GAP_MS = 20_000
let lastAppRead = Number.NEGATIVE_INFINITY
// Moves the cache countdown on each time its figure changes.
let cacheTimer: Timer | undefined
// Moves the limits' time to reset on each time one of them changes.
let limitTimer: Timer | undefined

const LIMIT_LABELS: Record<string, string> = {
  five_hour: '5h',
  seven_day: '7d',
  spend_limit: 'spend',
}

// The rings are SVG pictures, which can't use the app's color names, so they
// get fixed colors close to the app's own. The text next to them uses the
// names and follows the theme.
const RING: Record<Tone, string> = {
  success: '#4CAF7A',
  warning: '#E3B341',
  error: '#E5534B',
  accent: '#D97757',
  muted: '#8A8A8A',
}
const TRACK = 'rgba(138,138,138,0.35)'

type Zones = { yellow: number; red: number }
type Tone = 'success' | 'warning' | 'error' | 'accent' | 'muted'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// An error's own message, without the "Error: " String() would put before it.
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

// The ring's share in use, as a whole percent rounded down, so the figure and
// its color always agree: 49% is never yellow, and 100% means really full.
const contextPercent = (c: Context) => Math.floor((c.total * 100) / c.max)

// Where yellow and red start, in percent of the ring. The ring is full where
// auto-compaction runs, so the colors follow whatever window and threshold are
// set: yellow from half of it, red from 90%. Without auto-compaction the ring
// is the model's whole window and a full one is an error, so red comes at 80%.
const steps = (c: Context) => ({ yellow: 50, red: c.threshold === null ? 80 : 90 })

const contextTone = (c: Context): Tone => {
  const { yellow, red } = steps(c)
  const percent = contextPercent(c)
  return percent >= red ? 'error' : percent >= yellow ? 'warning' : 'success'
}

// Where on the ring yellow and red start, as fractions.
const contextZones = (c: Context): Zones => {
  const { yellow, red } = steps(c)
  return { yellow: yellow / 100, red: red / 100 }
}

const limitTone = (percent: number): Tone => (percent < 50 ? 'success' : percent < 80 ? 'warning' : 'error')

// How a ring moves as it's drawn: from the fraction it showed before, with
// three pulses when its figure has just turned into a warning, and, for the
// cache, running down to empty over the time it has left (`drainMs`).
type Motion = { from?: number; pulse?: boolean; drainMs?: number }

// The animations are the picture's own, so nothing redraws while they run, and
// they stay still for a viewer who asked for less motion.
const STILL = '@media (prefers-reduced-motion:reduce){circle,g{animation:none}}'

// A small ring filled clockwise from the top to `fraction` (0 to 1). With no
// motion it's drawn exactly as it always was. With `zones` (the context's) its
// track shows faintly where yellow and red start, until it's red itself.
const SIZE = 14
const RADIUS = 5
const STROKE = 2.2
const ringSvg = (fraction: number, tone: Tone, motion: Motion = {}, zones?: Zones) => {
  const length = 2 * Math.PI * RADIUS
  const filled = Math.max(0, Math.min(1, fraction)) * length
  const c = SIZE / 2
  const zone = (from: number, to: number, color: string) =>
    to <= from
      ? ''
      : `<circle cx="${c}" cy="${c}" r="${RADIUS}" fill="none" stroke="${color}" stroke-opacity=".4" stroke-width="${STROKE}" ` +
        `stroke-dasharray="${((to - from) * length).toFixed(2)} ${length.toFixed(2)}" stroke-dashoffset="${(-from * length).toFixed(2)}" transform="rotate(-90 ${c} ${c})"/>`
  const css: string[] = []
  const arcMoves: string[] = []
  let trackMove = ''
  const isDraining = motion.drainMs !== undefined && motion.drainMs > 0 && filled > 0
  // A draining ring is already where its next minute puts it, so only a refill
  // is drawn growing.
  const from = motion.from === undefined ? undefined : Math.max(0, Math.min(1, motion.from)) * length
  const isGrowing = from !== undefined && filled > 0 && !(isDraining && from > filled)
  if (isGrowing) {
    css.push(`@keyframes grow{from{stroke-dasharray:${from.toFixed(2)} ${length.toFixed(2)}}}`)
    arcMoves.push('grow .5s ease-out')
  }
  // A ring going down to nothing (a limit that has just reset) empties back
  // over a second. Its arc is kept for that and then hidden, as a dash of no
  // length still draws a dot with round ends.
  const isEmptying = from !== undefined && from > 0 && filled === 0
  if (isEmptying) {
    css.push(`@keyframes empty{from{stroke-dasharray:${from.toFixed(2)} ${length.toFixed(2)};opacity:1}99%{opacity:1}to{opacity:0}}`)
    arcMoves.push('empty 1s ease-in-out')
  }
  if (isDraining) {
    // After a refill it starts once the ring is full, and still ends on time.
    const delay = isGrowing ? 500 : 0
    css.push(`@keyframes drain{to{stroke-dasharray:0 ${length.toFixed(2)}}}`)
    arcMoves.push(`drain ${Math.max(0, motion.drainMs! - delay)}ms linear ${delay}ms forwards`)
  }
  if (motion.pulse) {
    if (filled > 0) {
      // The arc fades and comes back.
      css.push('@keyframes pulse{50%{opacity:.3}}')
      arcMoves.push('pulse .7s ease-in-out 3')
    } else {
      // An empty ring (a cold cache) glows yellow and goes grey again.
      css.push(`@keyframes pulse{50%{stroke:${RING.warning}}}`)
      trackMove = 'pulse .7s ease-in-out 3'
    }
  }
  if (arcMoves.length > 0) css.push(`.arc{animation:${arcMoves.join(',')}}`)
  if (trackMove) css.push(`.track{animation:${trackMove}}`)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
    (css.length > 0 ? `<style>${css.join('')}${STILL}</style>` : '') +
    (zones && tone !== 'error'
      ? zone(0, zones.yellow, RING.muted) + zone(zones.yellow, zones.red, RING.warning) + zone(zones.red, 1, RING.error)
      : `<circle${trackMove ? ' class="track"' : ''} cx="${c}" cy="${c}" r="${RADIUS}" fill="none" stroke="${TRACK}" stroke-width="${STROKE}"/>`) +
    (filled > 0 || isEmptying
      ? `<circle${arcMoves.length > 0 ? ' class="arc"' : ''} cx="${c}" cy="${c}" r="${RADIUS}" fill="none" stroke="${RING[tone]}" stroke-width="${STROKE}" ` +
        `stroke-linecap="round" stroke-dasharray="${filled.toFixed(2)} ${length.toFixed(2)}" transform="rotate(-90 ${c} ${c})"` +
        `${isEmptying ? ' opacity="0"' : ''}/>`
      : '') +
    `</svg>`
  )
}

// Beside Stop while Sonnet rewrites the draft: a short arc going round.
const SPINNER =
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
  `<style>@keyframes spin{to{transform:rotate(360deg)}}g{transform-origin:${SIZE / 2}px ${SIZE / 2}px;animation:spin .9s linear infinite}${STILL}</style>` +
  `<circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${RADIUS}" fill="none" stroke="${TRACK}" stroke-width="${STROKE}"/>` +
  `<g><circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${RADIUS}" fill="none" stroke="${RING.accent}" stroke-width="${STROKE}" ` +
  `stroke-linecap="round" stroke-dasharray="${(RADIUS * 2).toFixed(2)} ${(2 * Math.PI * RADIUS).toFixed(2)}"/></g></svg>`

// What each ring last showed, so a change can be drawn moving. A ring moves
// for MOTION_MS after its figure changes and is drawn still after that; within
// that time every redraw draws the same picture, so the animation isn't
// started over. A ring first seen, or seen again after its figure was unknown,
// doesn't pulse: only a change seen happening does. A ring that was running
// down (`isDraining`) is already empty when its figure reaches nothing, so it
// isn't drawn emptying again.
const MOTION_MS = 2_500
type Shown = { at: number; isAlarm: boolean | undefined; isDraining: boolean; motion: Motion; until: number }
const shown = new Map<string, Shown>()

const motionOf = (key: string, fraction: number, isAlarm: boolean | undefined, time: number, isDraining = false): Motion => {
  const at = Math.round(Math.max(0, Math.min(1, fraction)) * 1000) / 1000
  const before = shown.get(key)
  if (before === undefined) {
    shown.set(key, { at, isAlarm, isDraining, motion: {}, until: 0 })
  } else if (before.at !== at || before.isAlarm !== isAlarm) {
    const motion: Motion = {}
    if (before.at !== at && !(at === 0 && before.isDraining)) motion.from = before.at
    if (isAlarm === true && before.isAlarm === false) motion.pulse = true
    shown.set(key, { at, isAlarm, isDraining, motion, until: time + MOTION_MS })
  } else {
    before.isDraining = isDraining
  }
  const current = shown.get(key)!
  return current.until > time ? current.motion : {}
}

// Minutes left, rounded up: `53m`, `1h 5m`.
const minutesLeft = (ms: number) => {
  const minutes = Math.ceil(ms / 60_000)
  return minutes < 60 ? `${minutes}m` : minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`
}

// Time to a limit's reset: whole days left (rounded down) while a day or more
// is left, then hours and minutes. Counted from the minutes rounded up, as
// minutesLeft does, so the last minute of a day reads `1d`, not `24h`.
const resetLeft = (ms: number) => {
  const days = Math.floor(Math.ceil(ms / 60_000) / 1440)
  return days > 0 ? `${days}d` : minutesLeft(ms)
}

const toContext = (b: SessionContextBreakdown): Context => {
  const threshold = b.isAutoCompactEnabled ? (b.autoCompactThreshold ?? null) : null
  return {
    total: b.totalTokens,
    // The ring is full where auto-compaction runs: the context never gets past
    // it, and the window's last stretch is the reserve compaction needs.
    max: threshold !== null && threshold < b.rawMaxTokens ? threshold : b.rawMaxTokens,
    threshold,
  }
}

const toCache = (p: SessionPromptCache): Cache => ({
  expiresAt: p.expiresAt ?? null,
  ttlMs: p.ttl === '1h' ? 3_600_000 : 300_000,
})

const setNow = async ($: EngineInterface) => {
  const time = await $.clock.now()
  await update($, now, () => time)
}

// An ISO 8601 time as milliseconds; null when absent or unreadable.
const toMs = (iso: string | undefined) => {
  const ms = iso === undefined ? Number.NaN : Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

// Moves the limits' time to reset on at the moment one of them changes, as
// armCacheTimer does for the cache: the next whole minute before any reset,
// or the reset itself, where the label comes back.
// The clock is read before the old timer is cancelled: with nothing awaited
// between cancelling and arming, two calls at once can't both arm one.
const armLimitTimer = async ($: EngineInterface, held: readonly Limit[]) => {
  const time = await $.clock.now()
  limitTimer?.cancel()
  limitTimer = undefined
  // A figure kept from before the reset time was read has none.
  const waits = held
    .map(l => (l.resetsAt ?? time) - time)
    .filter(left => left > 0)
    .map(left => left % 60_000 || 60_000)
  if (waits.length === 0) return
  limitTimer = $.clock.after(Math.min(...waits), () => {
    void (async () => {
      await setNow($)
      await armLimitTimer($, await read($, limits))
    })()
  })
}

const putLimits = async ($: EngineInterface, next: Limit[]) => {
  if (same(await read($, limits), next)) return
  await setNow($)
  await update($, limits, () => next)
  await armLimitTimer($, next)
}

const setLimits = async ($: EngineInterface, windows: readonly SessionRateLimit[]) => {
  await putLimits($, windows.map(w => ({ kind: w.kind, percent: w.percentUsed, resetsAt: toMs(w.resetsAt) })))
}

// Moves the countdown on at the moment its figure changes: each whole minute
// before the end, which is also where it turns yellow, and the end itself. A
// clock of its own would be up to a minute late, showing "warm 1m" on a cache
// already gone cold.
// The clock is read first, as in armLimitTimer.
const armCacheTimer = async ($: EngineInterface, held: Cache | null) => {
  const time = await $.clock.now()
  cacheTimer?.cancel()
  cacheTimer = undefined
  if (held === null || held.expiresAt === null) return
  const left = held.expiresAt - time
  if (left <= 0) return
  cacheTimer = $.clock.after(left % 60_000 || 60_000, () => {
    void (async () => {
      await setNow($)
      await armCacheTimer($, await read($, cache))
    })()
  })
}

// No promptCache (before the first answer, after /clear) leaves no figure.
const setCache = async ($: EngineInterface, p: SessionPromptCache | undefined) => {
  const next = p ? toCache(p) : null
  if (same(await read($, cache), next)) return
  await setNow($)
  await update($, cache, () => next)
  await armCacheTimer($, next)
}

// Calls one of the desktop app's tools and returns its text.
const callApp = async ($: EngineInterface, server: string, tool: string, args?: Record<string, unknown>) => {
  const result = await $.mcp.call(server, tool, args)
  const text = result.content.find(c => c.type === 'text')
  const body = (text?.type === 'text' ? text.text : undefined) ?? ''
  if (result.isError) throw new Error(body || `${tool} failed`)
  return body
}

// The app may put a line of text before the JSON.
const parseJson = (body: string): unknown => JSON.parse(body.slice(Math.max(0, body.indexOf('{'))))

// The windows of the app's usage card that the row shows: the 5-hour limit and
// the weekly one for all models (not the per-model weekly ones).
const APP_WINDOWS: { kind: string; matches: (label: string) => boolean }[] = [
  { kind: 'five_hour', matches: l => /^5-hour/i.test(l) },
  { kind: 'seven_day', matches: l => /^weekly/i.test(l) && (!l.includes('·') || /all models/i.test(l)) },
]
type AppUsage = { plan?: { status?: string; windows?: { label?: string; percentUsed?: number; resetsAt?: string }[] } }

// Reads the plan limits the desktop app's usage card and its ring show: the
// whole account's, kept current by the app, where the session's own figures
// change only when this session gets an answer. False where there's no such
// card (the terminal, VS Code, the mobile apps) or it can't be read and its last
// figures are too old to keep.
const readAppLimits = async ($: EngineInterface) => {
  const time = await $.clock.now()
  if (time - appMissedAt < APP_RETRY_MS) return isAppLimits
  if (isAppLimits && time - lastAppRead < APP_READ_GAP_MS) return true
  lastAppRead = time
  let isUnreadable = true
  try {
    const usage = parseJson(await callApp($, 'ccd_session_mgmt', 'get_usage')) as AppUsage
    isUnreadable = usage.plan?.status === 'unavailable'
    const windows = usage.plan?.status === 'ok' ? (usage.plan.windows ?? []) : []
    const next: Limit[] = []
    for (const { kind, matches } of APP_WINDOWS) {
      const w = windows.find(w => typeof w.label === 'string' && matches(w.label))
      if (w && typeof w.percentUsed === 'number') {
        next.push({ kind, percent: w.percentUsed, resetsAt: toMs(typeof w.resetsAt === 'string' ? w.resetsAt : undefined) })
      }
    }
    // Both or none: a window whose name changed in an app update would
    // otherwise drop from the row unseen; the session's figures have both.
    if (next.length === APP_WINDOWS.length) {
      isAppLimits = true
      lastAppAnswer = time
      await putLimits($, next)
      return true
    }
  } catch {
    // Unreadable.
  }
  appMissedAt = time
  isAppLimits = isAppLimits && isUnreadable && time - lastAppAnswer < APP_KEEP_MS
  return isAppLimits
}

const putContext = async ($: EngineInterface, b: SessionContextBreakdown | undefined) => {
  if (!b) return
  const next = toContext(b)
  if (!same(await read($, context), next)) await update($, context, () => next)
}

// Skipped while the row is hidden; turning it on takes a reading. The quick
// 'summary' breakdown is counted locally and costs no request.
const refresh = async ($: EngineInterface) => {
  if (!(await read($, isShown))) return
  const reading = ++latestReading
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    if (reading !== latestReading) return
    await setCache($, usage.promptCache)
    await putContext($, usage.context.breakdown)
    // The app's card is read last: a newer reading may start while it's asked.
    if (!(await readAppLimits($)) && reading === latestReading) await setLimits($, usage.rateLimits)
  } catch {
    // No reading this time; the row keeps the last one.
  }
}

// A reading shortly, shared by the requests that end before it's taken.
const queueRefresh = ($: EngineInterface) => {
  if (refreshTimer) return
  refreshTimer = $.clock.after(REFRESH_DELAY_MS, () => {
    refreshTimer = undefined
    void refresh($)
  })
}

// A reading now, in place of any queued one.
const refreshNow = ($: EngineInterface) => {
  refreshTimer?.cancel()
  refreshTimer = undefined
  $.clock.after(0, () => void refresh($))
}

// Once a minute the app's usage card is read again, as the limits move with
// work done elsewhere too.
// The context too: /model or a settings change moves the window and the
// auto-compaction point between answers. Only the context, as the session's
// own limits would undo a reset shown since its last answer.
const tick = async ($: EngineInterface) => {
  if (!(await read($, isShown))) return
  await readAppLimits($)
  const reading = latestReading
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    if (reading === latestReading) await putContext($, usage.context.breakdown)
  } catch {
    // No reading this time; the row keeps the last one.
  }
}

// Opens the desktop app's Background tasks pane, or closes it when it's on
// screen. In the app the panes are tabs of a side panel that can be hidden
// whole, so a pane can be open yet out of sight, behind another tab or in a
// hidden panel; the button then brings it forward instead of closing it.
// A pane popped out into a window of its own can be neither shown here nor
// closed from here, so that's said instead of doing nothing.
type PaneLayout = {
  open_panes?: string[]
  popped_out_panes?: string[]
  panes_hidden?: boolean
  tabs?: { pane?: string; shown?: boolean; place?: string }[]
}
const toggleTasks = async ($: EngineInterface) => {
  const view = (tool: string, args?: Record<string, unknown>) => callApp($, 'ccd_view', tool, args)
  const layout = parseJson(await view('get_layout')) as PaneLayout
  if (layout.popped_out_panes?.includes('tasks')) {
    $.ui.toast('The tasks pane is in a window of its own.')
    return
  }
  const tab = layout.tabs?.find(t => t.pane === 'tasks')
  const onScreen =
    !!layout.open_panes?.includes('tasks') &&
    !layout.panes_hidden &&
    tab?.shown !== false &&
    tab?.place !== 'minimized'
  if (!onScreen) {
    await view('show_pane', { pane: 'tasks' })
    return
  }
  await view('close_pane', { pane: 'tasks' })
  // Closing the last tab leaves the side panel open and empty, which looks as
  // if nothing closed; hiding it brings back the app's usual side bar.
  if (layout.open_panes?.every(p => p === 'tasks')) await view('close_pane', { pane: 'all' })
}

// What the ✎ half tells /compact to keep when the prompt box is empty. The
// session's own model writes the summary and has read the whole conversation,
// so it only needs to know what matters; no other model is asked.
// Set when the conversation is really compacted, so a /compact the buttons ran
// can tell whether it did anything.
let isCompacted = false

const COMPACT_INSTRUCTIONS =
  "Tieni: l'obiettivo in corso e a che punto siamo; i file e i percorsi toccati, con quello che non è ancora " +
  'committato; le decisioni prese e perché, compresi gli approcci scartati e il motivo; numeri e risultati delle ' +
  "prove; gli errori ancora aperti, con il messaggio esatto; cosa resta da fare. Se un'attività è appena finita, " +
  'tieni il risultato e dove sta, non i passaggi per arrivarci.'

// Runs /compact as if it were typed, so it works where the session is driven
// by an app (the desktop app is an SDK session, where `$.session.compact()` is
// refused). While Claude is working it waits for the turn to end, as a typed
// /compact does. Bare, as the button's wide half runs it, it leaves the prompt
// box alone. With `withInstructions` (the small ✎ half), text in the box
// becomes the instructions in place of the fixed ones and leaves the box; a
// refused compact puts it back, before anything typed meanwhile. One runs at a
// time: a second press would compact the summary again.
let isCompactBusy = false
const compact = async ($: EngineInterface, withInstructions = false) => {
  if (isCompactBusy) return
  isCompactBusy = true
  try {
    await update($, isCompacting, () => true)
    await runCompact($, withInstructions)
  } finally {
    isCompactBusy = false
    await update($, isCompacting, () => false)
  }
}

const runCompact = async ($: EngineInterface, withInstructions: boolean) => {
  const typed = withInstructions ? (await $.prompt.read()).text.trim() : ''
  if (typed) await $.prompt.fill({ text: '', mode: 'replace' })
  isCompacted = false
  let why: string | undefined
  try {
    const r = await $.command.run({ command: 'compact', args: withInstructions ? typed || COMPACT_INSTRUCTIONS : '' })
    // A /compact that runs but compacts nothing (too short a conversation, a
    // model error) answers with its message instead of failing. That message is
    // in the transcript already, so only typed instructions need giving back.
    if (typed && !isCompacted) why = r.text?.trim() || 'nothing was compacted'
  } catch (err) {
    why = errorText(err)
  }
  if (why === undefined) return
  if (typed) {
    const meanwhile = (await $.prompt.read()).text
    // The box may never have let go of the instructions (a dialog open at the press).
    const isBack =
      meanwhile.trim() === typed ||
      (await $.prompt.fill({ text: meanwhile ? `${typed}\n\n${meanwhile}` : typed, mode: 'replace' })).isFilled
    if (!isBack) {
      // The message is then the only place left to copy them from, so it stays a minute.
      $.ui.toast(`Couldn't compact: ${why}\nYour instructions couldn't go back in the prompt box: ${typed}`, { timeoutMs: 60_000 })
      return
    }
  }
  $.ui.toast(`Couldn't compact: ${why}`)
}

// The Master prompt button: Sonnet rewrites the draft in the prompt box into a
// stronger prompt, more ambitious when the draft or the ★ half asks for that, and puts it back
// in the box, to be read, touched up and sent by hand. It sees the draft and the conversation's last
// few messages, so "this" or "another reviewer" in the draft can be understood.
const MASTER_SYSTEM = `You rewrite a draft prompt that a person is about to send to Claude Code, a coding agent working in their project. Make it stronger, so the agent does better work, while it stays the person's own request. The value is in a clear goal, a checkable "done" and proof from outside the agent, not in extra work: every added requirement costs the agent effort and the person reading time.

Before the draft you may get the last messages of the conversation it is written in. Use them only to understand what the draft refers to ("this", "that", "another reviewer", "as before") and what kind of work is going on. The agent sees that conversation too, so don't restate it, and leave no placeholder for anything it makes clear. Never answer or rewrite those messages, and don't turn what they say into tasks: checks, criteria or instructions found there stay out of the rewrite unless the draft itself asks for them. Nor do they change how much the draft asks for: a broad request ("the whole code", "the other parts") stays broad even when the conversation is about one piece of it, and a narrow one stays narrow.

Ask only for what the agent can do itself: run commands and tests, read and change files, search, measure. Unless the conversation shows it doing so, don't count on it pressing buttons in the interface, watching the screen or trying the person's own app by hand; where the draft needs that, ask the agent to say what the person should try, without writing what it can't do.

Reply with the rewritten prompt only: no preface, no notes, no quotes or code fences around it.

Open with the draft's request and every constraint it states. Then add only the two or three of these points that would most change the agent's result for this draft, and leave the rest out:
1. The final goal, not just the step. "Fix bug X" becomes "fix bug X at its real cause".
2. The why, only when the draft gives it.
3. What "done" means: the state the work must reach, such as "the login works again with an expired token".
4. An outside judge: the agent's own word that it checked is not proof. Ask for something other than the agent to show the work is right, chosen for the kind of work (for a bug, a test that fails before the fix and passes after; for new behaviour, a test of that behaviour with what the project already has, adding no dependency for it; for speed, the same measurement before and after; otherwise a command and its output) and say what result counts as a pass.
5. Evidence first: where the draft is about something that can be looked at (a bug, slowness, wrong output), ask the agent to start from the raw evidence (the error, the logs, a measurement, a reproduction) rather than from assumptions.
6. Existing behaviour: when the draft changes existing code, ask that what it doesn't mention keeps working as before.
7. Ambition, only when the draft asks for it, in any language: an "ambitious", "full" or "best possible" version of this work. Keep the request open and raise what "done" means, from working to as good as the person would hope for, in one plain sentence about the result they will see (for speed or size: going on past the first gain until no large cost the agent can measure is left). What gets it there is for the agent to choose from what it finds, because it sees the project and you don't: write no list of features or techniques of your own, and don't tell it to stop early or to hold back. Only for research or a question, list the three to five things the answer must settle. Where the draft itself lists what its ambition covers, that list is the bar: add nothing for this point. When the draft doesn't ask for ambition, add no extras, edge cases or alternatives, and don't mention other places in the code unless the draft does.

Rules:
- Every added sentence must be an instruction the agent would not follow on its own. No justifications you made up ("so that…", "because…"), no restating the goal, no saying anything twice, no vague asks such as "make sure nothing breaks".
- The draft's own words already stand at the start of the rewrite and the agent reads them. What you add never repeats, echoes or reinforces anything the draft says (a request, a constraint, a limit, a warning), not even in other words. Before replying, check each added sentence against the draft and drop any that the draft already covers.
- A draft that only answers, approves, picks an option, adjusts a detail of the last reply, or resumes or hands over a step the conversation already settled ("yes, do it", "the second one", "a bit more to the left", "the review is in, check it") comes back word for word, with nothing added. A new request stays a request to strengthen, however short it is.
- Length: add at most 60 words to the draft's own (120 when it asks for ambition), and keep the whole rewrite under 250 words. This is a ceiling, not a target: most drafts need fewer. Shorten what you add, never the draft's own words.
- A draft that is already specific comes back nearly as it is, with at most a "done" criterion or an outside judge added.
- Don't invent. Use only what the draft says or plainly implies. Don't guess at causes, fixes or solutions: ask the agent to find them.
- Placeholders only for what the person alone knows: a preference, a choice between options, a pass threshold only they can set (such as [how much faster?]), or what "this" or "that" refers to when neither the conversation nor the project makes it clear. Leave a short one in square brackets, at most two. Anything the agent can find by searching the project (which file, which function) gets no placeholder.
- Keep it theirs: the draft's language, tone and request. Never answer the draft or do its task, and never change what it asks for. A question stays a question, made sharper: a draft that asks why, whether or how ("why is it slow?", "see if you can find a way") gets an answer or a proposal, also when it is ambitious, so leave the change itself out of what you add: neither ask for it nor forbid it. A request put politely ("could you add…?"), one that ends by asking for agreement ("just move it there, no?") and a complaint that something is broken are still requests for the work.
- Lose nothing: every request, name, file, path, command, error message and example in the draft stays, word for word where it is exact (code, paths, quotes).
- Plain, calm wording: no openings like "You are an expert", no headings unless the draft has its own structure, no shouting in capitals.`

const MASTER_MODEL = 'sonnet'
const MASTER_MAX_TOKENS = 8192
// How much of the conversation goes with the draft: the newest messages with
// text, each cut to its start and end, within an overall budget.
const CONTEXT_MESSAGES = 10
const CONTEXT_MESSAGE_CHARS = 1_500
const CONTEXT_CHARS = 10_000

// Long messages keep their start and end, where requests and conclusions usually are.
// A cut through an emoji leaves half a character, which is dropped.
const clip = (text: string, max: number) =>
  (text.length <= max ? text : `${text.slice(0, max / 2)}\n[…]\n${text.slice(-max / 2)}`).replace(/\p{Surrogate}/gu, '')

// The conversation's last messages, as text, for the rewrite; empty when there
// are none or they can't be read. Tool calls and their results are left out.
const recentConversation = async ($: EngineInterface) => {
  try {
    const rows = await $.session.messages({ last: CONTEXT_MESSAGES * 4 })
    if ('deny' in rows) return ''
    const picked: string[] = []
    let used = 0
    for (const row of [...rows].reverse()) {
      const text = row.text.trim()
      if (text === '') continue
      const entry = `<message role="${row.role}">\n${untag(clip(text, CONTEXT_MESSAGE_CHARS))}\n</message>`
      if (used + entry.length > CONTEXT_CHARS) break
      picked.unshift(entry)
      used += entry.length
      if (picked.length === CONTEXT_MESSAGES) break
    }
    return picked.join('\n')
  } catch {
    return ''
  }
}
// How long Undo stays on the button after the rewrite lands, unless it's sent
// first: time to read 250 words and decide.
const UNDO_MS = 120_000
// The rewrite under way, if any: set the moment the button is pressed, so a
// second press (a double click, or Stop) always finds it, and each rewrite
// checks it still owns the button before touching it or the box.
let masterStop: AbortController | undefined
// The draft as it was before the rewrite, and the rewrite as it went in, for Undo.
let masterDraft = ''
let masterRewrite = ''
let undoTimer: Timer | undefined

const setMaster = async ($: EngineInterface, value: Master) => {
  undoTimer?.cancel()
  undoTimer = undefined
  await update($, master, () => value)
}

// The model may still wrap its whole answer in one code fence; the box gets
// the text inside. Anything else is left as it is, so code that belongs to the
// prompt (an error copied from the draft, say) is never cut.
const unfence = (text: string) => {
  const t = text.trim()
  const m = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(t)
  return m && !m[1]!.includes('```') ? m[1]!.trim() : t
}

// Text sent between the tags below can't close them early.
const untag = (text: string) => text.replace(/<\/(message|conversation|draft)>/gi, '</ $1>')

const WHY_NOT: Record<string, string> = {
  'api-error': 'the model returned an error',
  rate_limit: "you've reached a usage limit",
  overloaded: 'the model is overloaded, try again in a moment',
  'no-response': "the model couldn't be reached",
  'too-long': "it's too long",
  'empty-reply': 'the model returned no text',
  aborted: 'it took too long',
}

// What the ★ half adds to the request: the draft itself doesn't ask for ambition.
const AMBITIOUS = ' The person asks for the ambitious version, though the draft may not say so: treat the draft as asking for ambition, and let what you add say it.'

// The draft is the prompt box's, or the one typed after /master, which leaves
// the box empty; the rewrite goes in the box either way. True once it's there, changed.
const rewriteDraft = async ($: EngineInterface, given?: string, isAmbitious = false) => {
  const stop = new AbortController()
  masterStop = stop
  // False once Stop was pressed or another rewrite took the button over.
  const owns = () => masterStop === stop && !stop.signal.aborted
  try {
    await setMaster($, 'working')
    const before = (await $.prompt.read()).text
    const draft = given ?? before
    if (draft.trim() === '') {
      if (owns()) $.ui.toast('Write a draft in the prompt box first.')
      return
    }
    const conversation = await recentConversation($)
    if (!owns()) return
    const r = await $.model.complete(
      {
        model: MASTER_MODEL,
        system: MASTER_SYSTEM,
        prompt: `${conversation ? `<conversation>\n${conversation}\n</conversation>\n\n` : ''}<draft>\n${untag(draft)}\n</draft>\n\nRewrite this draft.${isAmbitious ? AMBITIOUS : ''}`,
        effort: 'high',
        maxTokens: MASTER_MAX_TOKENS,
        timeoutMs: 90_000,
      },
      { signal: stop.signal },
    )
    if (!owns()) return
    const text = r.isAnswered ? unfence(r.text) : ''
    // A reply that used all its tokens was cut short; in the box it would cost the draft its end.
    const isCut = r.isAnswered && r.usage.output_tokens >= MASTER_MAX_TOKENS
    if (!r.isAnswered || text === '' || isCut) {
      const why = r.isAnswered
        ? WHY_NOT[isCut ? 'too-long' : 'empty-reply']
        : r.reason === 'api-error'
          ? (WHY_NOT[r.status === null ? 'no-response' : r.error] ?? WHY_NOT['api-error'])
          : (WHY_NOT[r.reason] ?? r.reason)
      $.ui.toast(`Couldn't rewrite the draft: ${why}.`)
      return
    }
    // Typing on while Sonnet worked: the box no longer holds what it did.
    const current = (await $.prompt.read()).text
    if (!owns()) return
    if (current !== before) {
      $.ui.toast('The draft changed while it was being rewritten, so it was left as it is.')
      return
    }
    const filled = await $.prompt.fill({ text, mode: 'replace' })
    if (!filled.isFilled) {
      $.ui.toast("Couldn't put the rewrite in the prompt box.")
      return
    }
    // Back word for word: the box looks untouched, so say why; there's nothing to undo.
    if (text === draft.trim()) {
      $.ui.toast('This draft is already clear, so it stays as it is.')
      return
    }
    masterDraft = draft
    masterRewrite = text
    masterStop = undefined
    await setMaster($, 'undo')
    undoTimer = $.clock.after(UNDO_MS, () => {
      undoTimer = undefined
      void update($, master, () => 'idle' as Master)
    })
    return true
  } finally {
    if (masterStop === stop) {
      masterStop = undefined
      await setMaster($, 'idle')
    }
  }
}

// Undo puts the draft back, unless the rewrite was edited since: that would
// throw the edits away.
const undoRewrite = async ($: EngineInterface) => {
  await setMaster($, 'idle')
  if ((await $.prompt.read()).text !== masterRewrite) {
    $.ui.toast('The rewrite was edited, so Undo left it as it is.')
    return
  }
  const filled = await $.prompt.fill({ text: masterDraft, mode: 'replace' })
  if (!filled.isFilled) {
    // Undo stays, to be pressed again: the draft is nowhere else.
    await setMaster($, 'undo')
    $.ui.toast("Couldn't put the draft back in the prompt box.")
  }
}

const pressMaster = async ($: EngineInterface, isAmbitious = false) => {
  // Stop: a rewrite is under way, even if the button hasn't turned yet.
  const running = masterStop
  if (running) {
    masterStop = undefined
    running.abort()
    await setMaster($, 'idle')
    return
  }
  const state = await read($, master)
  // A press that came in meanwhile has already started a rewrite.
  if (masterStop) return
  if (state === 'undo') await undoRewrite($)
  else await rewriteDraft($, undefined, isAmbitious)
}

// After a /master that rewrote nothing: the draft was typed in the command, not
// in the prompt box, so it's put there, or given back in the command's answer
// when the box holds something else or refuses it.
const giveBack = async ($: EngineInterface, draft: string) => {
  try {
    const box = (await $.prompt.read()).text
    if (box.trim() === draft) return ''
    if (box === '' && (await $.prompt.fill({ text: draft, mode: 'replace' })).isFilled) return ' Your draft is in the prompt box.'
  } catch {
    // No box to put it in.
  }
  return ` Your draft: ${draft}`
}

const MASTER_LABEL: Record<Master, string> = { idle: 'Master prompt', working: 'Stop', undo: 'Undo' }

const setShown = async ($: EngineInterface, value: boolean) => {
  await $.store.set(SHOWN_KEY, value)
  await update($, isShown, () => value)
  // What changed while the row was off wasn't seen happening: when it comes
  // back its rings are drawn as if first seen, without moving or pulsing.
  if (!value) shown.clear()
  if (value) {
    await setNow($)
    await refresh($)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({
      name: 'context-rings',
      description: 'Toggle the context, usage and cache rings above the prompt',
      argumentHint: '[on|off]',
      immediate: true,
    })
    await $.command.register({
      name: 'master',
      description: 'Rewrite a draft into a stronger prompt and put it in the prompt box',
      argumentHint: '<draft>',
      immediate: true,
    })
    const stored = await $.store.get(SHOWN_KEY)
    await update($, isShown, () => stored !== false)
    // A reload forgets the rewrite under way and the draft kept for Undo.
    await update($, master, () => 'idle' as Master)
    await update($, isCompacting, () => false)
    await setNow($)
    // A reload keeps the figures but not the timers.
    await armCacheTimer($, await read($, cache))
    await armLimitTimer($, await read($, limits))
    refreshNow($)
    $.clock.every(TICK_MS, () => void tick($))
    return result
  })

  // /clear, /resume, /branch and /rewind swap the conversation: the old one's
  // figures go until the new one is read.
  on('session.load', async ($, e, next) => {
    const result = await next(e)
    if (result.id !== undefined) {
      latestReading++
      await update($, context, () => null)
      await setCache($, undefined)
      // A /compact still waiting belonged to the old conversation.
      isCompactBusy = false
      await update($, isCompacting, () => false)
      refreshNow($)
    }
    return result
  })

  on('command.run', { command: 'context-rings' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg !== '' && arg !== 'on' && arg !== 'off') return { text: 'Usage: /context-rings [on|off]', isTextDisplayOnly: true }
    const value = arg === 'on' ? true : arg === 'off' ? false : !(await read($, isShown))
    await setShown($, value)
    return { text: value ? 'Context rings on.' : 'Context rings off.', isTextDisplayOnly: true }
  })

  // The Master prompt button's work as a command: in a new chat the app keeps
  // the buttons off until the session starts, and a command starts it. Its
  // output is for the person only; the model never reads it.
  on('command.run', { command: 'master' }, async ($, e) => {
    const draft = e.args.trim()
    if (draft === '') return { text: 'Usage: /master <draft>', isTextDisplayOnly: true }
    if (masterStop) return { text: `A rewrite is already under way. Your draft: ${draft}`, isTextDisplayOnly: true }
    let text: string
    try {
      text = (await rewriteDraft($, draft)) ? 'The rewrite is in the prompt box.' : `The draft was not rewritten.${await giveBack($, draft)}`
    } catch (err) {
      // The engine refused to send the request (a policy that blocks the model).
      text = `Couldn't rewrite the draft: ${errorText(err)}.${await giveBack($, draft)}`
    }
    // The command started the session but brought no answer, so no limits of
    // the session's own: the app's card may answer now, so it's read at once.
    appMissedAt = Number.NEGATIVE_INFINITY
    refreshNow($)
    return { text, isTextDisplayOnly: true }
  })

  // Once the rewrite is sent there's nothing left to undo. Other messages come
  // in too (a background task's end, say): those leave the rewrite in the box.
  on('prompt.submit', async ($, e, next) => {
    const result = await next(e)
    if ((await read($, master)) === 'undo') {
      const isSent = e.text.trim() === masterRewrite.trim() || (await $.prompt.read()).text !== masterRewrite
      if (isSent) await setMaster($, 'idle')
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) refreshNow($)
    return result
  })

  // The engine measures at the end of a turn only, so the row would stand
  // still through a long one; each model request of the main thread takes a
  // new reading once its answer is in. (A tool.call hook would hold every tool
  // call, which keeps web fetches and searches from moving to the background.)
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (e.agentId === undefined) queueRefresh($)
    return result
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    // A precompute only prepares the next compaction, and a skipped one leaves
    // the conversation as it was: neither changes the count.
    if (e.agentId === undefined && e.trigger !== 'precompute' && result.messages !== undefined) {
      isCompacted = true
      refreshNow($)
      // Right after a compaction the app may still count the old conversation
      // for a moment, so the row reads it again a little later. 3 seconds was
      // enough in the desktop app; it's a measured guess, not a promise.
      $.clock.after(COMPACT_SETTLE_MS, () => void refresh($))
    }
    return result
  })

  // The plan usage and the cache move between turns too; the engine pushes them.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    if (await read($, isShown)) {
      // While the app's card is read, a new report is only a sign to read it again.
      if (e.changed.includes('rateLimits') && !(isAppLimits && (await readAppLimits($)))) {
        await setLimits($, e.rateLimits)
      }
      if (e.changed.includes('promptCache')) await setCache($, e.promptCache)
    }
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, isShown))) return next(e)
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    // The terminal draws no pictures, so there each figure is text alone.
    const Svg = 'Svg' in els ? els.Svg : undefined
    const ctx = await read($, context)
    const windows = await read($, limits)
    const held = await read($, cache)
    const time = await read($, now)
    // The rings' motion is timed by the clock itself, not by the countdown's time.
    const clockTime = Svg ? await $.clock.now() : 0

    // One figure: its ring, the number in bold and a dim word after it. A ring
    // whose figure has just become a warning pulses (`isAlarm`); undefined is a
    // figure not known yet. The cache's ring runs down over `drainMs`.
    // `name` says what the ring is where `word` doesn't (a limit's time to reset);
    // `zones` are the context's alone.
    const figure = (key: string, fraction: number, tone: Tone, value: string, word: string, isAlarm?: boolean, drainMs?: number, name = word, zones?: Zones) => (
      <Box key={key} flexDirection="row" alignItems="center" columnGap={1}>
        {Svg && (
          <Svg
            key="ring"
            source={ringSvg(fraction, tone, { ...motionOf(key, fraction, isAlarm, clockTime, drainMs !== undefined), drainMs }, zones)}
            alt={`${name} ring`}
            width={SIZE}
            height={SIZE}
          />
        )}
        <Box key="words" flexDirection="row">
          <Text weight="semibold" color={tone === 'muted' ? undefined : tone === 'accent' ? RING.accent : tone} dimColor={tone === 'muted'}>{value}</Text>
          <Text dimColor> {word}</Text>
        </Box>
      </Box>
    )

    const items = []
    if (ctx === null || ctx.max <= 0) {
      items.push(figure('context', 0, 'muted', '…', 'context'))
    } else {
      const fraction = ctx.total / ctx.max
      const tone = contextTone(ctx)
      items.push(figure('context', fraction, tone, `${contextPercent(ctx)}%`,'context', tone === 'error', undefined, 'context', contextZones(ctx)))
    }
    windows.forEach(l => {
      const label = LIMIT_LABELS[l.kind] ?? l.kind.replace(/_/g, ' ')
      // The time to the reset takes the label's place; without one (or once
      // it's past, until the next reading) the label stays. A figure kept from
      // before the reset time was read has none.
      const resetsAt = l.resetsAt ?? null
      const left = resetsAt === null ? 0 : resetsAt - time
      // A limit whose reset has gone by is empty, without waiting for the
      // next reading; its ring empties back as it turns. Otherwise rounded
      // up, as the app's own usage ring does: 29.3% shows as 30%.
      const percent = resetsAt !== null && left <= 0 ? 0 : Math.ceil(l.percent)
      // Keyed by kind, so a ring never moves from another limit's figure.
      items.push(figure(`limit-${l.kind}`, percent / 100, limitTone(percent), `${percent}%`, left > 0 ? resetLeft(left) : label, limitTone(percent) === 'error', undefined, label))
    })
    if (held === null) {
      // A cache seen again (a new conversation) starts afresh, with no pulse.
      shown.delete('cache')
    } else {
      const left = held.expiresAt === null ? 0 : held.expiresAt - time
      if (left > 0) {
        // Yellow in the cache's last fifth (the last 12 minutes of an hour).
        const tone = left <= held.ttlMs / 5 ? 'warning' : 'accent'
        // The ring runs down smoothly between the minutes the figure moves at. A
        // redraw between them starts it from the time really left; just after the
        // figure moved it keeps the same picture, so a refill isn't started over.
        const ringLeft = clockTime - time < MOTION_MS ? left : held.expiresAt! - clockTime
        items.push(figure('cache', ringLeft / held.ttlMs, tone, `warm ${minutesLeft(left)}`, 'cache', false, ringLeft))
      } else {
        // The next message sends the whole conversation again, uncached.
        items.push(figure('cache', 0, 'muted', 'cold', 'cache', true))
      }
    }

    // The terminal has no buttons that a pointer can press: /compact is typed
    // there. The tasks pane is the desktop app's alone.
    const buttons = []
    if (e.surface !== 'terminal') {
      const state = await read($, master)
      // While Sonnet works, an arc goes round beside Stop.
      if (state === 'working' && Svg) {
        buttons.push(<Svg key="spinner" source={SPINNER} alt="Rewriting the draft" width={SIZE} height={SIZE} />)
      }
      const onMaster = (isAmbitious: boolean) => () =>
        pressMaster($, isAmbitious).catch(err => setMaster($, 'idle').then(() => $.ui.toast(`Couldn't rewrite the draft: ${errorText(err)}.`)))
      // Split in two like Compact below: the small ★ half asks for the ambitious
      // version. It goes while the wide half reads Stop or Undo.
      buttons.push(
        <Box key="master-split" flexDirection="row" alignItems="center" columnGap={0}>
          <Button key="master" label={MASTER_LABEL[state]} dimColor={state === 'idle'} onPress={onMaster(false)} />
          {state === 'idle' && <Button key="master-ambitious" label="★" dimColor onPress={onMaster(true)} />}
        </Box>,
      )
      // One button split in two, with no gap: the wide half runs a bare
      // /compact, the small ✎ one tells the summary what to keep. The wide one
      // stands out while the context is red, when it's the thing to press.
      const isBusy = await read($, isCompacting)
      const isRed = ctx !== null && ctx.max > 0 && contextTone(ctx) === 'error'
      buttons.push(
        <Box key="compact-split" flexDirection="row" alignItems="center" columnGap={0}>
          <Button key="compact" label={isBusy ? 'Compacting…' : 'Compact'} dimColor={isBusy || !isRed} onPress={() => compact($)} />
          {!isBusy && <Button key="compact-notes" label="✎" dimColor onPress={() => compact($, true)} />}
        </Box>,
      )
    }
    if (e.surface === 'desktop') {
      buttons.push(
        <Button
          key="tasks"
          label="Tasks"
          dimColor
          onPress={() => toggleTasks($).catch(err => $.ui.toast(`Couldn't open or close the tasks pane: ${errorText(err)}`))}
        />,
      )
    }

    // In a narrow window the buttons go under the figures, which then keep the
    // whole width instead of stacking one above the other beside them.
    return (
      <Box key="row" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2} paddingX={1}>
        <Box key="figures" flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2} flexGrow={1} flexShrink={1}>
          {items}
        </Box>
        {buttons.length > 0 && (
          <Box key="controls" flexDirection="row" flexShrink={0} alignItems="center" columnGap={1}>
            {buttons}
          </Box>
        )}
      </Box>
    )
  })

  // Our row goes last, right above the prompt, under the other mods' rows.
  on('ui.render', { component: 'AbovePromptList' }, (_$, e, next) => {
    const rows = e.props.rows
    const isOurs = (r: (typeof rows)[number]) => r.plugin === 'context-rings'
    return next({ ...e, props: { ...e.props, rows: [...rows.filter(r => !isOurs(r)), ...rows.filter(isOurs)] } })
  })
}
