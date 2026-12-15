#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDir } from './platform/paths.js';
import { Store } from './store/db.js';
import { agents, doctor, sync } from './ingest/sync.js';
import { digest } from './ingest/digest.js';
import type { Agent } from './model/types.js';
import { createProvider, loadEnv, type Backend } from './agent/provider.js';
import { replay } from './replay/offline.js';

async function main() {
  const { positionals, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      'data-dir': { type: 'string', default: defaultDir },
      agent: { type: 'string', multiple: true },
      limit: { type: 'string' },
      full: { type: 'boolean' },
      project: { type: 'string' },
      session: { type: 'string' },
      turns: { type: 'boolean' },
      out: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      'base-url': { type: 'string' },
      'max-turns': { type: 'string' },
    },
  });
  const [cmd] = positionals,
    dir = v['data-dir'];
  const selected = [...new Set(v.agent?.flatMap((a) => a.split(',')) ?? agents)] as Agent[];
  const limit = Number(v.limit ?? (cmd === 'inspect' ? 20 : Number.MAX_SAFE_INTEGER));
  if (
    positionals.length !== 1 ||
    !['doctor', 'ingest', 'inspect', 'replay'].includes(cmd) ||
    !selected.every((a) => agents.includes(a)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !dir
  )
    throw Error('usage');
  if (cmd === 'replay') {
    if (!v.project) throw Error('usage');
    loadEnv();
    const result = await replay({
      project: v.project,
      dataDir: dir,
      out: v.out,
      maxTurns: v['max-turns'] === undefined ? undefined : Number(v['max-turns']),
      provider: createProvider(v.provider as Backend | undefined, {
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
  console.log(JSON.stringify(await main(), null, 2));
} catch (e) {
  const safeMessages = [
    'Replay needs an empty, separate output directory',
    'Unknown project',
    'Missing provider credential',
    'Unknown provider',
    'Invalid endpoint',
  ];
  console.error(
    e instanceof Error && safeMessages.includes(e.message)
      ? e.message
      : e instanceof Error && (e.message === 'usage' || e instanceof TypeError)
        ? 'context-agent doctor|ingest|inspect [--data-dir DIR] [--agent NAME] [--limit N] [--full] [--project ID] [--session ID] [--turns]\ncontext-agent replay --project ID [--data-dir DIR] [--out DIR] [--provider mock|openai-responses|openai-chat|anthropic-messages] [--model NAME] [--base-url URL] [--max-turns N]'
        : 'Operation failed. Check data directory, permissions and source availability.',
  );
  process.exitCode = 1;
}
