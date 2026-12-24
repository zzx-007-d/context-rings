import { test, expect, mock } from 'claude-code/testing'

const NOW = Date.parse('2026-12-08T12:00:00Z')

type Usage = {
  tokens: number
  window: number
  threshold: number | null
  cache?: { expiresAt?: number; ttl: '5m' | '1h' } | null
  // Before the first answer the session has no limits of its own to report.
  noLimits?: boolean
}

const usageOf = (u: Usage) => ({
  startedAt: 0,
  rateLimits: u.noLimits ? [] : [
    { kind: 'five_hour', percentUsed: 4.2, resetsAt: '2026-12-08T14:00:00Z' },
    { kind: 'seven_day', percentUsed: 81, resetsAt: '2026-12-10T12:00:00Z' },
  ],
  ...(u.cache === null ? {} : { promptCache: { isWarm: true, ...(u.cache ?? { expiresAt: NOW + 53 * 60_000, ttl: '1h' }) } }),
  context: {
    tokens: u.tokens,
    window: u.window,
    breakdown: {
      categories: [],
      totalTokens: u.tokens, maxTokens: u.window, rawMaxTokens: u.window,
      autocompactSource: 'model-default', percentage: 0, gridRows: [], model: 'x',
      memoryFiles: [], mcpTools: [], agents: [],
      autoCompactThreshold: u.threshold ?? undefined,
      isAutoCompactEnabled: u.threshold !== null,
      apiUsage: null,
    },
  },
})

// 36k of the 433k window, compacting at 400k: 9%.
const BASE: Usage = { tokens: 36_000, window: 433_000, threshold: 400_000 }

const RUN = {
  command: 'context-rings', args: 'on',
  origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 100 },
} as const

const PROPS = {
  hasSurvey: false, isWorking: false, maxRows: 20, bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 19 }, view: {},
}

// The usage can be a function, for figures that change during the test.
const mountWith = async ($: any, on: any, surface: 'desktop' | 'terminal' | 'mobile', u: Usage | (() => Usage) = BASE, messages: unknown = []) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.usage', () => ({ value: usageOf(typeof u === 'function' ? u() : u) }) as never)
  on('store.set', () => ({ value: undefined }) as never)
  on('store.get', () => ({ value: undefined }) as never)
  const toasts: string[] = []
  on('ui.toast', (_$: unknown, e: { text: string }) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })
  // Starting the session sets up the once-a-minute countdown.
  on('session.start', () => ({ cwd: '/' }))
  on('command.register', () => ({ value: undefined }) as never)
  // The conversation the Master prompt reads.
  on('session.messages', (_$: unknown, e: { last?: number }) => ({ value: Array.isArray(messages) && e.last ? messages.slice(-e.last) : messages }) as never)
  await $.session.start({ cwd: '/' } as never)
  await $.command.run(RUN)
  const ui = await $.ui.mount({ plugin: 'context-rings', surface, component: 'AbovePrompt', props: PROPS as never })
  await ui.drawn()
  return { ui, clock, toasts }
}

test('on desktop each figure has its ring, and the buttons are there', async ($, on) => {
  const { ui } = await mountWith($, on, 'desktop')
  expect((await ui.find({ type: 'Text', text: '9%' }))?.props.color).toBe('success')
  expect(await ui.find({ type: 'Text', text: ' context' })).toBeDefined()
  // 4.2% rounds up to 5%, as the app's own usage ring does.
  expect((await ui.find({ type: 'Text', text: '5%' }))?.props.color).toBe('success')
  expect((await ui.find({ type: 'Text', text: '81%' }))?.props.color).toBe('error')
  expect(await ui.find({ type: 'Text', text: 'warm 53m' })).toBeDefined()
  for (const key of ['context', 'limit-five_hour', 'limit-seven_day', 'cache']) {
    expect((await ui.find({ key }))).toBeDefined()
  }
  expect(await ringOf(ui, 'context')).toContain('stroke-dasharray')
  expect(await ui.find({ key: 'master' })).toBeDefined()
  expect(await ui.find({ key: 'compact' })).toBeDefined()
  expect(await ui.find({ key: 'tasks' })).toBeDefined()
})

test('the terminal shows the same figures as text, with no rings or buttons', async ($, on) => {
  const { ui } = await mountWith($, on, 'terminal')
  expect(await ui.find({ type: 'Text', text: '9%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'warm 53m' })).toBeDefined()
  expect(await ui.findAll({ type: 'Svg' })).toHaveLength(0)
  expect(await ui.find({ key: 'master' })).toBeUndefined()
  expect(await ui.find({ key: 'compact' })).toBeUndefined()
  expect(await ui.find({ key: 'tasks' })).toBeUndefined()
})

test('the mobile app has Master prompt and Compact but not Tasks', async ($, on) => {
  const { ui } = await mountWith($, on, 'mobile')
  expect(await ui.find({ key: 'master' })).toBeDefined()
  expect(await ui.find({ key: 'compact' })).toBeDefined()
  expect(await ui.find({ key: 'tasks' })).toBeUndefined()
})

// The percentage is of the way to compaction, rounded down; yellow from 50%,
// red from 90%, or from 80% without auto-compaction, whatever the window.
// Windows and thresholds as Claude Code reported them (`autoCompactWindow`
// 200k, 433k, 500k and 1M: compaction 33k before the end; with auto-compaction
// off the window is the model's whole 1M).
for (const c of [
  // 500k, the screenshot's 46%: green, not yellow.
  { tokens: 215_000, window: 500_000, threshold: 467_000, label: '46%', color: 'success' },
  { tokens: 233_499, window: 500_000, threshold: 467_000, label: '49%', color: 'success' },
  { tokens: 233_500, window: 500_000, threshold: 467_000, label: '50%', color: 'warning' },
  { tokens: 420_299, window: 500_000, threshold: 467_000, label: '89%', color: 'warning' },
  { tokens: 420_300, window: 500_000, threshold: 467_000, label: '90%', color: 'error' },
  { tokens: 199_999, window: 433_000, threshold: 400_000, label: '49%', color: 'success' },
  { tokens: 200_000, window: 433_000, threshold: 400_000, label: '50%', color: 'warning' },
  { tokens: 360_000, window: 433_000, threshold: 400_000, label: '90%', color: 'error' },
  { tokens: 83_499, window: 200_000, threshold: 167_000, label: '49%', color: 'success' },
  { tokens: 83_500, window: 200_000, threshold: 167_000, label: '50%', color: 'warning' },
  { tokens: 150_300, window: 200_000, threshold: 167_000, label: '90%', color: 'error' },
  { tokens: 215_000, window: 1_000_000, threshold: 967_000, label: '22%', color: 'success' },
  { tokens: 483_500, window: 1_000_000, threshold: 967_000, label: '50%', color: 'warning' },
  { tokens: 870_300, window: 1_000_000, threshold: 967_000, label: '90%', color: 'error' },
  // Past the threshold, before compaction has run.
  { tokens: 480_000, window: 500_000, threshold: 467_000, label: '102%', color: 'error' },
  // Auto-compaction off: the ring is the whole window, red from 80%.
  { tokens: 499_999, window: 1_000_000, threshold: null, label: '49%', color: 'success' },
  { tokens: 500_000, window: 1_000_000, threshold: null, label: '50%', color: 'warning' },
  { tokens: 799_999, window: 1_000_000, threshold: null, label: '79%', color: 'warning' },
  { tokens: 800_000, window: 1_000_000, threshold: null, label: '80%', color: 'error' },
  { tokens: 160_000, window: 200_000, threshold: null, label: '80%', color: 'error' },
  // A threshold set well inside the window: the ring is full there.
  { tokens: 125_000, window: 500_000, threshold: 250_000, label: '50%', color: 'warning' },
  // A threshold past the window: the ring is full at the window.
  { tokens: 180_000, window: 200_000, threshold: 250_000, label: '90%', color: 'error' },
] as { tokens: number; window: number; threshold: number | null; label: string; color: string }[]) {
  test(`colors ${c.tokens} of ${c.window}, compacting at ${c.threshold ?? 'never'}: ${c.label} ${c.color}`, async ($, on) => {
    const { ui } = await mountWith($, on, 'desktop', c)
    expect((await ui.find({ type: 'Text', text: c.label }))?.props.color).toBe(c.color)
  })
}

// /model or a settings change moves the window between answers: the minute's
// reading picks it up without waiting for the next answer.
test('the context follows a new window within a minute, with no answer', async ($, on) => {
  const u: Usage = { tokens: 215_000, window: 500_000, threshold: 467_000 }
  const { ui, clock } = await mountWith($, on, 'desktop', () => u)
  expect((await ui.find({ type: 'Text', text: '46%' }))?.props.color).toBe('success')
  Object.assign(u, { window: 433_000, threshold: 400_000 })
  await clock.advance(60_000)
  await ui.drawn()
  expect((await ui.find({ type: 'Text', text: '53%' }))?.props.color).toBe('warning')
})

// The reading taken at the session's start is let through first, or it would stand in for the one tested.
test('the context is read again when a turn ends', async ($, on) => {
  on('turn.complete', () => ({ text: 'ok' }) as never)
  const u: Usage = { ...BASE }
  const { ui, clock } = await mountWith($, on, 'desktop', () => u)
  await clock.advance(0)
  u.tokens = 200_000
  await $.turn.complete({ answer: 'ok', turnId: 't', durationMs: 1, reason: 'answer', toolUses: [] } as never)
  await clock.advance(0)
  await ui.drawn()
  expect(await ui.find({ type: 'Text', text: '50%' })).toBeDefined()
})

test('the context is read again during a turn, after each model request', async ($, on) => {
  on('turn.step', async function* () {
    return { turnId: 't', index: 0, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: null }
  } as never)
  const u: Usage = { ...BASE }
  const { ui, clock } = await mountWith($, on, 'desktop', () => u)
  await clock.advance(0)
  u.tokens = 200_000
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'sonnet', messageCount: 1 } as never) as AsyncIterable<unknown>);
  await clock.advance(2_000)
  await ui.drawn()
  expect(await ui.find({ type: 'Text', text: '50%' })).toBeDefined()
})

test('the cache counts down, turns yellow near the end and then reads cold', async ($, on) => {
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, cache: { expiresAt: NOW + 15 * 60_000, ttl: '1h' } })
  expect(await ui.find({ type: 'Text', text: 'warm 15m' })).toBeDefined()
  await clock.advance(4 * 60_000)
  expect((await ui.find({ type: 'Text', text: 'warm 11m' }))?.props.color).toBe('warning')
  await clock.advance(11 * 60_000)
  expect(await ui.find({ type: 'Text', text: 'cold' })).toBeDefined()
})

test('the cache reads cold the moment it runs out, not up to a minute later', async ($, on) => {
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, cache: { expiresAt: NOW + 90_000, ttl: '1h' } })
  expect(await ui.find({ type: 'Text', text: 'warm 2m' })).toBeDefined()
  await clock.advance(30_000)
  expect(await ui.find({ type: 'Text', text: 'warm 1m' })).toBeDefined()
  await clock.advance(59_000)
  expect(await ui.find({ type: 'Text', text: 'warm 1m' })).toBeDefined()
  await clock.advance(1_000)
  expect(await ui.find({ type: 'Text', text: 'cold' })).toBeDefined()
})

// A five-minute cache's last fifth is its last minute, and the countdown moves
// exactly when it starts: it must turn yellow there, not only if the timer is late.
test('a five-minute cache turns yellow for its last minute', async ($, on) => {
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, cache: { expiresAt: NOW + 3 * 60_000, ttl: '5m' } })
  expect((await ui.find({ type: 'Text', text: 'warm 3m' }))?.props.color).not.toBe('warning')
  await clock.advance(2 * 60_000)
  expect((await ui.find({ type: 'Text', text: 'warm 1m' }))?.props.color).toBe('warning')
})

// As after /clear: the new conversation has no cache yet, so the old figure
// goes. (The kit can't raise /clear itself, so a fresh reading stands in.)
test('a reading with no prompt cache drops the cache figure', async ($, on) => {
  const u: Usage = { ...BASE }
  const { ui } = await mountWith($, on, 'desktop', u)
  expect(await ui.find({ type: 'Text', text: 'warm 53m' })).toBeDefined()
  u.tokens = 4_000
  u.cache = null
  await $.command.run(RUN)
  expect(await ui.find({ key: 'cache' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^1%$/ })).toBeDefined()
})

test("outside the desktop app the usage card is not asked for at every reading", async ($, on) => {
  let asked = 0
  on('mcp.call', { server: 'ccd_session_mgmt' }, () => {
    asked++
    throw new Error('no such server')
  })
  const { ui } = await mountWith($, on, 'terminal')
  await $.command.run(RUN)
  await $.command.run(RUN)
  expect(asked).toBe(1)
  expect(await ui.find({ type: 'Text', text: '81%' })).toBeDefined()
})

// In a new chat the app's tool may not answer at first; the limits must still
// come from the card once it does, without waiting for Claude's first answer.
test("a card that can't be read at first is read again a minute later", async ($, on) => {
  let isReady = false
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => {
    if (!isReady) throw new Error('not connected yet')
    return appUsage(8, 1) as never
  })
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, noLimits: true })
  expect(await ui.find({ type: 'Text', text: '8%' })).toBeUndefined()
  isReady = true
  await clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: '8%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1%$/ })).toBeDefined()
})

// A card that answers but has no plan figures (an account without a plan) is
// as good as none: asked again a minute later, not at every reading.
test('a card with no plan figures is not asked for at every reading', async ($, on) => {
  let asked = 0
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => {
    asked++
    return appUsage(8, 1, 'unavailable') as never
  })
  const { ui, clock } = await mountWith($, on, 'desktop')
  await $.command.run(RUN)
  await $.command.run(RUN)
  expect(asked).toBe(1)
  expect(await ui.find({ type: 'Text', text: '81%' })).toBeDefined()
  await clock.advance(60_000)
  expect(asked).toBe(2)
})

test('before the first response there is no cache figure', async ($, on) => {
  const { ui } = await mountWith($, on, 'desktop', { ...BASE, cache: null })
  expect(await ui.find({ key: 'cache' })).toBeUndefined()
})

// Compact runs /compact as if it were typed: the desktop app is an SDK
// session, where only the command compacts. The small ✎ half, with the prompt
// box empty, sends fixed instructions on what the summary keeps.
test('Compact ✎ runs /compact with the fixed instructions', async ($, on) => {
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }) as never)
  const runs: { command: string; args: string }[] = []
  on('command.run', { command: 'compact' }, (_$: unknown, e: { command: string; args: string }) => {
    runs.push({ command: e.command, args: e.args })
    return { text: '' } as never
  })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact-notes' })
  expect(runs.map(r => r.command)).toEqual(['compact'])
  expect(runs[0]!.args).toContain('what is left to do')
  expect(toasts).toEqual([])
})

// Text in the prompt box becomes the instructions, and leaves the box.
test('Compact ✎ sends the prompt box as its instructions and empties the box', async ($, on) => {
  const kit = masterKit(on, { draft: '  keep the eval numbers  ' })
  const runs: string[] = []
  on('session.compact', () => ({ messages: HI, tokensAfter: 30_000 }) as never)
  on('command.run', { command: 'compact' }, async (_$: unknown, e: { args: string }) => {
    runs.push(e.args)
    await $.session.compact({ trigger: 'manual', messages: HI } as never)
    return { text: '' } as never
  })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact-notes' })
  expect(runs).toEqual(['keep the eval numbers'])
  expect(kit.filled).toEqual([''])
  expect(toasts).toEqual([])
})

// A /compact that runs but compacts nothing (too short a conversation, a model
// error during the summary) answers with its message instead of failing.
test('a Compact ✎ that compacts nothing puts the instructions back in the box', async ($, on) => {
  const kit = masterKit(on, { draft: 'keep the eval numbers' })
  on('command.run', { command: 'compact' }, () => ({ text: 'Not enough messages to compact.' }) as never)
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact-notes' })
  expect(kit.filled).toEqual(['', 'keep the eval numbers'])
  expect(toasts).toEqual(["Couldn't compact: Not enough messages to compact."])
})

// A refused compact gives the typed instructions back.
test('a refused Compact ✎ puts the instructions back in the box', async ($, on) => {
  const kit = masterKit(on, { draft: 'keep the eval numbers' })
  on('command.run', { command: 'compact' }, () => {
    throw new Error('no conversation yet')
  })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact-notes' })
  expect(kit.filled).toEqual(['', 'keep the eval numbers'])
  expect(toasts).toHaveLength(1)
})

test('instructions that land back without a confirmation are not repeated in the message', async ($, on) => {
  masterKit(on, { draft: 'keep the eval numbers', isUnanswered: true })
  on('command.run', { command: 'compact' }, () => ({ text: 'Not enough messages to compact.' }) as never)
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact-notes' })
  expect(toasts).toEqual(["Couldn't compact: Not enough messages to compact."])
})

// The box can refuse the text (a dialog is open): the message then carries it.
test('instructions the box will not take back are shown in the message', async ($, on) => {
  let box = 'keep the eval numbers'
  on('prompt.read', () => ({ value: { text: box, cursor: 0 } }) as never)
  on('prompt.fill', (_$: unknown, e: { text: string }) => {
    if (e.text !== '') return { isFilled: false } as never
    box = ''
    return { isFilled: true } as never
  })
  on('command.run', { command: 'compact' }, () => ({ text: 'Not enough messages to compact.' }) as never)
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact-notes' })
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toContain('Not enough messages to compact.')
  expect(toasts[0]).toContain('keep the eval numbers')
})

// While /compact waits for the turn to end, the engine or another mod may
// compact: that isn't the button's /compact, which then finds nothing to do.
for (const trigger of ['auto', 'plugin']) {
  test(`a compaction by ${trigger} meanwhile does not cost a Compact ✎ its instructions`, async ($, on) => {
    const kit = masterKit(on, { draft: 'keep the eval numbers' })
    on('session.compact', () => ({ messages: HI, tokensAfter: 30_000 }) as never)
    on('command.run', { command: 'compact' }, async () => {
      await $.session.compact({ trigger, messages: HI } as never)
      return { text: 'Not enough messages to compact.' } as never
    })
    const { ui, toasts } = await mountWith($, on, 'desktop')
    await ui.press({ key: 'compact-notes' })
    expect(kit.filled).toEqual(['', 'keep the eval numbers'])
    expect(toasts).toEqual(["Couldn't compact: Not enough messages to compact."])
  })
}

// Pressed while Claude works, /compact waits for the turn to end: what was
// typed in the box meanwhile stays, and so do the instructions.
test('a refused Compact ✎ keeps both its instructions and what was typed meanwhile', async ($, on) => {
  const kit = masterKit(on, { draft: 'keep the eval numbers' })
  on('command.run', { command: 'compact' }, () => {
    kit.edit('my next message')
    return { text: 'Not enough messages to compact.' } as never
  })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact-notes' })
  expect(kit.filled).toEqual(['', 'keep the eval numbers\n\nmy next message'])
})

// A second press would compact the summary again, and with ✎ the box is
// empty by then, so the instructions typed for the first would be lost.
test('a compaction under way shows on the button, and a second press does nothing', async ($, on) => {
  masterKit(on, { draft: 'keep the eval numbers' })
  const runs: string[] = []
  let release = () => {}
  on('command.run', { command: 'compact' }, (_$: unknown, e: { args: string }) => {
    runs.push(e.args)
    return new Promise(go => { release = () => go({ text: '' }) }) as never
  })
  const { ui } = await mountWith($, on, 'desktop')
  const first = ui.press({ key: 'compact-notes' })
  const second = ui.press({ key: 'compact-notes' })
  await ui.drawn()
  expect((await ui.find({ key: 'compact' }))?.props.label).toBe('Compacting…')
  expect(await ui.find({ key: 'compact-notes' })).toBeUndefined()
  await ui.press({ key: 'compact' })
  release()
  await Promise.all([first, second])
  expect(runs).toEqual(['keep the eval numbers'])
  expect((await ui.find({ key: 'compact' }))?.props.label).toBe('Compact')
  expect(await ui.find({ key: 'compact-notes' })).toBeDefined()
})

// A new session start stands in for /clear, which the test kit can't simulate: both call resetCompact.
test('a compaction left over from before a reset does not free the button of a newer one', async ($, on) => {
  masterKit(on, { draft: '' })
  const releases: (() => void)[] = []
  on('command.run', { command: 'compact' }, () => new Promise(go => { releases.push(() => go({ text: '' })) }) as never)
  const { ui } = await mountWith($, on, 'desktop')
  const label = async () => (await ui.find({ key: 'compact' }))?.props.label
  const old = ui.press({ key: 'compact' })
  await ui.drawn()
  await $.session.start({ cwd: '/' } as never)
  await ui.drawn()
  expect(await label()).toBe('Compact')
  const newer = ui.press({ key: 'compact' })
  await ui.drawn()
  expect(releases).toHaveLength(2)
  releases[0]!()
  await old
  expect(await label()).toBe('Compacting…')
  await ui.press({ key: 'compact' })
  expect(releases).toHaveLength(2)
  releases[1]!()
  await newer
  expect(await label()).toBe('Compact')
})

test('Compact stands out only while the context is red', async ($, on) => {
  const u: Usage = { ...BASE, tokens: 260_000 }
  const { ui } = await mountWith($, on, 'desktop', u)
  expect((await ui.find({ key: 'compact' }))?.props.dimColor).toBe(true)
  u.tokens = 360_000
  await $.command.run(RUN)
  await ui.drawn()
  expect((await ui.find({ key: 'compact' }))?.props.dimColor).toBe(false)
  expect((await ui.find({ key: 'compact-notes' }))?.props.dimColor).toBe(true)
})

test('in a narrow window the buttons go under the figures', async ($, on) => {
  const { ui } = await mountWith($, on, 'desktop')
  expect((await ui.find({ key: 'row' }))?.props.flexWrap).toBe('wrap')
})

// The wide half of the button: a bare /compact, leaving the prompt box alone.
test('Compact runs a bare /compact and leaves the prompt box alone', async ($, on) => {
  const kit = masterKit(on, { draft: 'my next message' })
  const runs: string[] = []
  on('command.run', { command: 'compact' }, (_$: unknown, e: { args: string }) => {
    runs.push(e.args)
    return { text: '' } as never
  })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact' })
  expect(runs).toEqual([''])
  expect(kit.filled).toEqual([])
  expect(toasts).toEqual([])
})

test('Compact says why when the command is refused', async ($, on) => {
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }) as never)
  on('command.run', { command: 'compact' }, () => {
    throw new Error('no conversation yet')
  })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'compact' })
  // The test kit passes on an error of its own, not the one thrown here, so
  // only the message's shape is checked: the reason follows, with no "Error:".
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/^Couldn't compact: (?!Error:)\S/)
})

// The desktop app's usage card, as its get_usage tool answers.
const appUsage = (fiveHour: number, weekly: number, status = 'ok') => ({
  value: {
    content: [{
      type: 'text',
      text: JSON.stringify({
        plan: {
          status,
          windows: [
            { label: '5-hour limit', percentUsed: fiveHour },
            { label: 'Weekly · all models', percentUsed: weekly },
            { label: 'Weekly · Fable', percentUsed: 99 },
          ],
        },
      }),
    }],
    isError: false,
  },
})

test("in the desktop app the limits are the app's own usage card", async ($, on) => {
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(8, 1) as never)
  const { ui } = await mountWith($, on, 'desktop')
  // 8% and 1% from the card, not the session's 5% and 81%; the per-model
  // weekly window is left out.
  expect((await ui.find({ type: 'Text', text: '8%' }))?.props.color).toBe('success')
  expect(await ui.find({ type: 'Text', text: /^1%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '81%' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '99%' })).toBeUndefined()
  // The card gave no reset times, so the labels stay.
  expect(await ui.find({ type: 'Text', text: ' 5h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 7d' })).toBeDefined()
})

// The limits' word is the time to their reset in place of "5h" and "7d":
// hours and minutes, or whole days while a day or more is left.
test('each limit shows the time to its reset in place of its label', async ($, on) => {
  const { ui, clock } = await mountWith($, on, 'desktop')
  // The session resets the 5-hour limit at 14:00 and the weekly one two days on.
  expect(await ui.find({ type: 'Text', text: ' 2h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 2d' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 5h' })).toBeUndefined()
  expect(await svgOf(ui, '5h ring')).toBeDefined()
  expect(await svgOf(ui, '7d ring')).toBeDefined()
  await clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: ' 1h 59m' })).toBeDefined()
  await clock.advance(2 * 3_600_000 - 2 * 60_000)
  expect(await ui.find({ type: 'Text', text: ' 1m' })).toBeDefined()
  expect(await ringOf(ui, '5h')).not.toContain('<style>')
  // At the reset itself the label comes back, until the next reading, and the
  // limit is empty at once: its ring empties back from 5% over a second.
  await clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: ' 5h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '5%' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: '0%' }))?.props.color).toBe('success')
  const emptying = await ringOf(ui, '5h')
  expect(emptying).toContain('empty 1s ease-in-out')
  expect(emptying).toContain('@keyframes empty{from{stroke-dasharray:1.57 31.42')
  expect(emptying).toContain('opacity="0"')
  expectSafeMotion(emptying)
  // The weekly limit hasn't reset and holds still.
  expect(await ui.find({ type: 'Text', text: '81%' })).toBeDefined()
  expect(await ringOf(ui, '7d')).not.toContain('<style>')
  // Then it's an empty ring, drawn still.
  await clock.advance(3_000)
  await redraw($, ui)
  const still = await ringOf(ui, '5h')
  expect(still).not.toContain('<style>')
  expect(still).not.toContain('stroke-dasharray')
})

// Two limits whose minutes turn at different seconds: each figure moves the
// moment it changes, and the weekly one reads 1d to the end of its last day.
test('the time to a reset moves when its figure changes, and never reads 24h', async ($, on) => {
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => ({
    value: {
      content: [{
        type: 'text',
        text: JSON.stringify({
          plan: {
            status: 'ok',
            windows: [
              { label: '5-hour limit', percentUsed: 47, resetsAt: '2026-12-08T12:09:15Z' },
              { label: 'Weekly · all models', percentUsed: 7, resetsAt: '2026-12-09T12:00:30Z' },
            ],
          },
        }),
      }],
      isError: false,
    },
  }) as never)
  const { ui, clock } = await mountWith($, on, 'desktop')
  expect(await ui.find({ type: 'Text', text: ' 10m' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 1d' })).toBeDefined()
  // 9m 45s left reads 9m at once, not at the next once-a-minute reading.
  await clock.advance(15_000)
  expect(await ui.find({ type: 'Text', text: ' 9m' })).toBeDefined()
  // 23h 59m 15s left on the weekly limit, drawn when the 5-hour one moves.
  await clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: ' 8m' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 1d' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 24h' })).toBeUndefined()
  await clock.advance(15_000)
  expect(await ui.find({ type: 'Text', text: ' 23h 59m' })).toBeDefined()
})

test("the app's card gives the reset times too", async ($, on) => {
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => ({
    value: {
      content: [{
        type: 'text',
        text: JSON.stringify({
          plan: {
            status: 'ok',
            windows: [
              { label: '5-hour limit', percentUsed: 47, resetsAt: '2026-12-08T12:09:30Z' },
              { label: 'Weekly · all models', percentUsed: 7, resetsAt: '2026-12-15T07:00:00Z' },
            ],
          },
        }),
      }],
      isError: false,
    },
  }) as never)
  const { ui } = await mountWith($, on, 'desktop')
  expect(await ui.find({ type: 'Text', text: ' 10m' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' 6d' })).toBeDefined()
})

test("the app's card is read again each minute", async ($, on) => {
  let fiveHour = 8
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(fiveHour, 1) as never)
  const { ui, clock } = await mountWith($, on, 'desktop')
  expect(await ui.find({ type: 'Text', text: '8%' })).toBeDefined()
  fiveHour = 12
  await clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: '12%' })).toBeDefined()
})

test("when the app's card can't be read the session's figures are used", async ($, on) => {
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(8, 1, 'unavailable') as never)
  const { ui } = await mountWith($, on, 'desktop')
  expect(await ui.find({ type: 'Text', text: '5%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '81%' })).toBeDefined()
})

// A card whose weekly window has a name the row doesn't know, as after an app
// update, would otherwise leave the row with the 5-hour limit alone.
test("when the app's card lacks one of the limits the session's figures are used", async ($, on) => {
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => ({
    value: {
      content: [{
        type: 'text',
        text: JSON.stringify({ plan: { status: 'ok', windows: [{ label: '5-hour limit', percentUsed: 8 }, { label: '7-day limit', percentUsed: 1 }] } }),
      }],
      isError: false,
    },
  }) as never)
  const { ui } = await mountWith($, on, 'desktop')
  expect(await ui.find({ type: 'Text', text: '5%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '81%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '8%' })).toBeUndefined()
})

// While the card is in use, the limits the session reports between turns are
// only a sign to read the card again: the row keeps the whole account's figures.
test("with the app's card in use, a report of the session's limits reads the card again", async ($, on) => {
  let fiveHour = 8
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(fiveHour, 1) as never)
  on('session.measure', (_$: unknown, e: { changed: string[] }) => ({ changed: e.changed }) as never)
  const { ui, clock } = await mountWith($, on, 'desktop')
  expect(await ui.find({ type: 'Text', text: '8%' })).toBeDefined()
  fiveHour = 12
  await clock.advance(30_000)
  await $.session.measure({
    context: { tokens: 36_000, window: 433_000 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 50, resetsAt: '2026-12-08T14:00:00Z' }],
    changed: ['rateLimits'],
  } as never)
  expect(await ui.find({ type: 'Text', text: '12%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '50%' })).toBeUndefined()
})

// The card now and then answers that it can't read the numbers just now. The
// session's own are older: the limits would jump back, or vanish in a chat
// without an answer yet.
for (const noLimits of [false, true]) {
  test(`a card that stops answering for a moment keeps its figures${noLimits ? ', also before the first answer' : ''}`, async ($, on) => {
    let status = 'ok'
    on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(61, 33, status) as never)
    const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, noLimits })
    expect(await ui.find({ type: 'Text', text: '61%' })).toBeDefined()
    status = 'unavailable'
    await clock.advance(60_000)
    await $.command.run(RUN)
    await ui.drawn()
    expect(await ui.find({ type: 'Text', text: '61%' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '33%' })).toBeDefined()
    // Too old to trust after ten minutes: the session's own, if any.
    await clock.advance(10 * 60_000)
    await $.command.run(RUN)
    await ui.drawn()
    expect(await ui.find({ type: 'Text', text: '61%' })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: '81%' })) !== undefined).toBe(!noLimits)
  })
}

// In a session left alone only the once-a-minute reading runs.
test("the card's figures go after ten minutes in an idle session too", async ($, on) => {
  let status = 'ok'
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(61, 33, status) as never)
  const { ui, clock } = await mountWith($, on, 'desktop')
  status = 'unavailable'
  await clock.advance(9 * 60_000)
  expect(await ui.find({ type: 'Text', text: '61%' })).toBeDefined()
  await clock.advance(3 * 60_000)
  await ui.drawn()
  expect(await ui.find({ type: 'Text', text: '61%' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '81%' })).toBeDefined()
})

test('a card that says the plan no longer applies drops its figures at once', async ($, on) => {
  let status = 'ok'
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(61, 33, status) as never)
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, noLimits: true })
  status = 'not_applicable'
  await clock.advance(60_000)
  await $.command.run(RUN)
  await ui.drawn()
  expect(await ui.find({ type: 'Text', text: '61%' })).toBeUndefined()
})

test('the tasks button opens the Background tasks pane', async ($, on) => {
  const calls: { tool: string; args: unknown }[] = []
  on('mcp.call', { server: 'ccd_view' }, (_$: unknown, e: { tool: string; args: unknown }) => {
    if (e.tool === 'get_layout') {
      return { value: { content: [{ type: 'text', text: JSON.stringify({ open_panes: [] }) }], isError: false } } as never
    }
    calls.push({ tool: e.tool, args: e.args })
    return { value: { content: [{ type: 'text', text: 'ok' }], isError: false } } as never
  })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'tasks' })
  expect(calls).toEqual([{ tool: 'show_pane', args: { pane: 'tasks' } }])
})

// On screen, the button closes the pane; the side panel is hidden too only
// when Tasks was its last tab, so other tabs stay open.
test('the tasks button closes the pane, and the side panel only when it was the last tab', async ($, on) => {
  let openPanes = ['tasks', 'diff']
  const calls: { tool: string; args: unknown }[] = []
  on('mcp.call', { server: 'ccd_view' }, (_$: unknown, e: { tool: string; args: unknown }) => {
    if (e.tool === 'get_layout') {
      const layout = { open_panes: openPanes, tabs: [{ pane: 'tasks', shown: true }] }
      return { value: { content: [{ type: 'text', text: JSON.stringify(layout) }], isError: false } } as never
    }
    calls.push({ tool: e.tool, args: e.args })
    return { value: { content: [{ type: 'text', text: 'ok' }], isError: false } } as never
  })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'tasks' })
  expect(calls).toEqual([{ tool: 'close_pane', args: { pane: 'tasks' } }])
  calls.length = 0
  openPanes = ['tasks']
  await ui.press({ key: 'tasks' })
  expect(calls).toEqual([
    { tool: 'close_pane', args: { pane: 'tasks' } },
    { tool: 'close_pane', args: { pane: 'all' } },
  ])
})

test('/context-rings off hides the row', async ($, on) => {
  const { ui } = await mountWith($, on, 'desktop')
  await $.command.run({ ...RUN, args: 'off' })
  expect(await ui.find({ key: 'figures' })).toBeUndefined()
})

// What the command says is for the person; it isn't sent to Claude.
test('/context-rings answers for the person only, and says how to use it', async ($, on) => {
  await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...RUN, args: 'off' })
  expect(out.text).toBe('Context rings off.')
  expect(out.isTextDisplayOnly).toBe(true)
  const wrong = await $.command.run({ ...RUN, args: 'maybe' })
  expect(wrong.text).toContain('Usage: /context-rings')
  expect(wrong.isTextDisplayOnly).toBe(true)
})

// A session starts with the row as the last /context-rings left it, read at
// once without any command.
for (const c of [{ stored: undefined, isShown: true }, { stored: false, isShown: false }]) {
  test(`a new session with the row stored as ${c.stored ?? 'never set'} ${c.isShown ? 'shows' : 'hides'} it`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW })
    on('session.usage', () => ({ value: usageOf(BASE) }) as never)
    on('store.get', () => ({ value: c.stored }) as never)
    on('session.start', () => ({ cwd: '/' }))
    on('command.register', () => ({ value: undefined }) as never)
    await $.session.start({ cwd: '/' } as never)
    await clock.advance(0)
    const ui = await $.ui.mount({ plugin: 'context-rings', surface: 'desktop', component: 'AbovePrompt', props: PROPS as never })
    await ui.drawn()
    expect(await ui.find({ type: 'Text', text: '9%' }) !== undefined).toBe(c.isShown)
  })
}

// The prompt box and the model, for the Master prompt button. `typed` changes the
// box while the model works, as typing on would. With `isUnanswered` a text lands
// in the box but nobody confirms it. The box drops zero-width spaces, as the real one does.
const masterKit = (on: any, opts: { draft: string; reply?: object; typed?: string; hold?: boolean; fills?: boolean; isUnanswered?: boolean }) => {
  let box = opts.draft
  // With `hold`, each answer waits for release(), one at a time, as a model still writing would.
  const waiting: (() => void)[] = []
  const release = () => waiting.shift()?.()
  const asked: { model: string; system?: string; prompt: string; effort?: string }[] = []
  const filled: string[] = []
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }) as never)
  on('model.complete', (_$: unknown, e: { model: string; system?: string; prompt: string; effort?: string }) => {
    asked.push(e)
    if (opts.typed !== undefined) box = opts.typed
    const answer = { value: opts.reply ?? { isAnswered: true, text: `Stronger draft ${asked.length}`, usage: {} } }
    if (!opts.hold) return answer as never
    return new Promise(go => waiting.push(() => go(answer))) as never
  })
  on('prompt.fill', (_$: unknown, e: { text: string }) => {
    if (opts.fills === false) return { isFilled: false } as never
    filled.push(e.text)
    box = e.text.replace(/\u200b/g, '')
    return (opts.isUnanswered ? { isFilled: false } : { isFilled: true }) as never
  })
  return { asked, filled, release, edit: (text: string) => { box = text } }
}

const label = async (ui: any) => (await ui.find({ key: 'master' }))?.props.label

test('Master prompt rewrites the draft with Sonnet, and Undo puts it back', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix the login bug' })
  const { ui } = await mountWith($, on, 'desktop')
  expect(await label(ui)).toBe('Master prompt')
  await ui.press({ key: 'master' })
  expect(kit.asked).toHaveLength(1)
  expect(kit.asked[0]!.model).toBe('sonnet')
  expect(kit.asked[0]!.effort).toBe('high')
  expect(kit.asked[0]!.prompt).toContain('fix the login bug')
  expect(kit.asked[0]!.system).toContain("Don't invent")
  expect(kit.filled).toEqual(['Stronger draft 1'])
  expect(await label(ui)).toBe('Undo')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stronger draft 1', 'fix the login bug'])
  expect(await label(ui)).toBe('Master prompt')
})

test('Master prompt ★ asks for the ambitious version, and only shows when idle', async ($, on) => {
  const kit = masterKit(on, { draft: 'add search to the notes' })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master-ambitious' })
  expect(kit.asked[0]!.prompt).toContain('add search to the notes')
  expect(kit.asked[0]!.prompt).toContain('ambitious version')
  expect(kit.filled).toEqual(['Stronger draft 1'])
  expect(await label(ui)).toBe('Undo')
  expect(await ui.find({ key: 'master-ambitious' })).toBeUndefined()
  await ui.press({ key: 'master' })
  await ui.press({ key: 'master' })
  expect(kit.asked[1]!.prompt).not.toContain('ambitious version')
})

// Long enough to read a rewrite of 250 words before deciding.
test('Undo stays for two minutes, then goes away', async ($, on) => {
  masterKit(on, { draft: 'add a test' })
  const { ui, clock } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  await clock.advance(119_000)
  expect(await label(ui)).toBe('Undo')
  await clock.advance(1_000)
  expect(await label(ui)).toBe('Master prompt')
})

test('Undo goes away as soon as the rewrite is sent, not when another message comes in', async ($, on) => {
  const kit = masterKit(on, { draft: 'add a test' })
  on('prompt.submit', (_$: unknown, e: { text: string }) => ({ text: e.text }) as never)
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  await $.prompt.submit({ text: 'A background task has finished', wait: false } as never)
  expect(await label(ui)).toBe('Undo')
  await $.prompt.submit({ text: 'Stronger draft 1', wait: false } as never)
  expect(await label(ui)).toBe('Master prompt')
  // Touched up before it was sent: the box no longer holds the rewrite.
  await ui.press({ key: 'master' })
  expect(await label(ui)).toBe('Undo')
  kit.edit('')
  await $.prompt.submit({ text: 'Stronger draft 2, and my own words', wait: false } as never)
  expect(await label(ui)).toBe('Master prompt')
})

test('a rewrite whose sending is refused keeps Undo', async ($, on) => {
  const kit = masterKit(on, { draft: 'add a test' })
  on('prompt.submit', () => ({ drop: 'not now' }) as never)
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  await $.prompt.submit({ text: 'Stronger draft 1', wait: false } as never)
  expect(await label(ui)).toBe('Undo')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stronger draft 1', 'add a test'])
})

// The rewrite goes over the draft, so one cut short would lose the draft's end.
test('a rewrite cut short by its length limit leaves the draft', async ($, on) => {
  const kit = masterKit(on, {
    draft: 'a very long draft',
    reply: { isAnswered: true, text: 'a very lo', usage: { output_tokens: 8192 } },
  })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual([])
  expect(toasts).toContain("Couldn't rewrite the draft: it's too long.")
  expect(await label(ui)).toBe('Master prompt')
})

for (const c of [
  { error: 'rate_limit', status: 429, why: "you've reached a usage limit" },
  { error: 'overloaded', status: 529, why: 'the model is overloaded, try again in a moment' },
  { error: 'unknown', status: null, why: "the model couldn't be reached" },
]) {
  test(`a rewrite refused with ${c.error} says what to expect`, async ($, on) => {
    masterKit(on, { draft: 'x', reply: { isAnswered: false, reason: 'api-error', status: c.status, error: c.error, usage: {} } })
    const { ui, toasts } = await mountWith($, on, 'desktop')
    await ui.press({ key: 'master' })
    expect(toasts).toEqual([`Couldn't rewrite the draft: ${c.why}.`])
  })
}

test('a code fence around the answer is taken off', async ($, on) => {
  const kit = masterKit(on, { draft: 'x', reply: { isAnswered: true, text: '```\nStronger\n```', usage: {} } })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stronger'])
})

test('a draft that is one code block keeps its fence', async ($, on) => {
  const draft = '```\nTypeError: x is undefined\n```'
  const kit = masterKit(on, { draft, reply: { isAnswered: true, text: draft, usage: {} } })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual([draft])
})

test('a draft that comes back word for word says so and leaves no Undo', async ($, on) => {
  const kit = masterKit(on, { draft: 'yes, move it left ', reply: { isAnswered: true, text: 'yes, move it left', usage: {} } })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['yes, move it left'])
  expect(toasts).toContain('This draft is already clear, so it stays as it is.')
  expect(await label(ui)).toBe('Master prompt')
})

test('an empty box asks for a draft and calls no model', async ($, on) => {
  const kit = masterKit(on, { draft: '   ' })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.asked).toHaveLength(0)
  expect(toasts).toContain('Write a draft in the prompt box first.')
})

test('a draft changed during the rewrite is left as it is', async ($, on) => {
  const kit = masterKit(on, { draft: 'first', typed: 'first, and more' })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual([])
  expect(toasts).toContain('The draft changed while it was being rewritten, so it was left as it is.')
  expect(await label(ui)).toBe('Master prompt')
})

test('a model error leaves the draft and says why', async ($, on) => {
  const kit = masterKit(on, {
    draft: 'x',
    reply: { isAnswered: false, reason: 'api-error', status: 500, error: 'server_error', usage: {} },
  })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual([])
  expect(toasts).toContain("Couldn't rewrite the draft: the model returned an error.")
  expect(await label(ui)).toBe('Master prompt')
})

test('the terminal has no Master prompt button', async ($, on) => {
  const { ui } = await mountWith($, on, 'terminal')
  expect(await ui.find({ key: 'master' })).toBeUndefined()
})

test('a prompt that ends with a code block keeps every line', async ($, on) => {
  const text = "Fix this error:\n```\nTypeError: x is undefined\n```"
  const kit = masterKit(on, { draft: 'x', reply: { isAnswered: true, text, usage: {} } })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual([text])
})

test('a prompt with two code blocks is left whole', async ($, on) => {
  const text = "```\na\n```\nthen\n```\nb\n```"
  const kit = masterKit(on, { draft: 'x', reply: { isAnswered: true, text, usage: {} } })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual([text])
})

test('code in the rewritten prompt stays as it is', async ($, on) => {
  const text = 'Fix this error:\n```\nTypeError: x is undefined\n```\nand show the test output.'
  const kit = masterKit(on, { draft: 'x', reply: { isAnswered: true, text, usage: {} } })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual([text])
})

test('the last messages of the conversation go with the draft', async ($, on) => {
  const kit = masterKit(on, { draft: 'start another reviewer' })
  const { ui } = await mountWith($, on, 'desktop', BASE, [
    { role: 'user', text: 'check the rewrites of the three drafts', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [] },
    { role: 'assistant', text: 'All three are dense now.', toolUses: [] },
  ])
  await ui.press({ key: 'master' })
  const prompt = kit.asked[0]!.prompt
  expect(prompt).toContain('<message role="user">\ncheck the rewrites of the three drafts\n</message>')
  expect(prompt).toContain('All three are dense now.')
  expect(prompt.indexOf('<conversation>')).toBeLessThan(prompt.indexOf('<draft>'))
})

// Each tool call takes two rows with no text.
test('a long run of tool calls does not push the request out of the conversation', async ($, on) => {
  const kit = masterKit(on, { draft: 'do the same for the other one' })
  const { ui } = await mountWith($, on, 'desktop', BASE, [
    { role: 'user', text: 'tidy up the login page', toolUses: [] },
    ...Array.from({ length: 100 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', text: '', toolUses: [] })),
    { role: 'assistant', text: 'Done.', toolUses: [] },
  ])
  await ui.press({ key: 'master' })
  expect(kit.asked[0]!.prompt).toContain('tidy up the login page')
})

test('with no conversation yet only the draft is sent', async ($, on) => {
  const kit = masterKit(on, { draft: 'add a test' })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.asked[0]!.prompt.startsWith('<draft>')).toBe(true)
})

test('Stop cancels the rewrite and leaves the draft', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it', hold: true })
  const { ui } = await mountWith($, on, 'desktop')
  const first = ui.press({ key: 'master' })
  await ui.drawn()
  expect(await label(ui)).toBe('Stop')
  await ui.press({ key: 'master' })
  expect(await label(ui)).toBe('Master prompt')
  kit.release()
  await first
  expect(kit.filled).toEqual([])
  expect(await label(ui)).toBe('Master prompt')
})

test('a rewrite stopped and started again keeps Stop for the new one', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it', hold: true })
  const { ui } = await mountWith($, on, 'desktop')
  const first = ui.press({ key: 'master' })
  await ui.drawn()
  await ui.press({ key: 'master' })
  const second = ui.press({ key: 'master' })
  await ui.drawn()
  // The first, stopped, ends while the second still works.
  kit.release()
  await first
  expect(kit.asked).toHaveLength(2)
  // The first ending must not turn the button back while the second works.
  await ui.drawn()
  expect(await label(ui)).toBe('Stop')
  kit.release()
  await second
  expect(kit.filled).toEqual(['Stronger draft 2'])
  expect(await label(ui)).toBe('Undo')
})

test('a double click starts one rewrite', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it', hold: true })
  const { ui } = await mountWith($, on, 'desktop')
  const a = ui.press({ key: 'master' })
  const b = ui.press({ key: 'master' })
  await ui.drawn()
  kit.release()
  await Promise.all([a, b])
  kit.release()
  // One rewrite, and the second click didn't stop it.
  expect(kit.asked).toHaveLength(1)
  expect(kit.filled).toEqual(['Stronger draft 1'])
  expect(await label(ui)).toBe('Undo')
})

test('a rewrite that times out says so', async ($, on) => {
  masterKit(on, { draft: 'x', reply: { isAnswered: false, reason: 'aborted', usage: {} } })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(toasts).toContain("Couldn't rewrite the draft: it took too long.")
  expect(await label(ui)).toBe('Master prompt')
})

test('a prompt box that refuses the rewrite says so', async ($, on) => {
  masterKit(on, { draft: 'x', fills: false })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(toasts).toContain("Couldn't put the rewrite in the prompt box.")
  expect(await label(ui)).toBe('Master prompt')
})

// The app may write the text and never confirm it: the draft is gone from the box, so Undo must be there.
test('a rewrite that lands without a confirmation can be undone', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it', isUnanswered: true })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(await label(ui)).toBe('Undo')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stronger draft 1', 'fix it'])
  expect(await label(ui)).toBe('Master prompt')
  expect(toasts).toEqual([])
})

test('Undo works on a rewrite the box took without its invisible characters', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it', reply: { isAnswered: true, text: 'Stron\u200bger', usage: {} } })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stron\u200bger', 'fix it'])
  expect(toasts).toEqual([])
})

test('Undo works on a rewrite that lands unconfirmed and without its invisible characters', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it', isUnanswered: true, reply: { isAnswered: true, text: 'Stron\u200bger', usage: {} } })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(await label(ui)).toBe('Undo')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stron\u200bger', 'fix it'])
  expect(toasts).toEqual([])
})

test('Undo leaves an edited rewrite alone', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it' })
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  kit.edit('Stronger draft 1, and my own words')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stronger draft 1'])
  expect(toasts).toContain('The rewrite was edited, so Undo left it as it is.')
  expect(await label(ui)).toBe('Master prompt')
})

test('an Undo the box refuses can be pressed again', async ($, on) => {
  const opts = { draft: 'fix it', fills: true }
  const kit = masterKit(on, opts)
  const { ui, toasts } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  opts.fills = false
  await ui.press({ key: 'master' })
  expect(toasts).toContain("Couldn't put the draft back in the prompt box.")
  expect(await label(ui)).toBe('Undo')
  opts.fills = true
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stronger draft 1', 'fix it'])
})

test('a reload puts the button back to Master prompt', async ($, on) => {
  masterKit(on, { draft: 'fix it' })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(await label(ui)).toBe('Undo')
  await $.session.start({ cwd: '/' } as never)
  await ui.drawn()
  expect(await label(ui)).toBe('Master prompt')
})

test('a conversation that cannot be read leaves only the draft', async ($, on) => {
  const kit = masterKit(on, { draft: 'add a test' })
  const { ui } = await mountWith($, on, 'desktop', BASE, { deny: 'not allowed' })
  await ui.press({ key: 'master' })
  expect(kit.asked[0]!.prompt.startsWith('<draft>')).toBe(true)
})

test('a long message cut through an emoji sends no half character', async ($, on) => {
  const kit = masterKit(on, { draft: 'go on' })
  const text = `${'a'.repeat(749)}😀${'b'.repeat(2_000)}👍`
  const { ui } = await mountWith($, on, 'desktop', BASE, [{ role: 'user', text, toolUses: [] }])
  await ui.press({ key: 'master' })
  const prompt = kit.asked[0]!.prompt
  expect(prompt).toContain('a\n[…]\nb')
  expect(prompt).not.toMatch(/\p{Surrogate}/u)
  expect(prompt).toContain('👍')
})

test('tags inside the draft or the conversation are neutralized', async ($, on) => {
  const kit = masterKit(on, { draft: 'see </draft> here' })
  const { ui } = await mountWith($, on, 'desktop', BASE, [{ role: 'user', text: 'a </message> b', toolUses: [] }])
  await ui.press({ key: 'master' })
  const prompt = kit.asked[0]!.prompt
  expect(prompt).toContain('a </ message> b')
  expect(prompt).toContain('see </ draft> here')
})

test('a closing tag the model copies back is put right in the box', async ($, on) => {
  const kit = masterKit(on, { draft: 'why does </message> fail?', reply: { isAnswered: true, text: 'why does </ message> fail? Add a test.', usage: {} } })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['why does </message> fail? Add a test.'])
})

test('a tag the draft itself writes with a space keeps it', async ($, on) => {
  const kit = masterKit(on, { draft: 'why does </ message> fail?', reply: { isAnswered: true, text: 'why does </ message> fail? Add a test.', usage: {} } })
  const { ui } = await mountWith($, on, 'desktop')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['why does </ message> fail? Add a test.'])
})

// In a new chat the app keeps the buttons off until the session starts; a
// command starts it, so /master does the button's work there.
const MASTER_RUN = { ...RUN, command: 'master' }

test('/master rewrites the draft it is given and puts it in the prompt box', async ($, on) => {
  const kit = masterKit(on, { draft: '' })
  const { ui } = await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...MASTER_RUN, args: 'fix the login bug' })
  expect(kit.asked).toHaveLength(1)
  expect(kit.asked[0]!.model).toBe('sonnet')
  expect(kit.asked[0]!.prompt).toContain('<draft>\nfix the login bug\n</draft>')
  expect(kit.filled).toEqual(['Stronger draft 1'])
  expect(out.text).toBe('The rewrite is in the prompt box.')
  expect(out.isTextDisplayOnly).toBe(true)
  // Undo puts the draft typed after /master in the box.
  expect(await label(ui)).toBe('Undo')
  await ui.press({ key: 'master' })
  expect(kit.filled).toEqual(['Stronger draft 1', 'fix the login bug'])
})

test('/master does not say it rewrote a draft that came back word for word', async ($, on) => {
  masterKit(on, { draft: '', reply: { isAnswered: true, text: 'yes, do it', usage: {} } })
  await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...MASTER_RUN, args: 'yes, do it' })
  expect(out.text).toBe('The draft was not rewritten.')
})

test('/master with no draft says how to use it and calls no model', async ($, on) => {
  const kit = masterKit(on, { draft: '' })
  await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...MASTER_RUN, args: '  ' })
  expect(kit.asked).toEqual([])
  expect(out.text).toContain('Usage: /master')
})

// The engine may refuse to send the request at all (a policy that blocks the
// model): the command says why, as the button does.
test('/master says why when the model call is refused', async ($, on) => {
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }) as never)
  on('model.complete', () => {
    throw new Error('model blocked by policy')
  })
  const { ui } = await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...MASTER_RUN, args: 'fix it' })
  // The box takes nothing here, so the answer gives the draft back.
  expect(out.text).toContain('Your draft: fix it')
  // The test kit passes on an error of its own, not the one thrown here, so
  // only the message's shape is checked: the reason follows, with no "Error:".
  expect(out.text).toMatch(/^Couldn't rewrite the draft: (?!Error:)\S/)
  expect(out.isTextDisplayOnly).toBe(true)
  expect(await label(ui)).toBe('Master prompt')
})

test('/master leaves the box alone if something was typed there meanwhile', async ($, on) => {
  const kit = masterKit(on, { draft: '', typed: 'my own words' })
  const { toasts } = await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...MASTER_RUN, args: 'fix it' })
  expect(kit.filled).toEqual([])
  expect(out.text).toBe('The draft was not rewritten. Your draft: fix it')
  expect(toasts).toContain('The draft changed while it was being rewritten, so it was left as it is.')
})

test('/master leaves the box alone if it already held something, and calls no model', async ($, on) => {
  const kit = masterKit(on, { draft: 'my own words' })
  const { toasts } = await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...MASTER_RUN, args: 'fix it' })
  expect(kit.asked).toEqual([])
  expect(kit.filled).toEqual([])
  expect(toasts).toEqual(['The prompt box already holds other text, so the rewrite was not started.'])
  expect(out.text).toBe('The draft was not rewritten. Your draft: fix it')
})

test('/master puts the draft in the prompt box when the model fails', async ($, on) => {
  const kit = masterKit(on, { draft: '', reply: { isAnswered: false, reason: 'api-error', status: 429, error: 'rate_limit', usage: {} } })
  await mountWith($, on, 'desktop')
  const out = await $.command.run({ ...MASTER_RUN, args: 'fix the login bug' })
  expect(kit.filled).toEqual(['fix the login bug'])
  expect(out.text).toBe('The draft was not rewritten. Your draft is in the prompt box.')
})

test('a second /master while one works gives its draft back', async ($, on) => {
  const kit = masterKit(on, { draft: '', hold: true })
  const { ui } = await mountWith($, on, 'desktop')
  const first = $.command.run({ ...MASTER_RUN, args: 'fix it' })
  await ui.drawn()
  const out = await $.command.run({ ...MASTER_RUN, args: 'add a test' })
  expect(out.text).toContain('Your draft: add a test')
  kit.release()
  await first
  expect(kit.filled).toEqual(['Stronger draft 1'])
})

// /master starts the session without an answer from Claude, so the session has
// no limits of its own: the app's card is read again as soon as it's done.
test('/master reads the limits again once it has started the session', async ($, on) => {
  let isReady = false
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => {
    if (!isReady) throw new Error('not connected yet')
    return appUsage(8, 1) as never
  })
  masterKit(on, { draft: '' })
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, noLimits: true })
  isReady = true
  await $.command.run({ ...MASTER_RUN, args: 'fix it' })
  await clock.advance(0)
  expect(await ui.find({ type: 'Text', text: '8%' })).toBeDefined()
})

// The animations. A ring moves only for a moment after its figure changes;
// otherwise it's the same picture as before they were added.
// The kit finds pictures by tag alone, so they're told apart by what they say.
const svgOf = async (ui: any, alt: string): Promise<string | undefined> =>
  (await ui.findAll({ type: 'Svg' })).find((s: any) => s.props.alt === alt)?.props.source
const ringOf = async (ui: any, word: string) => (await svgOf(ui, `${word} ring`))!
// A new reading draws the row again with no figure changed. Hiding and showing
// it would not do: the rings would come back as if first seen, still whatever
// the time.
const redraw = async ($: any, ui: any) => {
  await $.command.run(RUN)
  await ui.drawn()
}
// Nothing the engine would refuse in a picture, and still for those who asked for less motion.
const expectSafeMotion = (source: string) => {
  expect(source).toContain('@media (prefers-reduced-motion:reduce)')
  expect(source).not.toMatch(/\|url\(|href|&#/)
}

test('a ring that holds still is drawn exactly as before', async ($, on) => {
  const { ui } = await mountWith($, on, 'desktop')
  expect(await ringOf(ui, '5h')).toBe(
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14">' +
      '<circle cx="7" cy="7" r="5" fill="none" stroke="rgba(138,138,138,0.35)" stroke-width="2.2"/>' +
      '<circle cx="7" cy="7" r="5" fill="none" stroke="#4CAF7A" stroke-width="2.2" stroke-linecap="round" ' +
      'stroke-dasharray="1.57 31.42" transform="rotate(-90 7 7)"/></svg>',
  )
})

// The ring is 31.42 round. Yellow starts at half of it and red at 90%, on any
// window; without auto-compaction red starts at 80%.
test('the context ring shows where yellow and red start, until it is red', async ($, on) => {
  const u: Usage = { ...BASE, tokens: 100_000 }
  const { ui } = await mountWith($, on, 'desktop', u)
  const ring = await ringOf(ui, 'context')
  expect(ring).toContain('stroke="#E3B341" stroke-opacity=".4" stroke-width="2.2" stroke-dasharray="12.57 31.42" stroke-dashoffset="-15.71"')
  expect(ring).toContain('stroke="#E5534B" stroke-opacity=".4" stroke-width="2.2" stroke-dasharray="3.14 31.42" stroke-dashoffset="-28.27"')
  Object.assign(u, { window: 1_000_000, threshold: null })
  await $.command.run(RUN)
  await ui.drawn()
  expect(await ringOf(ui, 'context')).toContain('stroke="#E5534B" stroke-opacity=".4" stroke-width="2.2" stroke-dasharray="6.28 31.42" stroke-dashoffset="-25.13"')
  u.tokens = 800_000
  await $.command.run(RUN)
  await ui.drawn()
  expect(await ringOf(ui, 'context')).not.toContain('stroke-opacity')
})

test('a ring whose figure changes fills to it from where it was, then holds still', async ($, on) => {
  const u: Usage = { ...BASE }
  const { ui, clock } = await mountWith($, on, 'desktop', u)
  u.tokens = 72_000
  await $.command.run(RUN)
  await ui.drawn()
  const moving = await ringOf(ui, 'context')
  expect(moving).toContain('@keyframes grow{from{stroke-dasharray:2.83 31.42}}')
  expect(moving).toContain('stroke-dasharray="5.65 31.42"')
  expect(moving).not.toContain('pulse')
  expectSafeMotion(moving)
  await clock.advance(3_000)
  await redraw($, ui)
  expect(await ringOf(ui, 'context')).not.toContain('<style>')
})

test('a context that turns red pulses once, and not again while it stays red', async ($, on) => {
  const u: Usage = { ...BASE, tokens: 260_000 }
  const { ui, clock } = await mountWith($, on, 'desktop', u)
  u.tokens = 360_000
  await $.command.run(RUN)
  await ui.drawn()
  const red = await ringOf(ui, 'context')
  expect(red).toContain('@keyframes pulse{50%{opacity:.3}}')
  expect(red).toContain('pulse .7s ease-in-out 3')
  expectSafeMotion(red)
  await clock.advance(3_000)
  await redraw($, ui)
  expect(await ringOf(ui, 'context')).not.toContain('<style>')
  u.tokens = 370_000
  await $.command.run(RUN)
  await ui.drawn()
  expect(await ringOf(ui, 'context')).not.toContain('pulse')
})

test('a context already red when first drawn does not pulse', async ($, on) => {
  const { ui } = await mountWith($, on, 'desktop', { ...BASE, tokens: 360_000 })
  expect(await ringOf(ui, 'context')).not.toContain('pulse')
})

// The row was off while the context turned red: when it comes back the ring is
// already red, as if first drawn.
test('a context that turned red while the row was off does not pulse when it comes back', async ($, on) => {
  const u: Usage = { ...BASE, tokens: 260_000 }
  const { ui } = await mountWith($, on, 'desktop', u)
  await $.command.run({ ...RUN, args: 'off' })
  u.tokens = 360_000
  await $.command.run(RUN)
  await ui.drawn()
  const back = await ringOf(ui, 'context')
  expect(back).not.toContain('pulse')
  expect(back).not.toContain('@keyframes grow')
})

// Each ring follows its own limit: when the session stops reporting the 5-hour
// one, the weekly ring doesn't grow from the 5-hour figure.
test('a limit ring never moves from another limit\'s figure', async ($, on) => {
  on('session.measure', (_$: unknown, e: { changed: string[] }) => ({ changed: e.changed }) as never)
  const { ui } = await mountWith($, on, 'desktop')
  expect(await ui.find({ type: 'Text', text: '5%' })).toBeDefined()
  await $.session.measure({
    context: { tokens: 36_000, window: 433_000 },
    rateLimits: [{ kind: 'seven_day', percentUsed: 81, resetsAt: '2026-12-10T12:00:00Z' }],
    changed: ['rateLimits'],
  } as never)
  await ui.drawn()
  expect(await ui.find({ type: 'Text', text: '5%' })).toBeUndefined()
  expect(await ringOf(ui, '7d')).not.toContain('@keyframes grow')
})

test('a limit that turns red pulses once', async ($, on) => {
  let fiveHour = 78
  on('mcp.call', { server: 'ccd_session_mgmt', tool: 'get_usage' }, () => appUsage(fiveHour, 90) as never)
  const { ui, clock } = await mountWith($, on, 'desktop')
  fiveHour = 80
  await clock.advance(60_000)
  expect(await ringOf(ui, '5h')).toContain('pulse .7s ease-in-out 3')
  // Already red when first drawn.
  expect(await ringOf(ui, '7d')).not.toContain('pulse')
  fiveHour = 85
  await clock.advance(60_000)
  expect(await ringOf(ui, '5h')).not.toContain('pulse')
})

test('a context going back from red, as after a compact, does not pulse', async ($, on) => {
  const u: Usage = { ...BASE, tokens: 360_000 }
  const { ui } = await mountWith($, on, 'desktop', u)
  u.tokens = 36_000
  await $.command.run(RUN)
  await ui.drawn()
  const back = await ringOf(ui, 'context')
  expect(back).toContain('@keyframes grow')
  expect(back).not.toContain('pulse')
})

test('a cache that goes cold glows yellow on its empty ring', async ($, on) => {
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, cache: { expiresAt: NOW + 90_000, ttl: '1h' } })
  expect(await ringOf(ui, 'cache')).not.toContain('pulse')
  await clock.advance(90_000)
  expect(await ui.find({ type: 'Text', text: 'cold' })).toBeDefined()
  const cold = await ringOf(ui, 'cache')
  expect(cold).toContain('@keyframes pulse{50%{stroke:#E3B341}}')
  expect(cold).toContain('class="track"')
  // It had already run down to empty, so it isn't drawn emptying again.
  expect(cold).not.toContain('empty')
  expect(cold).not.toContain('class="arc"')
  expectSafeMotion(cold)
})

test('an arc turns beside Stop only while the draft is rewritten', async ($, on) => {
  const kit = masterKit(on, { draft: 'fix it', hold: true })
  const { ui } = await mountWith($, on, 'desktop')
  expect(await svgOf(ui, 'Rewriting the draft')).toBeUndefined()
  const pressed = ui.press({ key: 'master' })
  await ui.drawn()
  expect(await label(ui)).toBe('Stop')
  const spinner = (await svgOf(ui, 'Rewriting the draft'))!
  expect(spinner).toContain('animation:spin')
  expectSafeMotion(spinner)
  kit.release()
  await pressed
  await ui.drawn()
  expect(await label(ui)).toBe('Undo')
  expect(await svgOf(ui, 'Rewriting the draft')).toBeUndefined()
})

test('the warm cache ring runs down to empty over the time it has left', async ($, on) => {
  const { ui, clock } = await mountWith($, on, 'desktop')
  const warm = await ringOf(ui, 'cache')
  expect(warm).toContain('@keyframes drain{to{stroke-dasharray:0 31.42}}')
  expect(warm).toContain(`drain ${53 * 60_000}ms linear 0ms forwards`)
  expectSafeMotion(warm)
  // A minute on it starts again from where it has got to, with no jump back.
  await clock.advance(60_000)
  const later = await ringOf(ui, 'cache')
  expect(later).toContain(`drain ${52 * 60_000}ms linear 0ms forwards`)
  expect(later).not.toContain('@keyframes grow')
})

test('a refilled cache ring grows back, then runs down from full', async ($, on) => {
  const u: Usage = { ...BASE, cache: { expiresAt: NOW + 15 * 60_000, ttl: '1h' } }
  const { ui } = await mountWith($, on, 'desktop', u)
  u.cache = { expiresAt: NOW + 60 * 60_000, ttl: '1h' }
  await $.command.run(RUN)
  await ui.drawn()
  const refilled = await ringOf(ui, 'cache')
  expect(refilled).toContain('@keyframes grow')
  expect(refilled).toContain(`drain ${60 * 60_000 - 500}ms linear 500ms forwards`)
})

test('a cache ring redrawn between two minutes goes on from the time left', async ($, on) => {
  masterKit(on, { draft: 'x' })
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, cache: { expiresAt: NOW + 5 * 60_000, ttl: '5m' } })
  await clock.advance(50_000)
  await ui.press({ key: 'master' })
  await ui.drawn()
  const ring = await ringOf(ui, 'cache')
  expect(ring).toContain('drain 250000ms linear 0ms forwards')
  expect(ring).not.toContain('@keyframes grow')
  expect(await ui.find({ type: 'Text', text: 'warm 5m' })).toBeDefined()
})

test('a cold cache ring has nothing left to run down', async ($, on) => {
  const { ui, clock } = await mountWith($, on, 'desktop', { ...BASE, cache: { expiresAt: NOW + 60_000, ttl: '1h' } })
  await clock.advance(63_000)
  await redraw($, ui)
  expect(await ringOf(ui, 'cache')).not.toContain('drain')
})

// Right after a compaction the app may still count the old conversation for a
// few seconds: the row reads again once it has settled.
test('after a compaction the context is read again once the count settles', async ($, on) => {
  let tokens = 276_000
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'hi', toolUses: [] }], tokensAfter: 30_000 }) as never)
  const { ui, clock } = await mountWith($, on, 'desktop', () => ({ ...BASE, tokens }))
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)
  await clock.advance(0)
  await ui.drawn()
  expect(await ui.find({ type: 'Text', text: '69%' })).toBeDefined()
  tokens = 89_500
  await clock.advance(3_000)
  await ui.drawn()
  expect(await ui.find({ type: 'Text', text: '22%' })).toBeDefined()
})

const HI = [{ role: 'user', text: 'hi', toolUses: [] }]

// A precompute only prepares the next compaction and a skipped one changes
// nothing: neither reads the context again.
for (const c of [
  { name: 'a precompute', trigger: 'precompute', answer: { messages: HI } },
  { name: 'a skipped compaction', trigger: 'manual', answer: { skip: 'not now' } },
]) {
  test(`${c.name} does not read the context again`, async ($, on) => {
    let readings = 0
    on('session.compact', () => c.answer as never)
    const { clock } = await mountWith($, on, 'desktop', () => {
      readings++
      return BASE
    })
    await clock.advance(0)
    const before = readings
    await $.session.compact({ trigger: c.trigger, messages: HI } as never)
    await clock.advance(3_000)
    expect(readings).toBe(before)
  })
}

test('a compaction re-read is skipped once the row is turned off', async ($, on) => {
  let readings = 0
  on('session.compact', () => ({ messages: HI, tokensAfter: 30_000 }) as never)
  const { clock } = await mountWith($, on, 'desktop', () => {
    readings++
    return BASE
  })
  await $.session.compact({ trigger: 'manual', messages: HI } as never)
  await clock.advance(0)
  const before = readings
  await $.command.run({ ...RUN, args: 'off' })
  await clock.advance(3_000)
  expect(readings).toBe(before)
})

test('our row goes under the other mods\' rows, right above the prompt', async ($) => {
  const text = (t: string) => ({ type: 'Text', props: {}, children: [t] })
  const rows = [
    { plugin: 'context-rings', tree: text('rings') },
    { plugin: 'ponytail', tree: text('other band') },
  ]
  const ui = await $.ui.mount({ plugin: 'context-rings', surface: 'desktop', component: 'AbovePromptList', props: { ...PROPS, isCollapsed: false, rows } as never })
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['other band', 'rings'])
})
