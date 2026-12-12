// Keeps the full text of a tool output that UTO cut, with real-looking secrets redacted (the copy
// is new data on disk), so Claude can Grep it or Read a line range
// instead of rerunning the command. Files live in <data>/uto-out: the newest KEEP within MAX_AGE stay.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const KEEP = 50, MAX_AGE = 864e5, MAX_CHARS = 20e6;

function stash(text, ext = 'log') {
  const { resolveDataDir, writeAtomic } = require('./rules');
  const dir = path.join(resolveDataDir(), 'uto-out');
  const file = path.join(dir, `${Date.now()}-${crypto.createHash('sha1').update(text).digest('hex').slice(0, 8)}.${ext}`);
  writeAtomic(file, require('./memory').redact(text.slice(0, MAX_CHARS)));
  try {
    const now = Date.now();
    const old = fs.readdirSync(dir).filter((f) => /^\d+-\w+\.\w+$/.test(f)).sort().reverse()
      .filter((f, i) => i >= KEEP || now - parseInt(f, 10) > MAX_AGE);
    for (const f of old) try { fs.unlinkSync(path.join(dir, f)); } catch { /* another hook pruned it */ }
  } catch { /* pruning is optional */ }
  return file.replace(/\\/g, '/');
}

module.exports = { stash };
