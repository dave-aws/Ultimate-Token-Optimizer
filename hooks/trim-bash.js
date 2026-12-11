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
];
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
    if (!few) return l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}… [+${l.length - MAX_LINE_CHARS} chars]` : l;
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
  lines = out.map((o) => (o.n > 1 ? `${o.text}  [×${o.n}]` : o.text));

  if (lines.length > MAX_LINES) {
    const middle = lines.slice(HEAD, lines.length - TAIL);
    const keep = new Set();
    middle.forEach((l, i) => { if (IMPORTANT.test(l)) for (let j = Math.max(i - BEFORE, 0); j <= Math.min(i + AFTER, middle.length - 1); j++) keep.add(j); });
    const kept = [...keep].sort((a, b) => a - b).slice(0, MAX_KEPT).map((i) => middle[i]);
    lines = [
      ...lines.slice(0, HEAD),
      `[uto: ${middle.length - kept.length} lines omitted${kept.length ? `, ${kept.length} lines around errors/warnings kept below` : ''}. Rerun with grep or sed -n, or add "# uto:raw" for full output]`,
      ...kept,
      ...(kept.length ? ['[uto: tail]'] : []),
      ...lines.slice(lines.length - TAIL),
    ];
  }
  if (noise) lines.push(`[uto: ${noise} progress/pass lines dropped]`);
  return lines.join('\n');
}

// Returns the replacement tool output, or null when trimming isn't worth it.
function trimResult(command, res) {
  if ((command || '').includes('uto:raw') || res.isImage) return null;
  // RTK (Rust Token Killer) already compressed this output; trimming it again only loses lines.
  if (RTK.test(command || '')) return null;
  // Output Claude scoped on purpose (file reads, diffs, searches) is the content it needs: keep it
  // whole unless it is so large that it was almost certainly a mistake (an unbounded cat or git log).
  const before = (res.stdout || '') + (res.stderr || '');
  if (DELIBERATE.test((command || '').split(/&&|\|\||;|\|/).pop()) && before.split('\n').length <= DELIBERATE_MAX) return null;
  if (typeof res.stdout !== 'string' && typeof res.stderr !== 'string') return null;
  const stdout = compress(tighten(res.stdout || '')), stderr = compress(res.stderr || '');
  if (before.length - (stdout.length + stderr.length) < MIN_SAVING) return null;
  return { stdout, stderr, interrupted: !!res.interrupted, isImage: false };
}

// Lossless shrink. Pretty-printed JSON loses the whitespace between tokens; strings and numbers are
// copied as they are, never re-serialized, so big ids keep every digit. Other text loses trailing
// spaces and runs of blank lines.
function tighten(text) {
  if (!text) return text;
  const t = text.trim();
  if ((t[0] === '{' || t[0] === '[') && t.length > 200) {
    try { JSON.parse(t); return minifyJson(t); } catch { /* not one JSON value */ }
  }
  return text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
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
function record(before, after) {
  const fs = require('fs'), path = require('path');
  const f = path.join(require('./rules').dataDir, 'uto-stats.jsonl');
  try { if (fs.statSync(f).size > 1e6) fs.renameSync(f, `${f}.1`); } catch { /* no file yet */ }
  fs.appendFileSync(f, `${JSON.stringify({ t: Date.now(), before, after })}\n`);
}

module.exports = { compress, trimResult, tighten, record };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      if (require('./rules').readMode() === 'off') return process.exit(0);
      const input = JSON.parse(raw);
      const updated = trimResult(input.tool_input?.command, input.tool_response || {});
      if (updated) {
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: updated },
        }));
        const r = input.tool_response;
        try { record((r.stdout || '').length + (r.stderr || '').length, updated.stdout.length + updated.stderr.length); } catch { /* stats are optional */ }
      }
    } catch { /* fail open: Claude sees the original output */ }
    process.exit(0);
  });
}
