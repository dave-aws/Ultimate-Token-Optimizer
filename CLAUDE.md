# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

This repo is a Claude Code plugin (`ultimate-token-optimizer`) with no build step and no dependencies. It is plain Node.

## Commands
- `node scripts/check.js`: the self-check (rule-block budget, mode switching, fail-open). Run it after any hook or rule change.
- `node scripts/version-check.js origin/master`: fails when shipped files changed without a version bump in `.claude-plugin/plugin.json`. CI runs it on PRs. Add a `CHANGELOG.md` entry with each bump.
- Write state files with `writeAtomic()` from `rules.js`, never `fs.writeFileSync`: parallel tool calls run hooks concurrently.
- `node hooks/session-start.js`: prints the injected rule block.
- `node scripts/startup-audit.js`: read-only audit of startup tokens per plugin.
- `node scripts/estimate.js [dir] [--json]`: replays `~/.claude/projects/**/*.jsonl` and estimates savings. Read-only.
- Test one hook by hand: `CLAUDE_PLUGIN_DATA=$(mktemp -d) sh -c 'echo "{\"prompt\":\"/uto ultra\"}" | node hooks/prompt-tick.js'`. Without `CLAUDE_PLUGIN_DATA`, it changes the real mode in the plugin's data folder (see `resolveDataDir()`).
- Install locally: `/plugin marketplace add "<repo path>"`, then `/plugin install ultimate-token-optimizer@ultimate-token-optimizer`.

## Architecture
- `hooks/rules.js` is the single source of truth: rule text, levels and mode state. Mode is stored in `${CLAUDE_PLUGIN_DATA}/.uto-mode`. All hooks read it. `resolveDataDir()` finds the data folder: `CLAUDE_PLUGIN_DATA` (set for hooks only), then `~/.claude/plugins/data/ultimate-token-optimizer*` (for scripts run from the skill), then `~/.claude`.
- The hooks (`session-start`, `prompt-tick`, `subagent-start`, `trim-bash`, `trim-mcp`, `pre-compact`, `memory`) are wired in `.claude-plugin/plugin.json`. Each one must fail open: exit 0, and print no output on error. The `sed` in each hook command rewrites Git Bash paths (`/c/...`) to `c:/...` for Node on Windows. Keep it when adding a hook.
- `prompt-tick.js` handles `/uto <mode>` switches itself, before the model sees the prompt. `skills/uto/SKILL.md` only confirms the switch and runs status, audit, estimate, gain and doctor.
- `trim-bash.js` (PostToolUse, matcher `Bash|PowerShell`) returns `updatedToolOutput` with the Bash shape `{stdout, stderr, interrupted, isImage}`. A wrong shape makes Claude Code silently fall back to the raw output. `compress()` is exported and unit-tested in `check.js`.
- The reminder text, `REMIND_EVERY` and the nudge thresholds live in `rules.js`; `prompt-tick.js` and `estimate.js` both import them.
- `prompt-tick.js` sends its reminder only every 4th prompt per session. It also reads the tail of `transcript_path` for the last API call's usage and nudges `/compact` past 150k context, at most once per +50k. Both counters live in `.uto-session.json`, keyed by `session_id`. On the first prompt after a version change (`.uto-version`), it adds one line from that version's first `CHANGELOG.md` bullet.
- Context hooks: `trim-mcp.js` (PostToolUse `mcp__.*`) returns `updatedToolOutput` in the shape it got (string or content-block array), changed only by the lossless `tighten()` from `trim-bash.js`. `pre-compact.js` prints plain text, not JSON: Claude Code uses PreCompact stdout as summary instructions (cap 10k chars). The text is `compactRules()` in `rules.js`. `session-start.js` reads stdin, and when `source` is `compact` it appends the branch, uncommitted files and the last check. `compactRules()` tells the summarizer to leave those out, so keep the two in step.
- `trim-bash.js` appends one line per trim to `<data>/uto-stats.jsonl` (rotated at 1 MB). `scripts/doctor.js` reads it for `/uto gain` and `/uto doctor`.
- `scripts/fixtures.js` is the trim-safety corpus: each entry's `keep` lines must survive `compress()`. Add an entry when you change `IMPORTANT`, `NOISE` or the limits.
- `trim-bash.js` exports `trimResult()`, which `scripts/estimate.js` reuses to replay real logs. Keep the hook and the estimator on the same function so the estimates match what the hook does.
- The SessionStart rule block must stay ≤ 600 tokens (chars/4), as enforced by `check.js`. That budget is the plugin's main saving, so long-form material goes in `skills/uto/reference.md`.
- token-optimizer is called, never copied, because its license is restrictive. Caveman and Ponytail rule text is adapted under MIT/Apache, with credit in `NOTICE`.
- `memory.js` is the error memory and the pre-deploy check. It handles PostToolUseFailure (records failures, recalls known fixes), PostToolUse (closes a lesson when the same command signature later succeeds, tracks the last test/build via `CHECK`, edits via the Edit tools, and shell edits via `shellEdits()`), and PreToolUse (denies a deploy or push when one simple command from `segments()` matches `DEPLOY` and the last check failed or code changed since it passed; `# uto:ship` overrides). Stores live in `<data>/uto-memory/<sha1(git root)>.json`. Secrets are redacted with `SECRET` before storage.
- `session-start.js` appends `memory.digest()` (top 5 lessons). `prompt-tick.js` runs `/uto lessons|learn|forget` itself. `estimate.js` replays failures through `memory.js` in a temp store, so its numbers match the hooks.
