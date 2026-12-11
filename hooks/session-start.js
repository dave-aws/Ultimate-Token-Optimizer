#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');

// Plugins whose injected rules UTO already covers; running both loads the rules twice.
function overlaps() {
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const on = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).enabledPlugins || {};
    return Object.keys(on).filter((k) => on[k] && /^(caveman|ponytail)@/.test(k));
  } catch { return []; }
}

// After compaction: the current state, read from disk, so the summary doesn't have to carry it
// (pre-compact.js tells the summarizer to leave it out).
function afterCompact(cwd) {
  const lines = [];
  try {
    const out = require('child_process').execFileSync('git', ['status', '--porcelain', '-b'], { cwd, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n');
    const branch = (out.shift() || '').replace(/^## /, '').split('...')[0];
    const files = out.map((l) => l.slice(3)).filter(Boolean);
    const more = files.length > 15 ? ` (+${files.length - 15} more)` : '';
    lines.push(`- Branch ${branch}. ${files.length ? `Uncommitted: ${files.slice(0, 15).join(', ')}${more}.` : 'No uncommitted changes.'}`);
  } catch { /* not a git repo */ }
  try {
    const db = require('./memory').load(cwd), c = db.lastCheck;
    if (c) lines.push(`- Last check \`${c.cmd.replace(/\s+/g, ' ').slice(0, 120)}\` ${c.ok ? 'passed' : 'FAILED'}${db.lastEdit > c.at ? ', and files changed since' : ''}.`);
  } catch { /* fail open */ }
  return lines.length ? `AFTER COMPACTION (current, from disk):\n${lines.join('\n')}` : '';
}

function main(input) {
  try {
    const { readMode, rules } = require('./rules');
    const mode = readMode();
    if (mode !== 'off') {
      const cwd = input.cwd || process.cwd();
      const dup = overlaps();
      const note = dup.length ? `\nNOTE: ${dup.join(', ')} also enabled and inject overlapping rules. Mention once: "/uto audit" to trim.` : '';
      let pitfalls = '', state = '';
      try { pitfalls = require('./memory').digest(cwd); } catch { /* fail open */ }
      if (input.source === 'compact') state = afterCompact(cwd);
      require('./emit')('SessionStart', [rules(mode) + note, pitfalls, state].filter(Boolean).join('\n'));
    }
  } catch { /* fail open */ }
  process.exit(0);
}

// Run by hand in a terminal there is no input to wait for.
if (process.stdin.isTTY) main({});
else {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    let input = {};
    try { input = JSON.parse(raw || '{}'); } catch { /* no input */ }
    main(input);
  });
}
