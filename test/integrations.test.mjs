import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, realpathSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { mcpConfig } from '../dist/hooks.js';
import { UnusPlugin, createUnusPlugin } from '../dist/entry/opencode-plugin.js';
import { Store } from '../dist/store/db.js';
import { policy, saveConfig } from '../dist/store/config.js';
import { writeDoc } from '../dist/store/docs.js';
import { redact } from '../dist/ingest/io.js';
import { Collector } from '../dist/ingest/collector.js';
import { requestIpc } from '../dist/platform/ipc.js';

test('Unus CLI help, data directory precedence and plugin exports', () => {
  const dir = join(tmpdir(), 'unus cli');
  const cli = (...args) => execFileSync(process.execPath, ['dist/cli.js', ...args], {
    encoding: 'utf8', env: { ...process.env, UNUS_DATA_DIR: dir },
  });
  assert.match(cli('--help'), /^unus project /);
  const config = (...args) => JSON.parse(cli('mcp-config', ...args)).mcpServers.unus.args;
  assert.ok(config().includes(dir));
  assert.ok(config('--data-dir', tmpdir()).includes(tmpdir()));
  assert.equal(UnusPlugin, createUnusPlugin);
});

const agents = ['claude', 'codex', 'antigravity', 'opencode', 'cursor'];
const doc = 'notes/decision–record.md';
function fixture(t, split = false) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'unus integrations ')));
  const dir = join(root, 'data'), cwd = join(root, 'repo'), outside = cwd + '-other';
  mkdirSync(cwd);
  mkdirSync(outside);
  const config = saveConfig(dir, { projects: [{ name: 'demo', paths: split ? [cwd, outside] : [cwd], agents }] });
  const access = policy(config, agents);
  const store = new Store(dir);
  const children = [];
  t.after(async () => {
    for (const proc of children) if (proc.exitCode === null && !proc.signalCode) {
      const exit = once(proc, 'exit');
      proc.kill();
      await exit;
    }
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  writeDoc(dir, access.ids[0], doc, 'Decision to use SQLite password=hiddenValue');
  writeDoc(dir, access.ids[0], 'OVERVIEW.md', 'Decision to use SQLite for project records.');
  for (const [i, agent] of agents.entries()) {
    const s = new Collector(store, agent, root, Infinity, false, undefined, access).session(agent,
      split && agent === 'opencode' ? outside : cwd);
    for (const n of [1, 2]) store.event({
      id: agent + n, sessionId: s.id, agent, projectId: s.projectId, worktreeId: s.worktreeId,
      turnId: null, kind: 'user_input', role: 'user', origin: 'human', visibility: 'digest',
      occurredAt: 10 * i + n, observedAt: 10 * i + n, files: [], meta: {}, refs: [],
      text: (n === 1 ? 'old' : 'SQLite ' + agent) + ' token=hiddenValue',
    });
  }
  const cli = (...args) => execFileSync(process.execPath, ['dist/cli.js', ...args, '--data-dir', dir],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function child(path, args, env = {}) {
    const proc = spawn(process.execPath, [path, ...args], {
      stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env },
    });
    children.push(proc);
    return proc;
  }
  return { dir, cwd, outside, cli, root, child };
}

test('redaction consumes escaped quotes through the closing delimiter', () => {
  assert.equal(redact(JSON.stringify({ password: 'prefix",leakedSuffix', ok: true }), Infinity),
    '{"password":[redacted],"ok":true}');
});

test('both store modes wait for SQLite locks', t => {
  const { dir } = fixture(t);
  for (const readOnly of [false, true]) {
    const store = new Store(dir, readOnly);
    try { assert.equal(store.query('PRAGMA busy_timeout').get().timeout, 2000); }
    finally { store.close(); }
  }
});

test('Electron MCP launches use argument arrays and an explicit Node environment', t => {
  Object.defineProperty(process.versions, 'electron', { value: 'test', configurable: true });
  t.after(() => { delete process.versions.electron; });
  const dir = join(tmpdir(), "user's workspace");
  for (const agent of agents) {
    const config = mcpConfig(dir, agent);
    if (agent === 'codex') {
      assert.match(config, /env = \{ ELECTRON_RUN_AS_NODE = "1" \}/);
      assert.equal(JSON.parse(config.split('\n')[2].slice(7))[2], dir);
    } else {
      const entry = (config.mcpServers ?? config.mcp).unus;
      assert.equal((entry.env ?? entry.environment).ELECTRON_RUN_AS_NODE, '1');
      assert.deepEqual((entry.args ?? entry.command.slice(1)).slice(1), ['--data-dir', dir, '--agent', agent]);
    }
  }
});

test('live MCP, mixed framing, redacted project queries and immediate revocation', { timeout: 20000 }, async t => {
  const { dir, cwd, outside, child } = fixture(t);
  const server = child('dist/entry/mcp.js', ['--data-dir', dir]);
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const line = async () => (await lines.next()).value;
  let id = 0;
  async function rpc(method, params, framed = false) {
    const body = JSON.stringify({ jsonrpc: '2.0', id: id++, method, params });
    let length;
    if (framed) {
      const bytes = Buffer.from(body);
      server.stdin.write('Content-Length: ' + bytes.length + '\r\n\r\n');
      const split = bytes.indexOf('–') + 1;
      server.stdin.write(bytes.subarray(0, split));
      server.stdin.write(bytes.subarray(split));
      // Append a line response so readline can delimit the header-framed body.
      server.stdin.write('{"jsonrpc":"2.0","method":"ping","id":"end"}\n');
      length = Number((await line()).split(': ')[1]);
      assert.equal(await line(), '');
    } else server.stdin.write(body + '\n');
    const raw = await line();
    assert.doesNotMatch(raw, /hiddenValue/);
    const bytes = Buffer.from(raw);
    if (framed) assert.equal(JSON.parse(bytes.subarray(length)).id, 'end');
    const response = JSON.parse(bytes.subarray(0, length));
    assert.equal(response.id, id - 1);
    assert.equal(response.jsonrpc, '2.0');
    return response;
  }
  const call = async (name, args, framed) =>
    (await rpc('tools/call', { name, arguments: { cwd, ...args } }, framed)).result;
  const data = result => JSON.parse(result.content[0].text);
  const init = await rpc('initialize', { protocolVersion: '2025-03-26' });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'unus');
  server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const names = (await rpc('tools/list')).result.tools.map(x => x.name);
  assert.deepEqual(names, ['list_project_docs', 'read_project_doc', 'search_project_history', 'list_recent_sessions']);
  assert.ok(data(await call(names[0])).some(d => d.path === doc));
  assert.match((await call(names[1], { path: doc }, true)).content[0].text, /Decision.*\[redacted\]/);
  assert.deepEqual(data(await call(names[2], { query: 'sqlite' })).map(e => e.agent), [...agents].reverse());
  assert.deepEqual(data(await call(names[2], { query: 'hiddenValue' })), []);
  const recent = data(await call(names[3], { limit: 1 }));
  assert.equal(recent.length, 1);
  assert.equal(recent[0].lastEventMs, 42);
  assert.match(recent[0].intent, /SQLite cursor.*redacted/);
  for (const [i, args] of [{}, { path: doc }, { query: 'sqlite' }, {}].entries())
    assert.match((await call(names[i], { ...args, cwd: outside })).content[0].text, /Access denied/);
  for (const path of ['../secret.md', 'C:/secret.md', 'notes/../OVERVIEW.md', 'x.txt'])
    assert.equal((await call(names[1], { path })).isError, true);
  assert.equal((await call(names[3], { limit: 0 })).isError, true);
  assert.equal((await rpc('unknown')).error.code, -32601);
  server.stdin.write('{\n');
  assert.equal(JSON.parse(await line()).error.code, -32700);
  saveConfig(dir, { projects: [{ name: 'demo', paths: [cwd], agents: ['claude'] }] });
  assert.deepEqual(data(await call(names[2], { query: 'sqlite' })).map(e => e.agent), ['claude']);
  assert.deepEqual(data(await call(names[3], { limit: 1 })).map(e => e.agent), ['claude']);
  saveConfig(dir, { projects: [] });
  assert.equal((await call(names[0])).isError, true);
  server.stdin.end();
});

test('removing a worktree hides its sessions and history', t => {
  const { dir, cwd, cli } = fixture(t, true);
  const search = () => JSON.parse(cli('query', '--cwd', cwd, '--search', 'SQLite'));
  assert.equal(search().length, agents.length);
  saveConfig(dir, { projects: [{ name: 'demo', paths: [cwd], agents }] });
  assert.deepEqual(search().map(e => e.agent), ['cursor', 'antigravity', 'codex', 'claude']);
});

test('CLI query and native OpenCode tools enforce worktree scope', async t => {
  const { dir, cwd, outside, cli } = fixture(t);
  const plugin = await createUnusPlugin({ directory: cwd, worktree: '/', dataDir: dir });
  const nested = await createUnusPlugin({ directory: cwd, worktree: outside, dataDir: dir });
  assert.match(await nested.tool.unus_list_docs.execute(), /OVERVIEW/);
  const fallback = await createUnusPlugin({ directory: '', worktree: cwd, dataDir: dir });
  assert.match(await fallback.tool.unus_list_docs.execute(), /OVERVIEW/);
  const tools = plugin.tool;
  assert.match(await tools.unus_list_docs.execute({}), /decision/);
  const body = await tools.unus_read_doc.execute({ path: doc });
  assert.match(body, /password=\[redacted\]/);
  assert.equal(cli('query', '--cwd', cwd, '--doc', doc), body);
  const history = await tools.unus_search_history.execute({ query: 'SQLite', limit: 2 });
  assert.equal(JSON.parse(history).length, 2);
  assert.doesNotMatch(history, /hiddenValue/);
  assert.equal(cli('query', '--cwd', cwd, '--search', 'SQLite', '--limit', '2'), history);
  assert.throws(() => cli('query', '--cwd', outside, '--doc', doc), /Access denied/);
  await assert.rejects(tools.unus_read_doc.execute({ path: '../secret.md' }));
  saveConfig(dir, { projects: [{ name: 'demo', paths: [cwd], agents: ['claude'] }] });
  await assert.rejects(tools.unus_list_docs.execute(), /Access denied/);
  const denied = await createUnusPlugin({ directory: outside, dataDir: dir });
  for (const [key, args] of Object.entries({
    unus_list_docs: {}, unus_read_doc: { path: doc }, unus_search_history: { query: 'SQLite' },
  })) await assert.rejects(denied.tool[key].execute({ cwd, ...args }), /Access denied/);
});

test('live OpenCode delivery, pause, offline and four agent CLI/status parity', { timeout: 30000 }, async t => {
  const { dir, cwd, cli, root, child } = fixture(t);
  const daemon = child('dist/cli.js', ['start', '--data-dir', dir, '--agent', 'opencode'],
    { XDG_DATA_HOME: join(root, 'host') });
  await once(daemon.stdout, 'data');
  const { token, url } = JSON.parse(readFileSync(join(dir, 'run', 'ui.json')));
  const api = async (path, method = 'GET') => {
    const res = await fetch(url + '/api/' + path, { method, headers: { Authorization: 'Bearer ' + token } });
    assert.ok(res.ok);
    return res.json();
  };
  const { hooks, mcp } = await api('status');
  assert.deepEqual(Object.keys(hooks), agents);
  assert.deepEqual(Object.keys(mcp), agents);
  for (const agent of agents) {
    assert.deepEqual(JSON.parse(cli('hooks-config', '--agent', agent)), hooks[agent]);
    const snippet = cli('mcp-config', '--agent', agent);
    if (agent === 'codex') {
      assert.match(snippet, /^\[mcp_servers.unus\]/);
      assert.equal(snippet, mcp.codex);
    } else assert.deepEqual(JSON.parse(snippet), mcp[agent]);
    assert.match(snippet, /mcp\.js/);
    assert.match(snippet, /--data-dir/);
  }
  const plugin = await (await import(hooks.opencode.plugin[0])).default({ directory: cwd });
  assert.match(await plugin.tool.unus_list_docs.execute(), /decision/);
  const claim = async sessionID => {
    const output = { system: ['existing'] };
    await plugin['experimental.chat.system.transform']({ sessionID }, output);
    assert.equal(output.system.shift(), 'existing');
    return output.system;
  };
  const transform = plugin['experimental.chat.system.transform'];
  for (const system of [['You are a title generator'], ['Generate a', 'short title']]) {
    const output = { system: [...system] };
    await transform({ sessionID: 'fresh' }, output);
    assert.deepEqual(output.system, system);
  }
  const invalid = { system: [] };
  await transform({ sessionId: 'fresh' }, invalid);
  await transform({ sessionID: 42 }, invalid);
  assert.deepEqual(invalid.system, []);
  assert.match((await claim('fresh'))[0], /<unus-note[\s\S]*SQLite/);
  assert.deepEqual(await claim('fresh'), []);
  await api('daemon/pause', 'POST');
  assert.deepEqual(await claim('paused'), []);
  const exit = once(daemon, 'exit');
  await requestIpc(dir, { op: 'stop' }, 1500);
  assert.equal((await exit)[0], 0);
  const start = Date.now();
  assert.deepEqual(await claim('offline'), []);
  assert.ok(Date.now() - start < 1000);
});
