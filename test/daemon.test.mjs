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
  const root = mkdtempSync(join(tmpdir(), 'unus-'));
  const dir = join(root, 'data');
  const cwd = join(root, 'project');
  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: join(root, 'a'),
    CODEX_HOME: join(root, 'b'),
    CURSOR_HOME: join(root, 'cursor'),
    CURSOR_GLOBAL_STORAGE: join(root, 'storage'),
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
      timeout: 10000,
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
  async function start(mock = false, configured = true, probe = false) {
    if (configured) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ projects: [
        { name: 'A', paths: [cwd], agents: ['claude', 'codex', 'antigravity', 'opencode', 'cursor'] },
      ] }));
    }
    codex({ id: 'b', cwd }, 'session_meta');
    codex({ type: 'user_message', message: 'Implement caching', turn_id: 'B' }, 'event_msg');
    child = spawn(
      process.execPath,
      probe ? ['--input-type=module', '--eval', `
        import { daemon } from './dist/daemon.js';
        import { appendFileSync, existsSync } from 'node:fs';
        import { setTimeout as sleep } from 'node:timers/promises';
        import { join } from 'node:path';
        const dir = process.argv[1];
        await daemon(dir, ['claude','codex'], 60, {
          generate: ${typeof probe === 'function' ? probe.toString() : `async function () {
            appendFileSync(join(dir, 'calls'), '1');
            return { text: '', toolCalls: [], latencyMs: 0 };
          }`}
        });
      `, dir] : ['dist/cli.js', 'start', ...args, '--poll-ms', '60', ...(mock ? ['--provider', 'mock'] : [])],
      { env, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    await until(async () => (await ipc({ op: 'ping' }))?.ok);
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
    if (body === true) return JSON.parse(result.stdout).injectSteps[0].systemMessage.systemMessage;
    if (!body) {
      assert.equal(result.stdout.trim(), '{}');
      assert.ok(elapsed < 300, String(elapsed));
      return;
    }
    const output = JSON.parse(result.stdout);
    assert.deepEqual(output, {
      injectSteps: [{ systemMessage: { systemMessage: body, metadata: { source: 'unus' } } }],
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
    const content = 'We must avoid duplicate curation of ' + type;
    const fp = hashKey(content);
    const body = '<unus-note id="' + type + '" fp="' + fp + '">\n' + content + '\n</unus-note>';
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
  const { start, invoke, dir, append } = antigravity(t);
  const store = await start(true);
  const { project_id } = store.query("SELECT project_id FROM sessions WHERE agent='codex'").get();
  const fact = 'We decided to standardize on SQLite';
  writeFileSync(join(dir, 'projects', project_id, 'OVERVIEW.md'), '# Project overview\n- ' + fact);
  const body = invoke('SessionStart', true);
  assert.ok(body.startsWith('<unus-note id="') && body.includes(fact));
  invoke('PreInvocation');
  append('SYSTEM_MESSAGE', body);
  await until(() => store.query("SELECT id FROM injections WHERE state='echoed'").get());
  assert.equal(store.query('SELECT count(*) n FROM injections').get().n, 1);
});

test('live Claude decision reaches active Antigravity once without a feedback loop', async (t) => {
  const { start, invoke, append, claude, dir } = antigravity(t);
  const store = await start(true);
  invoke('SessionStart');
  const fact = 'We must use Redis for caching throughout';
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
      ['unus.sock', 0o600],
    ])
      assert.equal(statSync(join(dir, 'run', name)).mode & 0o777, mode);
  }
  const claim = { op: 'claim', agent: 'codex', sessionId: 'b', eventName: 'SessionStart' };
  const seed = (id, session, expires = Date.now() + 60000) => {
    const body = '<unus-note id="' + id + '" fp="fp-' + id + '">\nhello\n</unus-note>';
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
  const fact = 'All caches must use Redis';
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
  assert.ok(packet.body.startsWith('<unus-note id="') && packet.body.includes(fact));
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
  const cursor = await cli('hooks-config', '--agent', 'cursor');
  assert.equal(cursor.version, 1);
  for (const name of ['sessionStart', 'beforeSubmitPrompt'])
    assert.match(cursor.hooks[name][0].command, /--agent cursor/);
  const mcp = await cli('mcp-config', '--agent', 'cursor');
  assert.deepEqual(mcp.mcpServers.unus.args.slice(1), ['--data-dir', dir, '--agent', 'cursor']);
  const config = await cli('hooks-config', '--agent', 'antigravity');
  const command = config['unus'].SessionStart[0].hooks[0].command;
  const rules = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
  assert.deepEqual(config, { 'unus': { SessionStart: rules, PreInvocation: rules } });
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

test('project CLI hot reloads opt-in, binds multiple roots and blocks unrelated activity', async t => {
  const { dir, cwd, env, start, ipc, claude } = fixture(t);
  function cli(...args) {
    const result = spawnSync(process.execPath, ['dist/cli.js', 'project', ...args, '--data-dir', dir],
      { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).projects;
  }
  const extra = cwd + '-worktree';
  const other = cwd + '-other';
  mkdirSync(extra);
  mkdirSync(other);
  const fact = 'We must preserve transactions';
  claude({ cwd: extra, uuid: 'a', message: { role: 'user', content: fact } });
  claude({ cwd: other, sessionId: 'other', uuid: 'other', message: { role: 'user', content: 'private' } });
  mkdirSync(env.ANTIGRAVITY_HOME, { recursive: true });
  const host = new DatabaseSync(join(env.ANTIGRAVITY_HOME, 'conversation_summaries.db'));
  host.exec('CREATE TABLE conversation_summaries(conversation_id TEXT,workspace_uris TEXT,status TEXT)');
  host.prepare('INSERT INTO conversation_summaries VALUES(?,?,?)').run('blocked', JSON.stringify([cwd]), 'RUNNING');
  host.close();
  const store = await start(true, false);
  const ping = () => ipc({ op: 'ping' });
  const claim = (agent, path, sessionId = 'fresh') =>
    ipc({ op: 'claim', agent, sessionId, cwd: path, eventName: 'SessionStart' });
  assert.equal((await ping()).configuredProjects, 0);
  assert.match((await ping()).hint, /project add/);
  assert.deepEqual(await claim('claude', cwd), { body: '' });
  assert.equal(store.query('SELECT count(*) n FROM sources').get().n, 0);
  assert.equal(store.stats().sessions, 0);
  const [entry] = cli('add', cwd, '--name', 'A', '--path', extra, '--agents', 'claude,codex');
  assert.equal(entry.paths.length, 2);
  assert.deepEqual(entry.agents, ['claude', 'codex']);
  assert.deepEqual(cli('add', extra, '--name', 'A'), [entry]);
  assert.deepEqual(cli('list'), [entry]);
  await until(() => store.stats().events === 2);
  assert.equal(store.stats().projects, 1);
  assert.equal(store.stats().sessions, 2);
  assert.equal(store.query("SELECT count(*) n FROM sources WHERE agent='antigravity'").get().n, 0);
  assert.deepEqual(store.events().map(e => e.agent).sort(), ['claude', 'codex']);
  const id = store.events()[0].projectId;
  await sleep(2300);
  const overview = join(dir, 'projects', id, 'OVERVIEW.md');
  assert.equal(existsSync(overview), false);
  writeFileSync(overview, fact);
  assert.deepEqual(await claim('antigravity', cwd), { body: '' });
  assert.deepEqual(await claim('claude', other, 'a'), { body: '' });
  assert.deepEqual(await claim('claude', other), { body: '' });
  assert.equal(store.stats().sessions, 2);
  assert.ok((await claim('claude', extra)).body.includes(fact));
  assert.deepEqual(cli('remove', extra), []);
  assert.deepEqual(await claim('codex', cwd), { body: '' });
  const removed = await ping();
  assert.equal(removed.configuredProjects, 0);
  assert.equal(removed.projects, 0);
  assert.equal(removed.claimed, 0);
  assert.equal(cli('add', cwd, '--name', 'A')[0].agents.length, 5);
  assert.deepEqual(cli('remove', 'A'), []);
});

test('new Claude session gets Codex overview on first concurrent claim and echoes once', async t => {
  const { cwd, start, ipc, codex, claude, dir } = fixture(t);
  const store = await start(true);
  const fact = 'We must standardize on SQLite';
  codex({ type: 'user_message', message: fact, turn_id: 'new' }, 'event_msg');
  codex({ type: 'task_complete', turn_id: 'new' }, 'event_msg');
  const project = store.events()[0].projectId;
  await until(() => existsSync(join(dir, 'projects', project, '.cold-start.txt')));
  const req = { op: 'claim', agent: 'claude', cwd, sessionId: 'a', eventName: 'SessionStart' };
  const replies = await Promise.all([ipc(req), ipc(req), ipc(req)]);
  const packets = replies.filter(r => r.body);
  assert.equal(packets.length, 1);
  const [{ body, id, fingerprint }] = packets;
  assert.ok(body.startsWith(`<unus-note id="${id}" fp="${fingerprint}" source="local-project-memory">`));
  assert.ok(body.includes(fact));
  assert.deepEqual(await ipc({ ...req, eventName: 'UserPromptSubmit' }), { body: '' });
  claude({ uuid: 'echo', attachment: { type: 'hook_additional_context', content: body } });
  await until(() => store.query("SELECT id FROM injections WHERE state='echoed' AND id=?").get(id));
});

test('policy respects Windows namespace, POSIX boundaries and nested agent restrictions', async () => {
  const { policy } = await import('../dist/store/config.js');
  const rules = policy({ projects: [
    { name: 'windows', paths: ['C:/unus-fixture/Repo'], agents: ['claude'] },
    { name: 'posix', paths: ['/Users/unus-fixture/repo'], agents: ['claude'] },
    { name: 'nested', paths: ['/Users/unus-fixture/repo/private'], agents: ['codex'] },
  ] }, ['claude', 'codex']);
  assert.ok(rules.match('claude', [String.raw`\\?\c:\UNUS-Fixture\REPO\src`]));
  assert.ok(rules.match('claude', ['file:///Users/unus-fixture/repo/src']));
  assert.equal(rules.match('claude', ['/Users/unus-fixture/repo-old']), undefined);
  assert.equal(rules.match('claude', ['/Users/unus-fixture/repo/../other']), undefined);
  assert.equal(rules.match('claude', ['/Users/unus-fixture/repo/private']), undefined);
  assert.ok(rules.match('codex', ['/other', '/Users/unus-fixture/repo/private']));
});

test('a doc write invalidates unclaimed briefs and the hook waits for the replacement', async t => {
  const { dir, start, claude, hook } = fixture(t);
  const store = await start(false, true, async function (req) {
    const ctx = JSON.parse(req.messages[0].content);
    const reply = (name, args) => ({ text: '', latencyMs: 1, toolCalls: [{ id: name, name, args }] });
    if (ctx.turn) return reply('write_doc', {
      path: 'OVERVIEW.md', content: ctx.overview ? 'Contract v2' : 'Contract v1',
    });
    if (ctx.overview === 'Contract v2') {
      appendFileSync(join(dir, 'warming'), '1');
      await sleep(1800);
    }
    return reply('save_brief', {
      target_session_id: ctx.sessionId, content: 'Current ' + ctx.overview, source_ref: 'OVERVIEW.md',
    });
  });
  function turn(id) {
    claude({ uuid: id, message: { role: 'user', content: id } });
    claude({ uuid: id + '-end', message: { role: 'assistant', content: 'ok', stop_reason: 'end_turn' } });
  }
  turn('first');
  const old = await until(() => store.query("SELECT * FROM injections WHERE state='ready'").get());
  assert.match(old.body, /Contract v1/);
  turn('second');
  await until(() => existsSync(join(dir, 'warming')));
  assert.equal(store.query('SELECT state FROM injections WHERE id=?').get(old.id).state, 'invalidated');
  const result = hook();
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
  assert.match(body, /Current Contract v2/);
  assert.doesNotMatch(body, /v1/);
  const startTime = performance.now();
  assert.equal(hook().stdout.trim(), '{}');
  assert.ok(performance.now() - startTime < 500);
});

test('claims during curation lead two brief workers with detailed changes', async t => {
  const { dir, cwd, start, claude, ipc } = fixture(t);
  const store = await start(false, true, async function (req) {
    const ctx = JSON.parse(req.messages[0].content);
    const reply = (...toolCalls) => ({ text: '', latencyMs: 1, toolCalls });
    const waitFor = async name => {
      while (!existsSync(join(dir, name)) && !req.signal.aborted) await sleep(10);
    };
    if (ctx.turn) {
      if (req.messages.length > 1) return reply();
      appendFileSync(join(dir, 'curating'), '1');
      await waitFor('resume');
      return reply(...['one.md', 'two.md'].map(path => ({
        id: path, name: 'write_doc', args: {
          path, content: 'background '.repeat(80) + 'end.\nMust preserve ordering. (source: session ' + 'f'.repeat(64) + ')',
        },
      })));
    }
    appendFileSync(join(dir, 'briefs'), JSON.stringify(ctx) + '\n');
    await waitFor('release');
    return reply({ id: 'save', name: 'save_brief', args: {
      target_session_id: ctx.sessionId, content: 'Preserve ordering.', source_ref: 'two.md',
    } });
  });
  const claim = sessionId => ipc({ op: 'claim', agent: 'codex', sessionId, cwd });
  await claim('other');
  claude({ uuid: 'new', message: { role: 'user', content: 'new decision' } });
  await until(() => store.events().some(e => e.text === 'new decision'));
  await sleep(1200);
  assert.equal(existsSync(join(dir, 'curating')), false);
  const started = Date.now();
  claude({ uuid: 'end', message: { role: 'assistant', content: 'ok', stop_reason: 'end_turn' } });
  await until(() => existsSync(join(dir, 'curating')));
  assert.ok(Date.now() - started < 1900);
  const priority = requestIpc(dir, { op: 'claim', agent: 'codex', sessionId: 'priority', cwd }, 5000);
  await until(() => store.query("SELECT id FROM sessions WHERE native_id='priority'").get());
  const id = name => store.query('SELECT id FROM sessions WHERE native_id=?').get(name).id;
  // Simulate a later ordinary event, which should rank below an in-flight claim.
  store.query('UPDATE sessions SET last_event_ms=? WHERE id=?').run(Date.now() + 1, id('other'));
  const file = join(dir, 'briefs');
  const calls = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse) : [];
  writeFileSync(join(dir, 'resume'), '');
  await until(() => calls().length >= 2);
  assert.deepEqual(calls().map(c => c.sessionId), [id('priority'), id('other')]);
  const { changed } = calls()[0];
  assert.deepEqual(changed.map(c => c.path), ['one.md', 'two.md']);
  for (const { excerpt } of changed) {
    assert.ok(excerpt.length > 800 && excerpt.length <= 1400);
    assert.match(excerpt, /Must preserve ordering\.$/);
    assert.doesNotMatch(excerpt, /[a-f0-9]{64}/);
  }
  writeFileSync(join(dir, 'release'), '');
  assert.match((await priority).body, /Preserve ordering/);
  await until(() => store.query("SELECT count(*) n FROM injections WHERE state='ready'").get().n === 2);
  assert.equal(calls().length, 3);
  assert.deepEqual(await claim('priority'), { body: '' });
});

test('initial scan and revoked queued work make zero model calls', async t => {
  const { dir, start, claude, ipc } = fixture(t);
  const calls = join(dir, 'calls');
  const send = uuid => claude({ uuid, message: { role: 'user', content: 'We must retain ' + uuid } });
  send('history');
  const store = await start(false, true, true);
  assert.equal(store.stats().events, 2);
  await sleep(2300);
  assert.equal(existsSync(calls), false);
  send('pending');
  await until(() => store.stats().events === 3);
  writeFileSync(join(dir, 'config.json'), '{"projects":[]}');
  await sleep(2300);
  assert.equal(existsSync(calls), false);
  assert.equal((await ipc({ op: 'ping' })).configuredProjects, 0);
});

test('Cursor sessionStart claims once, fails open and filters watched echoes', async t => {
  const { dir, cwd, start, env, stop } = fixture(t);
  const input = { conversation_id: 'cursor-chat', workspace_roots: [cwd], hook_event_name: 'sessionStart' };
  function invoke(payload) {
    const r = spawnSync(process.execPath, ['dist/entry/hook.js', '--agent', 'cursor', '--data-dir', dir],
      { env, encoding: 'utf8', input: JSON.stringify(payload), timeout: 3000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }
  assert.deepEqual(invoke(input), {});
  const store = await start(true);
  const { project_id } = store.query("SELECT project_id FROM sessions WHERE agent='codex'").get();
  writeFileSync(join(dir, 'projects', project_id, 'OVERVIEW.md'), '# Overview\n- Use SQLite for storage');
  assert.deepEqual(invoke({ ...input, hook_event_name: 'afterFileEdit' }), {});
  const result = invoke(input);
  assert.deepEqual(Object.keys(result), ['additional_context']);
  assert.match(result.additional_context, /Use SQLite for storage/);
  assert.deepEqual(invoke({ session_id: 'cursor-chat', cwd, hook_event_name: 'beforeSubmitPrompt' }), {});
  const folder = join(env.CURSOR_HOME, 'projects', 'test', 'agent-transcripts');
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, 'cursor-chat.jsonl'),
    JSON.stringify({ role: 'user', content: result.additional_context }) + '\n');
  await until(() => store.query("SELECT id FROM injections WHERE state='echoed'").get());
  assert.equal(store.events().find(e => e.agent === 'cursor').origin, 'injected');
  await stop();
  assert.deepEqual(invoke(input), {});
});

test('saved model wins over inherited provider and broken credentials leave collection running', async t => {
  const { env, dir, cwd, start, ipc, claude } = fixture(t);
  mkdirSync(dir);
  env.UNUS_LLM_PROVIDER = 'mock';
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    projects: [{ name: 'A', paths: [cwd], agents: ['claude', 'codex'] }],
    model: { authMode: 'openai-oauth', backend: 'openai-responses' },
  }));
  const store = await start(false, false);
  assert.equal((await ipc({ op: 'ping' })).mode, 'collect');
  writeFileSync(join(dir, 'secrets.json'), '{');
  claude({ uuid: 'live', message: { role: 'user', content: 'still watching' } });
  await until(() => store.events().some(e => e.text === 'still watching'));
  assert.equal((await ipc({ op: 'ping' })).mode, 'collect');
});

test('explicit provider overrides saved model at startup', async t => {
  const { dir, start, ipc } = fixture(t);
  mkdirSync(dir);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ projects: [],
    model: { authMode: 'openai-oauth', backend: 'openai-responses' } }));
  await start(true, false);
  assert.equal((await ipc({ op: 'ping' })).mode, 'inference');
});

test('Cursor watcher retries unchanged transcripts when composer roots arrive', async t => {
  const { env, cwd, start } = fixture(t);
  const folder = join(env.CURSOR_HOME, 'projects', 'unknown', 'agent-transcripts');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'late.jsonl'), '{"role":"user","content":"late prompt"}\n');
  const store = await start();
  assert.ok(!store.events().some(e => e.agent === 'cursor'));
  mkdirSync(env.CURSOR_GLOBAL_STORAGE);
  const db = new DatabaseSync(join(env.CURSOR_GLOBAL_STORAGE, 'state.vscdb'));
  db.exec('CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY,value TEXT)');
  db.prepare("INSERT INTO cursorDiskKV VALUES('composerData:late',?)")
    .run(JSON.stringify({ workspace_roots: [env.CURSOR_HOME, cwd] }));
  db.close();
  await until(() => store.events().some(e => e.text === 'late prompt'));
});
