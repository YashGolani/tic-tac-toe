/**
 * Integration tests: HTTP REST API over a real listening server.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/index.js';
import type { TicTacToeServer } from '../server/index.js';
import type {
  CreateGameResponse, GetGameResponse, JoinGameResponse, MoveResponse,
  RestartResponse,
} from '../shared/protocol.js';

let srv: TicTacToeServer;
let base: string;

before(async () => {
  srv = createServer();
  await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => { await srv.close(); });

interface CallOptions { token?: string; body?: unknown }

async function call<T = unknown>(method: string, path: string, { token, body }: CallOptions = {}) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Player-Token'] = token;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null) as T;
  return { status: res.status, json };
}

test('POST /api/games creates a room as X', async () => {
  const { status, json } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  assert.equal(status, 201);
  assert.match(json.roomId, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(json.mark, 'X');
  assert.ok(json.token);
  assert.equal(json.game.status, 'waiting');
  assert.equal(json.game.turn, 'X');
  assert.equal(json.game.you, 'X');
  assert.deepEqual(json.game.board, Array(9).fill(null));
});

test('POST join assigns O and second join from same token is idempotent', async () => {
  const { json: created } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  const join = await call<JoinGameResponse>('POST', `/api/games/${created.roomId}/join`, { body: {} });
  assert.equal(join.status, 200);
  assert.equal(join.json.mark, 'O');
  assert.equal(join.json.game.status, 'playing');
  assert.equal(join.json.game.you, 'O');

  const rejoin = await call<JoinGameResponse>('POST', `/api/games/${created.roomId}/join`, { token: created.token, body: {} });
  assert.equal(rejoin.status, 200);
  assert.equal(rejoin.json.rejoined, true);
  assert.equal(rejoin.json.mark, 'X');
  assert.equal(rejoin.json.token, created.token);
});

test('a full game flow over HTTP ends with X winning', async () => {
  const { json: c } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  const { json: j } = await call<JoinGameResponse>('POST', `/api/games/${c.roomId}/join`, { body: {} });
  const X = c.token; const O = j.token; const room = c.roomId;

  let r = await call<MoveResponse>('POST', `/api/games/${room}/moves`, { token: X, body: { cell: 0 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.game.turn, 'O');
  assert.equal(r.json.game.board[0], 'X');
  assert.deepEqual(r.json.move, { mark: 'X', cell: 0, moveCount: 1 });

  await call('POST', `/api/games/${room}/moves`, { token: O, body: { cell: 3 } });
  await call('POST', `/api/games/${room}/moves`, { token: X, body: { cell: 1 } });
  await call('POST', `/api/games/${room}/moves`, { token: O, body: { cell: 4 } });
  r = await call<MoveResponse>('POST', `/api/games/${room}/moves`, { token: X, body: { cell: 2 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.game.status, 'finished');
  assert.deepEqual(r.json.game.result, { outcome: 'win', winner: 'X', winningLine: [0, 1, 2] });
});

test('error envelope: invalid move codes + HTTP statuses', async () => {
  const { json: c } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  const { json: j } = await call<JoinGameResponse>('POST', `/api/games/${c.roomId}/join`, { body: {} });
  const room = c.roomId;

  // invalid cell
  let r = await call<{ error: { code: string } }>('POST', `/api/games/${room}/moves`, { token: c.token, body: { cell: 9 } });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'INVALID_CELL');

  // wrong turn
  r = await call('POST', `/api/games/${room}/moves`, { token: j.token, body: { cell: 0 } });
  assert.equal(r.status, 409);
  assert.equal((r.json as { error: { code: string } }).error.code, 'NOT_YOUR_TURN');

  // valid move, then occupied
  await call('POST', `/api/games/${room}/moves`, { token: c.token, body: { cell: 4 } });
  r = await call('POST', `/api/games/${room}/moves`, { token: j.token, body: { cell: 4 } });
  assert.equal(r.status, 409);
  assert.equal((r.json as { error: { code: string } }).error.code, 'CELL_OCCUPIED');

  // missing token
  r = await call('POST', `/api/games/${room}/moves`, { body: { cell: 0 } });
  assert.equal(r.status, 401);
  assert.equal((r.json as { error: { code: string } }).error.code, 'BAD_TOKEN');

  // foreign token
  r = await call('POST', `/api/games/${room}/moves`, { token: 'bogus', body: { cell: 0 } });
  assert.equal(r.status, 403);
  assert.equal((r.json as { error: { code: string } }).error.code, 'FORBIDDEN');

  // third player
  r = await call('POST', `/api/games/${room}/join`, { body: {} });
  assert.equal(r.status, 409);
  assert.equal((r.json as { error: { code: string } }).error.code, 'GAME_FULL');

  // unknown room
  r = await call('GET', '/api/games/ZZZZZZZZ');
  assert.equal(r.status, 404);
  assert.equal((r.json as { error: { code: string } }).error.code, 'ROOM_NOT_FOUND');

  // unknown endpoint
  r = await call('GET', '/api/nope');
  assert.equal(r.status, 404);
});

test('GET /api/games/:roomId returns `you` based on token (or null)', async () => {
  const { json: c } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  let r = await call<GetGameResponse>('GET', `/api/games/${c.roomId}`, { token: c.token });
  assert.equal(r.json.game.you, 'X');
  r = await call<GetGameResponse>('GET', `/api/games/${c.roomId}`);
  assert.equal(r.json.game.you, null);
});

test('client-supplied board state is ignored, server board is authoritative', async () => {
  const { json: c } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  await call('POST', `/api/games/${c.roomId}/join`, { body: {} });
  // Send a fabricated board alongside the move intent. Only `cell` may be honoured.
  const r = await call<MoveResponse>('POST', `/api/games/${c.roomId}/moves`, {
    token: c.token,
    body: { cell: 4, board: ['X', 'X', 'X', 'O', 'O', null, null, null, null], result: { winner: 'X' }, turn: 'O' },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.game.board, [null, null, null, null, 'X', null, null, null, null]);
  assert.equal(r.json.game.status, 'playing');
  assert.equal(r.json.game.result, null);
});

test('malformed JSON yields INVALID_REQUEST', async () => {
  const res = await fetch(`${base}/api/games`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json',
  });
  assert.equal(res.status, 400);
  const json = await res.json() as { error: { code: string } };
  assert.equal(json.error.code, 'INVALID_REQUEST');
});

test('GET /health works', async () => {
  const { status, json } = await call<{ ok: boolean; rooms: number }>('GET', '/health');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  assert.ok(json.rooms >= 1);
});

test('X-Player-Token via body field also works', async () => {
  const { json: c } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  await call('POST', `/api/games/${c.roomId}/join`, { body: {} });
  const r = await call<MoveResponse>('POST', `/api/games/${c.roomId}/moves`, { body: { cell: 0, token: c.token } });
  assert.equal(r.status, 200);
  assert.equal(r.json.game.board[0], 'X');
});

test('POST /api/games/:roomId/restart resets mid-game and rematches after a win', async () => {
  const { json: c } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });
  const { json: j } = await call<JoinGameResponse>('POST', `/api/games/${c.roomId}/join`, { body: {} });
  const room = c.roomId;

  await call('POST', `/api/games/${room}/moves`, { token: c.token, body: { cell: 0 } });

  // mid-game reset by O
  let r = await call<RestartResponse>('POST', `/api/games/${room}/restart`, { token: j.token, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.game.status, 'playing');
  assert.equal(r.json.game.round, 2);
  assert.equal(r.json.game.turn, 'O');
  assert.equal(r.json.game.you, 'O');
  assert.deepEqual(r.json.game.board, Array(9).fill(null));

  // O starts round 2: finish it with an O win
  await call('POST', `/api/games/${room}/moves`, { token: j.token, body: { cell: 0 } });
  await call('POST', `/api/games/${room}/moves`, { token: c.token, body: { cell: 3 } });
  await call('POST', `/api/games/${room}/moves`, { token: j.token, body: { cell: 1 } });
  await call('POST', `/api/games/${room}/moves`, { token: c.token, body: { cell: 4 } });
  const won = await call<MoveResponse>('POST', `/api/games/${room}/moves`, { token: j.token, body: { cell: 2 } });
  assert.equal(won.json.game.status, 'finished');
  assert.equal(won.json.game.result?.winner, 'O');

  // rematch in the same room
  r = await call<RestartResponse>('POST', `/api/games/${room}/restart`, { token: c.token, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.game.round, 3);
  assert.equal(r.json.game.turn, 'X');
  assert.equal(r.json.game.result, null);
  assert.equal(r.json.game.status, 'playing');
});

test('restart error envelope: missing token, spectator, waiting room', async () => {
  const { json: c } = await call<CreateGameResponse>('POST', '/api/games', { body: {} });

  // no token -> 401 BAD_TOKEN
  let r = await call<{ error: { code: string } }>('POST', `/api/games/${c.roomId}/restart`, { body: {} });
  assert.equal(r.status, 401);
  assert.equal(r.json.error.code, 'BAD_TOKEN');

  // waiting room -> 409 GAME_NOT_READY
  r = await call<{ error: { code: string } }>('POST', `/api/games/${c.roomId}/restart`, { token: c.token, body: {} });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'GAME_NOT_READY');

  // seated but foreign token on a playing room -> 403 FORBIDDEN
  await call('POST', `/api/games/${c.roomId}/join`, { body: {} });
  r = await call<{ error: { code: string } }>('POST', `/api/games/${c.roomId}/restart`, { token: 'x'.repeat(48), body: {} });
  assert.equal(r.status, 403);
  assert.equal(r.json.error.code, 'FORBIDDEN');
});
