// The recent conversation the platform hands a post-build turn
// (--history-file=<json>, written by platform/lib/chat-turns.ts), read by
// post-build-chat.js and freeform-modify.js. A message like "다시 해줘" or
// "아직도 그대론데?" means nothing without what came before it.
const fs = require('fs');

const MAX_MESSAGES = 8;
const MAX_TEXT = 1200;

/** [{role: 'user'|'ai', text}] from the --history-file= argument, or [] (absent or unreadable). */
function readHistoryFile(args) {
  const arg = args.find((a) => typeof a === 'string' && a.startsWith('--history-file='));
  if (!arg) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(arg.slice('--history-file='.length), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((m) => m && (m.role === 'user' || m.role === 'ai') && typeof m.text === 'string' && m.text.trim())
      .slice(-MAX_MESSAGES)
      .map((m) => ({ role: m.role, text: m.text.slice(0, MAX_TEXT) }));
  } catch {
    return [];
  }
}

/** The conversation as prompt text (empty when there is none). */
function conversationSection(history) {
  if (!history.length) return '';
  const lines = history.map((m) => `${m.role === 'user' ? 'User' : 'You'}: ${m.text}`).join('\n');
  return `The conversation so far, oldest first (context only - the new message is what to act on):\n---CONVERSATION---\n${lines}\n---END CONVERSATION---\n\n`;
}

module.exports = { readHistoryFile, conversationSection };
