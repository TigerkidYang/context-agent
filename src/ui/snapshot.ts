import { readFileSync, statSync } from 'node:fs';
import type { Agent, UnifiedEvent } from '../model/types.js';
import { digest } from '../ingest/digest.js';
import { time } from '../agent/runner.js';
import { coldPaths, listDocs, readDoc } from '../store/docs.js';
import type { Store } from '../store/db.js';
import type { Telemetry } from '../telemetry.js';

function sessionTurns(events: UnifiedEvent[]) {
  const lookup = new Map(events.map(e => [e.id, e]));
  return digest(events).map(({ turnId, sessionId, complete, intent, eventIds }) => {
    const rows = eventIds.map(id => lookup.get(id)!);
    const files = rows.flatMap(e => e.files.map(f => f.path));
    const tools = rows.flatMap(({ meta }) => Array.isArray(meta.tools) ? meta.tools :
      typeof meta.tool === 'string' ? [meta.tool] : []).filter(t => typeof t === 'string');
    return { turnId, sessionId, agent: rows[0].agent, startedMs: time(rows[0]),
      endedMs: complete ? time(rows.at(-1)!) : null, complete, intent,
      files: [...new Set(files)], tools: [...new Set(tools)] };
  });
}

// Cache the most recently opened project's digest across SSE-driven refreshes.
export function snapshots(store: Store, telemetry: Telemetry) {
  let last: { key: string; seq: number; turns: ReturnType<typeof sessionTurns>; count: number } | undefined;
  return (project: string, agents: Agent[]) => {
    const key = JSON.stringify([project, agents]);
    const seq = Number(store.query('SELECT max(seq) seq FROM events WHERE project_id=?').get(project)?.seq);
    if (!last || last.key !== key || last.seq !== seq) {
      const sessions = new Map<string, UnifiedEvent[]>();
      for (const e of store.events({ project })) {
        if (!agents.includes(e.agent)) continue;
        if (!sessions.has(e.sessionId)) sessions.set(e.sessionId, []);
        sessions.get(e.sessionId)!.push(e);
      }
      const turns = [...sessions.values()].flatMap(sessionTurns).sort((a, b) => b.startedMs - a.startedMs);
      last = { key, seq, turns: turns.slice(0, 50), count: turns.length };
    }
    return snapshot(store, telemetry, project, JSON.stringify(agents), last.turns, last.count);
  };
}

function snapshot(store: Store, telemetry: Telemetry, project: string, agents: string,
  turns: ReturnType<typeof sessionTurns>, count: number) {
  const { dir } = store;
  const docs = listDocs(dir, project).map(doc => ({
    ...doc, content: readDoc(dir, project, doc.path)!,
  }));
  const { cache } = coldPaths(dir, project);
  const stat = statSync(cache, { throwIfNoEntry: false });
  if (stat?.isFile()) docs.push({ path: '.cold-start.txt', size: stat.size,
    mtimeMs: stat.mtimeMs, content: readFileSync(cache, 'utf8') });
  const visible = new Set(store.query(`SELECT id FROM sessions WHERE project_id=?
    AND agent IN (SELECT value FROM json_each(?))`).all(project, agents).map(row => String(row.id)));
  const from = `FROM injections i JOIN sessions s ON s.id=i.session_id
    WHERE i.project_id=? AND s.agent IN (SELECT value FROM json_each(?))`;
  const briefs = store.query(`SELECT i.id,i.session_id sessionId,s.agent,
    CASE WHEN i.state='ready' AND i.expires_ms<=? THEN 'expired' ELSE i.state END state,
    i.created_ms createdMs,i.claimed_ms claimedMs,i.body ${from} ORDER BY created_ms DESC LIMIT 50`)
    .all(Date.now(), project, agents);
  const totals = store.query(`SELECT count(*) briefs, count(*) FILTER (WHERE state='echoed') echoed,
    avg(claimed_ms-created_ms) avgClaimMs ${from}`).get(project, agents);
  const { spans, events, curated } = telemetry.recent(project, visible);
  return { docs, briefs, turns, spans, events,
    stats: { turns: count, curated, ...totals } };
}
