import { homedir } from 'node:os';
import { join } from 'node:path';
import { requestIpc } from '../platform/ipc.js';

function option(name: string) {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? undefined : process.argv[i + 1];
}

async function hook() {
  const agent = option('agent');
  if (agent !== 'claude' && agent !== 'codex') return {};
  const dir = option('data-dir') ?? join(homedir(), '.context-agent');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024 * 1024) return {};
    chunks.push(chunk);
  }
  const {
    session_id: sessionId,
    cwd,
    hook_event_name: eventName,
    transcript_path: transcriptPath,
  } = JSON.parse(Buffer.concat(chunks).toString());
  if (!sessionId || !['SessionStart', 'UserPromptSubmit'].includes(eventName)) return {};
  const reply = await requestIpc(dir, { op: 'claim', agent, sessionId, cwd, eventName, transcriptPath }, 120);
  const body = reply?.body;
  return typeof body === 'string' && body.trim()
    ? { hookSpecificOutput: { hookEventName: eventName, additionalContext: body } }
    : {};
}

process.stdout.on('error', () => process.exit(0));
function finish(output: object) {
  process.stdout.write(JSON.stringify(output) + '\n', () => process.exit(0));
}
const deadline = setTimeout(() => finish({}), 1000);
const output = await hook().catch(() => ({}));
clearTimeout(deadline);
finish(output);
