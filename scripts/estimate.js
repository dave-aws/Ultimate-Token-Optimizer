#!/usr/bin/env node
// Replays your real Claude Code session logs (~/.claude/projects/**/*.jsonl) and estimates what
// UTO would have saved. Read-only and fully local: nothing is written or sent anywhere.
//
// Why "re-reads": every API call re-sends the whole conversation (mostly as cheap cache reads).
// A token removed early in a session is therefore saved once per later call, not once.
//
// Usage: node scripts/estimate.js [projectsDir] [--json]
// Re-reads stop at the next compaction. shortcut: tokens = chars/4; caveman+ponytail sizes are measured constants (README), re-measure on upgrade.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { trimResult } = require('../hooks/trim-bash');
const { trimMcp, size: mcpSize } = require('../hooks/trim-mcp');
const { rules, SUBAGENT, reminder, REMIND_EVERY, WINDOW, nudgeLimits } = require('../hooks/rules');
// Replay error memory into a throwaway store, never the real one.
const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uto-est-'));
process.env.CLAUDE_PLUGIN_DATA = memDir;
process.on('exit', () => fs.rmSync(memDir, { recursive: true, force: true }));
const mem = require('../hooks/memory');
const SHELL = /^(Bash|PowerShell)$/, EDITS = /^(Edit|Write|MultiEdit|NotebookEdit)$/;

const tok = (chars) => chars / 4;
// Measured hook output of caveman 5.1.0 + ponytail 5 (see README "The numbers").
const OLD = { start: 2100, perPrompt: 123, subagent: 1930 };
const NEW = { start: tok(rules('full').length), perPrompt: tok(reminder('full').length) / REMIND_EVERY, subagent: tok(SUBAGENT.length) };
// Relative prices per token, as a multiple of fresh input (Anthropic list prices: cache read 0.1x,
// 5-minute cache write 1.25x, output 5x). Used for the cost-weighted figures.
const W = { fresh: 1, read: 0.1, write: 1.25, out: 5 };
// A token removed from the context is written to the cache once, then read by each later call.
const weigh = (once, reads) => once * (W.write - W.read) + reads * W.read;

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const root = args.find((a) => !a.startsWith('--')) || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith('.jsonl')) yield p;
  }
}

const isPrompt = (o) => {
  if (o.type !== 'user' || o.isMeta || o.isSidechain) return false;
  const c = o.message?.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) && !c.some((b) => b.type === 'tool_result') ? c.filter((b) => b.type === 'text').map((b) => b.text).join('') : '';
  return text.trim() !== '' && !text.trimStart().startsWith('<');
};

function session(file) {
  const recs = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try { recs.push(JSON.parse(line)); } catch { /* partial line */ }
  }
  const commands = new Map(), names = new Map();
  const seenCalls = new Set();
  const events = []; // in order: {kind:'call'|'prompt'|'subagent'|'shell', ...}
  let input = 0, output = 0, bigCalls = 0, bigInput = 0, cost = 0;
  for (const o of recs) {
    if (o.type === 'assistant' && o.message) {
      for (const b of o.message.content || []) {
        if (b.type !== 'tool_use') continue;
        commands.set(b.id, b.input?.command || '');
        names.set(b.id, b.name);
        if (b.name === 'Agent' || b.name === 'Task') events.push({ kind: 'subagent' });
      }
      const u = o.message.usage, id = o.message.id;
      if (u && id && !seenCalls.has(id)) {
        seenCalls.add(id);
        const ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        input += ctx;
        output += u.output_tokens || 0;
        cost += (u.input_tokens || 0) * W.fresh + (u.cache_read_input_tokens || 0) * W.read + (u.cache_creation_input_tokens || 0) * W.write + (u.output_tokens || 0) * W.out;
        // Calls the context nudge would flag (same 150k threshold as hooks/prompt-tick.js).
        if (ctx >= 150000 && !o.isSidechain) { bigCalls++; bigInput += ctx; }
        events.push({ kind: 'call', ctx, main: !o.isSidechain });
      }
    } else if (o.type === 'system' && o.subtype === 'compact_boundary') {
      events.push({ kind: 'compact' });
    } else if (isPrompt(o)) {
      events.push({ kind: 'prompt' });
    } else if (o.type === 'user' && o.toolUseResult && typeof o.toolUseResult.stdout === 'string') {
      const r = o.toolUseResult;
      const id = (o.message?.content || []).find?.((b) => b.type === 'tool_result')?.tool_use_id;
      const trimmed = trimResult(commands.get(id) || '', r, null, o.cwd);
      const before = (r.stdout || '').length + (r.stderr || '').length;
      const saved = trimmed ? tok(before - trimmed.stdout.length - trimmed.stderr.length) : 0;
      events.push({ kind: 'shell', before: tok(before), saved });
    } else if (o.type === 'user' && Array.isArray(o.message?.content)) {
      // MCP results, through the same function as hooks/trim-mcp.js.
      for (const b of o.message.content) {
        if (b.type !== 'tool_result' || !String(names.get(b.tool_use_id) || '').startsWith('mcp__')) continue;
        const updated = trimMcp(b.content, () => '<saved file>'), before = mcpSize(b.content);
        events.push({ kind: 'mcp', before: tok(before), saved: updated ? tok(before - mcpSize(updated)) : 0 });
      }
    }
  }

  // Error memory replay, in log order, through the same code the hooks run.
  const tools = new Map();
  let failures = 0, repeats = 0, recalled = 0, deployBlocked = 0;
  for (const o of recs) {
    const content = Array.isArray(o.message?.content) ? o.message.content : [];
    if (o.type === 'assistant') {
      for (const b of content.filter((x) => x.type === 'tool_use')) {
        tools.set(b.id, b);
        if (SHELL.test(b.name) && mem.deployCheck({ cwd: o.cwd, tool_input: b.input })) deployBlocked++;
        if (EDITS.test(b.name)) mem.onEdit({ cwd: o.cwd, tool_input: b.input });
      }
    } else if (o.type === 'user') {
      for (const b of content.filter((x) => x.type === 'tool_result')) {
        const t = tools.get(b.tool_use_id);
        if (!t || !SHELL.test(t.name)) continue;
        if (b.is_error) {
          const text = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('\n');
          failures++;
          const note = mem.onFailure({ cwd: o.cwd, tool_input: t.input, error: text });
          if (note) repeats++;
          if (note.includes('Last fix')) recalled++;
        } else mem.onSuccess({ cwd: o.cwd, tool_input: t.input });
      }
    }
  }

  const calls = events.filter((e) => e.kind === 'call').length;
  // Calls until the next compaction: after /compact, old output is summarized away and no longer re-read.
  let left = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].kind === 'compact') left = 0;
    else if (events[i].kind === 'call') left++;
    events[i].left = left;
  }
  let prompts = 0, subagents = 0, shells = 0, trimmed = 0, trimSaved = 0, trimReads = 0, reminderReads = 0, mcps = 0, mcpTrimmed = 0, mcpSaved = 0;
  for (const e of events) {
    if (e.kind === 'compact') prompts = 0;
    else if (e.kind === 'call') {
      // Every call re-reads all reminders sent since the last compaction.
      reminderReads += prompts * (OLD.perPrompt - NEW.perPrompt);
    } else if (e.kind === 'prompt') prompts++;
    else if (e.kind === 'subagent') subagents++;
    else if (e.kind === 'shell') {
      shells++;
      if (e.saved > 0) { trimmed++; trimSaved += e.saved; trimReads += e.saved * Math.max(e.left, 1); }
    } else if (e.kind === 'mcp') {
      mcps++;
      if (e.saved > 0) { mcpTrimmed++; mcpSaved += e.saved; trimSaved += e.saved; trimReads += e.saved * Math.max(e.left, 1); }
    }
  }
  return {
    events, cost,
    calls, prompts: events.filter((e) => e.kind === 'prompt').length, compactions: events.filter((e) => e.kind === 'compact').length, subagents, shells, trimmed, mcps, mcpTrimmed, mcpSaved, input, output,
    trimSaved, trimReads,
    startReads: (OLD.start - NEW.start) * calls,
    reminderReads,
    subagentSaved: (OLD.subagent - NEW.subagent) * subagents, // lower bound: counted once per spawn
    bigCalls, bigInput,
    failures, repeats, recalled, deployBlocked,
  };
}

const sessions = [];
// Oldest first, so error memory builds up in the order it would have.
for (const f of [...walk(root)].sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)) {
  const s = session(f);
  if (s.calls > 0) sessions.push(s);
}
if (!sessions.length) { console.log(`No sessions with API calls found under ${root}`); process.exit(0); }

// "Act on the nudge" simulation. POST = typical context right after a real compaction in these logs.
const posts = [];
for (const s of sessions) s.events.forEach((e, i) => {
  if (e.kind !== 'compact') return;
  const next = s.events.slice(i + 1).find((x) => x.kind === 'call' && x.main);
  if (next) posts.push(next.ctx);
});
const median = (a) => (a.sort((x, y) => x - y), a[Math.floor(a.length / 2)]);
const POST = posts.length ? median(posts) : 30000;
// The summary Claude writes is the post-compaction context minus what every call carries anyway
// (system prompt, tools, rules): the median first call of a session.
const firsts = sessions.map((s) => s.events.find((e) => e.kind === 'call' && e.main)?.ctx).filter(Boolean);
const SUMMARY = Math.max(POST - (firsts.length ? median(firsts) : 0), 2000);
// Replays each session as if the user ran /compact whenever the hook would nudge: every later call
// is smaller by what that compaction removed, until a real compaction. Each simulated compaction is
// charged as one extra call that reads the context, writes a SUMMARY and caches the new POST-sized context.
for (const s of sessions) {
  let offset = 0, lastAt = -Infinity, big = false;
  s.compactRaw = 0; s.compactCost = 0; s.compactions2 = 0;
  for (const e of s.events) {
    if (e.kind === 'compact') { offset = 0; lastAt = -Infinity; continue; }
    if (e.kind !== 'call' || !e.main) continue;
    const sim = e.ctx - offset;
    if (e.ctx > WINDOW) big = true; // as prompt-tick.js decides it, from the real context size
    const { at, step } = nudgeLimits(big);
    s.compactRaw += offset; s.compactCost += offset * W.read;
    if (sim >= at && sim >= lastAt + step && sim > POST) {
      s.compactions2++;
      s.compactRaw -= sim + SUMMARY;
      s.compactCost -= sim * W.read + SUMMARY * W.out + POST * W.write;
      offset += sim - POST;
      lastAt = -Infinity;
    }
  }
}

const sum = (k) => sessions.reduce((a, s) => a + s[k], 0);
const T = Object.fromEntries(['calls', 'prompts', 'subagents', 'shells', 'trimmed', 'mcps', 'mcpTrimmed', 'mcpSaved', 'input', 'output', 'trimSaved', 'trimReads', 'startReads', 'reminderReads', 'subagentSaved', 'bigCalls', 'bigInput', 'failures', 'repeats', 'recalled', 'deployBlocked', 'cost', 'compactRaw', 'compactCost', 'compactions2'].map((k) => [k, sum(k)]));
const vsStack = T.trimReads + T.startReads + T.reminderReads + T.subagentSaved;
// Against no token plugin at all, UTO's own rules are a cost: its block is re-read every call.
const utoCost = NEW.start * T.calls + sessions.reduce((a, s) => a + NEW.perPrompt * s.prompts * s.calls / 2, 0) + NEW.subagent * T.subagents;
const vsNothing = T.trimReads - utoCost;
const n = sessions.length;
const fmt = (x) => Math.round(x).toLocaleString('en-US');
const compactions = sessions.reduce((a, s) => a + s.compactions, 0);
const pct = (x) => `${((x / T.input) * 100).toFixed(1)}%`;
const pctCost = (x) => `${((x / T.cost) * 100).toFixed(1)}%`;
// Cost-weighted savings, in fresh-input-token equivalents.
const stackOnce = T.trimSaved + (OLD.start - NEW.start) * n + T.prompts * (OLD.perPrompt - NEW.perPrompt) + T.subagentSaved;
const vsStackCost = weigh(stackOnce, vsStack);
const vsNothingCost = weigh(T.trimSaved, T.trimReads) - weigh(NEW.start * n + NEW.perPrompt * T.prompts + NEW.subagent * T.subagents, utoCost);

const report = {
  sessions: n, apiCalls: T.calls, prompts: T.prompts, subagents: T.subagents, shellCommands: T.shells, shellTrimmed: T.trimmed, mcpResults: T.mcps, mcpTightened: T.mcpTrimmed, mcpTokensRemoved: Math.round(T.mcpSaved),
  inputTokensProcessed: T.input, outputTokens: T.output,
  trimmingTokensRemoved: Math.round(T.trimSaved), trimmingReadsAvoided: Math.round(T.trimReads),
  vsCavemanPonytail: Math.round(vsStack), vsNoPlugin: Math.round(vsNothing),
  costUnits: Math.round(T.cost), vsCavemanPonytailCost: Math.round(vsStackCost), vsNoPluginCost: Math.round(vsNothingCost),
  postCompactContext: POST, compactSummary: SUMMARY, nudgeCompactions: T.compactions2, compactAtNudgeTokens: Math.round(T.compactRaw), compactAtNudgeCost: Math.round(T.compactCost),
  callsOver150k: T.bigCalls, inputInCallsOver150k: T.bigInput,
  shellFailures: T.failures, repeatFailures: T.repeats, knownFixRecalled: T.recalled, knownFixRecallRate: T.repeats ? T.recalled / T.repeats : 0, deploysBlocked: T.deployBlocked,
};
if (asJson) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }

console.log(`UTO estimate from ${n} sessions in ${root}

Your usage
  ${fmt(T.calls)} API calls, ${fmt(T.prompts)} prompts, ${fmt(compactions)} compactions, ${fmt(T.subagents)} subagents, ${fmt(T.shells)} shell commands
  ${fmt(T.input)} input tokens processed (incl. cache reads), ${fmt(T.output)} output tokens
  cost-weighted: ${fmt(T.cost)} fresh-input-token equivalents (cache read 0.1x, cache write 1.25x, output 5x)
  per session: ~${fmt(T.calls / n)} calls, ~${fmt(T.prompts / n)} prompts, ~${fmt(T.input / n)} input tokens

Shell and MCP output trimming
  ${fmt(T.trimmed)} of ${fmt(T.shells)} outputs would be trimmed; with MCP, ${fmt(T.trimSaved)} tokens removed in all
  ${fmt(T.mcpTrimmed)} of ${fmt(T.mcps)} MCP results would be minified losslessly, removing ${fmt(T.mcpSaved)} tokens (included above)
  those tokens would have been re-read ${fmt(T.trimReads)} times by later calls (${pct(T.trimReads)} of input)

Estimated input tokens saved
  vs caveman + ponytail:  ${fmt(vsStack)}  (${pct(vsStack)} of input, ~${fmt(vsStack / n)} per session)
    rule block ${fmt(T.startReads)} · reminders ${fmt(T.reminderReads)} · subagents ${fmt(T.subagentSaved)} · trimming ${fmt(T.trimReads)}
  vs no token plugin:     ${fmt(vsNothing)}  (${pct(vsNothing)} of input)
    trimming ${fmt(T.trimReads)} minus UTO's own rules ${fmt(utoCost)}
  cost-weighted: ${pctCost(vsStackCost)} of the bill vs caveman + ponytail, ${pctCost(vsNothingCost)} vs no plugin

Error memory (replayed oldest session first)
  ${fmt(T.failures)} shell commands failed; ${fmt(T.repeats)} were repeats of an earlier failure in the same project.
  ${fmt(T.recalled)} times, a fix was already known and would have been handed to Claude straight away.
  Recall rate: ${T.repeats ? Math.round((T.recalled / T.repeats) * 100) : 0}% of repeat failures came with a known fix. Its value is debugging rounds saved, not tokens, so it is not in the totals above.
  ${fmt(T.deployBlocked)} deploy/push commands would have been stopped for a stale or failing check.

Big contexts (where the /compact nudge fires)
  ${fmt(T.bigCalls)} of ${fmt(T.calls)} calls ran with 150k+ tokens of context: ${pct(T.bigInput)} of all input.
  If you had run /compact at every nudge (${fmt(T.compactions2)} times, each leaving ~${fmt(POST)} tokens, the median after your real compactions):
    ${fmt(T.compactRaw)} input tokens saved (${pct(T.compactRaw)}), ${pctCost(T.compactCost)} of the bill, net of the compactions' own cost.
  Not counted above: it depends on you acting, and a summary keeps less detail than the full conversation.

Not measured: shorter answers and smaller diffs from the rules. Output was ${((T.output / (T.input + T.output)) * 100).toFixed(1)}% of all tokens here.
Most input is cache reads, billed at a fraction of fresh input; read these as context space first, cost second.`);
