import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { normalizePath, isAncestor, roots, safeDir } from '../dist/platform/paths.js';
import { gitProbe } from '../dist/platform/git.js';
import { hashKey } from '../dist/model/types.js';

test('normalization preserves components and decodes only once', () => {
  assert.equal(normalizePath('\\\\?\\c:\\Work\\Foo\\'), 'C:/Work/Foo');
  assert.equal(normalizePath('\\\\?\\UNC\\Host\\Share\\Foo'), '//Host/Share/Foo');
  assert.equal(normalizePath('file:///c%3A/A%20B/%2520'), 'C:/A B/%20');
  assert.equal(normalizePath('file://server/share/A'), '//server/share/A');
  assert.equal(normalizePath('/Users/Me/./A/../Repo/'), '/Users/Me/Repo');
  assert.ok(isAncestor('C:/Foo', 'c:/Foo/Sub'));
  assert.ok(!isAncestor('C:/Foo', 'c:/Foobar'));
  assert.ok(!isAncestor('C:/Foo', 'c:/foo'));
  assert.equal(hashKey({ b: 2, a: 1 }), hashKey({ a: 1, b: 2 }));
  const hosts = roots({ CLAUDE_CONFIG_DIR: join(tmpdir(), 'example') });
  assert.throws(() => safeDir(join(hosts.claude, 'projects'), hosts));
});

test('synthetic linked checkout shares common-dir, distinct root and branch', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'unus-git-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const a = join(base, 'main'),
    b = join(base, 'linked'),
    admin = join(a, '.git', 'worktrees', 'linked');
  execFileSync('git', ['init', '-q', '-b', 'main', a]);
  mkdirSync(admin, { recursive: true });
  mkdirSync(b);
  writeFileSync(join(b, '.git'), 'gitdir: ' + normalizePath(admin) + '\n');
  writeFileSync(join(admin, 'commondir'), '../..\n');
  writeFileSync(join(admin, 'gitdir'), normalizePath(join(b, '.git')) + '\n');
  writeFileSync(join(admin, 'HEAD'), 'ref: refs/heads/demo\n');
  const probe = gitProbe();
  assert.equal(probe(base).kind, 'directory');
  assert.equal(probe(a).kind, 'git');
  assert.equal(probe(a).id, probe(b).id);
  assert.notEqual(probe(a).worktrees[0].id, probe(b).worktrees[0].id);
  assert.equal(probe(b).worktrees[0].branch, 'demo');
  assert.equal(probe(b), probe(b));
});
