#!/usr/bin/env node
// Per-turn reminder (one line), context-size nudge, and "/uto <mode>" switch handling.
const { MODES, dataDir, readMode, setMode, writeAtomic, rules, reminder, REMIND_EVERY, VERBOSE, WINDOW, nudgeLimits, loadSessions, saveSessions } = require('./rules');
const emit = require('./emit');
const fs = require('fs');
const path = require('path');

const versionFile = path.join(dataDir, '.uto-version');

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

// Last ~512 KB of the transcript as lines, newest last. The first line may be cut off.
function tailLines(transcript) {
  const fd = fs.openSync(transcript, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8').split('\n');
  } finally { fs.closeSync(fd); }
}

// Current context size = last main-thread API call's input (fresh + cache read + cache write).
function contextTokens(lines) {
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
  return 0;
}

// Words of prose in the last main-thread text reply, code blocks left out: code is content, not talk.
function lastAnswerWords(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"') || !lines[i].includes('"text"')) continue;
    try {
      const o = JSON.parse(lines[i]);
      if (o.type !== 'assistant' || o.isSidechain) continue;
      const text = (o.message.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (!text.trim()) continue;
      return text.replace(/```[\s\S]*?```/g, ' ').split(/\s+/).filter((w) => /\w/.test(w)).length;
    } catch { /* first line may be cut off */ }
  }
  return 0;
}

function nudge(ctx, s) {
  // Every API call re-reads the whole context, so a big context costs on every call.
  if (ctx > WINDOW) s.big = true; // a 200k window can't hold it
  const { at, step } = nudgeLimits(s.big);
  if (ctx < at) return '';
  if (s.nudgeAt && ctx < s.nudgeAt + step) return '';
  s.nudgeAt = ctx;
  return `UTO: context is ~${Math.round(ctx / 1000)}k tokens and every call re-reads all of it. In one line at the end of your answer, suggest /compact (same task) or /clear (new task).`;
}

// A long answer stays in the context and is re-read by every later call. Past VERBOSE words of
// prose, say so once, then not again for REMIND_EVERY prompts.
function brevity(words, s, mode) {
  const limit = VERBOSE[mode];
  if (!limit || words <= limit || s.turns - (s.verboseAt ?? -Infinity) < REMIND_EVERY) return '';
  s.verboseAt = s.turns;
  return `UTO: your last answer had ~${words} words of prose. Unless the user asked for detail, keep this one shorter: result first, then only what they need to act on.`;
}

let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(raw || '{}');
    const prompt = (input.prompt || '').trim();
    const m = prompt.match(/^\/(?:ultimate-token-optimizer:)?uto\s+(\w+)/i);
    const want = m && m[1].toLowerCase();
    let secret = '';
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
    } else if (readMode() !== 'off' && !/uto:allow/.test(prompt) && (secret = require('./guard').findSecret(prompt))) {
      // Block before the key enters the transcript, which is stored on disk and sent with every call.
      process.stdout.write(JSON.stringify({ decision: 'block', reason: `UTO: this prompt looks like it contains ${secret}, so it was not sent. Remove the key, or put it in an environment variable and name the variable. To send it anyway, add "uto:allow" to the prompt.` }));
    } else if (/^(stop uto|normal mode)$/i.test(prompt)) {
      setMode('off');
      emit('UserPromptSubmit', 'UTO off. Respond normally.');
    } else {
      const mode = readMode();
      if (mode === 'off') return process.exit(0);
      const parts = [];
      const all = loadSessions(), id = input.session_id || '';
      const s = all[id] || { turns: 0, nudgeAt: 0 };
      // Every reminder stays in history, so send one every REMIND_EVERY prompts, not each turn.
      if (s.turns % REMIND_EVERY === 0) parts.push(reminder(mode));
      s.turns++;
      if (input.transcript_path) {
        try {
          const lines = tailLines(input.transcript_path);
          for (const p of [brevity(lastAnswerWords(lines), s, mode), nudge(contextTokens(lines), s)]) if (p) parts.push(p);
        } catch { /* fail open */ }
      }
      try { const u = upgradeNote(); if (u) parts.push(u); } catch { /* fail open */ }
      s.at = Date.now();
      all[id] = s;
      saveSessions(all);
      if (parts.length) emit('UserPromptSubmit', parts.join('\n'));
    }
  } catch { /* fail open */ }
  process.exit(0);
});
