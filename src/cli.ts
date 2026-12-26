#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { startLogin, oauthStatus, logout } from './agent/oauth.js';
import { safeDir } from './platform/paths.js';
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { daemon } from './daemon.js';
import { requestIpc } from './platform/ipc.js';
import { queryProject, QueryError } from './store/query.js';
import { hooksConfig, mcpConfig } from './hooks.js';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { defaultDir } from './platform/paths.js';
import { projectCommand } from './store/config.js';
import { Store } from './store/db.js';
import { agents, isAgent, type Agent } from './model/types.js';
import { doctor, sync } from './ingest/sync.js';
import { digest } from './ingest/digest.js';
import { createProvider, loadEnv, type Backend } from './agent/provider.js';
import { replay } from './replay/offline.js';

const usage = 'unus project add DIR [--path DIR] [--agents LIST] [--name NAME] | list | remove NAME_OR_PATH [--data-dir DIR]\nunus auth login openai [--client-id ID] [--no-browser] | auth status | auth logout openai\nunus daemon|start|stop|status|hooks-config|mcp-config [--data-dir DIR] [--agent NAME] [--provider NAME] [--poll-ms N] [--ui-port N] [--no-ui]\nunus query --cwd DIR (--search TEXT | --doc PATH) [--data-dir DIR]\nunus doctor|ingest|inspect [--data-dir DIR] [--agent NAME] [--limit N] [--full] [--project ID] [--session ID] [--turns]\nunus replay --project ID [--data-dir DIR] [--out DIR] [--provider mock|openai-responses|openai-chat|anthropic-messages] [--model NAME] [--base-url URL] [--max-turns N]';

async function main() {
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      'data-dir': { type: 'string', default: defaultDir },
      agents: { type: 'string' },
      name: { type: 'string' },
      path: { type: 'string', multiple: true },
      agent: { type: 'string', multiple: true },
      'client-id': { type: 'string' },
      'no-browser': { type: 'boolean' },
      'no-ui': { type: 'boolean' },
      'ui-port': { type: 'string', default: process.env.UNUS_UI_PORT },
      'poll-ms': { type: 'string' },
      cwd: { type: 'string' },
      search: { type: 'string' },
      doc: { type: 'string' },
      limit: { type: 'string' },
      full: { type: 'boolean' },
      project: { type: 'string' },
      session: { type: 'string' },
      turns: { type: 'boolean' },
      out: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string', default: process.env.UNUS_LLM_MODEL },
      'base-url': { type: 'string', default: process.env.UNUS_LLM_BASE_URL },
      'max-turns': { type: 'string' },
    },
  });
  if (v.help || positionals[0] === 'help') return usage;
  const [cmd] = positionals,
    dir = v['data-dir'];
  if (cmd === 'auth' && dir) {
    const target = safeDir(dir);
    const action = positionals.slice(1).join(' ');
    if (action === 'status') return oauthStatus(target);
    if (action === 'logout openai') {
      await logout(target);
      return oauthStatus(target);
    }
    if (action !== 'login openai') throw Error('usage');
    const cancel = new AbortController();
    const stop = () => cancel.abort();
    const flow = await startLogin(target, { clientId: v['client-id'], signal: cancel.signal });
    process.once('SIGINT', stop);
    try {
      const manual = () => console.error('Open this URL in your browser:\n' + flow.authorizeUrl);
      if (v['no-browser']) manual();
      else {
        const [command, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
          : [process.platform === 'darwin' ? 'open' : 'xdg-open'];
        const child = spawn(command, [...args, flow.authorizeUrl], { stdio: 'ignore', windowsHide: true });
        child.once('error', manual);
        child.once('exit', code => { if (code) manual(); });
        child.unref();
      }
      await flow.done;
      return oauthStatus(target);
    } finally {
      process.off('SIGINT', stop);
    }
  }
  if (cmd === 'project' && dir) return projectCommand(dir, positionals[1], positionals.slice(2), v);
  const selected = [...new Set(v.agent?.flatMap((a) => a.split(',')) ?? agents)] as Agent[];
  const limit = Number(v.limit ?? (cmd === 'inspect' ? 20 : Number.MAX_SAFE_INTEGER));
  if (
    positionals.length !== 1 ||
    !['daemon', 'start', 'stop', 'status', 'hooks-config', 'mcp-config', 'query', 'doctor', 'ingest', 'inspect', 'replay'].includes(cmd) ||
    !selected.every((a) => agents.includes(a)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !dir
  )
    throw Error('usage');
  if (cmd === 'query') {
    if (!v.cwd || (v.search === undefined) === (v.doc === undefined)) throw Error('usage');
    const cwd = resolve(v.cwd);
    return v.doc !== undefined ? queryProject(dir, 'read_project_doc', { cwd, path: v.doc }) :
      queryProject(dir, 'search_project_history', { cwd, query: v.search, limit: v.limit ? limit : 20 });
  }
  if (cmd === 'hooks-config' || cmd === 'mcp-config') {
    const agent = v.agent?.[0] ?? 'claude';
    if (!isAgent(agent) || (selected.length > 1 && v.agent))
      throw Error('usage');
    return cmd === 'hooks-config' ? hooksConfig(dir, agent) : mcpConfig(dir, agent);
  }
  if (cmd === 'status' || cmd === 'stop') {
    const result = await requestIpc(resolve(dir), { op: cmd === 'status' ? 'ping' : 'stop' }, 2000);
    if (!result) return { running: false, reachable: false };
    if (cmd === 'status') return { running: true, ...result };
    const pid = join(dir, 'run', 'daemon.pid');
    for (let i = 0; i < 100 && existsSync(pid); i++) await delay(50);
    return { stopped: !existsSync(pid) };
  }
  if (cmd === 'daemon' || cmd === 'start') {
    const poll = Number(v['poll-ms'] ?? 2000);
    if (!Number.isSafeInteger(poll) || poll < 1 || poll > 2147483647) throw Error('usage');
    const backend = v.provider ?? process.env.UNUS_LLM_PROVIDER;
    function fromEnvironment() {
      if (!backend) return;
      if (backend !== 'mock') loadEnv();
      try {
        return createProvider(backend as Backend, { model: v.model, baseUrl: v['base-url'] });
      } catch (error) {
        if (!(error instanceof Error && error.message === 'Missing provider credential')) throw error;
      }
    }
    const port = Number(v['ui-port'] ?? 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('usage');
    process.title = 'Unus';
    return daemon(dir, selected, poll, v.provider ? fromEnvironment() : undefined,
      v['no-ui'] ? false : port, v.provider ? undefined : fromEnvironment);
  }
  if (cmd === 'replay') {
    if (!v.project) throw Error('usage');
    loadEnv();
    const result = await replay({
      project: v.project,
      dataDir: dir,
      out: v.out,
      maxTurns: v['max-turns'] === undefined ? undefined : Number(v['max-turns']),
      provider: createProvider((v.provider ?? process.env.UNUS_LLM_PROVIDER) as Backend | undefined, {
        model: v.model,
        baseUrl: v['base-url'],
      }),
    });
    return { ...result, report: join(result.out, 'replay-report.md') };
  }
  if (cmd === 'doctor') return doctor(dir);
  if (cmd === 'inspect' && !existsSync(join(dir, 'state.sqlite'))) return { projects: [], sessions: [] };
  const store = new Store(dir, cmd === 'inspect');
  try {
    if (cmd === 'ingest')
      return { agents: sync(store, { agents: selected, limit, full: v.full }), stats: store.stats() };
    const project = v.project ?? null,
      session = v.session ?? null;
    const projects = store
      .query(
        `SELECT p.id,p.kind,count(s.id) sessions FROM projects p LEFT JOIN sessions s
      ON p.id=s.project_id WHERE (? IS NULL OR p.id=?) GROUP BY p.id ORDER BY max(s.last_event_ms) DESC LIMIT ?`,
      )
      .all(project, project, limit);
    const sessions = store
      .query(
        `SELECT id,agent,project_id,worktree_id,activity,last_event_ms FROM sessions
      WHERE (? IS NULL OR project_id=?) AND (? IS NULL OR id=?) ORDER BY last_event_ms DESC LIMIT ?`,
      )
      .all(project, project, session, session, limit);
    const turns =
      v.turns && sessions.length
        ? digest(store.events({ session: String(sessions[0].id) })).slice(-limit)
        : undefined;
    return { stats: store.stats(), projects, sessions, turns };
  } finally {
    store.close();
  }
}
try {
  const result = await main();
  console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (e) {
  const safeMessages = [
    'Replay needs an empty, separate output directory',
    'Unknown project',
    'Invalid OpenAI client ID',
    'OpenAI sign-in failed',
    'Sign-in timed out or was canceled',
    'Missing provider credential',
    'Unknown provider',
    'Invalid endpoint',
  ];
  console.error(
    e instanceof QueryError || (e instanceof Error && safeMessages.includes(e.message))
      ? e.message
      : e instanceof Error && (e.message === 'usage' || e instanceof TypeError)
        ? usage
        : 'Operation failed. Check data directory, permissions and source availability.',
  );
  process.exitCode = 1;
}
