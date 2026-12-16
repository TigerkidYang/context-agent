import { boundary, index, reply, tool, user, type Collector, type Input } from './collector.js';
import { parse, string } from './io.js';

export function opencode(c: Collector) {
  c.sql('opencode.db', (db, cursor) => {
    const sessionCols = db.prepare('PRAGMA table_info(session)').all();
    const parent = sessionCols.some((col) => col.name === 'parent_id') ? ',parent_id' : '';
    for (const row of db.prepare('SELECT id,directory' + parent + ' FROM session').iterate()) {
      c.session(
        String(row.id),
        string(row.directory),
        'main',
        row.parent_id ? { parentSessionId: c.id(String(row.parent_id)) } : {},
      );
    }
    const created = db
      .prepare('PRAGMA table_info(part)')
      .all()
      .some((col) => col.name === 'time_created')
      ? 'p.time_created'
      : 'p.time_updated';
    const parts =
      db.prepare(`SELECT p.id,p.message_id,p.session_id,p.data,p.time_updated,${created} time_created,m.data message FROM part p
      JOIN message m ON m.id=p.message_id AND m.session_id=p.session_id
      JOIN session s ON s.id=m.session_id WHERE p.time_updated>=?
      ORDER BY p.time_updated,p.id`);
    for (const p of parts.iterate((cursor.time ?? 0) - 5000)) {
      if (c.stopped) break;
      cursor.time = p.time_updated;
      cursor.id = p.id;
      const m = parse(p.message),
        b = parse(p.data);
      if (!m || !b) {
        c.stats.badRows++;
        continue;
      }
      const s = c.session(String(p.session_id)),
        mid = String(p.message_id);
      if (!s) continue;
      let input: Input = index();
      if (b.type === 'text' && !b.synthetic && !b.ignored) {
        if (m.role === 'user') input = user(string(b.text));
        if (m.role === 'assistant' && m.summary !== true)
          input = { ...reply(string(b.text)), meta: { complete: m.finish === 'stop' } };
      } else if (b.type === 'tool') {
        const state = b.state ?? {};
        input = tool(s, b.tool, state.input ?? {}, b.callID);
        input.meta = { ...input.meta, status: string(state.status), error: state.status === 'error' };
        if (state.status === 'error') input.text += ' ' + string(state.error).slice(0, 512);
      } else if (b.type === 'compaction') input = boundary('compact');
      else if (b.type === 'step-finish' && b.reason === 'stop') input = boundary('turn_end');
      input.turnId = m.role === 'user' ? mid : string(m.parentID) || null;
      c.emit(s, [mid, p.id], c.ref('part', String(p.id), String(p.data)), p.time_created, input);
    }
  });
}
