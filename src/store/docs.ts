import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rejectLink } from '../platform/paths.js';

function root(dir: string, project: string) {
  if (!/^[a-f0-9]{64}$/.test(project)) throw Error('Invalid project');
  const parent = join(dir, 'projects'),
    base = join(parent, project);
  for (const path of [dir, parent, base]) rejectLink(path);
  return base;
}

function docPath(dir: string, project: string, name: string) {
  let path = root(dir, project);
  if (!name.endsWith('.md')) throw Error('Invalid document');
  for (const segment of name.split('/')) {
    // Reject Windows device names, alternate streams and trailing-dot aliases on all hosts.
    if (
      !segment ||
      /[\\:\x00-\x1f<>?"*|]|[. ]$/.test(segment) ||
      /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(segment)
    )
      throw Error('Invalid document');
    path = join(path, segment);
    rejectLink(path);
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Error('Invalid document');
  return path;
}

export function listDocs(dir: string, project: string) {
  const base = root(dir, project);
  const docs: { path: string; size: number; mtimeMs: number }[] = [];
  function visit(prefix: string) {
    for (const entry of readdirSync(join(base, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) visit(path + '/');
      else if (entry.isFile() && path.endsWith('.md')) {
        const { size, mtimeMs, nlink } = lstatSync(join(base, path));
        if (nlink === 1) docs.push({ path, size, mtimeMs });
      }
    }
  }
  if (existsSync(base)) visit('');
  return docs.sort((a, b) => a.path.localeCompare(b.path));
}

export function readDoc(dir: string, project: string, name: string) {
  const path = docPath(dir, project, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

export function writeDoc(dir: string, project: string, name: string, body: string) {
  atomicWrite(docPath(dir, project, name), body);
}

export function coldPaths(dir: string, project: string) {
  const cache = join(root(dir, project), '.cold-start.txt');
  rejectLink(cache);
  return { cache, overview: docPath(dir, project, 'OVERVIEW.md') };
}

export function atomicWrite(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = join(dirname(path), '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Milestone 1 compatibility for sync and existing readers.
export function ensureIndex(dir: string, project: string) {
  if (!existsSync(docPath(dir, project, 'index.md')))
    writeDoc(dir, project, 'index.md', '# [项目目标与文档导航](OVERVIEW.md)\n');
}
