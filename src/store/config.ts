import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, posix, resolve } from 'node:path';
import { canonical, isAncestor, normalizePath, rejectLink, safeDir } from '../platform/paths.js';
import { gitProbe } from '../platform/git.js';
import { agents as all, hashKey, type Agent, type Project } from '../model/types.js';

export interface ProjectConfig {
  name: string;
  paths: string[];
  agents: Agent[];
}
export interface ModelConfig {
  authMode: 'api-key' | 'openai-oauth';
  backend: 'openai-responses' | 'openai-chat' | 'anthropic-messages';
  model?: string;
  baseUrl?: string;
  oauthClientId?: string;
}

export function clientId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._~-]{1,256}$/.test(value))
    throw Error('Invalid OpenAI client ID');
  return value;
}

export function validateModel(m: ModelConfig) {
  if (!['api-key', 'openai-oauth'].includes(m.authMode) ||
      !['openai-responses', 'openai-chat', 'anthropic-messages'].includes(m.backend) ||
      Object.keys(m).some(k => !['authMode', 'backend', 'model', 'baseUrl', 'oauthClientId'].includes(k)) ||
      (m.authMode === 'openai-oauth' && (m.backend !== 'openai-responses' || m.baseUrl !== undefined)))
    throw Error('Invalid model settings');
  for (const value of [m.model, m.baseUrl]) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 2048 || /[\s\x00-\x1f]/.test(value)))
      throw Error('Invalid model settings');
  }
  if (m.oauthClientId !== undefined) clientId(m.oauthClientId);
  return m;
}

export interface AppConfig {
  model?: ModelConfig;
  projects: ProjectConfig[];
}

const key = (p: string) => /^(?:[a-z]:\/|\/\/)/i.test(p) ? p.toLowerCase() : p;
function absolute(input: string, relative = false) {
  if (!input || input.includes('\0')) throw Error('Invalid path');
  let p = normalizePath(input);
  if (!/^(?:[a-z]:)?\//i.test(p)) {
    if (!relative) throw Error('Invalid path');
    p = normalizePath(resolve(p));
  }
  return p;
}
function local(p: string) {
  if (p.startsWith('//') || (process.platform === 'win32') !== /^[a-z]:\//i.test(p)) return p;
  return normalizePath(canonical(p));
}

export function readConfig(dir: string): AppConfig {
  const file = join(dir, 'config.json');
  rejectLink(file);
  let config: AppConfig;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { projects: [] };
    throw e;
  }
  return validate(config);
}

function validate(config: AppConfig) {
  if (config.model !== undefined) validateModel(config.model);
  const used = new Set<string>();
  if (!Array.isArray(config.projects)) throw Error('Invalid config');
  for (const p of config.projects) {
    if (!p.name.trim() || !Array.isArray(p.paths) || !p.paths.length ||
        !Array.isArray(p.agents) || !p.agents.every(a => all.includes(a)))
      throw Error('Invalid config');
    p.paths = p.paths.map(path => absolute(path));
    for (const path of p.paths) {
      if (used.has(key(path))) throw Error('Duplicate path');
      used.add(key(path));
    }
  }
  return config;
}

export function projectCommand(dir: string, action: string, args: string[], opts: {
  name?: string; agents?: string; path?: string[];
}) {
  dir = safeDir(dir);
  const config = readConfig(dir);
  if (action === 'list' && !args.length) return config;
  const [input, ...extra] = args;
  if (!input) throw Error('usage');
  const paths = [input, ...(opts.path ?? []), ...extra].map(p => local(absolute(p, true)));
  const matches = config.projects.filter(p =>
    p.name === (action === 'remove' ? input : opts.name) ||
    p.paths.some(path => paths.some(v => key(v) === key(path))));
  if (matches.length > 1) throw Error('Ambiguous project');
  const [project] = matches;
  if (action === 'remove' && args.length === 1) {
    if (!project) throw Error('Unknown project');
    config.projects.splice(config.projects.indexOf(project), 1);
  } else if (action === 'add') {
    const name = (opts.name ?? project?.name ?? posix.basename(paths[0])).trim();
    const agents = opts.agents === undefined ? project?.agents ?? all :
      [...new Set(opts.agents.split(',').map(a => a.trim() as Agent))];
    if (!name || !agents.every(a => all.includes(a)) ||
        config.projects.some(p => p !== project && p.name === name)) throw Error('usage');
    const entry = project ?? { name, paths: [], agents };
    for (const path of paths)
      if (!entry.paths.some(v => key(v) === key(path))) entry.paths.push(path);
    Object.assign(entry, { name, agents });
    if (!project) config.projects.push(entry);
  } else throw Error('usage');
  return saveConfig(dir, config);
}

export function saveConfig(dir: string, config: AppConfig) {
  validate(config);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, randomUUID() + '.tmp');
  try {
    writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    // Windows can briefly deny replacement while a daemon or MCP reader has
    // config.json open. Keep the old allowlist intact until the rename succeeds.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, join(dir, 'config.json'));
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== 'win32' || attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY'))
          throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2 ** attempt);
      }
    }
  } finally {
    rmSync(tmp, { force: true });
  }
  return config;
}

// Resolve Git identity once, outside the hook path. Explicit subdirectories stay isolated.
export function policy(config: AppConfig, selected: Agent[]) {
  const probe = gitProbe();
  const ids: string[] = [];
  const bindings = config.projects.flatMap(({ paths, agents }) => {
    const roots = paths.map(p => local(absolute(p)));
    const anchor = roots[0];
    const git = probe(anchor);
    const project: Project = key(git.worktrees[0].rootPath) === key(anchor) ? git :
      { id: hashKey('directory', anchor), anchorPath: anchor, kind: 'directory', worktrees: [] };
    ids.push(project.id);
    return roots.map(rootPath => ({
      agents, rootPath,
      project: { ...project, worktrees: [{
        id: hashKey(project.id, rootPath), rootPath, branch: probe(rootPath).worktrees[0].branch,
      }] },
    }));
  }).sort((a, b) => b.rootPath.length - a.rootPath.length);
  const agents = selected.filter(a => bindings.some(b => b.agents.includes(a)));
  const find = (path: string) => bindings.find(b => isAncestor(key(b.rootPath), key(path)));
  function match(agent: Agent, candidates: unknown[]) {
    if (!agents.includes(agent)) return;
    for (const value of candidates) {
      if (!value || typeof value !== 'string') continue;
      try {
        const cwd = local(absolute(value));
        const binding = find(cwd);
        if (binding?.agents.includes(agent)) return { cwd, project: binding.project };
      } catch { /* untrusted host path */ }
    }
  }
  const paths = (agent: Agent) => bindings.filter(b => b.agents.includes(agent)).map(b => b.rootPath);
  const projectAgents = (id: string) => config.projects[ids.indexOf(id)]?.agents ?? [];
  return { ids, agents, match, paths, projectAgents, count: config.projects.length,
    projects: new Set(bindings.filter(b => b.agents.some(a => agents.includes(a))).map(b => b.project.id)) };
}
export type Policy = ReturnType<typeof policy>;
