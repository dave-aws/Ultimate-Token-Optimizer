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
process.env.CLAUDE_PLUGIN_DATA = tmp; // in-process require()s too, never the real ~/.claude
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

// Error memory: fail -> edit -> pass records a fix; the same failure later gets the fix back.
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj);
const mem = (event, tool, extra) => hook('memory.js', JSON.stringify({ hook_event_name: event, tool_name: tool, cwd: proj, session_id: 's1', ...extra }));
const fail = (cmd, error) => mem('PostToolUseFailure', 'Bash', { tool_input: { command: cmd }, error });
const pass = (cmd) => mem('PostToolUse', 'Bash', { tool_input: { command: cmd }, tool_response: { stdout: 'ok', stderr: '' } });
const edit = (file) => mem('PostToolUse', 'Edit', { tool_input: { file_path: path.join(proj, file) } });
const pre = (cmd) => mem('PreToolUse', 'Bash', { tool_input: { command: cmd } });
const m = require('../hooks/memory');
assert.strictEqual(m.signature('cd app && FOO=1 npx jest --watch'), 'npx jest');
assert.strictEqual(m.errorKey('Exit code 1\nloading\nError: Cannot find module C:\\a\\b.js line 12'), 'Error: Cannot find module <path> line N');
assert(m.errorKey('Exit code 1\nError: bad token=ghp_abcdefghijklmnopqrstuvwxyz123').includes('[redacted]'), 'secrets redacted');
assert(m.errorKey('Exit code 1\n    throw err;\n(Use `node --trace-uncaught ...` to show where the exception was thrown)\nTypeError: x is not a function').startsWith('TypeError'), 'error line beats a hint that mentions one');
assert(m.errorKey('Traceback (most recent call last):\n  File "a.py", line 3\nValueError: bad input').startsWith('ValueError'), 'python: the exception line, not the traceback header');
for (const c of ["cat > q.js <<'EOF'\nx\nEOF", 'cd a && node -e "x()"', "python3 -c 'x'", 'pwsh -Command Get-Thing', 'bash -c "x"']) assert(m.oneOff(c), `one-off: ${c}`);
for (const c of ['npm test', 'node scripts/check.js', 'python -m pytest', 'git push']) assert(!m.oneOff(c), `not one-off: ${c}`);
assert.strictEqual(m.describeFix({ command: 'npm test\n  --ci', files: [] }), 'ran `npm test --ci`', 'fix shown on one line');
assert.strictEqual(m.describeFix({ command: "cat > a <<'EOF'\nb\nEOF", files: [] }), 'retried', 'heredoc fix not shown');
assert(m.describeFix({ command: `npm run ${'x'.repeat(300)}`, files: [] }).length < 130, 'long fix capped');

assert.strictEqual(fail('npm test', 'Exit code 1\nError: Cannot find module express'), '', 'first failure: nothing to recall');
edit('package.json');
assert.strictEqual(pass('npm test'), '', 'success is silent');
const recall = ctx(fail('npm test -- --ci', 'Exit code 1\nError: Cannot find module express'));
assert(recall.includes('Last fix') && recall.includes('package.json'), 'same failure recalls the fix');
pass('npm test');
assert(m.digest(proj).includes('KNOWN PITFALLS') && m.digest(proj).includes('package.json'), 'pitfalls digest');

// Pre-deploy check: deny push when the last check failed or files changed since it passed.
assert.strictEqual(pre('git push'), '', 'tests passed, nothing edited since: push allowed');
edit('src.js');
assert(JSON.parse(pre('git push origin main')).hookSpecificOutput.permissionDecision === 'deny', 'stale check blocks push');
assert.strictEqual(pre('git push # uto:ship'), '', 'uto:ship overrides');
edit('README.md');
pass('npm test');
edit('docs.md');
assert.strictEqual(pre('git push'), '', 'doc edits do not make checks stale');
fail('npm test', 'Exit code 1\nFAIL src.test.js');
assert(JSON.parse(pre('npm publish')).hookSpecificOutput.permissionDecisionReason.includes('failed'), 'failed check blocks publish');
assert.strictEqual(pre('git status'), '', 'non-deploy commands untouched');

// Memory commands, handled without the model.
const say = (p) => ctx(hook('prompt-tick.js', JSON.stringify({ prompt: p, cwd: proj })));
assert(say('/uto learn run migrations before tests').includes('Saved lesson'));
assert(say('/uto lessons').includes('run migrations before tests'));
assert(m.digest(proj).includes('run migrations before tests'), 'manual lessons show at start');

// One-off scripts are not recorded, and ones stored by older versions are dropped on load.
const heredoc = "cd x && cat > q.js <<'EOF'\nconst a = 1;\nEOF\nnode q.js";
fail(heredoc, 'Exit code 1\nError: boom');
assert.strictEqual(fail(heredoc, 'Exit code 1\nError: boom'), '', 'heredoc failure: nothing recalled');
assert(!m.list(proj).includes('<<'), 'heredoc failure not stored');
{
  const db = m.load(proj);
  db.lessons.push({ sig: 'cat >', cmd: heredoc, error: 'Error: boom', fix: { command: heredoc, files: [] }, count: 3, first: 0, last: 0 });
  fs.writeFileSync(m.storeFile(proj), JSON.stringify(db));
  assert(!m.load(proj).lessons.some((l) => l.sig === 'cat >'), 'old heredoc lessons dropped on load');
  assert(!m.digest(proj).includes('cat >'), 'old heredoc lessons not in the digest');
}

// A store that can't be parsed is never overwritten with an empty one while it may be mid-write;
// once it is clearly old damage, it is kept as .bad and replaced.
{
  const f = m.storeFile(proj), good = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, '{"lessons": [');
  const db = m.load(proj);
  assert(db.readOnly, 'fresh unparseable store is read-only');
  m.save(proj, db);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '{"lessons": [', 'read-only store not overwritten');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(f, old, old);
  assert(!m.load(proj).readOnly && fs.existsSync(`${f}.bad`), 'old damage backed up and replaced');
  fs.writeFileSync(f, good);
}

// Parallel hooks (parallel tool calls) must never wipe or corrupt the store.
{
  const proj2 = path.join(tmp, 'proj2');
  fs.mkdirSync(proj2);
  const runs = Array.from({ length: 20 }, (_, i) => JSON.stringify({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', cwd: proj2, tool_input: { command: `npm run t${i}` }, error: `Error: e${i}` }));
  const par = `const {spawn}=require('child_process');Promise.all(${JSON.stringify(runs)}.map((inp)=>new Promise((ok)=>{const p=spawn(process.execPath,[${JSON.stringify(path.join(__dirname, '..', 'hooks', 'memory.js'))}]);p.on('exit',ok);p.stdin.end(inp);})))`;
  execFileSync('node', ['-e', par], { env });
  const stored = JSON.parse(fs.readFileSync(m.storeFile(proj2), 'utf8'));
  assert(stored.lessons.length > 0, 'parallel writes keep a valid store');
  assert(!fs.readdirSync(path.dirname(m.storeFile(proj2))).some((n) => n.endsWith('.tmp')), 'no temp files left behind');
}

assert(say('/uto forget all').includes('Forgot'));
assert(say('/uto lessons').includes('No lessons'));

// Bash output trimming
const { compress, trimResult } = require('../hooks/trim-bash');
const long = Array.from({ length: 1000 }, (_, i) => (i === 500 ? 'ERROR: boom at line 500' : `ok line ${i}`)).join('\n');
const short = compress(long);
assert(short.split('\n').length < 120, 'long output trimmed');
assert(short.includes('ERROR: boom at line 500'), 'error line from middle kept');
assert(short.includes('ok line 501') && short.includes('ok line 502') && !short.includes('ok line 503'), 'two lines after an error kept for context');
assert(short.includes('ok line 0') && short.includes('ok line 999'), 'head and tail kept');
assert.strictEqual(compress('a\nb'), 'a\nb', 'short output untouched');
assert(trimResult('npm test', { stdout: long }), 'build/test output trimmed');
const huge = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
assert(trimResult('git log', { stdout: huge }), 'deliberate read past 2000 lines still trimmed');
for (const c of ['cat big.js', 'cd x && sed -n 1,900p a.js', 'git diff', 'npm test | tail -200']) assert.strictEqual(trimResult(c, { stdout: long }), null, `deliberate read untouched: ${c}`);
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

// Estimator: one session growing 10k per call to 300k must simulate nudge compactions with a net saving.
const logs = path.join(tmp, 'logs');
fs.mkdirSync(logs);
fs.writeFileSync(path.join(logs, 's.jsonl'), Array.from({ length: 30 }, (_, i) => JSON.stringify({ type: 'assistant', message: { id: `m${i}`, content: [], usage: { input_tokens: 10, cache_read_input_tokens: 20000 + i * 10000, cache_creation_input_tokens: 0, output_tokens: 100 } } })).join('\n'));
const est = JSON.parse(execFileSync('node', [path.join(__dirname, 'estimate.js'), logs, '--json'], { env }).toString());
assert(est.apiCalls === 30 && est.nudgeCompactions > 0 && est.compactAtNudgeTokens > 0 && est.compactAtNudgeCost > 0, 'estimator simulates nudge compactions');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`ok: rule block ~${tokens} tokens; 1000-line Bash output cut ${saved}%`);
