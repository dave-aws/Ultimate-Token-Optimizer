#!/usr/bin/env node
// Error memory and pre-deploy check, per project. Stored locally as JSON; nothing leaves the machine.
//
//   PostToolUseFailure(Bash|PowerShell)  record the failure; if it failed this way before, hand Claude the known fix
//   PostToolUse(Bash|PowerShell)          a later success of the same command closes the lesson with its fix
//   PostToolUse(Edit|Write|...)           note edited files (they become part of a fix) and mark checks stale
//   PreToolUse(Bash|PowerShell)           deny a deploy/push when tests haven't passed since the last edit
//
// Opt out of the deploy check per command with the comment "# uto:ship".
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeAtomic } = require('./rules');

const MAX_LESSONS = 50, SHOW_AT_START = 5;
const IMPORTANT = /error|fail|exception|traceback|panic|fatal|denied|not found|cannot|unable|invalid|undefined|missing/i;
const CHECK = /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|build|lint|typecheck|check)\b|\b(pytest|tox|jest|vitest|mocha|tsc|eslint|ruff|mypy|cargo\s+(test|build|check|clippy)|go\s+(test|build|vet)|dotnet\s+(test|build)|mvn\s+(test|verify|package)|gradle\w*\s+(test|build|check)|make(\s+(test|check|build))?$|phpunit|rspec|node\s+scripts\/check\.js)\b/i;
const DEPLOY = /\b(git\s+push|(npm|pnpm|yarn)\s+publish|cargo\s+publish|twine\s+upload|gh\s+release\s+create|vercel(\s+(deploy|--prod))?|netlify\s+deploy|fly(ctl)?\s+deploy|firebase\s+deploy|wrangler\s+(deploy|publish)|railway\s+up|serverless\s+deploy|sls\s+deploy|terraform\s+apply|kubectl\s+apply|helm\s+(install|upgrade)|docker\s+push|eb\s+deploy|az\s+webapp\s+deploy|gcloud\s+(app|run)\s+deploy)\b/i;
const EDIT_TOOLS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;
// Lines that name an error, preferred over lines that only mention one.
const STRONG = /^(\w*(Error|Exception)|error|fatal|panic)\b/i;
// Advice printed next to an error, never the error itself.
const HINT = /^\(?(Use `node --trace|npm (ERR!|error) (A complete log|Log files)|For more information|Run with --|Re-run with|Node\.js v\d)/i;
// One-off scripts: a heredoc or inline -e/-c code. Their failures never repeat word for word, and
// their text makes a useless lesson, so they are not recorded.
const SEG = '(?:^|&&|\\|\\||;|\\|)\\s*';
const ONE_OFF = new RegExp(`<<|${SEG}(node|python3?|py|ruby|perl|php|deno|bun|bash|sh)\\s+(-e|-c|-p|--eval|--print)\\b|${SEG}(pwsh|powershell)(\\.exe)?\\s+(-c|-Command)\\b`, 'i');
const oneOff = (cmd) => ONE_OFF.test(String(cmd || ''));
// Redact anything that looks like a credential before it is stored.
const SECRET = /(gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]{10,}|(?:api[_-]?key|token|secret|password|passwd|pwd)\s*[=:]\s*\S+|Bearer\s+\S+)/gi;

const dataDir = () => process.env.CLAUDE_PLUGIN_DATA || path.join(require('os').homedir(), '.claude');

// Lessons belong to the repo, not the subfolder Claude happens to be in.
function projectRoot(cwd) {
  let dir = cwd || process.cwd();
  for (let i = 0; i < 30; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return cwd || process.cwd();
}

const storeFile = (cwd) => {
  const root = projectRoot(cwd);
  return path.join(dataDir(), 'uto-memory', crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 12) + '.json');
};

const fresh = (cwd) => ({ project: projectRoot(cwd), lessons: [], pending: null, lastEdit: 0, lastCheck: null });

// A store that exists but can't be read comes back readOnly, so save() can never replace good
// lessons with an empty list.
function load(cwd) {
  const f = storeFile(cwd);
  let raw;
  try { raw = fs.readFileSync(f, 'utf8'); } catch (e) {
    return e.code === 'ENOENT' ? fresh(cwd) : { ...fresh(cwd), readOnly: true };
  }
  try {
    const db = JSON.parse(raw);
    // Lessons from one-off scripts (heredocs, inline -e code) never repeat; drop any stored before 0.6.1.
    db.lessons = (db.lessons || []).filter((l) => l.manual || !oneOff(l.cmd));
    return db;
  } catch {
    // Writes are atomic, so an unparseable file that is not brand new is old damage: keep a copy and
    // start over. A brand-new one may be from an older plugin version still writing in place.
    try {
      if (Date.now() - fs.statSync(f).mtimeMs > 5000) { fs.renameSync(f, `${f}.bad`); return fresh(cwd); }
    } catch { /* fall through */ }
    return { ...fresh(cwd), readOnly: true };
  }
}

// shortcut: two hooks that load, change and save at the same moment can still lose one update (never
// the whole store). Add a lock file if lessons are ever seen missing in practice.
function save(cwd, db) {
  if (db.readOnly) return;
  db.lessons = db.lessons.sort((a, b) => score(b) - score(a)).slice(0, MAX_LESSONS);
  writeAtomic(storeFile(cwd), JSON.stringify(db, null, 1));
}

const score = (l) => l.count * 2 + (l.fix ? 3 : 0) + (l.manual ? 100 : 0) + l.last / 1e12;
const redact = (s) => String(s || '').replace(SECRET, '[redacted]');

// "cd app && FOO=1 npx jest --watch" -> "npx jest"
function signature(command) {
  const first = String(command || '').split(/&&|\|\||;|\|/).map((s) => s.trim()).find((s) => s && !/^cd\s/.test(s)) || '';
  const words = first.replace(/^(\w+=\S+\s+)+/, '').split(/\s+/).filter((w) => w && !w.startsWith('#'));
  const n = ['npx', 'npm', 'pnpm', 'yarn', 'bun', 'python', 'python3', 'py', 'node', 'go', 'cargo', 'dotnet', 'git', 'docker', 'kubectl', 'uv', 'poetry'].includes(words[0]) ? 3 : 2;
  return words.slice(0, n).filter((w) => !w.startsWith('-') || w === '-m').join(' ').toLowerCase();
}

// The one line that best says what went wrong, with paths and numbers blurred so repeats match.
// Prefers the line that names the error ("TypeError: ...", "error TS2322", "fatal: ...") over hints
// that merely mention one, such as node's "(Use `node --trace-uncaught ...` to show where the exception was thrown)".
function errorKey(error) {
  const lines = String(error || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^Exit code \d+$/i.test(l) && !/^Error: Exit code/i.test(l) && !HINT.test(l));
  const line = lines.find((l) => STRONG.test(l)) || lines.find((l) => IMPORTANT.test(l)) || lines[0] || 'non-zero exit';
  return redact(line)
    .replace(/([A-Za-z]:)?[\\/][^\s:'"]+/g, '<path>')
    .replace(/\b0x[0-9a-f]+\b|\b\d+(\.\d+)*\b/gi, 'N')
    .slice(0, 160);
}

const oneLine = (s, max) => {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

function describeFix(fix) {
  const parts = [];
  if (fix.command && !oneOff(fix.command)) parts.push(`ran \`${oneLine(fix.command, 120)}\``);
  if (fix.files && fix.files.length) parts.push(`after editing ${fix.files.map((f) => path.basename(f)).join(', ')}`);
  return parts.join(' ') || 'retried';
}

function onFailure(input) {
  if (input.is_interrupt) return '';
  const cmd = input.tool_input && input.tool_input.command;
  if (!cmd) return '';
  const db = load(input.cwd);
  const sig = signature(cmd), err = errorKey(input.error);
  if (CHECK.test(cmd)) db.lastCheck = { cmd: redact(cmd).slice(0, 200), at: Date.now(), ok: false };
  if (oneOff(cmd)) {
    if (CHECK.test(cmd)) save(input.cwd, db);
    return '';
  }
  let lesson = db.lessons.find((l) => l.sig === sig && l.error === err);
  let note = '';
  if (lesson) {
    lesson.count++;
    lesson.last = Date.now();
    if (lesson.fix) note = `UTO memory: \`${sig}\` has failed like this ${lesson.count} times in this project. Last fix: ${describeFix(lesson.fix)}. Try that before debugging from scratch.`;
    else note = `UTO memory: \`${sig}\` has failed like this ${lesson.count} times in this project, with no fix recorded yet.`;
  } else {
    lesson = { sig, cmd: redact(cmd).slice(0, 200), error: err, fix: null, count: 1, first: Date.now(), last: Date.now() };
    db.lessons.push(lesson);
  }
  if (!lesson.fix) db.pending = { sig, error: err, files: [], at: Date.now() };
  save(input.cwd, db);
  return note;
}

function onSuccess(input) {
  const cmd = input.tool_input && input.tool_input.command;
  if (!cmd) return;
  const db = load(input.cwd);
  let dirty = false;
  if (CHECK.test(cmd)) { db.lastCheck = { cmd: redact(cmd).slice(0, 200), at: Date.now(), ok: true }; dirty = true; }
  const p = db.pending;
  if (p && p.sig === signature(cmd)) {
    const lesson = db.lessons.find((l) => l.sig === p.sig && l.error === p.error);
    if (lesson && !lesson.fix) {
      const changed = redact(cmd).slice(0, 200) !== lesson.cmd;
      lesson.fix = { command: changed ? redact(cmd).slice(0, 200) : null, files: p.files.slice(0, 5), at: Date.now() };
    }
    db.pending = null;
    dirty = true;
  }
  if (dirty) save(input.cwd, db);
}

function onEdit(input) {
  const file = input.tool_input && (input.tool_input.file_path || input.tool_input.notebook_path);
  const db = load(input.cwd);
  // Docs and images can't break a build, so they don't make the last check stale.
  if (!/\.(md|mdx|txt|rst|png|jpe?g|gif|svg|webp)$/i.test(file || '')) db.lastEdit = Date.now();
  if (db.pending && file && !db.pending.files.includes(file)) db.pending.files.push(file);
  save(input.cwd, db);
}

// Returns a deny reason, or '' to let the command run.
function deployCheck(input) {
  const cmd = (input.tool_input && input.tool_input.command) || '';
  if (!DEPLOY.test(cmd) || cmd.includes('uto:ship')) return '';
  const db = load(input.cwd);
  const c = db.lastCheck;
  if (c && !c.ok) return `UTO: the last check (\`${c.cmd}\`) failed. Fix it and rerun it before deploying; a broken deploy costs more than a test run. If the user wants to ship anyway, retry with the comment "# uto:ship".`;
  if (c && db.lastEdit > c.at) return `UTO: files changed since \`${c.cmd}\` last passed. Run it again first. If the user wants to ship anyway, retry with the comment "# uto:ship".`;
  return '';
}

// Short block for SessionStart: the lessons most likely to save a debugging round.
function digest(cwd, limit = SHOW_AT_START) {
  const db = load(cwd);
  // A signature with a redirect in it ("cat >") names no repeatable command.
  const top = db.lessons.filter((l) => l.manual || ((l.fix || l.count > 1) && l.sig && !/[<>]/.test(l.sig))).sort((a, b) => score(b) - score(a)).slice(0, limit);
  if (!top.length) return '';
  return 'KNOWN PITFALLS in this project (from past sessions):\n' + top.map((l) => l.manual
    ? `- ${l.error}`
    : `- \`${l.sig}\` -> ${l.error}${l.fix ? ` | fix: ${describeFix(l.fix)}` : ` (x${l.count}, unresolved)`}`).join('\n');
}

function list(cwd) {
  const db = load(cwd);
  if (!db.lessons.length) return `No lessons recorded for ${db.project} yet.`;
  return `Lessons for ${db.project}:\n` + db.lessons.map((l, i) => l.manual
    ? `${i + 1}. [note] ${l.error}`
    : `${i + 1}. \`${l.sig}\`: ${l.error} (x${l.count})${l.fix ? `, fix: ${describeFix(l.fix)}` : ''}`).join('\n');
}

function learn(cwd, text) {
  const db = load(cwd);
  db.lessons.push({ sig: '', cmd: '', error: redact(text).slice(0, 200), fix: null, count: 1, manual: true, first: Date.now(), last: Date.now() });
  save(cwd, db);
}

function forget(cwd, which) {
  const db = load(cwd);
  if (which === 'all') { const n = db.lessons.length; db.lessons = []; db.pending = null; save(cwd, db); return n; }
  const i = parseInt(which, 10) - 1;
  if (!(i >= 0 && i < db.lessons.length)) return 0;
  db.lessons.splice(i, 1);
  save(cwd, db);
  return 1;
}

module.exports = { signature, errorKey, oneOff, describeFix, load, save, storeFile, onFailure, onSuccess, onEdit, deployCheck, digest, list, learn, forget, CHECK, DEPLOY };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      if (require('./rules').readMode() === 'off') return process.exit(0);
      const input = JSON.parse(raw);
      const event = input.hook_event_name, tool = input.tool_name || '';
      let out = null;
      if (event === 'PostToolUseFailure') {
        const note = onFailure(input);
        if (note) out = { hookEventName: event, additionalContext: note };
      } else if (event === 'PostToolUse' && EDIT_TOOLS.test(tool)) {
        onEdit(input);
      } else if (event === 'PostToolUse') {
        onSuccess(input);
      } else if (event === 'PreToolUse') {
        const reason = deployCheck(input);
        if (reason) out = { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: reason };
      }
      if (out) process.stdout.write(JSON.stringify({ hookSpecificOutput: out }));
    } catch { /* fail open */ }
    process.exit(0);
  });
}
