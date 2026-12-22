import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export function hooksConfig(dir: string, agent: string) {
  const quote = (value: string) =>
    process.platform === 'win32' ? '"' + value + '"' : "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const hook = fileURLToPath(new URL('./entry/hook.js', import.meta.url));
  // Hook hosts do not inherit the environment of a desktop-started daemon.
  const nodeMode = process.versions.electron
    ? process.platform === 'win32' ? 'set "ELECTRON_RUN_AS_NODE=1" && ' : 'ELECTRON_RUN_AS_NODE=1 '
    : '';
  const command = nodeMode + [
    quote(process.execPath),
    quote(hook),
    '--agent',
    agent,
    '--data-dir',
    quote(resolve(dir)),
  ].join(' ');
  if (agent === 'antigravity') {
    const rules = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
    return { 'context-agent': { SessionStart: rules, PreInvocation: rules } };
  }
  const rules = [{ hooks: [{ type: 'command', command }] }];
  return { hooks: { SessionStart: rules, UserPromptSubmit: rules } };
}
