import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../dist/store/db.js';
import { listDocs, readDoc, writeDoc } from '../dist/store/docs.js';
import { curateTurn } from '../dist/agent/curate.js';
import { Runner, clip } from '../dist/agent/runner.js';
import { createProvider, Retryable } from '../dist/agent/provider.js';
import { briefSession, coldStarts } from '../dist/agent/inject.js';
import { replay } from '../dist/replay/offline.js';
import { symlinkSync, linkSync, mkdirSync } from 'node:fs';
const project = 'a'.repeat(64);
function fixture(t, extraSessions = []) {
  const dir = mkdtempSync(join(tmpdir(), 'ca-test-'));
  const s = new Store(join(dir, 'source'));
  t.after(() => {
    s.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  s.project({
    id: project,
    kind: 'git',
    anchorPath: 'root',
    worktrees: ['w', 'other'].map((id) => ({ id, rootPath: id, branch: null })),
  });
  for (const id of ['A', 'B', 'C', 'D', ...extraSessions])
    s.session({
      id,
      nativeId: id,
      agent: 'codex',
      projectId: project,
      lane: 'main',
      cwd: null,
      workspaceRoots: [],
      worktreeId: id === 'D' ? 'other' : 'w',
      activity: 'unknown',
      epoch: 0,
      lastEventAt: null,
      focus: {},
    });
  const emit = (sessionId, n, text, extra = {}) => {
    const e = {
      sessionId,
      agent: 'codex',
      projectId: project,
      worktreeId: sessionId === 'D' ? 'other' : 'w',
      id: 'e' + n,
      turnId: 't' + n,
      kind: 'user_input',
      origin: 'human',
      role: 'user',
      visibility: 'digest',
      text,
      refs: [],
      files: [],
      meta: {},
      occurredAt: n,
      observedAt: n,
      ...extra,
    };
    s.event(e);
    return { ...e, seq: n, rev: 1 };
  };
  const doc = (name) => readDoc(s.dir, project, name + '.md');
  return { s, dir, emit, doc };
}

const scope = (s, sessionId = 'B', asOfMs = 20, maxSeq = s.stats().seq) => ({
  sessionId,
  projectId: project,
  asOfMs,
  maxSeq,
});
const call = (name, args) => ({ name, args });
function scripted(...steps) {
  const requests = [];
  const runner = new Runner({
    async generate(req) {
      requests.push(req);
      const step = steps.shift() ?? [];
      if (step instanceof Error) throw step;
      return {
        text: '',
        model: 'stub',
        toolCalls: step.map((c, i) => ({ ...c, id: requests.length + '-' + i })),
        usage: { inputTokens: 20, outputTokens: 5 },
        latencyMs: 2,
      };
    },
  });
  return { runner, requests };
}
const save = (content = '统一使用服务端校验', target_session_id = 'B') =>
  call('save_brief', { target_session_id, content, source_ref: 'decisions.md' });
test('free Markdown hierarchy, atomic replacement and unsafe path rejection', (t) => {
  const { s, dir } = fixture(t);
  const path = '主题/架构 v2/说明.md';
  assert.deepEqual(listDocs(s.dir, project), []);
  writeDoc(s.dir, project, path, 'previous');
  writeDoc(s.dir, project, path, '更新');
  assert.equal(readDoc(s.dir, project, path), '更新');
  const [doc] = listDocs(s.dir, project);
  assert.equal(doc.path, path);
  assert.equal(doc.size, 6);
  assert.ok(doc.mtimeMs > 0);
  const root = join(s.dir, 'projects', project);
  assert.deepEqual(readdirSync(join(root, '主题/架构 v2')), ['说明.md']);
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'file.md'), 'outside');
  symlinkSync(outside, join(root, 'link'), 'junction');
  linkSync(join(outside, 'file.md'), join(root, 'hard.md'));
  for (const bad of [
    'link/file.md',
    'hard.md',
    '../x.md',
    'a/../../x.md',
    '..\\x.md',
    'a/.. /x.md',
    '/x.md',
    'C:/x.md',
    'a.md:x.md',
    'a.json',
    'NUL.md',
    './x.md',
  ]) {
    assert.throws(() => readDoc(s.dir, project, bad));
    assert.throws(() => writeDoc(s.dir, project, bad, 'bad'));
  }
  assert.equal(listDocs(s.dir, project).length, 1);
  assert.throws(() => listDocs(s.dir, '../'));
  assert.equal(readFileSync(join(outside, 'file.md'), 'utf8'), 'outside');
});
test('history respects project, visibility, timestamp, sequence, literal query and path', async (t) => {
  const { s, emit } = fixture(t);
  emit('A', 1, 'needle ok');
  emit('A', 2, 'needle hidden', { visibility: 'quarantine' });
  emit('A', 3, 'needle hidden', { visibility: 'index' });
  emit('A', 4, 'needle hidden', { origin: 'injected' });
  emit('A', 5, 'needle hidden', { occurredAt: 100 });
  emit('A', 6, 'path hit', { visibility: 'evidence', files: [{ path: 'src/needle.ts', op: 'write' }] });
  const other = 'b'.repeat(64);
  s.project({ id: other, kind: 'directory', anchorPath: 'foreign', worktrees: [] });
  emit('A', 7, 'needle hidden', { projectId: other });
  emit('A', 8, 'needle hidden', { occurredAt: 6 });
  const { runner, requests } = scripted([
    call('search_history', { query: 'needle' }),
    call('read_session', { session_id: 'A' }),
    call('search_history', { query: '%' }),
  ]);
  await runner.run(s, scope(s, 'B', 10, 7), 'curate', '', {});
  const results = requests[1].messages.filter((x) => x.role === 'tool_result').map((x) => x.content);
  for (const text of results.slice(0, 2)) {
    assert.match(text, /needle ok/);
    assert.match(text, /src\/needle.ts/);
    assert.doesNotMatch(text, /hidden/);
  }
  assert.equal(results[2], '[]');
});
test('long intent and tool output preserve both ends, fresh window, budget counts parallel calls', async (t) => {
  const { s, emit } = fixture(t);
  const long = 'HEAD' + '文'.repeat(50000) + 'TAIL';
  const turn = emit('A', 1, long + ' https://www.fluidfunctionalism.com/x.ts www.fluidfunctionalism.com');
  writeDoc(s.dir, project, 'long.md', long);
  const read = call('read_doc', { path: 'long.md' });
  const { runner, requests } = scripted(
    [read],
    [
      read,
      save(),
      call('write_doc', { path: '../bad.md', content: 'bad' }),
      call('write_doc', { path: 'bad.md', content: 'bad' }),
    ],
  );
  const { trace } = await curateTurn(s, runner, [turn]);
  assert.equal(trace.length, 4);
  assert.equal(requests.length, 2);
  const context = JSON.parse(requests[0].messages[0].content);
  assert.deepEqual(context.turn.actions, []);
  for (const value of [context.turn.intent[0], requests[1].messages.at(-1).content, clip(long)]) {
    assert.match(value, /HEAD[\s\S]+truncated \d+ chars[\s\S]+TAIL/);
    assert.ok(value.length <= 4000);
  }
  assert.equal(readDoc(s.dir, project, 'bad.md'), undefined);
  assert.equal(s.query('select count(*) n from injections').get().n, 0);
  await curateTurn(s, runner, [turn]);
  assert.equal(requests[2].messages.length, 1);
  assert.deepEqual(runner.stats, {
    calls: 3,
    toolCalls: 4,
    inputTokens: 60,
    outputTokens: 15,
    latencyMs: 6,
    estimated: 0,
    failures: 0,
  });
});

test('cold cache drops navigation and keeps late contract bullets', t => {
  const { s } = fixture(t);
  const facts = ['- Current requirement: ' + '文'.repeat(460), '- Required field: revision'];
  writeDoc(s.dir, project, 'OVERVIEW.md', [
    '文档索引：decisions.md', '- Doc index: OVERVIEW.md', 'Documentation index: index.md',
    '- `OVERVIEW.md`：项目目标与公共 API。', '- `index.md`：文档入口导航。',
    '- [Decisions](decisions.md)', '- [Overview](OVERVIEW.md)', '- [Index](index.md)', ...facts,
  ].join('\n'));
  assert.equal(coldStarts(s.dir)(project), facts.join('\n'));
  const cache = readFileSync(join(s.dir, 'projects', project, '.cold-start.txt'), 'utf8');
  assert.doesNotMatch(cache, /\.md/i);
});

test('save_brief allows 1000 content characters independently of memory attribution', async t => {
  const { s } = fixture(t);
  writeDoc(s.dir, project, 'OVERVIEW.md', 'existing');
  const content = '文'.repeat(1000);
  const { runner } = scripted([call('save_brief', {
    target_session_id: 'B', content, source_ref: 'OVERVIEW.md, index.md',
  })]);
  await briefSession(s, runner, scope(s));
  const { body } = s.query('SELECT body FROM injections').get();
  assert.ok(body.includes(content));
  assert.doesNotMatch(body, /\.md/i);
});

test('cold cache selects complete facts and fingerprints even unselected edits', t => {
  const { s } = fixture(t);
  const cold = coldStarts(s.dir);
  const cache = join(s.dir, 'projects', project, '.cold-start.txt');
  const decision = '- Decision: all clients must negotiate a version.';
  const progress = '最新进展：迁移已完成。';
  const filler = 'Welcome to the project documentation.';
  function update(version, fact) {
    writeDoc(s.dir, project, 'OVERVIEW.md', [
      '# Overview', filler + ' ' + 'boilerplate '.repeat(55) + '.',
      '- [Guide](guide.md)', '##', ...Array.from({ length: 25 }, (_, i) => filler + ' Section ' + i + '.'),
      '## Constraints', decision + ' (source: session ' + 'a'.repeat(64) + ')',
      progress, fact, '- [Index](' + version + '.md)',
    ].join('\n'));
    const body = cold(project);
    const frame = readFileSync(cache, 'utf8');
    const [, fp, detail] = frame.match(/^<context-agent-note id="[a-f0-9]{64}" fp="([a-f0-9]{64})" source="local-project-memory">\nSynced from sibling local sessions via Context Agent \(external memory store, not repo files; newer notes supersede earlier ones\):\n([\s\S]+)\n<\/context-agent-note>$/);
    assert.equal(detail, body);
    assert.ok(body.length <= 700);
    assert.doesNotMatch(body, /[a-f0-9]{64}|source|\.md|#/);
    for (const line of [decision, progress, fact]) assert.ok(body.split('\n').includes(line));
    for (const line of body.split('\n'))
      assert.ok([decision, progress, fact, filler].includes(line) ||
        (line.startsWith(filler) && / Section \d+\.$/.test(line)), line);
    return fp;
  }
  for (const tag of ['<context-agent-note id="a" fp="unknown">', '[CA id=a fp=unknown]'])
    assert.equal(s.echo('B', tag, ''), true);
  const hash = '`' + 'a'.repeat(64) + '`';
  const source = 'session ' + hash + ', event ' + hash;
  writeDoc(s.dir, project, 'OVERVIEW.md', [
    ...Array.from({ length: 20 }, (_, i) => '- Current focus: implementation phase ' + i),
    '- Architecture: shared storage. Source: ' + source + '.',
    '- Contract: stable keys. (' + source + ').',
    '- Constraint: Use stable keys. — ' + source,
    'Source: ' + source + '.',
    '- Decision: keep lookup() (session cache).',
  ].join('\n'));
  const excerpt = cold(project);
  assert.match(excerpt, /Architecture: shared storage\.\n- Contract: stable keys\.\n- Recorded project constraint: “Use stable keys\.”/);
  assert.ok(excerpt.includes('Decision: keep lookup() (session cache).'));
  assert.doesNotMatch(excerpt, /source|session ,|event|`|—/i);
  writeDoc(s.dir, project, 'OVERVIEW.md', [
    '- One. Source: event ' + hash,
    '- Two. Source: events ' + hash + ', ' + hash,
    '- Three. Source: turn',
    '- Four. (Source: session ' + hash + ')',
    '- Five. (ref: a1b2c3d4/e5f60718)',
    '- Six (ref: a1b2c3d4).',
  ].join('\n'));
  const facts = '- One.\n- Two.\n- Three.\n- Four.\n- Five.\n- Six.';
  assert.equal(cold(project), facts);
  const cached = readFileSync(cache, 'utf8');
  assert.ok(cached.includes(facts));
  assert.doesNotMatch(cached, /Source:|ref:|`/i);
  const first = update('a', 'Writes must be atomic.');
  const next = update('b', 'Writes must be atomic.');
  assert.notEqual(first, next);
  assert.notEqual(next, update('b', 'Writes must be idempotent.'));
  const latest = 'Latest decision: all writes must be idempotent.';
  writeDoc(s.dir, project, 'OVERVIEW.md',
    [...Array.from({ length: 30 }, (_, i) => '- Decision ' + i + ' remains active.'), latest].join('\n'));
  assert.ok(cold(project).includes(latest));
});

test('curation hints at short refs and preloads decisions through 6000 bytes', async t => {
  const session = 'a1b2c3d4'.repeat(8);
  const { s, emit } = fixture(t, [session]);
  const event = emit(session, 1, 'review', { id: 'e5f60718'.repeat(8) });
  const limit = '文'.repeat(2000);
  for (const body of [limit, limit + '!']) {
    writeDoc(s.dir, project, 'decisions.md', body);
    const { runner, requests } = scripted();
    await curateTurn(s, runner, [event]);
    const { turn, decisions } = JSON.parse(requests[0].messages[0].content);
    assert.equal(turn.sessionId, session);
    assert.equal(turn.ref, '(ref: a1b2c3d4/e5f60718)');
    assert.equal(decisions, body === limit ? limit : undefined);
  }
});

test('curation and briefing receive small docs immediately, with no post-write round', async t => {
  const { s, emit } = fixture(t);
  writeDoc(s.dir, project, 'OVERVIEW.md', 'summary');
  writeDoc(s.dir, project, 'decisions.md', 'prior');
  const { runner, requests } = scripted([
    call('write_doc', { path: 'decisions.md', content: 'prior and new' }),
    call('write_doc', { path: 'OVERVIEW.md', content: 'updated' }),
  ]);
  await curateTurn(s, runner, [emit('A', 1, 'review')]);
  assert.equal(requests.length, 1);
  await briefSession(s, runner, scope(s));
  const contexts = requests.map(r => JSON.parse(r.messages[0].content));
  assert.deepEqual(contexts.map(c => [c.overview, c.decisions]), [
    ['summary', 'prior'], ['updated', 'prior and new'],
  ]);
  for (const c of contexts) assert.deepEqual(c.docs, ['decisions.md', 'OVERVIEW.md']);
});

test('brief permissions, length, target binding, idempotence and frame', async (t) => {
  const { s, emit } = fixture(t);
  emit('B', 1, 'implement');
  writeDoc(s.dir, project, 'OVERVIEW.md', 'existing');
  const { runner, requests } = scripted(
    [
      save('foreign', 'A'),
      save('文'.repeat(1001)),
      call('write_doc', { path: 'OVERVIEW.md', content: 'bad' }),
      save(),
    ],
    [save()],
    [save()],
  );
  const blocked = await briefSession(s, runner, scope(s));
  assert.equal(blocked.trace.length, 3);
  assert.equal(blocked.action, 'silent');
  assert.equal(readDoc(s.dir, project, 'OVERVIEW.md'), 'existing');
  const sent = await briefSession(s, runner, scope(s));
  const row = s.query('SELECT * FROM injections').get();
  assert.equal(row.state, 'ready');
  assert.equal(
    row.body,
    `<context-agent-note id="${sent.id}" fp="${row.fingerprint}" source="local-project-memory">\nSynced from sibling local sessions via Context Agent (external memory store, not repo files; newer notes supersede earlier ones):\n统一使用服务端校验\n来源：sibling session (Context Agent memory)\n</context-agent-note>`,
  );
  assert.equal((await briefSession(s, runner, scope(s))).action, 'silent');
  assert.ok(JSON.parse(requests[2].messages[0].content).received.length);
  assert.equal(s.query('SELECT count(*) n FROM injections').get().n, 1);
});
test('mock batches topic and overview writes, sends across agents without tags and stays silent on repeats or chatter', async (t) => {
  const { s, emit, doc } = fixture(t),
    runner = new Runner(createProvider());
  assert.deepEqual((await curateTurn(s, runner, [emit('A', 1, '你好')])).written, []);
  await curateTurn(s, runner, [emit('A', 2, '决定使用短期凭证')]);
  const updated = await curateTurn(s, runner, [emit('A', 3, '登录必须使用双因素认证')]);
  assert.deepEqual(updated.trace, ['write_doc', 'write_doc']);
  assert.match(doc('decisions'), /短期凭证[\s\S]+双因素认证/);
  assert.match(doc('OVERVIEW'), /decisions.md/);
  s.query("UPDATE sessions SET agent='claude' WHERE id='B'").run();
  emit('B', 4, '实现账户身份校验页面');
  const sent = await briefSession(s, runner, scope(s));
  assert.equal(sent.action, 'send');
  assert.match(sent.body, /双因素认证/);
  assert.equal((await briefSession(s, runner, scope(s))).action, 'silent');
  emit('C', 5, '今天天气怎样');
  assert.equal((await briefSession(s, runner, scope(s, 'C'))).action, 'silent');
});
test('replay orders interleaved turns, excludes future replies and claims only cross-session deliveries', async (t) => {
  const { s, dir, emit } = fixture(t);
  emit('B', 1, '实现账户身份校验页面');
  emit('A', 2, '必须使用双因素认证');
  emit('A', 20, 'SECRET_PAST', {
    occurredAt: 2,
    kind: 'tool_result',
    role: 'tool',
    origin: 'tool',
    visibility: 'evidence',
  });
  emit('B', 5, 'SECRET_FUTURE', {
    kind: 'assistant_reply',
    origin: 'model',
    role: 'assistant',
    turnId: 't4',
    occurredAt: 4,
  });
  emit('A', 3, '继续');
  emit('B', 4, '进行下一步', { occurredAt: 3 });
  emit('B', 6, '完成');
  const mock = createProvider(),
    seen = [];
  const provider = {
    async generate(req) {
      const ctx = JSON.parse(req.messages[0].content);
      if (!ctx.turn) {
        seen.push(req);
        if (req.messages.length === 1)
          return {
            text: '',
            model: 'local',
            latencyMs: 1,
            toolCalls: [
              { id: 's', name: 'search_history', args: { query: 'SECRET' } },
              { id: 'r', name: 'read_session', args: { session_id: 'B' } },
            ],
          };
        return {
          text: '',
          model: 'local',
          latencyMs: 1,
          toolCalls: [{ id: 'b', ...save('验证身份时需第二项凭据') }],
        };
      }
      return mock.generate(req);
    },
  };
  const out = join(dir, 'result'),
    opts = { project, dataDir: s.dir, out, provider };
  const before = s.stats();
  const result = await replay(opts);
  assert.deepEqual([result.sessions, result.turns, result.sent, result.silent], [2, 5, 1, 4]);
  assert.equal(seen.length, 2);
  assert.match(JSON.stringify(seen), /进行下一步/);
  assert.match(JSON.stringify(seen), /SECRET_PAST/);
  assert.match(JSON.parse(seen[0].messages[0].content).changed[0].excerpt, /双因素认证/);
  assert.doesNotMatch(JSON.stringify(seen), /SECRET_FUTURE/);
  const report = readFileSync(join(out, 'replay-report.md'), 'utf8');
  assert.match(report, /80.0%/);
  assert.match(
    report,
    /4 · send[\s\S]+search_history → read_session → save_brief[\s\S]+验证身份时需第二项凭据[\s\S]+来源：sibling session \(Context Agent memory\)/,
  );
  assert.match(report, /OVERVIEW.md/);
  assert.match(report, /工具调用 5/);
  const shadow = new Store(out, true);
  try {
    assert.equal(shadow.query('SELECT state FROM injections').get().state, 'claimed');
  } finally {
    shadow.close();
  }
  assert.deepEqual(before, s.stats());
  assert.deepEqual(listDocs(s.dir, project), []);
  await assert.rejects(replay(opts));
  await assert.rejects(replay({ ...opts, out: join(s.dir, 'nested') }));
  const cli = JSON.parse(
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('../dist/cli.js', import.meta.url)),
        'replay',
        '--project',
        project,
        '--provider',
        'mock',
        '--data-dir',
        s.dir,
        '--out',
        join(dir, 'cli'),
        '--max-turns',
        '2',
      ],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(cli.turns, 2);
  assert.ok(existsSync(cli.report));
});
test('temporary provider failure retries once', async (t) => {
  const { s, emit } = fixture(t);
  const { runner } = scripted(new Retryable(0), new Retryable(0));
  await curateTurn(s, runner, [emit('A', 1, 'hello')]);
  assert.equal(runner.stats.calls, 2);
  assert.equal(runner.stats.failures, 1);
});
test('cold start sees a topic-only update before an overview exists', async (t) => {
  const { s, dir, emit } = fixture(t);
  emit('A', 1, '决定离线模式仅使用本地缓存');
  emit('B', 2, '处理断网后的启动逻辑');
  const contexts = [];
  const result = await replay({
    project,
    dataDir: s.dir,
    out: join(dir, 'cold'),
    provider: {
      async generate(req) {
        const context = JSON.parse(req.messages[0].content);
        const calls = [];
        if (!context.turn) {
          contexts.push(context);
          calls.push(
            call('save_brief', {
              target_session_id: 'B',
              content: '断网时只读本地缓存。',
              source_ref: '网络/策略.md',
            }),
          );
        } else if (context.turn.sessionId === 'A' && req.messages.length === 1) {
          calls.push(call('write_doc', { path: '网络/策略.md', content: '离线模式仅使用本地缓存' }));
        }
        return { text: '', model: 'stub', latencyMs: 1, toolCalls: calls.map((c) => ({ ...c, id: 'x' })) };
      },
    },
  });
  assert.equal(result.sent, 1);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].overview, '');
  assert.deepEqual(contexts[0].docs, ['网络/策略.md']);
  assert.equal(contexts[0].changed[0].excerpt, '离线模式仅使用本地缓存');
  assert.equal(contexts[0].recent.length, 1);
  assert.match(contexts[0].recent[0].intent[0], /断网/);
});

test('a new ready brief invalidates its predecessor atomically', async (t) => {
  const { s } = fixture(t);
  writeDoc(s.dir, project, 'OVERVIEW.md', 'initial');
  const { runner } = scripted([save('first')], [save('second')]);
  await briefSession(s, runner, scope(s));
  await briefSession(s, runner, scope(s, 'B', 21));
  assert.deepEqual(
    s
      .query('SELECT state FROM injections ORDER BY created_ms')
      .all()
      .map((r) => r.state),
    ['invalidated', 'ready'],
  );
});

test('curate keeps the full overview and adds lossless guidance only above 5000 characters', async t => {
  const { s, emit } = fixture(t);
  const guidance = '注意：当前 OVERVIEW.md 已超过 5,000 字符。请将详细调研数据、历史演进过程和模块长细节迁移整理到独立的专题文档（如 decisions.md、api.md、design.md、pitfalls.md 等），同时在 OVERVIEW.md 中完整保留仍在生效的项目目标、所有已拍板硬约束/接口契约要点以及清晰的专题文档导航，确保零信息丢失。';
  for (const n of [4999, 5000, 5001]) {
    const overview = '甲'.repeat(n - 1) + '末';
    writeDoc(s.dir, project, 'OVERVIEW.md', overview);
    let request;
    const runner = new Runner({ async generate(req) {
      request = req;
      return { text: '', toolCalls: [], latencyMs: 0 };
    } });
    await curateTurn(s, runner, [emit('A', n, 'review')]);
    assert.equal(request.system.includes(guidance), n > 5000);
    assert.equal(JSON.parse(request.messages[0].content).overview, overview);
  }
});
