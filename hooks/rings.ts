// The rings: their colors, the pictures and how they move.
import type { Context } from '../types'

// The rings are SVG pictures, which can't use the app's color names, so they
// get fixed colors close to the app's own. The text next to them uses the
// names and follows the theme.
export const RING: Record<Tone, string> = {
  success: '#4CAF7A',
  warning: '#E3B341',
  error: '#E5534B',
  accent: '#D97757',
  muted: '#8A8A8A',
}
const TRACK = 'rgba(138,138,138,0.35)'

export type Zones = { yellow: number; red: number }
export type Tone = 'success' | 'warning' | 'error' | 'accent' | 'muted'

// The ring's share in use, as a whole percent rounded down, so the figure and
// its color always agree: 49% is never yellow, and 100% means really full.
export const contextPercent = (c: Context) => Math.floor((c.total * 100) / c.max)

// Where yellow and red start, in percent of the ring. The ring is full where
// auto-compaction runs, so the colors follow whatever window and threshold are
// set: yellow from half of it, red from 90%. Without auto-compaction the ring
// is the model's whole window and a full one is an error, so red comes at 80%.
const steps = (c: Context) => ({ yellow: 50, red: c.threshold === null ? 80 : 90 })

export const contextTone = (c: Context): Tone => {
  const { yellow, red } = steps(c)
  const percent = contextPercent(c)
  return percent >= red ? 'error' : percent >= yellow ? 'warning' : 'success'
}

// Where on the ring yellow and red start, as fractions.
export const contextZones = (c: Context): Zones => {
  const { yellow, red } = steps(c)
  return { yellow: yellow / 100, red: red / 100 }
}

export const limitTone = (percent: number): Tone => (percent < 50 ? 'success' : percent < 80 ? 'warning' : 'error')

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
export const SIZE = 14
const RADIUS = 5
const STROKE = 2.2
export const ringSvg = (fraction: number, tone: Tone, motion: Motion = {}, zones?: Zones) => {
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
export const SPINNER =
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
export const MOTION_MS = 2_500
type Shown = { at: number; isAlarm: boolean | undefined; isDraining: boolean; motion: Motion; until: number }
export const shown = new Map<string, Shown>()

export const motionOf = (key: string, fraction: number, isAlarm: boolean | undefined, time: number, isDraining = false): Motion => {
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
