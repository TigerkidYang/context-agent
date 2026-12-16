import { createConnection, createServer } from 'node:net';
import { chmodSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { endpoint, receive, type Packet } from '../platform/ipc.js';
import { rejectLink } from '../platform/paths.js';
import type { Store } from '../store/db.js';

export type Activity = { agent: 'claude' | 'codex' | 'antigravity'; sessionId: string; cwd?: string };

function claim(store: Store, req: Activity) {
  const now = Date.now();
  return store.transaction(() => {
    const session = store
      .query(
        `SELECT id,epoch,project_id FROM sessions
      WHERE agent=? AND native_id=? AND lane='main'`,
      )
      .get(req.agent, req.sessionId);
    if (!session) return;
    store.query("UPDATE sessions SET last_event_ms=?,activity='active' WHERE id=?").run(now, session.id);
    return store
      .query(
        `UPDATE injections SET state='claimed',claimed_ms=?
      WHERE id=(SELECT id FROM injections WHERE session_id=? AND epoch=? AND state='ready'
        AND project_id=? AND expires_ms>? ORDER BY created_ms DESC,rowid DESC LIMIT 1)
      RETURNING body,id,fingerprint`,
      )
      .get(now, session.id, session.epoch, session.project_id, now);
  });
}

async function removeStale(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isSocket()) throw Error('Unsafe socket');
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(path);
    socket.setTimeout(500, () => socket.destroy(Error('Busy')));
    socket.on('connect', () => socket.destroy(Error('Busy')));
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ECONNREFUSED') resolve();
      else reject(e);
    });
  });
  if (lstatSync(path).ino !== stat.ino) throw Error('Socket changed');
  unlinkSync(path);
}

export async function serve(store: Store, wake: (req: Activity) => void, stop: () => void, mode: string) {
  const path = endpoint(store.dir);
  const unix = process.platform !== 'win32';
  if (unix) await removeStale(path);
  const token = randomBytes(32).toString('hex');
  const file = join(store.dir, 'run', 'ipc.token');
  rejectLink(file);
  if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
  writeFileSync(file, token, { flag: 'wx', mode: 0o600 });

  function dispatch(req: Packet) {
    if (req.op === 'ping') {
      const counts = store
        .query(
          `SELECT count(*) FILTER(WHERE state='ready' AND expires_ms>?) ready,
        count(*) FILTER(WHERE state='claimed') claimed FROM injections`,
        )
        .get(Date.now());
      return { ok: true, pid: process.pid, mode, projects: store.stats().projects, ...counts };
    }
    if (req.op === 'stop') {
      setImmediate(stop);
      return { stopping: true, pid: process.pid };
    }
    const { agent, sessionId, cwd } = req;
    if (
      req.op !== 'claim' ||
      (agent !== 'claude' && agent !== 'codex' && agent !== 'antigravity') ||
      typeof sessionId !== 'string' ||
      !sessionId
    )
      return {};
    const workspace = agent === 'antigravity' && Array.isArray(req.workspacePaths)
      ? req.workspacePaths[0]
      : undefined;
    const path = cwd || workspace;
    const activity: Activity = { agent, sessionId, cwd: typeof path === 'string' ? path : undefined };
    setImmediate(wake, activity);
    try {
      return claim(store, activity) ?? { body: '' };
    } catch {
      return { body: '' };
    }
  }

  const server = createServer((socket) => {
    const timer = setTimeout(() => socket.destroy(), 1500);
    socket.on('error', () => socket.destroy()).on('close', () => clearTimeout(timer));
    receive(socket, (req) => {
      if (req.token !== token || (typeof req.deadline === 'number' && Date.now() >= req.deadline))
        return socket.destroy();
      socket.end(JSON.stringify(dispatch(req)) + '\n');
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    if (unix) chmodSync(path, 0o600);
  } catch (error) {
    server.close();
    unlinkSync(file);
    throw error;
  }
  return async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    unlinkSync(file);
  };
}
