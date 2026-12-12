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
function afterCompact(cwd, transcript) {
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
  if (transcript) try { lines.push(...sessionWork(transcript, cwd)); } catch { /* fail open */ }
  return lines.length ? `AFTER COMPACTION (current, from disk):\n${lines.join('\n')}` : '';
}

// Open tasks and files edited this session, from the transcript (which keeps every message, also
// those before the compaction), so the summary doesn't have to carry them.
function sessionWork(transcript, cwd) {
  const st = fs.statSync(transcript);
  if (st.size > 50 * 1024 * 1024) return []; // shortcut: skip huge transcripts rather than slow the start
  const tasks = new Map(), created = new Map(), edited = new Set();
  let todos = null;
  for (const line of fs.readFileSync(transcript, 'utf8').split('\n')) {
    if (!/"(Edit|Write|MultiEdit|NotebookEdit|TodoWrite|TaskCreate|TaskUpdate)"|"tool_use_id"/.test(line)) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain) continue;
    for (const b of (o.message && Array.isArray(o.message.content) ? o.message.content : [])) {
      const i = b.input || {};
      if (b.type === 'tool_use') {
        if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(b.name) && (i.file_path || i.notebook_path)) edited.add(i.file_path || i.notebook_path);
        else if (b.name === 'TodoWrite' && Array.isArray(i.todos)) todos = i.todos;
        else if (b.name === 'TaskCreate' && i.subject) created.set(b.id, i.subject);
        else if (b.name === 'TaskUpdate') {
          const id = String(i.taskId ?? i.id ?? i.task_id ?? '');
          const t = tasks.get(id);
          if (t && i.status === 'deleted') tasks.delete(id);
          else if (t) Object.assign(t, i.status ? { status: i.status } : {}, i.subject ? { subject: i.subject } : {});
        }
      } else if (b.type === 'tool_result' && created.has(b.tool_use_id)) {
        // The task id is in the result; fall back to creation order, which is how ids are numbered.
        const r = o.toolUseResult || {};
        const text = Array.isArray(b.content) ? b.content.map((c) => c.text || '').join(' ') : String(b.content || '');
        const id = String((r.task && r.task.id) ?? r.taskId ?? r.id ?? (text.match(/#(\d+)/) || [])[1] ?? tasks.size + 1);
        tasks.set(id, { subject: created.get(b.tool_use_id), status: 'pending' });
        created.delete(b.tool_use_id);
      }
    }
  }
  const open = todos
    ? todos.filter((t) => t.status !== 'completed').map((t) => `[${t.status}] ${t.content}`)
    : [...tasks.entries()].filter(([, t]) => t.status !== 'completed').map(([id, t]) => `#${id} [${t.status}] ${t.subject}`);
  const out = [];
  if (open.length) out.push(`- Open tasks: ${open.slice(0, 12).join('; ')}${open.length > 12 ? ` (+${open.length - 12} more)` : ''}.`);
  const files = [...edited].map((f) => path.relative(cwd, f).replace(/\\/g, '/') || f).filter((f) => !/(^|\/)(Temp|tmp|scratchpad)\//i.test(f));
  if (files.length) out.push(`- Edited this session: ${files.slice(-20).join(', ')}${files.length > 20 ? ` (+${files.length - 20} earlier)` : ''}.`);
  return out;
}

// Earlier whole reads have left the context after compaction or /clear, so guard.js may allow them
// again. Read lists older than a week are deleted.
function resetReads(input) {
  try {
    const { readsFile } = require('./guard');
    if (input.session_id && /^(compact|clear)$/.test(input.source || '')) {
      fs.rmSync(readsFile(input), { force: true });
      fs.rmSync(require('./trim-bash').outputsFile(input), { force: true });
    }
    if (input.source === 'startup') {
      const dir = path.dirname(readsFile(input));
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        if (Date.now() - fs.statSync(p).mtimeMs > 7 * 864e5) fs.rmSync(p, { force: true });
      }
    }
  } catch { /* fail open */ }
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
      if (input.source === 'compact') state = afterCompact(cwd, input.transcript_path);
      resetReads(input);
      // A [1m] model has a 1M window, so prompt-tick.js nudges /compact later (see nudgeLimits).
      if (input.session_id && /\[1m\]/i.test(input.model || '')) {
        try {
          const { loadSessions, saveSessions } = require('./rules');
          const all = loadSessions();
          all[input.session_id] = { turns: 0, nudgeAt: 0, ...all[input.session_id], big: true, at: Date.now() };
          saveSessions(all);
        } catch { /* fail open */ }
      }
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
