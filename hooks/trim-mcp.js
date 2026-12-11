#!/usr/bin/env node
// PostToolUse(mcp__.*): shrink MCP tool output before Claude sees it, without losing anything.
// MCP results are usually exactly what Claude asked for, so nothing is cut: pretty-printed JSON is
// minified and blank-line runs collapse. Claude Code's own MCP output cap still applies after this.
const { tighten, record } = require('./trim-bash');

const MIN_SAVING = 200; // chars

// MCP output is a string, an array of content blocks, or an object with a content array.
const blocksOf = (res) => (Array.isArray(res) ? res : res && Array.isArray(res.content) ? res.content : null);
const size = (res) => (typeof res === 'string' ? res.length : (blocksOf(res) || []).reduce((a, b) => a + (b && typeof b.text === 'string' ? b.text.length : 0), 0));

// Returns the replacement (a string, or an array of content blocks), or null when it isn't worth it.
function trimMcp(res) {
  if (typeof res === 'string') {
    const t = tighten(res);
    return res.length - t.length >= MIN_SAVING ? t : null;
  }
  const blocks = blocksOf(res);
  if (!blocks) return null;
  let saved = 0;
  const out = blocks.map((b) => {
    if (!b || b.type !== 'text' || typeof b.text !== 'string') return b;
    const text = tighten(b.text);
    saved += b.text.length - text.length;
    return { ...b, text };
  });
  return saved >= MIN_SAVING ? out : null;
}

module.exports = { trimMcp, size };

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      if (require('./rules').readMode() === 'off') return process.exit(0);
      const input = JSON.parse(raw);
      if (!String(input.tool_name || '').startsWith('mcp__')) return process.exit(0);
      const updated = trimMcp(input.tool_response);
      if (updated) {
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: updated } }));
        try { record(size(input.tool_response), size(updated)); } catch { /* stats are optional */ }
      }
    } catch { /* fail open: Claude sees the original output */ }
    process.exit(0);
  });
}
