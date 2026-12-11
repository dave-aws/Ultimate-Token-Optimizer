#!/usr/bin/env node
// CI guard: a change to what users install must raise the plugin version. Otherwise `/plugin update`
// sees the same version, keeps the cached copy, and the change never reaches anyone.
// Usage: node scripts/version-check.js <base ref, e.g. origin/master>
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const base = process.argv[2] || 'origin/master';
const git = (...a) => execFileSync('git', a, { cwd: path.join(__dirname, '..') }).toString();
const MANIFEST = '.claude-plugin/plugin.json';
// Shipped files. Tests and this guard ship too, but changing them changes nothing for users.
const SHIPPED = /^(hooks|skills|scripts)\/|^\.claude-plugin\//;
const TEST_ONLY = /^scripts\/(check|version-check)\.js$/;

const changed = git('diff', '--name-only', `${base}...HEAD`).split('\n').filter((f) => SHIPPED.test(f) && !TEST_ONLY.test(f));
if (!changed.length) {
  console.log('ok: no shipped files changed');
  process.exit(0);
}

const parse = (v) => String(v).split('.').map(Number);
const newer = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const before = JSON.parse(git('show', `${base}:${MANIFEST}`)).version;
const now = JSON.parse(fs.readFileSync(path.join(__dirname, '..', MANIFEST), 'utf8')).version;
if (!newer(now, before)) {
  console.error(`version-check: ${changed.length} shipped file(s) changed (${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', …' : ''}), but ${MANIFEST} is still ${now} (base ${before}). Bump the version and add a CHANGELOG.md entry.`);
  process.exit(1);
}
console.log(`ok: version ${before} -> ${now}`);
