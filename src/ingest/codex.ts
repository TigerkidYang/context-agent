import { join } from 'node:path';
import { hashKey, type Session, type SourceRef } from '../model/types.js';
import { boundary, index, reply, tool, touch, user, type Collector, type Input } from './collector.js';
import { body, parse, redact, string, walk, type Row } from './io.js';

function item(s: Session, b: Row): Input {
  const status = string(b.status);
  switch (b.type) {
    case 'message':
    case 'developerMessage':
      return { ...index(), text: body(b.content ?? b.text) };
    case 'userMessage':
      return user(body(b.content));
    case 'agentMessage':
      return { ...reply(string(b.text)), meta: { complete: b.phase === 'final_answer' } };
    case 'commandExecution':
      return {
        kind: 'command',
        role: 'assistant',
        origin: 'model',
        text: string(b.command),
        meta: { exitCode: typeof b.exitCode === 'number' ? b.exitCode : null, status },
      };
    case 'fileChange':
      return {
        kind: 'file_change',
        role: 'assistant',
        origin: 'model',
        meta: { status },
        files: Array.isArray(b.changes)
          ? b.changes.flatMap((f: Row) =>
              touch(
                s,
                f?.path,
                (f?.kind?.type ?? f?.kind) === 'delete' ? 'delete' : 'write',
                status === 'completed',
              ),
            )
          : [],
      };
    case 'mcpToolCall':
    case 'dynamicToolCall': {
      const call = tool(s, [b.server, b.tool].filter(Boolean).join('.'), parse(b.arguments) ?? {}, b.id);
      return { ...call, meta: { ...call.meta, status, error: !!b.error } };
    }
    case 'contextCompaction':
      return boundary('compact');
    default:
      return index();
  }
}

export function codex(c: Collector) {
  const parents = new Map<string, string>();
  c.sql('state_5.sqlite', (db) => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='thread_spawn_edges'").get()) {
      for (const p of db
        .prepare('SELECT child_thread_id,parent_thread_id FROM thread_spawn_edges')
        .iterate())
        parents.set(String(p.child_thread_id), c.id(String(p.parent_thread_id)));
    }
    const cols = db
      .prepare('PRAGMA table_info(threads)')
      .all()
      .map((r) => r.name);
    const git = ['git_branch', 'git_sha'].filter((k) => cols.includes(k));
    for (const t of db
      .prepare('SELECT ' + ['id', 'cwd', ...git].join(',') + ' FROM threads')
      .iterate()) {
      c.session(
        String(t.id),
        string(t.cwd),
        'main',
        { parentSessionId: parents.get(String(t.id)) },
        { branch: t.git_branch, commit: t.git_sha },
      );
    }
  });

  c.sql('thread_history_1.sqlite', (db, cursor) => {
    const cols = db
      .prepare('PRAGMA table_info(thread_items)')
      .all()
      .map((r) => r.name);
    db.prepare('SELECT thread_id,turn_id,item_id,item_json FROM thread_items LIMIT 0');
    const incremental = cols.includes('updated_at_ordinal') && cols.includes('rollout_ordinal');
    const positions = (cursor.positions ??= {});
    const threads = db.prepare('SELECT DISTINCT thread_id FROM thread_items');
    const fields = [
      'thread_id',
      'turn_id',
      'item_id',
      'item_json',
      'rollout_ordinal',
      'updated_at_ordinal',
      'created_at_ms',
      'started_at_ms',
    ].filter((k) => cols.includes(k));
    const query = db.prepare(
      'SELECT ' +
        fields.join(',') +
        ' FROM thread_items WHERE thread_id=?' +
        (incremental ? ' AND (rollout_ordinal>? OR updated_at_ordinal>?) ORDER BY rollout_ordinal' : ''),
    );
    for (const thread of threads.iterate()) {
      if (c.stopped) break;
      const native = String(thread.thread_id),
        s = c.session(native);
      if (!s) continue;
      const pos = (positions[hashKey(native)] ??= { ordinal: -1, updated: -1 });
      const params = incremental ? [native, pos.ordinal, pos.updated] : [native];
      const next = { ...pos };
      for (const r of query.iterate(...params)) {
        if (c.stopped) return;
        const b = parse(r.item_json);
        if (!b || !r.item_id) {
          c.stats.badRows++;
          continue;
        }
        const turn = string(r.turn_id),
          key = [turn, r.item_id];
        const ref = c.ref('thread_items', JSON.stringify([native, ...key]), String(r.item_json));
        c.emit(s, key, ref, r.created_at_ms ?? r.started_at_ms, { ...item(s, b), turnId: turn });
        if (incremental) {
          next.ordinal = Math.max(next.ordinal, Number(r.rollout_ordinal ?? -1));
          next.updated = Math.max(next.updated, Number(r.updated_at_ordinal ?? -1));
        }
      }
      Object.assign(pos, next);
    }
  });

  for (const path of walk(join(c.root, 'sessions'), /^rollout-.*\.jsonl$/, () => c.stats.errors++)) {
    if (c.stopped) break;
    // Legacy response_item and event_msg can mirror the same message without an item ID.
    const pending = new Map<string, () => void>();
    const lastMessage = new Map<string, string>();
    c.json(path, (r, ref, state, offset) => {
      if (pending.size >= c.remaining) return false;
      const p = parse(r.payload);
      if (!p) return;
      if (r.type === 'session_meta') {
        state.native = string(p.session_id) || string(p.id);
        if (state.native) c.session(state.native, p.cwd);
        return;
      }
      const native = string(p.thread_id) || state.native;
      if (!native) return;
      state.native = native;
      const s = c.session(native, p.cwd);
      if (!s) return;
      if (p.turn_id) state.turn = string(p.turn_id);
      const turn = state.turn ?? '';
      const send = (key: unknown, input: Input, source: SourceRef = ref, only = false) =>
        c.emit(s, [turn, key], source, r.timestamp, { ...input, turnId: turn }, 0, only);
      const signature = (input: Input) => hashKey(turn, input.kind, input.text);
      if (p.type === 'item_completed' && p.item) {
        const b = p.item,
          id = b.id ?? p.item_id;
        if (!id) return;
        const input = item(s, b);
        const mirror = lastMessage.get(hashKey(turn, input.kind));
        if (!pending.delete(signature(input)) && mirror) pending.delete(mirror);
        lastMessage.delete(hashKey(turn, input.kind));
        const old = c.store
          .query('SELECT refs_json FROM events WHERE id=?')
          .get(hashKey(s.id, [turn, id], 0));
        send(id, input, ref, String(old?.refs_json).includes('sqlite:thread_items:'));
        return;
      }
      const key = p.item_id ?? p.id ?? [ref.sourceId, offset];
      if (p.type === 'task_started' || p.type === 'task_complete')
        send(key, boundary(p.type === 'task_started' ? 'turn_start' : 'turn_end'));
      else if (r.type === 'compacted') send(key, boundary('compact'));
      else if (p.type === 'message' || p.type === 'user_message' || p.type === 'agent_message') {
        const role = p.role ?? (p.type === 'user_message' ? 'user' : 'assistant');
        const text = body(p.content ?? p.message);
        if (!['user', 'assistant'].includes(role)) {
          send(key, { ...index(), role: role === 'developer' ? 'developer' : 'system', text });
          return;
        }
        if (
          !text ||
          /^<(environment_context|turn_aborted|permissions instructions|collaboration_mode)>/i.test(text)
        )
          return;
        const input = role === 'user' ? user(text) : reply(text);
        if (role === 'assistant' && p.phase === 'final_answer') input.meta = { complete: true };
        const sig = signature(input);
        lastMessage.set(hashKey(turn, input.kind), sig);
        pending.set(sig, () => {
          const match = c.store
            .query(
              'SELECT id FROM events WHERE session_id=? AND turn_id=? AND kind=? AND text=? LIMIT 1',
            )
            .get(s.id, turn, input.kind, redact(text, 16384));
          if (!match) send(key, input, ref, true);
        });
      } else if (['function_call', 'custom_tool_call'].includes(p.type)) {
        send(p.call_id ?? key, tool(s, p.name, parse(p.arguments) ?? {}, p.call_id), ref, true);
      } else if (['function_call_output', 'custom_tool_call_output'].includes(p.type)) {
        send(['output', p.call_id ?? key], {
          kind: 'tool_result',
          role: 'tool',
          origin: 'tool',
          visibility: 'evidence',
          text: body(p.output),
          meta: { callId: string(p.call_id) },
        });
      }
    });
    for (const emit of pending.values()) emit();
  }
}
