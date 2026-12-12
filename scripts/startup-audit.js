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

// Uses of each plugin in the last USE_DAYS of transcripts: its skills, slash commands, agents and MCP
// tools. Hooks run without a trace, so a hooks-only plugin shows 0 and is never a candidate.
const USE_DAYS = 30;
const USE = /"skill":"([\w.-]+):|<command-name>\/?([\w.-]+):|"subagent_type":"([\w.-]+):|mcp__plugin_([\w-]+?)_[\w-]+?__/g;
function usage() {
  const counts = {}, since = Date.now() - USE_DAYS * 864e5, projects = path.join(claudeDir, 'projects');
  for (const d of ls(projects)) {
    if (!d.isDirectory()) continue;
    for (const f of ls(path.join(projects, d.name))) {
      const p = path.join(projects, d.name, f.name);
      try { if (!f.name.endsWith('.jsonl') || fs.statSync(p).mtimeMs < since) continue; } catch { continue; }
      let text = '';
      try { text = fs.readFileSync(p, 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        // Only what was called: the tool call's own name and input, and typed commands. A name
        // mentioned in text (a search query, a command line) does not count.
        if (!line.includes('"tool_use"') && !line.includes('<command-name>')) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        const content = o.message?.content;
        const said = [];
        if (typeof content === 'string') said.push(...(content.match(/<command-name>[^<]*<\/command-name>/g) || []));
        for (const b of Array.isArray(content) ? content : []) {
          if (b.type === 'tool_use') said.push(`${b.name}__`, `"skill":"${b.input?.skill || ''}"`, `"subagent_type":"${b.input?.subagent_type || ''}"`);
          else if (b.type === 'text') said.push(...(b.text.match(/<command-name>[^<]*<\/command-name>/g) || []));
        }
        for (const s of said) for (const m of s.matchAll(USE)) { const n = m[1] || m[2] || m[3] || m[4]; counts[n] = (counts[n] || 0) + 1; }
      }
    }
  }
  return counts;
}

const settingsFile = path.join(claudeDir, 'settings.json');
const installed = (readJson(path.join(claudeDir, 'plugins', 'installed_plugins.json')) || {}).plugins || {};
const enabled = (readJson(settingsFile) || {}).enabledPlugins || {};
const KEEP = /token-optimizer|ultimate-token-optimizer/;
const args = process.argv.slice(2);

// --disable a@m,b@m: only after the user said yes to each one (see SKILL.md). Backs up settings.json.
if (args[0] === '--disable') {
  const ids = String(args[1] || '').split(',').filter(Boolean);
  const unknown = ids.filter((id) => !(id in enabled));
  const settings = readJson(settingsFile);
  if (!ids.length || unknown.length || !settings) {
    console.log(`Not changed: ${!settings ? 'settings.json could not be read' : unknown.length ? `not in enabledPlugins: ${unknown.join(', ')}` : 'give plugin ids, comma-separated'}.`);
    process.exit(1);
  }
  fs.copyFileSync(settingsFile, `${settingsFile}.uto-bak`);
  for (const id of ids) settings.enabledPlugins[id] = false;
  require('../hooks/rules').writeAtomic(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`Disabled ${ids.join(', ')} (backup: settings.json.uto-bak). Restart Claude Code to apply; /plugin turns them back on.`);
  process.exit(0);
}

const used = usage();
const rows = Object.entries(enabled)
  .filter(([, on]) => on)
  .map(([id]) => {
    const inst = (installed[id] || [])[0];
    return { id, uses: used[id.split('@')[0]] || 0, ...(inst ? measure(inst.installPath) : { tokens: 0, items: 0, servers: 0 }), found: !!inst };
  })
  .sort((a, b) => b.tokens - a.tokens || b.servers - a.servers);

const pad = (s, n) => String(s).padEnd(n);
console.log(pad('plugin', 52) + pad('~tokens', 9) + pad('items', 7) + pad('mcp', 5) + `uses/${USE_DAYS}d`);
for (const r of rows) console.log(pad(r.id, 52) + pad(r.found ? r.tokens : '?', 9) + pad(r.items, 7) + pad(r.servers, 5) + r.uses);
const total = rows.reduce((s, r) => s + r.tokens, 0);
console.log(`\nTotal ~${total} tokens from descriptions across ${rows.length} enabled plugins (excludes hook text and MCP tool schemas).`);
const cand = rows.filter((r) => !KEEP.test(r.id) && !r.uses && (r.tokens > 100 || r.servers > 0));
if (cand.length) {
  const save = cand.reduce((s, r) => s + r.tokens, 0);
  console.log(`\nUnused in ${USE_DAYS} days, ~${save} tokens on every call (confirm each; then: node scripts/startup-audit.js --disable <id,id>):`);
  for (const r of cand) console.log(`- ${r.id}  ~${r.tokens} tok, ${r.servers} MCP`);
}

// The skill list Claude Code actually sent in the newest session, which also holds skills from
// plugins added through the Claude app, an account or an organization rather than ~/.claude.
function listing() {
  const projects = path.join(claudeDir, 'projects');
  const files = ls(projects).filter((d) => d.isDirectory()).flatMap((d) => ls(path.join(projects, d.name))
    .filter((f) => f.name.endsWith('.jsonl')).map((f) => path.join(projects, d.name, f.name)));
  const newest = files.map((f) => { try { return [fs.statSync(f).mtimeMs, f]; } catch { return [0, f]; } }).sort((a, b) => b[0] - a[0]).slice(0, 5);
  for (const [, f] of newest) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.includes('"skill_listing"')) continue;
      let a;
      try { a = JSON.parse(line).attachment; } catch { continue; }
      if (!a || a.type !== 'skill_listing' || typeof a.content !== 'string') continue;
      const by = {};
      for (const l of a.content.split('\n')) {
        const m = l.match(/^- ([\w.-]+):[\w.-]+:/);
        const k = m ? m[1] : '(standalone skills)';
        by[k] = (by[k] || 0) + l.length + 1;
      }
      return { total: a.content.length, by };
    }
  }
  return null;
}
const list = listing();
if (list) {
  const local = new Set(Object.keys(enabled).map((id) => id.split('@')[0]));
  const extra = Object.entries(list.by).filter(([k]) => !local.has(k) && k !== '(standalone skills)').sort((a, b) => b[1] - a[1]);
  console.log(`\nSkill list sent on every call in your newest session: ~${Math.round(list.total / 4)} tokens.`);
  if (extra.length) {
    const unused = extra.filter(([k]) => !used[k]);
    console.log(`From plugins not in ~/.claude (added through the Claude app, your account or your organization; turn them off where they were added):`);
    for (const [k, c] of extra) console.log(`- ${pad(k, 34)} ~${pad(Math.round(c / 4), 6)} tok  ${used[k] ? `used ${used[k]}x` : 'unused'} in ${USE_DAYS}d`);
    if (unused.length) console.log(`Unused ones: ~${Math.round(unused.reduce((s, [, c]) => s + c, 0) / 4)} tokens on every call.`);
  }
}
