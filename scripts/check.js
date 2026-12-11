#!/usr/bin/env node
// Self-check: rule block stays small; /uto switches persist; hooks emit valid JSON; Bash trimming is safe. Uses a temp data dir.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uto-'));
// Isolated config dir with no overlapping plugins, so the budget check is stable.
const env = { ...process.env, CLAUDE_PLUGIN_DATA: tmp, CLAUDE_CONFIG_DIR: tmp };
const hook = (f, input = '') => execFileSync('node', [path.join(__dirname, '..', 'hooks', f)], { env, input }).toString();
const ctx = (out) => (out ? JSON.parse(out).hookSpecificOutput.additionalContext : '');

const start = ctx(hook('session-start.js'));
const tokens = Math.round(start.length / 4);
assert(start.includes('mode: full'), 'default mode is full');
assert(tokens <= 600, `rule block ~${tokens} tokens, budget 600`);

assert(!start.includes('NOTE:'), 'no overlap note without caveman/ponytail');
fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ enabledPlugins: { 'caveman@caveman': true } }));
assert(ctx(hook('session-start.js')).includes('caveman@caveman also enabled'), 'overlap note');
fs.rmSync(path.join(tmp, 'settings.json'));

assert(ctx(hook('prompt-tick.js', '{"prompt":"fix the bug"}')).startsWith('UTO:full'), 'first prompt gets reminder');
assert(ctx(hook('prompt-tick.js', '{"prompt":"/uto ultra"}')).includes('mode: ultra'));
assert(ctx(hook('session-start.js')).includes('mode: ultra'), 'mode persists');
const ticks = [1, 2, 3, 4].map(() => ctx(hook('prompt-tick.js', '{"prompt":"next"}')));
assert.deepStrictEqual(ticks.map(Boolean), [false, false, false, true], 'reminder every 4th prompt');

// Context nudge: fires past 150k, once per +50k per session.
const transcript = path.join(tmp, 't.jsonl');
const usage = (n) => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 1, cache_read_input_tokens: n, cache_creation_input_tokens: 0 } } }) + '\n';
const said = (n) => { fs.appendFileSync(transcript, usage(n)); return ctx(hook('prompt-tick.js', JSON.stringify({ prompt: 'go', session_id: 's1', transcript_path: transcript }))); };
assert(!said(90000).includes('context is'), 'no nudge under 150k');
assert(said(160000).includes('context is ~160k'), 'nudge past 150k');
assert(!said(180000).includes('context is'), 'no repeat within +50k');
assert(said(215000).includes('context is ~215k'), 'nudge again after +50k');

// Bash output trimming
const { compress } = require('../hooks/trim-bash');
const long = Array.from({ length: 1000 }, (_, i) => (i === 500 ? 'ERROR: boom at line 500' : `ok line ${i}`)).join('\n');
const short = compress(long);
assert(short.split('\n').length < 120, 'long output trimmed');
assert(short.includes('ERROR: boom at line 500'), 'error line from middle kept');
assert(short.includes('ok line 0') && short.includes('ok line 999'), 'head and tail kept');
assert.strictEqual(compress('a\nb'), 'a\nb', 'short output untouched');
assert.strictEqual(compress('x\nx\nx'), 'x  [×3]', 'repeats collapsed');
assert.strictEqual(compress('\x1b[32mgreen\x1b[0m'), 'green', 'ANSI stripped');
assert.strictEqual(compress('10%\r50%\r100%'), '100%', 'progress redraws collapsed');
assert.strictEqual(compress('a\r\nb\r\n'), 'a\nb\n', 'CRLF lines kept, not blanked');
const pip = [...Array.from({ length: 60 }, (_, i) => `Collecting pkg${i}`), 'ERROR: no matching version', 'Successfully installed x'].join('\n');
assert(compress(pip).startsWith('ERROR: no matching version'), 'install chatter dropped, error kept');
assert(compress(pip).includes('60 progress/pass lines dropped'), 'drop is announced');
assert(compress(['ok  example.com/pkg 0.12s', 'ok, done'].concat(Array(40).fill('x')).join('\n')).includes('ok, done'), 'only go-test ok lines are noise');
const post = (cmd, stdout) => hook('trim-bash.js', JSON.stringify({ tool_input: { command: cmd }, tool_response: { stdout, stderr: '', interrupted: false, isImage: false } }));
hook('prompt-tick.js', '{"prompt":"/uto full"}');
assert(JSON.parse(post('npm test', long)).hookSpecificOutput.updatedToolOutput.stdout.length < long.length / 5, 'hook trims');
assert.strictEqual(post('npm test # uto:raw', long), '', 'uto:raw opts out');
assert.strictEqual(post('ls', 'a\nb'), '', 'small output passes through');
assert.strictEqual(hook('trim-bash.js', 'not json'), '', 'bad input fails open');
hook('prompt-tick.js', '{"prompt":"/uto off"}');
assert.strictEqual(post('npm test', long), '', 'off: no trimming');
const saved = Math.round((1 - short.length / long.length) * 100);

assert.strictEqual(hook('session-start.js'), '', 'off emits nothing');
assert.strictEqual(hook('subagent-start.js'), '', 'off emits nothing for subagents');
assert.strictEqual(hook('prompt-tick.js', 'not json'), '', 'bad input fails open');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`ok: rule block ~${tokens} tokens; 1000-line Bash output cut ${saved}%`);
