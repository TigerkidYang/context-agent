import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, chmodSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rejectLink } from '../platform/paths.js';

export interface Tokens {
  clientId: string;
  subject: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}
interface Secrets {
  hostId?: string;
  oauthGeneration?: number;
  oauth?: Tokens;
  api?: { endpoint: string; key: string };
}

export function credentials(dir: string): Secrets {
  const file = join(dir, 'secrets.json');
  rejectLink(file);
  try {
    const data: Secrets = JSON.parse(readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        (data.oauthGeneration !== undefined &&
          (!Number.isSafeInteger(data.oauthGeneration) || data.oauthGeneration < 0))) throw Error();
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw Error('Cannot read credentials');
  }
}

// Windows ignores POSIX mode bits. Restrict the empty temporary file before
// writing any secret, without changing inherited permissions on unrelated data.
function restrictWindows(file: string) {
  const system = join(process.env.SystemRoot!, 'System32');
  const options = { windowsHide: true, encoding: 'utf8' as const };
  const user = execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
  const sid = user.match(/S-1-[0-9-]+/)?.[0];
  if (!sid) throw Error('Cannot identify credential owner');
  execFileSync(join(system, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', '*' + sid + ':(F)'], options);
}

export function assertNoEmbeddedSecret(fields: (string | undefined)[], saved: Secrets, ...extra: unknown[]) {
  for (const secret of [...extra, saved.api?.key, saved.oauth?.accessToken, saved.oauth?.refreshToken]) {
    if (typeof secret === 'string' && secret && fields.some(s => s === secret || (secret.length >= 8 && s?.includes(secret))))
      throw Error('Credential in public settings');
  }
}

type Changes = Omit<Secrets, 'oauthGeneration'>;

// SQLite supplies a cross-process writer lock with bounded retries and automatic
// release on process exit. The lock database never contains credential data.
export function updateCredentials(dir: string,
  patch: Changes | ((current: Readonly<Secrets>) => Changes),
  expectedGeneration?: number, commitConfig?: () => void) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = join(dir, 'secrets.lock');
  rejectLink(path);
  const lock = new DatabaseSync(path);
  try {
    lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const current = credentials(dir);
    const generation = current.oauthGeneration ?? 0;
    if (expectedGeneration !== undefined && generation !== expectedGeneration) throw Error('Session changed');
    const changes = typeof patch === 'function' ? patch(current) : patch;
    const oauthGeneration = generation + Number(Object.hasOwn(changes, 'oauth'));
    if (!Number.isSafeInteger(oauthGeneration)) throw Error('Invalid credential generation');
    const next = { ...current, ...changes, oauthGeneration };
    const changed = Object.keys(changes).length > 0;
    if (changed) writeCredentials(dir, next);
    try {
      commitConfig?.();
    } catch (error) {
      if (changed) writeCredentials(dir, { ...current, oauthGeneration });
      throw error;
    }
    return next;
  } finally {
    lock.close();
  }
}

function writeCredentials(dir: string, next: Secrets) {
  const tmp = join(dir, randomUUID() + '.tmp');
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try {
      if (process.platform === 'win32') restrictWindows(tmp);
      writeFileSync(fd, JSON.stringify(next));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(dir, 'secrets.json'));
  } finally {
    rmSync(tmp, { force: true });
  }
}
