// Shared rule text and mode state for all UTO hooks.
// Output rules adapted from caveman (Julius Brussee, Apache-2.0/MIT); code rules from ponytail (Dietrich Gebert, MIT). See NOTICE.
const fs = require('fs');
const path = require('path');
const os = require('os');

const MODES = ['lite', 'full', 'ultra', 'off'];
const dataDir = process.env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), '.claude');
const modeFile = path.join(dataDir, '.uto-mode');

function readMode() {
  try {
    const m = fs.readFileSync(modeFile, 'utf8').trim();
    return MODES.includes(m) ? m : 'full';
  } catch { return 'full'; }
}

function setMode(m) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(modeFile, m);
}

const VOICE = {
  lite: 'Concise, full sentences. No greeting, hedging, recap or closer.',
  full: 'Terse. Answer first, then reason, then next step. Fragments ok, articles optional. No greeting, hedging, filler words, recap or closer.',
  ultra: 'Maximum compression. Fragments. One word when one word is enough. Each fact once. No restating.',
};

function rules(mode) {
  return `ULTIMATE TOKEN OPTIMIZER (mode: ${mode}). Applies until "/uto off".
OUTPUT
- ${VOICE[mode]}
- Never drop not/never/no/only/except. Code, commands, paths, numbers and errors stay verbatim.
- Max 20 words per sentence. Active voice. No invented abbreviations, no arrows.
- Code shown in chat: changed lines plus 1-2 lines context, not whole files.
- Plain full prose for: security warnings, irreversible actions, ordered steps, questions to the user, and anything persisted (code, comments, commits, docs, PRs).
CODE
- Smallest complete change. Reuse code already in the repo, then stdlib, then installed deps. Never add a dep for a few lines.
- No speculative abstraction, options or config. Finish every caller, test and fixture the change touches.
- Known limit in a shortcut: comment "shortcut: <limit>, <when to upgrade>". Non-trivial new logic gets one small check.
- Never cut validation at trust boundaries, error handling that prevents data loss, security or accessibility.
CONTEXT
- Grep/Glob before Read. Read large files with offset/limit. Never re-read a file you just edited or already hold.
- Batch independent tool calls in one message. Cap Bash output (head, tail, grep -c, --quiet). Long output is auto-trimmed; add "# uto:raw" to a command only when the full text is needed.
- No text between routine tool calls; one status line per phase.
- Subagents only when asked or for wide fan-out; ask them for a summary, not dumps.
- Suggest /compact at a task boundary and /clear before an unrelated task.`;
}

const SUBAGENT = 'UTO: terse output. Return only the conclusion plus file:line refs, no file dumps, no narration. Cap tool output. Least code that fully works.';

module.exports = { MODES, readMode, setMode, rules, SUBAGENT };
