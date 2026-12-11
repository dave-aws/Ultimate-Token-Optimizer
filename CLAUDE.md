# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

This repo is a Claude Code plugin (`ultimate-token-optimizer`) with no build step and no dependencies. It is plain Node.

## Commands
- `node scripts/check.js`: the self-check (rule-block budget, mode switching, fail-open). Run it after any hook or rule change.
- `node hooks/session-start.js`: prints the injected rule block.
- `node scripts/startup-audit.js`: read-only audit of startup tokens per plugin.
- Test one hook by hand: `CLAUDE_PLUGIN_DATA=$(mktemp -d) sh -c 'echo "{\"prompt\":\"/uto ultra\"}" | node hooks/prompt-tick.js'`. Without `CLAUDE_PLUGIN_DATA`, it overwrites the real mode in `~/.claude/.uto-mode`.
- Install locally: `/plugin marketplace add "<repo path>"`, then `/plugin install ultimate-token-optimizer@ultimate-token-optimizer`.

## Architecture
- `hooks/rules.js` is the single source of truth: rule text, levels and mode state. Mode is stored in `${CLAUDE_PLUGIN_DATA}/.uto-mode`, falling back to `~/.claude`. All hooks read it.
- The hooks (`session-start`, `prompt-tick`, `subagent-start`, `trim-bash`) are wired in `.claude-plugin/plugin.json`. Each one must fail open: exit 0, and print no output on error. The `sed` in each hook command rewrites Git Bash paths (`/c/...`) to `c:/...` for Node on Windows. Keep it when adding a hook.
- `prompt-tick.js` handles `/uto <mode>` switches itself, before the model sees the prompt. `skills/uto/SKILL.md` only confirms the switch and runs status, audit and gain.
- `trim-bash.js` (PostToolUse, matcher `Bash`) returns `updatedToolOutput` with the Bash shape `{stdout, stderr, interrupted, isImage}`. A wrong shape makes Claude Code silently fall back to the raw output. `compress()` is exported and unit-tested in `check.js`.
- `prompt-tick.js` sends its reminder only every 4th prompt. The counter is `.uto-turns` in the same data dir as the mode.
- The SessionStart rule block must stay ≤ 600 tokens (chars/4), as enforced by `check.js`. That budget is the plugin's main saving, so long-form material goes in `skills/uto/reference.md`.
- token-optimizer is called, never copied, because its license is restrictive. Caveman and Ponytail rule text is adapted under MIT/Apache, with credit in `NOTICE`.
