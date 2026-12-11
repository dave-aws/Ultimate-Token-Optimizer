#!/usr/bin/env node
// Read-only: estimates the startup tokens each enabled plugin adds (skill/command/agent
// descriptions + MCP server count) and prints a ranked trim list. Writes nothing.
// shortcut: tokens = chars/4 and hook-injected text is not measured; use /context for exact numbers.
const fs = require('fs');
const path = require('path');
const os = require('os');

const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };

// Frontmatter name + description is what loads at startup, not the body.
function frontmatterChars(file) {
  try {
    const m = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    return m ? m[1].length : 0;
  } catch { return 0; }
}

function measure(root) {
  let chars = 0, items = 0;
  for (const e of ls(path.join(root, 'skills'))) {
    if (!e.isDirectory()) continue;
    const c = frontmatterChars(path.join(root, 'skills', e.name, 'SKILL.md'));
    if (c) { chars += c; items++; }
  }
  for (const dir of ['commands', 'agents']) {
    for (const e of ls(path.join(root, dir))) {
      if (e.isFile() && e.name.endsWith('.md')) { chars += frontmatterChars(path.join(root, dir, e.name)); items++; }
    }
  }
  const mcp = readJson(path.join(root, '.mcp.json'));
  const servers = mcp ? Object.keys(mcp.mcpServers || mcp).length : 0;
  return { tokens: Math.round(chars / 4), items, servers };
}

const installed = (readJson(path.join(claudeDir, 'plugins', 'installed_plugins.json')) || {}).plugins || {};
const enabled = (readJson(path.join(claudeDir, 'settings.json')) || {}).enabledPlugins || {};
const KEEP = /token-optimizer|ultimate-token-optimizer/;

const rows = Object.entries(enabled)
  .filter(([, on]) => on)
  .map(([id]) => {
    const inst = (installed[id] || [])[0];
    return { id, ...(inst ? measure(inst.installPath) : { tokens: 0, items: 0, servers: 0 }), found: !!inst };
  })
  .sort((a, b) => b.tokens - a.tokens || b.servers - a.servers);

const pad = (s, n) => String(s).padEnd(n);
console.log(pad('plugin', 52) + pad('~tokens', 9) + pad('items', 7) + 'mcp');
for (const r of rows) console.log(pad(r.id, 52) + pad(r.found ? r.tokens : '?', 9) + pad(r.items, 7) + r.servers);
const total = rows.reduce((s, r) => s + r.tokens, 0);
console.log(`\nTotal ~${total} tokens from descriptions across ${rows.length} enabled plugins (excludes hook text and MCP tool schemas).`);
const cand = rows.filter((r) => !KEEP.test(r.id) && (r.tokens > 300 || r.servers > 0));
if (cand.length) {
  console.log('\nTrim candidates (confirm each; disable via /plugin or set false in settings.json enabledPlugins):');
  for (const r of cand) console.log(`- ${r.id}  ~${r.tokens} tok, ${r.servers} MCP`);
}
