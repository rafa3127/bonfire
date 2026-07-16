// The Astroneer console transport (ADR 0017 D2). The dedicated server's console is a plain TCP
// socket that accepts ONE client at a time: the password (when set) rides as the first
// `\n`-terminated line, each command is a `\n`-terminated line, responses are JSON separated by
// `\r\n`. Because of the single-client rule the transport is CONNECT-PER-COMMAND — open, auth,
// one line in, one answer out (or just a flush), close — so nothing in the platform ever squats
// the one slot. The interface is injectable; the real socket implementation is integration-only.

import { createConnection } from 'node:net';

export interface AstroneerConsole {
  // Send a command and resolve with the first `\r\n`-terminated JSON response.
  query(command: string): Promise<unknown>;
  // Fire-and-forget: resolve once the command is flushed. DSSaveGame/DSServerShutdown answer
  // nothing useful, and shutdown may close the socket from its side.
  send(command: string): Promise<void>;
}

export interface ConsoleOptions {
  host: string;
  port: number;
  password?: string;
  timeoutMs?: number; // per-command ceiling: connect + response
}

const DEFAULT_TIMEOUT_MS = 10_000;

/* v8 ignore start — real socket I/O, exercised by the integration test only (like defaultHttp) */
export function socketConsole(opts: ConsoleOptions): AstroneerConsole {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const preamble = (command: string): string =>
    opts.password === undefined ? `${command}\n` : `${opts.password}\n${command}\n`;

  return {
    query(command: string): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const socket = createConnection({ host: opts.host, port: opts.port });
        let buffer = '';
        let settled = false;
        const fail = (err: Error): void => {
          if (settled) return;
          settled = true;
          socket.destroy();
          reject(err);
        };
        socket.setTimeout(timeoutMs, () => fail(new Error(`astroneer console: '${command}' timed out after ${timeoutMs}ms`)));
        socket.on('error', (err) => fail(new Error(`astroneer console: ${err.message}`)));
        socket.on('connect', () => socket.write(preamble(command)));
        socket.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          const lineEnd = buffer.indexOf('\r\n');
          if (lineEnd === -1) return;
          const line = buffer.slice(0, lineEnd);
          try {
            const parsed: unknown = JSON.parse(line);
            settled = true;
            socket.destroy();
            resolve(parsed);
          } catch {
            fail(new Error(`astroneer console: '${command}' answered non-JSON: ${line.slice(0, 200)}`));
          }
        });
        socket.on('close', () => fail(new Error(`astroneer console: connection closed before '${command}' answered`)));
      });
    },

    send(command: string): Promise<void> {
      return new Promise((resolve, reject) => {
        const socket = createConnection({ host: opts.host, port: opts.port });
        let settled = false;
        const finish = (err?: Error): void => {
          if (settled) return;
          settled = true;
          socket.destroy();
          if (err === undefined) resolve();
          else reject(err);
        };
        socket.setTimeout(timeoutMs, () => finish(new Error(`astroneer console: '${command}' timed out after ${timeoutMs}ms`)));
        socket.on('error', (err) => finish(new Error(`astroneer console: ${err.message}`)));
        // Resolve once the line is flushed to the kernel — the server may close without answering.
        socket.on('connect', () => socket.write(preamble(command), () => finish()));
      });
    },
  };
}
/* v8 ignore stop */
