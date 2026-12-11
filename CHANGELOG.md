# Changelog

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
