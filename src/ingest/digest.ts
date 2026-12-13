import type { UnifiedEvent, TurnView } from '../model/types.js';

export function digest(events: UnifiedEvent[]): TurnView[] {
  const turns = new Map<string, TurnView>();
  let current: TurnView | undefined,
    lastRead = '';
  for (const e of [...events].sort(
    (a, b) => (a.occurredAt ?? a.observedAt) - (b.occurredAt ?? b.observedAt) || a.seq - b.seq,
  )) {
    if (e.origin === 'injected' || e.visibility === 'index' || e.visibility === 'quarantine') continue;
    const human = e.kind === 'user_input' && e.origin === 'human';
    const id =
      e.turnId || (human || e.meta.boundary === 'turn_start' ? e.id : (current?.turnId ?? e.id));
    let t = turns.get(id);
    if (!t) {
      if (current && human && !e.turnId) current.complete = true;
      t = {
        sessionId: e.sessionId,
        turnId: id,
        complete: false,
        intent: [],
        actions: [],
        outcomes: [],
        eventIds: [],
      };
      turns.set(id, t);
    }
    if (current !== t) lastRead = '';
    current = t;
    t.eventIds.push(e.id);
    const text = e.text?.trim().slice(0, 512);
    if (human && text) t.intent.push('[' + e.id + '] ' + text);
    let read = '';
    for (const f of e.files) {
      const action = f.op + ' ' + f.path;
      if (f.op === 'read') read = action;
      if (action !== lastRead) t.actions.push(action);
    }
    if (e.kind !== 'tool_result') lastRead = read;
    if ((e.kind === 'command' || e.kind === 'tool_call') && !e.files.length && text)
      t.actions.push(text);
    if (Array.isArray(e.meta.tools) && !e.files.length) t.actions.push(...e.meta.tools);
    if ((e.kind === 'assistant_reply' || e.kind === 'error') && text) t.outcomes.push(text);
    if (typeof e.meta.exitCode === 'number') t.outcomes.push('exit ' + e.meta.exitCode);
    else if (e.meta.error || e.meta.status === 'failed')
      t.outcomes.push('failed: ' + (text ?? '').slice(0, 180));
    if (e.meta.complete || e.meta.boundary === 'turn_end') t.complete = true;
  }
  return [...turns.values()].filter((t) => t.intent.length + t.actions.length + t.outcomes.length);
}
