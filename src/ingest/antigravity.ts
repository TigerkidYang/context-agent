import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { hashKey } from '../model/types.js';
import { normalizePath } from '../platform/paths.js';
import { index, reply, tool, user, type Collector, type Input } from './collector.js';
import { string } from './io.js';

export function transcriptPath(brain: string, id: string) {
  return join(brain, id, '.system_generated/logs/transcript.jsonl');
}

export function antigravity(c: Collector) {
  c.sql('conversation_summaries.db', (db) => {
    const cols = db
      .prepare('PRAGMA table_info(conversation_summaries)')
      .all()
      .map((r) => r.name);
    const fields = [
      'conversation_id',
      'workspace_uris',
      'status',
      ...['parent_conversation_id', 'not_fully_idle', 'killed'].filter((k) => cols.includes(k)),
    ];
    for (const r of db
      .prepare('SELECT ' + fields.join(',') + ' FROM conversation_summaries')
      .iterate()) {
      let roots: string[] = [];
      try {
        roots = JSON.parse(String(r.workspace_uris ?? '[]'))
          .filter(string)
          .map(normalizePath);
      } catch {
        c.stats.badRows++;
      }
      const status = string(r.status);
      c.session(
        String(r.conversation_id),
        roots[0],
        'main',
        {
          workspaceRoots: roots,
          parentSessionId: r.parent_conversation_id ? c.id(String(r.parent_conversation_id)) : undefined,
          activity: r.killed
            ? 'ended'
            : status.endsWith('RUNNING') || r.not_fully_idle
              ? 'active'
              : status.endsWith('IDLE')
                ? 'idle'
                : status.includes('ERROR')
                  ? 'error'
                  : 'unknown',
        },
        { status, notFullyIdle: !!r.not_fully_idle },
      );
    }
  });
  const brain = join(c.root, 'brain');
  if (!existsSync(brain)) {
    c.stats.missing++;
    return;
  }
  let entries;
  try {
    entries = readdirSync(brain, { withFileTypes: true });
  } catch {
    c.stats.errors++;
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || c.stopped) continue;
    const id = entry.name,
      path = transcriptPath(brain, id);
    if (c.changed && !c.changed.has(path)) continue;
    if (!existsSync(path) && !c.sessions.has(c.id(id))) continue;
    const s = c.session(id);
    if (!s) continue;
    let last = Number(c.store.cursor(hashKey(c.agent, normalizePath(path))).state?.last ?? -1);
    const scan = () =>
      c.json(path, (r, ref, state, offset) => {
        if (!Number.isInteger(r.step_index) || !string(r.type)) {
          c.stats.badRows++;
          return;
        }
        last = state.last = Math.max(state.last ?? -1, r.step_index);
        const key = [r.step_index, r.type],
          bucket = hashKey(key);
        const buckets = (state.buckets ??= {});
        const done = (buckets[bucket] ??= {});
        const fingerprint = hashKey(r.content, r.error, r.tool_calls, r.source);
        let slot = 0;
        if (r.status === 'DONE') {
          slot = done[fingerprint] ??= Object.keys(done).length ? offset : 0;
        } else if (Object.keys(done).length) return;
        let input: Input = index();
        if (r.type === 'USER_INPUT' && r.source === 'USER_EXPLICIT') {
          input = user(string(r.content));
        } else if (r.type === 'PLANNER_RESPONSE') {
          input = { ...reply(string(r.content)), meta: { complete: r.status === 'DONE' && !r.tool_calls?.length } };
          if (Array.isArray(r.tool_calls)) {
            const calls = r.tool_calls.map((t: any) => tool(s, t?.name, t?.args ?? {}));
            input.files = calls.flatMap((v: Input) => v.files ?? []);
            input.meta = { ...input.meta, tools: calls.map((v: Input) => v.meta?.tool).filter(Boolean) };
          }
        } else if (r.type === 'ERROR_MESSAGE')
          input = { kind: 'error', text: string(r.error) || string(r.content) };
        else if (r.type === 'GENERIC') input = { kind: 'status', visibility: 'index' };
        input.meta = { ...input.meta, status: string(r.status) };
        input.turnId = input.kind === 'user_input' ? String(r.step_index) : state.turn ?? null;
        const prior =
          r.status !== 'DONE' &&
          c.store
            .query("SELECT 1 FROM events WHERE id=? AND json_extract(meta_json,'$.status')='DONE'")
            .get(hashKey(s.id, key, slot));
        const event = c.emit(s, key, ref, r.created_at, input, slot, !!prior, [
          string(r.content), string(r.error),
        ]);
        if (event.origin === 'human') state.turn = event.turnId;
      });
    scan();
    // Live polling picks up late JSONL writes without blocking IPC.
    if (!c.changed && existsSync(join(c.root, 'conversations', id + '.db')) && !c.stopped) {
      let ahead = false;
      c.sql(join('conversations', id + '.db'), (db) => {
        ahead = Number(db.prepare('SELECT max(idx) n FROM steps').get()?.n) > last;
      });
      if (ahead) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
        scan();
      }
    }
  }
}
