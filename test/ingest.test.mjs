import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { policy } from '../dist/store/config.js';
import { Store } from '../dist/store/db.js';
import { writeDoc } from '../dist/store/docs.js';
import { sync, doctor } from '../dist/ingest/sync.js';
import { digest } from '../dist/ingest/digest.js';

function fixture(t, agent) {
  const dir = mkdtempSync(join(tmpdir(), 'unus-test-'));
  const hosts = Object.fromEntries(
    ['claude', 'codex', 'opencode', 'antigravity', 'cursor', 'cursorStorage'].map((a) => [a, join(dir, a)]),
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

test('Cursor flat and nested transcripts resume across blocks and suppress injected notes', t => {
  const { json, store, run, replay, dir } = fixture(t, 'cursor');
  const file = 'projects/demo/agent-transcripts/a/a.jsonl';
  json(file, { cwd: dir, role: 'user', message: { content: [
    { type: 'text', text: '<user_query>\nRead password=hidden\n</user_query>' },
  ] } }, { role: 'assistant', message: { content: [
    { type: 'text', text: 'Checking' },
    { type: 'tool_use', id: 'call', name: 'read_file', input: { file_path: 'src/index.ts' } },
  ] } });
  assert.equal(run({ limit: 2 }).added, 2);
  assert.equal(run().added, 1);
  json(file, { role: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'call', content: 'token=hidden' },
  ] } }, { role: 'assistant', content: 'Finished' });
  json('projects/demo/agent-transcripts/b.jsonl',
    { cwd: dir, role: 'user', content: '<unus-note>hidden</unus-note>' });
  assert.equal(run().added, 3);
  const events = store.events();
  assert.deepEqual(events.map(e => e.kind),
    ['user_input', 'assistant_reply', 'tool_call', 'tool_result', 'assistant_reply', 'system']);
  assert.equal(events[2].files[0].path, 'src/index.ts');
  assert.equal(events[3].meta.callId, 'call');
  assert.equal(events[5].origin, 'injected');
  assert.doesNotMatch(JSON.stringify(events), /hidden/);
  assert.equal(digest(events)[0].complete, true);
  assert.equal(store.query("SELECT count(*) n FROM sessions WHERE agent='cursor'").get().n, 2);
  replay();
});

test('Cursor snapshots a live WAL and pairs repeated messages across sources in either order', t => {
  const { hosts, store, dir, json, run, replay } = fixture(t, 'cursor');
  mkdirSync(hosts.cursorStorage);
  const file = 'projects/demo/agent-transcripts/thread.jsonl';
  const prompt = { role: 'user', content: 'Repeat', cwd: dir };
  json(file, prompt, prompt);
  assert.equal(run().added, 2);
  const path = join(hosts.cursorStorage, 'state.vscdb');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY, value BLOB)');
    const insert = (key, value) => db.prepare('INSERT OR REPLACE INTO cursorDiskKV VALUES(?,?)')
      .run(key, Buffer.from(JSON.stringify(value)));
    insert('composerData:thread', { workspacePath: dir });
    insert('bubbleId:thread:1', { type: 1, text: 'Repeat' });
    insert('bubbleId:thread:2', { type: 1, text: 'Repeat' });
    insert('bubbleId:thread:3', { type: 2, text: 'Answer' });
    db.exec('BEGIN IMMEDIATE');
    const before = readFileSync(path + '-wal');
    assert.equal(run().added, 1);
    assert.deepEqual(readFileSync(path + '-wal'), before);
    db.exec('COMMIT');
    json(file, { role: 'assistant', content: 'Answer' });
    assert.equal(run().added, 0);
    assert.deepEqual(store.events().map(e => e.refs.length), [2, 2, 2]);
    assert.equal(run().deduplicated, 0);
    replay();
    insert('bubbleId:thread:3', { type: 2, text: 'Updated' });
    assert.equal(run().updated, 1);
    insert('composerData:db-only', { cwd: dir });
    insert('bubbleId:db-only:a', { type: 1, text: 'Inspect' });
    insert('bubbleId:db-only:b', { type: 2, toolFormerData: {
      name: 'run_terminal_cmd', params: '{"command":"echo token=hidden"}', result: 'secret=hidden',
    } });
    assert.equal(run().added, 3);
    assert.deepEqual(store.events().slice(-3).map(e => e.kind), ['user_input', 'command', 'tool_result']);
    assert.doesNotMatch(JSON.stringify(store.events()), /hidden/);
    replay();
  } finally {
    db.close();
  }
});

test('Cursor requires verified projects and joins headers to standalone bubbles', t => {
  const { hosts, dir, json, run, store } = fixture(t, 'cursor');
  const cwd = join(dir, 'a-b', 'c');
  mkdirSync(cwd, { recursive: true });
  const access = policy({ projects: [{ name: 'allowed', paths: [cwd], agents: ['cursor'] }] }, ['cursor']);
  const slug = access.paths('cursor')[0].replace(/[^a-z0-9]+/gi, '-').replace(/^-/, '');
  json('projects/' + slug + '/agent-transcripts/chat.jsonl',
    { role: 'user', content: 'Question' });
  assert.equal(run({ policy: access }).added, 0);
  const collision = join(dir, 'a', 'b-c');
  json('projects/' + slug + '/agent-transcripts/collision.jsonl',
    { role: 'user', cwd: collision, content: 'outside' }, { role: 'user', content: 'still outside' });
  json('projects/' + slug + '/agent-transcripts/other.jsonl',
    { role: 'user', content: 'private' });
  mkdirSync(hosts.cursorStorage);
  const db = new DatabaseSync(join(hosts.cursorStorage, 'state.vscdb'));
  try {
    db.exec('CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY,value TEXT)');
    const put = (key, row) => db.prepare('INSERT INTO cursorDiskKV VALUES(?,?)').run(key, JSON.stringify(row));
    put('composerData:chat', { workspace_roots: [dir, cwd], fullConversationHeadersOnly: [{ bubbleId: 'a' }] });
    put('bubbleId:a', { type: 2, text: 'Answer' });
    put('composerData:old', { cwd, conversation: [{ type: 1, text: 'Older question' }] });
    put('composerData:outside', { cwd: dir });
    put('bubbleId:outside:x', { type: 1, text: 'private' });
  } finally {
    db.close();
  }
  assert.equal(run({ policy: access }).added, 3);
  const events = store.events();
  assert.ok(events.every(e => e.projectId === access.ids[0]));
  assert.deepEqual(events.map(e => e.text).sort(), ['Answer', 'Older question', 'Question']);
  const session = events.find(e => e.text === 'Question').sessionId;
  assert.deepEqual(store.events({ session }).map(e => e.text), ['Question', 'Answer']);
  assert.equal(run({ policy: access, full: true }).added, 0);
});

test('Cursor revises paired messages in place and never replays stale content', t => {
  const { hosts, dir, json, run, replay, store } = fixture(t, 'cursor');
  mkdirSync(hosts.cursorStorage);
  const db = new DatabaseSync(join(hosts.cursorStorage, 'state.vscdb'));
  db.exec('CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY,value TEXT)');
  const put = text => db.prepare("INSERT OR REPLACE INTO cursorDiskKV VALUES('bubbleId:chat:one',?)")
    .run(JSON.stringify({ type: 2, cwd: dir, text }));
  put('Part');
  assert.equal(run().added, 1);
  const id = store.events()[0].id;
  const row = content => ({ cwd: dir, role: 'assistant', content });
  const path = json('projects/demo/agent-transcripts/chat.jsonl', row('Partial answer'));
  assert.equal(run().updated, 1);
  replay();
  writeFileSync(path, JSON.stringify(row('Revised')) + '\n');
  assert.equal(run().updated, 1);
  assert.equal(store.events()[0].text, 'Revised');
  put('Another revision');
  db.close();
  assert.equal(run().updated, 1);
  replay();
  assert.deepEqual(store.events().map(e => [e.id, e.text, e.refs.length]), [[id, 'Another revision', 2]]);
});

test('Cursor strips split and multiple notes while retaining the surrounding prompt', t => {
  const { dir, json, run, store } = fixture(t, 'cursor');
  const file = 'projects/demo/agent-transcripts/chat.jsonl';
  json(file, { cwd: dir, role: 'user', content: 'start' });
  run();
  const { sessionId, projectId } = store.events()[0];
  store.query("INSERT INTO injections VALUES('note',?,?,0,'claimed','fixture','[]','sample',1,2,1)")
    .run(projectId, sessionId);
  json(file, { role: 'user', content: ['Before <unus-no', 'te id="note" fp="fixture">secret',
    '</unus-note>after<unus-note>private</unus-note>'].map(text => ({ type: 'text', text })) });
  run();
  assert.equal(store.query('SELECT state FROM injections').get().state, 'echoed');
  assert.deepEqual(store.events().map(e => e.text), ['start', 'Before after']);
});
