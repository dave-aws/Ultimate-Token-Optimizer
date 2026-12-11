// Writes hook JSON. Fails open: any error exits 0 with no output.
module.exports = function emit(event, text) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
};
