# context-rings

A compact row above Claude Code's prompt, in place of the bar of the old context-bar-slim mod. It takes one line; in a narrow window the buttons go under the figures:

```
◔ 9% context   ○ 5% 2h 15m   ◕ 81% 6d   ◕ warm 53m cache   Master prompt  Compact ✎  Tasks
```

Kept for personal use.

## What it shows

- **context**: how far the conversation is toward automatic compaction, as Claude Code reports it: the ring is full where compaction runs, so with `autoCompactWindow` at 500k it's full at 467k, and at 1M at 967k. The figure is rounded down, so it never disagrees with its color. It turns yellow at half the ring and red at 90%, whatever the window and the compaction point: they're your own settings, so the colors follow them. With auto-compaction off the ring is the model's whole window and turns red at 80%, as a full one ends in an error. The empty part of the ring is faintly yellow and red where those colors start, so you see them coming; once it's red that part is plain grey. The window is read again each minute, so a `/model` switch or a settings change shows without waiting for an answer.
- **5h** and **7d**: the share of the plan's 5-hour and 7-day limits used, rounded up as the app's own ring does. Green under 50%, yellow under 80%, red from 80%. In the desktop app they're the figures of the app's own usage card (the ring at the bottom right), for the whole account, read again as Claude works (at most every 20 seconds) and once a minute, so work in other sessions shows too. If the card can't be read, has no plan figures or lacks one of the two (in a new chat it may not answer at first) it's tried again a minute later; if it had answered before, its last figures stay for up to ten minutes meanwhile. Elsewhere, or until the card answers, they're what this session's last answer reported, and they move only when this session gets an answer; any other limit the session reports, such as a spend limit, shows beside them. They're left out off a subscription. The word after each is how long until that limit resets (`2h 15m`, or `6d` while a day or more is left, counted in whole days), moving on each minute; where the reset time isn't known it reads `5h` or `7d`. The moment a limit resets it reads `0%` and `5h` or `7d` until the next reading.
- **cache**: how long until the prompt cache expires (`warm 53m`). Each message restarts it, for an hour or five minutes. It turns yellow in its last fifth and reads `cold` the moment it runs out: your next message then sends the whole conversation uncached and uses more of your limits. It appears after Claude's first answer.

In the desktop app, VS Code and the mobile apps each figure has a small ring. The terminal can't draw them, so there the figures are text alone, with the same colors.

The rings move a little. When a figure changes, its ring fills or empties to the new value in half a second instead of jumping. The cache's ring runs down smoothly to empty over the time left. When a limit resets, its ring empties back in about a second. When the context or a limit turns red, or the cache goes cold, the ring pulses three times and then stays still. A ring already red when the row appears doesn't pulse. While the Master prompt is being rewritten, a small arc turns beside Stop. Nothing moves if the system asks for less motion (on Windows, Settings → Accessibility → Visual effects → Animation effects).

## Buttons

- **Master prompt** rewrites the draft in the prompt box into a stronger prompt and puts it back in the box, for you to read, touch up and send. Sonnet does the rewrite (effort high). It gets the draft and the conversation's last ten or so messages (text only, long ones cut), so it can tell what "this" or "another reviewer" means. It opens with your request and your constraints, then adds the two or three points that matter most for that draft: the final goal, what "done" means, an outside judge (a test, a command's output or a measurement shows the work is right, not the agent's word, and it says what counts as a pass), starting from the raw evidence, or keeping existing behaviour. It adds no extra work and no made-up reasons, at most about 60 words, and a draft that is already specific comes back nearly as it is. Its small half, **★**, rewrites the draft for the ambitious version, as writing "ambitious" in the draft (in any language) does: it says how good the result must be and leaves Claude, which sees the project, to choose how to get there (for research, it lists the questions to settle). A short reply such as "yes, do it" comes back word for word, and a message says so. It invents nothing and guesses no causes or fixes; what only you know (a preference, a pass threshold, what "that" refers to when nothing makes it clear) becomes a placeholder such as `[how much faster?]`. While Sonnet works the button reads **Stop**, which cancels the rewrite and leaves the draft as it is; after the rewrite it reads **Undo** for two minutes, or until you send the message; Undo puts the draft back (unless you've already edited the rewrite, which it then leaves alone). If you type on while it works, or the draft is so long that its rewrite would be cut short, your draft is left as it is. If the model can't answer, a message says why (a usage limit reached, a model overloaded, no connection). Each rewrite is a small model call, counted in the session's cost and the plan's limits. The terminal has no button, and in a new chat (in the desktop app `/clear` opens one too) the app shows no row at all until the first message: in both, type `/master` followed by the draft. The command puts the rewrite in the prompt box, as the button does, and in a new chat it starts the session without asking Claude anything. If there's no rewrite, your draft goes in the box, or in the command's answer when the box can't take it.
- **Compact** compacts the conversation, as typing `/compact` does, and leaves the prompt box alone. Its small half, **✎**, compacts too but tells the summary what to keep: the goal and where things stand, the files and paths touched, the decisions and why, test numbers and results, and what is left to do (for a task just finished, the result and where it is, not the steps). With text in the prompt box, **✎** sends that text as the instructions instead, and the box is emptied. If no compaction happens (a conversation too short to compact, say), the text goes back in the box, before anything you typed meanwhile; if the box can't take it, a message shows it for a minute. While the context is red, **Compact** stands out from the other buttons. It reads **Compacting…** from the press until it's done, and another press does nothing. No other model is asked: the session's own model writes the summary. Pressed while Claude is working, either waits for the turn to end, as a typed `/compact` does. The terminal has no buttons: type `/compact` there.
- **Tasks** (desktop app only) opens the Background tasks pane, and closes it when it's on screen. If the pane is open but out of sight, behind another tab or in a hidden side panel, it brings it forward. When Tasks was the only tab, closing it also hides the empty side panel. A pane popped out into a window of its own can't be reached from the button, so it says so instead.

`/context-rings` shows or hides the row; `/context-rings on` and `/context-rings off` do one or the other. The choice holds for the next sessions too.

## Install

It's installed from this folder through its own marketplace, `zzx-rings`:

```shell
claude plugin marketplace add "Y:/Projects/context-rings"
claude plugin install context-rings@zzx-rings
```

After editing a file here, type `/reload-plugins` in Claude Code.

## Checks

In this folder, `claude plugin validate .` checks the mod and `claude plugin test .` runs its tests. `tsc -p .` type-checks it once Claude Code has written `.claude-plugin/types/`, which it does when it loads the mod for development.

To run them by themselves before every push, and stop the push if one fails, type this once in each clone:

```shell
git config core.hooksPath .githooks
```
