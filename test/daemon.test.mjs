import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../dist/store/db.js';
import { endpoint, requestIpc } from '../dist/platform/ipc.js';
import { digest } from '../dist/ingest/digest.js';
import { hashKey } from '../dist/model/types.js';

async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await sleep(60);
  }
  assert.fail('timed out: ' + check);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ca-'));
  const dir = join(root, 'data');
  const cwd = join(root, 'project');
  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: join(root, 'a'),
    CODEX_HOME: join(root, 'b'),
    XDG_DATA_HOME: join(root, 'c'),
    ANTIGRAVITY_HOME: join(root, 'd'),
  };
  const a = join(env.CLAUDE_CONFIG_DIR, 'projects');
  const b = join(env.CODEX_HOME, 'sessions');
  for (const path of [cwd, a, b]) mkdirSync(path, { recursive: true });
  const claude = (row) =>
    appendFileSync(join(a, 'a.jsonl'), JSON.stringify({ sessionId: 'a', cwd, ...row }) + '\n');
  const codex = (payload, type = 'response_item') =>
    appendFileSync(join(b, 'rollout-b.jsonl'), JSON.stringify({ type, payload }) + '\n');
  const args = ['--data-dir', dir];
  const ipc = (payload) => requestIpc(dir, payload, 500);
  const hook = () =>
    spawnSync(process.execPath, ['dist/entry/hook.js', ...args, '--agent', 'codex'], {
      env,
      input: JSON.stringify({ session_id: 'b', cwd, hook_event_name: 'UserPromptSubmit' }),
      encoding: 'utf8',
      timeout: 2000,
    });
  let child, store;
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const done = once(child, 'exit');
      await ipc({ op: 'stop' });
      const timer = setTimeout(() => child.kill(), 3000);
      const [code] = await done;
      clearTimeout(timer);
      assert.equal(code, 0);
    }
  }
  t.after(async () => {
    try {
      await stop();
    } finally {
      store?.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  async function start(mock = false) {
    codex({ id: 'b', cwd }, 'session_meta');
    codex({ type: 'user_message', message: '实现缓存', turn_id: 'B' }, 'event_msg');
    child = spawn(
      process.execPath,
      ['dist/cli.js', 'start', ...args, '--poll-ms', '60', ...(mock ? ['--provider', 'mock'] : [])],
      { env, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    await until(async () => (await ipc({ op: 'ping' }))?.projects);
    store = new Store(dir);
    return store;
  }
  return { dir, env, cwd, claude, codex, start, stop, hook, ipc };
}

function antigravity(t) {
  const f = fixture(t);
  const logs = join(f.env.ANTIGRAVITY_HOME, 'brain', 'g', '.system_generated', 'logs');
  const transcriptPath = join(logs, 'transcript.jsonl');
  let step = 0;
  function append(type, content) {
    mkdirSync(logs, { recursive: true });
    const row = {
      step_index: step++, type, content, status: 'DONE', created_at: new Date().toISOString(),
      source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'SYSTEM',
    };
    appendFileSync(transcriptPath, JSON.stringify(row) + '\n');
  }
  function invoke(hookEventName, body) {
    const start = performance.now();
    const result = spawnSync(process.execPath,
      ['dist/entry/hook.js', '--agent', 'antigravity', '--data-dir', f.dir], {
        env: f.env, encoding: 'utf8', timeout: 2000,
        input: JSON.stringify({
          conversationId: 'g', rootConversationId: 'parent', workspacePaths: [f.cwd],
          cwd: '', transcriptPath, hookEventName, invocationNum: 0, initialNumSteps: step,
        }),
      });
    const elapsed = performance.now() - start;
    assert.equal(result.status, 0, result.stderr);
    if (!body) {
      assert.equal(result.stdout.trim(), '{}');
      assert.ok(elapsed < 150, String(elapsed));
      return;
    }
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output, {
      injectSteps: [{ systemMessage: { systemMessage: body, metadata: { source: 'context-agent' } } }],
    });
    return output.injectSteps[0].systemMessage.systemMessage;
  }
  return { ...f, invoke, append };
}

test('Antigravity claims once and filters system, explicit user and unframed generic echoes', async (t) => {
  const { start, invoke, append } = antigravity(t);
  invoke('SessionStart');
  const store = await start(true);
  invoke('PreInvocation');
  const session = await until(() => store.query(
    "SELECT * FROM sessions WHERE agent='antigravity' AND native_id='g' AND activity='active'",
  ).get());
  assert.equal(session.project_id, store.query("SELECT project_id FROM sessions WHERE agent='codex'").get().project_id);
  for (const type of ['SYSTEM_MESSAGE', 'USER_INPUT', 'GENERIC']) {
    const content = '决定必须避免重复整理 ' + type;
    const fp = hashKey(content);
    const body = '[CA id=' + type + ' fp=' + fp + ']\n' + content + '\n[/CA]';
    store.query(
      "INSERT INTO injections SELECT ?,project_id,id,epoch,'ready',?,'[]',?,?,?,NULL FROM sessions WHERE id=?",
    ).run(type, fp, body, Date.now(), Date.now() + 60000, session.id);
    invoke('PostInvocation');
    const delivered = invoke(type === 'SYSTEM_MESSAGE' ? 'SessionStart' : 'PreInvocation', body);
    invoke('PreInvocation');
    append(type, type === 'GENERIC' ? content : delivered);
    await until(() => store.query("SELECT id FROM injections WHERE id=? AND state='echoed'").get(type));
  }
  const events = store.events({ session: session.id });
  assert.equal(events.length, 3);
  assert.ok(events.every((e) => e.origin === 'injected' && e.visibility === 'index' && !e.text));
  assert.deepEqual(digest(events), []);
  await sleep(2300);
  assert.equal(existsSync(join(store.dir, 'projects', session.project_id, 'decisions.md')), false);
});

test('Antigravity cold start prepares an existing decision without a transcript or new events', async (t) => {
  const { start, invoke, dir } = antigravity(t);
  const store = await start(true);
  const { project_id } = store.query("SELECT project_id FROM sessions WHERE agent='codex'").get();
  const fact = '决定统一使用 SQLite';
  writeFileSync(join(dir, 'projects', project_id, 'OVERVIEW.md'), '# 项目总览\n- ' + fact);
  invoke('SessionStart');
  const packet = await until(() => store.query(
    "SELECT body FROM injections JOIN sessions ON sessions.id=session_id WHERE agent='antigravity' AND state='ready'",
  ).get());
  assert.ok(packet.body.includes(fact));
  invoke('PreInvocation', packet.body);
  invoke('PreInvocation');
});

test('live Claude decision reaches active Antigravity once without a feedback loop', async (t) => {
  const { start, invoke, append, claude, dir } = antigravity(t);
  const store = await start(true);
  invoke('SessionStart');
  const fact = '决定必须统一使用 Redis 缓存';
  claude({ uuid: 'decision', message: { role: 'user', content: fact } });
  claude({ uuid: 'end', message: { role: 'assistant', content: 'ok', stop_reason: 'end_turn' } });
  const packet = await until(() => store.query(
    "SELECT i.* FROM injections i JOIN sessions s ON s.id=i.session_id WHERE s.agent='antigravity' AND i.state='ready'",
  ).get());
  const read = () => ['OVERVIEW.md', 'decisions.md'].map((name) =>
    readFileSync(join(dir, 'projects', packet.project_id, name), 'utf8'));
  const before = read();
  assert.ok(before.every((doc) => doc.includes(fact)));
  assert.ok(packet.body.includes(fact));
  const body = invoke('PreInvocation', packet.body);
  const state = () => store.query('SELECT state FROM injections WHERE id=?').get(packet.id).state;
  assert.equal(state(), 'claimed');
  const count = () => store.query('SELECT count(*) n FROM injections').get().n;
  const total = count();
  append('USER_INPUT', body);
  await until(() => state() === 'echoed');
  await sleep(2300);
  assert.equal(store.events({ session: packet.session_id })[0].origin, 'injected');
  assert.deepEqual(read(), before);
  assert.equal(count(), total);
  invoke('PreInvocation');
});

test('offline hook is silent and fast', (t) => {
  const { hook } = fixture(t);
  const start = performance.now();
  const result = hook();
  const elapsed = performance.now() - start;
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), '{}');
  assert.ok(elapsed < 150, String(elapsed));
});

test('authenticated single claim, expiry and both host echo forms', async (t) => {
  const { dir, ipc, start, claude, codex } = fixture(t);
  claude({ uuid: 'u', message: { role: 'user', content: 'test' } });
  const store = await start();
  if (process.platform !== 'win32') {
    for (const [name, mode] of [
      ['', 0o700],
      ['ipc.token', 0o600],
      ['daemon.sock', 0o600],
    ])
      assert.equal(statSync(join(dir, 'run', name)).mode & 0o777, mode);
  }
  const claim = { op: 'claim', agent: 'codex', sessionId: 'b', eventName: 'SessionStart' };
  const seed = (id, session, expires = Date.now() + 60000) => {
    const body = '[CA id=' + id + ' fp=fp-' + id + ']\nhello\n[/CA]';
    store
      .query(
        "INSERT INTO injections SELECT ?,project_id,id,epoch,'ready',?,'[]',?,?,?,NULL FROM sessions WHERE native_id=?",
      )
      .run(id, 'fp-' + id, body, Date.now(), expires, session);
    return body;
  };
  seed('expired', 'b', 1);
  assert.deepEqual(await ipc(claim), { body: '' });
  const body = seed('one', 'b');
  const socket = createConnection(endpoint(dir));
  let response = '';
  socket.on('data', (chunk) => (response += chunk));
  socket.write(JSON.stringify({ ...claim, token: 'wrong' }) + '\n');
  await once(socket, 'close');
  assert.equal(response, '');
  const replies = await Promise.all(Array.from({ length: 12 }, () => ipc(claim)));
  assert.deepEqual(
    replies.filter((r) => r.body),
    [{ body, id: 'one', fingerprint: 'fp-one' }],
  );
  const other = seed('two', 'a');
  await ipc({ ...claim, agent: 'claude', sessionId: 'a' });
  claude({ uuid: 'h', attachment: { type: 'hook_additional_context', content: [other] } });
  codex({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: body }] });
  await until(
    () => store.query("SELECT count(*) n FROM injections WHERE state='echoed'").get().n === 2,
  );
  const echoes = store.events().filter((e) => e.origin === 'injected');
  assert.equal(echoes.length, 2);
  assert.ok(echoes.every((e) => e.visibility === 'index'));
  assert.deepEqual(digest(echoes), []);
});

test('live Claude decision reaches Codex hook once and echo causes no new knowledge', async (t) => {
  const { dir, start, stop, hook, claude, codex, ipc } = fixture(t);
  const store = await start(true);
  const fact = '决定缓存必须统一使用 Redis';
  claude({ uuid: 'decision', message: { role: 'user', content: fact } });
  claude({ uuid: 'end', message: { role: 'assistant', content: 'ok', stop_reason: 'end_turn' } });
  const packet = await until(() =>
    store.query("SELECT * FROM injections WHERE state='ready'").get(),
  );
  const docs = ['OVERVIEW.md', 'decisions.md'].map((name) =>
    join(dir, 'projects', packet.project_id, name),
  );
  const read = () => docs.map((path) => readFileSync(path, 'utf8'));
  const before = read();
  assert.ok(before.every((s) => s.includes(fact)));
  assert.ok(packet.body.startsWith('[CA id=') && packet.body.includes(fact));
  const result = hook();
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: packet.body },
  });
  assert.equal((await ipc({ op: 'ping' })).claimed, 1);
  codex({
    type: 'message',
    role: 'developer',
    content: [{ type: 'input_text', text: packet.body }],
  });
  await until(() => store.query("SELECT id FROM injections WHERE state='echoed'").get());
  await sleep(2300);
  assert.equal(store.events().filter((e) => e.origin === 'injected').length, 1);
  assert.deepEqual(read(), before);
  assert.equal(store.query('SELECT count(*) n FROM injections').get().n, 1);
  await stop();
  assert.equal(existsSync(join(dir, 'run', 'daemon.pid')), false);
});

test('only changed sources sync, including WAL-only changes, and second start fails', async (t) => {
  const { dir, env, cwd, start, codex, ipc } = fixture(t);
  const path = join(env.CODEX_HOME, 'state_5.sqlite');
  const host = new DatabaseSync(path);
  try {
    host.exec('PRAGMA journal_mode=WAL; CREATE TABLE threads(id TEXT,cwd TEXT)');
    const store = await start();
    const ping = await ipc({ op: 'ping' });
    assert.equal(ping.mode, 'collect');
    const other = spawnSync(process.execPath, ['dist/cli.js', 'start', '--data-dir', dir], {
      env,
      timeout: 2000,
    });
    assert.equal(other.status, 1);
    assert.equal((await ipc({ op: 'ping' })).pid, ping.pid);
    const checked = () =>
      store.query('SELECT checked_ms FROM sources WHERE path=?').get(path).checked_ms;
    const initial = checked();
    codex({ type: 'user_message', message: 'second' }, 'event_msg');
    await until(() => store.events().length === 2);
    assert.equal(checked(), initial);
    host.prepare('INSERT INTO threads VALUES(?,?)').run('wal-only', cwd);
    await until(() => store.query("SELECT id FROM sessions WHERE native_id='wal-only'").get());
    assert.ok(checked() > initial);
  } finally {
    host.close();
  }
});

test('a silent IPC peer cannot hold a hook open', async (t) => {
  const { createServer } = await import('node:net');
  const { dir, env } = fixture(t);
  mkdirSync(join(dir, 'run'), { recursive: true });
  writeFileSync(join(dir, 'run', 'ipc.token'), 'stub');
  let connected = false;
  const server = createServer((socket) => {
    connected = true;
    socket.resume();
  });
  server.listen(endpoint(dir));
  await once(server, 'listening');
  try {
    const child = spawn(
      process.execPath,
      ['dist/entry/hook.js', '--data-dir', dir, '--agent', 'claude'],
      { env, timeout: 800 },
    );
    const done = once(child, 'exit');
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stdin.end(JSON.stringify({ session_id: 'a', hook_event_name: 'SessionStart' }));
    assert.equal((await done)[0], 0);
    assert.ok(connected);
    assert.equal(output.trim(), '{}');
  } finally {
    server.close();
  }
});

test('CLI prints absolute hook paths without installing and stops via authenticated IPC', async (t) => {
  const { promisify } = await import('node:util');
  const { execFile } = await import('node:child_process');
  const { dir, env, start } = fixture(t);
  async function cli(...args) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['dist/cli.js', ...args, '--data-dir', dir],
      { env, timeout: 5000 },
    );
    return JSON.parse(stdout);
  }
  for (const agent of ['claude', 'codex']) {
    const { hooks } = await cli('hooks-config', '--agent', agent);
    for (const name of ['SessionStart', 'UserPromptSubmit']) {
      const command = hooks[name][0].hooks[0].command;
      assert.ok(
        command.includes(process.execPath) &&
          command.includes(dir) &&
          command.includes('--agent ' + agent),
      );
    }
  }
  const config = await cli('hooks-config', '--agent', 'antigravity');
  const command = config['context-agent'].SessionStart[0].hooks[0].command;
  const rules = [{ hooks: [{ type: 'command', command, timeout: 5 }] }];
  assert.deepEqual(config, { 'context-agent': { SessionStart: rules, PreInvocation: rules } });
  for (const part of [process.execPath, resolve('dist/entry/hook.js'), '--agent antigravity', dir])
    assert.ok(command.includes(part));
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json')), false);
  assert.equal(existsSync(join(env.CODEX_HOME, 'hooks.json')), false);
  await start();
  assert.equal((await cli('status')).running, true);
  assert.equal((await cli('stop')).stopped, true);
  assert.equal((await cli('status')).running, false);
});
