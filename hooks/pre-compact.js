#!/usr/bin/env node
// PreCompact (manual /compact and auto-compact): Claude Code uses this hook's stdout as instructions
// for the compaction summary. Plain text, not JSON. Fails open: no output, compaction runs as usual.
let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const { readMode, compactRules } = require('./rules');
    const mode = readMode();
    if (mode !== 'off') process.stdout.write(compactRules(mode));
  } catch { /* fail open */ }
  process.exit(0);
});
