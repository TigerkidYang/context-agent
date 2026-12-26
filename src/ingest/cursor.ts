import { basename, join, relative, sep } from 'node:path';
import { existsSync } from 'node:fs';
import { walk, checksum, parse, string, body, redact, type Row } from './io.js';
import { user, reply, tool, index, type Collector, type Input } from './collector.js';
import type { Session, SourceRef, UnifiedEvent } from '../model/types.js';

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
  const paths = [row.cwd, row.workspacePath, row.workspaceRoot, row.workspace_roots,
    row.workspaceRoots, row.workspace?.folders, row.workspace?.uri, row.workspace].flat();
  return paths.map(value => {
    const path = value?.uri ?? value;
    return string(path?.fsPath ?? path?.path ?? path);
  }).filter(Boolean);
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
        result.push(user(text));
      else if (role === 'assistant' || role === 2) result.push(reply(text));
      else result.push({ ...index(), text });
    }
    if (output || b.result != null) {
      const value = b.result ?? b.output ?? text;
      result.push({ kind: 'tool_result', role: 'tool', origin: 'tool', visibility: 'evidence',
        text: body(value) || JSON.stringify(value), meta: { callId: id, error: !!b.is_error } });
    }
  }
  // Cursor may split a note (even its opening tag) across content blocks.
  const prose = result.filter(b => b.kind === 'user_input' || b.kind === 'assistant_reply');
  const assembled = prose.map(b => b.text).join('');
  if (prose.length > 1 && /<unus-note\b/i.test(assembled)) {
    prose[0].text = assembled;
    for (const b of prose.slice(1)) result.splice(result.indexOf(b), 1);
  }
  for (const b of prose) {
    if (b.kind === 'user_input') b.text = b.text?.replace(/^\s*<user_query>([\s\S]*)<\/user_query>\s*$/, '$1');
    b.text = b.text?.trim();
  }
  const last = result.at(-1);
  if (last?.kind === 'assistant_reply') last.meta = { complete: true };
  return result;
}

export function cursor(c: Collector, storage = c.root) {
  function session(id: string, paths: string[]) {
    return paths.length ? c.session(id, paths[0], 'main', { workspaceRoots: paths }) : c.session(id);
  }

  // Match stable source positions first, then pair unbound occurrences across formats.
  function indexSession(s: Session, sql: boolean) {
    const known = new Map<string, Pick<UnifiedEvent, 'id' | 'refs' | 'text'>>();
    const unmatched = new Map<string, UnifiedEvent[]>();
    const replies = new Set<UnifiedEvent>();
    for (const e of c.store.events({ session: s.id })) {
      let paired = false;
      for (const r of e.refs) {
        if (r.messageId) known.set(r.messageId, e);
        if (r.locator.startsWith('sqlite:') !== sql) continue;
        paired = true;
        known.set(r.sourceId + r.locator, e);
      }
      if (!paired) {
        const signature = JSON.stringify([e.kind, e.text, e.files.map(f => f.path)]);
        const queue = unmatched.get(signature) ?? [];
        queue.push(e);
        unmatched.set(signature, queue);
        if (e.kind === 'assistant_reply') replies.add(e);
      }
    }
    return { known, unmatched, replies, paired: new Set<string>() };
  }
  const matches = new Map<string, ReturnType<typeof indexSession>>();
  function emit(s: Session, row: Row, ref: SourceRef, state: Row, bubbleId?: string) {
    const sql = ref.locator.startsWith('sqlite:');
    const key = s.id + ':' + sql;
    if (!matches.has(key)) matches.set(key, indexSession(s, sql));
    const { known, unmatched, replies, paired } = matches.get(key)!;
    const native = string(row.bubbleId ?? row.messageId ?? row.message_id ?? row.message?.id ?? row.id ?? bubbleId);
    for (const [i, input] of inputs(s, row).entries()) {
      if (i < (state.next ?? 0)) continue;
      if (c.stopped) {
        state.next = i;
        return false;
      }
      let event = input;
      if (input.text && /<unus-note\b/i.test(input.text)) {
        const clean = input.text.replace(/<unus-note\b[^>]*>[\s\S]*?<\/unus-note>/gi, frame => {
          c.store.echo(s.id, frame, checksum(frame));
          return '';
        }).trim();
        event = clean && !/<unus-note\b/i.test(clean) ? { ...input, text: clean } : index(true);
      }
      const text = event.text && redact(event.text, event.kind === 'tool_result' ? 2048 : 16384);
      const messageId = native ? checksum(JSON.stringify([s.id, native, i])) : undefined;
      const locator = sql ? ref.locator : 'jsonl:' + (state.line ?? 0);
      const part = { ...ref, messageId, locator: locator + ':' + i };
      const position = ref.sourceId + part.locator;
      const legacy = ref.sourceId + ref.locator + ':' + i;
      let existing = known.get(messageId ?? position) ?? known.get(position) ?? known.get(legacy);
      let refsOnly = existing?.refs.some(r => r.sourceId === ref.sourceId &&
        (r.locator === part.locator || r.sourceId + r.locator === legacy) && r.hash === ref.hash) ?? false;
      if (!existing) {
        const signature = JSON.stringify([event.kind, text, (event.files ?? []).map(f => f.path)]);
        const queue = unmatched.get(signature);
        while (queue?.length && paired.has(queue[0].id)) queue.shift();
        existing = queue?.shift();
        if (!existing && text && event.kind === 'assistant_reply') {
          const partial = [...replies].filter(e => !paired.has(e.id) && e.text &&
            (text.startsWith(e.text) || e.text.startsWith(text)));
          if (partial.length === 1) existing = partial[0];
        }
      }
      if (existing) {
        paired.add(existing.id);
        // A new SQLite mirror may still be streaming an already finalized reply.
        if (sql && text && existing.text?.startsWith(text) &&
            !existing.refs.some(r => r.locator.startsWith('sqlite:'))) refsOnly = true;
      }
      const emitted = c.emit(s, [ref.sourceId, locator], part, row.timestamp ?? row.createdAt,
        event, i, refsOnly, undefined, existing?.id);
      if (messageId) known.set(messageId, emitted);
    }
    delete state.next;
    return true;
  }

  const dbPath = join(storage, 'state.vscdb');
  let scanned = false;
  function readTranscripts() {
    scanned = true;
    for (const path of transcripts(c.root)) {
      if (c.stopped) break;
      c.json(path, (row, ref, state) => {
        const id = state.native = string(row.conversation_id ?? row.session_id ?? row.sessionId ??
          row.composerId) || state.native || basename(path, '.jsonl');
        const s = session(id, workspace(row));
        // A line number survives edits that shift all subsequent byte offsets.
        const line = state.line ?? 0;
        if (s && !emit(s, row, ref, state)) return false;
        state.line = line + 1;
      });
    }
  }

  if (existsSync(dbPath)) c.sql('state.vscdb', (db, state) => {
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
      const thread = session(id, cwd);
      const history = data.fullConversationHeadersOnly ?? data.conversation;
      if (!Array.isArray(history)) continue;
      for (const [i, item] of history.entries()) {
        if (item?.bubbleId) parents.set(item.bubbleId, id);
        if (!thread || c.stopped || !item?.text || data.fullConversationHeadersOnly) continue;
        if (item.bubbleId && bubble.get('bubbleId:' + id + ':' + item.bubbleId, 'bubbleId:' + item.bubbleId)) continue;
        const key = String(r.key) + ':' + (string(item.bubbleId) || i);
        const ref = c.ref('cursorDiskKV', key, JSON.stringify(item));
        const previous = state[key] ??= {};
        if (previous.hash !== ref.hash && emit(thread, item, ref, previous)) previous.hash = ref.hash;
      }
    }
    readTranscripts();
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
      const s = session(id, workspace(row));
      if (s) {
        state[key] = previous;
        if (emit(s, row, ref, previous, child ?? parent)) previous.hash = ref.hash;
      }
    }
  }, storage);

  if (!existsSync(c.root) && !existsSync(dbPath)) c.stats.missing++;
  if (!scanned) readTranscripts();
}
