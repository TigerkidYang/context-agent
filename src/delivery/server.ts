import { setTimeout as sleep } from 'node:timers/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { chmodSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { endpoint, receive, type Packet } from '../platform/ipc.js';
import { rejectLink, roots } from '../platform/paths.js';
import type { Store } from '../store/db.js';
import type { Agent } from '../model/types.js';
import type { Policy } from '../store/config.js';
import { Collector } from '../ingest/collector.js';
import { claimCold } from '../agent/inject.js';

type Access = {
  paused?: boolean;
  telemetry?: import('../telemetry.js').Telemetry;
  policy: Policy;
  cold: (project: string) => string;
  onClaim?: (project: string, session: string) => () => boolean;
};

function claim(store: Store, req: Packet, { policy, cold, onClaim, paused, telemetry }: Access, retryCold?: boolean) {
  if (paused) return;
  const { agent, sessionId, cwd, workspacePaths } = req;
  if ((agent !== 'claude' && agent !== 'codex' && agent !== 'antigravity' && agent !== 'opencode') ||
      typeof sessionId !== 'string' || !sessionId.trim() || !policy.agents.includes(agent)) return;
  const now = Date.now();
  const result = store.transaction(() => {
    const old = store.query(
      `SELECT id,epoch,project_id,cwd,json_extract(meta_json,'$.hookSeen') seen FROM sessions
       WHERE agent=? AND native_id=? AND lane='main'`,
    ).get(agent, sessionId);
    const paths = [cwd, ...(Array.isArray(workspacePaths) ? workspacePaths : [])].filter(Boolean);
    const match = policy.match(agent, paths.length ? paths : [old?.cwd]);
    if (!match || (old?.project_id && old.project_id !== match.project.id)) return;
    const project = match.project.id;
    const session = old?.project_id ? old :
      new Collector(store, agent, roots()[agent], Infinity, false, undefined, policy)
        .session(sessionId, match.cwd);
    if (!session) return;
    store.query(`UPDATE sessions SET last_event_ms=?,activity='active',
      meta_json=json_set(meta_json,'$.hookSeen',1) WHERE id=?`).run(now, session.id);
    const ready = store
      .query(
        `UPDATE injections SET state='claimed',claimed_ms=?
      WHERE id=(SELECT id FROM injections WHERE session_id=? AND epoch=? AND state='ready'
        AND project_id=? AND expires_ms>? ORDER BY created_ms DESC,rowid DESC LIMIT 1)
      RETURNING body,id,fingerprint`,
      )
      .get(now, session.id, session.epoch, project, now);
    if (ready) return { packet: ready, project, session, cold: false };
    const allowCold = retryCold ?? !old?.seen;
    const pending = onClaim?.(project, String(session.id));
    if (retryCold === undefined && pending?.()) return { pending, allowCold };
    if (allowCold) return { project, session, cold: true, packet: claimCold(store, project, String(session.id), cold(project), now) };
  });
  if (result?.packet) telemetry?.publish({
    type: 'brief_claimed', projectId: result.project, sessionId: String(result.session.id),
    id: String(result.packet.id), cold: result.cold,
  });
  return result;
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

export async function serve(store: Store, access: () => Access, stop: () => void, mode: string, claimWaitMs = 7000) {
  const path = endpoint(store.dir);
  const unix = process.platform !== 'win32';
  if (unix) await removeStale(path);
  const token = randomBytes(32).toString('hex');
  const file = join(store.dir, 'run', 'ipc.token');
  rejectLink(file);
  if (lstatSync(file, { throwIfNoEntry: false })) unlinkSync(file);
  writeFileSync(file, token, { flag: 'wx', mode: 0o600 });

  async function dispatch(req: Packet, socket: Socket) {
    if (req.op === 'ping') {
      const { policy } = access();
      const configuredProjects = policy.count;
      let ready = 0, claimed = 0;
      for (const project of policy.projects) {
        const rows = store.query(
          `SELECT s.agent,s.cwd,i.state FROM injections i JOIN sessions s ON i.session_id=s.id
           WHERE i.project_id=? AND s.project_id=i.project_id
           AND (i.state='claimed' OR (i.state='ready' AND i.expires_ms>?))`,
        ).iterate(project, Date.now());
        for (const row of rows) {
          if (policy.match(row.agent as Agent, [row.cwd])?.project.id !== project) continue;
          if (row.state === 'ready') ready++;
          else claimed++;
        }
      }
      return {
        ok: true, pid: process.pid, mode, configuredProjects, ready, claimed,
        projects: policy.projects.size,
        hint: configuredProjects ? undefined : 'Run context-agent project add <dir>',
      };
    }
    if (req.op === 'stop') {
      setImmediate(stop);
      return { stopping: true, pid: process.pid };
    }
    if (req.op !== 'claim') return {};
    try {
      const result = claim(store, req, access());
      if (!result?.pending) return result?.packet ?? { body: '' };
      // Leading JSON whitespace acknowledges a live daemon without ending the frame.
      socket.write(' ');
      const deadline = typeof req.deadline === 'number' ? req.deadline : Infinity;
      const until = Math.min(Date.now() + claimWaitMs, deadline - 25);
      while (!socket.destroyed && Date.now() < until && result.pending()) await sleep(25);
      if (socket.destroyed || Date.now() >= deadline) return { body: '' };
      return claim(store, req, access(), result.allowCold)?.packet ?? { body: '' };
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
      clearTimeout(timer);
      socket.setTimeout(9000, () => socket.destroy());
      dispatch(req, socket).then(
        reply => socket.end(JSON.stringify(reply) + '\n'),
        () => socket.destroy(),
      );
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
