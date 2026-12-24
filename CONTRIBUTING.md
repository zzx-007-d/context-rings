# Contributing

Bug reports and pull requests are welcome. For a new feature, open an issue first, so we can agree on it before you write the code.

In a bug report, include your Claude Code version (`claude --version`), where you use it (desktop app, VS Code, mobile or terminal) and what the row showed. Remove anything private from screenshots.

## Setup

You need Claude Code (tested with 2.1.356), and TypeScript for the type check (tested with 6.0.3). There is nothing else to install.

```shell
git clone https://github.com/zzx-007-d/context-rings
cd context-rings
git config core.hooksPath .githooks
claude --plugin-dir .
```

The third command makes every push run the checks first. The last one starts Claude Code with your copy of the mod and writes the types the type check needs, in `.claude-plugin/types/`.

## Checks

```shell
claude plugin validate .
claude plugin test .
tsc -p .
```

To run them with one command, use `sh .githooks/pre-push` (on Windows, from Git Bash). It skips the type check, with a message, if `.claude-plugin/types/` is missing.

GitHub runs the first two on every pull request, with the stable and the latest Claude Code. It can't run the type check, because only an interactive session writes the types, so run that one yourself.

The tests can't simulate `/clear`. If you change what happens when the conversation is swapped, try it by hand.

## Code

[AGENTS.md](AGENTS.md) lists what each file does, two rules the engine sets on code split across files, and the design decisions to discuss before changing.

- Add or update a test for each change in behavior.
- Update `REFERENCE.md`, and `README.md` if the overview changes.
- Add a line under "Unreleased" in `CHANGELOG.md`.
- Changes to the Master prompt instructions need an evaluation, which calls real models and uses your plan's limits. See [eval/README.md](eval/README.md).

## Releases

For maintainers:

1. Set the new version in `.claude-plugin/plugin.json`, following [Semantic Versioning](https://semver.org).
2. In `CHANGELOG.md`, move the "Unreleased" entries under that version and its date.
3. Commit, wait for the checks to pass, then run `claude plugin tag . --push`.
