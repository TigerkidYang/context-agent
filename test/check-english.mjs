import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const switchLink = '<a href="README.zh-CN.md">Simplified Chinese</a>';
const decoder = new TextDecoder('utf-8', { fatal: true });

for (const file of files) {
  if (file === 'README.zh-CN.md') continue;
  const bytes = readFileSync(file);
  // Like Git, treat a NUL in the first 8 KiB as a binary file.
  if (bytes.subarray(0, 8192).includes(0)) continue;
  const text = decoder.decode(bytes);
  if (file === 'README.md') {
    if (!text.includes(switchLink)) throw Error('README.md must link to README.zh-CN.md');
  }
  for (const [index, line] of text.split('\n').entries()) {
    if (/[\u4e00-\u9fff]/u.test(line)) {
      console.error(file + ':' + (index + 1) + ' contains CJK text');
      process.exitCode = 1;
    }
  }
}
