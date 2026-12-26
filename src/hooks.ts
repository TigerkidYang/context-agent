import type { Agent } from './model/types.js';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

export function hooksConfig(dir: string, agent: Agent) {
  if (agent === 'opencode') {
    const plugin = new URL('./entry/opencode-plugin.js', import.meta.url);
    plugin.searchParams.set('data-dir', resolve(dir));
    plugin.searchParams.set('runtime', process.execPath);
    return { plugin: [plugin.href] };
  }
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
  if (agent === 'cursor')
    return { version: 1, hooks: { sessionStart: [{ command }], beforeSubmitPrompt: [{ command }] } };
  if (agent === 'antigravity') {
    const rules = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
    return { 'unus': { SessionStart: rules, PreInvocation: rules } };
  }
  const rules = [{ hooks: [{ type: 'command', command }] }];
  return { hooks: { SessionStart: rules, UserPromptSubmit: rules } };
}

export function mcpConfig(dir: string, agent: Agent) {
  const command = process.execPath;
  const args = [fileURLToPath(new URL('./entry/mcp.js', import.meta.url)),
    '--data-dir', resolve(dir), '--agent', agent];
  const env = process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : undefined;
  if (agent === 'codex') {
    return ['[mcp_servers.unus]', 'command = ' + JSON.stringify(command),
      'args = ' + JSON.stringify(args), ...(env ? ['env = { ELECTRON_RUN_AS_NODE = "1" }'] : [])].join('\n');
  }
  if (agent === 'opencode')
    return { mcp: { unus: { type: 'local', command: [command, ...args], environment: env } } };
  return { mcpServers: { unus: { command, args, env } } };
}
