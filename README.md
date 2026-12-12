<div align="center">

<img src="assets/hero.svg" width="100%" alt="Ultimate Token Optimizer: short answers, small diffs, lean context. One plugin for Claude Code.">

<br><br>

[![check](https://github.com/dave-aws/Ultimate-Token-Optimizer/actions/workflows/check.yml/badge.svg)](https://github.com/dave-aws/Ultimate-Token-Optimizer/actions/workflows/check.yml)
![version](https://img.shields.io/badge/version-0.14.0-d48a2c?style=flat-square)
![dependencies](https://img.shields.io/badge/dependencies-0-6a83c4?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-6a83c4?style=flat-square)
![vibe coded](https://img.shields.io/badge/100%25-vibe%20coded-d48a2c?style=flat-square)

</div>

<br>

## Why I made this

I had three token-saving plugins installed in Claude Code at once: caveman for shorter answers, ponytail for smaller code changes, and token-optimizer for measuring. Each one was good on its own. Together, they were loading about 2,100 tokens of rules into every session before I'd typed anything, re-sending reminders on every prompt, and pasting full rulebooks into every subagent.

So I merged the parts I actually wanted into one small plugin and added a few things none of them did. Then I wrote a script that replays my real session logs, to check whether it helps and by how much.

It does help. It's not magic. The honest numbers are [below](#what-it-saved-on-my-sessions).

> **This project is fully vibe coded.** I didn't write the code by hand. Every line, test and doc here was written by Claude Code from plain-language prompts, and I steered, tested and reviewed the result. Read it, run `node scripts/check.js`, and judge it on that.

<br>

## Install

In Claude Code:

```
/plugin marketplace add dave-aws/Ultimate-Token-Optimizer
/plugin install ultimate-token-optimizer@ultimate-token-optimizer
```

Restart Claude Code and you're done. You need Node on your `PATH`. If Node is missing, the plugin quietly does nothing and never gets in your way.

If you also use caveman or ponytail, turn them off. UTO already includes their rules, so keeping them on means paying for the same rules twice. UTO tells you once if it notices them.

```
/plugin disable caveman@caveman
/plugin disable ponytail@ponytail
```

I'd keep [token-optimizer](https://github.com/alexgreensh/token-optimizer) on. UTO leans on it for read caching and the `/uto gain` dashboard.

<br>

## What it does

**It keeps one short rulebook instead of three long ones.** Claude is told to answer first and skip the filler, to make the smallest change that fully works, to search before reading files and not to re-read a file that hasn't changed. One rule outranks all the others: results come first. Claude still reads what the task needs, runs the tests or build before saying it's done, and spends tokens whenever saving them would risk a wrong answer. It cuts words, never content: code, error messages, paths, numbers, warnings, caveats, steps and every "not" stay. Before editing, Claude reads the code it changes and its callers, matches the repo's style, fixes the root cause, and never weakens or skips a test to make it pass. The whole thing is about 580 tokens.

**It trims long command output before Claude reads it.** When a command prints hundreds of lines, Claude rarely needs all of them, but every line stays in the conversation and gets re-sent on every later turn. UTO keeps:
- the start and the end of the output,
- every line in between that looks like an error, a warning or a failed assertion, plus the line before it (usually the file or test name) and the two after it (usually the stack trace),
- a note saying what it dropped.

It also strips colour codes, collapses progress bars and folds repeated lines. It removes the obvious noise from `pip install`, `npm`, `cargo`, Docker, Gradle, Maven, test runners and `git clone`. Stack frames inside libraries fold to one line, runs of lines that differ only in numbers keep their first and last, base64 blobs become a length, and paths under your project print as `./…`. A passing test run keeps only its summary. The same command printing the same output twice gets one line the second time. In `git diff`, lockfile and minified-file hunks become a one-line note. The command itself still runs exactly as written. Output Claude asked for on purpose, such as `cat`, `sed -n`, `grep`, `head`, `tail` or `git diff`, is left whole up to 2,000 lines. Output from a command that failed is never trimmed. If you want the full output of anything else, add `# uto:raw` to the command.

**It tells you when the conversation has got too big.** Every message you send makes Claude re-read the entire conversation so far. Once that passes about 150k tokens (300k on a 1M-token window), Claude mentions, once, that it's a good moment to `/compact` (same task) or `/clear` (new task). On my machine, three quarters of all tokens were spent in conversations that were already that big, so this is the nudge that matters most.

**It makes `/compact` leave a smaller summary.** Everything after a compaction re-reads its summary on every call. UTO tells the summarizer what to keep (your goal, decisions, changed files, open errors, commands that worked, next steps) and what to drop (search results, dead ends, file contents it can re-read). Right after compaction it adds the git branch, uncommitted files and the last test result straight from disk, so the summary doesn't need to carry them. Your own `/compact` instructions still win.

**It shrinks MCP output without losing anything.** Pretty-printed JSON from MCP tools, and from shell commands like `gh api`, is minified, with every string and number kept exactly as written. A list of similar objects, like issues or search hits, is shown as a [TOON](https://toonformat.dev) table instead: field names once, then one comma-separated row per item. That's about half the size of minified JSON, and it's only used when it saves at least 20%.

**It keeps what it cuts.** Trimmed shell output is saved whole to a file in the plugin's data folder, and the trim note gives the path, so Claude can grep it instead of running the command again. An MCP result over about 10k tokens is saved the same way: Claude sees the first 2k tokens and the path.

**It remembers what broke, and what fixed it.** When a command fails, UTO notes the command and the error line, with paths and numbers blurred out so the same problem matches next time. If the same command later passes, it records what changed: a different command, or the files edited in between. Next time the same error shows up, Claude gets the old fix straight away instead of debugging from scratch. The lessons that came up most also show at the start of each new session in that project, as a short "known pitfalls" list. If a remembered fix is handed over and the same error comes straight back, that fix is dropped and the next one that works replaces it. One-off scripts (heredocs, `node -e`) aren't recorded, and a failure seen once and never again fades after 30 days. Anything that looks like a password or API key is removed before it's saved.

**It won't let a broken build ship.** Before `git push`, `npm publish`, `vercel`, `fly deploy`, `terraform apply` and similar commands, UTO checks whether your tests or build have passed since the last code change. If they haven't, or the last run failed, it stops the command and asks Claude to run the check first. A failed deploy usually costs far more tokens to clean up than a test run does. Editing docs doesn't count as a code change, but edits made through the shell (`sed -i`, `> file`, `git pull`) do. Deploy words inside a commit message or a heredoc are ignored. If you really want to ship anyway, tell Claude and it will add `# uto:ship` to the command.

**It asks before anything destructive.** `rm -rf` of `/`, `~` or the whole folder, `git reset --hard` over uncommitted work, `git clean -f`, `--no-verify`, force pushes to main or master, `kubectl delete`, `terraform destroy`, `docker compose down -v`, SQL `DROP TABLE` and `dd` to a disk are stopped until you say yes. Claude then reruns the command with `# uto:allow`. Words inside a commit message don't count, and `--force-with-lease` on a feature branch is fine.

**It keeps keys out of the conversation.** A prompt with something that looks like a real API key, token or private key is blocked before it's sent, because the conversation is saved to disk and re-sent on every call. Writing a key into a source file is stopped too, with a pointer to an environment variable. `.env` files, key files, tests and documentation examples like `AKIAIOSFODNN7EXAMPLE` are left alone. Add `uto:allow` to a prompt to send it anyway.

**It breaks retry loops.** When the same command fails with the same error 3 times in a session, Claude is told to stop and change the approach. At 5, it stops and asks you.

**It won't read generated files whole.** Reading all of `node_modules`, a cache, a lockfile, a source map, a minified file or git-ignored build output costs thousands of tokens for little. UTO points Claude to Grep instead. List your own folders or files in a `.claudeignore` at the project root, in `.gitignore` syntax, and they're treated the same way. A Read with a line range still goes through. A `grep -r` or `find` over the whole project, when it would also walk `node_modules` or `.venv`, is pointed to the Grep tool, `rg` or `--exclude-dir`.

**It doesn't read the same file twice.** If Claude tries to read a whole file again that hasn't changed, or one it just wrote, it's told the content is still in its context. After an edit, a compaction, or in a subagent, the read goes through. A whole read of a file over about 15k tokens is stopped once too, with an outline of its functions, classes and headings by line number, so Claude can read just the part it needs. Both only stop the first try, so Claude can always get the file if it really needs it.

**It keeps answers short without cutting corners.** Claude's final reply is the result and what you need to act on: no recap of every step, no narrated reasoning. It's told to think as hard as the task needs, not harder, and to back "done" with the actual test or build result. If an answer still runs past about 350 words of prose (code doesn't count), the next prompt carries a one-line note to keep it shorter.

**It remembers your tasks across `/compact`.** After a compaction, UTO re-adds your open tasks and the files edited in this session from the saved conversation, so the summary doesn't have to carry them.

**You can teach it things.** `/uto learn always run migrations before the tests` saves a note for this project, and it shows up at the start of every future session there. `/uto lessons` lists what it knows, and `/uto forget 3` or `/uto forget all` cleans up. These commands are handled before Claude reads your message, so they cost almost no tokens.

**It stays quiet the rest of the time.** The style reminder goes out every 4th prompt instead of every prompt, and subagents get three lines of instructions instead of a whole rulebook.

**It shows what's bloating your setup.** `/uto audit` lists your plugins by how many tokens each one loads on every call, and how often you used each in the last 30 days. It also reads the skill list Claude Code really sent, so plugins added through the Claude app or your organization show up too. With your yes for each one, it turns off the unused ones (`settings.json` is backed up first). `/uto autocompact` makes Claude Code compact on its own at about 150k tokens (300k on a 1M window) instead of near a full window. `/uto estimate` replays your own past sessions and tells you what UTO would have saved.

<br>

## What it saved on my sessions

I ran `/uto estimate` on my own logs: 17 sessions, 1,519 API calls and 1,096 shell commands. Here's what it reports for version 0.10.0.

| | Input tokens | Share of the bill* |
|---|---:|---:|
| Saved compared with caveman + ponytail | **~4.0 million (1.5%)** | 1.2% |
| Saved compared with no token plugin | **~0.25 million (0.1%)** | 0.1% |
| Shell outputs trimmed | 41 of 1,096 (4%), ~22,400 tokens removed | |
| Input spent in conversations over 150k tokens | **75.3%** | |
| If I had run `/compact` at every nudge | **~94 million (35%)** | **~9.9%** |

\* Weighted by Anthropic's relative prices: a cache read costs 0.1× fresh input, a cache write 1.25×, output 5×. Most of the input is cache reads, so the share of the bill is smaller than the share of tokens.

A few things surprised me:

- **Input is almost everything.** Output was only 0.5% of my tokens. Shorter answers are nice to read, but the real cost is the conversation being re-sent on every call.
- **Small things repeat.** Trimming ~22,400 tokens of shell output saved about 1.1 million, because each trimmed line would have been re-read by every later call until the next `/compact`.
- **The biggest win is behavioural.** Three quarters of my input went into conversations that were already huge. Compacting when UTO suggests it would have saved about ten times more than everything else combined. That's why the nudge exists. It isn't counted in the headline numbers, because it depends on you acting, and a summary keeps less detail than the full conversation.
- **Quality costs a little, on purpose.** Version 0.5.0 also trimmed file reads, diffs and searches, and claimed ~4.8 million saved against no plugin. That number came partly from hiding code Claude had asked to see, which led to reruns and guesses. 0.6.0 leaves deliberate reads whole, so the saving is smaller and honest. 0.9.0 went one step further: trimmed output now keeps the file or test name above each error and more of the error lines, so a few outputs are no longer worth trimming (41 instead of 49).
- **MCP output was already lean.** My 107 MCP results were small and not pretty-printed, so the lossless MCP shrinking saved nothing here. It pays off with servers that return big indented JSON.
- **After a compaction, ~76k tokens were left.** That's the median context right after my own `/compact` runs, and every later call re-reads it. 0.10.0 tells the summarizer to keep less. I can't measure that yet from old logs.

I also replayed every failed command in those logs through the error memory: 35 failures, and none was a repeat of an earlier one once one-off scripts are left out. So on my short history, the memory would barely have kicked in. That's expected. It pays off over weeks in the same project, when the same missing dependency or the same flaky test comes back. I'd rather tell you that than make up a number.

Your numbers will be different. Run `/uto estimate` and see.

<details>
<summary><b>Per-item numbers and how they were measured</b></summary>
<br>

| What | caveman + ponytail | UTO |
|---|---:|---:|
| Rules at session start | ~2,100 | ~520 |
| Reminder, averaged per prompt | ~123 | ~5 |
| Rules per subagent | ~1,930 | ~50 |

How the estimate works:
- Tokens are counted as characters ÷ 4.
- The script reads `~/.claude/projects/**/*.jsonl` and runs every logged shell output through the same trimming code the hook uses. The rule and reminder sizes come from the same code the hooks run.
- It counts how many later API calls would have re-read each saved token, stopping at the next compaction.
- The cost-weighted figures charge a removed token one cache write, then one cache read for each later call.
- The `/compact` figure replays each session as if you compacted whenever the hook would nudge. Each later call shrinks by what the compaction removed, down to the median context left after your own real compactions. Every simulated compaction is charged as one extra call: it reads the whole context, writes a summary and caches the new, smaller context.

It doesn't measure shorter answers or smaller diffs. For those, caveman and ponytail publish their own results:
- caveman-style output is 1.4 to 2.4× cheaper ([Adobe Research](https://arxiv.org/abs/2606.24083)).
- ponytail reports −45% tokens and −53% code.

</details>

<br>

## Commands

| | |
|---|---|
| `/uto full` | The default. Short, direct, complete sentences. |
| `/uto lite` | Concise, but in full sentences. |
| `/uto ultra` | As short as possible. |
| `/uto off` | Turns it off. `stop uto` and `normal mode` work too. |
| `/uto status` | Shows the current mode, and whether token-optimizer is running. |
| `/uto audit` | Lists your plugins by the tokens each one loads on every call and how often you used it; turns off the ones you pick. |
| `/uto autocompact [N|off]` | Shows or sets the auto-compact threshold (% of the window). Asks before changing `settings.json`. |
| `/uto lessons` | Lists what UTO has learned about this project. |
| `/uto learn <note>` | Saves a note that shows at the start of future sessions here. |
| `/uto forget <n>` | Removes lesson number n. `/uto forget all` removes them all. |
| `/uto estimate` | Replays your past sessions and estimates the savings. |
| `/uto gain` | Shows the savings measured on your machine, then token-optimizer's dashboard. |
| `/uto doctor` | Checks the setup: running vs. installed version, data folder, overlapping plugins, lesson health, whether trimmed output really reaches Claude, the auto-compact threshold. Read-only. |

Your mode is remembered between sessions. If another plugin already uses `/uto`, type `/ultimate-token-optimizer:uto` instead.

<br>

## Questions

<details>
<summary><b>Will Claude miss something important in trimmed output?</b></summary>
<br>

It can happen, which is why the trimming is careful:
- Error and warning lines are always kept, with the line before and two lines after each.
- Output under about 150 lines is left alone, apart from noise cleanup.
- A single long line, like a JSON response, is kept whole up to 20,000 characters. JSON is only minified, never cut short to save space.
- A set of sample failures from jest, pytest, cargo, tsc, eslint, go, npm, docker and `gh` is checked on every change, so a new noise filter can't start hiding real errors.
- File reads, diffs and searches Claude asked for are never trimmed below 2,000 lines.
- The note in the output tells Claude exactly how many lines it didn't see and how to get them.

The worst case is one extra command. If a command's full output matters, add `# uto:raw`.

</details>

<details>
<summary><b>Does it make Claude dumber?</b></summary>
<br>

It shouldn't, and it's built to do the opposite. One rule outranks all the others: results come first. Claude still reads what the task needs, runs the tests or the build before saying it's done, and spends tokens whenever saving them would risk a wrong answer. Before editing, it reads the code and its callers, fixes the root cause, and never weakens a test to make it pass. The error memory hands back fixes that worked before, and the deploy check stops a push when the tests are stale.

The token rules only cut words, never content. Security warnings, irreversible actions, questions to you, and anything saved to disk (code, comments, commits, docs) are always written normally. Output Claude asked for on purpose, and output from failed commands, is never trimmed.

</details>

<details>
<summary><b>Can the deploy check get in my way?</b></summary>
<br>

It only steps in when it has seen a test or build command in this project, and that command either failed last time or ran before your latest code edit. Edits through the shell, like `sed -i` or `git pull`, count as code edits; docs, logs and temp files don't. It only reacts to a real deploy command, never to the words "git push" inside a commit message, and `--dry-run` always passes. If it has never seen a check, it stays out of the way. When it does stop a command, Claude is told why and what to run. If you want to ship anyway, say so and Claude adds `# uto:ship`.

</details>

<details>
<summary><b>Where is the error memory kept?</b></summary>
<br>

In one small JSON file per project, in the plugin's data folder on your machine. Passwords, tokens and API keys are removed before anything is saved. Each project keeps at most 50 lessons. `/uto forget all` wipes them.

</details>

<details>
<summary><b>Is anything sent anywhere?</b></summary>
<br>

No. The hooks run locally, and `/uto audit`, `/uto estimate` and `/uto doctor` only read files on your machine. Only `/uto audit` and `/uto autocompact` can change `~/.claude/settings.json`, after you say yes, with a backup. There are no dependencies and no network calls.

</details>

<details>
<summary><b>Something seems off. How do I turn it off?</b></summary>
<br>

`/uto off` turns everything off: rules, trimming, nudges, error memory and the deploy check. `/plugin disable ultimate-token-optimizer@ultimate-token-optimizer` removes it completely. Every hook is built to fail silently, so a bug in UTO should never break your session.

</details>

<br>

## How it fits together

```
 SessionStart ───────────▶ session-start.js   the ~580-token rulebook · known pitfalls
                                              after /compact: branch, changed files, open tasks, last test
 UserPromptSubmit ───────▶ prompt-tick.js     /uto commands · reminders · /compact nudge · secret block
 PreCompact ─────────────▶ pre-compact.js     what the /compact summary keeps and drops
 PostToolUseFailure ─────▶ memory.js          remember the failure; hand back a known fix; loop guard
 PreToolUse ─────────────▶ guard.js           destructive commands · secrets in files · generated-file
                                              reads · unchanged re-reads · big reads · stale-test deploys
 PostToolUse(Bash|PS) ───▶ trim-bash.js       trims long output, saves the full copy · JSON as TOON
 PostToolUse(mcp__*) ────▶ trim-mcp.js        minifies MCP output or TOON tables · big results to a file
 SubagentStart ──────────▶ subagent-start.js  three lines for subagents
                           rules.js           the rule text, levels and mode, in one place
```

<details>
<summary><b>Working on it</b></summary>
<br>

There's no build step and there are no dependencies.

```bash
node scripts/check.js            # tests: rule size, modes, trimming, memory, hooks via bash, speed
node scripts/doctor.js           # health check of your install (read-only)
node scripts/version-check.js origin/master   # shipped files changed? then the version must go up
node scripts/estimate.js         # replay your sessions (--json for raw numbers)
node scripts/startup-audit.js    # start-up cost per plugin
claude plugin validate .         # manifest check
```

</details>

<br>

## What's next

- [x] One merged rulebook for caveman and ponytail
- [x] Shell output trimming, including PowerShell, with noise filters for installs and tests
- [x] A `/compact` nudge for oversized conversations
- [x] `/uto estimate`, which replays your real sessions
- [x] Error memory with known fixes, a pitfalls list at session start, and `/uto learn`
- [x] A pre-deploy check
- [x] Quality-first rules, and no trimming of deliberate reads or failed commands
- [x] Cost-weighted savings and a measured `/compact` estimate in `/uto estimate`
- [x] Crash-safe lesson storage, `/uto doctor`, savings measured live, and CI on Windows
- [ ] A proper benchmark: the same tasks run with and without UTO, comparing tokens, cost and whether the task still passes
- [x] Lossless shrinking of MCP output, and smaller `/compact` summaries with state re-injected afterwards
- [x] Guards for destructive commands, secrets, retry loops and generated-file reads; a window-aware `/compact` nudge
- [x] Re-read and big-read guards, tasks and edited files kept across `/compact`, shorter replies with proof of done
- [x] TOON tables for JSON, cut output kept on disk, outlines for big files
- [x] Repeat-output dedupe, passing-run summaries, library-frame and lockfile-diff folding, search guard
- [x] Unused-plugin audit (including plugins from the Claude app), `/uto autocompact`, a check that trims reach Claude, redacted output files
- [ ] Exact token counts in place of the characters ÷ 4 estimate

<br>

## Thanks

UTO stands on other people's work:
- The output rules are adapted from **[caveman](https://github.com/JuliusBrussee/caveman)** by Julius Brussee (Apache-2.0 / MIT).
- The code rules are adapted from **[ponytail](https://github.com/DietrichGebert/ponytail)** by Dietrich Gebert (MIT).
- **[token-optimizer](https://github.com/alexgreensh/token-optimizer)** by Alex Greenshpun does the measuring and caching. UTO calls it but doesn't include any of its code.
- The idea of trimming shell output came from RTK (Rust Token Killer).
- The guards, the loop guard, `.claudeignore`, the window-aware nudge, and the output file, TOON and outline features (after the Context Mode, MCP Compressor and jCodeMunch tools it bundles) adapt ideas from **[claude-god-mode](https://github.com/Itachi-1824/claude-god-mode)** (MIT), rewritten in plain Node.

See [`NOTICE`](NOTICE). UTO is released under the [MIT license](LICENSE).
