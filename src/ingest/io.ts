import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

// Keep SQLite's WAL index and all locks off host files. Retry a moving snapshot.
export function snapshot<T>(dir: string, path: string, read: (db: DatabaseSync) => T): T {
  const tmp = mkdtempSync(join(dir, '.read-')),
    copy = join(tmp, 'snapshot.db');
  const stamp = (s: string) => {
    const st = statSync(path + s, { bigint: true, throwIfNoEntry: false });
    return st && [st.ino, st.size, st.mtimeNs].join(':');
  };
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = stamp('');
      if (stamp('-journal')) throw Error('Pending rollback journal');
      copyFileSync(path, copy);
      // A WAL append during a large main-file copy is safe. A checkpoint that
      // changes the main file, or a WAL change during its own copy, needs retry.
      rmSync(copy + '-wal', { force: true });
      const wal = stamp('-wal');
      if (wal) copyFileSync(path + '-wal', copy + '-wal');
      if (stamp('-wal') !== wal || stamp('') !== before || stamp('-journal')) continue;
      const db = new DatabaseSync(copy, { readOnly: true, allowExtension: false });
      try {
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
        return read(db);
      } finally {
        db.close();
      }
    }
    throw Error('Source changed');
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function* walk(root: string, match: RegExp, onError: () => void = () => {}): Generator<string> {
  if (!existsSync(root)) return;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    onError();
    return;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* walk(path, match, onError);
    else if (entry.isFile() && match.test(entry.name)) yield path;
  }
}
export function checksum(data: Buffer | string) {
  return createHash('sha256').update(data).digest('hex');
}

// Host rows are untrusted. Only explicitly selected fields leave the adapters.
export type Row = Record<string, any>;
export function parse(raw: unknown): Row | undefined {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    /* malformed input */
  }
}
export function string(v: unknown) {
  return typeof v === 'string' ? v : '';
}
export function body(v: unknown): string {
  return Array.isArray(v)
    ? v
        .filter((b) => ['text', 'input_text', 'output_text'].includes(b?.type))
        .map((b) => string(b.text))
        .join('\n')
    : string(v);
}
export function redact(v: string, bytes: number) {
  const clean = v
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
      '[redacted]',
    )
    .replace(/\b(?:Bearer\s+|sk-|gh[pousr]_|github_pat_|AKIA)[\w.+/=-]+/gi, '[redacted]')
    .replace(
      /((?:password|passwd|secret|authorization|api[_-]?key|(?:access[_-]?)?token)["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;]+)/gi,
      '$1[redacted]',
    )
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@');
  const buf = Buffer.from(clean);
  return buf.length <= bytes
    ? clean
    : buf
        .subarray(0, bytes)
        .toString()
        .replace(/\uFFFD$/, '');
}

export function lines(
  path: string,
  previous: Row,
  accept: (line: Buffer, offset: number, state: Row) => boolean,
) {
  const fd = openSync(path, 'r');
  try {
    const { ino, birthtimeMs, size, mtimeMs } = fstatSync(fd);
    const mark = (offset: number) => {
      const b = Buffer.alloc(Math.min(4096, offset));
      readSync(fd, b, 0, b.length, offset - b.length);
      return checksum(b);
    };
    const resume =
      previous.ino === ino &&
      previous.birthtimeMs === birthtimeMs &&
      size >= previous.offset &&
      (size !== previous.size || mtimeMs === previous.mtimeMs) &&
      previous.mark === mark(previous.offset);
    let offset = resume ? previous.offset : 0,
      pos = offset;
    const state: Row = resume ? previous.state : {};
    const parts: Buffer[] = [];
    let length = 0;
    scan: while (pos < size) {
      const buf = Buffer.allocUnsafe(Math.min(size - pos, 256 * 1024));
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      for (let start = 0; start < n; ) {
        const end = buf.subarray(0, n).indexOf(10, start);
        const part = buf.subarray(start, end < 0 ? n : end);
        length += part.length;
        if (length <= 32 * 1024 * 1024) parts.push(part);
        if (end < 0) break;
        const line =
          length > 32 * 1024 * 1024
            ? Buffer.alloc(0)
            : parts.length === 1
              ? parts[0]
              : Buffer.concat(parts);
        if (!accept(line, offset, state)) break scan;
        parts.length = length = 0;
        start = end + 1;
        offset = pos + start;
      }
      pos += n;
    }
    return { ino, birthtimeMs, size, mtimeMs, offset, mark: mark(offset), state };
  } finally {
    closeSync(fd);
  }
}
