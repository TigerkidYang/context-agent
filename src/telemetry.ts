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
  private curated = new Map<string, number>();
  private history: Entry[] = [];

  publish(event: Activity) {
    if (event.type === 'curate_done')
      this.curated.set(event.projectId, (this.curated.get(event.projectId) ?? 0) + 1);
    const entry = { ...event, atMs: Date.now() };
    this.history.push(entry);
    if (this.history.length > 300) this.history.shift();
    this.bus.emit('entry', entry);
  }

  subscribe(listener: (event: Entry) => void) {
    this.bus.on('entry', listener);
    return () => this.bus.off('entry', listener);
  }

  recent(project: string) {
    const events = this.history.filter(e => 'projectId' in e && e.projectId === project);
    const spans = events.filter(e => 'durationMs' in e);
    return { events, spans, curated: this.curated.get(project) ?? 0 };
  }
}
