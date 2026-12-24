# Master prompt evaluation

Compares settings of the model call behind the Master prompt button (effort, thinking on or off, model), or two versions of its instructions. Run it again whenever `MASTER_SYSTEM`, the model or the call changes in `hooks/master.ts`.

The script reads the instructions, the model, `maxTokens` and the conversation limits straight from `hooks/master.ts`. The code that puts the conversation and the draft together is copied into the script instead. If the original changes, the script stops and names the lines to update.

**It calls real models and uses your plan's limits.** The number of calls is drafts × arms × repeats, plus about as many checks and comparisons. With the five arms of `eval/config.json` and 47 drafts, that's 705 rewrites before the checks and comparisons.

## Drafts

The script reads `eval/data/drafts.json`, which git ignores because it may hold private messages. The drafts used to develop the mod come from real conversations and aren't published, so your results won't match past ones exactly.

To start from four invented examples, copy them there (PowerShell):

```powershell
New-Item -ItemType Directory -Force eval/data; Copy-Item eval/drafts.example.json eval/data/drafts.json
```

Four drafts show that everything works, but are too few to base a decision on. Each draft has:

| Field | Meaning |
|---|---|
| `id` | A unique short name |
| `kind` | The kind of request, shown in the report |
| `draft` | The text to rewrite |
| `before` | The conversation before it, as `{ "role", "text" }` messages; may be empty |
| `checks` | Yes/no questions about the rewrite, where "yes" is the good answer |
| `ambitious` | `true` if the draft asks for ambition, which allows 120 added words instead of 60 |
| `star` | `true` to send the draft as the ★ button does, asking for the ambitious version; also allows 120 words |

To collect candidates from your own conversations, run `node eval/extract.mjs`. It reads those saved in `~/.claude/projects` and writes `eval/data/pool.json`, on your computer only. Choose drafts from there and write their checks by hand. Changing the drafts changes the test, so earlier runs can no longer be compared with new ones.

## Running it

```powershell
node eval/master-eval.mjs all <run-name>
```

The result goes to `eval/data/runs/<run-name>/report.md`. The steps can also run one at a time: `rewrite`, `check`, `judge`, `report`. After changing only the judge, for example, run `judge` and `report` again on the same rewrites.

For a small trial, choose the drafts with `EVAL_ONLY`, and another configuration with `EVAL_CONFIG`:

```powershell
$env:EVAL_ONLY='x01,x02'; node eval/master-eval.mjs all trial
```

After changing the instructions and before committing them, compare them with those of the last commit:

```powershell
$env:EVAL_CONFIG='eval/config-prompt.json'; node eval/master-eval.mjs all <run-name>
```

An arm with `"rev"` uses the instructions of that commit; without it, those of the files as they are now.

## How it works

- **Arms and comparisons** (`eval/config.json`): each arm is one setting of the call, and the comparisons say which pairs of arms to judge. The judge is a different model (Opus), not Sonnet.
- **Calls** all go through the helper mod in `eval/mod`, which makes the same `$.model.complete` call as the button. The script loads it with `claude -p --plugin-dir eval/mod`. It splits the requests into several files, as the helper can read at most 4 MB at a time.
- **Checks**:
  1. *A script, with no model*, checks that at most 60 words are added (120 for ambitious drafts) and that the rewrite has at most 250. It also checks that paths, code and quotes are kept, that there's no preamble, that there are at most two placeholders and that the language is the same (it tells only Italian and English apart).
  2. *The judge answers the draft's yes/no questions* and says whether the rewrite is better than the draft, the same or worse.
  3. *The judge compares two rewrites of the same draft* and says with which one the agent would do what the person wanted. The A/B order alternates, so each arm comes first in half of the pairs.
- **Decision**: a costlier arm is adopted only if all of these hold:
  - it wins the comparisons with the low end of the 95% interval above 50%;
  - it fails no more yes/no questions and no more calls;
  - 90% of its calls, failed ones included, finish in under 10 seconds.

  The intervals are computed by resampling whole drafts.
