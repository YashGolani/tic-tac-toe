/**
 * Entry point: wires RoomStore + Express + WebSocket hub, runs the TTL sweeper,
 * and shuts down gracefully. `createServer()` is also used by the tests.
 *
 * CLI usage (cross-platform; env vars work too):
 *   node dist/server/server/index.js            # bind 0.0.0.0:3000 (localhost + LAN)
 *   node dist/server/server/index.js --local    # bind 127.0.0.1:3000 (this machine only)
 *   node dist/server/server/index.js --port 4000
 *   npm start -- --local                        # same, through npm
 *
 * If the port is busy the next free one is picked automatically (like Vite).
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { RoomStore } from './game/roomStore.js';
import type { StoreOptions } from './game/roomStore.js';
import { createApp } from './app.js';
import { attachWsHub } from './ws/wsHub.js';
import type { WsHub } from './ws/wsHub.js';

export interface TicTacToeServer {
  server: http.Server;
  store: RoomStore;
  hub: WsHub;
  close: () => Promise<void>;
}

export function createServer(overrides: StoreOptions = {}): TicTacToeServer {
  const store = new RoomStore(overrides);
  const app = createApp(store);
  const server = http.createServer(app);
  const hub = attachWsHub(server, store);

  const sweeper = setInterval(() => store.sweep(), config.sweepIntervalMs);
  sweeper.unref();

  const close = async (): Promise<void> => {
    clearInterval(sweeper);
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { server, store, hub, close };
}

// ------------------------------------------------------------------ CLI main

/** Parse a few convenience flags: --local | --host <addr> | --port <n>. */
export function parseCliArgs(argv: string[]): { host?: string; port?: number } {
  const out: { host?: string; port?: number } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--local') out.host = '127.0.0.1';
    else if (arg === '--host' && argv[i + 1]) out.host = argv[++i];
    else if (arg.startsWith('--host=')) out.host = arg.slice('--host='.length);
    else if (arg === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) out.port = Number(arg.slice('--port='.length));
  }
  if (out.port !== undefined && (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535)) {
    delete out.port;
  }
  return out;
}

/** One listen attempt; resolves on 'listening', rejects on 'error' (e.g. EADDRINUSE). */
function tryListen(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException): void => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * Bind to `startPort`, walking forward to the next free port when the port is
 * already in use (up to `maxTries` steps). Returns the port actually bound
 * (reads it back from the socket, so `--port 0` -> OS-assigned port works too).
 */
async function listenWithFallback(
  server: http.Server,
  host: string,
  startPort: number,
  maxTries = 10,
): Promise<number> {
  for (let offset = 0; offset <= maxTries; offset++) {
    const port = startPort + offset;
    try {
      await tryListen(server, port, host);
      const addr = server.address();
      return addr && typeof addr === 'object' ? addr.port : port;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' && offset < maxTries) {
        console.warn(`  Port ${port} is in use, trying ${port + 1}...`);
        continue;
      }
      throw err;
    }
  }
  /* c8 ignore next */
  throw new Error('No free port found');
}

/** The URL to show at startup: localhost for loopback/wildcard binds, the host otherwise. */
function startupUrl(host: string, port: number): string {
  const loopback = ['0.0.0.0', '::', '', '127.0.0.1', '::1', 'localhost'];
  if (loopback.includes(host)) return `http://localhost:${port}`;
  return host.includes(':') ? `http://[${host}]:${port}` : `http://${host}:${port}`;
}

// Run only when executed directly (`tsx server/index.ts`, `node dist/...`),
// not when imported by tests.
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  const host = cli.host ?? config.host;
  const startPort = cli.port ?? config.port;
  const { server, close } = createServer();

  listenWithFallback(server, host, startPort)
    .then((port) => {
      console.log(`\n  Tic Tac Toe is running at ${startupUrl(host, port)}\n`);
    })
    .catch((err: NodeJS.ErrnoException) => {
      console.error(`Could not start the server on ${host}:${startPort}: ${err.message}`);
      process.exit(1);
    });

  const shutdown = async (): Promise<void> => {
    console.log('\nShutting down...');
    try { await close(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}
