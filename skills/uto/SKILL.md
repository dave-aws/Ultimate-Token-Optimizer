---
name: uto
description: Ultimate Token Optimizer. Switch or check the merged token-saving mode (terse output, least code, lean context), audit startup token load, or show savings. Use for /uto, "save tokens", "trim startup", "token audit".
---

# Ultimate Token Optimizer

The rules are injected by the plugin's SessionStart hook and refreshed each turn by a one-line reminder. This skill handles the commands only.

## Commands

- `/uto lite|full|ultra|off`: the UserPromptSubmit hook already saved the mode and injected the new rules. Confirm in one line. `stop uto` or `normal mode` also turns it off.
- `/uto status`: report the mode from `${CLAUDE_PLUGIN_DATA}/.uto-mode` (default `full`). Then check that token-optimizer is enabled in `~/.claude/settings.json` `enabledPlugins`, because UTO relies on its read-cache, refetch-guard and compaction hooks. Report both in two lines.
- `/uto audit`: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/startup-audit.js"` and show its table. Then propose trims one plugin at a time. **Never disable a plugin without the user's explicit yes for that plugin.** If caveman or ponytail hooks are still on, say they duplicate UTO's rules and offer to disable them.
- `/uto gain`: invoke the `token-optimizer:token-dashboard` skill. Do not reimplement measurement.

## Levels

- `lite`: concise full sentences.
- `full`: terse, fragments allowed. This is the default.
- `ultra`: maximum compression.

All levels keep the same floor: negations, code, paths, numbers and errors stay verbatim. Use plain prose for security, irreversible actions, questions and persisted text.

See `reference.md` for examples and the reasons behind each rule. Read it only if a rule is unclear.
