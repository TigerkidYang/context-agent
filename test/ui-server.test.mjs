import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../dist/store/db.js';
import { requestIpc } from '../dist/platform/ipc.js';
import { lineDiff } from '../dist/agent/runner.js';

async function fixture(t, disabled = false) {
  const root = mkdtempSync(join(tmpdir(), 'ca-ui-'));
  const dir = join(root, 'data'), cwd = join(root, 'repo'), host = join(root, 'claude');
  const transcripts = join(host, 'projects');
  mkdirSync(transcripts, { recursive: true });
  mkdirSync(cwd);
  const file = join(dir, 'run', 'ui.json');
  const child = spawn(process.execPath, ['dist/cli.js', 'start', '--data-dir', dir,
    '--provider', 'mock', '--poll-ms', '40', '--agent', 'claude', ...(disabled ? ['--no-ui'] : ['--ui-port', '0'])], {
    env: { ...process.env, CLAUDE_CONFIG_DIR: host }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  const ipc = payload => requestIpc(dir, payload, 1500);
  t.after(async () => {
    const timer = setTimeout(() => child.kill(), 4000);
    try {
      if (child.exitCode === null) await ipc({ op: 'stop' });
      assert.equal((await exit)[0], 0);
      assert.equal(existsSync(file), false);
    } finally {
      clearTimeout(timer);
      rmSync(root, { force: true, recursive: true, maxRetries: 5 });
    }
  });
  await Promise.race([once(child.stdout, 'data'), exit.then(() => assert.fail('startup failed'))]);
  if (disabled) {
    assert.equal(existsSync(file), false);
    assert.equal((await ipc({ op: 'ping' })).ok, true);
    return;
  }
  const { url, port, pid, token } = JSON.parse(readFileSync(file));
  assert.equal(pid, child.pid);
  assert.equal(url, 'http://127.0.0.1:' + port);
  assert.match(token, /^[a-f0-9]{64}$/);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  const headers = { Authorization: 'Bearer ' + token };
  const api = async (path, method = 'GET', data, expected = 200) => {
    const res = await fetch(url + '/api/' + path, { method, headers, body: JSON.stringify(data) });
    assert.equal(res.status, expected, path);
    return res.json();
  };
  const stream = await fetch(url + '/api/stream?token=' + token, { signal: AbortSignal.timeout(15000) });
  assert.equal(stream.status, 200);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function event(type) {
    for (;;) {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        assert.ok(!done);
        buffer += value;
      }
      const frame = buffer.slice(0, buffer.indexOf('\n\n'));
      buffer = buffer.slice(frame.length + 2);
      if (frame.startsWith('event: ' + type + '\n')) return JSON.parse(frame.split('data: ')[1]);
    }
  }
  const project = { name: 'test', paths: [cwd], agents: ['claude'] };
  const claim = sessionId => ipc({ op: 'claim', agent: 'claude', cwd, sessionId });
  function turn(id) {
    for (const role of ['user', 'assistant']) {
      const message = role === 'user' ? { role, content: 'must use ' + id } :
        { role, content: 'done', stop_reason: 'end_turn' };
      appendFileSync(join(transcripts, 'test.jsonl'),
        JSON.stringify({ cwd, sessionId: 'source', uuid: id + role, message }) + '\n');
    }
  }
  return { api, event, url, token, dir, ipc, project, claim, turn };
}

test('--no-ui leaves IPC running without publishing credentials', t => fixture(t, true));

test('local discovery, auth on reads, writes and streams, safe status', async t => {
  const { api, url, token } = await fixture(t);
  for (const path of ['status', 'stream', 'projects?token=wrong'])
    assert.equal((await fetch(url + '/api/' + path)).status, 401);
  assert.equal((await fetch(url + '/api/daemon/pause', { method: 'POST' })).status, 401);
  assert.equal((await fetch(url + '/api/status?token=' + token)).status, 200);
  const status = await api('status');
  assert.equal(status.paused, false);
  assert.equal(status.provider, 'mock');
  assert.equal(status.model, 'mock');
  assert.ok(!JSON.stringify(status).includes(token));
  assert.deepEqual(Object.keys(status.hooks), ['claude', 'codex', 'antigravity']);
});

test('project changes persist and immediately change IPC policy', async t => {
  const { api, event, project, ipc, dir } = await fixture(t);
  const config = () => JSON.parse(readFileSync(join(dir, 'config.json'))).projects;
  const count = async () => (await ipc({ op: 'ping' })).projects;
  const { id } = await api('projects', 'POST', project);
  assert.equal((await event('config_updated')).projectCount, 1);
  assert.equal((await api('projects'))[0].id, id);
  assert.equal(await count(), 1);
  await api('projects', 'POST', { ...project, name: 'duplicate' }, 400);
  await api('projects/0', 'PATCH', { agents: ['invalid'] }, 400);
  assert.equal(config().length, 1);
  await api('projects/0', 'PATCH', { name: 'new', agents: [] });
  assert.equal(config()[0].name, 'new');
  assert.equal(await count(), 0);
  await api('projects/0', 'DELETE');
  assert.deepEqual(config(), []);
  await api('projects/' + id + '/snapshot', 'GET', undefined, 404);
});

test('manual writes, ready invalidation, cold claims and project snapshot', async t => {
  const { api, event, project, dir, claim } = await fixture(t);
  const { id } = await api('projects', 'POST', project);
  const base = 'projects/' + id;
  const edit = (path, content, status) => api(base + '/doc', 'POST', { path, content }, status);
  await edit('OVERVIEW.md', '# Summary\n- First');
  assert.equal((await event('doc_updated')).added, 2);
  assert.match((await claim('target')).body, /First/);
  assert.equal((await event('brief_claimed')).cold, true);
  const store = new Store(dir);
  try {
    store.query(`INSERT INTO injections SELECT 'r',project_id,session_id,epoch,'ready','fp','[]',
      'ready body',created_ms,expires_ms,NULL FROM injections`).run();
  } finally {
    store.close();
  }
  await edit('../escape.md', 'bad', 400);
  await edit('OVERVIEW.md/invalid.md', 'bad', 400);
  const before = await api(base + '/snapshot');
  assert.equal(before.stats.briefs, 2);
  assert.equal(before.briefs.find(b => b.id === 'r').state, 'ready');
  const change = await edit('OVERVIEW.md', '# Summary\n- Second');
  assert.deepEqual(change, { path: 'OVERVIEW.md', added: 1, deleted: 1, invalidated: 1 });
  assert.equal((await event('briefs_invalidated')).count, 1);
  assert.equal((await event('doc_updated')).deleted, 1);
  const { docs, briefs } = await api(base + '/snapshot');
  for (const path of ['OVERVIEW.md', '.cold-start.txt'])
    assert.match(docs.find(d => d.path === path).content, /Second/);
  assert.equal(briefs.find(b => b.id === 'r').state, 'invalidated');
  assert.ok(briefs.some(b => b.state === 'claimed' && b.agent === 'claude'));
});

test('pause keeps ingest and IPC live, resume restores hooks and curation', async t => {
  const { api, event, project, turn, claim } = await fixture(t);
  const { id } = await api('projects', 'POST', project);
  const base = 'projects/' + id;
  await api(base + '/doc', 'POST', { path: 'OVERVIEW.md', content: '- Shared contract' });
  await api('daemon/pause', 'POST');
  assert.equal((await event('daemon_state')).paused, true);
  assert.equal((await api('status')).paused, true);
  assert.ok(!(await claim('target')).body);
  await sleep(150);
  turn('paused');
  await event('turn_event');
  await sleep(1000);
  assert.equal((await api(base + '/snapshot')).spans.length, 0);
  await api('daemon/resume', 'POST');
  assert.equal((await event('daemon_state')).paused, false);
  assert.match((await claim('target')).body, /Shared contract/);
  turn('live');
  const done = await event('curate_done');
  assert.ok(done.written.includes('decisions.md'));
  assert.ok(done.changes.some(c => c.added > 0));
  const { turns, stats } = await api(base + '/snapshot');
  assert.equal(stats.curated, 1);
  assert.ok(turns.some(row => row.complete && row.intent.join('').includes('must use live')));
});

test('line counts handle repeated and reordered lines', () => {
  assert.deepEqual(lineDiff('a\nb\na\n', 'b\na\nb\n'), { added: 1, deleted: 1 });
});
