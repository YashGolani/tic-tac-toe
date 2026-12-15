/**
 * Unit tests: RoomStore (the authoritative state machine).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomStore } from '../server/game/roomStore.js';
import { GameError } from '../server/game/errors.js';

/** Helper: create a store with two joined players. */
function freshGame() {
  const store = new RoomStore();
  const x = store.createRoom();
  const o = store.joinRoom(x.roomId);
  return { store, roomId: x.roomId, xToken: x.token, oToken: o.token };
}

const expectError = (fn: () => unknown, code: string) => {
  try {
    fn();
    assert.fail(`expected GameError ${code}`);
  } catch (err) {
    assert.ok(err instanceof GameError, `expected GameError, got ${err}`);
    assert.equal(err.code, code);
  }
};

test('createRoom seats the creator as X and issues an unguessable token', () => {
  const store = new RoomStore();
  const res = store.createRoom();
  assert.match(res.roomId, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(res.mark, 'X');
  assert.ok(res.token.length >= 40);
  assert.equal(res.view.status, 'waiting');
  assert.equal(res.view.turn, 'X');
  assert.equal(res.view.you, 'X');
  assert.deepEqual(res.view.board, Array(9).fill(null));
  assert.equal(res.view.players.X.joined, true);
  assert.equal(res.view.players.O.joined, false);
});

test('toView never leaks player tokens', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  const view = store.getRoomView(roomId, xToken);
  const serialized = JSON.stringify(view);
  assert.ok(!serialized.includes(xToken), 'view must not contain X token');
  assert.ok(!serialized.includes(oToken), 'view must not contain O token');
  assert.equal(JSON.stringify(store.getRoomView(roomId, null)).includes('token'), false);
});

test('joinRoom assigns O and starts the game', () => {
  const store = new RoomStore();
  const x = store.createRoom();
  const o = store.joinRoom(x.roomId);
  assert.equal(o.mark, 'O');
  assert.equal(o.rejoined, false);
  assert.equal(o.view.status, 'playing');
  assert.equal(o.view.turn, 'X');
  assert.notEqual(o.token, x.token);
});

test('joinRoom is case-insensitive on the room id', () => {
  const store = new RoomStore();
  const x = store.createRoom();
  const o = store.joinRoom(x.roomId.toLowerCase());
  assert.equal(o.roomId, x.roomId);
});

test('joinRoom with an existing token is an idempotent rejoin', () => {
  const { store, roomId, xToken } = freshGame();
  const rejoin = store.joinRoom(roomId, xToken);
  assert.equal(rejoin.rejoined, true);
  assert.equal(rejoin.mark, 'X');
  assert.equal(rejoin.token, xToken);
  assert.equal(rejoin.view.you, 'X');
});

test('third player is rejected with GAME_FULL, spectator still sees state', () => {
  const { store, roomId } = freshGame();
  expectError(() => store.joinRoom(roomId), 'GAME_FULL');
  const view = store.getRoomView(roomId, null);
  assert.equal(view.you, null);
  assert.equal(view.players.X.joined && view.players.O.joined, true);
});

test('joining an unknown or malformed room throws ROOM_NOT_FOUND', () => {
  const store = new RoomStore();
  expectError(() => store.joinRoom('ZZZZZZZZ'), 'ROOM_NOT_FOUND');
  expectError(() => store.joinRoom('nope'), 'ROOM_NOT_FOUND');
  expectError(() => store.joinRoom(''), 'ROOM_NOT_FOUND');
});

test('a foreign token on join is rejected with FORBIDDEN while a seat is open', () => {
  const store = new RoomStore();
  const x = store.createRoom(); // O seat still open
  expectError(() => store.joinRoom(x.roomId, 'some-other-token'), 'FORBIDDEN');
  // Once the room is full, GAME_FULL takes precedence (no seat to take anyway).
  const { store: s2, roomId } = freshGame();
  expectError(() => s2.joinRoom(roomId, 'some-other-token'), 'GAME_FULL');
});

test('moves alternate X then O and update turn + version', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  let r = store.makeMove(roomId, xToken, 4);
  assert.equal(r.view.board[4], 'X');
  assert.equal(r.view.turn, 'O');
  assert.equal(r.view.moveCount, 1);
  r = store.makeMove(roomId, oToken, 0);
  assert.equal(r.view.board[0], 'O');
  assert.equal(r.view.turn, 'X');
  assert.equal(r.view.moveCount, 2);
});

test('out-of-turn move is rejected with NOT_YOUR_TURN', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  expectError(() => store.makeMove(roomId, oToken, 0), 'NOT_YOUR_TURN');
  store.makeMove(roomId, xToken, 4);
  expectError(() => store.makeMove(roomId, xToken, 0), 'NOT_YOUR_TURN');
  // O can still move afterwards: the failed attempt changed nothing
  assert.equal(store.makeMove(roomId, oToken, 0).view.board[0], 'O');
});

test('occupied cell is rejected with CELL_OCCUPIED and state is untouched', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  store.makeMove(roomId, xToken, 4);
  const before = store.getRoomView(roomId, null);
  expectError(() => store.makeMove(roomId, oToken, 4), 'CELL_OCCUPIED');
  const after = store.getRoomView(roomId, null);
  assert.deepEqual(after, before);
});

test('invalid cell values are rejected with INVALID_CELL', () => {
  const { store, roomId, xToken } = freshGame();
  for (const bad of [-1, 9, '4', 4.2, null, undefined, NaN, {}, 'center']) {
    expectError(() => store.makeMove(roomId, xToken, bad), 'INVALID_CELL');
  }
});

test('moves without a valid seat token are rejected with FORBIDDEN', () => {
  const { store, roomId, xToken } = freshGame();
  expectError(() => store.makeMove(roomId, 'not-a-token', 0), 'FORBIDDEN');
  expectError(() => store.makeMove(roomId, null, 0), 'FORBIDDEN');
  expectError(() => store.makeMove(roomId, '', 0), 'FORBIDDEN');
  // state untouched
  assert.equal(store.getRoomView(roomId, xToken).moveCount, 0);
});

test('a move before the opponent joins fails with GAME_NOT_READY', () => {
  const store = new RoomStore();
  const x = store.createRoom();
  expectError(() => store.makeMove(x.roomId, x.token, 0), 'GAME_NOT_READY');
});

test('winning ends the game with result.winner and winningLine', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  store.makeMove(roomId, xToken, 0);
  store.makeMove(roomId, oToken, 3);
  store.makeMove(roomId, xToken, 1);
  store.makeMove(roomId, oToken, 4);
  const { view } = store.makeMove(roomId, xToken, 2);
  assert.equal(view.status, 'finished');
  assert.deepEqual(view.result, { outcome: 'win', winner: 'X', winningLine: [0, 1, 2] });
  assert.equal(view.turn, null);
});

test('O can win as well', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  store.makeMove(roomId, xToken, 0);
  store.makeMove(roomId, oToken, 3);
  store.makeMove(roomId, xToken, 1);
  store.makeMove(roomId, oToken, 4);
  store.makeMove(roomId, xToken, 8);
  const { view } = store.makeMove(roomId, oToken, 5);
  assert.equal(view.result!.winner, 'O');
  assert.deepEqual(view.result!.winningLine, [3, 4, 5]);
});

test('a full board with no line ends as a draw', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  // Final board: X O X / X O O / O X X
  const script: [string, number][] = [
    [xToken, 0], [oToken, 1], [xToken, 2],
    [oToken, 4], [xToken, 3], [oToken, 5],
    [xToken, 7], [oToken, 6], [xToken, 8],
  ];
  let last;
  for (const [tok, cell] of script) last = store.makeMove(roomId, tok, cell);
  assert.equal(last!.view.status, 'finished');
  assert.deepEqual(last!.view.result, { outcome: 'draw', winner: null, winningLine: null });
});

test('moves after the game is finished are rejected with GAME_ALREADY_FINISHED', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  store.makeMove(roomId, xToken, 0);
  store.makeMove(roomId, oToken, 3);
  store.makeMove(roomId, xToken, 1);
  store.makeMove(roomId, oToken, 4);
  store.makeMove(roomId, xToken, 2); // X wins
  expectError(() => store.makeMove(roomId, oToken, 5), 'GAME_ALREADY_FINISHED');
  expectError(() => store.makeMove(roomId, xToken, 6), 'GAME_ALREADY_FINISHED');
});

test('joining a finished room with a fresh token is rejected', () => {
  const store = new RoomStore();
  const x = store.createRoom();
  const o = store.joinRoom(x.roomId);
  store.makeMove(x.roomId, x.token, 0);
  store.makeMove(x.roomId, o.token, 3);
  store.makeMove(x.roomId, x.token, 1);
  store.makeMove(x.roomId, o.token, 4);
  store.makeMove(x.roomId, x.token, 2);
  expectError(() => store.joinRoom(x.roomId), 'GAME_ALREADY_FINISHED');
  // ...but existing players can still rejoin/refresh to see the result
  assert.equal(store.joinRoom(x.roomId, x.token).rejoined, true);
  assert.equal(store.joinRoom(x.roomId, o.token).mark, 'O');
});

test('room:update events fire with redacted views for every mutation', () => {
  const store = new RoomStore();
  const events: { reason: string; actorMark: string | null; view: unknown }[] = [];
  store.onUpdate((e) => events.push({ reason: e.reason, actorMark: e.actorMark, view: e.view }));
  const x = store.createRoom();
  const o = store.joinRoom(x.roomId);
  store.makeMove(x.roomId, x.token, 4);
  assert.deepEqual(events.map((e) => e.reason), ['room:created', 'player:joined', 'move:played']);
  assert.equal(events[1].actorMark, 'O');
  assert.equal(events[2].actorMark, 'X');
  for (const e of events) {
    assert.ok(!JSON.stringify(e.view).includes(x.token));
    assert.ok(!JSON.stringify(e.view).includes(o.token));
  }
  // version sequence is monotonic: 0 (create), 1 (join), 2 (move)
  assert.deepEqual(
    events.map((e) => (e.view as { version: number }).version),
    [0, 1, 2],
  );
});

test('views are copies: mutating them does not corrupt the store', () => {
  const { store, roomId, xToken } = freshGame();
  const view = store.getRoomView(roomId, xToken);
  view.board[0] = 'X';
  view.result = { outcome: 'win', winner: 'X', winningLine: [0, 1, 2] };
  view.players.O.joined = false;
  const real = store.getRoomView(roomId, xToken);
  assert.equal(real.board[0], null);
  assert.equal(real.result, null);
  assert.equal(real.players.O.joined, true);
});

test('sweep removes only rooms past their TTL', () => {
  const store = new RoomStore({ ttlActiveMs: 1000, ttlFinishedMs: 5000 });
  const a = store.createRoom(); // will stay fresh
  const b = store.createRoom(); // will be expired
  const now = Date.now();
  store.rooms.get(b.roomId)!.updatedAt = now - 2000; // older than active TTL
  const removed = store.sweep(now);
  assert.equal(removed, 1);
  assert.ok(store.rooms.has(a.roomId));
  assert.ok(!store.rooms.has(b.roomId));
  expectError(() => store.getRoomView(b.roomId), 'ROOM_NOT_FOUND');
});

test('concurrent createRoom calls produce unique room ids', () => {
  const store = new RoomStore();
  const ids = new Set(Array.from({ length: 500 }, () => store.createRoom().roomId));
  assert.equal(ids.size, 500);
});

// ------------------------------------------------------------- restart/reset

test('restartRoom mid-game clears the board, keeps seats, alternates the starter', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  store.makeMove(roomId, xToken, 4);
  store.makeMove(roomId, oToken, 0);
  const before = store.getRoomView(roomId, xToken);

  const res = store.restartRoom(roomId, oToken); // either seated player may reset
  assert.equal(res.starter, 'O', 'round 2 starts with O');
  assert.equal(res.view.status, 'playing');
  assert.equal(res.view.round, 2);
  assert.deepEqual(res.view.board, Array(9).fill(null));
  assert.equal(res.view.result, null);
  assert.equal(res.view.moveCount, 0);
  assert.equal(res.view.turn, 'O');
  assert.equal(res.view.you, 'O');
  assert.equal(res.view.version, before.version + 1);
  // seats and tokens untouched
  assert.equal(store.seatForToken(store.getRoomOrThrow(roomId), xToken), 'X');
  assert.equal(store.seatForToken(store.getRoomOrThrow(roomId), oToken), 'O');
});

test('restartRoom is a rematch after a finished game', () => {
  const { store, roomId, xToken, oToken } = freshGame();
  store.makeMove(roomId, xToken, 0);
  store.makeMove(roomId, oToken, 3);
  store.makeMove(roomId, xToken, 1);
  store.makeMove(roomId, oToken, 4);
  store.makeMove(roomId, xToken, 2);
  assert.equal(store.getRoomView(roomId).status, 'finished');
  expectError(() => store.makeMove(roomId, oToken, 5), 'GAME_ALREADY_FINISHED');

  const res = store.restartRoom(roomId, xToken);
  assert.equal(res.view.status, 'playing');
  assert.equal(res.view.result, null);
  assert.equal(res.view.round, 2);
  assert.equal(res.view.turn, 'O');
  // ...and the rematch accepts moves again
  store.makeMove(roomId, oToken, 8);
  assert.equal(store.getRoomView(roomId).board[8], 'O');
});

test('restartRoom rejects spectators, missing rooms and waiting rooms', () => {
  const { store, roomId } = freshGame();
  expectError(() => store.restartRoom(roomId, null), 'FORBIDDEN');
  expectError(() => store.restartRoom(roomId, 'not-a-real-token'), 'FORBIDDEN');
  expectError(() => store.restartRoom('ZZZZZZZZ', null), 'ROOM_NOT_FOUND');

  const solo = store.createRoom(); // only X seated, status waiting
  expectError(() => store.restartRoom(solo.roomId, solo.token), 'GAME_NOT_READY');
});

test('restartRoom emits a game:restarted update with a redacted view', () => {
  const { store, roomId, xToken } = freshGame();
  const events: { reason: string; actorMark: string | null; view: unknown }[] = [];
  store.onUpdate((e) => events.push({ reason: e.reason, actorMark: e.actorMark, view: e.view }));
  store.makeMove(roomId, xToken, 0);
  store.restartRoom(roomId, xToken);
  assert.deepEqual(events.map((e) => e.reason), ['move:played', 'game:restarted']);
  assert.equal(events[1].actorMark, 'X');
  assert.ok(!JSON.stringify(events[1].view).includes(xToken));
  assert.equal((events[1].view as { round: number }).round, 2);
});

test('round number is visible in the snapshot and starts at 1', () => {
  const { store, roomId, xToken } = freshGame();
  assert.equal(store.getRoomView(roomId, xToken).round, 1);
  store.restartRoom(roomId, xToken);
  assert.equal(store.getRoomView(roomId, xToken).round, 2);
});
