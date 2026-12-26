import { basename, join, relative, sep } from 'node:path';
import { existsSync } from 'node:fs';
import { walk, parse, string, body, redact, type Row } from './io.js';
import { user, reply, tool, index, type Collector, type Input } from './collector.js';
import type { Session, SourceRef } from '../model/types.js';

export function* transcripts(root: string) {
  const projects = join(root, 'projects');
  for (const path of walk(projects, /\.jsonl$/)) {
    const parts = relative(projects, path).split(sep);
    if (parts[1] === 'agent-transcripts' &&
        (parts.length === 3 || (parts.length === 4 && parts[3] === parts[2] + '.jsonl')))
      yield path;
  }
}

function workspace(row: Row) {
  const path = row.cwd || row.workspacePath || row.workspaceRoot || row.workspace_roots?.[0] ||
    row.workspaceRoots?.[0] || row.workspace?.folders?.[0]?.uri || row.workspace?.uri || row.workspace?.path || row.workspace;
  return string(path?.fsPath || path?.path || path);
}

function inputs(s: Session, row: Row) {
  const msg = parse(row.message) ?? row;
  const role = msg.role ?? row.role ?? row.type;
  const blocks = Array.isArray(msg.content) ? [...msg.content] : [msg];
  if (msg.toolFormerData) blocks.push(msg.toolFormerData);
  if (Array.isArray(msg.tool_calls)) blocks.push(...msg.tool_calls);
  const result: Input[] = [];
  for (const b of blocks) {
    if (!b) continue;
    const text = body(b.text ?? b.content ?? b.message ?? b);
    const call = b.function ?? b;
    const id = redact(string(b.toolCallId ?? b.tool_call_id ?? b.tool_use_id ?? b.id), 256);
    const output = b.type === 'tool_result' || role === 'tool';
    if (!output && (call.name || call.toolName)) {
      const args = parse(call.input ?? call.arguments ?? call.params ?? call.rawArgs);
      const input = tool(s, redact(string(call.name ?? call.toolName), 256), args, id);
      for (const f of input.files ?? []) f.path = redact(f.path, 2048);
      result.push(input);
    } else if (!output && text) {
      if (role === 'user' || role === 1)
        result.push(user(text.replace(/^\s*<user_query>([\s\S]*)<\/user_query>\s*$/, '$1').trim()));
      else if (role === 'assistant' || role === 2) result.push(reply(text.trim()));
      else result.push({ ...index(), text });
    }
    if (output || b.result != null) {
      const value = b.result ?? b.output ?? text;
      result.push({ kind: 'tool_result', role: 'tool', origin: 'tool', visibility: 'evidence',
        text: body(value) || JSON.stringify(value), meta: { callId: id, error: !!b.is_error } });
    }
  }
  const last = result.at(-1);
  if (last?.kind === 'assistant_reply') last.meta = { complete: true };
  return result;
}

export function cursor(c: Collector, storage = c.root) {
  // Cursor transcripts often omit bubble IDs. Pair equal messages one-for-one
  // across sources, retaining separate occurrences of repeated prompts.
  const known = new Map<string, string>();
  const matches = new Map<string, Map<string, string[]>>();
  function emit(s: Session, row: Row, ref: SourceRef, state: Row) {
    const sql = ref.locator.startsWith('sqlite:');
    const key = s.id + ':' + sql;
    let pending = matches.get(key);
    if (!pending) {
      pending = new Map();
      matches.set(key, pending);
      for (const e of c.store.events({ session: s.id })) {
        const same = e.refs.find(r => r.locator.startsWith('sqlite:') === sql);
        if (same) {
          known.set(same.sourceId + same.locator, e.id);
          continue;
        }
        const signature = JSON.stringify([e.kind, e.text, e.files.map(f => f.path)]);
        const queue = pending.get(signature) ?? [];
        queue.push(e.id);
        pending.set(signature, queue);
      }
    }
    for (const [i, input] of inputs(s, row).entries()) {
      if (i < (state.next ?? 0)) continue;
      if (c.stopped) {
        state.next = i;
        return false;
      }
      const text = input.text ?? '';
      const event = /<unus-note\b/i.test(text) ? index(true) : input;
      const normalized = event.text && redact(event.text, event.kind === 'tool_result' ? 2048 : 16384);
      const signature = JSON.stringify([event.kind, normalized, (event.files ?? []).map(f => f.path)]);
      const part = { ...ref, locator: ref.locator + ':' + i };
      const previous = known.get(ref.sourceId + part.locator);
      const existing = previous ?? pending.get(signature)?.shift();
      c.emit(s, [ref.sourceId, ref.locator], part, row.timestamp ?? row.createdAt,
        event, i, !!existing && !(sql && previous), [text], existing);
    }
    delete state.next;
    return true;
  }

  // Folder names are lossy. Only infer a workspace from a unique configured match.
  const paths = c.policy?.paths('cursor');
  const deferred: string[] = [];
  function readTranscript(path: string, inferred?: string) {
    c.json(path, (row, ref, state) => {
      const id = state.native = string(row.conversation_id ?? row.session_id ?? row.sessionId ??
        row.composerId) || state.native || basename(path, '.jsonl');
      const cwd = workspace(row) || (state.located ? undefined : inferred);
      if (cwd) state.located = true;
      const s = c.session(id, cwd);
      if (s) return emit(s, row, ref, state);
    });
  }
  const dbPath = join(storage, 'state.vscdb');
  for (const path of transcripts(c.root)) {
    if (c.stopped) break;
    const slug = relative(join(c.root, 'projects'), path).split(sep)[0];
    const roots = paths?.filter(p =>
      p.replace(/[^a-z0-9]+/gi, '-').replace(/^-/, '').toLowerCase() === slug.toLowerCase());
    if (roots?.length === 1) readTranscript(path, roots[0]);
    else deferred.push(path);
  }

  if (existsSync(dbPath)) c.sql('state.vscdb', (db, state) => {
    const composers = new Map<string, string>();
    const parents = new Map<string, string>();
    const bubble = db.prepare('SELECT 1 FROM cursorDiskKV WHERE key IN (?,?)');
    const rows = (prefix: string) => db.prepare(
      'SELECT key,CAST(value AS TEXT) AS value FROM cursorDiskKV WHERE key GLOB ? ORDER BY rowid',
    ).iterate(prefix + ':*');
    for (const r of rows('composerData')) {
      const data = parse(r.value);
      if (!data) { c.stats.badRows++; continue; }
      const id = String(r.key).slice('composerData:'.length);
      const cwd = workspace(data);
      composers.set(id, cwd);
      const session = c.session(id, cwd);
      const history = data.fullConversationHeadersOnly ?? data.conversation;
      if (!Array.isArray(history)) continue;
      for (const [i, item] of history.entries()) {
        if (item?.bubbleId) parents.set(item.bubbleId, id);
        if (!session || c.stopped || !item?.text || data.fullConversationHeadersOnly) continue;
        if (item.bubbleId && bubble.get('bubbleId:' + id + ':' + item.bubbleId, 'bubbleId:' + item.bubbleId)) continue;
        const key = String(r.key) + ':' + (string(item.bubbleId) || i);
        const ref = c.ref('cursorDiskKV', key, JSON.stringify(item));
        const previous = state[key] ??= {};
        if (previous.hash !== ref.hash && emit(session, item, ref, previous)) previous.hash = ref.hash;
      }
    }
    for (const r of rows('bubbleId')) {
      if (c.stopped) break;
      const key = String(r.key);
      const ref = c.ref('cursorDiskKV', key, String(r.value));
      const previous = state[key] ?? {};
      if (previous.hash === ref.hash) continue;
      const row = parse(r.value);
      if (!row) { c.stats.badRows++; continue; }
      const [, parent, child] = key.split(':');
      const id = string(row.composerId) || (!child && parents.get(parent)) || parent;
      const s = c.session(id, workspace(row) || composers.get(id));
      if (s) {
        state[key] = previous;
        if (emit(s, row, ref, previous)) previous.hash = ref.hash;
      }
    }
  }, storage);

  if (!existsSync(c.root) && !existsSync(dbPath)) c.stats.missing++;
  for (const path of deferred) {
    if (c.stopped) break;
    readTranscript(path);
  }
}
