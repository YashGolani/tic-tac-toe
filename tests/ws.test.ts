/**
 * Integration tests: WebSocket hub (subscribe snapshot, broadcasts, presence).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createServer } from '../server/index.js';
import type { TicTacToeServer } from '../server/index.js';
import type {
  CreateGameResponse, JoinGameResponse, MoveResponse, RestartResponse, ServerMessage,
} from '../shared/protocol.js';

let srv: TicTacToeServer;
let base: string;
let wsUrl: string;

before(async () => {
  srv = createServer();
  await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${addr.port}`;
  wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
});

after(async () => { await srv.close(); });

type Predicate = (m: ServerMessage) => boolean;

interface TestClient {
  ws: WebSocket;
  messages: ServerMessage[];
  send: (obj: unknown) => void;
  waitFor: (predicate: Predicate, timeoutMs?: number) => Promise<ServerMessage>;
  close: () => Promise<void>;
}

/** Connect a client and collect messages; returns helpers. */
function connect(query = ''): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}${query}`);
    const messages: ServerMessage[] = [];
    const waiters: { predicate: Predicate; resolve: (m: ServerMessage) => void }[] = [];
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as ServerMessage;
      messages.push(msg);
      for (const w of [...waiters]) {
        if (w.predicate(msg)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
      }
    });
    ws.on('open', () => resolve({
      ws,
      messages,
      send: (obj) => ws.send(JSON.stringify(obj)),
      waitFor: (predicate, timeoutMs = 3000) => {
        const hit = messages.find(predicate);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const timer = setTimeout(
            () => rej(new Error(`timeout waiting for message; got ${JSON.stringify(messages)}`)),
            timeoutMs,
          );
          waiters.push({ predicate, resolve: (m) => { clearTimeout(timer); res(m); } });
        });
      },
      close: () => new Promise<void>((r) => { ws.once('close', () => r()); ws.close(); }),
    }));
    ws.on('error', reject);
  });
}

async function api<T>(method: string, path: string, { token, body }: { token?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Player-Token'] = token;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return await res.json() as T;
}

const isType = (type: ServerMessage['type']): Predicate =>
  (m) => m.type === type;

test('a raw WebSocket without subprotocol works and subscribe returns a snapshot', async () => {
  const created = await api<CreateGameResponse>('POST', '/api/games', { body: {} });
  const client = await connect(`?token=${created.token}`);
  client.send({ type: 'subscribe', roomId: created.roomId });
  const state = await client.waitFor(isType('state'));
  assert.equal(state.type, 'state');
  if (state.type !== 'state') throw new Error('unreachable');
  assert.equal(state.roomId, created.roomId);
  assert.equal(state.game.you, 'X');
  assert.equal(state.game.status, 'waiting');
  assert.equal(state.viewers, 1);
  assert.ok(!JSON.stringify(state).includes(created.token), 'snapshot must not leak the token');
  await client.close();
});

test('joining and moves trigger update broadcasts to every subscriber, including a spectator socket', async () => {
  const created = await api<CreateGameResponse>('POST', '/api/games', { body: {} });
  const x = await connect(`?token=${created.token}`);
  const spectator = await connect(); // no token → `you: null`
  x.send({ type: 'subscribe', roomId: created.roomId });
  spectator.send({ type: 'subscribe', roomId: created.roomId });
  await x.waitFor(isType('state'));
  await spectator.waitFor(isType('state'));
  const spectatorState = spectator.messages.find((m) => m.type === 'state');
  assert.ok(spectatorState && spectatorState.type === 'state' && spectatorState.game.you === null);

  // O joins via REST → both sockets get an update with status: playing
  const o = await api<JoinGameResponse>('POST', `/api/games/${created.roomId}/join`, { body: {} });
  const joinUpdateX = await x.waitFor((m) => m.type === 'update' && m.reason === 'player:joined');
  const joinUpdateS = await spectator.waitFor((m) => m.type === 'update' && m.reason === 'player:joined');
  if (joinUpdateX.type !== 'update' || joinUpdateS.type !== 'update') throw new Error('unreachable');
  assert.equal(joinUpdateX.game.status, 'playing');
  assert.equal(joinUpdateX.actorMark, 'O');
  assert.equal(joinUpdateS.game.status, 'playing');
  assert.equal(joinUpdateS.game.you, null);

  // X moves → both get update with the board change
  await api<MoveResponse>('POST', `/api/games/${created.roomId}/moves`, { token: created.token, body: { cell: 4 } });
  const moveUpdate = await spectator.waitFor((m) => m.type === 'update' && m.reason === 'move:played');
  if (moveUpdate.type !== 'update') throw new Error('unreachable');
  assert.equal(moveUpdate.game.board[4], 'X');
  assert.equal(moveUpdate.actorMark, 'X');
  assert.equal(moveUpdate.game.turn, 'O');

  // O moves → X's socket sees it; `you` is personalised per subscriber
  await api<MoveResponse>('POST', `/api/games/${created.roomId}/moves`, { token: o.token, body: { cell: 0 } });
  const secondMoveX = await x.waitFor((m) => m.type === 'update' && m.game.board[0] === 'O');
  if (secondMoveX.type !== 'update') throw new Error('unreachable');
  assert.equal(secondMoveX.game.you, 'X');
  assert.equal(secondMoveX.game.turn, 'X');

  await x.close(); await spectator.close();
});

test('a finished game broadcast carries the result and winning line', async () => {
  const created = await api<CreateGameResponse>('POST', '/api/games', { body: {} });
  const o = await api<JoinGameResponse>('POST', `/api/games/${created.roomId}/join`, { body: {} });
  const watcher = await connect();
  watcher.send({ type: 'subscribe', roomId: created.roomId });
  await watcher.waitFor(isType('state'));

  const moves: [string, number][] = [[created.token, 0], [o.token, 3], [created.token, 1], [o.token, 4]];
  for (const [tok, cell] of moves) {
    await api<MoveResponse>('POST', `/api/games/${created.roomId}/moves`, { token: tok, body: { cell } });
  }
  await api<MoveResponse>('POST', `/api/games/${created.roomId}/moves`, { token: created.token, body: { cell: 2 } });
  const won = await watcher.waitFor((m) => m.type === 'update' && m.reason === 'game:won');
  if (won.type !== 'update') throw new Error('unreachable');
  assert.deepEqual(won.game.result, { outcome: 'win', winner: 'X', winningLine: [0, 1, 2] });
  assert.equal(won.game.status, 'finished');
  await watcher.close();
});

test('presence counts subscribers per room and cleans up on disconnect', async () => {
  const created = await api<CreateGameResponse>('POST', '/api/games', { body: {} });
  const a = await connect();
  a.send({ type: 'subscribe', roomId: created.roomId });
  await a.waitFor((m) => m.type === 'state' && m.viewers === 1);

  const b = await connect();
  b.send({ type: 'subscribe', roomId: created.roomId });
  await b.waitFor(isType('state'));
  const presence = await a.waitFor((m) => m.type === 'presence' && m.viewers === 2);
  if (presence.type !== 'presence') throw new Error('unreachable');
  assert.equal(presence.viewers, 2);

  await b.close();
  const afterLeave = await a.waitFor((m) => m.type === 'presence' && m.viewers === 1);
  if (afterLeave.type !== 'presence') throw new Error('unreachable');
  assert.equal(afterLeave.viewers, 1);
  await a.close();
});

test('subscribing to a missing room returns an error message, not a crash', async () => {
  const client = await connect();
  client.send({ type: 'subscribe', roomId: 'ZZZZZZZZ' });
  const err = await client.waitFor((m) => m.type === 'error');
  if (err.type !== 'error') throw new Error('unreachable');
  assert.equal(err.code, 'ROOM_NOT_FOUND');
  await client.close();
});

test('garbage messages produce INVALID_MESSAGE / UNKNOWN_MESSAGE errors', async () => {
  const client = await connect();
  client.ws.send('not json at all {{{');
  const err1 = await client.waitFor((m) => m.type === 'error' && m.code === 'INVALID_MESSAGE');
  assert.ok(err1);
  client.send({ type: 'move', roomId: 'AAAAAAAA', cell: 0 });
  const err2 = await client.waitFor((m) => m.type === 'error' && m.code === 'UNKNOWN_MESSAGE');
  assert.ok(err2);
  await client.close();
});

test('the socket is read-only: no message type can mutate game state', async () => {
  const created = await api<CreateGameResponse>('POST', '/api/games', { body: {} });
  await api<JoinGameResponse>('POST', `/api/games/${created.roomId}/join`, { body: {} });
  const client = await connect(`?token=${created.token}`);
  client.send({ type: 'subscribe', roomId: created.roomId });
  await client.waitFor(isType('state'));

  // Try every plausible mutation over the socket: none should change anything.
  for (const type of ['move', 'makeMove', 'join', 'create', 'update_state', 'reset']) {
    client.send({ type, roomId: created.roomId, cell: 0, board: Array(9).fill('X') });
  }
  client.send({ type: 'ping' });
  const pong = await client.waitFor(isType('pong'));
  assert.ok(pong);

  const { game } = await api<{ game: { board: unknown[]; status: string; you: string | null } }>(
    'GET', `/api/games/${created.roomId}`,
  );
  assert.deepEqual(game.board, Array(9).fill(null));
  assert.equal(game.status, 'playing');
  assert.equal(game.you ?? null, null);
  await client.close();
});

test('a restart broadcasts game:restarted to every subscriber with personalised you', async () => {
  const created = await api<CreateGameResponse>('POST', '/api/games', { body: {} });
  const o = await api<JoinGameResponse>('POST', `/api/games/${created.roomId}/join`, { body: {} });
  const xSocket = await connect(`?token=${created.token}`);
  const spectator = await connect();
  xSocket.send({ type: 'subscribe', roomId: created.roomId, token: created.token });
  spectator.send({ type: 'subscribe', roomId: created.roomId });
  await xSocket.waitFor(isType('state'));
  await spectator.waitFor(isType('state'));

  await api<MoveResponse>('POST', `/api/games/${created.roomId}/moves`, { token: created.token, body: { cell: 0 } });
  await api<RestartResponse>('POST', `/api/games/${created.roomId}/restart`, { token: o.token, body: {} });

  const ux = await xSocket.waitFor((m) => m.type === 'update' && m.reason === 'game:restarted');
  const us = await spectator.waitFor((m) => m.type === 'update' && m.reason === 'game:restarted');
  if (ux.type !== 'update' || us.type !== 'update') throw new Error('unreachable');
  assert.equal(ux.game.round, 2);
  assert.equal(ux.game.turn, 'O');
  assert.deepEqual(ux.game.board, Array(9).fill(null));
  assert.equal(ux.game.you, 'X');
  assert.equal(ux.actorMark, 'O');
  assert.equal(us.game.you, null);

  await xSocket.close(); await spectator.close();
});
