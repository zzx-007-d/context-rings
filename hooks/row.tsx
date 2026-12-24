// The row above the prompt: the figures with their rings, then the buttons.
import { atom, read } from 'claude-code'
import type { EngineInterface, MatchedHook } from 'claude-code'

import type { Limit, Master } from '../types'
import { compact } from './compact'
import { toggleTasks } from './desktop'
import { pressMaster, setMaster } from './master'
import { contextPercent, contextTone, contextZones, limitTone, MOTION_MS, motionOf, RING, ringSvg, shown, SIZE, SPINNER } from './rings'
import type { Tone, Zones } from './rings'
import { errorText } from './util'

// The engine can't follow a state value through an import, so each file
// declares the ones it uses. What they mean is said where they're written.
const context = atom({ plugin: 'context-rings', key: 'context' } as const, null)
const limits = atom({ plugin: 'context-rings', key: 'limits' } as const, [] as Limit[])
const cache = atom({ plugin: 'context-rings', key: 'cache' } as const, null)
const now = atom({ plugin: 'context-rings', key: 'now' } as const, 0)
const isShown = atom({ plugin: 'context-rings', key: 'isShown' } as const, true)
const master = atom({ plugin: 'context-rings', key: 'master' } as const, 'idle' as Master)
const isCompacting = atom({ plugin: 'context-rings', key: 'isCompacting' } as const, false)

const LIMIT_LABELS: Record<string, string> = {
  five_hour: '5h',
  seven_day: '7d',
  spend_limit: 'spend',
}

const MASTER_LABEL: Record<Master, string> = { idle: 'Master prompt', working: 'Stop', undo: 'Undo' }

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

type RowHook = MatchedHook<'ui.render', { component: 'AbovePrompt' }>

export async function drawRow($: EngineInterface, e: Parameters<RowHook>[1], next: Parameters<RowHook>[2]): Promise<Awaited<ReturnType<RowHook>>> {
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
}
