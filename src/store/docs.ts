import { mkdirSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rejectLink } from '../platform/paths.js';

export function writeDoc(dir: string, project: string, name: string, body: string) {
  if (
    !/^[a-f0-9]{64}$/.test(project) ||
    !/^(index|decisions|failures|active|archive|topics\/[\w-]+)\.md$/.test(name)
  )
    throw Error('Invalid document');
  const path = join(dir, 'projects', project, name);
  for (const folder of [join(dir, 'projects'), join(dir, 'projects', project), dirname(path)])
    rejectLink(folder);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function ensureIndex(dir: string, project: string) {
  if (!existsSync(join(dir, 'projects', project, 'index.md')))
    writeDoc(
      dir,
      project,
      'index.md',
      '# 项目索引\n\n## 项目目标\n\n## 核心约束\n\n## 主题目录\n\n[决策](decisions.md) · [进行中](active.md) · [失败记录](failures.md) · [归档](archive.md)\n',
    );
}
