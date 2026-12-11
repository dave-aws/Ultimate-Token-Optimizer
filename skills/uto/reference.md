# UTO reference

## Where tokens go, and which rule targets each

| Phase | Cost | UTO lever |
|---|---|---|
| Session start | Skill and command descriptions, MCP tool schemas, hook-injected rules, CLAUDE.md | One merged rule block instead of caveman and ponytail together. `/uto audit` finds plugins to disable. |
| Each turn | Output prose, code shown in chat, per-turn hook reminders | Terse voice. Diff-only code. A one-line reminder. |
| Whole chat | Re-read files, large tool output, subagent dumps, late compaction | Grep before Read, offset/limit, batch calls, capped Bash, summary-only subagents, `/compact` at task boundaries. token-optimizer hooks handle read caching and compaction. |

## Output examples

- Bad: "Sure! I'd be happy to help. The issue you're seeing is likely caused by..."
- Good (full): "Bug in auth middleware. Expiry check uses `<`, not `<=`. Fix:"
- Good (ultra): "Expiry check `<` should be `<=`."

## Code examples

- Need a date diff? Use the stdlib (`datetime`), not a new package.
- Want a config option nobody asked for? Skip it and name it in one line.
- Taking a shortcut: `# shortcut: loads whole file into memory, stream it if files exceed ~100 MB`.

## Why the floor exists

A dropped "not" costs more than every token saved. Verbatim errors and paths let the user grep and copy them. Persisted text such as commits and docs is read later without context, so it stays in normal prose.

## Credits

- The output rules come from caveman (Julius Brussee, Apache-2.0/MIT).
- The code rules come from ponytail (Dietrich Gebert, MIT).
- Measurement uses token-optimizer (Alex Greenshpun). It is called, not copied.
