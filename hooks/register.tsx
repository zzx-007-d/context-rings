// The mod's entry: the events it listens to, its two commands and the row.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { noteCompacted, resetCompact } from './compact'
import { endUndoOnSend, isRewriting, runMaster, setMaster } from './master'
import { shown } from './rings'
import { drawRow } from './row'
import { forgetConversation, queueRefresh, refresh, refreshAfterCompact, refreshNow, retryAppLimits, setNow, startUsage, takeMeasure } from './usage'

const isShown = atom({ plugin: 'context-rings', key: 'isShown' } as const, true)
// Persisted across sessions, so the row stays hidden once turned off.
const SHOWN_KEY = 'isShown'

async function setShown($: EngineInterface, value: boolean) {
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
    await setMaster($, 'idle')
    await resetCompact($)
    await startUsage($)
    return result
  })

  // /clear, /resume, /branch and /rewind swap the conversation: the old one's
  // figures go until the new one is read.
  on('session.load', async ($, e, next) => {
    const result = await next(e)
    if (result.id !== undefined) {
      await forgetConversation($)
      await resetCompact($)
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
    if (isRewriting()) return { text: `A rewrite is already under way. Your draft: ${draft}`, isTextDisplayOnly: true }
    const text = await runMaster($, draft)
    // The command started the session but brought no answer, so no limits of
    // the session's own: the app's card may answer now, so it's read at once.
    retryAppLimits()
    refreshNow($)
    return { text, isTextDisplayOnly: true }
  })

  on('prompt.submit', async ($, e, next) => {
    const result = await next(e)
    // A refused message wasn't sent: the draft can still be put back.
    if (result.drop === undefined) await endUndoOnSend($, e.text)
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
      // One by the engine or another mod says nothing about a /compact still waiting.
      if (e.trigger === 'manual') noteCompacted()
      refreshAfterCompact($)
    }
    return result
  })

  // The plan usage and the cache move between turns too; the engine pushes them.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    await takeMeasure($, e)
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, drawRow)

  // Our row goes last, right above the prompt, under the other mods' rows.
  on('ui.render', { component: 'AbovePromptList' }, (_$, e, next) => {
    const rows = e.props.rows
    const isOurs = (r: (typeof rows)[number]) => r.plugin === 'context-rings'
    return next({ ...e, props: { ...e.props, rows: [...rows.filter(r => !isOurs(r)), ...rows.filter(isOurs)] } })
  })
}
