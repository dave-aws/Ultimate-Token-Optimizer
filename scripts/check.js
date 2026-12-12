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
assert(said(150000).includes('context is ~150k'), 'nudge at 150k');
assert(!said(180000).includes('context is'), 'no repeat within +50k');
// Past 200k the window must be 1M: the next nudge waits for 300k, then +100k.
assert(!said(260000).includes('context is'), '1M window: no nudge under 300k');
assert(said(310000).includes('context is ~310k'), '1M window: nudge past 300k');
assert(!said(390000).includes('context is'), '1M window: no repeat within +100k');
assert(said(420000).includes('context is ~420k'), '1M window: nudge again after +100k');
// A [1m] model at SessionStart skips the 150k nudge.
hook('session-start.js', JSON.stringify({ session_id: 's1m', model: 'claude-opus-5-5[1m]', source: 'startup' }));
const said1m = (n) => { fs.appendFileSync(transcript, usage(n)); return ctx(hook('prompt-tick.js', JSON.stringify({ prompt: 'go', session_id: 's1m', transcript_path: transcript }))); };
assert(!said1m(160000).includes('context is'), '[1m] model: no nudge at 160k');

// A prompt carrying a real-looking key is blocked before it reaches the transcript.
const fakeKey = 'AKIA' + '7Q'.repeat(8); // built at runtime so this file holds no key-shaped string
const blocked = JSON.parse(hook('prompt-tick.js', JSON.stringify({ prompt: `use ${fakeKey} for s3` })) || '{}');
assert(blocked.decision === 'block' && blocked.reason.includes('AWS access key'), 'secret prompt blocked');
assert(!hook('prompt-tick.js', JSON.stringify({ prompt: `use ${fakeKey} uto:allow` })).includes('block'), 'uto:allow sends it');
assert(!hook('prompt-tick.js', JSON.stringify({ prompt: 'docs key AKIAIOSFODNN7EXAMPLE' })).includes('block'), 'documentation key allowed');

// Sessions open side by side keep their own reminder rhythm.
const turn = (sid) => Boolean(ctx(hook('prompt-tick.js', JSON.stringify({ prompt: 'go', session_id: sid }))));
const both = [];
for (let i = 0; i < 5; i++) both.push(turn('pa'), turn('pb'));
assert.deepStrictEqual(both, [true, true, false, false, false, false, false, false, true, true], 'per-session reminders');

// One upgrade notice on the first prompt after a version change; a fresh install stays silent.
fs.writeFileSync(path.join(tmp, '.uto-version'), '0.0.1');
fs.writeFileSync(path.join(tmp, '.uto-turns'), '7');
const version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;
assert(ctx(hook('prompt-tick.js', '{"prompt":"go","session_id":"pu"}')).includes(`UTO was updated from 0.0.1 to ${version}`), 'upgrade notice');
assert(!ctx(hook('prompt-tick.js', '{"prompt":"go","session_id":"pu"}')).includes('updated'), 'upgrade notice once');
assert(!fs.existsSync(path.join(tmp, '.uto-turns')), 'old state files removed on upgrade');

// Every hook command exactly as plugin.json runs it, through bash (Git Bash on Windows) with a
// /c/... style CLAUDE_PLUGIN_ROOT, so the path rewrite in each command is tested too.
{
  const repo = path.join(__dirname, '..');
  let bash = 'bash';
  if (process.platform === 'win32') {
    try { bash = path.resolve(execFileSync('git', ['--exec-path']).toString().trim(), '..', '..', '..', 'bin', 'bash.exe'); } catch { bash = ''; }
    if (bash && !fs.existsSync(bash)) bash = '';
  }
  if (bash) {
    const root = process.platform === 'win32' ? repo.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/') : repo;
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, '.claude-plugin', 'plugin.json'), 'utf8'));
    for (const [event, groups] of Object.entries(manifest.hooks)) {
      for (const { command } of groups.flatMap((g) => g.hooks)) {
        const out = execFileSync(bash, ['-c', command], { env: { ...env, CLAUDE_PLUGIN_ROOT: root }, input: '{}' }).toString();
        if (event === 'PreCompact') assert(out.includes('KEEP'), 'PreCompact command from plugin.json prints plain-text instructions');
        else if (out) JSON.parse(out);
        if (event === 'SessionStart') assert(ctx(out).includes('ULTIMATE TOKEN OPTIMIZER'), 'SessionStart command from plugin.json runs through bash');
      }
    }
  } else console.log('skip: no bash found for the plugin.json command test');
}

// Error memory: fail -> edit -> pass records a fix; the same failure later gets the fix back.
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj);
const mem = (event, tool, extra) => hook('memory.js', JSON.stringify({ hook_event_name: event, tool_name: tool, cwd: proj, session_id: 's1', ...extra }));
const fail = (cmd, error) => mem('PostToolUseFailure', 'Bash', { tool_input: { command: cmd }, error });
const pass = (cmd) => mem('PostToolUse', 'Bash', { tool_input: { command: cmd }, tool_response: { stdout: 'ok', stderr: '' } });
const edit = (file) => mem('PostToolUse', 'Edit', { tool_input: { file_path: path.join(proj, file) } });
// PreToolUse runs guard.js, which runs its own guards, then memory.js's deploy check.
const guard = (tool, ti) => hook('guard.js', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, cwd: proj, session_id: 's1', tool_input: ti }));
const pre = (cmd) => guard('Bash', { command: cmd });
const reason = (o) => (o ? JSON.parse(o).hookSpecificOutput.permissionDecisionReason : '');
const denied = (cmd) => reason(pre(cmd));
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
// A recalled fix that is followed by the same failure again is dropped, then re-learned.
fail('npm run lint', 'Error: plugin missing');
edit('eslint.config.js');
pass('npm run lint');
assert(ctx(fail('npm run lint', 'Error: plugin missing')).includes('Last fix'), 'fix recalled');
assert(ctx(fail('npm run lint', 'Error: plugin missing')).includes('fix is dropped'), 'failed again after recall: fix dropped');
assert(!m.load(proj).lessons.find((l) => l.sig === 'npm run lint').fix, 'lesson back to unresolved');
pass('npm run lint');
assert(m.load(proj).lessons.find((l) => l.sig === 'npm run lint').fix, 'next success re-learns a fix');
assert(m.digest(proj).includes('KNOWN PITFALLS') && m.digest(proj).includes('package.json'), 'pitfalls digest');

// Pre-deploy check: deny push when the last check failed or files changed since it passed.
assert.strictEqual(pre('git push'), '', 'tests passed, nothing edited since: push allowed');
edit('src.js');
assert(denied('git push origin main'), 'stale check blocks push');
assert.strictEqual(pre('git push # uto:ship'), '', 'uto:ship overrides');
edit('README.md');
pass('npm test');
edit('docs.md');
assert.strictEqual(pre('git push'), '', 'doc edits do not make checks stale');
fail('npm test', 'Exit code 1\nFAIL src.test.js');
assert(denied('npm publish').includes('failed'), 'failed check blocks publish');
assert.strictEqual(pre('git status'), '', 'non-deploy commands untouched');

// Deploys are matched per simple command: deploy words in a message or heredoc are not commands.
pass('npm test');
assert.strictEqual(pre('git commit -m "fix git push; npm publish"'), '', 'deploy words in a commit message ignored');
assert.strictEqual(pre("cat > notes.sh <<'EOF'\ngit push\nEOF"), '', 'deploy words in a heredoc ignored');
assert.strictEqual(pre('git push --dry-run'), '', 'dry run allowed');
assert.deepStrictEqual(m.segments('FOO=1 git commit -m "a; git push" && git push'), ['git commit -m ""', 'git push']);
// Edits made through the shell make the check stale, like the Edit tool.
pass('sed -i s/a/b/ src.js');
assert(denied('npm run build && git -C app push'), 'shell edit, then push: denied');
pass('npm test');
assert.strictEqual(pre('git push'), '', 'check current again');
for (const c of ['echo hi > /dev/null', 'node x.js > "$TEMP/out.txt"', 'npm test 2>&1 | tee test.log', 'ls > notes.md', 'echo "a > b"', 'cmd 2>err.txt', 'node -e "a=>b"'])
  assert(!m.shellEdits(c), `not an edit: ${c}`);
for (const c of ['sed -i s/a/b/ a.js', 'echo x > src/a.js', "cat > \"src/b.js\" <<'EOF'\nx\nEOF", 'git pull', 'Set-Content a.ps1 x', 'echo x | tee -a src/c.js'])
  assert(m.shellEdits(c), `edit: ${c}`);

// Guards: destructive commands, secrets written to source, whole reads of generated files.
for (const c of ['rm -rf /', 'sudo rm -rf ~', 'cd a && rm -r -f .', 'git clean -fdx', 'git commit -m "x" --no-verify', 'git push --force origin main', 'git push origin +master', 'kubectl delete ns prod', 'terraform destroy', 'docker compose down -v', 'psql -c "DROP TABLE users"', 'dd if=a of=/dev/sda'])
  assert(denied(c).includes('UTO guard'), `guarded: ${c}`);
for (const c of ['rm -rf ./build', 'rm -rf node_modules', 'git clean -n', 'git commit -m "note --no-verify use"', 'git push --force-with-lease origin feat', 'git push -f origin feat', 'kubectl delete pod x --dry-run=client', 'echo "DROP TABLE x"', 'rm -rf / # uto:allow'])
  assert(!denied(c).includes('UTO guard'), `not guarded: ${c}`);
const g = require('../hooks/guard');
assert(reason(guard('Write', { file_path: path.join(proj, 'src', 'aws.js'), content: `const key = "${fakeKey}";` })).includes('AWS access key'), 'secret write denied');
assert.strictEqual(guard('Write', { file_path: path.join(proj, '.env'), content: `KEY=${fakeKey}` }), '', '.env may hold secrets');
assert.strictEqual(guard('Edit', { file_path: path.join(proj, 'test', 'a.test.js'), new_string: fakeKey }), '', 'test files may hold fake keys');
assert.strictEqual(g.findSecret('sk-' + 'abcdefgh'.repeat(5)), '', 'no digits: not a key');
const read = (f, extra) => reason(guard('Read', { file_path: path.join(proj, f), ...extra }));
assert(read('node_modules/x/index.js').includes('dependency'), 'node_modules read denied');
assert(read('package-lock.json').includes('lockfile'), 'lockfile read denied');
assert(read('web/app.min.js').includes('minified'), 'minified read denied');
assert.strictEqual(read('package-lock.json', { limit: 40 }), '', 'targeted read allowed');
assert.strictEqual(read('src/app.js'), '', 'source read allowed');
assert.strictEqual(read('dist/app.js'), '', 'dist outside a git repo: may be source, allowed');
fs.writeFileSync(path.join(proj, '.claudeignore'), '# data dumps\n*.csv\nfixtures/big/\n!keep.csv\n');
assert(read('data/rows.csv').includes('.claudeignore'), '.claudeignore pattern');
assert(read('fixtures/big/a.json').includes('.claudeignore'), '.claudeignore folder');
assert.strictEqual(read('keep.csv'), '', '.claudeignore negation');
fs.rmSync(path.join(proj, '.claudeignore'));

// Loop guard: the same failure 3 times this session gets a nudge, 5 times a stop; a success resets it.
const loopFail = () => ctx(fail('npx vitest run', 'Exit code 1\nError: expected 2 to be 3'));
const loop = [1, 2, 3, 4, 5].map(loopFail);
assert(!loop[1].includes('loop guard') && loop[2].includes('change the approach') && loop[4].includes('ask how to proceed'), 'loop guard at 3 and 5');
pass('npx vitest run');
assert(!loopFail().includes('loop guard'), 'success resets the loop count');

// Re-reads: an unchanged file read whole again is denied once; edits, ranges, subagents and
// compaction let it through. A file over ~15k tokens read whole is denied once.
{
  const rd = (file, extra = {}, ids = {}) => reason(hook('guard.js', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', cwd: proj, session_id: 'rr', ...ids, tool_input: { file_path: file, ...extra } })));
  const f = path.join(proj, 'mid.js'), big = path.join(proj, 'big.js');
  fs.writeFileSync(f, 'x'.repeat(4000));
  assert.strictEqual(rd(f), '', 'first read allowed');
  assert(rd(f).includes('still in your context'), 'unchanged re-read denied');
  assert.strictEqual(rd(f), '', 'second try goes through');
  fs.writeFileSync(f, 'y'.repeat(4100));
  assert.strictEqual(rd(f), '', 'changed file: read allowed');
  assert.strictEqual(rd(f, { offset: 10, limit: 20 }), '', 'ranged read allowed');
  assert.strictEqual(rd(f, {}, { agent_id: 'sub1' }), '', 'a subagent has its own reads');
  hook('session-start.js', JSON.stringify({ session_id: 'rr', source: 'compact', cwd: proj }));
  assert.strictEqual(rd(f), '', 'after compaction: read allowed');
  fs.writeFileSync(path.join(proj, 'tiny.js'), 'a');
  rd(path.join(proj, 'tiny.js'));
  assert.strictEqual(rd(path.join(proj, 'tiny.js')), '', 'small files: re-read not worth a round trip');
  fs.writeFileSync(big, 'z'.repeat(70000));
  assert(rd(big).includes('~18k tokens'), 'big whole read denied once');
  assert.strictEqual(rd(big), '', 'big read goes through on retry');
  const big2 = path.join(proj, 'big2.js');
  fs.writeFileSync(big2, Array.from({ length: 3000 }, (_, i) => (i % 100 ? `  x(${i}, 'a line of filler to pass 60 KB');` : `function f${i}(a) {`)).join('\n'));
  const r2 = rd(big2);
  assert(r2.includes('3000 lines') && r2.includes('101: function f100(a) {') && !r2.includes('x(5)'), 'big read deny carries an outline with line numbers');
}

// After compaction: open tasks and files edited this session come back from the transcript.
{
  const tr = path.join(tmp, 'work.jsonl');
  const tu = (id, name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const tres = (id, r) => JSON.stringify({ type: 'user', toolUseResult: r, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  fs.writeFileSync(tr, [
    tu('e1', 'Edit', { file_path: path.join(proj, 'src', 'a.js') }),
    tu('t1', 'TaskCreate', { subject: 'wire the guard' }), tres('t1', { task: { id: '1' } }),
    tu('t2', 'TaskCreate', { subject: 'write docs' }), tres('t2', { task: { id: '2' } }),
    tu('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }),
    JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'tool_use', id: 'x', name: 'Edit', input: { file_path: path.join(proj, 'sub.js') } }] } }),
  ].join('\n'));
  const after = ctx(hook('session-start.js', JSON.stringify({ session_id: 'w1', source: 'compact', cwd: proj, transcript_path: tr })));
  assert(after.includes('Open tasks: #2 [pending] write docs') && !after.includes('wire the guard'), 'open tasks re-injected, done ones not');
  assert(after.includes('Edited this session: src/a.js') && !after.includes('sub.js'), 'edited files re-injected, subagent edits not');
  assert(require('../hooks/rules').compactRules('full').includes('open tasks'), 'summary told to leave tasks out');
}

// Brevity: a long last answer (code excluded) gets one note, then none for REMIND_EVERY prompts.
{
  const tr = path.join(tmp, 'talk.jsonl');
  const answer = (words, code = '') => fs.appendFileSync(tr, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `${'word '.repeat(words)}${code}` }] } }) + '\n');
  const tick = () => ctx(hook('prompt-tick.js', JSON.stringify({ prompt: 'go', session_id: 'talk', transcript_path: tr })));
  answer(100, `\n\`\`\`\n${'code '.repeat(900)}\n\`\`\``);
  assert(!tick().includes('words of prose'), 'code blocks do not count as talk');
  answer(600);
  assert(tick().includes('~600 words of prose'), 'long answer noted');
  answer(600);
  assert(!tick().includes('words of prose'), 'not again right away');
}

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
  db.lessons.push({ sig: 'npm run old', cmd: 'npm run old', error: 'Error: once', fix: null, count: 1, first: 0, last: 0 });
  db.lessons.push({ sig: 'npm run new', cmd: 'npm run new', error: 'Error: once', fix: null, count: 1, first: Date.now(), last: Date.now() });
  fs.writeFileSync(m.storeFile(proj), JSON.stringify(db));
  const sigs = m.load(proj).lessons.map((l) => l.sig);
  assert(!sigs.includes('cat >'), 'old heredoc lessons dropped on load');
  assert(!sigs.includes('npm run old') && sigs.includes('npm run new'), 'one-time failures expire after 30 days, recent ones stay');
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
assert.strictEqual(trimResult('rtk git log', { stdout: long, stderr: '' }), null, 'RTK output is not trimmed twice');
assert(short.split('\n').length < 120, 'long output trimmed');
assert(short.includes('ERROR: boom at line 500'), 'error line from middle kept');
{
  // Lines without digits, so the similar-line fold stays out of it.
  const word = (i) => `step ${String.fromCharCode(97 + (i % 26), 97 + ((i / 26) | 0) % 26)}`;
  const varied = compress(Array.from({ length: 600 }, (_, i) => (i === 300 ? 'ERROR: boom' : word(i))).join('\n'));
  assert(varied.includes(word(299)) && varied.includes(word(301)) && varied.includes(word(302)) && !varied.includes(word(303)), 'one line before and two after an error kept for context');
}
assert(short.includes('ok line 501') && short.includes('ok line 502') && /\[uto: \d+ similar lines\]/.test(short), 'context kept, similar lines folded');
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
// Trim safety: the lines Claude needs from each tool's failure output survive.
for (const f of require('./fixtures')) {
  const out = compress(f.out);
  for (const k of f.keep) assert(out.includes(k), `${f.name}: kept "${k}"`);
}
// Long single lines: one structured value is kept whole up to 20k chars, then cut head and tail.
const json = JSON.stringify({ data: 'v'.repeat(12000) });
assert.strictEqual(compress(json), json, 'single-line JSON kept whole');
const huge1 = `${'a'.repeat(40000)}END`;
assert(compress(huge1).length < 21000 && compress(huge1).includes('chars omitted') && compress(huge1).endsWith('END'), 'giant line cut, tail kept');
const wide = Array.from({ length: 10 }, (_, i) => `${i}${'y'.repeat(1000)}`).join('\n');
assert(compress(wide).split('\n').every((l) => l.length < 450), 'many long lines still capped at 400');
// Lossless tightening: JSON whitespace goes, strings and big numbers stay exactly as written.
const { tighten } = require('../hooks/trim-bash');
assert.strictEqual(tighten(`{\n  "id": 12345678901234567890,\n  "name": "a \\"  b",\n  "n": 1.0${' '.repeat(200)}\n}`), '{"id":12345678901234567890,"name":"a \\"  b","n":1.0}', 'JSON minified without re-serializing');
assert.strictEqual(tighten('a  \n\n\n\nb   '), 'a\n\nb', 'trailing spaces and blank runs collapse');
assert.strictEqual(tighten('{not json\n\n\n}'), '{not json\n\n}', 'invalid JSON is only tidied');
const prettyJson = JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ id: i, title: `issue ${i}`, labels: ['a', 'b'] })) }, null, 2);
const minJson = JSON.stringify(JSON.parse(prettyJson));
assert.strictEqual(trimResult('gh api repos/o/r/issues', { stdout: prettyJson }).stdout, minJson, 'pretty JSON from a shell command minified');
assert.strictEqual(trimResult('cat data.json', { stdout: prettyJson }), null, 'deliberate read of a JSON file untouched');
const post = (cmd, stdout) => hook('trim-bash.js', JSON.stringify({ tool_input: { command: cmd }, tool_response: { stdout, stderr: '', interrupted: false, isImage: false } }));
hook('prompt-tick.js', '{"prompt":"/uto full"}');
assert(JSON.parse(post('npm test', long)).hookSpecificOutput.updatedToolOutput.stdout.length < long.length / 5, 'hook trims');
{
  const again = JSON.parse(post('npm test', long)).hookSpecificOutput.updatedToolOutput.stdout;
  assert(again.startsWith('[uto: same output as the last time') && again.length < 300, 'same command, same output: one line');
  assert(JSON.parse(post('npm test', `${long}\nchanged`)).hookSpecificOutput.updatedToolOutput.stdout.includes('changed'), 'changed output shown');
  const out = JSON.parse(post('npm run lint', long)).hookSpecificOutput.updatedToolOutput.stdout;
  const file = out.match(/Full output saved: (\S+) \(/)[1];
  assert.strictEqual(fs.readFileSync(file, 'utf8'), long, 'cut output saved whole, path given instead of a rerun');
}
assert.strictEqual(post('npm test # uto:raw', long), '', 'uto:raw opts out');
assert.strictEqual(post('ls', 'a\nb'), '', 'small output passes through');
assert.strictEqual(hook('trim-bash.js', 'not json'), '', 'bad input fails open');

// Measured savings: the hook records each trim; doctor reports them, read-only.
const stats = fs.readFileSync(path.join(tmp, 'uto-stats.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
assert(stats.length >= 1 && stats[0].before > stats[0].after, 'trim recorded');
const doctor = (...a) => execFileSync('node', [path.join(__dirname, 'doctor.js'), proj, ...a], { env }).toString();
assert(doctor('--gain').includes('shell outputs trimmed'), 'doctor --gain shows measured savings');
assert(doctor().includes('Error memory') && doctor().includes('token-optimizer not enabled'), 'doctor full report');

// MCP output: minified losslessly, in the shape it came in; anything else passes through.
{
  const mcp = (resp, tool = 'mcp__jira__search') => {
    const o = hook('trim-mcp.js', JSON.stringify({ tool_name: tool, tool_response: resp }));
    return o ? JSON.parse(o).hookSpecificOutput.updatedToolOutput : null;
  };
  assert.strictEqual(mcp([{ type: 'text', text: prettyJson }])[0].text, minJson, 'MCP content blocks minified');
  assert.strictEqual(mcp(prettyJson), minJson, 'MCP string minified');
  assert.strictEqual(mcp({ content: [{ type: 'text', text: prettyJson }] })[0].text, minJson, 'MCP {content} minified');
  const mixed = mcp([{ type: 'image', data: 'xyz', mimeType: 'image/png' }, { type: 'text', text: prettyJson }]);
  assert(mixed[0].type === 'image' && mixed[0].data === 'xyz', 'non-text blocks kept');
  assert.strictEqual(mcp([{ type: 'text', text: '{"a": 1}' }]), null, 'small MCP output passes through');
  assert.strictEqual(mcp(prettyJson, 'Read'), null, 'non-MCP tools untouched');
  // A result over 40k chars is saved whole; Claude sees a preview and the path.
  const huge = JSON.stringify({ text: 'w'.repeat(60000) });
  const off = mcp([{ type: 'text', text: huge }]);
  const saved = off[0].text.match(/Full result saved: (\S+)\. /)[1];
  assert(off[0].text.length < 9000 && fs.readFileSync(saved, 'utf8') === huge, 'big MCP result offloaded to a file, preview kept');
}

// TOON: lists of like objects become one header and one row each; the data reads back the same.
{
  const { toon } = require('../hooks/trim-bash');
  const rows = Array.from({ length: 30 }, (_, i) => ({ n: i, title: 'Fix, part ' + i, user: { login: 'u' + i }, ok: i % 2 === 0, body: i % 3 ? null : 'a\nb' }));
  const t = tighten(JSON.stringify(rows, null, 2));
  assert(t.includes('[30]{n,title,user.login,ok,body}:') && t.includes('  3,"Fix, part 3",u3,false,"a\\nb"'), 'uniform list shown as a TOON table');
  assert(t.length < JSON.stringify(rows).length * 0.8, 'TOON is used only when clearly smaller');
  assert.strictEqual(toon({ a: '1', b: 'x y', c: [true, ''], 'd.e': {} }), 'a: "1"\nb: x y\nc[2]: true,""\n"d.e": {}', 'strings that could be read as something else are quoted');
  assert(tighten('[' + Array(30).fill('{"id": 12345678901234567, "v": 1}').join(', ') + ']').startsWith('[{'), 'numbers past 15 digits keep JSON as written');
}

// Output savers: frames, blobs, build noise, passing runs, generated diffs, short paths.
{
  const tb = require('../hooks/trim-bash');
  const pad = (n) => Array.from({ length: n }, (_, i) => `line ${String.fromCharCode(97 + (i % 26), 97 + ((i / 26) | 0) % 26)}`);
  // Library stack frames fold; the app frame and the first library frame stay.
  const trace = ['TypeError: x is undefined', '    at run (C:/app/src/main.js:10:3)', ...Array.from({ length: 8 }, (_, i) => `    at f${i} (C:/app/node_modules/lib/i${i}.js:1:1)`), '    at main (C:/app/src/index.js:2:1)'];
  const ft = compress([...pad(10), ...trace].join('\n'));
  assert(ft.includes('src/main.js:10') && ft.includes('i0.js') && !ft.includes('i5.js') && ft.includes('[uto: 7 more library frames]') && ft.includes('src/index.js'), 'library frames folded, app frames kept');
  const py = ['Traceback (most recent call last):', '  File "/app/x.py", line 3, in <module>', '    go()', ...['a', 'b', 'c', 'd'].flatMap((m) => [`  File "/usr/lib/python3.12/site-packages/req/${m}.py", line 9, in ${m}`, `    return ${m}()`]), 'ValueError: bad'];
  const pt = compress([...pad(10), ...py].join('\n'));
  assert(pt.includes('/app/x.py') && pt.includes('req/a.py') && pt.includes('return a()') && !pt.includes('req/c.py') && pt.includes('ValueError: bad'), 'python library frames folded with their source lines');
  // Blobs.
  const blob = 'Zm9v' + 'YmFy1234'.repeat(100);
  assert(compress([...pad(10), `data: ${blob}`].join('\n')).includes('[uto: 804-char blob]'), 'base64 blob elided');
  // Build noise.
  const docker = ['#5 [internal] load build context', '#5 transferring context: 2B done', '#6 CACHED', '> Task :app:compileJava UP-TO-DATE', '[INFO] Downloading from central: https://x/y.pom'];
  assert.strictEqual(compress([...pad(30), ...Array(10).fill(docker).flat()].join('\n')).includes('Task :app'), false, 'docker/gradle/maven progress dropped');
  // Passing test runs keep the summary; a warning keeps the normal trim.
  const run = [...pad(100), 'Tests: 0 failed, 42 passed', 'Time: 3s'].join('\n');
  const p = tb.trimResult('npm test', { stdout: run, stderr: '' });
  assert(p.stdout.startsWith('[uto: passed;') && p.stdout.includes('42 passed') && p.stdout.split('\n').length <= 16, 'passing test run: summary only');
  assert(!(tb.trimResult('npm test', { stdout: run.replace('line ab', 'warning: deprecated'), stderr: '' })?.stdout || '').startsWith('[uto: passed'), 'warning: normal trim');
  assert(!tb.trimResult('docker logs app', { stdout: run, stderr: '' })?.stdout.startsWith('[uto: passed'), 'only test/build commands');
  // Generated files in diffs.
  const diff = ['diff --git a/src/a.js b/src/a.js', '--- a/src/a.js', '+++ b/src/a.js', '@@ -1 +1 @@', '-x', '+y', 'diff --git a/package-lock.json b/package-lock.json', 'index 1..2 100644', '--- a/package-lock.json', '+++ b/package-lock.json', ...Array.from({ length: 300 }, (_, i) => `+  "dep${i}": "1.0.${i}",`), 'diff --git a/README.md b/README.md', '@@ -1 +1 @@', '+hi'].join('\n');
  const d = tb.trimResult('git diff', { stdout: diff, stderr: '' }).stdout;
  assert(d.includes('+y') && d.includes('+++ b/package-lock.json') && d.includes('300 diff lines of package-lock.json omitted') && !d.includes('dep5') && d.includes('+hi'), 'lockfile hunks folded, code hunks kept');
  assert.strictEqual(tb.trimResult('git diff', { stdout: diff.replace(/package-lock\.json/g, 'src/b.js'), stderr: '' }), null, 'plain diffs untouched');
  // Paths under the working folder.
  const cwd = 'C:\\Users\\me\\proj';
  const paths = Array.from({ length: 6 }, (_, i) => `C:\\Users\\me\\proj\\src\\f${i}.ts(1,1): note`).concat('/c/Users/me/proj/x.js', 'C:\\Users\\me\\project2\\y.js').join('\n');
  const sp = tb.shortPaths(paths, cwd);
  assert(sp.startsWith('[uto: ./ is C:\\Users\\me\\proj]') && sp.includes('.\\src\\f0.ts') && sp.includes('./x.js') && sp.includes('C:\\Users\\me\\project2'), 'cwd prefix shortened in every spelling, siblings untouched');
  assert.strictEqual(tb.shortPaths('C:\\Users\\me\\proj\\a.js', cwd), 'C:\\Users\\me\\proj\\a.js', 'a few paths: unchanged');
}
// Recursive searches through dependency folders; read after write.
{
  fs.mkdirSync(path.join(proj, 'node_modules'), { recursive: true });
  const s = (c) => g.searchCheck(c, proj);
  assert(s('grep -rn "foo" .').includes('node_modules') && s('find . -name "*.js"').includes('node_modules') && s('grep -r foo').includes('--exclude-dir'), 'root-wide recursive search denied');
  for (const c of ['grep -rn foo src', 'grep -rn --exclude-dir=node_modules foo .', 'find src -name x', "find . -name '*.js' -not -path './node_modules/*'", 'rg foo', 'grep foo a.txt', 'git grep foo']) assert.strictEqual(s(c), '', `allowed: ${c}`);
  assert.strictEqual(g.commandCheck('grep -rn foo . # uto:allow', proj), '', 'uto:allow lets it through');
  const w = path.join(proj, 'written.js');
  fs.writeFileSync(w, 'q'.repeat(5000));
  const inp = { session_id: 'ww', cwd: proj, tool_input: { file_path: w, content: 'q'.repeat(5000) } };
  g.noteWrite(inp);
  assert(g.repeatCheck(inp, proj).includes('written in full by you'), 'whole read right after Write denied once');
  assert.strictEqual(g.repeatCheck(inp, proj), '', 'then goes through');
}

// Compaction: instructions for the summary, and the current state re-injected afterwards.
{
  const rulesOut = hook('pre-compact.js', '{"hook_event_name":"PreCompact","trigger":"auto","custom_instructions":null}');
  assert(rulesOut.includes('KEEP') && rulesOut.includes('DROP') && rulesOut.length < 10000, 'PreCompact prints summary instructions under the 10k cap');
  const repo = path.join(__dirname, '..');
  const after = ctx(hook('session-start.js', JSON.stringify({ source: 'compact', cwd: repo })));
  assert(after.includes('AFTER COMPACTION') && after.includes('- Branch '), 'state re-injected after compaction');
  assert(ctx(hook('session-start.js', JSON.stringify({ source: 'compact', cwd: proj }))).includes('Last check `'), 'last check re-injected after compaction');
  assert(!ctx(hook('session-start.js', JSON.stringify({ source: 'startup', cwd: repo }))).includes('AFTER COMPACTION'), 'no state block at startup');
}

// Hook speed: every hook runs on every prompt or tool call, so each gets a budget over bare node.
{
  const median = (f) => {
    const t = [];
    for (let i = 0; i < 7; i++) { const s = process.hrtime.bigint(); f(); t.push(Number(process.hrtime.bigint() - s) / 1e6); }
    return t.sort((a, b) => a - b)[3];
  };
  const bare = median(() => execFileSync('node', ['-e', '0'], { env }));
  const runs = {
    'session-start.js': '',
    'prompt-tick.js': '{"prompt":"go","session_id":"speed"}',
    'trim-bash.js': JSON.stringify({ tool_input: { command: 'npm test' }, tool_response: { stdout: long, stderr: '' } }),
    'memory.js': JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', cwd: proj, tool_input: { command: 'ls' }, tool_response: { stdout: '' } }),
    'guard.js': JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: proj, tool_input: { command: 'git push --force origin feat' } }),
  };
  for (const [f, input] of Object.entries(runs)) {
    const over = median(() => hook(f, input)) - bare;
    assert(over < 80, `${f} adds ${Math.round(over)} ms over bare node, budget 80`);
  }
}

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

// The estimator counts exactly the trims the hook makes: a deliberate read is not one.
const logs2 = path.join(tmp, 'logs2');
fs.mkdirSync(logs2);
const use = (id, command) => JSON.stringify({ type: 'assistant', message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }], usage: { input_tokens: 1, output_tokens: 1 } } });
const res = (id) => JSON.stringify({ type: 'user', toolUseResult: { stdout: long, stderr: '' }, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] } });
const mcpUse = JSON.stringify({ type: 'assistant', message: { id: 'm-c1', content: [{ type: 'tool_use', id: 'c1', name: 'mcp__jira__search', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } });
const mcpRes = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: [{ type: 'text', text: prettyJson }] }] } });
fs.writeFileSync(path.join(logs2, 's.jsonl'), [use('b1', 'cat big.js'), res('b1'), use('b2', 'npm test'), res('b2'), mcpUse, mcpRes].join('\n'));
const est2 = JSON.parse(execFileSync('node', [path.join(__dirname, 'estimate.js'), logs2, '--json'], { env }).toString());
assert(est2.shellCommands === 2 && est2.shellTrimmed === 1, 'estimator trims match the hook');
assert(est2.mcpResults === 1 && est2.mcpTightened === 1 && est2.mcpTokensRemoved > 0, 'estimator replays MCP results through the MCP hook');
assert('knownFixRecallRate' in est2, 'recall rate reported separately');

// Saved output is redacted; settings changes need an explicit flag, keep a backup, and reject bad input.
{
  const ghKey = 'ghp_' + 'Ab1'.repeat(10); // built at runtime so this file holds no key-shaped string
  const saved = fs.readFileSync(require('../hooks/stash').stash(`log\nGITHUB=${ghKey}\nok`), 'utf8');
  assert(!saved.includes(ghKey) && saved.includes('[redacted]'), 'secrets redacted in saved output');
  const settings = path.join(tmp, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ model: 'opus[1m]', enabledPlugins: { 'a@m': true, 'b@m': true } }));
  const run = (script, ...a) => { try { return execFileSync('node', [path.join(__dirname, script), ...a], { env }).toString(); } catch (e) { return `FAIL ${e.stdout}`; } };
  const conf = () => JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert(run('autocompact.js').includes('Suggested: 30%'), '1M model: suggest 30%');
  assert.strictEqual(conf().env, undefined, 'showing changes nothing');
  run('autocompact.js', '--set', '30');
  assert(conf().env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE === '30' && conf().enabledPlugins['a@m'] && fs.existsSync(`${settings}.uto-bak`), 'autocompact set, rest kept, backup made');
  assert(run('autocompact.js', '--set', '200').startsWith('FAIL') && conf().env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE === '30', 'out-of-range value rejected');
  run('autocompact.js', '--off');
  assert.strictEqual(conf().env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, undefined, 'autocompact removed');
  assert(run('startup-audit.js', '--disable', 'zz@m').startsWith('FAIL') && conf().enabledPlugins['a@m'] === true, 'unknown plugin: nothing disabled');
  run('startup-audit.js', '--disable', 'a@m');
  assert(conf().enabledPlugins['a@m'] === false && conf().enabledPlugins['b@m'] === true, 'only the named plugin disabled');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`ok: rule block ~${tokens} tokens; 1000-line Bash output cut ${saved}%`);
