#!/usr/bin/env node
// /uto autocompact: when Claude Code compacts on its own, as a % of the context window.
//   node scripts/autocompact.js           show the setting and the suggested value
//   node scripts/autocompact.js --set N   write env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=N to ~/.claude/settings.json
//   node scripts/autocompact.js --off     remove it
// Changes settings.json only with --set or --off, keeping a copy in settings.json.uto-bak first.
// The variable can only lower the threshold. Some Claude Code versions are reported to ignore it in
// settings.json; exporting it in the shell profile works there.
const fs = require('fs');
const os = require('os');
const path = require('path');

const KEY = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE';
const config = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const file = path.join(config, 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return e.code === 'ENOENT' ? {} : null; } };

function current() {
  const s = readSettings() || {};
  if (s.env && s.env[KEY]) return { value: String(s.env[KEY]), where: 'settings.json env' };
  if (process.env[KEY]) return { value: process.env[KEY], where: 'shell environment' };
  return { value: '', where: '' };
}

// The same 150k / 300k points as the /compact nudge in rules.js, as a share of the window.
function suggested() {
  const s = readSettings() || {};
  return /\[1m\]$/i.test(String(s.model || '')) ? 30 : 75;
}

function write(mutate) {
  const s = readSettings();
  if (!s) throw new Error(`${file} is not valid JSON; left untouched.`);
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.uto-bak`);
  mutate(s);
  require('../hooks/rules').writeAtomic(file, `${JSON.stringify(s, null, 2)}\n`);
}

module.exports = { current, suggested, KEY };

if (require.main === module) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--set') {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n < 10 || n > 95) throw new Error('Give a whole percentage from 10 to 95.');
      write((s) => { s.env = { ...(s.env || {}), [KEY]: String(n) }; });
      console.log(`Set ${KEY}=${n} in ${file} (backup: settings.json.uto-bak). Restart Claude Code to apply.`);
    } else if (args[0] === '--off') {
      write((s) => { if (s.env) delete s.env[KEY]; });
      console.log(`Removed ${KEY} from ${file}. Restart Claude Code to apply.`);
    } else {
      const c = current();
      console.log(c.value ? `Auto-compact at ${c.value}% (${c.where}).` : 'Auto-compact: Claude Code default (near a full window).');
      console.log(`Suggested: ${suggested()}% (compacts around ${suggested() === 30 ? '300k of a 1M' : '150k of a 200k'} window).`);
      console.log('If compaction still waits for a full window after a restart, your Claude Code version ignores the settings.json value: export the variable in your shell profile instead.');
    }
  } catch (e) {
    console.log(`Not changed: ${e.message}`);
    process.exitCode = 1;
  }
}
