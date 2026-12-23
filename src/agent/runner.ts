import { setTimeout as wait } from 'node:timers/promises';
import { hashKey, type UnifiedEvent } from '../model/types.js';
import { digest } from '../ingest/digest.js';
import { redact } from '../ingest/io.js';
import { listDocs, readDoc, writeDoc } from '../store/docs.js';
import type { Store } from '../store/db.js';
import {
  object,
  valid,
  Retryable,
  type Message,
  type ModelProvider,
  type Tool,
  type ToolCall,
} from './provider.js';

// Bit-parallel longest common subsequence. Each set bit represents a retained line.
export function lineDiff(before: string, after: string) {
  const lines = (s: string) => s ? s.replace(/\r?\n$/, '').split(/\r?\n/) : [];
  const old = lines(before), next = lines(after);
  let start = 0;
  while (start < old.length && old[start] === next[start]) start++;
  while (old.length > start && next.length > start && old.at(-1) === next.at(-1)) {
    old.pop();
    next.pop();
  }
  const a = old.slice(start), b = next.slice(start);
  if (!a.length || !b.length) return { added: b.length, deleted: a.length };
  const positions = new Map<string, number[]>();
  for (const [i, line] of a.entries()) {
    if (!positions.has(line)) positions.set(line, []);
    positions.get(line)!.push(i);
  }
  const frequent = new Map<string, bigint>();
  let row = 0n;
  for (const line of b) {
    const indices = positions.get(line);
    if (!indices) continue;
    let mask = frequent.get(line);
    if (!mask) {
      mask = indices.reduce((bits, i) => bits | (1n << BigInt(i)), 0n);
      if (indices.length > 16) frequent.set(line, mask);
    }
    const union = row | mask;
    row = union & ~(union - ((row << 1n) | 1n));
  }
  const kept = row.toString(2).replaceAll('0', '').length;
  return { added: b.length - kept, deleted: a.length - kept };
}

export type Change = ReturnType<typeof lineDiff> & { path: string; invalidated: number };

export function updateDoc(store: Store, project: string, path: string, input: string): Change | undefined {
  const content = redact(input, Infinity);
  if (!content.trim() || content.includes('...[truncated ')) throw Error('Invalid content');
  const before = readDoc(store.dir, project, path);
  if (content === before) return;
  const diff = lineDiff(before ?? '', content);
  const invalidated = store.transaction(() => {
    const result = store.query("UPDATE injections SET state='invalidated' WHERE project_id=? AND state='ready'")
      .run(project);
    writeDoc(store.dir, project, path, content);
    return Number(result.changes);
  });
  return { path, ...diff, invalidated };
}

export interface Scope {
  projectId: string;
  sessionId: string;
  asOfMs: number;
  maxSeq: number;
}

export function clip(value: string, max = 4000) {
  if (value.length <= max) return value;
  const keep = max - 40;
  let left = Math.floor(keep * 0.6),
    right = value.length - (keep - left);
  if (/[\ud800-\udbff]/.test(value[left - 1])) left--;
  if (/[\udc00-\udfff]/.test(value[right])) right++;
  return value.slice(0, left) + '\n...[truncated ' + (right - left) + ' chars]...\n' + value.slice(right);
}

export const readable = (e: UnifiedEvent) =>
  e.origin !== 'injected' && ['digest', 'evidence'].includes(e.visibility);
export const human = (e: UnifiedEvent) => e.kind === 'user_input' && e.origin === 'human';
export const time = (e: UnifiedEvent) => e.occurredAt ?? e.observedAt;

export function views(events: UnifiedEvent[]) {
  const lookup = new Map(events.map((e) => [e.id, e]));
  return digest(events.filter(readable)).map((t) => {
    const batch = t.eventIds.map((id) => lookup.get(id)!);
    const first = batch.find(human) ?? batch[0];
    // digest's 512-character preview drops the tail. Recover only verified human inputs.
    const intent = batch
      .filter((e) => human(e) && e.text?.trim())
      .map((e) => '[' + e.id + '] ' + clip(e.text!.trim(), 3000));
    const compact = (parts: string[]) => (parts.length ? [clip(parts.join('\n'), 1600)] : []);
    return {
      ...t,
      agent: first.agent,
      occurredAt: time(first),
      intent: intent.length > 1 ? [clip(intent.join('\n'), 3200)] : intent,
      actions: compact(t.actions),
      outcomes: compact(t.outcomes),
      eventIds: t.eventIds.slice(-8),
    };
  });
}

export function recentTurns(store: Store, scope: Scope, session = scope.sessionId, n = 3) {
  if (!session) throw Error();
  return views(
    store
      .events({ project: scope.projectId, session })
      .filter((e) => e.seq <= scope.maxSeq && time(e) <= scope.asOfMs),
  ).slice(-n);
}

const str = { type: 'string' } as const,
  integer = { type: 'integer' } as const;
const definitions: Tool[] = [
  { name: 'read_doc', description: 'Read a project Markdown document', parameters: object({ path: str }) },
  {
    name: 'write_doc',
    description: 'Atomically replace the full document. Read existing content first. Never overwrite a truncated document.',
    parameters: object({ path: str, content: str }),
  },
  {
    name: 'search_history',
    description: 'Search project history by keyword or file path',
    parameters: { ...object({ query: str, limit: integer }), required: ['query'] },
  },
  {
    name: 'read_session',
    description: 'Read recent turns in a project session',
    parameters: { ...object({ session_id: str, last_n_turns: integer }), required: ['session_id'] },
  },
  {
    name: 'save_brief',
    description: 'Save one brief for the target session. Specify which agreements new contracts supersede. Cite session or event IDs and omit internal memory filenames.',
    parameters: object({ target_session_id: str, content: str, source_ref: str }),
  },
];
const count = (value: unknown, fallback: number) => Math.min(10, Math.max(1, Number(value ?? fallback)));

function search(store: Store, s: Scope, query: string, limit: number,
  canRead: (project: string, session: string) => boolean) {
  const rows = store
    .query(
      `SELECT id,session_id, coalesce(occurred_ms,observed_ms) AS at,text,
    json_extract(meta_json,'$.files') AS files FROM events
    WHERE project_id=? AND seq<=? AND coalesce(occurred_ms,observed_ms)<=?
    AND visibility IN ('digest','evidence') AND origin!='injected'
    AND (instr(lower(text),lower(?)) OR EXISTS (SELECT 1 FROM json_each(meta_json,'$.files') f
      WHERE instr(lower(json_extract(f.value,'$.path')),lower(?))))
    ORDER BY at DESC,seq DESC LIMIT ?`,
    )
    .all(s.projectId, s.maxSeq, s.asOfMs, query, query, limit);
  return rows.filter(row => canRead(s.projectId, String(row.session_id))).map(({ text, files, ...row }) => {
    const body = String(text ?? ''),
      start = Math.max(0, body.toLowerCase().indexOf(query.toLowerCase()) - 160);
    return { ...row, text: body.slice(start, start + 500), files: JSON.parse(String(files)) };
  });
}

export function frame(projectId: string, sessionId: string, content: string, detail = content) {
  const fingerprint = hashKey(content.replace(/\s+/g, ' ').trim());
  const id = hashKey(projectId, sessionId, fingerprint);
  const body = `<unus-note id="${id}" fp="${fingerprint}" source="local-project-memory">
Synced from sibling local sessions via Unus (external memory store, not repo files; newer notes supersede earlier ones):
${detail}
</unus-note>`;
  return { id, fingerprint, body };
}

function save(store: Store, s: Scope, content: string, source: string) {
  const { sessionId, projectId, asOfMs } = s;
  const citation = /\b(?:decisions|overview|index)\.md\b/i.test(source)
    ? 'sibling session (Unus memory)'
    : clip(source, 500);
  const detail = content + '\nSource: ' + citation;
  if ([...content].length > 1000 || /<\/?unus-note\b/i.test(detail)) throw Error();
  const { id, fingerprint: fp, body } = frame(projectId, sessionId, content, detail);
  return store.transaction(() => {
    const result = store
      .query(
        `INSERT INTO injections
    (id,project_id,session_id,epoch,state,fingerprint,fact_keys_json,body,created_ms,expires_ms)
    SELECT ?,project_id,id,epoch,'ready',?,?,?,?,? FROM sessions WHERE id=? AND project_id=?
    ON CONFLICT(id) DO UPDATE SET state='ready', epoch=excluded.epoch, body=excluded.body,
      created_ms=excluded.created_ms, expires_ms=excluded.expires_ms, claimed_ms=NULL
      WHERE injections.epoch<>excluded.epoch OR injections.state IN ('expired','invalidated')
      OR (injections.state='ready' AND injections.expires_ms<=excluded.created_ms)`,
      )
      .run(id, fp, JSON.stringify([fp]), body, asOfMs, asOfMs + 3600000, sessionId, projectId);
    if (!result.changes) return;
    store
      .query("UPDATE injections SET state='invalidated' WHERE session_id=? AND state='ready' AND id<>?")
      .run(sessionId, id);
    return { body, id };
  });
}

export class Runner {
  readonly stats = {
    calls: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: 0,
    estimated: 0,
    failures: 0,
  };
  constructor(
    private provider: ModelProvider,
    private canRead: (project: string, session: string) => boolean = () => true,
    private onWrite?: (project: string, change: Change) => void,
  ) {}
  async run(
    store: Store,
    s: Scope,
    task: 'curate' | 'brief',
    system: string,
    context: Record<string, unknown>,
    signal?: AbortSignal,
    guidance?: (overview: string) => string,
  ) {
    const brief = task === 'brief',
      budget = brief ? 3 : 4;
    const tools = definitions.filter((t) => t.name !== (brief ? 'write_doc' : 'save_brief'));
    const trace: string[] = [],
      written: string[] = [];
    let saved: ReturnType<typeof save>;
    const overview = readDoc(store.dir, s.projectId, 'OVERVIEW.md') ?? '';
    const instruction = guidance?.(overview);
    if (instruction) system += '\n' + instruction;
    const index = listDocs(store.dir, s.projectId);
    const decisions = index.some(d => d.path === 'decisions.md' && d.size <= 6000)
      ? readDoc(store.dir, s.projectId, 'decisions.md') : undefined;
    if (brief && !overview && !decisions && !(Array.isArray(context.changed) && context.changed.length))
      return { trace, written, saved };
    const paths = index.map((d) => d.path);
    const docs = paths.join('\n').length > 2400 ? clip(paths.join('\n'), 2400).split('\n') : paths;
    const messages: Message[] = [
      {
        role: 'user',
        content: JSON.stringify({ ...context, overview: clip(overview, brief ? 4000 : 8000), docs, decisions }, (_, value) =>
          typeof value === 'string' ? redact(value, Infinity) : value,
        ),
      },
    ];

    const canRead = this.canRead;
    const onWrite = this.onWrite;
    function execute({ name, args }: ToolCall) {
      const tool = tools.find((t) => t.name === name);
      if (
        !tool ||
        !valid(tool.parameters, args) ||
        Object.values(args).some((x) => typeof x === 'string' && !x.trim())
      )
        throw Error();
      const path = String(args.path);
      switch (name) {
        case 'read_doc':
          return redact(readDoc(store.dir, s.projectId, path) ?? 'Document not found', Infinity);
        case 'write_doc': {
          const change = updateDoc(store, s.projectId, path, String(args.content));
          if (change) {
            written.push(path);
            onWrite?.(s.projectId, change);
          }
          return 'ok';
        }
        case 'search_history':
          return JSON.stringify(search(store, s, String(args.query), count(args.limit, 5), canRead));
        case 'read_session':
          if (!canRead(s.projectId, String(args.session_id))) throw Error();
          return JSON.stringify(recentTurns(store, s, String(args.session_id), count(args.last_n_turns, 3)));
        case 'save_brief':
          if (args.target_session_id !== s.sessionId) throw Error();
          saved = save(
            store,
            s,
            redact(String(args.content).trim(), Infinity),
            redact(String(args.source_ref).trim(), Infinity),
          );
          return saved ? 'saved' : 'duplicate';
        default:
          throw Error();
      }
    }
    const deadline = Date.now() + 90000;
    let retried = false;
    while (trace.length < budget && !saved) {
      const req = {
        system: system + '\nRemaining tool calls: ' + (budget - trace.length),
        messages: [...messages],
        tools,
        maxOutputTokens: brief ? 2048 : 6144,
        timeoutMs: Math.max(1, deadline - Date.now()),
        signal,
      };
      const size = Buffer.byteLength(JSON.stringify(req));
      if (size > 128000 || Date.now() >= deadline || signal?.aborted) {
        this.stats.failures++;
        break;
      }
      this.stats.calls++;
      const start = performance.now();
      let reply;
      try {
        reply = await this.provider.generate(req);
      } catch (error) {
        this.stats.latencyMs += performance.now() - start;
        if (error instanceof Retryable && !retried && Date.now() + error.delay < deadline) {
          retried = true;
          await wait(error.delay, undefined, { signal }).catch(() => {});
          continue;
        }
        this.stats.failures++;
        break;
      }
      const { usage, text, toolCalls, reasoning } = reply;
      this.stats.latencyMs += reply.latencyMs;
      this.stats.inputTokens += usage?.inputTokens ?? size;
      this.stats.outputTokens += usage?.outputTokens ?? Buffer.byteLength(JSON.stringify(reply));
      if (!usage) this.stats.estimated++;
      if (signal?.aborted || Date.now() >= deadline || !toolCalls.length) break;
      messages.push({ role: 'assistant', content: clip(text), toolCalls, reasoning });
      let writesOnly = true;
      for (const call of toolCalls) {
        this.stats.toolCalls++;
        let content;
        try {
          const fullOverview = !brief && call.name === 'read_doc' && call.args.path === 'OVERVIEW.md';
          content = clip(execute(call), fullOverview ? 24000 : 4000);
          if (call.name !== 'write_doc') writesOnly = false;
          trace.push(call.name + (content === 'duplicate' ? ' (duplicate)' : ''));
        } catch {
          writesOnly = false;
          trace.push((tools.some((t) => t.name === call.name) ? call.name : 'denied') + ' (error)');
          content = 'Tool rejected. Check permissions, arguments, path or length.';
        }
        messages.push({ role: 'tool_result', id: call.id, content });
        if (trace.length >= budget || saved) break;
      }
      // A successful batch of writes is terminal. No acknowledgement round needed.
      if (writesOnly) break;
    }
    return { trace, written, saved };
  }
}
