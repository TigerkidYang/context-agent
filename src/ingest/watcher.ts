import { existsSync, readdirSync, statSync } from 'node:fs';
import { transcripts } from './cursor.js';
import { transcriptPath } from './antigravity.js';
import { join } from 'node:path';
import { roots } from '../platform/paths.js';
import type { Store } from '../store/db.js';
import type { Agent, UnifiedEvent } from '../model/types.js';
import type { Policy } from '../store/config.js';
import { checks, sync } from './sync.js';
import { walk } from './io.js';

function stamp(path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat ? [stat.ino, stat.mtimeMs, stat.size].join(':') : '';
}

export function watcher(store: Store, policy: Policy, notify: (event: UnifiedEvent) => void,
  onInitialIngest?: () => void) {
  const hosts = roots();
  const denied = new Set<string>();
  const signatures = new Map<Agent, Map<string, string>>();
  return () => {
    for (const agent of policy.agents) {
      const seen = signatures.get(agent) ?? new Map<string, string>();
      const root = hosts[agent];
      const next = new Map<string, string>();
      const changed = new Set<string>();
      for (const name of Object.keys(checks[agent])) {
        const path = join(agent === 'cursor' ? hosts.cursorStorage : root, name);
        const main = stamp(path);
        if (main) next.set(path, main + '/' + stamp(path + '-wal'));
      }
      if (agent === 'cursor')
        for (const path of transcripts(root)) next.set(path, stamp(path));
      if (agent === 'claude' || agent === 'codex') {
        const claude = agent === 'claude';
        for (const path of walk(
          join(root, claude ? 'projects' : 'sessions'),
          claude ? /\.jsonl$/ : /^rollout-.*\.jsonl$/,
        ))
          next.set(path, stamp(path));
      }
      if (agent === 'antigravity') {
        const brain = join(root, 'brain');
        if (existsSync(brain)) {
          for (const entry of readdirSync(brain, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const path = transcriptPath(brain, entry.name);
            const signature = stamp(path);
            if (signature) next.set(path, signature);
          }
        }
      }
      for (const [path, signature] of next) if (signature !== seen.get(path)) changed.add(path);
      if (agent === 'cursor' && changed.has(join(hosts.cursorStorage, 'state.vscdb'))) {
        // A composer can resolve an unchanged, previously locationless transcript.
        for (const path of next.keys()) if (path.endsWith('.jsonl')) changed.add(path);
      }
      if (!changed.size) {
        signatures.set(agent, next);
        continue;
      }
      const after = store.maxSeq();
      const initial = !signatures.has(agent);
      const stats = sync(store, { agents: [agent], hosts, changed, policy, denied, full: initial })[agent];
      if (initial && store.maxSeq() > after) onInitialIngest?.();
      if (!initial) for (const event of store.events({ after })) notify(event);
      if (!stats.errors) signatures.set(agent, next);
    }
  };
}
