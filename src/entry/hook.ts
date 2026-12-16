import { homedir } from 'node:os';
import { join } from 'node:path';
import { requestIpc } from '../platform/ipc.js';

function option(name: string) {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? undefined : process.argv[i + 1];
}

async function hook() {
  const agent = option('agent');
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'antigravity') return {};
  const dir = option('data-dir') ?? join(homedir(), '.context-agent');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024 * 1024) return {};
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString());
  const ag = agent === 'antigravity';
  const sessionId = ag ? input.conversationId : input.session_id;
  const eventName = ag ? input.hookEventName : input.hook_event_name;
  if (typeof sessionId !== 'string' || !sessionId.trim()) return {};
  if (eventName !== 'SessionStart' && eventName !== (ag ? 'PreInvocation' : 'UserPromptSubmit'))
    return {};
  // Validate optional host context without forwarding it or claiming for the parent.
  if (ag) {
    const { rootConversationId, invocationNum, initialNumSteps } = input;
    if (rootConversationId != null && typeof rootConversationId !== 'string') return {};
    for (const n of [invocationNum, initialNumSteps])
      if (n != null && (!Number.isInteger(n) || n < 0)) return {};
  }
  const workspacePaths = ag && Array.isArray(input.workspacePaths) ? input.workspacePaths : undefined;
  const reply = await requestIpc(
    dir,
    {
      op: 'claim',
      agent,
      sessionId,
      eventName,
      workspacePaths,
      cwd: input.cwd || workspacePaths?.[0],
      transcriptPath: ag ? input.transcriptPath : input.transcript_path,
    },
    500,
    9000,
  );
  const body = reply?.body;
  if (typeof body !== 'string' || !body.trim()) return {};
  if (ag) {
    const systemMessage = { systemMessage: body, metadata: { source: 'context-agent' } };
    return { injectSteps: [{ systemMessage }] };
  }
  return { hookSpecificOutput: { hookEventName: eventName, additionalContext: body } };
}

process.stdout.on('error', () => process.exit(0));
function finish(output: object) {
  process.stdout.write(JSON.stringify(output) + '\n', () => process.exit(0));
}
const deadline = setTimeout(() => finish({}), 10000);
const output = await hook().catch(() => ({}));
clearTimeout(deadline);
finish(output);
