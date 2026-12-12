#!/usr/bin/env node
// PostToolUse(mcp__.*): shrink MCP tool output before Claude sees it, without losing anything.
// MCP results are usually exactly what Claude asked for, so up to OFFLOAD chars nothing is cut:
// pretty-printed JSON is minified (or shown as TOON tables) and blank-line runs collapse. A bigger
// result is saved whole to a file and Claude sees its first PREVIEW chars plus the path, to Grep or
// Read in parts. Claude Code's own MCP output cap still applies after this.
const { tighten, record } = require('./trim-bash');

const MIN_SAVING = 200; // chars
const OFFLOAD = 40000, PREVIEW = 8000; // chars; ~10k and ~2k tokens

// MCP output is a string, an array of content blocks, or an object with a content array.
const blocksOf = (res) => (Array.isArray(res) ? res : res && Array.isArray(res.content) ? res.content : null);
const size = (res) => (typeof res === 'string' ? res.length : (blocksOf(res) || []).reduce((a, b) => a + (b && typeof b.text === 'string' ? b.text.length : 0), 0));

// Returns the replacement (a string, or an array of content blocks), or null when it isn't worth it.
// save(text, ext) stores a result over OFFLOAD and returns its path (the hook passes stash.js).
function trimMcp(res, save) {
  if (typeof res === 'string') {
    const t = tighten(res);
    const p = save && t.length > OFFLOAD && offload(t, save);
    if (p) return p;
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
  const text = out.filter((b) => b && b.type === 'text' && typeof b.text === 'string');
  if (save && size(text) > OFFLOAD) {
    const preview = offload(text.map((b) => b.text).join('\n\n'), save);
    if (preview) return [{ type: 'text', text: preview }, ...out.filter((b) => !text.includes(b))];
  }
  return saved >= MIN_SAVING ? out : null;
}

function offload(text, save) {
  try {
    const file = save(text, text.startsWith('[uto: JSON shown as TOON') ? 'toon' : /^[[{]/.test(text) ? 'json' : 'txt');
    return `${text.slice(0, PREVIEW)}\n[uto: result is ${text.length} chars (~${Math.round(text.length / 4000)}k tokens); the first ${PREVIEW} are above. Full result saved: ${file}. Grep it or Read it with offset/limit for the rest.]`;
  } catch { return null; } // no copy: Claude gets the whole result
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
      const updated = trimMcp(input.tool_response, require('./stash').stash);
      if (updated) {
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: updated } }));
        try { record(size(input.tool_response), size(updated), 'mcp'); } catch { /* stats are optional */ }
      }
    } catch { /* fail open: Claude sees the original output */ }
    process.exit(0);
  });
}
