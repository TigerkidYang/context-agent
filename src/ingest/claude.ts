import { join, basename, sep } from 'node:path';
import { boundary, index, reply, tool, user, type Collector, type Input } from './collector.js';
import { body, string, walk } from './io.js';

function hookText(row: Record<string, any>) {
  const content =
    row.attachment?.content ??
    row.system?.hookAdditionalContext ??
    row.hookAdditionalContext ??
    row.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content.map((part) => (typeof part === 'string' ? part : part?.text)).join('\n');
  return JSON.stringify(row);
}

export function claude(c: Collector) {
  for (const path of walk(join(c.root, 'projects'), /\.jsonl$/, () => c.stats.errors++)) {
    if (c.stopped) break;
    const file = basename(path, '.jsonl'),
      side = path.split(sep).includes('subagents');
    c.json(path, (r, ref, state, offset) => {
      const msg = r.message,
        role = msg?.role ?? r.type;
      const injected =
        ['hook_success', 'hook_additional_context'].includes(r.attachment?.type ?? r.subtype ?? r.type) ||
        r.hookAdditionalContext != null ||
        r.system?.hookAdditionalContext != null;
      const compact = ['compact_boundary', 'compact', 'clear'].includes(r.subtype);
      if (!injected && !compact && !['user', 'assistant'].includes(role)) return;
      const native = (state.native = string(r.sessionId) || state.native || file);
      const lane = (state.lane =
        string(r.agentId) ||
        (side ? file.replace(/^agent-/, '') : r.isSidechain ? 'sidechain' : state.lane || 'main'));
      const s = c.session(native, r.cwd, lane, lane === 'main' ? {} : { parentSessionId: c.id(native) });
      if (!s) return;
      const key = string(r.uuid) || [ref.sourceId, offset];
      if (injected || compact || r.isMeta || r.isCompactSummary) {
        c.emit(
          s,
          key,
          ref,
          r.timestamp,
          injected
            ? { ...index(true), text: hookText(r) }
            : compact
              ? boundary(r.subtype === 'clear' ? 'clear' : 'compact')
              : { ...index(), text: body(msg?.content) },
        );
        return;
      }
      const blocks = Array.isArray(msg?.content) ? msg.content : [{ type: 'text', text: msg?.content }];
      let started = false;
      for (const [i, b] of blocks.entries()) {
        if (i < (state.nextBlock ?? 0)) continue;
        if (c.stopped) {
          state.nextBlock = i;
          return false;
        }
        let input: Input = index();
        if (b?.type === 'tool_result') {
          input = {
            kind: 'tool_result',
            role: 'tool',
            origin: 'tool',
            visibility: 'evidence',
            text: body(b.content),
            meta: { callId: string(b.tool_use_id), error: !!b.is_error },
          };
        } else if (b?.type === 'tool_use' && role === 'assistant')
          input = tool(s, b.name, b.input ?? {}, b.id);
        else if (b?.type === 'text' && string(b.text)) {
          if (role === 'user') {
            if (!started) state.turn = string(r.uuid) || ref.locator;
            started = true;
            input = user(b.text);
          } else input = { ...reply(b.text), meta: { complete: msg.stop_reason === 'end_turn' } };
        }
        c.emit(s, key, ref, r.timestamp, { ...input, turnId: state.turn ?? null }, i);
      }
      delete state.nextBlock;
    });
  }
}
