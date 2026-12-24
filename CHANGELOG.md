# Changelog

Notable changes to context-rings. Versions follow [Semantic Versioning](https://semver.org).

## 0.1.0 - 2026-12-24

The first public version:

- Rings for the context, the 5-hour and 7-day limits and the prompt cache.
- Master prompt button and `/master`, which rewrite a draft into a stronger prompt.
- Compact button, with a half that tells the summary what to keep.
- Tasks button for the desktop app's Background tasks pane.
- `/context-rings` to show or hide the row.
- Fixes before the release: Compact ✎ and `/master` no longer lose text you typed, Master prompt still sees your last request after a long run of tool calls, and account limits that can't be read are dropped after ten minutes in an idle session too. A Compact left waiting when you switch conversation no longer frees the button while a newer one runs.
