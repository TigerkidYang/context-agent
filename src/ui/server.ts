import { applyModel, modelStatus } from '../agent/settings.js';
import { startLogin, logout } from '../agent/oauth.js';
import { createServer, type IncomingMessage } from 'node:http';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelProvider } from '../agent/provider.js';
import { updateDoc } from '../agent/runner.js';
import { AGENTS, agents } from '../model/types.js';
import { hooksConfig, mcpConfig } from '../hooks.js';
import { redact } from '../ingest/io.js';
import { rejectLink } from '../platform/paths.js';
import { policy, readConfig, saveConfig, validateModel, type Policy, type ProjectConfig } from '../store/config.js';
import type { Store } from '../store/db.js';
import { atomicWrite, docMtime, listDocs } from '../store/docs.js';
import type { Telemetry } from '../telemetry.js';
import { snapshots } from './snapshot.js';

interface Controls {
  refresh(): { policy: Policy; paused: boolean };
  setPaused(value: boolean): void;
  edited(project: string): void;
  telemetry: Telemetry;
  provider?: ModelProvider;
  reload?(): void;
}

async function body(req: IncomingMessage, optional = false): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Error();
    chunks.push(chunk);
  }
  if (optional && !size) return {};
  const value = JSON.parse(Buffer.concat(chunks).toString());
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
  return value;
}

export async function serveUi(store: Store, port: number, controls: Controls) {
  const { dir } = store;
  const { telemetry } = controls;
  let login: AbortController | undefined;
  let failed = false;
  const status = () => {
    controls.refresh();
    return { ...modelStatus(dir, controls.provider), pending: !!login, failed };
  };
  const snapshot = snapshots(store, telemetry);
  const token = randomBytes(32).toString('hex');
  const encode = (data: unknown) => JSON.stringify(data, (key, value) => {
    if (key === 'intent' || key === 'trace') return value.map((s: string) => redact(s, Infinity));
    if (typeof value !== 'string') return value;
    const clean = value.replaceAll(token, '[redacted]');
    return ['name', 'body', 'content'].includes(key) ? redact(clean, Infinity) : clean;
  });
  const file = join(dir, 'run', 'ui.json');
  rejectLink(file);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // Sandboxed desktop pages loaded from file: have an opaque origin. Only the
    // preflight is anonymous. Reads, mutations and SSE still require the token.
    const origin = req.headers.origin;
    if (origin === 'null' || origin === 'file://') {
      res.setHeader('Access-Control-Allow-Origin', origin);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        });
        return res.end();
      }
    }
    const send = (data: unknown, status = 200) => {
      const json = encode(data);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(json);
    };
    try {
      const { pathname, searchParams } = new URL(req.url!, 'http://127.0.0.1');
      if (req.headers.authorization !== 'Bearer ' + token && searchParams.get('token') !== token)
        return send({ error: 'Unauthorized' }, 401);
      const method = req.method;
      const route = method + ' ' + pathname;
      if (route === 'GET /api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': connected\n\n');
        const unsubscribe = telemetry.subscribe(entry => {
          if (!res.write('event: ' + entry.type + '\ndata: ' + encode(entry) + '\n\n')) res.destroy();
        });
        res.once('close', unsubscribe);
        return;
      }
      if (route === 'POST /api/daemon/pause' || route === 'POST /api/daemon/resume') {
        const paused = pathname.endsWith('/pause');
        controls.setPaused(paused);
        return send({ paused });
      }
      const missing = () => send({ error: 'Not found' }, 404);
      if (route === 'GET /api/model') return send(status());
      if (route === 'PUT /api/model') {
        applyModel(dir, await body(req));
        login?.abort();
        login = undefined;
        failed = false;
        controls.reload?.();
        return send(status());
      }
      if (route === 'POST /api/auth/openai/start') {
        const { clientId, model } = await body(req, true);
        validateModel({ authMode: 'openai-oauth', backend: 'openai-responses',
          oauthClientId: clientId as string, model: model as string });
        login?.abort();
        const attempt = login = new AbortController();
        failed = false;
        try {
          const flow = await startLogin(dir, { clientId: clientId as string, model: model as string,
            signal: attempt.signal });
          void flow.done.then(() => controls.reload?.()).catch(() => {
            if (login === attempt) failed = true;
          }).finally(() => {
            if (login === attempt) login = undefined;
          });
          return send({ authorizeUrl: flow.authorizeUrl, state: flow.state });
        } catch {
          if (login === attempt) login = undefined;
          throw Error();
        }
      }
      if (route === 'POST /api/auth/openai/logout') {
        login?.abort();
        login = undefined;
        failed = false;
        const revoke = logout(dir);
        controls.reload?.();
        await revoke;
        return send(status());
      }
      if (route === 'GET /api/status') {
        const { paused, policy } = controls.refresh();
        const { provider } = controls;
        const mcp = Object.fromEntries(agents.map(agent => [agent, mcpConfig(dir, agent)]));
        const hooks = Object.fromEntries(agents.map(agent =>
          [agent, hooksConfig(dir, agent)]));
        return send({ running: true, paused, pid: process.pid, dataDir: dir, agents: AGENTS, hooks, mcp,
          projectCount: policy.count, provider: provider?.backend ?? null, model: provider?.model ?? null });
      }
      if (route === 'GET /api/projects') {
        const { ids } = controls.refresh().policy;
        return send(readConfig(dir).projects.map(({ name, paths, agents }, index) => {
          const id = ids[index];
          const visible = JSON.stringify(agents);
          const counts = store.query(`SELECT count(*) sessionCount,max(last_event_ms) lastActivityMs,
            (SELECT count(*) FROM injections i JOIN sessions s ON s.id=i.session_id
              WHERE i.project_id=? AND s.agent IN (SELECT value FROM json_each(?))) briefCount
            FROM sessions WHERE project_id=? AND agent IN (SELECT value FROM json_each(?))`)
            .get(id, visible, id, visible);
          return { id, index, name, paths, agents, docCount: listDocs(dir, id).length, ...counts };
        }));
      }
      const item = /^\/api\/projects\/(\d+)$/.exec(pathname);
      if (route === 'POST /api/projects' || (item && (method === 'PATCH' || method === 'DELETE'))) {
        const fields = method === 'DELETE' ? {} : await body(req);
        if (Object.keys(fields).some(k => !['name', 'paths', 'agents'].includes(k))) throw Error();
        const config = readConfig(dir);
        const projects = config.projects;
        const index = item ? Number(item[1]) : projects.length;
        if (item && !projects[index]) return missing();
        if (method === 'DELETE') projects.splice(index, 1);
        else {
          const entry = { ...projects[index], ...fields } as ProjectConfig;
          if (projects.some((p, i) => i !== index && p.name === entry.name)) throw Error();
          projects[index] = entry;
        }
        policy(config, []); // Resolve roots before replacing a working configuration.
        saveConfig(dir, config);
        const { ids } = controls.refresh().policy;
        return send({ ok: true, index, id: method === 'DELETE' ? undefined : ids[index] });
      }
      const project = /^\/api\/projects\/([a-f0-9]{64})\/(snapshot|doc)$/.exec(pathname);
      if (!project) return missing();
      const [, projectId, action] = project;
      const edit = method === 'POST' && action === 'doc' ? await body(req) : undefined;
      const access = controls.refresh().policy;
      if (!access.ids.includes(projectId)) return missing();
      if (method === 'GET' && action === 'snapshot') return send(snapshot(projectId, access.projectAgents(projectId)));
      if (!edit) return missing();
      const { path, content, expectedMtimeMs } = edit;
      if (typeof path !== 'string' || typeof content !== 'string') throw Error();
      if (expectedMtimeMs !== undefined) {
        if (expectedMtimeMs !== null && typeof expectedMtimeMs !== 'number') throw Error();
        if (docMtime(dir, projectId, path) !== expectedMtimeMs) return send({ error: 'Conflict' }, 409);
      }
      const change = updateDoc(store, projectId, path, content);
      if (change) {
        controls.edited(projectId);
        telemetry.publish({ type: 'briefs_invalidated', projectId, count: change.invalidated });
        telemetry.publish({ type: 'doc_updated', projectId, ...change });
      }
      send(change ?? { path, added: 0, deleted: 0, invalidated: 0 });
    } catch {
      if (!res.headersSent) send({ error: 'Invalid request' }, 400);
      else res.destroy();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    port = address.port;
    atomicWrite(file, JSON.stringify({ url: 'http://127.0.0.1:' + port, port, token, pid: process.pid }));
  } catch (error) {
    server.close();
    throw error;
  }
  return async () => {
    login?.abort();
    rmSync(file, { force: true });
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  };
}
