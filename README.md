<div align="center">

<img src="assets/hero.svg" width="100%" alt="Ultimate Token Optimizer: short answers, small diffs, lean context. One plugin for Claude Code. −80% rules at session start, −93% per-prompt reminders, −79% long shell output.">

<br><br>

[![check](https://github.com/dave-aws/Ultimate-Token-Optimizer/actions/workflows/check.yml/badge.svg)](https://github.com/dave-aws/Ultimate-Token-Optimizer/actions/workflows/check.yml)
![version](https://img.shields.io/badge/version-0.3.0-d48a2c?style=flat-square)
![Claude Code plugin](https://img.shields.io/badge/Claude_Code-plugin-1b1d26?style=flat-square)
![dependencies](https://img.shields.io/badge/dependencies-0-6a83c4?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-6a83c4?style=flat-square)

**[Install](#install) · [What it does](#what-it-does) · [Numbers](#the-numbers) · [Commands](#commands) · [How it works](#how-it-works) · [Roadmap](#roadmap)**

</div>

<br>

Claude Code spends tokens in three places: **before you type**, **in every answer**, and **across the whole chat**. Most token plugins fix one of them. Stack a few, and their rulebooks start costing more than they save.

**Ultimate Token Optimizer (UTO)** merges the output rules of [caveman](https://github.com/JuliusBrussee/caveman) and the code rules of [ponytail](https://github.com/DietrichGebert/ponytail) into one rule block of about 400 tokens. It trims long shell output before Claude reads it, and it shows which plugins inflate your session before you type a word.

<br>

## Install

```
/plugin marketplace add dave-aws/Ultimate-Token-Optimizer
/plugin install ultimate-token-optimizer@ultimate-token-optimizer
```

Then restart Claude Code. Node must be on `PATH`. Without Node, the hooks do nothing and never block a session.

> [!TIP]
> Already using caveman or ponytail? Disable them, so the same rules don't load twice. UTO warns you once if they're still on.
> ```
> /plugin disable caveman@caveman
> /plugin disable ponytail@ponytail
> ```
> Keep [token-optimizer](https://github.com/alexgreensh/token-optimizer) installed. UTO uses it for read caching, compaction and the `/uto gain` dashboard.

<br>

## What it does

<table>
<tr>
<td width="50%" valign="top">

### 1 · One lean rule block
Answer first, no filler, keep every *not*, and leave code and errors verbatim. Make the smallest complete change and reuse before writing. Grep before Read, and never re-read a file you just edited.

**~410 tokens**, instead of the ~2,100 that caveman and ponytail load together.

</td>
<td width="50%" valign="top">

### 2 · Shell output, trimmed
A `PostToolUse` hook shrinks what Claude *sees* from Bash. It strips ANSI colour, collapses progress bars and folds repeated lines. For long output it keeps the head, the tail **and every error line in between**.

The command itself is never changed. Add `# uto:raw` to any command to see the full output.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 3 · Quieter reminders
A one-line reminder keeps the style from drifting. Every reminder stays in the chat history, so UTO sends one **every 4th prompt**, not every prompt. Subagents get a 3-line rule instead of a ~1,900-token rulebook.

</td>
<td width="50%" valign="top">

### 4 · Startup audit
`/uto audit` ranks every enabled plugin by the tokens it adds before you type, and lists what to trim. It only reads your setup and never disables anything on its own.

</td>
</tr>
</table>

<br>

## The numbers

<img src="assets/savings.svg" width="100%" alt="Bar chart. All injected rules, one session: 14,800 tokens without UTO, 1,000 with. One git log --stat -n 60: 7,500 at Claude Code's built-in cap, 1,600 with UTO. Rules loaded at session start: 2,100 vs 410. Rules sent to each subagent: 1,930 vs 55.">

<details>
<summary><b>Data tables and method</b></summary>
<br>

Tokens are estimated as characters ÷ 4, measured on Windows 11 with caveman 5.1.0 and ponytail 5. Run `node scripts/check.js` to reproduce the trimming figures.

**Injected rules**

| | caveman + ponytail | UTO | Saved |
|---|---:|---:|---:|
| Session start | ~2,100 | **~410** | −80% |
| Per prompt (average) | ~123 | **~9** | −93% |
| Per subagent | ~1,930 | **~55** | −97% |
| One session: 40 prompts, 4 subagents | ~14,800 | **~1,000** | −93% |

**Shell output** (real commands)

| Command | Raw | Claude Code's built-in 30k-char cap | UTO |
|---|---:|---:|---:|
| `git log --stat -n 60` | ~30,700 | ~7,500 | **~1,600** |
| `find` over a 2,000-file repo | ~53,200 | ~7,500 | **~1,700** |
| `ls -laR` | ~7,100 | ~7,100 | **~1,200** |
| `git status`, short output | ~25 | ~25 | ~25 *(untouched)* |

**Answers and code.** UTO uses caveman's and ponytail's rules, so their published results are the best guide. These are their figures, not measured for UTO:
- caveman-style output is 1.4 to 2.4× cheaper across eight models ([Adobe Research](https://arxiv.org/abs/2606.24083)).
- ponytail reports −45% tokens and −53% code.

</details>

> [!NOTE]
> **What these numbers don't say.**
> - Repeated input is mostly cached and billed at a lower rate, so the saving shows mostly as *context window* space, meaning later compaction and longer useful sessions, more than as dollars.
> - Trimmed output hides the middle of long listings. Claude is told how many lines were dropped and how to get them back, but that can cost an extra call.
> - No end-to-end task benchmark has been run yet. It's the first item on the [roadmap](#roadmap).

<br>

## Commands

| Command | Effect |
|---|---|
| `/uto full` | The default: terse, fragments allowed |
| `/uto lite` | Concise, full sentences |
| `/uto ultra` | Maximum compression |
| `/uto off` | Turn it off. `stop uto` and `normal mode` also work. |
| `/uto status` | Current mode, and whether token-optimizer is active |
| `/uto audit` | Start-up token ranking and trim list (read-only) |
| `/uto gain` | Savings dashboard, through token-optimizer |

The mode persists across sessions. If another plugin already owns `/uto`, use `/ultimate-token-optimizer:uto`.

**Never compressed, at any level:** negations, code, commands, paths, numbers and error text; security warnings, irreversible actions and questions to you; and anything written to disk, such as code comments, commits, docs and PRs.

<br>

## How it works

```
 SessionStart ───────▶ session-start.js   one ~410-token rule block (+ overlap warning)
 UserPromptSubmit ───▶ prompt-tick.js     /uto <mode> switching; reminder every 4th prompt
 PostToolUse(Bash) ──▶ trim-bash.js       shrink long output before Claude reads it
 SubagentStart ──────▶ subagent-start.js  3-line brevity rule
                       rules.js           single source of truth: rule text, levels, mode
```

Every hook fails open: on any error it exits 0 with no output, and Claude Code carries on as if UTO weren't there.

<details>
<summary><b>Develop</b></summary>
<br>

No build step, no dependencies.

```bash
node scripts/check.js            # self-check: rule budget, modes, trimming, fail-open
node hooks/session-start.js      # print the rule block
node scripts/startup-audit.js    # audit your own setup
claude plugin validate .         # manifest check
```

To test one hook without touching your real mode file:
```bash
CLAUDE_PLUGIN_DATA=$(mktemp -d) sh -c 'echo "{\"prompt\":\"/uto ultra\"}" | node hooks/prompt-tick.js'
```

</details>

<br>

## Roadmap

- [x] One merged rule block for caveman and ponytail
- [x] Startup audit
- [x] Shell output trimming (inspired by RTK, Rust Token Killer)
- [x] Reminder every 4th prompt
- [ ] End-to-end benchmark: the same tasks run with caveman + ponytail and with UTO, comparing tokens, cost and pass rate
- [ ] Command-aware filters: failures only for test runners, stat plus hunks for `git diff`, summaries for package installs
- [ ] MCP output trimming
- [ ] Exact tokenizer counts in place of chars ÷ 4

<br>

## Credits

- Output rules adapted from **[caveman](https://github.com/JuliusBrussee/caveman)** by Julius Brussee (Apache-2.0 / MIT).
- Code rules adapted from **[ponytail](https://github.com/DietrichGebert/ponytail)** by Dietrich Gebert (MIT).
- Measurement and read caching by **[token-optimizer](https://github.com/alexgreensh/token-optimizer)** by Alex Greenshpun. UTO invokes it when installed and never bundles it.

See [`NOTICE`](NOTICE). Released under the [MIT license](LICENSE).
