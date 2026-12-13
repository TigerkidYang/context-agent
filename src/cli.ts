#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDir } from './platform/paths.js';
import { Store } from './store/db.js';
import { agents, doctor, sync } from './ingest/sync.js';
import { digest } from './ingest/digest.js';
import type { Agent } from './model/types.js';

function main() {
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
    },
  });
  const [cmd] = positionals,
    dir = v['data-dir'];
  const selected = [...new Set(v.agent?.flatMap((a) => a.split(',')) ?? agents)] as Agent[];
  const limit = Number(v.limit ?? (cmd === 'inspect' ? 20 : Number.MAX_SAFE_INTEGER));
  if (
    positionals.length !== 1 ||
    !['doctor', 'ingest', 'inspect'].includes(cmd) ||
    !selected.every((a) => agents.includes(a)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !dir
  )
    throw Error('usage');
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
  console.log(JSON.stringify(main(), null, 2));
} catch (e) {
  console.error(
    e instanceof Error && (e.message === 'usage' || e instanceof TypeError)
      ? 'context-agent doctor|ingest|inspect [--data-dir DIR] [--agent NAME] [--limit N] [--full] [--project ID] [--session ID] [--turns]'
      : 'Operation failed. Check data directory, permissions and source availability.',
  );
  process.exitCode = 1;
}
