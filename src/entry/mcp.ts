#!/usr/bin/env node
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { defaultDir } from '../platform/paths.js';
import { isAgent } from '../model/types.js';
import { QueryError, queryText, tools } from '../store/query.js';

const { values } = parseArgs({ options: {
  'data-dir': { type: 'string', default: defaultDir },
  agent: { type: 'string' },
} });
const dir = resolve(values['data-dir']);
if (values.agent !== undefined && !isAgent(values.agent)) throw Error('Unknown agent');
const agent = values.agent;
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
function error(code: number, message: string, id: unknown = null) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function dispatch(request: unknown) {
  if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
      ('id' in request && request.id !== null && typeof request.id !== 'string' &&
        typeof request.id !== 'number')) return error(-32600, 'Invalid Request');
  // Notifications (including notifications/initialized) never receive replies.
  if (!('id' in request)) return;
  const { id, method, params = {} } = request;
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  if (!object(params)) return error(-32602, 'Invalid params', id);
  switch (method) {
    case 'initialize': {
      const version = params.protocolVersion;
      return ok({
        protocolVersion: typeof version === 'string' && versions.includes(version) ? version : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'unus', version: '0.1.0' },
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools });
    case 'tools/call': {
      const { name, arguments: args } = params;
      if (typeof name !== 'string' || !tools.some(t => t.name === name) || !object(args))
        return error(-32602, 'Invalid tool or arguments', id);
      try {
        return ok({ content: [{ type: 'text', text: queryText(dir, name, args, agent) }] });
      } catch (e) {
        const text = e instanceof QueryError ? e.message : 'Invalid document or unavailable project data';
        return ok({ isError: true, content: [{ type: 'text', text }] });
      }
    }
    default: return error(-32601, 'Method not found', id);
  }
}

async function reply(value: unknown, framed: boolean) {
  if (!value) return;
  const body = JSON.stringify(value);
  const wire = framed ? 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body : body + '\n';
  if (!process.stdout.write(wire)) await once(process.stdout, 'drain');
}

// Parse byte boundaries before decoding UTF-8. Hosts can pipeline requests in one write.
async function serve() {
  const max = 1024 * 1024;
  let pending: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length) {
      const newline = pending.indexOf(10);
      if (newline < 0 && pending.length <= max) break;
      const framed = /^content-length:/i.test(pending.toString('ascii', 0, 15));
      let start = 0, end = newline, next = newline + 1;
      if (framed) {
        const header = pending.indexOf('\r\n\r\n');
        if (header < 0 && pending.length <= 8192) break;
        const match = /^content-length:\s*(\d+)\s*$/i.exec(pending.toString('ascii', 0, newline));
        if (!match || header < 0 || header > 8192 || Number(match[1]) > max)
          return reply(error(-32700, 'Parse error'), true);
        start = header + 4;
        next = end = start + Number(match[1]);
        if (pending.length < next) break;
      } else if (newline < 0 || newline > max) return reply(error(-32700, 'Parse error'), false);
      const body = pending.toString('utf8', start, end);
      pending = pending.subarray(next);
      if (!framed && !body.trim()) continue;
      let request: unknown;
      try { request = JSON.parse(body); }
      catch { await reply(error(-32700, 'Parse error'), framed); continue; }
      await reply(dispatch(request), framed);
    }
  }
}
process.stdout.on('error', () => process.exit(0));
await serve();
