<div align="center">

<img src="assets/hero.svg" width="100%" alt="Ultimate Token Optimizer: short answers, small diffs, lean context. One plugin for Claude Code.">

<br><br>

[![check](https://github.com/dave-aws/Ultimate-Token-Optimizer/actions/workflows/check.yml/badge.svg)](https://github.com/dave-aws/Ultimate-Token-Optimizer/actions/workflows/check.yml)
![version](https://img.shields.io/badge/version-0.4.0-d48a2c?style=flat-square)
![dependencies](https://img.shields.io/badge/dependencies-0-6a83c4?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-6a83c4?style=flat-square)

</div>

<br>

## Why I made this

I had three token-saving plugins installed in Claude Code at once: caveman for shorter answers, ponytail for smaller code changes, and token-optimizer for measuring. Each one was good on its own. Together, they were loading about 2,100 tokens of rules into every session before I'd typed anything, re-sending reminders on every prompt, and pasting full rulebooks into every subagent.

So I merged the parts I actually wanted into one small plugin and added a few things none of them did. Then I wrote a script that replays my real session logs, to check whether it helps and by how much.

It does help. It's not magic. The honest numbers are [below](#what-it-saved-on-my-sessions).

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

**It keeps one short rulebook instead of three long ones.** Claude is told to answer first and skip the filler, to make the smallest change that fully works, to search before reading files and never re-read one it just edited. It never shortens anything that matters: code, error messages, paths, numbers, warnings, or a "not". The whole thing is about 410 tokens.

**It trims long command output before Claude reads it.** When a command prints hundreds of lines, Claude rarely needs all of them, but every line stays in the conversation and gets re-sent on every later turn. UTO keeps:
- the start and the end of the output,
- every line in between that looks like an error or a warning,
- a note saying what it dropped.

It also strips colour codes, collapses progress bars and folds repeated lines. It removes the obvious noise from `pip install`, `npm`, `cargo`, test runners and `git clone`. The command itself still runs exactly as written. If you want the full output, add `# uto:raw` to the command.

**It tells you when the conversation has got too big.** Every message you send makes Claude re-read the entire conversation so far. Once that passes about 150k tokens, Claude mentions, once, that it's a good moment to `/compact` (same task) or `/clear` (new task). On my machine, three quarters of all tokens were spent in conversations that were already that big, so this is the nudge that matters most.

**It stays quiet the rest of the time.** The style reminder goes out every 4th prompt instead of every prompt, and subagents get three lines of instructions instead of a whole rulebook.

**It shows what's bloating your setup.** `/uto audit` lists your plugins by how many tokens each one loads before you type. `/uto estimate` replays your own past sessions and tells you what UTO would have saved. Both only read; neither changes anything.

<br>

## What it saved on my sessions

I ran `/uto estimate` on my own logs: 13 sessions, 1,353 API calls and 987 shell commands. Here's what it reports.

| | |
|---|---|
| Shell outputs that would be trimmed | 110 of 987 (11%) |
| Tokens removed from those outputs | ~69,000 |
| Input tokens saved overall, compared with caveman + ponytail | **~8.1 million (3.4%)** |
| Input tokens saved overall, compared with no token plugin | **~4.8 million (2.0%)** |
| Share of all input spent in conversations over 150k tokens | **75%** |

A few things surprised me:

- **Input is almost everything.** Output was only 0.5% of my tokens. Shorter answers are nice to read, but the real cost is the conversation being re-sent on every call.
- **Small things repeat.** Trimming 69k tokens of shell output saved about 5.4 million tokens, because each trimmed line would have been re-read by every later call until the next `/compact`.
- **The biggest win is behavioural.** 75% of my input went into conversations that were already huge. Compacting earlier would beat every other trick here. That's why the nudge exists.

Your numbers will be different. Run `/uto estimate` and see.

<details>
<summary><b>Per-item numbers and how they were measured</b></summary>
<br>

<img src="assets/savings.svg" width="100%" alt="Bar chart, per item. All injected rules over one session of 40 prompts and 4 subagents: 14,800 tokens without UTO, 1,000 with. One git log --stat -n 60: 7,500 at Claude Code's built-in cap, 1,600 with UTO. Rules loaded at session start: 2,100 vs 410. Rules sent to each subagent: 1,930 vs 55.">

| What | caveman + ponytail | UTO |
|---|---:|---:|
| Rules at session start | ~2,100 | ~410 |
| Reminder, averaged per prompt | ~123 | ~9 |
| Rules per subagent | ~1,930 | ~55 |

| Command | Built-in 30k-char cap | UTO |
|---|---:|---:|
| `git log --stat -n 60` | ~7,500 | ~1,600 |
| `find` over a 2,000-file repo | ~7,500 | ~1,700 |
| `ls -laR` | ~7,100 | ~1,200 |

How the estimate works:
- Tokens are counted as characters ÷ 4.
- The script reads `~/.claude/projects/**/*.jsonl` and runs every logged shell output through the same trimming code the hook uses.
- It counts how many later API calls would have re-read each saved token, stopping at the next compaction.
- Most re-reads are cache reads, which are billed at a fraction of normal input. So read the savings as *room in the context window* first and as *money* second.

It doesn't measure shorter answers or smaller diffs. For those, caveman and ponytail publish their own results:
- caveman-style output is 1.4 to 2.4× cheaper ([Adobe Research](https://arxiv.org/abs/2606.24083)).
- ponytail reports −45% tokens and −53% code.

</details>

<br>

## Commands

| | |
|---|---|
| `/uto full` | The default. Short and direct. |
| `/uto lite` | Concise, but in full sentences. |
| `/uto ultra` | As short as possible. |
| `/uto off` | Turns it off. `stop uto` and `normal mode` work too. |
| `/uto status` | Shows the current mode, and whether token-optimizer is running. |
| `/uto audit` | Lists your plugins by the tokens each one loads at start-up. |
| `/uto estimate` | Replays your past sessions and estimates the savings. |
| `/uto gain` | Opens token-optimizer's savings dashboard. |

Your mode is remembered between sessions. If another plugin already uses `/uto`, type `/ultimate-token-optimizer:uto` instead.

<br>

## Questions

<details>
<summary><b>Will Claude miss something important in trimmed output?</b></summary>
<br>

It can happen, which is why the trimming is careful:
- Error and warning lines are always kept.
- Output under about 150 lines is left alone, apart from noise cleanup.
- The note in the output tells Claude exactly how many lines it didn't see and how to get them.

The worst case is one extra command. If a command's full output matters, add `# uto:raw`.

</details>

<details>
<summary><b>Does it make Claude dumber?</b></summary>
<br>

It shouldn't. The rules are about *how* Claude writes, not how much it thinks. Security warnings, irreversible actions, questions to you, and anything saved to disk (code, comments, commits, docs) are always written normally.

</details>

<details>
<summary><b>Is anything sent anywhere?</b></summary>
<br>

No. The hooks run locally, and `/uto audit` and `/uto estimate` only read files on your machine. There are no dependencies and no network calls.

</details>

<details>
<summary><b>Something seems off. How do I turn it off?</b></summary>
<br>

`/uto off` turns everything off: rules, trimming and nudges. `/plugin disable ultimate-token-optimizer@ultimate-token-optimizer` removes it completely. Every hook is built to fail silently, so a bug in UTO should never break your session.

</details>

<br>

## How it fits together

```
 SessionStart ───────────▶ session-start.js   the ~410-token rulebook
 UserPromptSubmit ───────▶ prompt-tick.js     /uto modes · reminder every 4th prompt · /compact nudge
 PostToolUse(Bash|PS) ───▶ trim-bash.js       trims long output before Claude reads it
 SubagentStart ──────────▶ subagent-start.js  three lines for subagents
                           rules.js           the rule text, levels and mode, in one place
```

<details>
<summary><b>Working on it</b></summary>
<br>

There's no build step and there are no dependencies.

```bash
node scripts/check.js            # tests: rule size, modes, trimming, nudge, fail-safe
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
- [ ] A proper benchmark: the same tasks run with and without UTO, comparing tokens, cost and whether the task still passes
- [ ] Trimming for MCP tool output
- [ ] Exact token counts in place of the characters ÷ 4 estimate

<br>

## Thanks

UTO stands on other people's work:
- The output rules are adapted from **[caveman](https://github.com/JuliusBrussee/caveman)** by Julius Brussee (Apache-2.0 / MIT).
- The code rules are adapted from **[ponytail](https://github.com/DietrichGebert/ponytail)** by Dietrich Gebert (MIT).
- **[token-optimizer](https://github.com/alexgreensh/token-optimizer)** by Alex Greenshpun does the measuring and caching. UTO calls it but doesn't include any of its code.
- The idea of trimming shell output came from RTK (Rust Token Killer).

See [`NOTICE`](NOTICE). UTO is released under the [MIT license](LICENSE).
