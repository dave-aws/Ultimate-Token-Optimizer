#!/usr/bin/env node
try {
  const { readMode, SUBAGENT } = require('./rules');
  if (readMode() !== 'off') require('./emit')('SubagentStart', SUBAGENT);
} catch { /* fail open */ }
process.exit(0);
