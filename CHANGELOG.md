# Changelog

The first bullet of each version is what UTO tells you on the first prompt after updating.

## 0.10.0
- Context optimization: `/compact` now writes a tighter summary, and the current state is re-injected from disk afterwards.
- New PreCompact hook. It tells the summarizer what to keep (goal, decisions, changed files, open
  errors, working commands, next steps) and what to drop (search output, resolved dead ends, file
  contents). The summary is re-read by every later call, so each line saved pays off many times.
- After a compaction, SessionStart adds the git branch, uncommitted files and the last test result,
  read from disk, so the summary doesn't have to carry them. Your own `/compact` instructions still
  come first.
- MCP tool output is shrunk without losing anything: pretty-printed JSON is minified and blank-line
  runs collapse. Strings and numbers are copied as written, so big ids keep every digit.
- Shell output that is one pretty-printed JSON value (`gh api`, `kubectl -o json`) is minified the
  same way. Deliberate reads such as `cat data.json` stay untouched.
- `/uto estimate` replays MCP results through the same code.

## 0.9.0
- New `/uto doctor` health check and live savings in `/uto gain`; deploy checks now ignore commit messages and count shell edits.
- Deploy check:
  - Deploy commands are matched per simple command, so `git commit -m "fix git push"` or a heredoc
    that mentions `npm publish` is no longer stopped. `git push --dry-run` is allowed.
  - Edits made through the shell (`sed -i`, `> file`, `tee`, `Set-Content`, `git pull`/`merge`/`apply`)
    make the last check stale, like the Edit tool. Discarded output, temp files, docs and logs don't.
- Error memory:
  - A remembered fix that is handed over and followed by the same failure is dropped. The next fix
    that works replaces it.
  - A failure seen once, never fixed and not seen for 30 days expires.
- Trimming:
  - Output of up to 5 lines (usually one JSON value from `gh api` or `kubectl -o json`) is kept
    whole up to 20,000 characters per line, then cut in the middle instead of at 400.
  - Error lines kept from the middle now bring the line before them too (a file name, a test name).
    Up to 60 such lines are kept, up from 40.
  - Jest failure blocks (`●`, `Expected`, `Received`, the `> 14 |` pointer) and npm's `ERR!` lines
    now count as errors.
- Prompt hook:
  - The reminder and `/compact` nudge counters are per session (`.uto-session.json`), so sessions
    open side by side no longer disturb each other.
  - One line on the first prompt after an update.
- Scripts run from the skill now find the plugin's data folder, so `/uto status` and `/uto doctor`
  report the real mode and lessons.
- `/uto estimate` reports the error-memory recall rate on its own, apart from token savings.
- Tests:
  - A trim-safety corpus (`scripts/fixtures.js`) covers jest, pytest, cargo, tsc, eslint, go test,
    npm, docker and gh JSON.
  - A per-hook speed budget.
  - Every `plugin.json` hook command is run through Git Bash, which tests the Windows path rewrite.
  - CI runs on Ubuntu and Windows with Node 18 and 22.

## 0.6.1
- Error memory can no longer be wiped. Stores are written atomically (temp file, then rename). A store
  that can't be read is never replaced with an empty one. A damaged one is kept as `<store>.bad`.
- The mode, reminder-counter and nudge files are written the same way.
- One-off scripts (heredocs, `node -e`, `python -c`, `pwsh -Command`) are no longer recorded as
  lessons. Ones stored by earlier versions are dropped on load, so they leave the SessionStart block.
- Error keys prefer the line that names the error (`TypeError: ...`, `ValueError: ...`) over hints
  that only mention one, such as node's `--trace-uncaught` advice.
- Fixes in the SessionStart block are shown on one line, capped at 120 characters.
- CI fails a pull request that changes shipped files without raising the version, so `/plugin update`
  always picks up the change. 0.6.0 missed this once: the last 0.6.0 commit never reached installs.

## 0.6.0
- Quality-first rules. Deliberate reads (file reads, diffs, searches) are no longer trimmed.
  Stack-trace context is kept around errors in trimmed output. The estimate is cost-weighted.
