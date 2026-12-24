import { atom, read, update } from 'claude-code'
import type { EngineInterface, Timer } from 'claude-code'

import type { Master } from '../types'
import { errorText, fillBox } from './util'

const master = atom({ plugin: 'context-rings', key: 'master' } as const, 'idle' as Master)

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
// How many rows are searched for them: each tool call takes two rows with no text.
const CONTEXT_ROWS = 400

// Long messages keep their start and end, where requests and conclusions usually are.
// A cut through an emoji leaves half a character, which is dropped.
const clip = (text: string, max: number) =>
  (text.length <= max ? text : `${text.slice(0, max / 2)}\n[…]\n${text.slice(-max / 2)}`).replace(/\p{Surrogate}/gu, '')

// The conversation's last messages, as text, for the rewrite; empty when there
// are none or they can't be read. Tool calls and their results are left out.
async function recentConversation($: EngineInterface) {
  try {
    const rows = await $.session.messages({ last: CONTEXT_ROWS })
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
// The draft as it was before the rewrite, and the rewrite as the box holds it, for Undo.
let masterDraft = ''
let masterRewrite = ''
let undoTimer: Timer | undefined

export async function setMaster($: EngineInterface, value: Master) {
  undoTimer?.cancel()
  undoTimer = undefined
  await update($, master, () => value)
}

// The model may still wrap its whole answer in one code fence; the box gets
// the text inside. Anything else is left as it is, so code that belongs to the
// prompt (an error copied from the draft, say) is never cut; nor is a fence the
// draft itself opens with.
const unfence = (text: string, draft: string) => {
  const t = text.trim()
  const m = draft.trim().startsWith('```') ? null : /^```[^\n]*\n([\s\S]*?)\n```$/.exec(t)
  return m && !m[1]!.includes('```') ? m[1]!.trim() : t
}

// Text sent between the tags below can't close them early.
const untag = (text: string) => text.replace(/<\/(message|conversation|draft)>/gi, '</ $1>')
// Puts right the tags the model copied from the draft as it was sent; where
// the draft had none to change, a space in one is the person's own.
const retag = (text: string, draft: string) => (untag(draft) === draft ? text : text.replace(/<\/ (message|conversation|draft)>/gi, '</$1>'))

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
async function rewriteDraft($: EngineInterface, given?: string, isAmbitious = false) {
  const stop = new AbortController()
  masterStop = stop
  // False once Stop was pressed or another rewrite took the button over.
  const owns = () => masterStop === stop && !stop.signal.aborted
  try {
    await setMaster($, 'working')
    const before = (await $.prompt.read()).text
    // /master leaves the box empty: anything in it is the person's own, and stays.
    if (given !== undefined && before.trim() !== '') {
      if (owns()) $.ui.toast('The prompt box already holds other text, so the rewrite was not started.')
      return
    }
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
    const text = r.isAnswered ? retag(unfence(r.text, draft), draft) : ''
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
    const filled = await fillBox($, text)
    if (filled === undefined) {
      $.ui.toast("Couldn't put the rewrite in the prompt box.")
      return
    }
    // Back word for word: the box looks untouched, so say why; there's nothing to undo.
    if (text === draft.trim()) {
      $.ui.toast('This draft is already clear, so it stays as it is.')
      return
    }
    masterDraft = draft
    masterRewrite = filled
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
async function undoRewrite($: EngineInterface) {
  await setMaster($, 'idle')
  if ((await $.prompt.read()).text !== masterRewrite) {
    $.ui.toast('The rewrite was edited, so Undo left it as it is.')
    return
  }
  if ((await fillBox($, masterDraft)) === undefined) {
    // Undo stays, to be pressed again: the draft is nowhere else.
    await setMaster($, 'undo')
    $.ui.toast("Couldn't put the draft back in the prompt box.")
  }
}

export async function pressMaster($: EngineInterface, isAmbitious = false) {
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
async function giveBack($: EngineInterface, draft: string) {
  try {
    const box = (await $.prompt.read()).text
    if (box.trim() === draft) return ''
    if (box === '' && (await fillBox($, draft)) !== undefined) return ' Your draft is in the prompt box.'
  } catch {
    // No box to put it in.
  }
  return ` Your draft: ${draft}`
}

// The work of /master: rewrites the draft it's given and returns what the command answers.
export async function runMaster($: EngineInterface, draft: string) {
  try {
    return (await rewriteDraft($, draft)) ? 'The rewrite is in the prompt box.' : `The draft was not rewritten.${await giveBack($, draft)}`
  } catch (err) {
    // The engine refused to send the request (a policy that blocks the model).
    return `Couldn't rewrite the draft: ${errorText(err)}.${await giveBack($, draft)}`
  }
}

export const isRewriting = () => masterStop !== undefined

// Once the rewrite is sent there's nothing left to undo. Other messages come
// in too (a background task's end, say): those leave the rewrite in the box.
// `text` is the message just sent.
export async function endUndoOnSend($: EngineInterface, text: string) {
  if ((await read($, master)) !== 'undo') return
  const isSent = text.trim() === masterRewrite.trim() || (await $.prompt.read()).text !== masterRewrite
  if (isSent) await setMaster($, 'idle')
}
