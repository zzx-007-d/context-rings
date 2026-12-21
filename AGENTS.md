# context-rings

A Claude Code mod: a row of rings and buttons above the prompt. `README.md` describes what each figure and button does; update it when that behavior changes.

## Where things are

- `hooks/register.tsx`: the whole mod. `types/index.d.ts` declares its shared state. In file order, with names to search for:
  - Colors and ring drawing: `contextTone`, `limitTone`, `ringSvg`, `motionOf`.
  - Reading and updating the figures: `setLimits`, `setCache`, `readAppLimits` (the desktop app's usage card), `refresh`, `tick`.
  - Tasks button: `toggleTasks`.
  - Compact button: `COMPACT_INSTRUCTIONS`, `runCompact`.
  - Master prompt button: `MASTER_SYSTEM`, `recentConversation`, `rewriteDraft`, `undoRewrite`, `pressMaster`.
  - `register`, at the end: the event handlers, the two commands and the row itself (`AbovePrompt`).
- `tests/rings.test.tsx`: all the tests. The test kit can't simulate `/clear`, so check that by hand.
- `eval/`: measures the Master prompt rewrites by calling real models. `eval/mod/` is a separate helper mod that only the evaluation loads.

## Checks

Run all three from the repository root after a code change:

```shell
claude plugin validate .
claude plugin test .
tsc -p .
```

`tsc` needs `.claude-plugin/types/`, which git ignores. If it reports `TS5083: Cannot read file`, that folder is missing: ask the user to run `claude --plugin-dir .` here once, as only an interactive session writes it (`claude -p` doesn't). Until then, report the type check as not run and leave `tsconfig.json` and the code as they are.

`.githooks/pre-push` runs the same checks before every push and stops it if one fails. Each clone turns it on once with `git config core.hooksPath .githooks`. If it stops a push, fix the cause; don't skip it with `--no-verify`.

## Changing Master prompt

Read `eval/README.md` (in Italian) before changing `MASTER_SYSTEM`, `MASTER_MODEL` or the model call in `hooks/register.tsx`: such a change needs a new evaluation.

- Ask the user before starting an evaluation. With every draft and the default config it makes 705 rewrites, plus about as many checks and as many comparisons, all counted in their plan's limits. `EVAL_ONLY` limits it to a few drafts.
- To compare new instructions with the old ones, run it before committing: `eval/config-prompt.json` takes the old ones from the last commit.
- `eval/master-eval.mjs` holds a copy of the code that puts the conversation and draft together. Change both together.

## Private files

`eval/data/` (messages from real conversations) and `docs/` (personal notes) stay out of git, and a clone doesn't have them. Keep their contents out of tracked files, commits and pull requests.

## Decisions to keep

Raise it with the user before reversing one of these:

- **Compact ✎ sends fixed instructions and asks no other model.** The session's own model has read the whole conversation; another would see only the last messages and use more of the limits.
- **Master prompt uses Sonnet at effort `high`.** In the evaluation, `medium` padded drafts more often, `xhigh` was too slow, and Haiku lost most comparisons.
- **The rewrite's word limit is only in the instructions.** Counting words in code and asking again would double the time and cost.
- **Master prompt adds ambition only when asked**, by the draft or by ★. It sets how good the result must be, not a list of features: Sonnet can't see the project and would invent requirements.
