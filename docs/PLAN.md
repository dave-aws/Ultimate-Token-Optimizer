# Development plan

**Status, 2026-12-11: all 15 items done on branch `fix/0.6.1-memory-safety`, released as 0.9.0.**
0.7.0 and 0.8.0 were never published, so their items ship in 0.9.0 under one CHANGELOG entry.
Deviations from the text below:
- Item 2: an unparseable store is backed up only when it is over 5 s old. A newer one may be a
  0.6.0 hook mid-write, so it is left alone (read-only).
- Item 10: also fixed `/uto status` and the scripts reading `~/.claude` instead of the plugin's
  data folder (`resolveDataDir()` in `rules.js`).
- Item 13: the corpus is synthetic, modeled on each tool's format, in one file (`scripts/fixtures.js`)
  rather than captured `.txt`/`.must-keep` pairs. Writing it surfaced real gaps: jest's
  `Expected`/`Received`, npm's `ERR!` and eslint's file header were dropped. Those are fixed.
- Item 15: the budget is 80 ms over bare `node -e 0`, not 80 ms absolute, because Node's own start
  time varies widely across CI machines. The `onSuccess` early return was skipped: the store is a few
  KB and the hook is inside budget.

Original status: the repo was at 0.6.0. Installed copies ran 0.5.0 or older, because the last hook
change (`691bad8`) shipped without a version bump.

The work is grouped into four releases. Each release is one PR: tests come first, then the fix, then
`node scripts/check.js`, then the version bump. Items are ordered by user impact.

## Release 0.6.1: stop the damage (done)

Done on branch `fix/0.6.1-memory-safety`. Two choices differ from the original plan:
- `marketplace.json` has no version field, so only `plugin.json` is bumped.
- In-flight writes by a 0.6.0 hook could look like a corrupt store. So an unparseable store is backed
  up as `.bad` only when its mtime is over 5 s old. A newer one is just left alone (read-only).

Goal: no lost lessons, no junk in the SessionStart block, and installed copies that actually update.

### 1. Atomic store writes (`hooks/memory.js`)
- Problem: `save()` writes `uto-memory/<hash>.json` in place. Parallel tool calls run several
  `memory.js` processes at once. A reader that sees a half-written file gets a parse error, and
  `load()` then falls back to an empty store. Its next `save()` erases every lesson.
- Fix:
  - Write to `<file>.<pid>.tmp`, then `fs.renameSync` it over the store.
  - In `load()`, tell "file missing" (start an empty store) apart from "file unreadable" (skip this
    save entirely, so a bad read can never overwrite good data).
- Apply the same pattern to `.uto-mode`, `.uto-turns` and `.uto-nudge` through one shared
  `writeAtomic()` in `rules.js`.
- Test: spawn 20 `memory.js` PostToolUseFailure processes in parallel, each with a different error.
  The store must stay parseable and hold more than 0 lessons.

### 2. Clean lessons (`hooks/memory.js`)
- Problem: a heredoc that fails gets stored with the signature `cat >`, a node hint as its error, and
  the whole multi-line script as its fix. That entry is then injected into every session start.
- Fix:
  - `onFailure`: skip commands that contain `<<`, or that start with `node -e`, `python -c` or a
    long inline script. These are one-off scripts, not repeatable commands.
  - `errorKey`: skip hint lines such as `Use \`node --trace-uncaught ...\``, `npm ERR! A complete log`
    and `For more information`.
  - `describeFix`: collapse newlines, cap at 120 characters, and print nothing when the fix command
    differs only inside a heredoc.
  - `digest`: drop lessons whose `sig` is shorter than 3 characters or starts with a redirect.
  - Migration: on `load()`, drop any stored lesson whose `cmd` contains `<<`.
- Tests:
  - A heredoc failure is not recorded.
  - A node error with a trace hint keys on the `Error:` line.
  - The digest has no newlines inside an entry.

### 3. Release hygiene
- Bump `.claude-plugin/plugin.json` and `marketplace.json` to 0.6.1.
- Add `scripts/version-check.js`, run in CI on pull requests: if any file under `hooks/`, `skills/` or
  `.claude-plugin/` changed against the base branch, the version must also have changed.
- Add a `CHANGELOG.md`, starting at 0.6.1, that lists the user-visible changes.

## Release 0.7.0: correctness

### 4. Precise deploy detection (`hooks/memory.js`)
- Problem: `DEPLOY` matches anywhere in the string, so `git commit -m "fix git push"` is denied.
- Fix: split on `&&`, `||`, `;` and `|`, strip env-var prefixes, and match `DEPLOY` only at the start
  of a segment. Reuse the splitter in `signature()` so both use the same parsing.
- Tests: the commit message case passes; `npm test && git push` is still checked.

### 5. Track edits made through the shell (`hooks/memory.js`)
- Problem: `sed -i`, `> file`, `tee`, `Set-Content` and `Out-File` change code without updating
  `lastEdit`, so a push after them passes the stale-check test.
- Fix: in `onSuccess`, treat a command matching a `SHELL_EDIT` regex as an edit. Ignore redirects to
  `/dev/null`, `$null`, the temp folder and the scratchpad.
- Test: `sed -i s/a/b/ src.js` after a passing check, then `git push`, is denied.

### 6. Keep single-line structured output (`hooks/trim-bash.js`)
- Problem: `MAX_LINE_CHARS = 400` cuts minified JSON from `gh api`, `curl` or `kubectl -o json`. That
  line is often the whole answer.
- Fix: when the output is at most 5 lines, skip the per-line cap and use a total cap of 20k
  characters. If it is still too large, keep the head and tail characters of the line.
- Test: a 10k-character JSON line from `gh api` passes through whole.

### 7. Per-session prompt state (`hooks/prompt-tick.js`)
- Problem: `.uto-turns` and `.uto-nudge` are global. Two sessions open at once share one counter, so
  reminders arrive at random intervals, and each session resets the other's nudge.
- Fix: one file, `.uto-session.json`, keyed by `session_id` and holding `{turns, nudgeAt}`. Prune
  entries older than 7 days on write.
- Test: two session ids alternate prompts, and each gets its reminder on its own 4th prompt.

### 8. Windows in CI (`.github/workflows/check.yml`)
- The `sed` path rewrite and the PowerShell paths are the most fragile part, and CI runs only on
  Ubuntu.
- Use a matrix of `ubuntu-latest` and `windows-latest` × Node 18 and 22.
- On Windows, add a step that runs one real hook command from `plugin.json` through Git Bash with
  `CLAUDE_PLUGIN_ROOT=/d/a/...`. That proves the path rewrite works.

## Release 0.8.0: measurement and visibility

### 9. Upgrade notice (`hooks/prompt-tick.js`)
- Store the last seen version in `.uto-version`. On the first prompt after a change, add one line:
  "UTO updated to X: <one-line summary from CHANGELOG>".

### 10. `/uto doctor`
- One read-only script, `scripts/doctor.js`, reports:
  - installed version vs. latest in the marketplace cache, with every cached version folder;
  - mode, data dir and store sizes;
  - lessons that would be filtered by item 2's rules, offering `/uto forget <n>` for each;
  - caveman, ponytail or token-optimizer enabled or missing.
- Wire it into `SKILL.md` as a command.

### 11. Live savings counter
- `trim-bash.js` appends `{chars_before, chars_after}` per trim to `<data>/uto-stats.jsonl`, capped at
  1 MB with rotation.
- `/uto gain` shows the real totals for this machine beside token-optimizer's dashboard. Today's
  estimate comes from replaying logs; this adds measured numbers.

### 12. Estimator accuracy (`scripts/estimate.js`)
- Count only trims that would have happened under the current `DELIBERATE` rule. Already true
  through the shared `trimResult()`; add a test that locks it in.
- Report the error-memory recall rate separately from token savings, since its value is debug rounds
  saved, not tokens.

## Release 0.9.0: quality guardrails

### 13. Trim safety audit
- Add a fixture corpus in `scripts/fixtures/` of real outputs: jest, pytest, cargo, tsc, eslint, gh
  JSON, npm install and docker build. Use redacted copies.
- `check.js` asserts that every line matching a fixture's `*.must-keep` file survives `compress()`.
  This stops a future noise regex from dropping a real error.

### 14. Lesson quality over time
- Expire unfixed lessons with `count === 1` after 30 days.
- Keep fixed lessons until `/uto forget` or until their fix fails again. A failed fix demotes the
  lesson to unresolved.

### 15. Hook speed budget
- `check.js` times each hook over 20 runs and fails if the median exceeds 80 ms. Every hook runs on
  every tool call, so slow hooks cost wall time even when they save tokens.
- Cheap first win: `onSuccess` returns before touching the store when the command matches neither
  `CHECK` nor the pending signature nor `SHELL_EDIT`.

## Out of scope

- Copying token-optimizer code. Its license forbids it; keep calling it.
- Raising the 600-token rule-block budget. Long-form guidance stays in `skills/uto/reference.md`.
- Network calls of any kind. All data stays local.

## Definition of done, per release
- `node scripts/check.js` passes on Ubuntu and Windows.
- The version is bumped and `CHANGELOG.md` is updated.
- The README is updated wherever a command or behavior changed.
- Reinstalled locally and checked in one real session: SessionStart block, one trim, one lesson.
