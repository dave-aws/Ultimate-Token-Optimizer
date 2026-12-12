---
name: uto
description: Ultimate Token Optimizer. Switch or check the merged token-saving mode (concise output, complete and verified work, lean context), manage the per-project error memory (lessons), audit startup token load, estimate savings from your own session logs, or show savings. Use for /uto, "save tokens", "token audit", "how much would I save", "what keeps failing", "remember this".
---

# Ultimate Token Optimizer

The rules are injected by the plugin's SessionStart hook and refreshed each turn by a one-line reminder. This skill handles the commands only.

## Commands

- `/uto lite|full|ultra|off`: the UserPromptSubmit hook already saved the mode and injected the new rules. Confirm in one line. `stop uto` or `normal mode` also turns it off.
- `/uto status`: report the mode from the `Mode:` line of `node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.js"` (default `full`). Then check that token-optimizer is enabled in `~/.claude/settings.json` `enabledPlugins`, because UTO relies on its read-cache, refetch-guard and compaction hooks. Report both in two lines.
- `/uto audit`: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/startup-audit.js"` and show its output. Then propose trims one plugin at a time, unused ones first, with the tokens each costs on every call. **Never disable a plugin without the user's explicit yes for that plugin.** After a yes, run it again with `--disable <id,id>` (it backs up settings.json). Plugins listed as "not in ~/.claude" can't be changed from here: tell the user to turn them off where they were added (the Claude app, their account or their organization). If caveman or ponytail hooks are still on, say they duplicate UTO's rules and offer to disable them.
- `/uto autocompact [N|off]`: with no argument, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/autocompact.js"` and show it, then ask whether to set the suggested value. Run it with `--set N` or `--off` only after the user's yes (or when they typed the value). It edits `~/.claude/settings.json` and needs a restart.
- `/uto lessons`, `/uto learn <text>`, `/uto forget <n|all>`: the UserPromptSubmit hook already ran these and injected the result. Show it verbatim and add nothing.
- If a Bash or PowerShell command is denied with a "UTO:" reason before a deploy or push, run the named check first. Retry with the comment `# uto:ship` only if the user explicitly wants to ship anyway.
- If a command is denied with a "UTO guard:" reason (destructive command), ask the user. Add `# uto:allow` only after they confirm. Never add it on your own.
- `/uto estimate`: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/estimate.js"`. It replays the user's local session logs, read-only. Show its report as is, then give the one biggest lever in one line. When big contexts dominate, that lever is compacting earlier.
- `/uto gain`: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.js" --gain` and show its lines (savings measured by UTO's trim hook on this machine). Then invoke the `token-optimizer:token-dashboard` skill for everything else. Do not reimplement measurement.
- `/uto doctor`: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.js"` and show its report as is. It only reads. For each line marked `!` or `?`, give the fix in one line; never run `/uto forget` or delete cached versions without the user's yes.

## Levels

- `lite`: concise full sentences.
- `full`: concise, direct, complete sentences. This is the default.
- `ultra`: maximum compression, fragments allowed.

At every level, results come first: the rules cut words, never content or verification.

All levels keep the same floor: negations, code, paths, numbers and errors stay verbatim. Use plain prose for security, irreversible actions, questions and persisted text.

See `reference.md` for examples and the reasons behind each rule. Read it only if a rule is unclear.
