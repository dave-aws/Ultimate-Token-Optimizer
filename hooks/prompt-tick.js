#!/usr/bin/env node
// Per-turn reminder (one line), context-size nudge, and "/uto <mode>" switch handling.
const { MODES, readMode, setMode, rules } = require('./rules');
const emit = require('./emit');
const fs = require('fs');
const path = require('path');

const REMIND_EVERY = 4;
const dataDir = process.env.CLAUDE_PLUGIN_DATA || path.join(require('os').homedir(), '.claude');
const counterFile = path.join(dataDir, '.uto-turns');
const nudgeFile = path.join(dataDir, '.uto-nudge');
// Every API call re-reads the whole context, so a big context costs on every call.
// Past COMPACT_AT tokens, nudge once, then again each NUDGE_STEP more.
const COMPACT_AT = 150000, NUDGE_STEP = 50000;

function tick() {
  let n = 0;
  try { n = parseInt(fs.readFileSync(counterFile, 'utf8'), 10) || 0; } catch { /* first turn */ }
  try { fs.writeFileSync(counterFile, String(n + 1)); } catch { /* fail open */ }
  return n;
}

// Current context size = last main-thread API call's input (fresh + cache read + cache write).
function contextTokens(transcript) {
  const fd = fs.openSync(transcript, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"usage"')) continue;
      try {
        const o = JSON.parse(lines[i]);
        const u = o.message && o.message.usage;
        if (o.type === 'assistant' && !o.isSidechain && u) {
          return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        }
      } catch { /* first line may be cut off */ }
    }
  } finally { fs.closeSync(fd); }
  return 0;
}

function nudge(input) {
  if (!input.transcript_path) return '';
  const ctx = contextTokens(input.transcript_path);
  if (ctx < COMPACT_AT) return '';
  let last = { session: '', at: 0 };
  try { last = JSON.parse(fs.readFileSync(nudgeFile, 'utf8')); } catch { /* none yet */ }
  if (last.session === input.session_id && ctx < last.at + NUDGE_STEP) return '';
  fs.writeFileSync(nudgeFile, JSON.stringify({ session: input.session_id, at: ctx }));
  return `UTO: context is ~${Math.round(ctx / 1000)}k tokens and every call re-reads all of it. In one line at the end of your answer, suggest /compact (same task) or /clear (new task).`;
}

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw || '{}');
    const prompt = (input.prompt || '').trim();
    const m = prompt.match(/^\/(?:ultimate-token-optimizer:)?uto\s+(\w+)/i);
    const want = m && m[1].toLowerCase();
    if (want && MODES.includes(want)) {
      setMode(want);
      // Re-inject full rules on a level change so the new voice applies at once.
      emit('UserPromptSubmit', want === 'off' ? 'UTO off. Respond normally.' : rules(want));
    } else if (/^\/(?:ultimate-token-optimizer:)?uto\s+(lessons|learn|forget)\b/i.test(prompt)) {
      // Memory commands run here, with no model work: the result goes in as context to relay.
      const mem = require('./memory');
      const [, cmd, rest] = prompt.match(/uto\s+(lessons|learn|forget)\b\s*(.*)$/is);
      const c = cmd.toLowerCase(), cwd = input.cwd || process.cwd();
      let msg;
      if (c === 'learn' && rest.trim()) { mem.learn(cwd, rest.trim()); msg = `Saved lesson: "${rest.trim()}". It will show at the start of future sessions in this project.`; }
      else if (c === 'learn') msg = 'Usage: /uto learn <what to remember>';
      else if (c === 'forget') { const n = mem.forget(cwd, rest.trim() || 'x'); msg = n ? `Forgot ${n} lesson(s).` : 'Usage: /uto forget <number|all>. See /uto lessons for numbers.'; }
      else msg = mem.list(cwd);
      emit('UserPromptSubmit', `UTO memory command handled. Show the user this, verbatim, and nothing else:\n${msg}`);
    } else if (/^(stop uto|normal mode)$/i.test(prompt)) {
      setMode('off');
      emit('UserPromptSubmit', 'UTO off. Respond normally.');
    } else {
      const mode = readMode();
      if (mode === 'off') return process.exit(0);
      const parts = [];
      // Every reminder stays in history, so send one every REMIND_EVERY prompts, not each turn.
      if (tick() % REMIND_EVERY === 0) parts.push(`UTO:${mode}. Concise output, complete and verified work, no redundant reads.`);
      try { const n = nudge(input); if (n) parts.push(n); } catch { /* fail open */ }
      if (parts.length) emit('UserPromptSubmit', parts.join('\n'));
    }
  } catch { /* fail open */ }
  process.exit(0);
});
