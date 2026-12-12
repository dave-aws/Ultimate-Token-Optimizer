# Ideas from claude-god-mode

Source: https://github.com/Itachi-1824/claude-god-mode (MIT). If code or text is adapted, credit it in `NOTICE`.

Each idea is adapted to UTO's constraints: plain Node with no dependencies (god-mode runs `python3` in every hook), every hook fails open, a rule block of 600 tokens or less, and no quality loss.
Size: S is under 50 lines, M is one new hook or module, L is several files.

Shipped in 0.11.0: ✅ 1, 2, 3, 4, 5, 7, 8, 9, 11, 22, 23, 25, 29, 30, 31, 32, 36, 37, 47.
Shipped in 0.12.0: ✅ 51, 52, 53.
Shipped in 0.13.0: ✅ 10, 26, 27 (as 54 and 62), 54 to 63.

## A. Safety guards (PreToolUse / UserPromptSubmit)
1. ✅ **Secret in prompt** (S): when a pasted prompt holds a key (`AKIA…`, `ghp_…`, `sk-…`, `glpat-…`, `xoxb-…`), block it before it enters the transcript. Reuse `SECRET` from `memory.js`.
2. ✅ **Secret in Write/Edit** (S): deny writing a key into a file, and tell the model to use an environment variable instead.
3. ✅ **Destructive command guard** (M): deny `rm -rf /` or `~`, `git reset --hard`, `git clean -fdx`, `DROP TABLE/DATABASE`, `kubectl delete`, `docker system prune -a` and `format C:`. Check one simple command at a time with `segments()`. Allow it with `# uto:ship`.
4. ✅ **Block `--no-verify`** (S): deny `git commit/push --no-verify` and tell the model to fix the hook failure instead.
5. ✅ **Force push to main/master** (S): deny `git push --force` to a protected branch, and allow `--force-with-lease` on feature branches.
6. **Commit on main/master** (S): one-line advisory when committing to the default branch.

## B. Loop and waste detection
7. ✅ **Failure loop guard** (S): `memory.js` already has command signatures. On the third identical failure, say "try a different approach".
8. ✅ **Hard stop at 5** (S): on the fifth identical failure, tell the model to explain and ask the user rather than retry.
9. ✅ **Re-read guard** (M): the same file read again with no edit in between, so the content is already in context. Nudge, never deny.
10. **Repeated identical call** (M): the same Grep, Glob or Bash read-only command with the same result hash. Point to the earlier result.
11. ✅ **Loop counters per session** (S): keep the counters in `.uto-session.json`, not a global `/tmp` log, which god-mode shares across sessions.

## C. Session handover
12. **Stop hook writes `HANDOVER.md`** (M): zero LLM tokens. Records branch, last commit, `git diff --stat` and untracked files, written to the data folder, not the repo.
13. **Last assistant lines** (S): the last 3 assistant texts, at most 300 characters each, read from the transcript tail.
14. **Resume on SessionStart** (S): inject the handover only for `source: startup|resume`, the same git root, an age under 7 days, and at most 150 tokens.
15. **Stat, not diff** (S): god-mode injects 120 diff lines. We inject the stat line and file names only, since the model can read the diff itself.
16. **`/uto handover`** (S): show or clear the saved handover.
17. **Async Stop hooks** (S): mark handover and stats hooks `async: true` so they add no latency.

## D. Code connectivity (quality, saves rework turns)
18. **Orphan advisory on Edit** (M): an edited source file with zero import references gets one `additionalContext` line, never a block.
19. **Stop gate for new orphans** (M): new uncommitted source files with zero references block Stop once, guarded by `stop_hook_active`.
20. **Skip list** (S): skip tests, config, `index.*`, `main.*`, `__init__`, `mod.rs`, and names under 3 characters.
21. **Use git grep, not `rg`** (S): `rg` may be missing, while `git grep` is always there in a repo.

## E. Context hygiene (direct token savings)
22. ✅ **Junk-path Read guard** (M): deny Read of `node_modules/`, `dist/`, `build/`, `.next/`, `target/`, `coverage/`, `*.min.js`, `*.map` and lockfiles, unless the user named the file.
23. ✅ **`.claudeignore` support** (M): read the project's `.claudeignore` (gitignore syntax) and apply it in guard 22.
24. **`/uto ignore`** (S): write a starter `.claudeignore` from god-mode's template, after showing it.
25. ✅ **Large Read without limit** (S): a Read of a file over 2,000 lines with no `limit` gets a hint to Grep first or use offset/limit.
26. **Grep/Glob into vendored folders** (S): advisory when a pattern would sweep `node_modules`.
27. **Shell `grep -r`/`find` to tools** (S): suggest the Grep or Glob tool, whose output is capped and structured. Advise, do not deny (god-mode's hard deny breaks without Serena).
28. **Symbol search hint** (S): only when an LSP or Serena MCP is installed, hint that it resolves symbols more cheaply than Grep.

## F. Compaction and long sessions
29. ✅ **Task checkpoint** (S): PostToolUse on `TaskCreate|TaskUpdate` saves the open task list to the data folder.
30. ✅ **Re-inject open tasks after compact** (S): `session-start.js` (`source: compact`) adds the open tasks, one line each.
31. ✅ **Files touched list** (S): PreCompact records files edited this session, and they are re-injected after compaction so the summary can drop them.
32. ✅ **Window-aware thresholds** (S): scale the `/compact` nudge by the context window (40% / 60%, like god-mode's bar), not a fixed 150k, since 1M windows nudge too early.
33. **SubagentStop cost record** (S): log each subagent's output size to `uto-stats.jsonl`, and show it in `/uto gain`.

## G. Status line
34. **`/uto statusline`** (M): an optional status line script showing context % (green under 40, yellow under 60, red above), the UTO mode and saved tokens.
35. **Install through the `statusLine` setting** (S): print the settings snippet. Never overwrite an existing status line.

## H. Rules (short lines, or `reference.md` when over budget)
36. ✅ **"Proof, not 'should work'"** (S): require the actual test output before saying done. Fold it into QUALITY.
37. ✅ **"A test must fail if the feature is removed"** (S): one line in CODE.
38. **Connectivity trace in ultra mode** (S): ENTRY, then TEST, then RESULT before done, for ultra mode only.
39. **"Agents are not skills"** (S): a PostToolUseFailure hint when `Skill(name)` fails and an agent of that name exists, saving a wasted round trip.
40. **Cheap search subagents** (S): `subagent-start.js` suggests Haiku for Explore and search agents. Implementation and review agents keep the session model.
41. **Docs before web search** (S): prefer an installed docs MCP over WebSearch for library questions. Goes in `reference.md`.

## I. Optional agents (0 tokens until used)
42. **`uto-test-authenticator`** (M): read-only. Flags mock-only, tautological and happy-path-only tests.
43. **`uto-integration-enforcer`** (M): read-only. Checks that new code is wired in and finds dead routes and components.
44. **`uto-adversarial-coach`** (M): read-only, `maxTurns: 15`. Finds bugs with a concrete failing input.
45. **`uto-researcher`** (M): Haiku, with a depth argument (surface, basic, deep) that caps the number of searches. Returns a summary, not dumps.
46. **Cap every agent** (S): set `model`, `maxTurns` and a read-only tool list in the frontmatter to bound subagent spend.

## J. Coexistence, docs and proof
47. ✅ **Detect RTK / Context Mode** (S): skip `trim-bash` when the command starts with `rtk ` or output is already compressed, to avoid double trimming. `/uto doctor` reports it.
48. **Per-layer savings table** (S): a README table in god-mode's style, but with our measured numbers and how they were measured.
49. **Reproducible A/B benchmark** (L): run the same fixed tasks with the plugin on and off, and publish the token deltas. god-mode lists this as wanted but has none.
50. **Shields badges** (S): add badges for version, CI status, rule-block size and license to the README.

## K. Ideas from god-mode's tool stack, rebuilt in plain Node
51. ✅ **Offload cut output to disk** (M, from Context Mode): trimmed shell output is saved whole to `<data>/uto-out/`, and the note gives the path instead of asking for a rerun. An MCP result over 40k chars is saved whole too; Claude sees the first 8k chars and the path.
52. ✅ **TOON for JSON** (M, from MCP Compressor): lists of like objects become one header and one row per item, with nested fields as dotted columns. Used only when 20% smaller than minified JSON; numbers past 15 digits keep the JSON as written.
53. ✅ **Outline instead of a big read** (S, from jCodeMunch): the big-read deny carries a symbol map with line numbers, so Claude reads one range instead of the whole file.

## L. Output and search savers (0.13.0; ideas from god-mode, RTK and Context Mode)
54. ✅ **Repeated output** (from #10): same command, same output in a session becomes one line. Bash only: the Grep tool's output shape is not safe to rewrite.
55. ✅ **Read after Write** (S): a whole Read of a file Claude just wrote is a re-read.
56. ✅ **Library stack frames** (S, RTK): a run of 3+ library frames keeps the first.
57. ✅ **Similar lines** (S, RTK): 4+ lines equal but for numbers keep the first and last.
58. ✅ **Blobs** (S): base64 and hex over 300 chars become a length.
59. ✅ **Short paths** (S): the working folder prefix becomes `./`, in every spelling.
60. ✅ **Generated hunks in diffs** (S, RTK): lockfiles, minified files, maps and snapshots.
61. ✅ **Passing runs** (S, RTK): a successful test or build run keeps its summary.
62. ✅ **Recursive search guard** (S, #26 and #27): `grep -r` and `find` from the root with a vendor folder present.
63. ✅ **Build noise** (S, RTK): Docker, Gradle, Maven and bundler progress lines.

## Not taken
- **12 MCP servers and the UI stack:** each server adds startup tokens, which works against UTO's goal.
- **"Always delegate to agents" orchestrator rule:** subagents restart cold and cost more.
- **Auto-format plus `git add -u` in the commit hook:** it silently stages unrelated files.
- **Hard Grep deny pointing to Serena:** it breaks when Serena is not installed.
- **Cozempic, Headroom and other Python tool chains:** they are dependencies.
