#!/usr/bin/env node
// Per-turn reminder (one line), context-size nudge, and "/uto <mode>" switch handling.
const { MODES, dataDir, readMode, setMode, writeAtomic, rules, reminder, REMIND_EVERY, COMPACT_AT, NUDGE_STEP } = require('./rules');
const emit = require('./emit');
const fs = require('fs');
const path = require('path');

// Per-session prompt count and last nudge size, keyed by session_id, so sessions open side by side
// each keep their own reminder rhythm. Entries unused for a week are pruned on write.
const stateFile = path.join(dataDir, '.uto-session.json');
const versionFile = path.join(dataDir, '.uto-version');
const WEEK = 7 * 864e5;
// Every API call re-reads the whole context, so a big context costs on every call.
// Past COMPACT_AT tokens, nudge once, then again each NUDGE_STEP more.

function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch { return {}; }
}

function saveState(all) {
  const now = Date.now();
  for (const k of Object.keys(all)) if (now - (all[k].at || 0) > WEEK) delete all[k];
  try { writeAtomic(stateFile, JSON.stringify(all)); } catch { /* fail open */ }
}

// One line the first prompt after an update, from the new version's first CHANGELOG bullet.
// A fresh install records its version silently.
function upgradeNote() {
  const root = path.join(__dirname, '..');
  const v = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  let seen = '';
  try { seen = fs.readFileSync(versionFile, 'utf8').trim(); } catch { /* fresh install */ }
  if (seen === v) return '';
  writeAtomic(versionFile, v);
  // State files replaced by .uto-session.json in 0.9.0.
  for (const old of ['.uto-turns', '.uto-nudge']) try { fs.unlinkSync(path.join(dataDir, old)); } catch { /* gone */ }
  if (!seen) return '';
  let what = '';
  try {
    const section = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').split(/^## /m).find((s) => s.startsWith(`${v}\n`) || s.startsWith(`${v}\r\n`));
    const bullet = section && section.split(/\r?\n- /)[1];
    if (bullet) what = `: ${bullet.replace(/\s+/g, ' ').split(/\.\s/)[0].replace(/\.$/, '')}`;
  } catch { /* no changelog */ }
  return `UTO was updated from ${seen} to ${v}${what}. Tell the user in one line at the end of your answer.`;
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

function nudge(input, s) {
  if (!input.transcript_path) return '';
  const ctx = contextTokens(input.transcript_path);
  if (ctx < COMPACT_AT) return '';
  if (s.nudgeAt && ctx < s.nudgeAt + NUDGE_STEP) return '';
  s.nudgeAt = ctx;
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
      const all = loadState(), id = input.session_id || '';
      const s = all[id] || { turns: 0, nudgeAt: 0 };
      // Every reminder stays in history, so send one every REMIND_EVERY prompts, not each turn.
      if (s.turns % REMIND_EVERY === 0) parts.push(reminder(mode));
      s.turns++;
      try { const n = nudge(input, s); if (n) parts.push(n); } catch { /* fail open */ }
      try { const u = upgradeNote(); if (u) parts.push(u); } catch { /* fail open */ }
      s.at = Date.now();
      all[id] = s;
      saveState(all);
      if (parts.length) emit('UserPromptSubmit', parts.join('\n'));
    }
  } catch { /* fail open */ }
  process.exit(0);
});
