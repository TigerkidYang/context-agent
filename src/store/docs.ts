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
  const parts = name.split('/');
  for (const [i, segment] of parts.entries()) {
    // Reject Windows device names, alternate streams and trailing-dot aliases on all hosts.
    if (
      !segment ||
      /[\\:\x00-\x1f<>?"*|]|[. ]$/.test(segment) ||
      /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(segment)
    )
      throw Error('Invalid document');
    path = join(path, segment);
    rejectLink(path);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (i < parts.length - 1) {
      if (/^overview\.md$/i.test(segment) || (stat && !stat.isDirectory())) throw Error('Invalid document');
    } else if (stat && !stat.isFile()) throw Error('Invalid document');
  }
  return path;
}

export function docMtime(dir: string, project: string, name: string) {
  return lstatSync(docPath(dir, project, name), { throwIfNoEntry: false })?.mtimeMs ?? null;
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

const priority = /决策|决定|拍板|约束|必须|禁止|不得|契约|最新|变更|进展|已完成|上线|\b(?:decisions?|constraints?|must|required|never|contracts?|latest|changes?|updated?|progress|approved)\b/i;
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const meta = /^(?:#{1,6}|[-*+]|\d+[.)])?\s*\*{0,2}(?:new implementation focus|current focus|scope|status|progress)\b/i;
const core = /决策|决定|契约|约束|架构|\b(?:decisions?|constraints?|contracts?|architecture)\b/i;
function importance(text: string) {
  if (meta.test(text)) return -1;
  if (core.test(text)) return /\b(?:latest|current)\b|最新|生效/i.test(text) ? 4 : 3;
  if (/最新|当前生效|刚刚|\b(?:latest|current|newly)\b/i.test(text)) return 2;
  return priority.test(text) ? 1 : 0;
}

const ref = '`?[a-f0-9]{64}`?';
const attribution = new RegExp(
  String.raw`(?:(?:\bsource|来源|出处)[:：]\s*)?(?:session(?:Id)?[:=]?\s*)?${ref}(?:[,\s]+event(?:Id)?[:=]?\s*${ref})?\.?$`, 'i',
);

// Rank whole entries, then restore document order so related facts stay together.
export function docExcerpt(text: string, limit: number) {
  const entries: { body: string; rank: number; index: number }[] = [];
  const seen = new Set<string>();
  let section = 0;
  function add(body: string) {
    if (!body || body.length > limit || seen.has(body)) return;
    seen.add(body);
    const rank = 4 * importance(body) + 2 * section +
      Number(/^(?:[-*+]|\d+[.)])\s/.test(body));
    entries.push({ body, rank, index: entries.length });
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .trimEnd()
      .replace(/<\/?context-agent-note\b[^>]*>|\[\/?CA\b[^\]]*\]/gi, '')
      .replace(/[（(]\s*(?:(?:source|来源|出处)[:：]|session\s+`?[a-f0-9]{64})[^()（）]*[）)]/gi, '')
      .replace(/\bsource[:：]\s*\(?(?:events?|turns?|sessions?)\b.*$/i, '')
      .replace(/\s*\(ref:\s*[a-f0-9]{6,12}(?:\/[a-f0-9]{6,12})?\)/gi, '')
      .replace(attribution, '')
      .replace(/`?\b[a-f0-9]{64}\b`?/gi, '')
      .trimEnd()
      .replace(/(?:\s+[-|—–]|[,;|—–]|\s+\(\s*\))$/, '')
      .replace(/\s+([.。])$/, '$1')
      .replace(/([.。])[.。]$/, '$1')
      .replace(/^(\s*(?:[-*+]\s+)?)(?:\*\*)?Constraint:(?:\*\*)?\s*(.+)$/i, '$1Recorded project constraint: “$2”')
      .trim();
    if (/^#{1,6}(?:\s|$)/.test(line)) {
      section = importance(line);
      continue;
    }
    if (/^(?:(?:[-*+]|\d+[.)])\s+)?(?:(?:\*\*)?(?:文档索引|doc(?:umentation)?\s+index\b)|`?(?:OVERVIEW|decisions|index)\.md`?\s*[：:—–-])/i.test(line)) continue;
    const plain = line.replace(/!?\[[^\]]*\]\([^)]+\)|https?:\/\/\S+/gi, '')
      .replace(/^(?:[-*+]|\d+[.)])\s*/, '').trim();
    if (!/[\p{L}\p{N}]/u.test(plain)) continue;
    if (line.length <= limit) add(line);
    else for (const { segment } of sentences.segment(line)) add(segment.trim());
  }
  const selected: typeof entries = [];
  for (const entry of entries.sort((a, b) => b.rank - a.rank)) {
    if (entry.body.length > limit) continue;
    selected.push(entry);
    limit -= entry.body.length + 1;
    if (limit <= 0) break;
  }
  return selected.sort((a, b) => a.index - b.index).map(e => e.body).join('\n');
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
