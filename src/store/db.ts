import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { schema } from './schema.js';
import { safeDir, rejectLink } from '../platform/paths.js';
import {
  hashKey,
  type Project,
  type Session,
  type UnifiedEvent,
  type SourceRef,
  type Agent,
} from '../model/types.js';

export type Draft = Omit<UnifiedEvent, 'seq' | 'rev'>;
export class Store {
  readonly db: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  private seq = 0;
  constructor(
    public dir: string,
    readOnly = false,
  ) {
    this.dir = safeDir(dir);
    if (!readOnly) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, 'state.sqlite');
    for (const suffix of ['', '-wal', '-shm', '-journal']) rejectLink(path + suffix);
    this.db = new DatabaseSync(path, { readOnly });
    this.db.exec('PRAGMA busy_timeout = 2000');
    if (!readOnly) this.db.exec('PRAGMA journal_mode=WAL;' + schema);
    this.seq = this.maxSeq();
  }
  close() {
    this.db.close();
  }
  query(sql: string) {
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }
  transaction<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.seq = this.maxSeq();
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  maxSeq() {
    return Number(this.query('SELECT max(seq) seq FROM events').get()?.seq);
  }
  onEcho?: (project: string, session: string, id: string) => void;
  echo(session: string, text: string, checksum: string) {
    const frames = [...text.matchAll(/<context-agent-note\s+id="[^"]+"\s+fp="([^"]+)"(?:\s+source="local-project-memory")?>|\[CA id=[^\s\]]+ fp=([^\s\]]+)\]/g)];
    const fingerprints = new Set([
      checksum,
      hashKey(text.replace(/\s+/g, ' ').trim()),
      text.trim(),
    ]);
    for (const frame of frames) fingerprints.add(frame[1] ?? frame[2]);
    for (const fp of text.match(/\b[a-f0-9]{64}\b/g) ?? []) fingerprints.add(fp);
    let matched = frames.length > 0;
    const update = this.query(
      "UPDATE injections SET state='echoed' WHERE fingerprint=? AND session_id=? RETURNING project_id,id",
    );
    const seen = new Set<string>();
    for (const fp of fingerprints) {
      for (const row of update.all(fp, session)) {
        matched = true;
        const id = String(row.id);
        if (!seen.has(id)) this.onEcho?.(String(row.project_id), session, id);
        seen.add(id);
      }
    }
    return matched;
  }
  stats() {
    return this.query(
      `SELECT (SELECT count(*) FROM projects) projects,
      (SELECT count(*) FROM sessions) sessions,(SELECT count(*) FROM events) events,
      coalesce(max(seq),0) seq FROM events`,
    ).get() as Record<string, number>;
  }
  project(p: Project) {
    this.query(
      'INSERT INTO projects(id,kind,anchor_path) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING',
    ).run(p.id, p.kind, p.anchorPath);
    for (const w of p.worktrees)
      this.query(
        `INSERT INTO worktrees VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET branch=excluded.branch`,
      ).run(w.id, p.id, w.rootPath, w.branch);
  }
  session(s: Session, extra: Record<string, unknown> = {}) {
    this.query(
      `INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET project_id=coalesce(excluded.project_id,project_id),
      worktree_id=coalesce(excluded.worktree_id,worktree_id),cwd=coalesce(excluded.cwd,cwd),
      activity=excluded.activity,meta_json=excluded.meta_json`,
    ).run(
      s.id,
      s.agent,
      s.nativeId,
      s.lane,
      s.projectId,
      s.worktreeId,
      s.cwd,
      s.activity,
      s.epoch,
      s.lastEventAt,
      JSON.stringify(s.focus),
      JSON.stringify({
        ...extra,
        workspaceRoots: s.workspaceRoots,
        parentSessionId: s.parentSessionId,
      }),
    );
  }
  cursor(id: string) {
    return JSON.parse(
      String(this.query('SELECT cursor_json FROM sources WHERE id=?').get(id)?.cursor_json ?? '{}'),
    );
  }
  source(id: string, agent: Agent, path: string, cursor: object, health = 'ok') {
    this.query(
      `INSERT INTO sources VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      cursor_json=excluded.cursor_json,health=excluded.health,checked_ms=excluded.checked_ms`,
    ).run(id, agent, path, JSON.stringify(cursor), health, Date.now());
  }
  event(e: Draft, refsOnly = false) {
    const {
      id,
      sessionId,
      projectId,
      worktreeId,
      turnId,
      kind,
      role,
      origin,
      visibility,
      occurredAt,
      observedAt,
      text,
      meta,
      files,
    } = e;
    const hash = hashKey(turnId, kind, role, origin, visibility, text, meta, files);
    const old = this.query('SELECT semantic_hash,refs_json,worktree_id FROM events WHERE id=?').get(
      id,
    );
    const refs: SourceRef[] = old ? JSON.parse(String(old.refs_json)) : [];
    // A replay can revisit an earlier revision on the same append-only stream.
    const replay = e.refs.some(
      (ref) =>
        ref.locator.startsWith('jsonl:') &&
        refs.some(
          (r) => r.sourceId === ref.sourceId && r.locator === ref.locator && r.hash === ref.hash,
        ) &&
        refs.some(
          (r) =>
            r.sourceId === ref.sourceId &&
            Number(r.locator.split(':')[1]) > Number(ref.locator.split(':')[1]),
        ),
    );
    for (const ref of e.refs) {
      const i = refs.findIndex((r) => r.sourceId === ref.sourceId && r.locator === ref.locator);
      if (i < 0) refs.push(ref);
      else refs[i] = ref;
    }
    const json = JSON.stringify(refs);
    if (old && (old.semantic_hash === hash || refsOnly || replay)) {
      if (json !== old.refs_json)
        this.query('UPDATE events SET refs_json=? WHERE id=?').run(json, id);
      return 'deduplicated';
    }
    this.query(
      `INSERT INTO events VALUES(?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET seq=excluded.seq,rev=rev+1,project_id=excluded.project_id,
      worktree_id=excluded.worktree_id,turn_id=excluded.turn_id,kind=excluded.kind,role=excluded.role,
      origin=excluded.origin,visibility=excluded.visibility,occurred_ms=coalesce(excluded.occurred_ms,occurred_ms),
      observed_ms=excluded.observed_ms,semantic_hash=excluded.semantic_hash,text=excluded.text,
      meta_json=excluded.meta_json,refs_json=excluded.refs_json`,
    ).run(
      id,
      ++this.seq,
      sessionId,
      projectId,
      worktreeId,
      turnId,
      kind,
      role,
      origin,
      visibility,
      occurredAt,
      observedAt,
      hash,
      text ?? null,
      JSON.stringify({ ...meta, files }),
      json,
    );
    if (old)
      this.query(
        'DELETE FROM file_touches WHERE worktree_id=? AND session_id=? AND event_id=?',
      ).run(old.worktree_id, sessionId, id);
    if (worktreeId)
      for (const f of files)
        this.query('INSERT OR REPLACE INTO file_touches VALUES(?,?,?,?,?,?)').run(
          worktreeId,
          f.path,
          sessionId,
          id,
          f.op,
          observedAt,
        );
    if (origin !== 'injected')
      this.query(
        `UPDATE sessions SET last_event_ms=max(coalesce(last_event_ms,0),?),epoch=epoch+? WHERE id=?`,
      ).run(
        occurredAt ?? observedAt,
        Number(!old && kind === 'boundary' && ['compact', 'clear'].includes(String(meta.boundary))),
        sessionId,
      );
    return old ? 'updated' : 'added';
  }
  events(filter: { project?: string; session?: string; after?: number } = {}): UnifiedEvent[] {
    return readEvents(this.db, filter);
  }
}

export function readEvents(
  db: DatabaseSync,
  filter: { project?: string; session?: string; after?: number },
): UnifiedEvent[] {
  const where = ['e.seq>?'],
    params: SQLInputValue[] = [filter.after ?? 0];
  if (filter.session) {
    where.push('e.session_id=?');
    params.push(filter.session);
  }
  if (filter.project) {
    where.push('e.project_id=?');
    params.push(filter.project);
  }
  return db
    .prepare(
      `SELECT e.id,seq,rev,session_id sessionId,s.agent,e.project_id projectId,
      e.worktree_id worktreeId,turn_id turnId,kind,role,origin,visibility,occurred_ms occurredAt,
      observed_ms observedAt,text,e.meta_json,refs_json FROM events e JOIN sessions s ON s.id=e.session_id
      WHERE ${where.join(' AND ')} ORDER BY e.seq`,
    )
    .all(...params)
    .map(({ meta_json, refs_json, text, ...row }) => {
      const { files, ...meta } = JSON.parse(String(meta_json));
      return {
        ...row,
        text: text ?? undefined,
        files,
        meta,
        refs: JSON.parse(String(refs_json)),
      } as UnifiedEvent;
    });
}
