import { existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { agents, type Agent } from '../model/types.js';
import { roots, safeDir } from '../platform/paths.js';
import { Store } from '../store/db.js';
import { ensureIndex } from '../store/docs.js';
import { Collector } from './collector.js';
import { lines, parse, snapshot, string, walk } from './io.js';
import { claude } from './claude.js';
import { codex } from './codex.js';
import { opencode } from './opencode.js';
import { antigravity } from './antigravity.js';
import { cursor, transcripts } from './cursor.js';

const adapters = { claude, codex, antigravity, opencode };
export { agents };
export function sync(
  store: Store,
  options: {
    denied?: Set<string>;
    policy?: import('../store/config.js').Policy;
    agents?: Agent[];
    changed?: Set<string>;
    limit?: number;
    full?: boolean;
    hosts?: ReturnType<typeof roots>;
  } = {},
) {
  const hosts = options.hosts ?? roots();
  safeDir(store.dir, hosts);
  return Object.fromEntries(
    (options.agents ?? agents).map((agent) => {
      const c = new Collector(
        store,
        agent,
        hosts[agent],
        options.limit ?? Infinity,
        !!options.full,
        options.changed,
        options.policy,
        options.denied,
      );
      store.transaction(() => {
        if (agent === 'cursor') cursor(c, hosts.cursorStorage);
        else if (!existsSync(c.root)) c.stats.missing++;
        else adapters[agent](c);
        c.flush();
      });
      for (const project of new Set([...c.sessions.values()].map((s) => s.projectId)))
        if (project) ensureIndex(store.dir, project);
      return [agent, c.stats];
    }),
  );
}

export const checks: Record<Agent, Record<string, Record<string, string>>> = {
  claude: {},
  cursor: { 'state.vscdb': { cursorDiskKV: 'key,value' } },
  codex: {
    'state_5.sqlite': { threads: 'id,cwd' },
    'thread_history_1.sqlite': { thread_items: 'thread_id,turn_id,item_id,item_json' },
  },
  antigravity: {
    'conversation_summaries.db': { conversation_summaries: 'conversation_id,workspace_uris,status' },
  },
  opencode: {
    'opencode.db': {
      session: 'id,directory',
      message: 'id,session_id,data',
      part: 'id,message_id,session_id,time_updated,data',
    },
  },
};
export function doctor(dir: string, hosts = roots()) {
  dir = safeDir(dir, hosts);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return agents.map((agent) => {
    const root = agent === 'cursor' ? hosts.cursorStorage ?? hosts.cursor : hosts[agent];
    const result = {
      agent,
      exists: existsSync(root),
      readable: false,
      sessions: 0,
      health: 'missing',
      versions: {} as Record<string, number | string>,
    };
    try {
      if (agent === 'cursor' && existsSync(hosts.cursor)) {
        result.exists = true;
        result.sessions = [...transcripts(hosts.cursor)].length;
        if (!existsSync(join(root, 'state.vscdb'))) {
          result.readable = true;
          result.health = 'ok';
          return result;
        }
      }
      readdirSync(root);
      result.readable = true;
      if (agent === 'claude') {
        const projects = join(root, 'projects');
        if (!existsSync(projects)) return result;
        const files = [
          ...walk(projects, /\.jsonl$/, () => {
            throw Error('Unreadable');
          }),
        ].filter((p) => !p.split(sep).includes('subagents'));
        result.sessions = files.length;
        let recognized = false;
        for (const path of files.slice(0, 5)) {
          lines(path, {}, (line, offset) => {
            const row = parse(line.toString());
            if (row?.message?.role && row.sessionId) recognized = true;
            const version = string(row?.version);
            if (/^\d+\.\d+\.\d+$/.test(version)) result.versions.transcript = version;
            return offset < 262144 && !(recognized && result.versions.transcript);
          });
          if (recognized) break;
        }
        if (files.length && !recognized) throw Error('Unknown transcript');
      }
      for (const [name, tables] of Object.entries(checks[agent])) {
        snapshot(dir, join(root, name), (db) => {
          for (const [table, cols] of Object.entries(tables)) {
            db.prepare('SELECT ' + cols + ' FROM ' + table + ' LIMIT 0').all();
            if (['threads', 'session', 'conversation_summaries'].includes(table))
              result.sessions = Number(db.prepare('SELECT count(*) n FROM ' + table).get()?.n);
          }
          result.versions[name] = Number(db.prepare('PRAGMA user_version').get()?.user_version);
        });
      }
      result.health = 'ok';
    } catch {
      if (result.exists) result.health = 'degraded';
    }
    return result;
  });
}
