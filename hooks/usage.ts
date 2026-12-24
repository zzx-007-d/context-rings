// Reads the figures the row shows (context, limits, prompt cache) and keeps them current.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionContextBreakdown, SessionMeasureInput, SessionPromptCache, SessionRateLimit, Timer } from 'claude-code'

import type { Cache, Context, Limit } from '../types'
import { callApp, parseJson } from './desktop'

const context = atom({ plugin: 'context-rings', key: 'context' } as const, null)
const limits = atom({ plugin: 'context-rings', key: 'limits' } as const, [] as Limit[])
const cache = atom({ plugin: 'context-rings', key: 'cache' } as const, null)
// The time the cache countdown and the limits' time to reset are measured
// from, moved on as their figures change.
const now = atom({ plugin: 'context-rings', key: 'now' } as const, 0)
const isShown = atom({ plugin: 'context-rings', key: 'isShown' } as const, true)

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

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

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

export async function setNow($: EngineInterface) {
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
async function armLimitTimer($: EngineInterface, held: readonly Limit[]) {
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

async function putLimits($: EngineInterface, next: Limit[]) {
  if (same(await read($, limits), next)) return
  await setNow($)
  await update($, limits, () => next)
  await armLimitTimer($, next)
}

async function setLimits($: EngineInterface, windows: readonly SessionRateLimit[]) {
  await putLimits($, windows.map(w => ({ kind: w.kind, percent: w.percentUsed, resetsAt: toMs(w.resetsAt) })))
}

// Moves the countdown on at the moment its figure changes: each whole minute
// before the end, which is also where it turns yellow, and the end itself. A
// clock of its own would be up to a minute late, showing "warm 1m" on a cache
// already gone cold.
// The clock is read first, as in armLimitTimer.
async function armCacheTimer($: EngineInterface, held: Cache | null) {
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
async function setCache($: EngineInterface, p: SessionPromptCache | undefined) {
  const next = p ? toCache(p) : null
  if (same(await read($, cache), next)) return
  await setNow($)
  await update($, cache, () => next)
  await armCacheTimer($, next)
}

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
async function readAppLimits($: EngineInterface) {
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

async function putContext($: EngineInterface, b: SessionContextBreakdown | undefined) {
  if (!b) return
  const next = toContext(b)
  if (!same(await read($, context), next)) await update($, context, () => next)
}

// Skipped while the row is hidden; turning it on takes a reading. The quick
// 'summary' breakdown is counted locally and costs no request.
export async function refresh($: EngineInterface) {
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
export function queueRefresh($: EngineInterface) {
  if (refreshTimer) return
  refreshTimer = $.clock.after(REFRESH_DELAY_MS, () => {
    refreshTimer = undefined
    void refresh($)
  })
}

// A reading now, in place of any queued one.
export function refreshNow($: EngineInterface) {
  refreshTimer?.cancel()
  refreshTimer = undefined
  $.clock.after(0, () => void refresh($))
}

// Once a minute the app's usage card is read again, as the limits move with
// work done elsewhere too.
// The context too: /model or a settings change moves the window and the
// auto-compaction point between answers. Only the context, as the session's
// own limits would undo a reset shown since its last answer.
async function tick($: EngineInterface) {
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

// At the session's start. A reload keeps the figures but not the timers.
export async function startUsage($: EngineInterface) {
  await setNow($)
  await armCacheTimer($, await read($, cache))
  await armLimitTimer($, await read($, limits))
  refreshNow($)
  $.clock.every(TICK_MS, () => void tick($))
}

// The conversation was swapped for another: the old one's figures go, and a
// reading of it still under way is dropped.
export async function forgetConversation($: EngineInterface) {
  latestReading++
  await update($, context, () => null)
  await setCache($, undefined)
}

// After a compaction: a reading now, and one more once the count settles.
export function refreshAfterCompact($: EngineInterface) {
  refreshNow($)
  // Right after a compaction the app may still count the old conversation
  // for a moment, so the row reads it again a little later. 3 seconds was
  // enough in the desktop app; it's a measured guess, not a promise.
  $.clock.after(COMPACT_SETTLE_MS, () => void refresh($))
}

// Reads the app's card at the next reading, even if it gave no figures just now.
export const retryAppLimits = () => {
  appMissedAt = Number.NEGATIVE_INFINITY
}

// Takes the figures the engine pushes between turns.
export async function takeMeasure($: EngineInterface, e: Pick<SessionMeasureInput, 'rateLimits' | 'promptCache'> & { changed: readonly string[] }) {
  if (!(await read($, isShown))) return
  // While the app's card is read, a new report is only a sign to read it again.
  if (e.changed.includes('rateLimits') && !(isAppLimits && (await readAppLimits($)))) {
    await setLimits($, e.rateLimits)
  }
  if (e.changed.includes('promptCache')) await setCache($, e.promptCache)
}
