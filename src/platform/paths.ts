import { homedir } from 'node:os';
import { posix, resolve, dirname, basename, join } from 'node:path';
import { existsSync, realpathSync, lstatSync } from 'node:fs';

export function roots(env = process.env, home = homedir()) {
  const config = process.platform === 'win32' ? env.APPDATA || join(home, 'AppData/Roaming') :
    process.platform === 'darwin' ? join(home, 'Library/Application Support') :
    env.XDG_CONFIG_HOME || join(home, '.config');
  return {
    cursor: resolve(env.CURSOR_HOME || join(home, '.cursor')),
    cursorStorage: resolve(env.CURSOR_GLOBAL_STORAGE || join(config, 'Cursor/User/globalStorage')),
    claude: resolve(env.CLAUDE_CONFIG_DIR || join(home, '.claude')),
    codex: resolve(env.CODEX_HOME || join(home, '.codex')),
    antigravity: resolve(env.ANTIGRAVITY_HOME || join(home, '.gemini/antigravity')),
    opencode: resolve(env.XDG_DATA_HOME || join(home, '.local/share'), 'opencode'),
  };
}
export const defaultDir = resolve(process.env.UNUS_DATA_DIR || join(homedir(), '.unus'));

export function normalizePath(input: string): string {
  let p = input;
  if (/^file:\/\//i.test(p)) {
    const url = new URL(p);
    p = (url.hostname ? '//' + url.hostname : '') + decodeURIComponent(url.pathname);
    p = p.replace(/^\/([a-z]:\/)/i, '$1');
  }
  p = p
    .replaceAll('\\', '/')
    .replace(/^\/\/\?\/UNC\//i, '//')
    .replace(/^\/\/\?\//, '');
  const root = p.match(/^([a-z]:)\/|^(\/\/[^/]+\/[^/]+)(?:\/|$)/i);
  const prefix = root?.[1]?.toUpperCase() ?? root?.[2] ?? '';
  const rest = posix.normalize(root ? '/' + p.slice(root[0].length) : p);
  return prefix + (rest === '/' && !root?.[2] ? '/' : rest.replace(/\/$/, ''));
}

export function isAncestor(parent: string, child: string) {
  const a = normalizePath(parent),
    b = normalizePath(child);
  return a === b || b.startsWith(a.endsWith('/') ? a : a + '/');
}

export function canonical(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  if (dirname(path) === path) throw Error('Unresolved root');
  return join(canonical(dirname(path)), basename(path));
}

export function safeDir(dir: string, hosts = roots()) {
  const target = canonical(resolve(dir));
  const key = (s: string) => (process.platform === 'linux' ? s : s.toLowerCase());
  for (const root of Object.values(hosts)) {
    if (isAncestor(key(canonical(root)), key(target))) throw Error('Protected host directory');
  }
  return target;
}

export function rejectLink(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1))) throw Error('Unsafe link');
}
