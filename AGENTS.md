# context-rings

A Claude Code mod: a row of rings and buttons above the prompt. `README.md` is the overview for users and `REFERENCE.md` describes what each figure and button does; update them when that behavior changes, and add a line to `CHANGELOG.md`. Add or update a test for each change in behavior. Read [CONTRIBUTING.md](CONTRIBUTING.md) before setting up a clone, opening a pull request or making a release.

## Where things are

- `hooks/`: the mod.
  - `register.tsx`: the entry, with the event handlers and the two commands.
  - `row.tsx`: draws the row (`drawRow`).
  - `rings.ts`: colors, ring pictures and their motion (`contextTone`, `limitTone`, `ringSvg`, `motionOf`).
  - `usage.ts`: reads the figures and keeps them current (`setLimits`, `setCache`, `readAppLimits` for the desktop app's usage card, `refresh`, `tick`).
  - `compact.ts`: the Compact button (`COMPACT_INSTRUCTIONS`, `runCompact`).
  - `master.ts`: the Master prompt button (`MASTER_SYSTEM`, `recentConversation`, `rewriteDraft`, `undoRewrite`, `pressMaster`).
  - `desktop.ts`: calls to the desktop app's tools, and the Tasks button (`callApp`, `toggleTasks`).
  - `util.ts`: `errorText` and `fillBox` (writes in the prompt box), shared by the other files.
- `types/index.d.ts`: declares the mod's shared state.
- `tests/rings.test.tsx`: all the tests. The test kit can't simulate `/clear`, so check that by hand.
- `eval/`: measures the Master prompt rewrites by calling real models. `eval/mod/` is a separate helper mod that only the evaluation loads.

## Code split across files

The engine reads the source before loading it, and refuses the mod if either rule is broken:

- A function that takes `$` and is used from another file must be a `function` declaration, not an arrow function in a `const`. The mod writes all such top-level functions this way.
- Each file declares with `atom(...)` the state values it uses; they can't be imported from another file. Keep the key and the first value the same everywhere.

## Checks

Run all three from the repository root after a code change:

```shell
claude plugin validate .
claude plugin test .
tsc -p .
```

To run them with one command, use `sh .githooks/pre-push` (on Windows, from Git Bash). It skips the type check, with a message, if `.claude-plugin/types/` is missing.

`tsc` needs `.claude-plugin/types/`, which git ignores. If it reports `TS5083: Cannot read file`, that folder is missing: ask the user to run `claude --plugin-dir .` here once, as only an interactive session writes it (`claude -p` doesn't). Until then, report the type check as not run and leave `tsconfig.json` and the code as they are.

`.githooks/pre-push` runs the same checks before every push and stops it if one fails. Each clone turns it on once with `git config core.hooksPath .githooks`. If it stops a push, fix the cause; don't skip it with `--no-verify`. `.github/workflows/checks.yml` runs the first two on GitHub.

## Changing Master prompt

Read `eval/README.md` before changing `MASTER_SYSTEM`, `MASTER_MODEL` or the model call in `hooks/master.ts`: such a change needs a new evaluation.

- Ask the user before starting an evaluation. With the maintainer's 47 drafts and the default config it makes 705 rewrites, plus about as many checks and as many comparisons, all counted in their plan's limits. `EVAL_ONLY` limits it to a few drafts.
- To compare new instructions with the old ones, run it before committing: `eval/config-prompt.json` takes the old ones from the last commit.
- `eval/master-eval.mjs` holds a copy of the code that puts the conversation and draft together. Change both together.

## Private files

`eval/data/` (messages from real conversations) and `docs/` (personal notes) stay out of git, and a clone doesn't have them. Keep their contents out of tracked files, commits and pull requests.

## Decisions to keep

Raise it with the user before reversing one of these. Each has the date it was made and, where it was measured, the result:

- **Compact ✎ sends fixed instructions and asks no other model** (2026-12-10, not measured). The session's own model has read the whole conversation; another would see only the last messages and use more of the limits.
- **Master prompt uses Sonnet at effort `high`** (2026-12-10, 24 drafts × 3 repeats). `medium` broke the length and format rules in 58% of rewrites, against 22% for `high`. `xhigh` broke them in only 4%, but was too slow: 10% of its calls took over 14 seconds, and the limit is 10. Haiku won only 35–43% of the comparisons with Sonnet.
- **The rewrite's word limit is only in the instructions** (2026-12-08). Counting words in code and asking again would double the time and cost. The limit is a brake, not a guarantee: in the evaluation of 2026-12-19, 23% of rewrites went over it.
- **Master prompt adds ambition only when asked, by the draft or by ★** (2026-12-19, 47 drafts × 3 repeats). It sets how good the result must be, not a list of features: Sonnet can't see the project and would invent requirements. On the 15 drafts that ask for ambition, these instructions beat the earlier ones 31 to 14; over all the drafts the result was inconclusive (57% won, 95% interval 45–68%).
