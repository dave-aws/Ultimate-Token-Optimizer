#!/usr/bin/env node
// Per-turn reminder (one line) plus "/uto <mode>" switch handling.
const { MODES, readMode, setMode, rules } = require('./rules');
const emit = require('./emit');
const fs = require('fs');
const path = require('path');

const REMIND_EVERY = 4;
const counterFile = path.join(process.env.CLAUDE_PLUGIN_DATA || path.join(require('os').homedir(), '.claude'), '.uto-turns');
function tick() {
  let n = 0;
  try { n = parseInt(fs.readFileSync(counterFile, 'utf8'), 10) || 0; } catch { /* first turn */ }
  try { fs.writeFileSync(counterFile, String(n + 1)); } catch { /* fail open */ }
  return n;
}

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const prompt = (JSON.parse(raw || '{}').prompt || '').trim();
    const m = prompt.match(/^\/(?:ultimate-token-optimizer:)?uto\s+(\w+)/i);
    const want = m && m[1].toLowerCase();
    if (want && MODES.includes(want)) {
      setMode(want);
      // Re-inject full rules on a level change so the new voice applies at once.
      emit('UserPromptSubmit', want === 'off' ? 'UTO off. Respond normally.' : rules(want));
    } else if (/^(stop uto|normal mode)$/i.test(prompt)) {
      setMode('off');
      emit('UserPromptSubmit', 'UTO off. Respond normally.');
    } else {
      const mode = readMode();
      // Every reminder stays in history, so send one every REMIND_EVERY prompts, not each turn.
      if (mode !== 'off' && tick() % REMIND_EVERY === 0) emit('UserPromptSubmit', `UTO:${mode}. Terse, least code, no re-reads, capped tool output.`);
    }
  } catch { /* fail open */ }
  process.exit(0);
});
