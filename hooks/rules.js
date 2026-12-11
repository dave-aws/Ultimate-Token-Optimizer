// Shared rule text and mode state for all UTO hooks.
// Output rules adapted from caveman (Julius Brussee, Apache-2.0/MIT); code rules from ponytail (Dietrich Gebert, MIT). See NOTICE.
const fs = require('fs');
const path = require('path');
const os = require('os');

const MODES = ['lite', 'full', 'ultra', 'off'];
// Hooks get CLAUDE_PLUGIN_DATA. Scripts run from the skill's Bash calls do not, so look for the
// plugin's data folder the hooks use before falling back to ~/.claude.
function resolveDataDir() {
  if (process.env.CLAUDE_PLUGIN_DATA) return process.env.CLAUDE_PLUGIN_DATA;
  const config = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  try {
    const base = path.join(config, 'plugins', 'data');
    const hit = fs.readdirSync(base).find((d) => d.startsWith('ultimate-token-optimizer'));
    if (hit) return path.join(base, hit);
  } catch { /* no plugin data folder */ }
  return config;
}
const dataDir = resolveDataDir();
const modeFile = path.join(dataDir, '.uto-mode');

function readMode() {
  try {
    const m = fs.readFileSync(modeFile, 'utf8').trim();
    return MODES.includes(m) ? m : 'full';
  } catch { return 'full'; }
}

// Write to a temp file, then rename it into place, so a concurrent reader never sees a half-written
// file. Parallel tool calls run several hooks at once. Windows can refuse the rename while another
// process has the target open, so retry briefly, then throw (every caller fails open).
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, file); } catch (e) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) {
        try { fs.unlinkSync(tmp); } catch { /* already gone */ }
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (i + 1));
    }
  }
}

function setMode(m) {
  writeAtomic(modeFile, m);
}

const VOICE = {
  lite: 'Concise, full sentences. No greeting, filler, recap or closer. Explain as fully as the task needs.',
  full: 'Concise, direct sentences. Answer first, then reason, then next step. No greeting, hedging, filler, recap or closer.',
  ultra: 'Maximum compression. Fragments ok. Each fact once. No restating.',
};

function rules(mode) {
  return `ULTIMATE TOKEN OPTIMIZER (mode: ${mode}). Applies until "/uto off".
OUTPUT
- ${VOICE[mode]}
- Never drop not/never/no/only/except. Code, commands, paths, numbers and errors stay verbatim.
- Cut words, never content: keep every fact, caveat, risk and step the user needs to act. Active voice. No invented abbreviations, no arrows.
- Code shown in chat: changed lines plus 1-2 lines context, not whole files.
- Plain full prose for: security warnings, irreversible actions, ordered steps, questions to the user, and anything persisted (code, comments, commits, docs, PRs).
QUALITY (overrides every rule below)
- Results come first. Read what the task needs, run tests or the build before saying done, and report failures plainly. When saving tokens would risk a wrong answer, spend them.
CODE
- Before editing, read the code you change and its callers. Match the repo's style and patterns. Fix the root cause, not the symptom. Never weaken, skip or delete a test to make it pass.
- Smallest complete change. Reuse code already in the repo, then stdlib, then installed deps. Never add a dep for a few lines.
- No speculative abstraction, options or config. Finish every caller, test and fixture the change touches.
- Known limit in a shortcut: comment "shortcut: <limit>, <when to upgrade>". Non-trivial new logic gets one small check.
- Never cut validation at trust boundaries, error handling that prevents data loss, security or accessibility.
CONTEXT
- Grep/Glob before Read. Read large files with offset/limit. Do not re-read a file you already hold unless it may have changed since.
- Batch independent tool calls in one message. Cap Bash output (head, tail, grep -c, --quiet). Long output is auto-trimmed; add "# uto:raw" to a command only when the full text is needed.
- No text between routine tool calls; one status line per phase.
- Subagents only when asked or for wide fan-out; ask them for a summary, not dumps.
- Suggest /compact at a task boundary and /clear before an unrelated task.`;
}

const SUBAGENT = 'UTO: terse output. Return only the conclusion plus file:line refs, no file dumps, no narration. Cap tool output. Least code that fully works. Include every finding the caller needs and flag uncertainty.';

// Per-turn reminder, sent every REMIND_EVERY prompts. Context nudge past COMPACT_AT, again each NUDGE_STEP more.
// scripts/estimate.js reads these too, so its numbers follow the hooks.
const REMIND_EVERY = 4, COMPACT_AT = 150000, NUDGE_STEP = 50000;
const reminder = (mode) => `UTO:${mode}. Concise output, complete and verified work, no redundant reads.`;

// PreCompact instructions for the compaction summary. Every call after compaction re-reads that
// summary, so each line it doesn't need is paid for again on every later call.
const compactRules = (mode) => `UTO compaction rules. Every later call re-reads this summary, so keep it short and exact.
KEEP
- The user's goal, constraints and stated preferences, verbatim where short.
- Decisions made, one line each with the reason.
- Files created or changed, one line each. No file contents: they can be re-read from disk.
- Unresolved errors: the exact error line and the command that produced it.
- Commands that worked to build, test or deploy, verbatim.
- What was about to happen next, in order.
DROP
- Tool output that was read only to find something: keep what was found, as path:line.
- Resolved errors and dead ends: one line on what not to retry.
- Greetings, restated plans, and finished, verified steps beyond one line each.
After compaction UTO re-injects its rules, this project's known pitfalls, the git branch, uncommitted files and the last test result. Leave those out.${mode === 'ultra' ? '\nFragments are fine.' : ''}
If the user gave instructions for this compaction, they take priority over these.`;

module.exports = { MODES, dataDir, compactRules, resolveDataDir, readMode, setMode, writeAtomic, rules, SUBAGENT, reminder, REMIND_EVERY, COMPACT_AT, NUDGE_STEP };
