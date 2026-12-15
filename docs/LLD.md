# Low-Level Design (LLD): Multiplayer Tic Tac Toe (TypeScript, React + Node)

Companion to `HLD.md`. Describes data models, REST API, WebSocket protocol, validation logic, state machine, and frontend internals.

---

## 1. Module map

```
shared/
└── protocol.ts        Types + constants shared by server and web:
                       Mark, Board, GameView, GameResult, ErrorCode, ApiErrorBody,
                       CreateGameResponse, JoinGameResponse, GetGameResponse, MoveRequest/Response,
                       ClientMessage, ServerMessage, UpdateReason, ROOM_ID_PATTERN, ROOM_ALPHABET…

server/  (NodeNext ESM, compiled with tsc → dist/server/server/)
├── index.ts           createServer(overrides?) → { server, store, hub, close }; CLI entry when run directly:
│                      parseCliArgs (--local | --host | --port), listenWithFallback (next free port on EADDRINUSE),
│                      startupUrl (prints one line: "Tic Tac Toe is running at http://localhost:<port>");
│                      graceful SIGINT/SIGTERM shutdown
├── app.ts             createApp(store) → express app (json 8kb, /health, /api, static web/dist, /g/:id → /#/g/:id, 404, error handler)
├── config.ts          { port, host, ttl*, sweepIntervalMs, maxRooms, maxMessageBytes, heartbeatMs, webDist }
├── game/
│   ├── engine.ts      PURE: createBoard, startingMark, nextTurn, isValidCell, isBoardFull, evaluateBoard, resultFor, WIN_LINES
│   ├── roomStore.ts   RoomStore extends EventEmitter: rooms Map + validation (createRoom/joinRoom/makeMove/restartRoom) + TTL + typed onUpdate/onExpired
│   ├── errors.ts      GameError(code, message) ⊂ GameFullError, GameFinishedError, ForbiddenError
│   └── ids.ts         generateRoomId, normalizeRoomId, generatePlayerToken, safeEqual
├── http/api.ts        createApiRouter(store), apiErrorHandler, STATUS_BY_CODE
└── ws/wsHub.ts        attachWsHub(httpServer, store) → { wss, close }

web/src/  (React 18 + Vite 6, strict TS)
├── main.tsx           createRoot(#root).render(<StrictMode><App/></StrictMode>)
├── App.tsx            useHashRoute → HomeView | GameView; top bar; <Toasts/>
├── api.ts             api.{createGame, joinGame, getGame, makeMove, restartGame}; ApiError { code, status }
├── socket.ts          RoomSocket (subscribe/ping, reconnect backoff, callbacks); NetStatus
├── session.ts         sessionStore.get/set/remove (localStorage key "ttt.sessions.v1") + createRoomAsPlayer()
├── styles.css
├── hooks/useGame.ts   THE room session hook (details §6)
├── hooks/useHashRoute.ts   parseHash/navigate/useHashRoute  (#/  → home, #/g/<id> → game)
├── hooks/useToasts.ts      toastBus + toast(message, tone) + useToasts()
├── hooks/useSound.ts       useSoundMuted() via useSyncExternalStore
├── sound.ts           playSound(name) + soundBus (mute pref in localStorage ttt.sound.v1); Web Audio, no assets
├── components/        HomeView, GameView, Board, Piece, WinStrike, ConfirmDialog, SoundToggle, PlayerChips, ResultOverlay, Feed, Toasts, Icons
└── utils/rooms.ts     parseRoomInput (code or pasted URL), inviteUrl, CELL_NAMES
```

Dependency direction: `web → shared`; `server → shared`; nothing in `shared` imports runtime code. `roomStore` never imports Express or `ws`.

---

## 2. Data models

### 2.1 Room (server-internal; never leaves the process verbatim)

```ts
interface Room {
  id: string;                     // 8 chars, alphabet "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
  board: Board;                   // (null|'X'|'O')[9], row-major: 0 1 2 / 3 4 5 / 6 7 8
  turn: Mark | null;              // null when finished
  status: 'waiting' | 'playing' | 'finished';
  result: GameResult | null;      // { outcome:'win'|'draw', winner, winningLine }
  seats: Record<Mark, { token: string } | null>;
  moveCount: number;              // 0..9
  round: number;                  // 1 = opening game; +1 on every reset/rematch
  version: number;                // bumps on every successful mutation (create=0, join+1, move+1, restart+1)
  createdAt: number; updatedAt: number;   // epoch ms; updatedAt drives TTL
}
```

### 2.2 GameView (public snapshot: the only state shape clients see; defined in `shared/protocol.ts`)

```ts
interface GameView {
  roomId: string;
  board: Board;
  turn: Mark | null;
  status: GameStatus;
  result: GameResult | null;
  players: { X: { joined: boolean }; O: { joined: boolean } };
  moveCount: number;
  round: number;                  // 1 for the first game; +1 on every reset or rematch
  version: number;
  you: Mark | null;               // viewer's mark from their token; null = spectator
  createdAt: number; updatedAt: number;
}
```

Invariants

- `GameView` **never** contains a token (tested).
- `waiting` ⇒ only X joined, empty board, null result; `round` is always 1 here (`turn === startingMark(round) === 'X'`).
- `playing` ⇒ both seats joined, `turn ∈ {'X','O'}` (the starter of the round), null result.
- `round` ≥ 1; odd rounds start with X, even rounds with O (`startingMark(round)`).
- `finished` ⇒ `turn === null`, `result !== null`; `win` ⇒ `winningLine` holds `winner`; `draw` ⇒ no empty cell, no 3-line.
- Views are deep copies: callers can't mutate stored state (tested).

### 2.3 Formats

| Thing | Format | Generation |
|---|---|---|
| Room ID | 8 chars `[0-9A-HJKMNP-TV-Z]` | 8 random bytes via `byte % 32` (uniform), collision-checked |
| Seat token | 43-char base64url | `randomBytes(32).toString('base64url')`; constant-time compare |

### 2.4 Client-side persistence

```js
localStorage["ttt.sessions.v1"] = { "<roomId>": { "token": "<seat token>", "mark": "X" | "O" } }
```
Written after create/join; read on entering `#/g/:roomId`; removed on `GAME_FULL` (stale seat) or a `FORBIDDEN` for the stored token.

---

## 3. REST API

Base path `/api`; JSON in/out. Auth = `X-Player-Token` header (alternative: `token` string field in the body; the header wins). Response types below are the ones declared in `shared/protocol.ts`.

### 3.1 Endpoints

#### `POST /api/games` (create room)
- **Request**: optional empty JSON body. No client state accepted.
- **201** `CreateGameResponse`:
```json
{ "roomId": "7KQ2M9XA", "token": "q3J0…43chars", "mark": "X", "game": { /* GameView, you:"X" */ } }
```
- **Errors**: `SERVER_BUSY` 503 (room cap).

#### `POST /api/games/:roomId/join` (join or rejoin)
- **Request**: `X-Player-Token` optional. Room ID case-insensitive.
- **200** `JoinGameResponse`: `{ roomId, token, mark, rejoined, game }`
  - Token already owns a seat → `rejoined: true`, same `mark`/`token`, current snapshot (works on finished rooms).
  - Non-empty foreign token → `403 FORBIDDEN`.
- **Errors**: `ROOM_NOT_FOUND` 404 · `GAME_FULL` 409 · `GAME_ALREADY_FINISHED` 409 · `FORBIDDEN` 403.

#### `GET /api/games/:roomId` (snapshot)
- **Request**: optional `X-Player-Token`. **200** `{ game: GameView }` (`you` from token, else null). `ROOM_NOT_FOUND` 404.

#### `POST /api/games/:roomId/moves` (make a move)
- **Request**: `X-Player-Token` **required**; body `{ "cell": 0..8 }` (`MoveRequest`). Any other fields (`board`, `turn`, `result`, …) are ignored.
- **200** `MoveResponse`: `{ "game": GameView, "move": { "mark": "X", "cell": 4, "moveCount": 3 } }`
- **Errors** (validation order: first failure wins):
  1. missing token → `401 BAD_TOKEN`
  2. malformed JSON → `400 INVALID_REQUEST`
  3. unknown room → `404 ROOM_NOT_FOUND`
  4. token not seated in this room → `403 FORBIDDEN`
  5. `status === 'waiting'` → `409 GAME_NOT_READY`
  6. `status === 'finished'` → `409 GAME_ALREADY_FINISHED`
  7. `cell` not an integer in `[0, 8]` → `400 INVALID_CELL`
  8. `turn !== mark` → `409 NOT_YOUR_TURN`
  9. `board[cell] !== null` → `409 CELL_OCCUPIED`

  (1-2 in the transport layer; 3-9 in `RoomStore.makeMove`.)

#### `POST /api/games/:roomId/restart` (rematch or mid-game reset)
- **Request**: `X-Player-Token` **required**; empty JSON body. Any other fields are ignored.
- **Effect**: same room, same seats, same tokens. Board cleared, `result = null`, `moveCount = 0`, `round++`, `status = 'playing'`, `turn = startingMark(round)` (odd rounds X, even rounds O), `version++`. Emits `room:update` with reason `game:restarted`.
- **200** `RestartResponse`: `{ "game": GameView }` (`you` from the caller's token).
- **Errors** (order): 1. missing token → `401 BAD_TOKEN`; 2. unknown room → `404 ROOM_NOT_FOUND`; 3. token not seated → `403 FORBIDDEN`; 4. `status === 'waiting'` → `409 GAME_NOT_READY`.

#### `GET /health` → `200 { ok, uptimeSec, rooms }`
#### `GET /g/:roomId` → `302` to `/#/g/:ROOMID` (path-style invite link convenience)
#### Anything else under `/api` → `404 NOT_FOUND`

### 3.2 Error envelope & status mapping

```json
{ "error": { "code": "CELL_OCCUPIED", "message": "That square is already taken. Pick an empty one." } }
```

| code | HTTP | Raised when |
|---|---|---|
| `INVALID_REQUEST` | 400 | JSON parse failure / body too large |
| `INVALID_CELL` | 400 | `cell` not an integer 0-8 |
| `BAD_TOKEN` | 401 | move or restart without a token |
| `FORBIDDEN` | 403 | token doesn't own a seat (move/restart) / foreign token on join while a seat is open |
| `ROOM_NOT_FOUND` | 404 | unknown/expired/malformed room id |
| `NOT_FOUND` | 404 | unknown API route |
| `GAME_FULL` | 409 | join when both seats are taken (fresh joiner) |
| `GAME_NOT_READY` | 409 | move or restart before the second player joined |
| `NOT_YOUR_TURN` | 409 | move out of turn |
| `CELL_OCCUPIED` | 409 | move on a taken cell |
| `GAME_ALREADY_FINISHED` | 409 | move or fresh join after the game ended (restart revives the room) |
| `SERVER_BUSY` | 503 | room cap reached |
| `INTERNAL` | 500 | unexpected exception (never leaks details) |

`message` is user-presentable; the UI toasts it verbatim.

---

## 4. WebSocket protocol (`/ws`)

Read-only projection; the server **never** accepts state mutations on the socket. Types: `ClientMessage` / `ServerMessage` in `shared/protocol.ts`.

### 4.1 Client → server

| Message | Fields | Effect |
|---|---|---|
| `subscribe` | `{ type, roomId, token? }` | Join the room's subscriber set. Server replies `state`; room gets `presence`. A supplied `token` personalises `game.you` in future pushes (no write ability). |
| `unsubscribe` | `{ type, roomId }` | Leave the set; room gets `presence` |
| `ping` | `{ type }` | App-level liveness (25 s interval); server replies `pong` |

URL: `ws(s)://host/ws` (optional query `?token=…` seeds the subscriber's token). Malformed JSON → `INVALID_MESSAGE`; bad/unknown room → `ROOM_NOT_FOUND`; unknown type → `UNKNOWN_MESSAGE`.

### 4.2 Server → client

| Type | Shape | When |
|---|---|---|
| `state` | `{ type:'state', roomId, game: GameView, viewers }` | After a successful `subscribe` |
| `update` | `{ type:'update', reason, actorMark, game: GameView, viewers }` | On every `room:update` store event |
| `presence` | `{ type:'presence', roomId, viewers }` | On subscribe/unsubscribe/disconnect |
| `error` | `{ type:'error', code, message }` | Bad subscribe, expired room (`ROOM_EXPIRED`), bad message |
| `pong` | `{ type:'pong' }` | Reply to `ping` |

`reason ∈ { 'room:created', 'player:joined', 'move:played', 'game:won', 'game:draw', 'game:restarted' }`; `actorMark` = mark that caused it (or null; for `game:restarted` it is the player who pressed Reset/Rematch).

Per-subscriber personalisation: the broadcast's `game` is the public view with `you` computed from **that socket's** token (tested: X's socket sees `you:'X'`, a spectator sees `null` for the same event).

### 4.3 Store events (internal)

`RoomStore` emits `'room:update'` (`RoomUpdate = { room, reason, actorMark, view }`) after create/join/move/restart, and `'room:expired'` (`room`) from the sweep. Typed helpers `onUpdate(listener)` / `onExpired(listener)` are provided.

### 4.4 Connection hygiene

- Server heartbeat every 30 s (ping; missed pong ⇒ terminate). Client app-level ping every 25 s.
- `maxPayload` 4 KB. Subscriber sets cleaned on close; empty sets deleted; `viewers` counts OPEN sockets only.
- Client reconnect: `min(8 s, 0.5 s · 2^attempt) + jitter(0..400 ms)`; attempt resets on open.

---

## 5. Validation logic (authoritative rules)

All rule checks live in `RoomStore.makeMove` / `joinRoom` / `restartRoom`; `engine.ts` contributes pure checks. The client performs **no** rule validation (only UX: disabling cells after finish, visual highlighting).

### 5.1 Win/draw evaluation: `evaluateBoard(board)`

```
WIN_LINES = rows [0,1,2][3,4,5][6,7,8] · cols [0,3,6][1,4,7][2,5,8] · diags [0,4,8][2,4,6]

for each line (a,b,c): if board[a] ≠ null ∧ board[a] == board[b] == board[c]
    → { winner: board[a], winningLine: [a,b,c], isDraw: false }
if every cell ≠ null → { winner: null, winningLine: null, isDraw: true }
else → { winner: null, winningLine: null, isDraw: false }
```
`resultFor(verdict)` maps a verdict to `GameResult | null` (`win` / `draw` / ongoing). Unit-tested: all 8 lines for X and O; mixed marks never win; full board without a line is a draw.

### 5.2 Input validation matrix

| Input | Rule | Failure |
|---|---|---|
| room id (any route) | trim + uppercase; must match `^[0-9A-HJKMNP-TV-Z]{8}$` | `ROOM_NOT_FOUND` |
| token (join, optional) | must match a seat token via constant-time compare | `FORBIDDEN` (seat open) / `GAME_FULL` (full) |
| token (move, restart) | required; must own a seat | `BAD_TOKEN` (absent) / `FORBIDDEN` |
| restart timing | `status !== 'waiting'` (seated both players present) | `GAME_NOT_READY` |
| `cell` | `typeof cell === 'number' && Number.isInteger && 0 ≤ cell ≤ 8` | `INVALID_CELL` |
| move ordering | `status='playing'` and `turn === mark` | `GAME_NOT_READY` / `GAME_ALREADY_FINISHED` / `NOT_YOUR_TURN` |
| cell occupancy | `board[cell] === null` | `CELL_OCCUPIED` |
| join availability | `status !== 'finished'` and a seat is free | `GAME_ALREADY_FINISHED` / `GAME_FULL` |
| body size | ≤ 8 KB JSON | `INVALID_REQUEST` |
| WS message | valid JSON ≤ 4 KB, known `type` | `INVALID_MESSAGE` / `UNKNOWN_MESSAGE` |

### 5.3 State machine

```
 (new) ──createRoom()──▶ waiting ──joinRoom() [both seats]──▶ playing ──winner|draw──▶ finished

 transitions:
   waiting  ──joinRoom(token)──▶ waiting    (idempotent rejoin, no state change)
   playing  ──restartRoom()──▶ playing      (mid-game Reset: board cleared, round++, starter flips)
   finished ──restartRoom()──▶ playing      (Rematch in the same room: board cleared, round++, starter flips)
   finished ──joinRoom(token)──▶ finished   (rejoin only; fresh joins are rejected with GAME_ALREADY_FINISHED)
   waiting | playing ──sweep (TTL 6h)──▶ (deleted)
   finished ──sweep (2×TTL)──▶ (deleted)
```

### 5.4 Atomicity argument

`makeMove` is synchronous: no `await` between reading `turn`/`board[cell]` and mutating. In Node's single-threaded loop concurrent requests are processed sequentially, so check-then-act cannot interleave: exactly one of two racing moves wins; the other observes the committed state and fails `NOT_YOUR_TURN`/`CELL_OCCUPIED`. `version` increases by exactly 1 per successful mutation.

### 5.5 TTL / sweeper

`sweep(now)` deletes rooms where `now - updatedAt > ttl(status)`: `ttlActiveMs` (6 h default) for `waiting|playing`, `ttlFinishedMs` (2×) for `finished`. Runs every `sweepIntervalMs` (5 min) and lazily via `maybeSweep()` (throttled to once a minute) on every store entry point. Expired rooms emit `room:expired` → WS subscribers get `ROOM_EXPIRED`.

---

## 6. Frontend internals (React)

### 6.1 Component tree

```
<StrictMode>
 └─ <App>
     ├─ background glows
     ├─ <header> brand (→ home)
     ├─ <SoundToggle/> (in the topbar; useSoundMuted via useSyncExternalStore)
     ├─ route.kind === 'home' ? <HomeView/> : <GameView roomId key=roomId/>
     │     <GameView>
     │       ├─ room code / net badge / copy-link / Reset (seated, playing; opens confirm) / new-game
     │       ├─ status banner (derived from game.status + game.you + game.turn)
     │       ├─ <Board game moveInFlight onMove/>   → 9 <button.cell> with <Piece/> or empty
     │       │    └─ <WinStrike boardRef winningLine winner/>  (when finished with a win)
     │       ├─ <PlayerChips game/>
     │       ├─ <aside> <Feed entries/> + stats (you / round / watchers / state version)
     │       ├─ <ResultOverlay game onRematch onPlayAgain onHome busy/>   (when finished, deferred 1.1 s)
     │       └─ <ConfirmDialog/>   (only while the Reset confirmation is pending)
     └─ <Toasts/>   (toastBus via useSyncExternalStore)
```

Components are pure functions of props/snapshot. No component computes game outcomes; `Board` merely renders `game.board` and forwards clicks.

### 6.2 `useGame(roomId)`: the room session hook

State: `game: GameView | null`, `net: 'connecting'|'live'|'offline'`, `viewers`, `feed: LogEntry[]`, `moveInFlight`, `restartInFlight`.
Refs: `tokenRef`, `gameRef` (latest snapshot for callbacks), `socketRef`, `pollTimerRef`, `moveInFlightRef`, `restartInFlightRef`, `activeRef`, `joinRef` (StrictMode join dedupe).

**`applySnapshot(next)`**: the single intake point for REST responses and WS pushes:
```
if prev && same room && next.version < prev.version → ignore (stale)
game = next; setGame(next)
feed = deriveFeed(prev, next) prepended (cap 40)
```
`deriveFeed` diffs consecutive snapshots (round bump → `Round N started. <mark> moves first`; newly joined seats, newly filled cells, status → finished) so the feed is correct after reconnects without any server-side log. `soundForDiff(prev, next)` uses the same diff to pick a sound cue (`place-x|place-o|win|lose|draw|reset`); a first snapshot (`prev === null`, e.g. after a refresh) is silent, and spectators get no win/lose cue. `makeMove` failures play `invalid`.

**Enter-room effect** (per `roomId`):
1. `enterRoom()`: rejoin with stored token → or fresh join → or spectator `GET`. `adoptSeat(res)` is the single place a seat is remembered (tokenRef + localStorage + snapshot); `enterAsSpectator()` is the single read-only fallback. `ROOM_NOT_FOUND` → toast + home; `FORBIDDEN` → drop the stale token and retry join, else spectator. Returns `true|false`.
2. On success → `openSocket()`: subscribe; `onStatus` toggles polling fallback; `onUpdate` calls `applySnapshot` (+ "You win! 🎉" toast on `game:won` by me; "Opponent restarted the game. Round N" toast on `game:restarted` when `actorMark !== game.you`); `onServerError(ROOM_NOT_FOUND|ROOM_EXPIRED)` → toast + home.
3. Cleanup closes socket + polling. StrictMode guard: the first unmount schedules a `setTimeout(0)` reset of `joinRef`; the synchronous remount re-arms `activeRef`, so the second effect run reuses the *same* join attempt instead of firing a second `POST /join`.
4. `visibilitychange → visible` triggers one `GET` resync.

**`makeMove(cell)`**: guard `moveInFlight`/finished → set flag → `api.makeMove(roomId, token, cell)` → `applySnapshot` on success; on `ApiError` toast the server's message + `refreshFromServer()` (view may have drifted); clear flag in `finally`.
Deliberately **no client-side rule checks**: occupied/out-of-turn clicks reach the server and surface its error.

**`restart()`**: guard `restartInFlight` → spectators are told they cannot restart → `api.restartGame(roomId, token)` → `applySnapshot` on success; on `ApiError` toast the server's message + `refreshFromServer()`; clear flag in `finally`. Both UI entry points call it: the header **Reset** button (rendered only when `game.you && game.status === 'playing'`) and the result overlay's **Rematch in this room** button.

### 6.3 Routing (`useHashRoute`)

Hash routes: `#/` → home; `#/g/<roomId>` → game. `parseHash` validates against `ROOM_ID_PATTERN`. `navigate(route, {replace})` sets `location.hash` (or `replaceState` + synthetic event). Hash routing keeps invite links working under static/iframe hosting; the server additionally 302s `/g/:id` → `/#/g/:id`.

### 6.4 `api.ts` / `socket.ts` / `session.ts`

- `api.ts`: `request<T>()`: fetch with JSON headers, `X-Player-Token`; non-ok → `ApiError(code, message, status)` parsed from the error envelope; network failure → `ApiError('NETWORK', …, 0)`.
- `socket.ts`: `RoomSocket`: builds `ws(s)://host/ws?room=…&token=…`; on open sends `subscribe` and starts 25 s app-ping; dispatches `state/update/presence/error` to callbacks; on close (not `closed`) reports `offline` and schedules `connect()` with exponential backoff + jitter; `close()` is idempotent.
- `session.ts`: `sessionStore` over `localStorage["ttt.sessions.v1"]` with try/catch (private mode safe); `createRoomAsPlayer()` is the one place that creates a room and stores the seat (used by Home and by "New room"/New game).

### 6.5 `WinStrike`, `ConfirmDialog`, `sound.ts`

- **`WinStrike`**: on mount and on `ResizeObserver` ticks it reads `getBoundingClientRect()` of the board and of the first/last winning cells, converts cell centers to board coordinates, extends the endpoints by `min(span * 0.12, 26px)`, offsets the quadratic control point along the perpendicular by `span * 0.028` for a hand-drawn bow, and sets `stroke-dasharray` / `stroke-dashoffset` to the estimated curve length (`chord * 1.06`). CSS animates `stroke-dashoffset` to 0 after a `.28 s` delay so the stroke lands just after the last piece pops in. Width/height follow the board box; `pointer-events: none` keeps clicks aimed at cells; `z-index: 3` puts it above the cells.
- **`ConfirmDialog`**: generic modal (`title`, `body`, `confirmLabel`, `cancelLabel`, `busy`, `onConfirm`, `onCancel`). Focus moves to Cancel on open; Escape and a backdrop click cancel; the confirm button is `btn-danger` and disabled while `busy`. `GameView` owns the `confirmReset` boolean: header **Reset** sets it; dialog cancel clears it; dialog confirm clears it and calls `restart()`.
- **`sound.ts`**: lazily builds one `AudioContext` (on a user gesture); `playSound(name)` schedules enveloped oscillators (`tone`) and, for placements, a filtered noise burst (`tap`). No files, no network. `soundBus` is a tiny external store (`isMuted`, `setMuted`, `subscribe`) persisted under `localStorage["ttt.sound.v1"]`; `useSoundMuted()` binds it with `useSyncExternalStore`.

### 6.6 `ResultOverlay` timer

When `game.status === 'finished'` it waits 1100 ms (winning-line animation visible first). The timeout closure re-checks `roomId` + `version` before showing, and the effect cleanup cancels on unmount, so a stale timer cannot surface over a new room.

### 6.7 Invite link

`inviteUrl(roomId) = location.origin + '/#/g/' + roomId` → copied by `#btn-copy` (Clipboard API with `execCommand` fallback, label flips to "Copied!").

---

## 7. Test inventory (57 tests, `npm test` → `node --import tsx --test tests/*.test.ts`)

| Suite | Focus |
|---|---|
| `engine.test.ts` (10) | board creation, turn order + starter alternation (`startingMark`), cell validation, all 8 win lines, O win, draw, in-progress, mixed marks, `resultFor` |
| `roomStore.test.ts` (28) | id/token shape, token non-leak, join/O assignment, case-insensitivity, idempotent rejoin, `GAME_FULL`, `ROOM_NOT_FOUND`, `FORBIDDEN`, alternation, `NOT_YOUR_TURN` + state-untouched proof, `CELL_OCCUPIED` + snapshot equality before/after, 8 invalid cell types, token-less move, `GAME_NOT_READY`, X win, O win, draw, moves after finish, join after finish, event emission + redaction + version monotonicity, view immutability, TTL sweep, 500 unique room ids, **restart: mid-game reset, rematch after finish, spectator/missing-room/waiting-room rejections, `game:restarted` event + redaction, round starts at 1** |
| `api.test.ts` (11) | status codes & envelopes for every endpoint/error path, rejoin, full win flow, `you` from token, **ignored forged board**, malformed JSON, `/health`, token-in-body, **restart: reset + rematch + error envelope (BAD_TOKEN, GAME_NOT_READY, FORBIDDEN)** |
| `ws.test.ts` (8) | subscribe snapshot (no token leak), fan-out to player+spectator with per-socket `you`, `game:won` broadcast, **`game:restarted` broadcast with personalised `you`**, presence counting + disconnect cleanup, missing-room error, garbage handling, **read-only enforcement (mutations over WS change nothing)** |
| `tests/e2e/*.cjs` (optional) | two Playwright browsers: create → link join → live moves → invalid-move toasts (occupied + out-of-turn) → X win overlay + winning line → refresh recovery for both players → spectator → **rematch in the same room (starter flips)** → **strike line on the winning cells** → **mid-game reset: confirm dialog, cancel keeps the board, confirm resets + opponent toast** → new room → draw → bogus code → mobile viewport; plus WS-blocked → polling fallback. Run against dev (Vite :5173) and prod (:3000) |

---

## 8. Sequence details for edge paths

### 8.1 Two players click the same empty cell "simultaneously"
Only the player whose `turn === mark` passes check 8; the other gets `NOT_YOUR_TURN`. After a successful move the cell is non-null, so a duplicate submit fails check 9 (`CELL_OCCUPIED`). Idempotence is at the UI level (`moveInFlight`); correctness at the server level.

### 8.2 Stale client (missed broadcast) tries to move
The request is validated against the *server's* state: e.g. it thinks it's X's turn but the server advanced → `NOT_YOUR_TURN`; the error path calls `refreshFromServer()`. The client can never force a move from an old view.

### 8.3 Refresh during `waiting`
Token rejoin returns `mark: 'X'`, `status:'waiting'`; the invite link is shown again. When O joins later, the WS push (or polling) transitions the rehydrated tab to `playing`.

### 8.4 Refresh after finish
Token rejoin on a finished room is allowed (`rejoined: true`); `result` and `winningLine` render from the snapshot → overlay reappears (the "You win" toast is tied to the `game:won` WS update, so it does not re-fire).

### 8.5 Unknown or expired room link
`join` → `404 ROOM_NOT_FOUND` (or WS `error` after expiry) → toast "That room does not exist or has expired." + `navigate(home, {replace:true})`.

### 8.6 Same browser opens the room twice (two tabs)
Both tabs share the `localStorage` token → same seat; both rejoin idempotently; either tab's move is valid on that seat's turn; the other tab updates via WS (or gets `NOT_YOUR_TURN` if racing its own move). In dev, StrictMode's double-effect is absorbed by the `joinRef` dedupe.

### 8.7 Restart during play or after the result
`restartRoom` validates room → seat → not waiting, then resets atomically (synchronous). If both players press Reset at nearly the same moment, each request is processed in turn: the first clears the board and bumps `round` to N+1; the second then clears the already-clear board and bumps `round` to N+2. No corruption: the last broadcast (`game:restarted`, round N+2) is the state every client converges to, and the starter is whatever `startingMark(round)` says. The `version` guard drops any broadcast that arrives out of order. A player who refreshes after a rematch rejoins the same seat and sees the current round from the snapshot.

### 8.8 WebSocket blocked by a proxy
`socket.connect()` either throws (constructor) or errors → status `offline` → `startPolling()` (2 s `GET`). Every snapshot still flows through `applySnapshot` with version guarding, so the UI converges identically.
