#!/usr/bin/env node
// /uto doctor: read-only health report. Changes nothing.
//   node scripts/doctor.js [project dir]          full report
//   node scripts/doctor.js [project dir] --gain   only the savings measured on this machine
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readMode, dataDir } = require('../hooks/rules');
const mem = require('../hooks/memory');

const args = process.argv.slice(2);
const cwd = args.find((a) => !a.startsWith('--')) || process.cwd();
const config = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const root = path.join(__dirname, '..');
const fmt = (x) => Math.round(x).toLocaleString('en-US');
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v).split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

function gain() {
  const rows = [`${path.join(dataDir, 'uto-stats.jsonl')}.1`, path.join(dataDir, 'uto-stats.jsonl')]
    .flatMap((f) => read(f).split('\n'))
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
  if (!rows.length) return ['Measured savings: none yet. They are recorded each time a long shell output is trimmed.'];
  const before = rows.reduce((a, r) => a + r.before, 0), after = rows.reduce((a, r) => a + r.after, 0);
  return [
    `Measured savings since ${new Date(rows[0].t).toISOString().slice(0, 10)} (this machine, last ~1 MB of records):`,
    `  ${fmt(rows.length)} shell outputs trimmed, ${fmt(before / 4)} tokens cut to ${fmt(after / 4)} (${Math.round((1 - after / before) * 100)}% less).`,
    `  Each removed token also stays out of every later call's re-read until the next /compact.`,
  ];
}

function report() {
  const out = [];
  const version = JSON.parse(read(path.join(root, '.claude-plugin', 'plugin.json'))).version;
  out.push(`UTO ${version}, running from ${root}`);

  // Every cached copy of the plugin. A newer one than this means Claude Code needs a restart.
  const cache = path.join(config, 'plugins', 'cache');
  let versions = [];
  try {
    for (const market of fs.readdirSync(cache)) {
      const dir = path.join(cache, market, 'ultimate-token-optimizer');
      if (fs.existsSync(dir)) versions.push(...fs.readdirSync(dir));
    }
  } catch { /* no cache */ }
  versions = [...new Set(versions)].sort((a, b) => (newer(a, b) ? 1 : -1));
  if (versions.length) {
    out.push(`  cached versions: ${versions.join(', ')}`);
    const top = versions[versions.length - 1];
    if (newer(top, version)) out.push(`  ! ${top} is installed but ${version} is running: restart Claude Code.`);
    if (versions.length > 1) out.push(`  older cached copies can be deleted from ${cache}`);
  }

  out.push(`Mode: ${readMode()}. Data: ${dataDir}`);

  let enabled = {};
  try { enabled = JSON.parse(read(path.join(config, 'settings.json'))).enabledPlugins || {}; } catch { /* none */ }
  const on = Object.keys(enabled).filter((k) => enabled[k]);
  const dup = on.filter((k) => /^(caveman|ponytail)@/.test(k));
  if (dup.length) out.push(`  ! ${dup.join(', ')} also enabled: their rules duplicate UTO's. /uto audit offers to trim them.`);
  out.push(on.some((k) => /^token-optimizer@/.test(k)) ? '  token-optimizer: enabled' : '  ! token-optimizer not enabled: /uto gain and the read-cache depend on it.');

  const memDir = path.join(dataDir, 'uto-memory');
  let stores = [];
  try { stores = fs.readdirSync(memDir).filter((f) => f.endsWith('.json')); } catch { /* none */ }
  const size = stores.reduce((a, f) => a + fs.statSync(path.join(memDir, f)).size, 0);
  out.push(`Error memory: ${stores.length} project store(s), ${fmt(size / 1024)} KB.`);
  const db = mem.load(cwd);
  if (db.readOnly) out.push('  ! this project\'s store could not be read; it is left untouched.');
  const fixed = db.lessons.filter((l) => l.fix).length;
  out.push(`  ${db.project}: ${db.lessons.length} lessons, ${fixed} with a known fix.`);
  // Lessons that name no repeatable command. Numbers match /uto lessons and /uto forget.
  db.lessons.forEach((l, i) => {
    if (!l.manual && (!l.sig || /[<>]/.test(l.sig))) out.push(`  ? lesson ${i + 1} names no repeatable command (\`${l.sig}\`): /uto forget ${i + 1}`);
  });
  const c = db.lastCheck;
  const short = (s) => (s.length > 80 ? `${s.slice(0, 79)}…` : s);
  if (c) out.push(`  last check: \`${short(c.cmd)}\` ${c.ok ? 'passed' : 'FAILED'} ${new Date(c.at).toLocaleString('sv-SE').slice(0, 16)}${db.lastEdit > c.at ? ', files changed since' : ''}`);

  out.push(...landing());
  const ac = require('./autocompact').current();
  out.push(ac.value ? `Auto-compact at ${ac.value}% of the window (${ac.where}).` : '  ? auto-compact runs only near a full window: /uto autocompact sets it earlier.');
  return out.concat(gain());
}

// Claude Code falls back to the raw output, silently, when a hook's replacement has the wrong shape.
// So: trims the hooks recorded in the last LAND_DAYS, against UTO notes that reached the transcripts.
// shortcut: counts notes, not individual trims; it catches a replacement that never lands, which is
// the failure that matters.
const LAND_DAYS = 7;
const NOTE = /\[uto: (\d+ lines omitted|passed;|same output as|JSON shown as TOON|result is \d+ chars|\d+ progress\/pass lines|\d+ similar lines|\d+ more library frames|\.\/ is )/;
function landing() {
  const since = Date.now() - LAND_DAYS * 864e5;
  const rows = [`${path.join(dataDir, 'uto-stats.jsonl')}.1`, path.join(dataDir, 'uto-stats.jsonl')]
    .flatMap((f) => read(f).split('\n')).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && r.t >= since);
  if (!rows.length) return [];
  const trims = { shell: 0, mcp: 0 }, seen = { shell: 0, mcp: 0 };
  for (const r of rows) trims[r.src === 'mcp' ? 'mcp' : 'shell']++;
  const projects = path.join(config, 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(projects); } catch { /* no logs */ }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(projects, d)).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const p = path.join(projects, d, f);
      try { if (fs.statSync(p).mtimeMs < since) continue; } catch { continue; }
      const names = new Map();
      for (const line of read(p).split('\n')) {
        if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
          if (b.type === 'tool_use') names.set(b.id, b.name);
          else if (b.type === 'tool_result' && NOTE.test(JSON.stringify(b.content))) {
            const n = names.get(b.tool_use_id) || '';
            if (/^(Bash|PowerShell)$/.test(n)) seen.shell++;
            else if (n.startsWith('mcp__')) seen.mcp++;
          }
        }
      }
    }
  }
  return Object.keys(trims).filter((k) => trims[k]).map((k) => (seen[k]
    ? `Replacements reach Claude: ${k} ${seen[k]} notes seen in transcripts for ${trims[k]} trims (last ${LAND_DAYS} days).`
    : `  ! ${trims[k]} ${k} trims recorded in the last ${LAND_DAYS} days, but no UTO note reached a transcript: Claude Code may be rejecting the replacement shape. Report it with your Claude Code version.`));
}

console.log((args.includes('--gain') ? gain() : report()).join('\n'));
