#!/usr/bin/env node
// PostToolUse(Bash|PowerShell): shrink long output before Claude sees it. The command already ran;
// only Claude's view changes. Keeps head, tail and any error-looking lines from the middle.
// Opt out per command by adding the comment "# uto:raw".

// Error lines kept from the middle, with BEFORE lines of context before each (a file header, a test
// name) and AFTER lines after (stack frames, a code pointer), up to MAX_KEPT lines in all.
const HEAD = 40, TAIL = 60, MAX_LINES = HEAD + TAIL + 50, MAX_LINE_CHARS = 400, MAX_KEPT = 60, BEFORE = 1, AFTER = 2;
// Output of at most FEW_LINES lines is usually one structured value (gh api, kubectl -o json): a line
// is cut only past BIG_LINE_CHARS, keeping its head and tail.
const FEW_LINES = 5, BIG_LINE_CHARS = 20000;
const MIN_SAVING = 200; // chars; smaller wins are not worth replacing what Claude sees
const RERUN = 'Rerun with grep or sed -n, or add "# uto:raw" for full output';
// Also jest failure blocks (● name, Expected/Received, the "> 14 |" code pointer) and npm's "ERR!".
const IMPORTANT = /error|fail|exception|traceback|panic|fatal|warn|denied|not found|assert|expected|received|ERR!|^\s*●\s|^\s*>\s*\d+\s*\|/i;
// Lines with no information once a command has finished: download/progress chatter, per-test
// PASS lines, dot-progress rows. Dropped only from output longer than NOISE_MIN lines, and
// never when the line also looks like an error.
const NOISE = [
  /^\s*(Collecting|Downloading|Using cached|Requirement already satisfied|Obtaining|Installing build dependencies|Getting requirements|Preparing metadata)\b/,
  /^\s*(npm (http|timing|sill|verb)|Progress: resolved|Packages: \+|Fetching|Resolving|Downloaded|Compiling|Checking|Fresh)\b/,
  /^\s*(PASS|PASSED|✓|√)\s/,
  /^ok\s+\S+\s+(\([^)]*\)|[\d.]+s)/, // go test package line
  / PASSED(\s|$)/,
  /^\s*[.sx]{8,}\s*(\[\s*\d+%\])?\s*$/,
  /^\s*\d+(\.\d+)?\s*%\s*$/,
  /^\s*(remote: )?(Counting|Compressing|Receiving|Resolving|Enumerating) objects/,
  // Docker BuildKit steps and the classic builder, Gradle task lines, Maven downloads, bundler module lists.
  /^#\d+ (\[internal\]|sha256:|extracting|resolve |transferring|DONE |CACHED|\d+\.\d+ )/, /^\s*(---> (Using cache|Running in|[0-9a-f]{12}$)|Removing intermediate container)/,
  /^> Task :\S+( (UP-TO-DATE|NO-SOURCE|SKIPPED|FROM-CACHE))?$/,
  /^\[INFO\] (Download(ing|ed) from|Copying|--- )/,
  /^\s*(\[\d+\] |modules by path |orphan modules |cacheable modules |\d+ modules?$|transforming|rendering chunks|computing gzip size)/,
];
// Stack frames inside libraries and runtimes: a run of LIB_RUN or more keeps its first frame.
const LIB_FRAME = /^\s*at\s.*(node_modules[\\/]|node:internal|\(internal\/|\(<anonymous>\)|\bjava\.|\bjavax\.|\bjdk\.|\bsun\.|\borg\.junit\.|\bkotlin\.|\/rustc\/)|^\s*File ".*([\\/](site|dist)-packages[\\/]|[\\/]lib[\\/]python\d|<frozen )/;
const LIB_RUN = 3;
// Lines equal but for their numbers (timestamps, counters, ids): a run of SIMILAR_RUN or more keeps the first and last.
const SIMILAR_RUN = 4;
// Encoded data (base64, hex) that a reader cannot use; kept is a note with its length.
const BLOB = /[A-Za-z0-9+/_-]{300,}={0,2}/g;
const NOISE_MIN = 30;
const DELIBERATE_MAX = 2000; // lines
const RTK = /(^|&&|\|\||;|\|)\s*rtk\s/;
const DELIBERATE = /^\s*(cat|type|sed|awk|head|tail|grep|rg|find|ls|dir|wc|jq|Get-Content|Select-String|gc|git\s+(diff|show|log|blame|grep))\b/i;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

function compress(text) {
  if (!text) return text;
  // CRLF endings first, then progress redraws (\r mid-line): keep only each line's final state.
  let lines = text.replace(ANSI, '').split('\n').map((l) => {
    l = l.replace(/\r+$/, '');
    return l.slice(l.lastIndexOf('\r') + 1);
  });

  let noise = 0;
  if (lines.length > NOISE_MIN) {
    lines = lines.filter((l) => {
      const drop = !IMPORTANT.test(l) && NOISE.some((re) => re.test(l));
      if (drop) noise++;
      return !drop;
    });
  }

  const out = [];
  const few = lines.length <= FEW_LINES;
  const cut = (l) => {
    if (!few) {
      l = l.replace(BLOB, (b) => (/\d/.test(b) && /[a-zA-Z]/.test(b) && !/^[a-z_-]+$/i.test(b) ? `[uto: ${b.length}-char blob]` : b));
      return l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}… [+${l.length - MAX_LINE_CHARS} chars]` : l;
    }
    if (l.length <= BIG_LINE_CHARS) return l;
    const head = BIG_LINE_CHARS * 0.8, tail = BIG_LINE_CHARS * 0.2;
    return `${l.slice(0, head)} … [uto: ${l.length - head - tail} chars omitted] … ${l.slice(-tail)}`;
  };
  for (const l of lines) {
    const line = cut(l);
    const prev = out[out.length - 1];
    if (prev && prev.text === line) prev.n++;
    else out.push({ text: line, n: 1 });
  }
  lines = foldSimilar(foldFrames(out.map((o) => (o.n > 1 ? `${o.text}  [×${o.n}]` : o.text))));

  if (lines.length > MAX_LINES) {
    const middle = lines.slice(HEAD, lines.length - TAIL);
    const keep = new Set();
    middle.forEach((l, i) => { if (IMPORTANT.test(l)) for (let j = Math.max(i - BEFORE, 0); j <= Math.min(i + AFTER, middle.length - 1); j++) keep.add(j); });
    const kept = [...keep].sort((a, b) => a - b).slice(0, MAX_KEPT).map((i) => middle[i]);
    lines = [
      ...lines.slice(0, HEAD),
      `[uto: ${middle.length - kept.length} lines omitted${kept.length ? `, ${kept.length} lines around errors/warnings kept below` : ''}. ${RERUN}]`,
      ...kept,
      ...(kept.length ? ['[uto: tail]'] : []),
      ...lines.slice(lines.length - TAIL),
    ];
  }
  if (noise) lines.push(`[uto: ${noise} progress/pass lines dropped]`);
  return lines.join('\n');
}

// A passing test or build run (PostToolUse fires only on success) keeps its last PASS_KEEP lines, the
// summary. Any line that looks like an error or warning, past "0 failed", keeps the normal trim.
const PASS_KEEP = 15;
function passed(stdout, stderr) {
  const lines = stdout.replace(ANSI, '').replace(/\s+$/, '').split('\n');
  if (lines.length <= PASS_KEEP * 2) return null;
  const alarm = (l) => IMPORTANT.test(l.replace(/\b0\s+(failed|failures?|errors?|warnings?)\b|\b(failed|errors?|warnings?):?\s+0\b/gi, ''));
  if (lines.some(alarm) || stderr.split('\n').some(alarm)) return null;
  return [`[uto: passed; ${lines.length - PASS_KEEP} lines of passing output omitted, summary below. ${RERUN}]`, ...lines.slice(-PASS_KEEP)].join('\n');
}

// Diff hunks of lockfiles, minified files, source maps and snapshots are noise: each becomes one note.
const GIT_DIFF = /^\s*git\s+(-C\s+\S+\s+)?(diff|show|log\b.*\s(-p|--patch)\b)/i;
const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|flake\.lock|[^/]+\.min\.(js|css)|[^/]+\.(js|css)\.map|[^/]+\.snap)$/;
const GENERATED_MIN = 10; // lines; smaller hunks stay
function foldGenerated(text) {
  const out = [];
  let file = null, body = [];
  const flush = () => {
    if (body.length > GENERATED_MIN) out.push(`[uto: ${body.length} diff lines of ${file} omitted (generated file); add "-- ${file}" to the git command to see them]`);
    else out.push(...body);
    file = null; body = [];
  };
  for (const l of text.split('\n')) {
    const m = l.match(/^diff --git a\/.+? b\/(.+)$/);
    if (m || (file && /^commit [0-9a-f]{7,}/.test(l))) flush();
    if (m && GENERATED.test(m[1])) { out.push(l); file = m[1]; continue; }
    if (file && !/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode)/.test(l)) body.push(l);
    else out.push(l);
  }
  flush();
  return out.join('\n');
}

// Absolute paths under the working folder become "./...", in any of its spellings (C:\x, C:/x, /c/x).
const SHORT_MIN = 5; // occurrences; fewer are not worth the legend line
function shortPaths(text, cwd) {
  if (!text || !cwd || cwd.length < 8) return text;
  const fwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const forms = new Set([fwd, fwd.replace(/\//g, '\\'), fwd.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)]);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${[...forms].map(esc).join('|')})(?=[\\\\/])`, /^[A-Za-z]:/.test(fwd) ? 'gi' : 'g');
  let n = 0;
  const out = text.replace(re, () => { n++; return '.'; });
  return n >= SHORT_MIN ? `[uto: ./ is ${cwd}]\n${out}` : text;
}

// A run of library frames keeps its first; the rest become one note. A Python frame's source line
// goes with it.
function foldFrames(lines) {
  const out = [];
  for (let i = 0; i < lines.length;) {
    let j = i, frames = 0;
    while (j < lines.length && LIB_FRAME.test(lines[j])) {
      j++; frames++;
      if (/^\s*File "/.test(lines[j - 1]) && j < lines.length && /^\s{4,}\S/.test(lines[j]) && !/^\s*File "/.test(lines[j])) j++;
    }
    if (frames >= LIB_RUN) {
      const first = /^\s*File "/.test(lines[i]) && i + 1 < j && !LIB_FRAME.test(lines[i + 1]) ? 2 : 1;
      out.push(...lines.slice(i, i + first), `${lines[i].match(/^\s*/)[0]}[uto: ${frames - 1} more library frames]`);
      i = j;
    } else out.push(lines[i++]);
  }
  return out;
}

// Lines equal but for their numbers: a run keeps the first and the last, unless the lines look like errors.
function foldSimilar(lines) {
  const out = [], shape = (l) => l.replace(/\d+/g, '#');
  // Context lines around an error stay, as in the middle cut below.
  const keep = new Set();
  lines.forEach((l, i) => { if (IMPORTANT.test(l)) for (let k = i - BEFORE; k <= i + AFTER; k++) keep.add(k); });
  const foldable = (k) => !keep.has(k) && /\d/.test(lines[k]);
  for (let i = 0; i < lines.length;) {
    let j = i + 1;
    if (foldable(i)) while (j < lines.length && foldable(j) && shape(lines[j]) === shape(lines[i])) j++;
    if (j - i >= SIMILAR_RUN) { out.push(lines[i], `[uto: ${j - i - 2} similar lines]`, lines[j - 1]); i = j; } else out.push(lines[i++]);
  }
  return out;
}

// Returns the replacement tool output, or null when trimming isn't worth it. save(text) keeps the
// full output when lines were cut and returns its path (the hook passes stash.js), so the note points
// Claude to the file instead of a rerun.
// cwd shortens absolute paths under it to "./" (the hook passes the session's cwd).
function trimResult(command, res, save, cwd) {
  if ((command || '').includes('uto:raw') || res.isImage) return null;
  // RTK (Rust Token Killer) already compressed this output; trimming it again only loses lines.
  if (RTK.test(command || '')) return null;
  if (typeof res.stdout !== 'string' && typeof res.stderr !== 'string') return null;
  // Output Claude scoped on purpose (file reads, diffs, searches) is the content it needs: keep it
  // whole unless it is so large that it was almost certainly a mistake (an unbounded cat or git log).
  // Diffs still lose the hunks of lockfiles and other generated files.
  const before = (res.stdout || '') + (res.stderr || '');
  const last = (command || '').split(/&&|\|\||;|\|/).pop();
  const big = before.split('\n').length > DELIBERATE_MAX;
  let tight = res.stdout || '', stdout, stderr = res.stderr || '';
  if (GIT_DIFF.test(last)) {
    tight = foldGenerated(tight);
    stdout = big ? compress(tight) : tight;
  } else if (DELIBERATE.test(last) && !big) return null;
  else {
    tight = tighten(tight);
    stdout = (require('./memory').CHECK.test(last) && passed(tight, stderr)) || compress(tight);
    stderr = compress(stderr);
    stdout = shortPaths(stdout, cwd);
    stderr = shortPaths(stderr, cwd);
  }
  if (before.length - (stdout.length + stderr.length) < MIN_SAVING) return null;
  if (save && (stdout !== tight || stderr !== (res.stderr || ''))) {
    try {
      const file = save(res.stderr ? `${res.stdout || ''}\n--- stderr ---\n${res.stderr}` : res.stdout || '');
      const note = `Full output saved: ${file} (Grep it or Read with offset/limit; no rerun needed)`;
      if (stdout.includes(RERUN)) stdout = stdout.split(RERUN).join(note);
      else if (stderr.includes(RERUN)) stderr = stderr.split(RERUN).join(note);
      else stdout += `\n[uto: ${note}]`;
    } catch { /* no copy: the rerun hint stays */ }
  }
  return { stdout, stderr, interrupted: !!res.interrupted, isImage: false };
}

// Lossless shrink. Pretty-printed JSON loses the whitespace between tokens; strings and numbers are
// copied as they are, never re-serialized, so big ids keep every digit. When the JSON holds lists of
// like objects (API results), it is shown as TOON tables instead if that is TOON_GAIN smaller.
// Other text loses trailing spaces and runs of blank lines.
const TOON_GAIN = 0.8;
const TOON_NOTE = '[uto: JSON shown as TOON, same data: "key[N]{a,b.c}:" then one comma-separated row per item, b.c is a nested field, quoted values are JSON strings]';
function tighten(text) {
  if (!text) return text;
  const t = text.trim();
  if ((t[0] === '{' || t[0] === '[') && t.length > 200) {
    let value;
    try { value = JSON.parse(t); } catch { value = undefined; }
    if (value !== undefined) {
      const min = minifyJson(t);
      // Re-serialized numbers lose digits past 15; keep such JSON as written.
      if (!/\d{16,}/.test(t)) {
        const tt = `${TOON_NOTE}\n${toon(value)}`;
        if (tt.length <= min.length * TOON_GAIN) return tt;
      }
      return min;
    }
  }
  return text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
}

// TOON-style encoding (toonformat.dev): indentation for objects, "key[N]: a,b" for lists of
// primitives, and one header plus one row per item for lists of objects with the same fields.
// Strings stay bare only when they cannot be read as anything else.
const isPrim = (v) => v === null || typeof v !== 'object';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toonKey = (k) => (/^[A-Za-z_][\w-]*$/.test(k) ? k : JSON.stringify(k));
function toonPrim(v) {
  if (typeof v !== 'string') return String(v);
  const bare = /^[^\s",[{][^",\x00-\x1f]*$/.test(v) && !/\s$/.test(v) && !/^(true|false|null|-?[\d.][\d.eE+-]*)$/.test(v);
  return bare ? v : JSON.stringify(v);
}
// Primitive leaves of a row with their dotted paths, or null when a list or empty object is inside.
function leaves(o, prefix, out) {
  const keys = Object.keys(o);
  if (!keys.length) return null;
  for (const k of keys) {
    const p = prefix + toonKey(k), v = o[k];
    if (isPrim(v)) out.push([p, v]);
    else if (!isObj(v) || !leaves(v, `${p}.`, out)) return null;
  }
  return out;
}
function toonTable(arr) {
  if (arr.length < 2 || !arr.every(isObj)) return null;
  const rows = arr.map((o) => leaves(o, '', []));
  if (rows.some((r) => !r)) return null;
  const fields = rows[0].map((l) => l[0]);
  if (rows.some((r) => r.length !== fields.length || r.some((l, i) => l[0] !== fields[i]))) return null;
  return { fields, rows: rows.map((r) => r.map((l) => toonPrim(l[1])).join(',')) };
}
function toonLines(head, v, ind, out) {
  const pad = '  '.repeat(ind), item = head === '-';
  if (isPrim(v)) return out.push(item ? `${pad}- ${toonPrim(v)}` : `${pad}${head}: ${toonPrim(v)}`);
  const h = item ? '-' : head;
  if (Array.isArray(v)) {
    const sp = item ? ' ' : '';
    if (v.every(isPrim)) return out.push(`${pad}${h}${sp}[${v.length}]:${v.length ? ' ' : ''}${v.map(toonPrim).join(',')}`);
    const tab = toonTable(v);
    if (tab) {
      out.push(`${pad}${h}${sp}[${v.length}]{${tab.fields.join(',')}}:`);
      for (const r of tab.rows) out.push(`${pad}  ${r}`);
      return;
    }
    out.push(`${pad}${h}${sp}[${v.length}]:`);
    for (const x of v) toonLines('-', x, ind + 1, out);
    return;
  }
  const keys = Object.keys(v);
  if (!keys.length) return out.push(item ? `${pad}- {}` : `${pad}${head}: {}`);
  if (head) out.push(`${pad}${h}${item ? '' : ':'}`);
  for (const k of keys) toonLines(toonKey(k), v[k], head ? ind + 1 : ind, out);
}
function toon(value) {
  const out = [];
  toonLines('', value, 0, out);
  return out.join('\n');
}

function minifyJson(s) {
  let out = '', inString = false, escaped = false;
  for (const c of s) {
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') { inString = true; out += c; } else if (c !== ' ' && c !== '\n' && c !== '\r' && c !== '\t') out += c;
  }
  return out;
}

// Measured savings for /uto gain and /uto doctor: one line per trim, rotated at 1 MB.
function record(before, after, src) {
  const fs = require('fs'), path = require('path');
  const f = path.join(require('./rules').dataDir, 'uto-stats.jsonl');
  try { if (fs.statSync(f).size > 1e6) fs.renameSync(f, `${f}.1`); } catch { /* no file yet */ }
  fs.appendFileSync(f, `${JSON.stringify({ t: Date.now(), before, after, src })}\n`);
}

// The same command printing the same output again (a status check, a rerun that changed nothing):
// Claude already has it, so it gets one line instead. Kept per session and agent next to guard.js's
// read list; session-start.js clears it after compaction or /clear, when the first copy has left.
// shortcut: parallel Bash calls can race on this file and lose one record (the repeat then shows in
// full); move to one file per command if that ever matters.
const REPEAT_MIN = 1000; // chars of output
const outputsFile = (input) => require('./guard').readsFile(input).replace(/\.json$/, '.out.json');
function repeatResult(input) {
  const r = input.tool_response || {}, command = String(input.tool_input?.command || '');
  const text = typeof r.stdout === 'string' ? r.stdout + (r.stderr || '') : '';
  if (text.length < REPEAT_MIN || command.includes('uto:raw') || r.interrupted) return null;
  const hash = (s) => require('crypto').createHash('sha1').update(s).digest('hex').slice(0, 16);
  const f = outputsFile(input), key = hash(command.trim());
  let seen = {};
  try { seen = JSON.parse(require('fs').readFileSync(f, 'utf8')) || {}; } catch { /* first command */ }
  const same = seen[key] === hash(text);
  if (!same) {
    seen[key] = hash(text);
    try { require('./rules').writeAtomic(f, JSON.stringify(seen)); } catch { /* no record, no dedupe */ }
    return null;
  }
  return { stdout: `[uto: same output as the last time this exact command ran in this session (${text.length} chars); that copy is still in your context. Add "# uto:raw" to see it again.]`, stderr: '', interrupted: false, isImage: false };
}

module.exports = { compress, trimResult, tighten, toon, record, outputsFile, repeatResult, foldGenerated, shortPaths, passed };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      if (require('./rules').readMode() === 'off') return process.exit(0);
      const input = JSON.parse(raw);
      const updated = repeatResult(input) || trimResult(input.tool_input?.command, input.tool_response || {}, require('./stash').stash, input.cwd);
      if (updated) {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: updated },
        }));
        const r = input.tool_response;
        try { record((r.stdout || '').length + (r.stderr || '').length, updated.stdout.length + updated.stderr.length, 'shell'); } catch { /* stats are optional */ }
      }
    } catch { /* fail open: Claude sees the original output */ }
    process.exit(0);
  });
}
