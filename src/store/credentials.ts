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
  oauth?: Tokens;
  api?: { endpoint: string; key: string };
}

export function credentials(dir: string): Secrets {
  const file = join(dir, 'secrets.json');
  rejectLink(file);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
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

export function updateCredentials(dir: string, patch: Partial<Secrets>) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const next = { ...credentials(dir), ...patch };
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
