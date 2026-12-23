import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../dist/store/db.js';
import { writeDoc } from '../dist/store/docs.js';
import { sync, doctor } from '../dist/ingest/sync.js';
import { digest } from '../dist/ingest/digest.js';

function fixture(t, agent) {
  const dir = mkdtempSync(join(tmpdir(), 'unus-test-'));
  const hosts = Object.fromEntries(
    ['claude', 'codex', 'opencode', 'antigravity'].map((a) => [a, join(dir, a)]),
  );
  const root = hosts[agent];
  mkdirSync(root);
  const store = new Store(join(dir, 'data'));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const run = (opts = {}) => sync(store, { agents: [agent], hosts, ...opts })[agent];
  function json(name, ...rows) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, rows.map((r) => JSON.stringify(r) + '\n').join(''));
    return path;
  }
  function sql(name, ddl) {
    const db = new DatabaseSync(join(root, name));
    try {
      db.exec(ddl);
    } finally {
      db.close();
    }
  }
  function replay() {
    const before = store.stats();
    for (const full of [false, true]) {
      const result = run({ full });
      assert.equal(result.errors + result.updated + result.added, 0);
      assert.deepEqual(store.stats(), before);
    }
  }
  return { dir, root, hosts, store, run, json, sql, replay };
}

test('Claude mixed blocks, lanes, compact, bad lines, partial UTF-8, TurnView', (t) => {
  const { json, store, run, replay, dir } = fixture(t, 'claude');
  const name = 'projects/encoded/s.jsonl';
  const row = (uuid, role, content) => ({
    sessionId: 's',
    cwd: dir,
    uuid,
    message: { id: 'shared', role, content },
  });
  const read = { type: 'tool_use', name: 'Read', input: { file_path: join(dir, 'file.ts') } };
  const file = json(
    name,
    row('1', 'user', [
      { type: 'tool_result', content: 'x'.repeat(3000) },
      { type: 'text', text: 'goal password=sample' },
    ]),
    row('2', 'assistant', [read, read, { type: 'thinking', thinking: 'private' }]),
    { type: 'attachment', sessionId: 's', attachment: { type: 'hook_success' } },
    { type: 'attachment', sessionId: 's', attachment: { type: 'hook_additional_context' } },
    { ...row('3', 'user', 'hidden'), isMeta: true },
    row('4', 'assistant', '…'.repeat(8000)),
    { sessionId: 's', type: 'system', subtype: 'compact_boundary' },
  );
  appendFileSync(file, 'bad\n');
  json('projects/encoded/s/subagents/x/subagents/agent-child.jsonl', row('5', 'assistant', 'child'));
  const next = Buffer.from(JSON.stringify(row('6', 'user', '✓')) + '\n');
  appendFileSync(file, next.subarray(0, -5));
  assert.equal(run().badRows, 1);
  const s = store.query("SELECT * FROM sessions WHERE lane='main'").get();
  assert.equal(s.epoch, 1);
  const events = store.events({ session: s.id });
  assert.equal(events.filter((e) => e.origin === 'injected').length, 2);
  assert.equal(events.filter((e) => e.kind === 'user_input').length, 1);
  assert.equal(events[0].text.length, 2048);
  assert.ok(Buffer.byteLength(events.find((e) => e.kind === 'assistant_reply').text) <= 16384);
  assert.doesNotMatch(JSON.stringify(events), /sample|private|hidden/);
  assert.equal(store.query('SELECT count(*) n FROM file_touches').get().n, 2);
  const turns = digest(events);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].outcomes[0].length, 512);
  assert.deepEqual(turns[0].actions, ['read file.ts']);
  assert.equal(turns[0].eventIds.length, 5);
  assert.ok(
    events.filter((e) => e.visibility === 'index').every((e) => !turns[0].eventIds.includes(e.id)),
  );
  appendFileSync(file, next.subarray(-5));
  assert.equal(run().added, 1);
  assert.equal(store.stats().sessions, 2);
  replay();
  const path = join(store.dir, 'projects', s.project_id, 'index.md');
  assert.match(readFileSync(path, 'utf8'), /Project goals/);
  writeDoc(store.dir, s.project_id, 'index.md', 'updated');
  run();
  assert.equal(readFileSync(path, 'utf8'), 'updated');
  assert.throws(() => writeDoc(store.dir, s.project_id, '../x.md', ''));
});

test('Codex SQL authority, parent, legacy and in-flight items', (t) => {
  const { sql, json, store, run, replay } = fixture(t, 'codex');
  sql(
    'state_5.sqlite',
    "CREATE TABLE threads(id,cwd); INSERT INTO threads VALUES('s','\\\\?\\c:\\Demo'); CREATE TABLE thread_spawn_edges(child_thread_id,parent_thread_id); INSERT INTO thread_spawn_edges VALUES('s','p')",
  );
  sql(
    'thread_history_1.sqlite',
    'CREATE TABLE thread_items(thread_id,turn_id,item_id,item_json,rollout_ordinal,updated_at_ordinal);' +
      'INSERT INTO thread_items VALUES(\'s\',\'t\',\'i\',\'{"type":"userMessage","content":[{"type":"text","text":"hello"}]}\',1,1)',
  );
  json(
    'sessions/2026/rollout-demo.jsonl',
    { type: 'session_meta', payload: { id: 's' } },
    { type: 'turn_context', payload: { turn_id: 't' } },
    {
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
    },
    {
      type: 'event_msg',
      payload: { type: 'item_completed', item: { id: 'i', type: 'userMessage', content: 'stale' } },
    },
    {
      type: 'event_msg',
      payload: { type: 'item_completed', item: { id: 'a', type: 'agentMessage', text: 'ok' } },
    },
    { type: 'event_msg', payload: { type: 'task_complete' } },
  );
  assert.equal(run().added, 3);
  const s = store.query("SELECT * FROM sessions WHERE native_id='s'").get();
  assert.equal(s.cwd, 'C:/Demo');
  assert.ok(JSON.parse(s.meta_json).parentSessionId);
  const events = store.events({ session: s.id });
  assert.equal(events[0].refs.length, 2);
  assert.equal(events[0].text, 'hello');
  assert.equal(digest(events)[0].complete, true);
  replay();
  sql(
    'thread_history_1.sqlite',
    'UPDATE thread_items SET updated_at_ordinal=2,item_json=\'{"type":"userMessage","content":"edit"}\'',
  );
  assert.equal(run().updated, 1);
  assert.equal(store.events({ after: 3 })[0].rev, 2);
  replay();
});

test('Antigravity repeated DONE, transition, explicit user only, multi-root', (t) => {
  const { sql, json, run, replay, store } = fixture(t, 'antigravity');
  sql(
    'conversation_summaries.db',
    'CREATE TABLE conversation_summaries(conversation_id,workspace_uris,status,not_fully_idle);' +
      "INSERT INTO conversation_summaries VALUES('s','[\"file:///c%3A/A\",\"file:///D:/B\"]','IDLE',1)",
  );
  const name = 'brain/s/.system_generated/logs/transcript.jsonl';
  const step = (content, status = 'DONE') => ({
    type: 'PLANNER_RESPONSE',
    step_index: 3,
    status,
    content,
  });
  json(
    name,
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', step_index: 0, content: 'a' },
    { type: 'USER_INPUT', source: 'SYSTEM', step_index: 1, content: 'bad' },
    { type: 'SYSTEM_MESSAGE', step_index: 2, content: 'bad' },
    step('partial', 'RUNNING'),
  );
  run();
  json(name, step('one'), step('one'), step('two'));
  const result = run();
  assert.equal(result.updated, 1);
  assert.equal(result.added, 1);
  const s = store.query('SELECT * FROM sessions').get();
  assert.equal(s.activity, 'active');
  assert.deepEqual(JSON.parse(s.meta_json).workspaceRoots, ['C:/A', 'D:/B']);
  const events = store.events();
  assert.equal(events.find((e) => e.text === 'one').refs.length, 3);
  assert.deepEqual(digest(events)[0].outcomes, ['one', 'two']);
  assert.equal(digest(events)[0].intent.length, 1);
  replay();
});

test('OpenCode WAL, overlap and in-place edit, no event copies', (t) => {
  const { root, run, replay, store, hosts } = fixture(t, 'opencode');
  const db = new DatabaseSync(join(root, 'opencode.db'));
  try {
    db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE session(id,directory); INSERT INTO session VALUES('s','/example');" +
        "CREATE TABLE message(id,session_id,data); INSERT INTO message VALUES('m','s','{\"role\":\"user\"}');" +
        'CREATE TABLE part(id,message_id,session_id,time_updated,time_created,data);' +
        'INSERT INTO part VALUES(\'p\',\'m\',\'s\',10000,1,\'{"type":"text","text":"first"}\');' +
        'CREATE TABLE event(data); INSERT INTO event SELECT data FROM part',
    );
    const before = readdirSync(root);
    assert.equal(doctor(store.dir, hosts).find((a) => a.agent === 'opencode').health, 'ok');
    assert.equal(run().added, 1);
    replay();
    db.exec('UPDATE part SET time_updated=9500,data=\'{"type":"text","text":"second"}\'');
    assert.equal(run().updated, 1);
    assert.equal(store.events()[0].rev, 2);
    assert.equal(store.events()[0].text, 'second');
    assert.deepEqual(readdirSync(root), before);
  } finally {
    db.close();
  }
});

test('limit resumes inside a block list and identical UUID revisions remain stable', (t) => {
  const { run, json, store, replay, dir } = fixture(t, 'claude');
  const row = {
    uuid: 'x',
    sessionId: 'a',
    cwd: dir,
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
        { type: 'text', text: 'third' },
      ],
    },
  };
  json('projects/a.jsonl', row, { ...row, message: { role: 'assistant', content: 'revision' } });
  for (let i = 0; i < 4; i++) {
    const result = run({ limit: 1 });
    assert.equal(result.added + result.updated, 1);
  }
  assert.equal(store.stats().events, 3);
  assert.equal(store.stats().seq, 4);
  replay();
});

test('CLI doctor stays anonymous, multi-agent selection and filtered turns', (t) => {
  const { hosts, dir, json } = fixture(t, 'claude');
  json('projects/a.jsonl', {
    uuid: 'test',
    sessionId: 'hidden-session',
    version: '1.2.3',
    cwd: dir,
    message: { role: 'user', content: 'sample-only' },
  });
  const cli = (...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ['--no-warnings', 'dist/cli.js', ...args, '--data-dir', join(dir, 'cli')],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            CLAUDE_CONFIG_DIR: hosts.claude,
            CODEX_HOME: hosts.codex,
            ANTIGRAVITY_HOME: hosts.antigravity,
            XDG_DATA_HOME: dir,
          },
        },
      ),
    );
  const report = cli('doctor');
  assert.doesNotMatch(JSON.stringify(report), /hidden-session|sample-only|unus-test-/);
  assert.equal(report[0].versions.transcript, '1.2.3');
  const result = cli('ingest', '--agent', 'claude,codex');
  assert.equal(result.agents.claude.added, 1);
  assert.equal(result.agents.codex.missing, 1);
  assert.equal(Object.keys(result.agents).length, 2);
  const s = cli('inspect').sessions[0];
  assert.equal(cli('inspect', '--project', s.project_id, '--session', s.id, '--turns').turns.length, 1);
});

test('unknown schema degrades, healthy sources still ingest', (t) => {
  const { sql, json, run, store } = fixture(t, 'codex');
  sql('state_5.sqlite', 'CREATE TABLE other(id)');
  json(
    'sessions/rollout-legacy.jsonl',
    { type: 'session_meta', payload: { id: 's' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'hello' } },
  );
  const stats = run();
  assert.equal(stats.errors, 1);
  assert.equal(stats.missing, 1);
  assert.equal(store.stats().events, 1);
});

test('schema matches the finalized DDL and known delivery echoes stay out of turns', (t) => {
  const { store, dir, json, run } = fixture(t, 'claude');
  const ddl = readFileSync('docs/design/unified-data-model.md', 'utf8')
    .split('```sql')[1]
    .split('```')[0];
  const expected = new DatabaseSync(':memory:');
  try {
    expected.exec(ddl);
    const definitions = (db) =>
      db
        .prepare('SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name')
        .all()
        .map((row) => row.sql.replace(/\s+/g, ' '));
    assert.deepEqual(definitions(store.db), definitions(expected));
  } finally {
    expected.close();
  }
  assert.equal(store.query('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(store.query('PRAGMA journal_mode').get().journal_mode, 'wal');
  const name = 'projects/demo.jsonl';
  const row = { sessionId: 'demo', cwd: dir, uuid: 'a', message: { role: 'user', content: 'intent' } };
  json(name, row);
  run();
  const s = store.query('SELECT id,project_id FROM sessions').get();
  store
    .query("INSERT INTO injections VALUES('packet',?,?,0,'claimed','fixture','[]','sample',1,2,1)")
    .run(s.project_id, s.id);
  json(name, {
    ...row,
    uuid: 'b',
    message: { role: 'user', content: '<unus-note id="P1" fp="fixture"> sample </unus-note>' },
  });
  run();
  assert.equal(store.events()[1].origin, 'injected');
  assert.equal(digest(store.events()).length, 1);
});
