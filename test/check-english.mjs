import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const switchLink = '<a href="README.zh-CN.md">\u7b80\u4f53\u4e2d\u6587</a>';
const decoder = new TextDecoder('utf-8', { fatal: true });

for (const file of files) {
  if (file === 'README.zh-CN.md') continue;
  const bytes = readFileSync(file);
  // Like Git, treat a NUL in the first 8 KiB as a binary file.
  if (bytes.subarray(0, 8192).includes(0)) continue;
  let text = decoder.decode(bytes);
  if (file === 'README.md') {
    if (!text.includes(switchLink)) throw Error('README.md must link to README.zh-CN.md');
    text = text.replace(switchLink, '');
  }
  for (const [index, line] of text.split('\n').entries()) {
    if (/[\u4e00-\u9fff]/u.test(line)) {
      console.error(file + ':' + (index + 1) + ' contains CJK text');
      process.exitCode = 1;
    }
  }
}
