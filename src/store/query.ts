import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from '../ingest/io.js';
import type { Agent } from '../model/types.js';
import { policy, readConfig } from './config.js';
import { Store } from './db.js';
import { listDocs, readDoc } from './docs.js';

const cwd = { type: 'string', description: 'Absolute project working directory', minLength: 1 };
const limit = { type: 'integer', minimum: 1, maximum: 100 };
const str = { type: 'string', minLength: 1 };
function tool(name: string, description: string, fields: Record<string, object>) {
  const properties = { cwd, ...fields };
  return { name, description, annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties, additionalProperties: false,
      required: Object.keys(properties).filter(k => k !== 'limit') } };
}
export const tools = [
  tool('list_project_docs', 'List project Markdown documents', {}),
  tool('read_project_doc', 'Read a relative project Markdown path', { path: str }),
  tool('search_project_history', 'Search cross-agent history for literal text', { query: str, limit }),
  tool('list_recent_sessions', 'List recent sessions and latest user intent', { limit }),
];

export class QueryError extends Error {}
export function queryProject(dir: string, name: string, args: Record<string, unknown>, agent?: Agent) {
  const schema = tools.find(t => t.name === name)?.inputSchema;
  const count = args.limit === undefined ? 20 : args.limit;
  if (!schema || Object.keys(args).some(k => !Object.hasOwn(schema.properties, k)) ||
      schema.required.some(k => typeof args[k] !== 'string' || !args[k].trim()) ||
      typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100)
    throw new QueryError('Invalid tool arguments');

  // Recheck on every request so removing a project revokes access immediately.
  const config = readConfig(dir);
  const access = policy(config, [...new Set(config.projects.flatMap(p => p.agents))]);
  const selected = agent ? [agent] : access.agents;
  const project = selected.map(a => access.match(a, [args.cwd])).find(Boolean)?.project.id;
  if (!project) throw new QueryError('Access denied. Project is not opted in.');
  if (name === 'list_project_docs')
    return listDocs(dir, project).map(d => ({ ...d, path: redact(d.path, Infinity) }));
  if (name === 'read_project_doc') {
    const body = readDoc(dir, project, String(args.path));
    if (body === undefined) throw new QueryError('Document not found');
    return redact(body, Infinity);
  }
  if (!existsSync(join(dir, 'state.sqlite'))) return [];
  const store = new Store(dir, true);
  try {
    // Check source sessions independently of the caller, before applying limits.
    const allowed = new Map<string, boolean>();
    store.db.function('session_allowed', (source, cwd) => {
      const key = source + ':' + cwd;
      if (!allowed.has(key))
        allowed.set(key, access.match(source as Agent, [cwd])?.project.id === project);
      return allowed.get(key) ? 1 : 0;
    });
    if (name === 'list_recent_sessions') {
      return store.query(`SELECT agent,id sessionId,last_event_ms lastEventMs,
        (SELECT text FROM events WHERE session_id=s.id AND project_id=s.project_id
          AND kind='user_input' AND origin='human' AND visibility='digest' AND text IS NOT NULL
          ORDER BY coalesce(occurred_ms,observed_ms) DESC,seq DESC LIMIT 1) intent
        FROM sessions s WHERE project_id=? AND session_allowed(s.agent,s.cwd) ORDER BY last_event_ms DESC,id LIMIT ?`)
        .all(project, count).map(row => ({ ...row, intent: redact(String(row.intent ?? ''), 512) }));
    }
    // Match only sanitized text so a search cannot reveal a secret through hit counts.
    const needle = String(args.query).toLowerCase();
    const results = [];
    for (const row of store.query(`SELECT s.agent,e.session_id sessionId,e.kind,
        coalesce(e.occurred_ms,e.observed_ms) eventMs,e.text
        FROM events e JOIN sessions s ON s.id=e.session_id AND s.project_id=e.project_id
        WHERE e.project_id=? AND session_allowed(s.agent,s.cwd)
          AND e.visibility IN ('digest','evidence') AND e.text IS NOT NULL
        ORDER BY e.seq DESC`).iterate(project)) {
      const text = redact(String(row.text), Infinity);
      if (text.toLowerCase().includes(needle)) results.push({ ...row, text });
      if (results.length === count) break;
    }
    return results;
  } finally {
    store.close();
  }
}

export function queryText(...params: Parameters<typeof queryProject>) {
  const result = queryProject(...params);
  return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
}
