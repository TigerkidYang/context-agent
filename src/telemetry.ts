import { EventEmitter } from 'node:events';
import type { Change } from './agent/runner.js';

type Session = { projectId: string; sessionId: string };
type Activity =
  | { type: 'daemon_state'; paused: boolean }
  | { type: 'config_updated'; projectCount: number }
  | { type: 'briefs_invalidated'; projectId: string; count: number }
  | ({ type: 'doc_updated'; projectId: string } & Change)
  | (Session & (
      | { type: 'turn_event'; turnId: string; agent: string; phase: 'start' | 'update' | 'complete' }
      | { type: 'brief_claimed' | 'brief_echoed'; id: string; cold?: boolean }
      | { type: 'curate_start'; turnId: string }
      | { type: 'curate_done'; turnId: string; written: string[]; changes: Change[]; trace: string[]; durationMs: number }
      | { type: 'brief_start' }
      | { type: 'brief_ready' | 'brief_silent'; id?: string; trace: string[]; durationMs: number }
    ));
export type Entry = Activity & { atMs: number };

export class Telemetry {
  private bus = new EventEmitter().setMaxListeners(0);
  private curated = new Map<string, Map<string, number>>();
  private history: Entry[] = [];

  publish(event: Activity) {
    if (event.type === 'curate_done') {
      const counts = this.curated.get(event.projectId) ?? new Map<string, number>();
      counts.set(event.sessionId, (counts.get(event.sessionId) ?? 0) + 1);
      this.curated.set(event.projectId, counts);
    }
    const entry = { ...event, atMs: Date.now() };
    this.history.push(entry);
    if (this.history.length > 300) this.history.shift();
    this.bus.emit('entry', entry);
  }

  subscribe(listener: (event: Entry) => void) {
    this.bus.on('entry', listener);
    return () => this.bus.off('entry', listener);
  }

  recent(project: string, visible: Set<string>) {
    const events = this.history.filter(e => 'projectId' in e && e.projectId === project &&
      (!('sessionId' in e) || visible.has(e.sessionId)));
    const spans = events.filter(e => 'durationMs' in e);
    let curated = 0;
    for (const [id, count] of this.curated.get(project) ?? []) if (visible.has(id)) curated += count;
    return { events, spans, curated };
  }
}
