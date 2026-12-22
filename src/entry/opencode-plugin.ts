import { defaultDir } from '../platform/paths.js';
import { requestIpc } from '../platform/ipc.js';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const options = new URL(import.meta.url).searchParams;
const runtime = options.get('runtime') ?? (process.versions.bun ? 'node' : process.execPath);
const server = fileURLToPath(new URL('./mcp.js', import.meta.url));

// OpenCode can embed Bun. Run SQLite in the configured Node/Electron runtime,
// keeping the host event loop free and query text off the command line.
async function pull(dir: string, name: string, args: Args) {
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(runtime, [server, '--data-dir', dir, '--agent', 'opencode'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    }, (error, output) => error ? reject(Error('Query runtime unavailable')) : resolve(output));
    child.stdin?.on('error', reject).end(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
    }) + '\n');
  });
  const { result } = JSON.parse(stdout);
  if (!result) throw Error('Invalid query');
  const text = result.content[0].text;
  if (result.isError) throw Error(text);
  return text as string;
}

type Context = { directory: string; worktree?: string; dataDir?: string };
type Args = Record<string, unknown>;

// OpenCode v1 wraps plugin fields in a Zod 4 object. Supply the scalar
// descriptors used for schema conversion and leave validation to queryProject.
function field(type: 'string' | 'number', optional = false) {
  const def = { type };
  return {
    type, _def: def,
    _zod: {
      def, bag: {}, traits: new Set(['$ZodType', '$Zod' + (type === 'string' ? 'String' : 'Number')]),
      optin: optional ? 'optional' : undefined, optout: optional ? 'optional' : undefined,
      run: (payload: unknown) => payload,
    },
  };
}

export default async function ContextAgentPlugin({ directory, worktree, dataDir }: Context) {
  const cwd = directory || (worktree === '/' ? '' : worktree ?? '');
  const dir = dataDir ?? options.get('data-dir') ?? defaultDir;
  function native(name: string, description: string, args: Args) {
    return { description, args, execute: (input: Args = {}) => pull(dir, name, { ...input, cwd }) };
  }
  return {
    async 'experimental.chat.system.transform'(
      input: { sessionID?: string }, output: { system: string[] },
    ) {
      const sessionId = input?.sessionID;
      if (!cwd || typeof sessionId !== 'string' || !sessionId.trim()) return;
      if (/title generator|generate a (?:brief|short|concise) title/i.test(output.system.join(' '))) return;
      const reply = await requestIpc(dir, {
        op: 'claim', agent: 'opencode', sessionId, cwd, eventName: 'UserPromptSubmit',
      }, 500, 9000);
      if (typeof reply?.body === 'string' && reply.body.trim()) output.system.push(reply.body);
    },
    tool: {
      context_list_docs: native('list_project_docs', 'List project Markdown documents', {}),
      context_read_doc: native('read_project_doc', 'Read a relative Markdown path', { path: field('string') }),
      context_search_history: native('search_project_history', 'Search cross-agent project history', {
        query: field('string'), limit: field('number', true),
      }),
    },
  };
}

// One factory identity also prevents duplicate registration by export-scanning hosts.
export { ContextAgentPlugin as createOpenCodePlugin };
