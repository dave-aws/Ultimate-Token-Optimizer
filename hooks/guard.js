#!/usr/bin/env node
// PreToolUse guards. Each one denies with a reason Claude can act on, and each has a way through.
//
//   Bash|PowerShell        destructive commands (ask the user, then "# uto:allow"), then the deploy check in memory.js
//   Write|Edit|MultiEdit   a real-looking secret written into a source file (use an env var instead)
//   Read                   generated, vendored or .claudeignore'd files read whole (Grep, or Read with offset/limit);
//                          once each: an unchanged file read whole again, a file over ~15k tokens read whole
//
// Ideas adapted from claude-god-mode (MIT); see NOTICE.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { segments, projectRoot } = require('./memory');

const git = (cwd, args) => execFileSync('git', args, { cwd, timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
const dirty = (cwd) => { try { return git(cwd, ['status', '--porcelain', '--untracked-files=no']).trim() !== ''; } catch { return false; } };
const branch = (cwd) => { try { return git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(); } catch { return ''; } };

// ---- Destructive commands -------------------------------------------------------------------
const GIT = '^git\\s+(?:-C\\s+\\S+\\s+)?';
const DB_CLIENT = /^(psql|mysql|mariadb|sqlite3|sqlcmd|mongosh|mongo|clickhouse(-client)?|cockroach)\b/i;
const SQL_DROP = /\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+(TABLE\s+)?\w)|\bdropDatabase\s*\(/i;
// Targets whose recursive delete wipes a home, a drive or the whole working tree.
const WIPE_TARGET = /^(\/|\/\*|~[\\/]?\*?|\$\{?HOME\}?[\\/]?\*?|\$env:USERPROFILE[\\/]?\*?|\.[\\/]?\*?|\.\.[\\/]?|\*|[A-Za-z]:[\\/]?\*?)$/i;
const RULES = [
  // [pattern, what it does, extra condition]
  [new RegExp(`${GIT}reset\\b.*\\s--hard\\b`, 'i'), 'discards uncommitted changes', (s, cwd) => dirty(cwd)],
  [new RegExp(`${GIT}(checkout\\s+(--\\s+)?\\.|restore\\s+(-\\S+\\s+)*\\.)\\s*$`, 'i'), 'discards uncommitted changes', (s, cwd) => dirty(cwd)],
  [new RegExp(`${GIT}clean\\b(?=.*\\s-\\w*f)(?!.*(\\s-\\w*n\\b|--dry-run))`, 'i'), 'deletes untracked files for good'],
  [new RegExp(`${GIT}(commit|push|merge|rebase|am)\\b.*\\s--no-verify\\b`, 'i'), 'skips the repo\'s git hooks; fix what the hook reports instead'],
  [new RegExp(`${GIT}push\\b`, 'i'), 'force-pushes over the shared main branch', forcePushMain],
  [/^kubectl\s+delete\b(?!.*--dry-run)/i, 'deletes cluster resources'],
  [/^terraform\s+(destroy\b|apply\b.*\s-destroy\b)/i, 'destroys infrastructure'],
  [/^docker\s+(system\s+prune|volume\s+(rm|prune))\b|^docker(-compose|\s+compose)\s+down\b.*\s(-v|--volumes)\b/i, 'deletes Docker volumes or images'],
  [/^(mkfs(\.\w+)?|Format-Volume|Clear-Disk)\b|^format\s+[A-Za-z]:|^dd\b.*\bof=\/dev\//i, 'overwrites a disk'],
  [/^gh\s+repo\s+delete\b/i, 'deletes a GitHub repository'],
  [/^dropdb\b/i, 'drops a database'],
  [DB_CLIENT, 'drops or truncates database tables', (s, cwd, cmd) => SQL_DROP.test(cmd)],
  [/^(rm|Remove-Item|ri|del|rd|rmdir)\b/i, 'recursively deletes a home folder, a drive or the whole working tree', wipes],
];

function wipes(seg) {
  const words = seg.split(/\s+/).slice(1);
  const flags = words.filter((w) => /^[-/]/.test(w) && !WIPE_TARGET.test(w));
  const targets = words.filter((w) => !flags.includes(w));
  const recursive = flags.some((f) => /^-[a-zA-Z]*[rR][a-zA-Z]*$|^--recursive$|^-Recurse$|^\/s$/i.test(f));
  return recursive && targets.some((t) => WIPE_TARGET.test(t));
}

function forcePushMain(seg, cwd) {
  const words = seg.split(/\s+/);
  const force = words.some((w) => /^(--force|-f|-\w*f\w*)$/.test(w) && w !== '--force-with-lease') || words.some((w) => /^\+/.test(w));
  if (!force) return false;
  const refs = words.slice(words.findIndex((w) => /^push$/i.test(w)) + 1).filter((w) => !w.startsWith('-'));
  const target = refs.length >= 2 ? refs.slice(1) : [branch(cwd)];
  return target.some((r) => /(^|[:+])(main|master)$/.test(r));
}

// Returns a deny reason, or ''.
function commandCheck(cmd, cwd) {
  if (!cmd || /uto:allow/.test(cmd)) return '';
  for (const raw of segments(cmd)) {
    const seg = raw.replace(/^sudo\s+/, '');
    for (const [re, what, cond] of RULES) {
      if (re.test(seg) && (!cond || cond(seg, cwd, cmd))) {
        return `UTO guard: \`${seg.slice(0, 120)}\` ${what}. Ask the user before running it. If they confirm, rerun it with the comment "# uto:allow".`;
      }
    }
  }
  return searchCheck(cmd, cwd);
}

// ---- Recursive searches through dependency folders -------------------------------------------
// grep -r and find from the project root also walk node_modules, .venv and friends: thousands of
// useless lines. The Grep and Glob tools skip git-ignored files and cap their output. rg, git grep
// and fd skip ignored files themselves, so they pass.
const VENDOR_DIRS = ['node_modules', '.venv', 'venv', 'vendor', 'target', '.next', 'dist'];
const RECURSIVE = /^(grep|egrep|fgrep)\b(?=.*\s-(\w*[rR]\w*|-recursive)\b)|^find(\s+\.\/?)?(\s+-|\s*$)|^ls\b(?=.*\s-\w*R)|^(Get-ChildItem|gci|dir|ls)\s+(?=.*-Recurse\b)/i;
function searchCheck(cmd, cwd) {
  for (const seg of segments(cmd)) {
    if (!RECURSIVE.test(seg) || /--exclude-dir|-prune|-not\s+-path|!\s+-path|-Exclude\b|\|\s*(head|Select-Object)/i.test(seg)) continue;
    // A search scoped to a subfolder (find src, grep -r x lib/) is fine; only the project root is checked.
    const args = seg.replace(/'[^']*'|"[^"]*"/g, '""').split(/\s+/).slice(1).filter((a) => a && !a.startsWith('-'));
    const target = /^find/i.test(seg) ? args[0] : /^grep|^[ef]grep/i.test(seg) ? args[1] : args[0];
    if (target && !/^\.[\\/]?$/.test(target)) continue;
    const found = VENDOR_DIRS.filter((d) => { try { return fs.statSync(path.join(cwd, d)).isDirectory(); } catch { return false; } });
    if (!found.length) continue;
    return `UTO: \`${seg.slice(0, 80)}\` also walks ${found.join(', ')}, which floods the context. Use the Grep or Glob tool (they skip git-ignored files and cap output), rg, or add --exclude-dir=${found[0]} (find: -not -path './${found[0]}/*'). To run it as is, add "# uto:allow".`;
  }
  return '';
}

// ---- Secrets ----------------------------------------------------------------------------------
const SECRETS = [
  [/AKIA[0-9A-Z]{16}/, 'an AWS access key'],
  [/gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,}/, 'a GitHub token'],
  [/glpat-[A-Za-z0-9_-]{20,}/, 'a GitLab token'],
  [/xox[abprs]-[A-Za-z0-9-]{20,}/, 'a Slack token'],
  [/sk-[A-Za-z0-9_-]{32,}/, 'an API key (sk-...)'],
  [/[sr]k_live_[A-Za-z0-9]{20,}/, 'a Stripe live key'],
  [/AIza[0-9A-Za-z_-]{35}/, 'a Google API key'],
  [/npm_[A-Za-z0-9]{36}/, 'an npm token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
];
// Documentation keys (AWS's AKIAIOSFODNN7EXAMPLE) and placeholders are not secrets.
const PLACEHOLDER = /example|placeholder|dummy|fake|x{8,}|0{10,}|your[_-]?/i;

// The kind of the first real-looking secret in text, or ''.
function findSecret(text) {
  for (const [re, kind] of SECRETS) {
    const g = new RegExp(re.source, 'g');
    for (const m of String(text || '').matchAll(g)) {
      const s = m[0];
      if (PLACEHOLDER.test(s)) continue;
      if (kind !== 'a private key' && !(/\d/.test(s) && /[A-Za-z]/.test(s.replace(/^[a-z_]+[-_]/i, '')))) continue;
      return kind;
    }
  }
  return '';
}

// Files where a secret belongs (.env, key files) or is a test value.
const SECRET_OK = /(^|[\\/])\.env(\.[^\\/]*)?$|\.(pem|key|p12|pfx)$|(^|[\\/])(tests?|spec|__tests__|__mocks__|fixtures?)[\\/]|\.(test|spec)\.\w+$/i;

function writeCheck(tool, input) {
  const file = input.file_path || input.notebook_path || '';
  if (SECRET_OK.test(file)) return '';
  const text = tool === 'MultiEdit' ? (input.edits || []).map((e) => e.new_string).join('\n') : (input.content || input.new_string || input.new_source || '');
  if (/uto:allow/.test(text)) return '';
  const kind = findSecret(text);
  return kind ? `UTO guard: this writes ${kind} into ${path.basename(file)}. Read it from an environment variable or a gitignored .env file instead. If the user confirms the value is not a real secret, add a "uto:allow" comment next to it.` : '';
}

// ---- Reads of generated and vendored files ----------------------------------------------------
const JUNK_DIR = /(^|\/)(node_modules|bower_components|\.next|\.nuxt|\.svelte-kit|__pycache__|\.pytest_cache|\.mypy_cache|\.gradle|\.terraform|\.venv)\//;
// Output folders, but also real source folder names in some repos: only when git ignores them.
const BUILD_DIR = /(^|\/)(dist|build|out|target|coverage|vendor|\.cache)\//;
const JUNK_FILE = /\.min\.(js|mjs|css)$|\.(map|lock|lockb)$|(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum)$/i;

// .claudeignore, gitignore syntax: # comments, !negation, trailing / for folders, leading / anchors, * ** ?.
function ignoreRules(root) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, '.claudeignore'), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const neg = l.startsWith('!');
    let p = neg ? l.slice(1) : l;
    const dir = p.endsWith('/');
    p = p.replace(/\/+$/, '');
    const anchored = p.includes('/');
    p = p.replace(/^\//, '');
    const body = p.replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '\u0001').replace(/\/\*\*/g, '\u0002').replace(/\*\*/g, '\u0003')
      .replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
      .replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '(?:/.*)?').replace(/\u0003/g, '.*');
    return { neg, re: new RegExp(`${anchored ? '^' : '(?:^|/)'}${body}${dir ? '/' : '(?:/|$)'}`) };
  });
}

const ignored = (rules, rel) => rules.reduce((hit, r) => (r.re.test(rel) ? !r.neg : hit), false);

function readCheck(input, cwd) {
  const file = input.file_path || '';
  if (!file || input.offset != null || input.limit != null) return '';
  const root = projectRoot(cwd);
  const abs = path.resolve(cwd, file);
  const inside = !path.relative(root, abs).startsWith('..');
  const rel = (inside ? path.relative(root, abs) : abs).replace(/\\/g, '/');
  let what = '';
  if (JUNK_DIR.test(rel)) what = 'in a dependency or cache folder';
  else if (JUNK_FILE.test(rel)) what = 'a lockfile, source map or minified file';
  else if (inside && ignored(ignoreRules(root), rel)) what = 'listed in .claudeignore';
  else if (inside && BUILD_DIR.test(rel)) {
    try { git(root, ['check-ignore', '-q', rel]); what = 'build output (git ignores it)'; } catch { /* tracked, or no git */ }
  }
  return what ? `UTO guard: ${rel} is ${what}, and reading it whole costs many tokens for little. Grep it for what you need, or read the source it comes from. If you need this file itself, Read it again with offset and limit.` : '';
}

// ---- Re-reads and big reads -------------------------------------------------------------------
// Whole reads per session and agent (a subagent has not seen what the main thread read), with the
// file's mtime and size at the time. session-start.js clears the main thread's list after
// compaction or /clear, when earlier reads have left the context.
// shortcut: parallel Reads can race on this file and lose one record (a re-read then goes through);
// move to one file per read if that ever matters.
const SMALL_READ = 3000, BIG_READ = 60000; // bytes; ~750 and ~15k tokens
const NOT_TEXT = /\.(png|jpe?g|gif|webp|bmp|ico|pdf|ipynb)$/i;
const safeId = (s) => String(s || '').replace(/[^\w-]/g, '').slice(0, 80);
const readsFile = (input) => path.join(require('./rules').resolveDataDir(), 'uto-reads', `${safeId(input.session_id) || 'none'}-${safeId(input.agent_id) || 'main'}.json`);

function repeatCheck(input, cwd) {
  const ti = input.tool_input || {};
  if (!ti.file_path || ti.offset != null || ti.limit != null || NOT_TEXT.test(ti.file_path)) return '';
  const abs = path.resolve(cwd, ti.file_path);
  let st;
  try { st = fs.statSync(abs); } catch { return ''; }
  if (!st.isFile()) return '';
  const f = readsFile(input);
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { /* first read */ }
  const key = abs.replace(/\\/g, '/'), name = path.basename(abs);
  const prev = seen[key] || {}, stamp = `${Math.round(st.mtimeMs)}:${st.size}`;
  let reason = '';
  if (prev.stamp === stamp && !prev.warned && st.size >= SMALL_READ) {
    reason = `UTO: ${name} was ${prev.wrote ? 'written in full by you' : 'read in full'} earlier in this session and has not changed since, so its content is still in your context. Use that copy. If it has dropped out of your context, Read it again and it will go through.`;
    seen[key] = { ...prev, warned: true };
  } else if (prev.stamp !== stamp && st.size > BIG_READ && !prev.big) {
    const map = outline(abs, st.size);
    reason = `UTO: ${name} is ~${Math.round(st.size / 4000)}k tokens, and the whole file stays in context for every later call. ${map ? 'Its outline (line: definition) is below: Read' : 'Grep for the part you need, then Read'} it with offset and limit. If you need all of it, Read it again and it will go through.${map}`;
    seen[key] = { ...prev, big: true };
  } else if (prev.stamp !== stamp) seen[key] = { stamp, big: prev.big };
  else return '';
  try { require('./rules').writeAtomic(f, JSON.stringify(seen)); } catch { return ''; } // no record, no deny
  return reason;
}

// PostToolUse(Write), called from memory.js: the whole new content is in Claude's context, so a
// whole Read of the unchanged file counts as a re-read.
function noteWrite(input) {
  const ti = input.tool_input || {};
  if (!ti.file_path || typeof ti.content !== 'string') return;
  try {
    const abs = path.resolve(input.cwd || process.cwd(), ti.file_path), st = fs.statSync(abs);
    const f = readsFile(input);
    let seen = {};
    try { seen = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { /* first record */ }
    seen[abs.replace(/\\/g, '/')] = { stamp: `${Math.round(st.mtimeMs)}:${st.size}`, wrote: true };
    require('./rules').writeAtomic(f, JSON.stringify(seen));
  } catch { /* no record: the read goes through */ }
}

// Symbol map of a big file, so Claude can Read just the range it needs (like a code index, without
// one): definitions in common languages and markdown headings, with line numbers.
const OUTLINE_MAX = 80, OUTLINE_BYTES = 5e6;
const SYMBOL = new RegExp([
  /^(export\s+(default\s+)?)?(declare\s+)?(abstract\s+)?(async\s+)?(function\*?|class|interface|type|enum|namespace)\s+[\w$]/.source,
  /^(export\s+)?(const|let|var)\s+[\w$]+\s*=\s*(async\s*)?(\(|function|class|\w+\s*=>)/.source,
  /^(module\.)?exports(\.\w+)?\s*=/.source,
  /^\s{0,8}(async\s+)?def\s+\w|^\s{0,4}class\s+\w/.source,
  /^\s{0,4}(pub(\([^)]*\))?\s+)?(async\s+)?(unsafe\s+)?(fn|struct|enum|trait|impl|mod)\b/.source,
  /^func\s|^type\s+\w+\s+(struct|interface)/.source,
  /^\s{0,4}((public|private|protected|internal|static|final|abstract|override|async|virtual)\s+)+[\w<>[\],\s]*\w+\s*\(/.source,
  /^\s{2,4}(static\s+|async\s+|get\s+|set\s+)*(?!(if|for|while|switch|catch|return|else|do|try|with)\b)[\w$]+\s*\([^)]*\)\s*\{\s*$/.source,
  /^#{1,3}\s+\S/.source,
].join('|'));
function outline(file, bytes) {
  if (bytes > OUTLINE_BYTES) return '';
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split('\n'); } catch { return ''; }
  const hits = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) fence = !fence;
    else if (!fence && SYMBOL.test(l)) hits.push(`${i + 1}: ${l.trim().slice(0, 100)}`);
  });
  if (hits.length < 3) return '';
  const shown = hits.length > OUTLINE_MAX ? hits.filter((_, i) => i % Math.ceil(hits.length / OUTLINE_MAX) === 0) : hits;
  return `\n${lines.length} lines.${shown.length < hits.length ? ` Every ${Math.ceil(hits.length / OUTLINE_MAX)}th of ${hits.length} definitions:` : ''}\n${shown.join('\n')}`;
}

module.exports = { outline, noteWrite, searchCheck, commandCheck, writeCheck, readCheck, repeatCheck, readsFile, findSecret, ignoreRules, ignored };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      if (require('./rules').readMode() === 'off') return process.exit(0);
      const input = JSON.parse(raw);
      const tool = input.tool_name || '', ti = input.tool_input || {}, cwd = input.cwd || process.cwd();
      let reason = '';
      if (/^(Bash|PowerShell)$/.test(tool)) reason = commandCheck(ti.command, cwd) || require('./memory').deployCheck(input);
      else if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) reason = writeCheck(tool, ti);
      else if (tool === 'Read') reason = readCheck(ti, cwd) || repeatCheck(input, cwd);
      if (reason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
    } catch { /* fail open */ }
    process.exit(0);
  });
}
