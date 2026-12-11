#!/usr/bin/env node
// Per-turn reminder (one line) plus "/uto <mode>" switch handling.
const { MODES, readMode, setMode, rules } = require('./rules');
const emit = require('./emit');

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
      if (mode !== 'off') emit('UserPromptSubmit', `UTO:${mode}. Terse, least code, no re-reads, capped tool output.`);
    }
  } catch { /* fail open */ }
  process.exit(0);
});
