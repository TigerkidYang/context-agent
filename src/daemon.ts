import { configuredProvider } from './agent/settings.js';
import { credentials } from './store/credentials.js';
import { Telemetry } from './telemetry.js';
import { serveUi } from './ui/server.js';
import type { Change } from './agent/runner.js';
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { safeDir, rejectLink } from './platform/paths.js';
import { Store } from './store/db.js';
import { serve } from './delivery/server.js';
import { watcher } from './ingest/watcher.js';
import { policy, readConfig, type AppConfig, type Policy } from './store/config.js';
import { digest } from './ingest/digest.js';
import { Runner, human, readable, time } from './agent/runner.js';
import { curateTurn } from './agent/curate.js';
import { briefSession, coldStarts } from './agent/inject.js';
import type { ModelProvider } from './agent/provider.js';
import type { Agent, UnifiedEvent } from './model/types.js';

function lock(dir: string) {
  const run = join(dir, 'run');
  rejectLink(run);
  mkdirSync(run, { recursive: true, mode: 0o700 });
  chmodSync(run, 0o700);
  const file = join(run, 'daemon.pid');
  rejectLink(file);
  try {
    const pid = Number(readFileSync(file, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid PID');
    try {
      process.kill(pid, 0);
      throw Error('Already running');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      unlinkSync(file);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const tmp = file + '.' + process.pid;
  writeFileSync(tmp, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    linkSync(tmp, file);
  } finally {
    unlinkSync(tmp);
  }
  return () => unlinkSync(file);
}

const windowMs = 30 * 60_000;
type Batch = { events: UnifiedEvent[]; fresh: Set<string>; due: number; first: number };
function scheduler(
  store: Store,
  provider: ModelProvider,
  signal: AbortSignal,
  access: Policy,
  refresh: () => void,
  telemetry: Telemetry,
  pending: Map<string, Batch>,
) {
  function allowed(projectId: string, id: string) {
    const row = store.query('SELECT agent,cwd FROM sessions WHERE id=? AND project_id=?').get(id, projectId);
    return !!row && access.match(row.agent as Agent, [row.cwd])?.project.id === projectId;
  }
  // A revocation can land during debounce, a provider request or retry backoff,
  // even when the configured poll interval is longer than the task.
  let changes: Change[] = [];
  const runner = new Runner({
    async generate(request) {
      refresh();
      signal.throwIfAborted();
      const reply = await provider.generate(request);
      refresh();
      signal.throwIfAborted();
      return reply;
    },
  }, allowed, (projectId, change) => {
    changes.push(change);
    telemetry.publish({ type: 'briefs_invalidated', projectId, count: change.invalidated });
  });
  const active = new Map<string, number>();
  const prompted = new Set<string>();
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const warming = new Map<string, string[]>();
  let collecting: { projectId: string; claims: Set<string> } | undefined;

  let activeBatch: { project: string; batch: Batch; controller: AbortController } | undefined;
  async function processBatch(projectId: string, batch: Batch, signal: AbortSignal) {
    const claims = new Set<string>();
    collecting = { projectId, claims };
    const changed = new Map<string, string[]>();
    const maxSeq = store.maxSeq();
    const updated = new Set(batch.events.map((e) => e.id));
    for (const session of new Set(batch.events.map((e) => e.sessionId))) {
      if (!allowed(projectId, session)) continue;
      const events = store.events({ project: projectId, session }).filter(readable);
      const lookup = new Map(events.map((e) => [e.id, e]));
      for (const turn of digest(events)) {
        if (signal.aborted) return;
        const rows = turn.eventIds.map((id) => lookup.get(id)!);
        if (!turn.complete || !rows.some(human) || !rows.some(e => updated.has(e.id))) continue;
        const span = { projectId, sessionId: session, turnId: turn.turnId };
        const start = Date.now();
        changes = [];
        telemetry.publish({ type: 'curate_start', ...span });
        const { written, trace } = await curateTurn(store, runner, rows, { maxSeq, signal });
        if (signal.aborted) return;
        const completed = new Set(turn.eventIds);
        batch.events = batch.events.filter(e => !completed.has(e.id));
        telemetry.publish({ type: 'curate_done', ...span, written, changes, trace,
          durationMs: Date.now() - start });
        if (written.length) changed.set(session, [...(changed.get(session) ?? []), ...written]);
      }
    }
    collecting = undefined;
    const targets = store
      .query(
        `SELECT id FROM sessions WHERE project_id=? AND lane='main'
      AND last_event_ms>=? ORDER BY last_event_ms DESC, id`,
      )
      .all(projectId, Date.now() - windowMs)
      .map(row => String(row.id))
      .sort((a, b) => Number(claims.has(b)) - Number(claims.has(a)));
    for (const id of targets) {
      const paths = [...changed].filter(([author]) => author !== id).flatMap(([, paths]) => paths);
      if (paths.length || (batch.fresh.has(id) && !changed.has(id))) warming.set(id, paths);
    }
    const queue = warming.entries();
    async function warm() {
      for (const [sessionId, paths] of queue) {
        if (signal.aborted) return;
        try {
          if (!allowed(projectId, sessionId)) continue;
          const start = Date.now();
          telemetry.publish({ type: 'brief_start', projectId, sessionId });
          const result = await briefSession(
            store,
            runner,
            { projectId, sessionId, asOfMs: Date.now(), maxSeq },
            [...new Set(paths)],
            signal,
          );
          telemetry.publish({ type: result.id ? 'brief_ready' : 'brief_silent', projectId, sessionId,
            id: result.id, trace: result.trace, durationMs: Date.now() - start });
        } catch {
          console.error('Session brief failed');
        } finally {
          warming.delete(sessionId);
        }
      }
    }
    // Drain both lanes even on failure before the next project batch can start.
    const results = await Promise.allSettled(changed.size ? [warm(), warm()] : [warm()]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }

  // One global worker. Removing a batch before awaiting leaves a fresh slot for dirty work.
  function schedule() {
    if (running || signal.aborted || !pending.size) return;
    clearTimeout(timer);
    const [project, batch] = [...pending].sort((a, b) => a[1].due - b[1].due)[0];
    timer = setTimeout(
      () => {
        pending.delete(project);
        const controller = new AbortController();
        activeBatch = { project, batch, controller };
        running = processBatch(project, batch, AbortSignal.any([signal, controller.signal]))
          .catch(() => console.error('Project task failed'))
          .finally(() => {
            collecting = undefined;
            warming.clear();
            activeBatch = undefined;
            running = undefined;
            schedule();
          });
      },
      Math.max(0, batch.due - Date.now()),
    );
  }
  function enqueue(project: string, session: string, event: UnifiedEvent) {
    const now = Date.now();
    const fresh = (active.get(session) ?? 0) < now - windowMs;
    if (fresh) prompted.delete(session);
    const firstPrompt = human(event) && !prompted.has(session);
    if (firstPrompt) prompted.add(session);
    active.set(session, now);
    const batch = pending.get(project) ?? {
      events: [],
      fresh: new Set<string>(),
      due: 0,
      first: now,
    };
    batch.events.push(event);
    if (fresh || firstPrompt) batch.fresh.add(session);
    batch.due = Math.min(now + 800, batch.first + 5000);
    pending.set(project, batch);
    schedule();
  }
  // Revalidate queued work against the new policy before starting a replacement worker.
  for (const [project, batch] of pending) {
    batch.events = batch.events.filter(e => allowed(project, e.sessionId));
    for (const id of batch.fresh) if (!allowed(project, id)) batch.fresh.delete(id);
    if (!batch.events.length) pending.delete(project);
  }
  schedule();
  return {
    edited(project: string) {
      if (activeBatch?.project === project) activeBatch.controller.abort();
    },
    onClaim(project: string, session: string) {
      return () => {
        if (signal.aborted) return false;
        if (collecting?.projectId === project) collecting.claims.add(session);
        const batch = pending.get(project);
        return collecting?.projectId === project || warming.has(session) ||
          !!batch && (batch.fresh.has(session) ||
            batch.events.some(e => e.meta.complete || e.meta.boundary === 'turn_end'));
      };
    },
    event(e: UnifiedEvent) {
      if (e.projectId && readable(e) && time(e) >= Date.now() - windowMs)
        enqueue(e.projectId, e.sessionId, e);
    },
    close() {
      clearTimeout(timer);
      if (activeBatch && !activeBatch.controller.signal.aborted) {
        const { project, batch } = activeBatch;
        const newer = pending.get(project);
        if (newer) {
          batch.events.push(...newer.events);
          for (const id of newer.fresh) batch.fresh.add(id);
        }
        if (batch.events.length) pending.set(project, batch);
      }
      return running;
    },
  };
}

export async function daemon(dir: string, agents: Agent[], poll: number, provider?: ModelProvider,
  uiPort: number | false = 0, environment?: () => ModelProvider | undefined) {
  dir = safeDir(dir);
  const release = lock(dir);
  let store: Store | undefined;
  try {
    const db = (store = new Store(dir));
    const controller = new AbortController();
    const cold = coldStarts(dir);
    const telemetry = new Telemetry();
    db.onEcho = (projectId, sessionId, id) =>
      telemetry.publish({ type: 'brief_echoed', projectId, sessionId, id });
    let paused = false;
    let version = '';
    const fallback = provider;
    const backlog = new Map<string, Batch>();
    let modelVersion: string | undefined;
    function reloadModel(config = readConfig(dir), force = false) {
      const m = config.model;
      let next: string;
      try {
        const secrets = m && credentials(dir);
        next = JSON.stringify([m, secrets?.oauth?.clientId, !!secrets?.api]);
      } catch {
        if (modelVersion !== 'unavailable') {
          modelVersion = 'unavailable';
          stopWorker();
          provider = undefined;
        }
        return;
      }
      if (!force && modelVersion === next) return;
      const initial = modelVersion === undefined;
      modelVersion = next;
      if (initial && fallback) return;
      stopWorker();
      provider = undefined;
      try {
        provider = m ? configuredProvider(dir, m) : fallback ?? environment?.();
      } catch {
        // An unavailable credential leaves collection enabled.
      }
      startWorker();
    }
    function observe(e: UnifiedEvent) {
      if (!e.projectId || !readable(e)) return;
      telemetry.publish({ type: 'turn_event', projectId: e.projectId, sessionId: e.sessionId,
        agent: e.agent, turnId: e.turnId ?? e.id,
        phase: e.meta.complete || e.meta.boundary === 'turn_end' ? 'complete' :
          human(e) || e.meta.boundary === 'turn_start' ? 'start' : 'update' });
      queue?.event(e);
    }
    let current = policy({ projects: [] }, []);
    let scan: (() => void) | undefined;
    let worker = new AbortController();
    let queue: ReturnType<typeof scheduler> | undefined;
    const draining = new Set<Promise<void>>();
    function stopWorker() {
      worker.abort();
      const pending = queue?.close();
      if (pending) {
        draining.add(pending);
        pending.finally(() => draining.delete(pending));
      }
      queue = undefined;
    }
    function startWorker() {
      worker = new AbortController();
      if (!paused && provider && current.agents.length)
        queue = scheduler(db, provider, worker.signal, current, refresh, telemetry, backlog);
    }
    function reset() {
      stopWorker();
      scan = undefined;
      current = policy({ projects: [] }, []);
    }
    function refresh() {
      let config: AppConfig;
      try {
        config = readConfig(dir);
      } catch {
        config = { projects: [] };
      }
      reloadModel(config);
      const next = JSON.stringify(config.projects);
      if (version !== next) {
        reset();
        try {
          current = policy(config, agents);
        } catch {
          // Unresolvable roots must never restore the previous permissions.
          version = '';
          return { policy: current, cold, paused, telemetry };
        }
        startWorker();
        const notifyConfig = () => telemetry.publish({ type: 'config_updated', projectCount: current.count });
        scan = watcher(db, current, observe, version ? notifyConfig : undefined);
        if (version) notifyConfig();
        version = next;
      }
      return { policy: current, cold, paused, telemetry, onClaim: queue?.onClaim };
    }
    const stop = () => controller.abort();
    const close = await serve(db, refresh, stop, () => provider ? 'inference' : 'collect');
    let closeUi;
    try {
      closeUi = uiPort === false ? undefined : await serveUi(db, uiPort, {
        refresh, telemetry, get provider() { return provider; },
        reload() { reloadModel(readConfig(dir), true); },
        edited(project) {
          // Discard in-flight model output based on the previous document revision.
          queue?.edited(project);
          cold(project);
        },
        setPaused(value) {
          if (paused === value) return;
          paused = value;
          if (paused) stopWorker();
          else startWorker();
          telemetry.publish({ type: 'daemon_state', paused });
        },
      });
    } catch (error) {
      await close();
      throw error;
    }
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    function tick() {
      try {
        refresh();
        scan?.();
        for (const project of current.projects) cold(project);
      } catch {
        console.error('Source poll failed');
      }
    }
    const timer = setInterval(tick, poll);
    console.log(JSON.stringify({ running: true, pid: process.pid }));
    tick();
    if (!controller.signal.aborted)
      await new Promise<void>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve()),
      );
    clearInterval(timer);
    reset();
    await Promise.all([closeUi?.(), close(), ...draining]);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    return { stopped: true };
  } finally {
    store?.close();
    release();
  }
}
