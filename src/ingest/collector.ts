import { existsSync } from 'node:fs';
import { isAbsolute, join, posix } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { gitProbe } from '../platform/git.js';
import { canonical, isAncestor, normalizePath } from '../platform/paths.js';
import {
  hashKey,
  type Agent,
  type Session,
  type SourceRef,
  type FileTouch,
} from '../model/types.js';
import type { Draft, Store } from '../store/db.js';
import { checksum, lines, parse, redact, snapshot, string, type Row } from './io.js';

type Fields = Partial<
  Pick<Draft, 'role' | 'origin' | 'visibility' | 'text' | 'turnId' | 'meta' | 'files'>
>;
export type Input = Fields & { kind: Draft['kind'] };
export const user = (text: string): Input => ({
  kind: 'user_input',
  role: 'user',
  origin: 'human',
  text,
});
export const reply = (text: string): Input => ({
  kind: 'assistant_reply',
  role: 'assistant',
  origin: 'model',
  text,
});
export const index = (injected = false): Input => ({
  kind: 'system',
  role: 'system',
  origin: injected ? 'injected' : 'platform',
  visibility: 'index',
});
export const boundary = (boundary: string): Input => ({ kind: 'boundary', meta: { boundary } });

export function touch(
  s: Session,
  path: unknown,
  op: FileTouch['op'],
  reported = false,
): FileTouch[] {
  if (!string(path)) return [];
  const root = (s as Located).root;
  let p = normalizePath(string(path));
  if (root) {
    if (!/^(?:[a-z]:)?\//i.test(p)) p = normalizePath(posix.join(s.cwd ?? root, p));
    if (!isAncestor(root, p) && isAbsolute(p) && !p.startsWith('//')) {
      try {
        p = normalizePath(canonical(p));
      } catch {
        return [];
      }
    }
    if (!isAncestor(root, p)) return [];
    p = posix.relative(root, p);
  }
  if (!p || p === '..' || p.startsWith('../') || /^(?:[a-z]:)?\//i.test(p)) return [];
  return [{ path: p, op, evidence: reported ? 'reported' : 'intent' }];
}
export function tool(s: Session, name: unknown, args: Row = {}, callId?: string): Input {
  const n = string(name);
  if (/context[-_]agent/i.test(n)) return index(true);
  const op = /read|view|open/i.test(n)
    ? 'read'
    : /delete/i.test(n)
      ? 'delete'
      : /edit|write|replace/i.test(n)
        ? 'write'
        : 'unknown';
  const command = string(args.command ?? args.CommandLine ?? args.cmd);
  return {
    kind: command ? 'command' : 'tool_call',
    role: 'assistant',
    origin: 'model',
    text: command || n,
    files: touch(
      s,
      args.file_path ?? args.filePath ?? args.path ?? args.AbsolutePath ?? args.TargetFile,
      op,
    ),
    meta: { callId: string(callId), tool: n },
  };
}
type Located = Session & { root?: string };
export class Collector {
  stats = {
    sessions: 0,
    added: 0,
    updated: 0,
    deduplicated: 0,
    badRows: 0,
    errors: 0,
    missing: 0,
    locks: 0,
  };
  sessions = new Map<string, Located>();
  probe = gitProbe();
  private dirty = new Set<string>();
  private locations = new Map<string, string>();
  private sourceId = '';
  get remaining() {
    return this.limit - this.stats.added - this.stats.updated;
  }
  constructor(
    public store: Store,
    public agent: Agent,
    public root: string,
    public limit: number,
    public full: boolean,
    readonly changed?: Set<string>,
    readonly policy?: import('../store/config.js').Policy,
    readonly denied = new Set<string>(),
  ) {}
  get stopped() {
    return this.remaining <= 0;
  }
  id(native: string, lane = 'main') {
    return hashKey(this.agent, normalizePath(this.root), native, lane);
  }
  session(
    native: string,
    cwd?: string,
    lane = 'main',
    info: Partial<Session> = {},
    extra: Row = {},
  ): Located | undefined {
    const id = this.id(native, lane);
    const cached = this.sessions.get(id);
    if (this.policy && !cwd && !info.workspaceRoots && this.denied.has(id)) return;
    if (cached && (!cwd || (this.policy ? this.locations.get(id) === cwd : cached.cwd)) && !info.workspaceRoots) {
      this.accepted = true;
      return cached;
    }
    const old = this.store.query('SELECT cwd,activity,meta_json FROM sessions WHERE id=?').get(id);
    const meta = JSON.parse(String(old?.meta_json ?? '{}'));
    // Older Cursor sessions may have been inferred from a lossy directory slug.
    if (this.agent === 'cursor' && !cwd && !info.workspaceRoots && !meta.cursorVerified && !meta.hookSeen) return;
    if (this.agent === 'cursor' && cwd) meta.cursorVerified = true;
    const candidates = cwd || info.workspaceRoots ? [cwd, ...(info.workspaceRoots ?? [])] : [old?.cwd];
    const match = this.policy?.match(this.agent, candidates);
    if (this.policy && !match) {
      this.denied.add(id);
      this.sessions.delete(id);
      return;
    }
    this.denied.delete(id);
    this.accepted = true;
    const path = match?.cwd ?? (string(cwd) || string(old?.cwd));
    const project = match?.project ?? (path ? this.probe(path) : undefined);
    if (project) this.store.project(project);
    const tree = project?.worktrees[0];
    const s: Located = {
      id,
      nativeId: native,
      agent: this.agent,
      lane,
      projectId: project?.id ?? null,
      worktreeId: tree?.id ?? null,
      cwd: path ? normalizePath(path) : null,
      root: tree?.rootPath,
      workspaceRoots: meta.workspaceRoots ?? [],
      parentSessionId: meta.parentSessionId,
      activity: (old?.activity as Session['activity']) ?? 'unknown',
      epoch: 0,
      lastEventAt: null,
      focus: { intent: '', topics: [], files: [], updatedAt: 0 },
      ...info,
    };
    const policy = this.policy;
    if (policy) s.workspaceRoots = s.workspaceRoots.filter(root =>
      policy.match(this.agent, [root])?.project.id === s.projectId);
    this.store.session(s, { ...meta, ...extra });
    if (cwd) this.locations.set(id, cwd);
    this.sessions.set(id, s);
    this.stats.sessions = this.sessions.size;
    return s;
  }
  ref(table: string, key: string, raw: string): SourceRef {
    return { sourceId: this.sourceId, locator: 'sqlite:' + table + ':' + key, hash: checksum(raw) };
  }
  emit(
    s: Session,
    key: unknown,
    ref: SourceRef,
    time: unknown,
    input: Input,
    slot = 0,
    refsOnly = false,
    bodies: string[] = input.text ? [input.text] : [],
    existingId?: string,
  ) {
    const ms = typeof time === 'number' ? time : Date.parse(string(time));
    const e: Draft = {
      id: existingId ?? hashKey(s.id, key, slot),
      agent: this.agent,
      sessionId: s.id,
      projectId: s.projectId,
      worktreeId: s.worktreeId,
      turnId: null,
      observedAt: Date.now(),
      occurredAt: Number.isFinite(ms) ? ms : null,
      role: 'system',
      origin: 'platform',
      visibility: 'digest',
      files: [],
      meta: {},
      refs: [ref],
      ...input,
    };
    // Check even indexed bodies before discarding them. Never persist raw echo candidates.
    for (const text of bodies) {
      if (text && this.store.echo(s.id, text, checksum(text))) {
        Object.assign(e, index(true), { files: [] });
        refsOnly = false;
      }
    }
    if (e.text) {
      e.text =
        e.visibility === 'index'
          ? undefined
          : redact(e.text, e.kind === 'tool_result' ? 2048 : 16384);
    }
    const result = this.store.event(e, refsOnly);
    this.stats[result]++;
    if (result !== 'deduplicated' && e.origin !== 'injected') this.dirty.add(s.id);
    return e;
  }
  flush() {
    for (const id of this.dirty) {
      const rows = this.store
        .query(
          `SELECT kind,text,meta_json,observed_ms FROM events
        WHERE session_id=? AND visibility IN ('digest','evidence') AND origin!='injected'
        ORDER BY occurred_ms DESC,rowid DESC LIMIT 128`,
        )
        .all(id);
      const files = [
        ...new Set(
          rows.flatMap((r) => JSON.parse(String(r.meta_json)).files.map((f: FileTouch) => f.path)),
        ),
      ].slice(0, 32);
      const intent = rows.find((r) => r.kind === 'user_input')?.text;
      const focus = {
        intent: string(intent).slice(0, 512),
        topics: [],
        files,
        updatedAt: Date.now(),
      };
      this.store
        .query('UPDATE sessions SET focus_json=? WHERE id=?')
        .run(JSON.stringify(focus), id);
    }
  }
  private accepted = false;
  private source(path: string, run: (cursor: Row) => Row) {
    if (this.changed && !this.changed.has(path)) return;
    const id = hashKey(this.agent, normalizePath(path));
    const old = this.store.cursor(id);
    if (!existsSync(path)) {
      this.stats.missing++;
      return;
    }
    const parent = { id: this.sourceId, accepted: this.accepted };
    this.sourceId = id;
    this.accepted = false;
    try {
      // Older Cursor checkpoints have byte offsets but no stable line ordinal.
      const legacy = this.agent === 'cursor' && path.endsWith('.jsonl') && old.state?.line === undefined;
      const next = run(this.full || legacy ? {} : structuredClone(old));
      if (!this.policy || this.accepted || !path.endsWith('.jsonl')) this.store.source(id, this.agent, path, next);
    } catch (err) {
      if (
        (err as NodeJS.ErrnoException).code === 'ERR_SQLITE_ERROR' &&
        !String(err).match(/no such|malformed|locked|database|readonly/i)
      )
        throw err;
      if (/locked|SQLITE_BUSY|EBUSY/.test(String(err))) this.stats.locks++;
      this.stats.errors++;
      if (!this.policy || this.accepted || !path.endsWith('.jsonl')) this.store.source(id, this.agent, path, old, 'degraded');
    } finally {
      this.sourceId = parent.id;
      this.accepted = parent.accepted;
    }
  }
  sql(name: string, read: (db: DatabaseSync, cursor: Row) => void, root = this.root) {
    this.source(join(root, name), (cursor) => {
      snapshot(this.store.dir, join(root, name), (db) => read(db, cursor));
      return cursor;
    });
  }
  json(path: string, read: (r: Row, ref: SourceRef, state: Row, offset: number) => boolean | void) {
    this.source(path, (cursor) =>
      lines(path, cursor, (line, offset, state) => {
        if (this.stopped) return false;
        const row = parse(line.toString('utf8').trim());
        if (!row) {
          this.stats.badRows++;
          return true;
        }
        try {
          return (
            read(
              row,
              {
                sourceId: this.sourceId,
                locator: 'jsonl:' + offset + ':' + line.length,
                hash: checksum(line),
              },
              state,
              offset,
            ) !== false
          );
        } catch (e) {
          if (!(e instanceof URIError)) throw e;
          this.stats.badRows++;
          return true;
        }
      }),
    );
  }
}
