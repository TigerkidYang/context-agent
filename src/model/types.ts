import { createHash } from 'node:crypto';

const capabilities = { ingest: true, push: true, pull: true };
export const AGENTS = [
  { id: 'claude', name: 'Claude Code', badge: 'CC', defaultEnabled: true, capabilities },
  { id: 'codex', name: 'Codex', badge: 'CX', defaultEnabled: true, capabilities },
  { id: 'antigravity', name: 'Antigravity', badge: 'AG', defaultEnabled: true, capabilities },
  { id: 'opencode', name: 'OpenCode', badge: 'OC', defaultEnabled: false, capabilities },
  { id: 'cursor', name: 'Cursor', badge: 'CU', defaultEnabled: false, capabilities },
] as const;
export type Agent = typeof AGENTS[number]['id'];
export const agents = AGENTS.map(a => a.id);
export function isAgent(value: unknown): value is Agent {
  return AGENTS.some(a => a.id === value);
}

export type Activity = 'unknown' | 'active' | 'waiting' | 'idle' | 'ended' | 'error';

export interface Project {
  id: string; // SHA-256(kind + normalizedAnchor)
  kind: 'git' | 'directory';
  anchorPath: string; // Canonical Git common directory or non-Git root
  worktrees: {
    id: string;
    rootPath: string;
    branch: string | null;
  }[];
}

export interface Session {
  id: string; // SHA-256(agent + profileRoot + nativeId + lane)
  agent: Agent;
  nativeId: string;
  lane: string; // 'main' or subagent ID
  projectId: string | null;
  worktreeId: string | null;
  cwd: string | null;
  workspaceRoots: string[]; // Workspace roots for multi-root hosts such as Antigravity
  parentSessionId?: string; // Confirmed parent or fork relationship
  activity: Activity;
  epoch: number; // Increment after clear or compaction to reassess context
  lastEventAt: number | null;
  focus: SessionFocus; // Compact working memory
}

export interface SessionFocus {
  intent: string; // Primary goal of the last 1–3 turns
  topics: string[]; // Up to 16 related topics
  files: string[]; // Up to 32 relative paths recently read or written
  updatedAt: number;
}

export type EventKind =
  | 'user_input'
  | 'assistant_reply'
  | 'tool_call'
  | 'tool_result'
  | 'command'
  | 'file_change'
  | 'boundary' // turn_start / turn_end / compact / clear
  | 'status'
  | 'system'
  | 'error';

export interface FileTouch {
  path: string; // Normalized path relative to the worktree root
  op: 'read' | 'write' | 'delete' | 'unknown';
  evidence: 'intent' | 'reported' | 'verified';
}

export interface SourceRef {
  sourceId: string;
  messageId?: string;
  locator: string; // Examples include jsonl:offset:len and sqlite:table:pk
  hash: string;
}

export interface UnifiedEvent {
  id: string; // Stable logical ID = SHA-256(sessionId + nativeKey + slot)
  rev: number; // Increment on substantive content changes
  seq: number; // Locally increasing consumer cursor
  sessionId: string;
  agent: Agent;
  projectId: string | null;
  worktreeId: string | null;
  turnId: string | null;
  kind: EventKind;
  role: 'user' | 'assistant' | 'tool' | 'system' | 'developer' | 'unknown';
  origin: 'human' | 'model' | 'tool' | 'platform' | 'injected' | 'unknown';
  visibility: 'digest' | 'evidence' | 'index' | 'quarantine';
  occurredAt: number | null;
  observedAt: number;
  text?: string; // Redacted and limited to 16 KiB for text or 2 KiB for tool results
  files: FileTouch[];
  meta: Record<string, unknown>; // Allowed metadata such as model, exitCode, callId and usage
  refs: SourceRef[];
}

export interface TurnView {
  sessionId: string;
  turnId: string;
  complete: boolean;
  intent: string[]; // Trusted user intent with event IDs
  actions: string[]; // Consolidated file and command actions
  outcomes: string[]; // Conclusions, test results or failure summaries
  eventIds: string[]; // Original event IDs for provenance
}

export function hashKey(...parts: unknown[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(parts, (_, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((k) => [k, value[k]]),
            )
          : value,
      ),
    )
    .digest('hex');
}
