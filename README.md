# context-rings

A row above Claude Code's prompt that shows how full the conversation is, how much of your plan's limits you've used and how long the prompt cache stays warm. Its buttons rewrite your draft into a stronger prompt, compact the conversation and open the Background tasks pane.

```
◔ 9% context   ○ 5% 2h 15m   ◕ 81% 6d   ◕ warm 53m cache   Master prompt ★  Compact ✎  Tasks
```

## Install

In a terminal session of Claude Code, type:

```
/plugin install context-rings --marketplace zzx-007-d/context-rings
```

Tested with Claude Code 2.1.352, 2.1.356 and 2.1.358. Earlier versions haven't been tried.

## What it shows

| Figure | Meaning | Yellow | Red |
|---|---|---|---|
| `9% context` | How far the conversation is toward automatic compaction | from 50% | from 90% (80% with auto-compaction off) |
| `5% 2h 15m` | Share of the 5-hour limit used, and the time until it resets | from 50% | from 80% |
| `81% 6d` | The same for the 7-day limit | from 50% | from 80% |
| `warm 53m cache` | Time until the prompt cache expires; then it reads `cold`, and your next message sends the whole conversation uncached | last fifth | – |

The limits show only with a Claude subscription. `/context-rings` shows or hides the row, and the choice holds for later sessions.

## Buttons

- **Master prompt** rewrites the draft in the prompt box and puts the result back for you to read, edit and send. **★** asks for a more ambitious version. While it works the button reads **Stop**, then **Undo** for two minutes. You can also type `/master <draft>`.
- **Compact** runs `/compact`. **✎** also tells the summary what to keep: your own instructions if the prompt box holds text, a fixed list otherwise.
- **Tasks** opens or closes the Background tasks pane.

| | Rings | Master prompt, Compact | Tasks |
|---|---|---|---|
| Desktop app | yes | yes | yes |
| VS Code, mobile apps | yes | yes | no |
| Terminal | figures as text | type `/master` or `/compact` | no |

[REFERENCE.md](REFERENCE.md) describes every figure and button in detail.

## Privacy and cost

- The mod sends nothing on its own. When you use **Master prompt**, it sends your draft and up to ten recent messages of the conversation to Claude Sonnet, through your own Claude Code session. Each rewrite counts toward your plan's limits or your bill.
- **Compact** costs what `/compact` does.
- The mod has no server and no telemetry. The only thing it saves is whether the row is shown.

## Known limits

- In the desktop app, the account-wide limits and the Tasks button rely on the app's internal tools, which an update can change. If the usage figures can't be read, the row falls back to those of the current session.
- In a new chat the desktop app shows no row until the first message. `/master` works there.
- The interface is in English. Rewrites follow the language of your draft.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
