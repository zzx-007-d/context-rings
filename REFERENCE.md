# Reference

How each figure and button of context-rings behaves. For an overview, see the [README](README.md).

## Figures

### Context

- The ring is full where automatic compaction runs, not at the end of the model's window. With `autoCompactWindow` at 500k it's full at 467k, and at 1M at 967k.
- With auto-compaction off, the ring is the model's whole window. It turns red at 80%, because filling the window ends in an error.
- The figure is rounded down, so it never disagrees with its color.
- The empty part of the ring is faintly yellow and red where those colors start. Once the ring is red, that part is plain grey.
- The window is read again each minute, so a `/model` switch or a settings change shows without waiting for an answer.

### 5-hour and 7-day limits

- Figures are rounded up, as the desktop app's own ring does.
- The text after each figure is the time until that limit resets: `2h 15m`, or whole days (`6d`) while a day or more is left. Where the reset time isn't known it reads `5h` or `7d`.
- When a limit resets, it reads `0%` and `5h` or `7d` until the next reading.
- Without a subscription there are no limits to show.

Where the figures come from:

- **In the desktop app**, from the app's own usage card, so they cover the whole account, including work in other sessions. The card is read as Claude works, at most every 20 seconds, and once a minute.
- **If the card can't be read**, it's tried again a minute later. Its last figures stay for up to ten minutes.
- **Elsewhere, or until the card answers**, from this session's last answer. They then change only when this session gets an answer. Any other limit the session reports, such as a spend limit, shows beside them.

### Cache

- Each message restarts the prompt cache, for an hour or for five minutes.
- The figure appears after Claude's first answer.
- It turns yellow in its last fifth, and reads `cold` as soon as it runs out.

### Motion

- When a figure changes, its ring moves to the new value within a second.
- The cache's ring runs down smoothly over the time left.
- When the context or a limit turns red, or the cache goes cold, the ring pulses three times. A ring that is already red when the row appears doesn't pulse.
- Nothing moves if the system asks for less motion. On Windows that's Settings → Accessibility → Visual effects → Animation effects.

## Master prompt

Claude Sonnet rewrites the draft, at effort `high`. It gets the draft and up to ten recent messages (text only, long ones cut), so it can tell what "this" refers to.

What the rewrite does, as its instructions ask:

- It keeps your request, your constraints and your language.
- It adds the two or three points that matter most for that draft, such as the final goal, what "done" means, or a test or measurement that proves the result.
- It adds at most about 60 words, or 120 for the ambitious version. A draft that is already specific comes back nearly as it is.
- A short reply such as "yes, do it" comes back word for word, and a message says so.
- It doesn't guess causes or fixes. What only you know becomes a placeholder, such as `[how much faster?]`.

**★** asks for the ambitious version, as writing "ambitious" in the draft does. The rewrite says how good the result must be and leaves Claude to choose how to get there.

Your draft is safe:

- **Stop** cancels the rewrite and leaves the draft as it is.
- **Undo** puts the draft back. It stays for two minutes or until you send the message, and leaves the text alone if you've edited the rewrite.
- If you keep typing during the rewrite, or the rewrite would be cut short, the draft stays as it is.
- If the model can't answer, a message says why.

`/master <draft>` does the same from the command line, and it also works in a new chat before the first message. If there's no rewrite, your draft goes in the prompt box, or in the command's answer when the box can't take it. Text already in the prompt box stays there: the rewrite doesn't start, and a message says why.

## Compact

- **Compact** does what typing `/compact` does and leaves the prompt box alone. It stands out from the other buttons while the context is red.
- **✎** tells the summary what to keep: the goal and where things stand, the files touched, the decisions and why, test results, open errors and what is left to do. The summary is asked for in the conversation's language.
- With text in the prompt box, **✎** sends that text as the instructions instead. If nothing gets compacted, the text goes back in the box; if the box can't take it, a message shows it for a minute.
- The session's own model writes the summary. No other model is asked.
- The button reads **Compacting…** until it's done, and pressing it again does nothing.
- While Claude is working, both halves wait for the turn to end.

## Tasks

- Opens the desktop app's Background tasks pane, or closes it when it's on screen.
- If the pane is open but out of sight, behind another tab or in a hidden side panel, it's brought forward.
- When Tasks was the only tab, closing it also hides the empty side panel.
- A pane in a window of its own can't be reached from the button, and a message says so.

## Commands

| Command | What it does |
|---|---|
| `/context-rings [on\|off]` | Shows or hides the row. Without an argument it switches between the two. |
| `/master <draft>` | Rewrites the draft and puts the result in the prompt box. |
