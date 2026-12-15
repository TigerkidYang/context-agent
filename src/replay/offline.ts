import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { isAncestor, safeDir, rejectLink, defaultDir } from '../platform/paths.js';
import { Store, readEvents } from '../store/db.js';
import { listDocs } from '../store/docs.js';
import { digest } from '../ingest/digest.js';
import { snapshot } from '../ingest/io.js';
import type { UnifiedEvent, Project } from '../model/types.js';
import { Runner, human, readable, time } from '../agent/runner.js';
import { createProvider, type ModelProvider } from '../agent/provider.js';
import { curateTurn } from '../agent/curate.js';
import { briefSession } from '../agent/inject.js';

function schedule(events: UnifiedEvent[], limit: number) {
  const groups = new Map<string, UnifiedEvent[]>();
  for (const event of events) {
    if (!groups.has(event.sessionId)) groups.set(event.sessionId, []);
    groups.get(event.sessionId)!.push(event);
  }
  const turns = [...groups.values()]
    .flatMap((group) => {
      const lookup = new Map(group.map((e) => [e.id, e]));
      return digest(group).map((t) => {
        const batch = t.eventIds.map((id) => lookup.get(id)!);
        return { start: batch.find(human) ?? batch[0], end: batch.at(-1)!, batch };
      });
    })
    .sort((a, b) => time(a.start) - time(b.start) || a.start.seq - b.start.seq)
    .slice(0, limit);
  const starts = new Set(turns.map((t) => t.start.id));
  const ends = new Map(turns.map((t) => [t.end.id, t.batch]));
  const sessions = new Set(turns.map((t) => t.start.sessionId));
  // Standalone evidence can be searched even if digest produced no turn for it.
  const timeline = events.filter((e) => sessions.has(e.sessionId) && readable(e));
  while (timeline.length && !ends.has(timeline.at(-1)!.id)) timeline.pop();
  return { starts, ends, timeline };
}
export async function replay(options: {
  project: string;
  dataDir?: string;
  out?: string;
  maxTurns?: number;
  provider?: ModelProvider;
}) {
  const started = performance.now();
  const { project, provider = createProvider(), maxTurns = Number.MAX_SAFE_INTEGER } = options;
  if (!/^[a-f0-9]{64}$/.test(project) || !Number.isSafeInteger(maxTurns) || maxTurns < 1)
    throw Error('usage');
  const source = safeDir(options.dataDir ?? defaultDir);
  const out = safeDir(options.out ?? join(tmpdir(), 'context-replay-' + randomUUID()));
  if (
    isAncestor(source.toLowerCase(), out.toLowerCase()) ||
    isAncestor(out.toLowerCase(), source.toLowerCase()) ||
    (existsSync(out) && readdirSync(out).length)
  )
    throw Error('Replay needs an empty, separate output directory');
  const path = join(source, 'state.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) rejectLink(path + suffix);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const { info, trees, events } = snapshot(out, path, (db) => {
    const info = db.prepare('SELECT kind,anchor_path FROM projects WHERE id=?').get(project);
    if (!info) throw Error('Unknown project');
    const trees = db.prepare('SELECT id,root_path FROM worktrees WHERE project_id=?').all(project);
    return { info, trees, events: readEvents(db, { project }) };
  });
  events.sort((a, b) => time(a) - time(b) || a.seq - b.seq);
  const { starts, ends, timeline } = schedule(events, maxTurns);
  const store = new Store(out),
    runner = new Runner(provider);
  const sessions = new Set<string>(),
    details: string[] = [];
  let sent = 0;
  try {
    const base: Project = {
      id: project,
      kind: info.kind as Project['kind'],
      anchorPath: String(info.anchor_path),
      worktrees: [],
    };
    store.project(base);
    const turnIndex = new Map<string, number>();
    const updates = new Map<string, { author: string; version: number }>();
    const checked = new Map<string, number>();
    let version = 0;
    const seenTrees = new Set<string>();
    // Only the scheduler sees the timeline. The agent reads the sandbox prefix.
    for (const e of timeline) {
      const now = time(e),
        session = e.sessionId;
      if (e.worktreeId && !seenTrees.has(e.worktreeId)) {
        const tree = trees.find((t) => t.id === e.worktreeId)!;
        store.project({
          ...base,
          worktrees: [{ id: e.worktreeId, rootPath: String(tree.root_path), branch: null }],
        });
        seenTrees.add(e.worktreeId);
      }
      if (!sessions.has(session)) {
        store.session({
          id: session,
          nativeId: session,
          agent: e.agent,
          projectId: project,
          worktreeId: e.worktreeId,
          cwd: null,
          workspaceRoots: [],
          lane: 'main',
          activity: 'active',
          lastEventAt: null,
          epoch: 0,
          focus: { files: [], topics: [], intent: '', updatedAt: now },
        });
        sessions.add(session);
      }
      const opening = starts.has(e.id);
      store
        .query('UPDATE sessions SET worktree_id=? WHERE id=? AND worktree_id IS NOT ?')
        .run(e.worktreeId, session, e.worktreeId);
      const append = () => store.event({ ...e, observedAt: now });
      // Only the incoming user message may inform the pre-turn decision.
      if (!opening || human(e)) append();
      if (opening) {
        const changed = [...updates]
          .filter(([, u]) => u.author !== session && u.version > (checked.get(session) ?? 0))
          .sort(([, a], [, b]) => b.version - a.version)
          .map(([path]) => path);
        const first = !checked.has(session);
        checked.set(session, version);
        const scope = { projectId: project, sessionId: session, asOfMs: now, maxSeq: store.stats().seq };
        const result =
          updates.size && (first || changed.length)
            ? await briefSession(store, runner, scope, changed)
            : undefined;
        if (result?.id) {
          sent++;
          store.query("UPDATE injections SET state='claimed',claimed_ms=? WHERE id=?").run(now, result.id);
        }
        turnIndex.set(e.id, details.length);
        details.push(
          [
            '### ' +
              (details.length + 1) +
              ' · ' +
              (result?.action ?? 'silent') +
              ' · ' +
              new Date(now).toISOString(),
            e.agent + ' · Session ' + session,
            '简报工具 ' + (result?.trace.join(' → ') || (result ? '无' : '无跨会话更新')),
            ...(result?.body ? ['    ' + result.body.replaceAll('\n', '\n    ')] : []),
          ].join('\n\n'),
        );
        if (!human(e)) append();
      }
      const batch = ends.get(e.id);
      if (batch) {
        // Source sequence numbers reflect ingestion order. The sandbox has its own cursor.
        const { trace, written } = await curateTurn(store, runner, batch, { maxSeq: store.stats().seq });
        for (const path of written) updates.set(path, { author: session, version: ++version });
        const i = turnIndex.get(batch.find(human)?.id ?? batch[0].id)!;
        details[i] += '\n\n消化工具 ' + (trace.join(' → ') || '无');
      }
    }
    const docs = listDocs(out, project);
    const turns = details.length,
      silent = turns - sent,
      stats = runner.stats;
    const elapsedMs = Math.round(performance.now() - started);
    const report = [
      '# Context Agent 离线回放',
      '项目 ' + project,
      `会话数 ${sessions.size} · 回合数 ${turns} · 注入 ${sent} · 沉默 ${silent} · 沉默率 ${(turns ? (100 * silent) / turns : 0).toFixed(1)}%`,
      `模型调用 ${stats.calls} · 工具调用 ${stats.toolCalls} · 失败 ${stats.failures} · 输入 Token ${stats.inputTokens} · 输出 Token ${stats.outputTokens}（其中 ${stats.estimated} 次按字节估算）`,
      `推理耗时 ${Math.round(stats.latencyMs)} ms · 总耗时 ${elapsedMs} ms`,
      '## 最终文档',
      docs
        .map(
          (d) =>
            `- [${d.path}](projects/${project}/${d.path.split('/').map(encodeURIComponent).join('/')}) · ${d.size} B`,
        )
        .join('\n') || '无',
      '## 逐轮影子交付',
      ...details,
      '',
    ].join('\n\n');
    writeFileSync(join(out, 'replay-report.md'), report, { flag: 'wx', mode: 0o600 });
    return {
      out,
      sessions: sessions.size,
      turns,
      sent,
      silent,
      docs: docs.map((d) => d.path),
      stats,
      elapsedMs,
    };
  } finally {
    store.close();
  }
}
