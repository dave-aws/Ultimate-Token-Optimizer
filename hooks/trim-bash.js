#!/usr/bin/env node
// PostToolUse(Bash): shrink long output before Claude sees it. The command already ran;
// only Claude's view changes. Keeps head, tail and any error-looking lines from the middle.
// Opt out per command by adding the comment "# uto:raw".

const HEAD = 40, TAIL = 60, MAX_LINES = HEAD + TAIL + 50, MAX_LINE_CHARS = 400, MAX_KEPT = 25;
const IMPORTANT = /error|fail|exception|traceback|panic|fatal|warn|denied|not found|assert/i;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

function compress(text) {
  if (!text) return text;
  // Progress bars redraw with \r: keep only the final state of each line.
  let lines = text.replace(ANSI, '').split('\n').map((l) => l.slice(l.lastIndexOf('\r') + 1));

  const out = [];
  for (const l of lines) {
    const line = l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}… [+${l.length - MAX_LINE_CHARS} chars]` : l;
    const prev = out[out.length - 1];
    if (prev && (prev.text === line)) prev.n++;
    else out.push({ text: line, n: 1 });
  }
  lines = out.map((o) => (o.n > 1 ? `${o.text}  [×${o.n}]` : o.text));

  if (lines.length > MAX_LINES) {
    const middle = lines.slice(HEAD, lines.length - TAIL);
    const kept = middle.filter((l) => IMPORTANT.test(l)).slice(0, MAX_KEPT);
    lines = [
      ...lines.slice(0, HEAD),
      `[uto: ${middle.length - kept.length} lines omitted${kept.length ? `, ${kept.length} error/warn lines kept below` : ''}. Rerun with grep or sed -n, or add "# uto:raw" for full output]`,
      ...kept,
      ...(kept.length ? ['[uto: tail]'] : []),
      ...lines.slice(lines.length - TAIL),
    ];
  }
  return lines.join('\n');
}

module.exports = { compress };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      if (require('./rules').readMode() === 'off') return process.exit(0);
      const input = JSON.parse(raw);
      const res = input.tool_response || {};
      if ((input.tool_input?.command || '').includes('uto:raw') || res.isImage) return process.exit(0);
      if (typeof res.stdout !== 'string' && typeof res.stderr !== 'string') return process.exit(0);
      const stdout = compress(res.stdout || ''), stderr = compress(res.stderr || '');
      if (stdout === (res.stdout || '') && stderr === (res.stderr || '')) return process.exit(0);
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          updatedToolOutput: { stdout, stderr, interrupted: !!res.interrupted, isImage: false },
        },
      }));
    } catch { /* fail open: Claude sees the original output */ }
    process.exit(0);
  });
}
