// The Compact button and its ✎ half.
import { atom, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { errorText } from './util'

// A /compact one of the buttons ran hasn't ended yet.
const isCompacting = atom({ plugin: 'context-rings', key: 'isCompacting' } as const, false)

// Set when a /compact really compacts the conversation, so a /compact the buttons ran
// can tell whether it did anything.
let isCompacted = false

export const noteCompacted = () => {
  isCompacted = true
}

// What the ✎ half tells /compact to keep when the prompt box is empty. The
// session's own model writes the summary and has read the whole conversation,
// so it only needs to know what matters; no other model is asked.
const COMPACT_INSTRUCTIONS =
  "Keep: the current goal and where things stand; the files and paths touched, with what isn't committed yet; " +
  'the decisions made and why, including the approaches ruled out and the reason; test numbers and results; ' +
  'the errors still open, with their exact message; what is left to do. If a task has just been finished, keep ' +
  "its result and where it is, not the steps that led there. Write the summary in the conversation's language."

// The run that holds the button: one left over from before a reset must not free a newer one's.
let compactRun: symbol | undefined

// Runs /compact as if it were typed, so it works where the session is driven
// by an app (the desktop app is an SDK session, where `$.session.compact()` is
// refused). While Claude is working it waits for the turn to end, as a typed
// /compact does. Bare, as the button's wide half runs it, it leaves the prompt
// box alone. With `withInstructions` (the small ✎ half), text in the box
// becomes the instructions in place of the fixed ones and leaves the box; a
// refused compact puts it back, before anything typed meanwhile. One runs at a
// time: a second press would compact the summary again.
export async function compact($: EngineInterface, withInstructions = false) {
  if (compactRun) return
  const run = Symbol()
  compactRun = run
  try {
    await update($, isCompacting, () => true)
    await runCompact($, withInstructions)
  } finally {
    if (compactRun === run) await resetCompact($)
  }
}

// A /compact still waiting when the conversation is swapped belonged to the old one.
export async function resetCompact($: EngineInterface) {
  compactRun = undefined
  await update($, isCompacting, () => false)
}

async function runCompact($: EngineInterface, withInstructions: boolean) {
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
