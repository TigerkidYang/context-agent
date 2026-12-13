import { createHash } from 'node:crypto';

export type Agent = 'claude' | 'codex' | 'antigravity' | 'opencode';

export type Activity = 'unknown' | 'active' | 'waiting' | 'idle' | 'ended' | 'error';

export interface Project {
  id: string; // SHA-256(kind + normalizedAnchor)
  kind: 'git' | 'directory';
  anchorPath: string; // Git common-dir 或非 Git 根目录（规范化路径）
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
  lane: string; // 'main' 或子代理标识
  projectId: string | null;
  worktreeId: string | null;
  cwd: string | null;
  workspaceRoots: string[]; // 多根工作区列表（如 Antigravity）
  parentSessionId?: string; // 确认的父子 / fork 关系
  activity: Activity;
  epoch: number; // clear / compact 后递增，用于重评认知
  lastEventAt: number | null;
  focus: SessionFocus; // 当前工作焦点（精简工作记忆）
}

export interface SessionFocus {
  intent: string; // 最近 1-3 轮的核心目标
  topics: string[]; // 关联主题（上限 16）
  files: string[]; // 近期读写的关键文件相对路径（上限 32）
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
  path: string; // 相对 worktree 根的规范路径
  op: 'read' | 'write' | 'delete' | 'unknown';
  evidence: 'intent' | 'reported' | 'verified';
}

export interface SourceRef {
  sourceId: string;
  locator: string; // 例如 "jsonl:offset:len" 或 "sqlite:table:pk"
  hash: string;
}

export interface UnifiedEvent {
  id: string; // 稳定逻辑 ID：SHA-256(sessionId + nativeKey + slot)
  rev: number; // 内容发生实质修订时递增
  seq: number; // 本地自增消费游标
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
  text?: string; // 脱敏并限长（正文 <=16KiB，工具结果 <=2KiB）
  files: FileTouch[];
  meta: Record<string, unknown>; // 白名单元数据（model、exitCode、callId、usage 等）
  refs: SourceRef[];
}

export interface TurnView {
  sessionId: string;
  turnId: string;
  complete: boolean;
  intent: string[]; // 可信用户意图（附 eventId）
  actions: string[]; // 合并后的关键文件/命令动作
  outcomes: string[]; // 结论、测试结果或失败摘要
  eventIds: string[]; // 供追溯的原始事件 ID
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
