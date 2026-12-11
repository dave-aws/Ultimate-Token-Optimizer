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

try {
  const { readMode, rules } = require('./rules');
  const mode = readMode();
  if (mode !== 'off') {
    const dup = overlaps();
    const note = dup.length ? `\nNOTE: ${dup.join(', ')} also enabled and inject overlapping rules. Mention once: "/uto audit" to trim.` : '';
    let pitfalls = '';
    try { pitfalls = require('./memory').digest(process.cwd()); } catch { /* fail open */ }
    require('./emit')('SessionStart', rules(mode) + note + (pitfalls ? `\n${pitfalls}` : ''));
  }
} catch { /* fail open */ }
process.exit(0);
