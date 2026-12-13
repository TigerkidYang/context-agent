import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { hashKey, type Project } from '../model/types.js';
import { normalizePath } from './paths.js';

export function gitProbe() {
  const cache = new Map<string, Project>();
  return (directory: string): Project => {
    let cwd = normalizePath(directory);
    if (isAbsolute(cwd) && !cwd.startsWith('//') && existsSync(cwd)) {
      try {
        cwd = normalizePath(realpathSync.native(cwd));
      } catch {
        /* historical cwd */
      }
    }
    const found = cache.get(cwd);
    if (found) return found;
    const git = (...args: string[]) =>
      normalizePath(
        execFileSync('git', ['-C', cwd, ...args], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'ignore'],
          env: {
            ...process.env,
            GIT_DIR: undefined,
            GIT_WORK_TREE: undefined,
            GIT_COMMON_DIR: undefined,
            GIT_OPTIONAL_LOCKS: '0',
            GIT_TERMINAL_PROMPT: '0',
          },
        }).trimEnd(),
      );
    let rootPath = cwd,
      anchorPath = cwd,
      branch = null;
    let kind: Project['kind'] = 'directory';
    if (isAbsolute(cwd) && !cwd.startsWith('//') && existsSync(cwd)) {
      try {
        const top = git('rev-parse', '--show-toplevel');
        anchorPath = git('rev-parse', '--path-format=absolute', '--git-common-dir');
        rootPath = top;
        kind = 'git';
        const head = git('branch', '--show-current');
        branch = head === '.' ? null : head;
      } catch {
        /* missing git, historical directory or detached worktree */
      }
    }
    const id = hashKey(kind, anchorPath);
    const project = {
      id,
      kind,
      anchorPath,
      worktrees: [{ id: hashKey(id, rootPath), rootPath, branch }],
    };
    cache.set(cwd, project);
    return project;
  };
}
