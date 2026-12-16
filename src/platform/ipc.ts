import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';

const limit = 256 * 1024;
export type Packet = Record<string, unknown>;

export function endpoint(dir: string) {
  if (process.platform !== 'win32') return join(dir, 'run', 'daemon.sock');
  const key = createHash('sha256').update(realpathSync.native(dir).toLowerCase()).digest('hex');
  return '\\\\.\\pipe\\context-agent-' + key;
}

export function receive(socket: Socket, handle: (message: Packet) => void) {
  let bytes = 0;
  const chunks: Buffer[] = [];
  function read(chunk: Buffer) {
    bytes += chunk.length;
    if (bytes > limit) return socket.destroy();
    chunks.push(chunk);
    if (!chunk.includes(10)) return;
    socket.off('data', read);
    try {
      const message = JSON.parse(Buffer.concat(chunks).toString());
      if (!message || typeof message !== 'object') return socket.destroy();
      handle(message);
    } catch {
      socket.destroy();
    }
  }
  socket.on('data', read);
}

export function requestIpc(dir: string, payload: Packet, timeoutMs: number, responseMs = timeoutMs): Promise<Packet | null> {
  return new Promise((resolve) => {
    let socket: Socket | undefined;
    let timer = setTimeout(() => finish(null), timeoutMs);
    function finish(result: Packet | null) {
      clearTimeout(timer);
      socket?.destroy();
      resolve(result);
    }
    try {
      const token = readFileSync(join(dir, 'run', 'ipc.token'), 'utf8').trim();
      const line = JSON.stringify({ ...payload, token, deadline: Date.now() + responseMs }) + '\n';
      if (!token || Buffer.byteLength(line) > limit) return finish(null);
      socket = createConnection(endpoint(dir));
      socket.on('error', () => finish(null)).once('close', () => finish(null));
      if (responseMs > timeoutMs) socket.once('data', () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(null), responseMs);
      });
      receive(socket, finish);
      socket.write(line);
    } catch {
      finish(null);
    }
  });
}
