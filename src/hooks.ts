import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

export function hooksConfig(dir: string, agent: string) {
  const quote = (value: string) =>
    process.platform === 'win32' ? '"' + value + '"' : "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const hook = fileURLToPath(new URL('./entry/hook.js', import.meta.url));
  // Hook hosts do not inherit the environment of a desktop-started daemon.
  const options = [quote(hook), '--agent', agent, '--data-dir', quote(resolve(dir))].join(' ');
  let command = quote(process.execPath) + ' ' + options;
  if (process.versions.electron) {
    if (process.platform !== 'win32') command = 'ELECTRON_RUN_AS_NODE=1 ' + command;
    else if (process.env.PATH?.split(';').some(p => p && existsSync(resolve(p, 'node.exe'))))
      command = 'node ' + options;
    else {
      // Keep the environment assignment and path quoting inside PowerShell on every host shell.
      const argv = [process.execPath, hook, '--agent', agent, '--data-dir', resolve(dir)]
        .map(s => "'" + s.replaceAll("'", "''") + "'").join(' ');
      const script = "$env:ELECTRON_RUN_AS_NODE='1'; & " + argv + '; exit $LASTEXITCODE';
      command = 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
        Buffer.from(script, 'utf16le').toString('base64');
    }
  }
  if (agent === 'antigravity') {
    const rules = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
    return { 'context-agent': { SessionStart: rules, PreInvocation: rules } };
  }
  const rules = [{ hooks: [{ type: 'command', command }] }];
  return { hooks: { SessionStart: rules, UserPromptSubmit: rules } };
}
