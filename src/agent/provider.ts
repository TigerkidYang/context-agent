import { accessToken } from './oauth.js';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';

export function loadEnv() {
  if (existsSync('.env.local')) loadEnvFile('.env.local');
  if (existsSync('.env')) loadEnvFile('.env');
}
export type Backend = 'mock' | 'openai-responses' | 'openai-chat' | 'anthropic-messages';
export interface Schema {
  type: 'object' | 'array' | 'string' | 'boolean' | 'number' | 'integer';
  enum?: string[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
}
export function object(properties: Record<string, Schema>): Schema {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}
export interface Tool {
  name: string;
  description: string;
  parameters: Schema;
}
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
export type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[]; reasoning?: unknown[] }
  | { role: 'tool_result'; id: string; content: string };
export interface Request {
  system: string;
  messages: Message[];
  tools: Tool[];
  maxOutputTokens: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}
export interface Reply {
  raw?: unknown;
  text: string;
  toolCalls: ToolCall[];
  model: string;
  latencyMs: number;
  reasoning?: unknown[];
  usage?: { inputTokens: number; outputTokens: number };
}
export interface ModelProvider {
  backend?: Backend;
  model?: string;
  generate(req: Request): Promise<Reply>;
}

function messages(history: Message[], backend: Backend) {
  const result: unknown[] = [];
  let results: unknown[] = [];
  for (const m of history) {
    if (m.role === 'user') {
      result.push(m);
      continue;
    }
    if (m.role === 'tool_result') {
      if (backend === 'anthropic-messages') {
        if (!results.length) result.push({ role: 'user', content: results });
        results.push({ type: 'tool_result', tool_use_id: m.id, content: m.content });
      } else
        result.push(
          backend === 'openai-chat'
            ? { role: 'tool', tool_call_id: m.id, content: m.content }
            : { type: 'function_call_output', call_id: m.id, output: m.content },
        );
      continue;
    }
    results = [];
    const fn = (c: ToolCall) => ({ name: c.name, arguments: JSON.stringify(c.args) });
    if (backend === 'openai-chat')
      result.push({
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({ type: 'function', id: c.id, function: fn(c) })),
      });
    else if (backend === 'anthropic-messages')
      result.push({
        role: 'assistant',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.toolCalls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args })),
        ],
      });
    else {
      result.push(...(m.reasoning ?? []));
      if (m.content) result.push({ role: 'assistant', content: m.content });
      for (const c of m.toolCalls) result.push({ type: 'function_call', call_id: c.id, ...fn(c) });
    }
  }
  return result;
}

function mock(req: Request): Pick<Reply, 'text' | 'toolCalls'> {
  const { turn, overview, docs, decisions, recent, sessionId, received, agent } = JSON.parse(req.messages[0].content);
  const results = req.messages.filter((m) => m.role === 'tool_result');
  const call = (name: string, args: ToolCall['args']) => ({
    text: '',
    toolCalls: [{ id: 'm' + results.length, name, args }],
  });
  const done = { text: '', toolCalls: [] };
  const path = 'decisions.md';
  if (turn) {
    const intent = turn.intent.at(-1)?.replace(/^\[.*?\] /, '') ?? '';
    if (!/decided|must|standardize|forbid|switch to|confirmed/i.test(intent)) return done;
    const fact = intent.slice(0, 180);
    if (overview.includes(fact)) return done;
    const exists = decisions === undefined && docs.includes(path);
    if (exists && !results.length) return call('read_doc', { path });
    if (results.length !== Number(exists)) return done;
    return { text: '', toolCalls: [
      { id: 'decision', name: 'write_doc', args: {
        path,
        content: (decisions ?? results[0]?.content ?? '# Decisions') + '\n- ' + fact + ' (' + turn.sessionId + ')',
      } },
      { id: 'overview', name: 'write_doc', args: {
        path: 'OVERVIEW.md',
        content: (overview || '# Project overview\n[Decisions](decisions.md)') + '\n- ' + fact,
      } },
    ] };
  }
  const intent = recent?.at(-1)?.intent.join(' ') ?? '';
  const coldStart = agent === 'antigravity' && !recent?.length;
  if (!overview || (!intent && !coldStart) || /weather|hello|thanks|unrelated/i.test(intent)) return done;
  const content = overview.trim().split('\n').at(-1).slice(0, 350);
  if (!content || received.some((s: string) => s.includes(content))) return done;
  if (!results.length) return call('read_doc', { path: 'OVERVIEW.md' });
  return results.length === 1
    ? call('save_brief', { target_session_id: sessionId, content, source_ref: 'OVERVIEW.md' })
    : done;
}
export class Retryable extends Error {
  constructor(readonly delay: number) {
    super('Temporary provider error');
  }
}
// Only the portable schema subset used by the two tasks.
export function valid(s: Schema, v: unknown): boolean {
  if (s.type === 'array') return Array.isArray(v) && !!s.items && v.every((x) => valid(s.items!, x));
  if (s.type === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const p = s.properties ?? {};
    return (
      (s.required ?? []).every((k) => Object.hasOwn(v, k)) &&
      Object.entries(v).every(([k, x]) =>
        Object.hasOwn(p, k) ? valid(p[k], x) : s.additionalProperties !== false,
      )
    );
  }
  if (s.type === 'integer') return Number.isSafeInteger(v);
  return typeof v === s.type && (!s.enum || s.enum.includes(String(v)));
}

async function responsesStream(res: Response, maxTokens: number) {
  if (!res.body) throw Error();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const items: unknown[] = [];
  // Include SSE metadata and repeated delta/item/completion payloads in the wire budget.
  let remaining = 8192 + 512 * maxTokens;
  let line = '', afterCR = false;
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done || value.byteLength > remaining) throw Error();
      remaining -= value.byteLength;
      for (const char of decoder.decode(value, { stream: true })) {
        const skip = afterCR && char === '\n';
        afterCR = char === '\r';
        if (skip) continue;
        if (!afterCR && char !== '\n') {
          line += char;
          continue;
        }
        if (line) {
          if (line === 'data' || line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          line = '';
          continue;
        }
        const payload = data.join('\n');
        data = [];
        if (!payload || payload === '[DONE]') continue;
        const event = JSON.parse(payload);
        if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) throw Error();
        if (event.type === 'response.output_item.done') items.push(event.item);
        if (event.type === 'response.completed') {
          const r = event.response;
          if (!r || r.error || (!Array.isArray(r.output) && !items.length)) throw Error();
          return { status: 'completed', ...r, output: r.output?.length ? r.output : items };
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function createProvider(
  backend: Backend = 'mock',
  options: { baseUrl?: string; model?: string; keyEnv?: string; apiKey?: string; oauthDir?: string } = {},
): ModelProvider {
  if (!['mock', 'openai-chat', 'openai-responses', 'anthropic-messages'].includes(backend))
    throw Error('Unknown provider');
  const oauth = options.oauthDir;
  if (oauth && (backend !== 'openai-responses' || options.baseUrl !== undefined))
    throw Error('Invalid OAuth endpoint');
  const anthropic = backend === 'anthropic-messages',
    chat = backend === 'openai-chat';
  const origin = anthropic ? 'https://api.anthropic.com' : 'https://api.openai.com';
  const base = new URL(options.baseUrl ?? origin + '/v1');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (
    (base.protocol !== 'https:' && !(local && base.protocol === 'http:')) ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  )
    throw Error('Invalid endpoint');
  const url =
    (base.pathname === '/' ? base.origin + '/v1' : base.href).replace(/\/+$/, '') +
    (anthropic ? '/messages' : chat ? '/chat/completions' : '/responses');
  const model =
    options.model ?? (backend === 'mock' ? 'mock' : oauth ? 'gpt-6.2-sol' : anthropic ? 'claude-sonnet-4-5' : 'gpt-4.1-mini');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  // Never forward a vendor credential to a custom gateway by default.
  const apiKey =
    backend === 'mock' || oauth
      ? undefined
      : options.apiKey ?? process.env[
          options.keyEnv ??
            (base.origin === origin
              ? anthropic
                ? 'ANTHROPIC_API_KEY'
                : 'OPENAI_API_KEY'
              : 'UNUS_API_KEY')
        ];
  if (backend !== 'mock' && !local && !apiKey && !oauth) throw Error('Missing provider credential');
  if (anthropic) headers['anthropic-version'] = '2023-06-01';
  if (oauth) headers.accept = 'text/event-stream';
  let denied = false;
  return {
    backend, model,
    async generate(req) {
      const start = performance.now();
      const timeout = AbortSignal.timeout(req.timeoutMs ?? 30000);
      const signal = req.signal ? AbortSignal.any([timeout, req.signal]) : timeout;
      signal.throwIfAborted();
      if (denied) throw Error('Provider denied access');
      if (backend === 'mock') return { ...mock(req), model, latencyMs: performance.now() - start };
      const { system, tools, maxOutputTokens } = req;
      const history = messages(req.messages, backend);
      const body = anthropic
        ? {
            model,
            system,
            messages: history,
            max_tokens: maxOutputTokens,
            tools: tools.map(({ parameters, ...t }) => ({ ...t, input_schema: parameters })),
          }
        : chat
          ? {
              model,
              messages: [{ role: 'system', content: system }, ...history],
              max_tokens: maxOutputTokens,
              tools: tools.map((t) => ({ type: 'function', function: t })),
            }
          : {
              model,
              instructions: system,
              input: history,
              store: false,
              reasoning: /^(?:gpt-5|o[134])/i.test(model)
                ? { effort: process.env.UNUS_OPENAI_REASONING_EFFORT?.trim() || 'low' }
                : undefined,
              include: ['reasoning.encrypted_content'],
              ...(oauth ? { stream: true } : { max_output_tokens: maxOutputTokens }),
              tools: tools.map((t) => ({ type: 'function', ...t, strict: false })),
            };
      const payload = JSON.stringify(body);
      const send = async (key?: string) => {
        signal.throwIfAborted();
        if (key && payload.includes(key)) throw Error('Unsafe provider input');
        const auth = { ...headers };
        if (key) auth[anthropic ? 'x-api-key' : 'authorization'] = anthropic ? key : 'Bearer ' + key;
        return fetch(url, { method: 'POST', headers: auth, body: payload, signal, redirect: 'error' })
          .catch(() => {
            signal.throwIfAborted();
            throw Error('Provider request failed');
          });
      };
      let key = oauth ? await accessToken(oauth) : apiKey;
      let res = await send(key);
      if (oauth && res.status === 401) {
        await res.body?.cancel();
        key = await accessToken(oauth, key);
        res = await send(key);
      }
      if (!res.ok) {
        await res.body?.cancel();
        if (!oauth && [401, 402, 403].includes(res.status)) denied = true;
        if ([429, 502, 503, 504].includes(res.status)) {
          const after = res.headers.get('retry-after') ?? '1';
          throw new Retryable(
            /^\d+$/.test(after) ? Number(after) * 1000 : Math.max(0, Date.parse(after) - Date.now()),
          );
        }
        throw Error('Provider HTTP ' + res.status);
      }
      const data = await (oauth ? responsesStream(res, maxOutputTokens) : res.json()).catch(() => {
        throw Error('Invalid provider response');
      });
      const toolCalls: ToolCall[] = [],
        reasoning: unknown[] = [];
      let text = '';
      function add(id: string, name: string, input: unknown) {
        const args = anthropic ? input : JSON.parse(String(input));
        if (
          !id ||
          typeof id !== 'string' ||
          !name ||
          typeof name !== 'string' ||
          toolCalls.some((c) => c.id === id) ||
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args)
        )
          throw Error();
        toolCalls.push({ id, name, args: args as ToolCall['args'] });
      }
      try {
        if (chat) {
          const { message, finish_reason } = data.choices[0];
          if (!['stop', 'tool_calls'].includes(finish_reason) || message.refusal) throw Error();
          text = message.content ?? '';
          for (const c of message.tool_calls ?? []) add(c.id, c.function.name, c.function.arguments);
        } else if (anthropic) {
          if (!['end_turn', 'tool_use'].includes(data.stop_reason)) throw Error();
          for (const b of data.content) {
            if (b.type === 'text') text += b.text;
            if (b.type === 'tool_use') add(b.id, b.name, b.input);
          }
        } else {
          if (data.status !== 'completed') throw Error();
          for (const m of data.output) {
            if (m.status && m.status !== 'completed') throw Error();
            if (m.type === 'reasoning') reasoning.push(m);
            if (m.type === 'function_call') add(m.call_id, m.name, m.arguments);
            if (m.type === 'message')
              for (const b of m.content) {
                if (b.type === 'refusal') throw Error();
                if (b.type === 'output_text') text += b.text;
              }
          }
        }
        if (typeof text !== 'string' || (key && JSON.stringify([data, text, toolCalls]).includes(key)))
          throw Error();
      } catch {
        throw Error('Invalid or incomplete provider response');
      }
      const u = data.usage,
        inputTokens = u?.input_tokens ?? u?.prompt_tokens,
        outputTokens = u?.output_tokens ?? u?.completion_tokens;
      if (outputTokens > maxOutputTokens) throw Error('Output budget exceeded');
      const usage = [inputTokens, outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)
        ? { inputTokens, outputTokens }
        : undefined;
      return {
        model: data.model ?? model,
        raw: data,
        text,
        toolCalls,
        usage,
        latencyMs: performance.now() - start,
        ...(reasoning.length ? { reasoning } : {}),
      };
    },
  };
}
