<div align="center">

<img src=".claude-plugin/icon.png" width="128" alt="Ultimate Token Optimizer icon">

# Ultimate Token Optimizer

**One Claude Code plugin for short answers, small code changes and a lean context window.**

It combines the best rules from [caveman](https://github.com/JuliusBrussee/caveman) and [ponytail](https://github.com/DietrichGebert/ponytail) into one compact block. It adds rules for using context carefully, and it measures which plugins inflate your session before you type anything.

![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)
![deps](https://img.shields.io/badge/dependencies-0-brightgreen?style=flat-square)
![check](https://github.com/dave-aws/Ultimate-Token-Optimizer/actions/workflows/check.yml/badge.svg)

</div>

---

## Why

Tokens get spent in three places, and most token plugins cover only one:

| Where | What fills it | Who usually handles it |
|---|---|---|
| **Session start** | Skill and command descriptions, MCP tool lists, hook-injected rules | Nobody. Every plugin you add makes it bigger. |
| **Each answer** | Long prose, whole files pasted into chat, extra code | caveman (prose), ponytail (code) |
| **The whole chat** | Files read twice, huge command output, verbose subagent reports, late compaction | token-optimizer (hooks), but only partly |

Running caveman and ponytail side by side works, but each loads its own full rulebook at start-up, on every prompt and in every subagent. **UTO loads one merged rulebook, about a fifth of their combined size, and adds the missing third layer.**

## How much it saves

Measured on Windows 11 with caveman 5.1.0 and ponytail 5. These figures cover the text the hooks inject, not the model's answers. Characters are divided by 4 to estimate tokens. Reproduce with the commands in [Develop](#develop).

| Injected context | caveman + ponytail | **UTO** | Saved |
|---|---:|---:|---:|
| Session start | ~2,100 tokens | **~410** | **−80%** |
| Every prompt | ~123 | **~9** (36, every 4th prompt) | **−93%** |
| Every subagent | ~1,930 | **~55** | **−97%** |

**Example session:** 40 prompts and 4 subagents.
- caveman + ponytail inject about **14,800 tokens** of instructions.
- UTO injects about **1,000 tokens**.
- That is roughly **13,800 tokens** of context window you get back.

**Shell output.** Long Bash output is trimmed before Claude reads it. These figures are real commands measured with `hooks/trim-bash.js`:

| Command | Raw output | Claude Code's built-in 30k-char cap | **UTO** |
|---|---:|---:|---:|
| `git log --stat -n 60` | ~30,700 tok | ~7,500 | **~1,600** |
| `find` over a 2k-file repo | ~53,200 tok | ~7,500 | **~1,700** |
| `ls -laR` | ~7,100 tok | ~7,100 | **~1,200** |
| `git status`, short output | ~25 tok | ~25 | ~25 (untouched) |

On a 1,000-line test log with one error in the middle, the self-check cuts 89% and still keeps the error line.

The rules themselves cut answer length and code size. UTO uses the same rules as caveman and ponytail, so their own published benchmarks are the best guide. Those are their figures, not measured for UTO:
- caveman-style output is **1.4 to 2.4× cheaper** across eight models ([Adobe Research](https://arxiv.org/abs/2606.24083)).
- ponytail reports **−45% tokens and −53% code** against no skill.

> **Honest caveats**
> - Most repeated input is cached and billed at a lower rate. The saving shows mostly as **context window space**, meaning later compaction and longer useful sessions, and less as raw dollars.
> - The subagent rule is 3 lines instead of a full rulebook. That's a deliberate trade, but subagents get less guidance than they would under caveman.
> - Trimmed output hides the middle of long listings. Claude sees a marker saying how many lines were dropped and how to get them (`grep`, `sed -n`, or `# uto:raw`). That can cost an extra call when the omitted part mattered.
> - None of this has been benchmarked end to end against real tasks yet. See the [Roadmap](#roadmap).

## What it does

**1. Session start: one block, under 600 tokens.**
Output rules (answer first, no filler, keep every *not*, code and errors verbatim), code rules (smallest complete change, reuse before writing, no speculative abstraction) and context rules arrive in one hook. If caveman or ponytail is still enabled, UTO says so once, so you don't pay twice.

**2. Prompts: a one-line reminder, every 4th prompt.**
`UTO:full. Terse, least code, no re-reads, capped tool output.` Every reminder stays in the chat history, so UTO sends one on every 4th prompt instead of every prompt. Rules are also re-injected after `/compact`, because SessionStart fires again.

**3. Shell output trimming, inspired by RTK (Rust Token Killer).**
A `PostToolUse` hook rewrites what Claude *sees* from Bash. The command itself is never changed, so permissions and exit codes are untouched.
- Strips ANSI colour codes.
- Collapses progress bars to their final state.
- Folds repeated lines into `line  [×N]`.
- Cuts lines over 400 characters.
- Output over 150 lines keeps the first 40 lines, the last 60, and up to 25 error, fail or warn lines from the middle.
- Add `# uto:raw` to any command to see everything.

**4. The whole chat: context discipline.**
- Grep before Read.
- Read big files in slices.
- Never re-read a file just edited.
- Batch independent tool calls.
- Cap shell output.
- Ask subagents for a conclusion, not a dump.
- Suggest `/compact` at task boundaries and `/clear` between unrelated tasks.

When [token-optimizer](https://github.com/alexgreensh/token-optimizer) is installed, its hooks add read caching, refetch guarding and smarter compaction. UTO calls it and does not copy it.

**5. Startup audit: find what is bloating your session.**
`/uto audit` ranks each enabled plugin by the start-up tokens it adds and lists trim candidates. It only reads and never disables anything on its own.

```
plugin                                              ~tokens  items  mcp
caveman@caveman                                     1530     26     0
ponytail@ponytail                                   480      6      0
token-optimizer@alexgreensh-token-optimizer         398      10     0
...
```

## Install

```
/plugin marketplace add dave-aws/Ultimate-Token-Optimizer
/plugin install ultimate-token-optimizer@ultimate-token-optimizer
```

Then start a new session.

**Recommended:** disable the hooks or plugins it replaces, so their rules aren't injected twice:
```
/plugin disable caveman@caveman
/plugin disable ponytail@ponytail
```
Keep token-optimizer, because UTO uses it for measurement and read caching. Requires Node on `PATH`. If Node is missing, the hooks do nothing and never block a session.

## Use

| Command | Effect |
|---|---|
| `/uto full` | The default: terse, fragments allowed |
| `/uto lite` | Concise, full sentences |
| `/uto ultra` | Maximum compression |
| `/uto off` | Turn it off. `stop uto` and `normal mode` also work. |
| `/uto status` | Current mode, and whether token-optimizer is active |
| `/uto audit` | Read-only start-up token ranking and trim list |
| `/uto gain` | Savings dashboard, through token-optimizer |

The mode persists across sessions. If another plugin already uses `/uto`, the command becomes `/ultimate-token-optimizer:uto`.

**Never compressed, at any level:**
- negations, code, commands, paths, numbers and error text
- security warnings, irreversible actions and questions to you
- anything written to disk, such as code comments, commits, docs and PRs

## How it works

```
hooks/rules.js           single source of truth: rule text, levels, mode state
hooks/session-start.js   SessionStart     → full rule block (+ overlap note)
hooks/prompt-tick.js     UserPromptSubmit → reminder every 4th prompt; handles /uto <mode>
hooks/trim-bash.js       PostToolUse(Bash) → trims long output Claude sees
hooks/subagent-start.js  SubagentStart    → 3-line brevity rule
skills/uto/              /uto status | audit | gain; reference.md loads only on demand
scripts/startup-audit.js read-only plugin cost ranking
```

All hooks fail open. On any error they exit 0 with no output.

## Develop

No build step and no dependencies.

```
node scripts/check.js                 # self-check: budget, mode switching, overlap note, fail-open
node hooks/session-start.js           # print the rule block
node scripts/startup-audit.js         # audit your own setup
claude plugin validate .              # manifest check
```

To test one hook without touching your real mode file:
```
CLAUDE_PLUGIN_DATA=$(mktemp -d) sh -c 'echo "{\"prompt\":\"/uto ultra\"}" | node hooks/prompt-tick.js'
```

## Roadmap

- [ ] **End-to-end benchmark.** Run the same task set with caveman + ponytail and then with UTO, and compare total tokens, cost and pass rate.
- [ ] **Exact counting.** Use real tokenizer counts in place of chars/4.
- [ ] **Audit coverage.** Measure MCP tool schemas and hook-injected text per plugin; the audit counts only descriptions today.
- [x] **Reminder cadence.** Send the reminder every 4th prompt.
- [x] **Shell output trimming** (inspired by RTK).
- [ ] **Command-aware filters.** Test runners: show only failures. `git diff`: show stat plus hunks. Package installs: show the summary.
- [ ] **MCP output trimming.** `updatedToolOutput` also works for MCP tools, but cutting JSON needs care.

## Credits

- Output rules: adapted from **caveman** by Julius Brussee (Apache-2.0 / MIT).
- Code rules: adapted from **ponytail** by Dietrich Gebert (MIT).
- Measurement and caching: **token-optimizer** by Alex Greenshpun. It is invoked when installed and is never bundled.

See [`NOTICE`](NOTICE). UTO is released under the [MIT license](LICENSE).
