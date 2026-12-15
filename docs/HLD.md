# High-Level Design (HLD): Multiplayer Tic Tac Toe (TypeScript, React + Node)

## 1. Goals & scope

A two-player, real-time Tic Tac Toe game where **the backend is the only source of truth**. Clients exchange _intents_ (create room, join room, move on cell _i_) with the server, and render authoritative snapshots. Refresh-safe, invalid-move-proof, fully TypeScript on both sides.

**Functional requirements**

1. Create a game room → seated as **X**.
2. Join a room via **room ID or invite link** → seated as **O**.
3. View the current board; make moves turn by turn; always see whose turn it is.
4. Invalid moves produce visible errors sourced from the server.
5. Game ends with **X wins / O wins / Draw**.
6. Refreshing the page recovers the full current state, including the player's seat.
7. _(Extra)_ A 3rd+ visitor watches as a read-only spectator.

**Non-functional requirements**

- The client never sends or controls board state (all validation server-side).
- Live updates in milliseconds in the happy path; graceful degradation when WebSockets are blocked.
- No data loss _within_ a running server process; bounded memory via room TTL.
- Type safety across the wire: one shared protocol module compiles both sides.
- Only two runtime dependencies (`express`, `ws`); React/Vite/TS are build-time for the frontend.

**Out of scope**: accounts/auth, persistence across restarts, matchmaking, chat, horizontal scaling (the seams exist, see §7).

---

## 2. System context

```
╔══════════════════════════════════════════╗            ╔══════════════════════════════════════════════════╗
║  Browser A: React app (web/src, TS)      ║            ║            Node.js server (TypeScript)           ║
║  ┌────────────────────────────────────┐  ║  REST      ║  ┌────────────────┐      ┌────────────────────┐  ║
║  │ App → HomeView | GameView          │  ║  actions   ║  │ HTTP API       │─────▶│                    │  ║
║  │ useGame() hook owns the session    │◀─╫────────────╫─▶│ server/http/   │      │    RoomStore       │  ║
║  │   • snapshots → React state        │  ║            ║  │ api.ts         │      │  server/game/      │  ║
║  │   • api.ts  (typed REST client)    │──╫────────────╫─▶│                │      │  roomStore.ts      │  ║
║  │   • socket.ts (WS subscriber)      │  ║            ║  └────────────────┘      │  create/join/move  │  ║
║  └────────────────────────────────────┘  ║            ║         ▲                │  validate · sweep  │  ║
║                                          ║  WS push   ║         │                └─────────┬──────────┘  ║
╚══════════════════════════════════════════╝◀───────────╫─────────┼──────────────────────────┘ emits       ║
╔══════════════════════════════════════════╗            ║  ┌──────┴─────────┐                  'room:update'║
║  Browser B: same React app               ║◀───────────╫──│ WS hub         │◀─────────────────────────────┘  ║
║                                          ║  WS push   ║  │ server/ws/     │                                 ║
╚══════════════════════════════════════════╝            ║  │ wsHub.ts       │   static: web/dist (built React)║
                                                         ║  └────────────────┘   shared/protocol.ts (types)   ║
                                                         ╚══════════════════════════════════════════════════╝
```

**External actors**: 2 players (X, O) on separate browser contexts, any number of spectators. No third-party services (no CDN, no external fonts): everything is served by the same process.

**Shared contract**: `shared/protocol.ts` is the single definition of `GameView`, REST payloads, WebSocket message unions and constants (room-ID alphabet). Both server and web import it: wire drift fails compilation.

---

## 3. Components

| Component                  | Location                              | Responsibility                                                                                                                             | Key decisions                                                                                           |
| -------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| **Shared protocol**        | `shared/protocol.ts`                  | Types + constants for the wire: `GameView`, `ServerMessage`, `ClientMessage`, response shapes, error codes                                 | Type-only + pure constants, so it imports cleanly into Node (`.js` specifier) and is bundled by Vite    |
| **Frontend SPA**           | `web/src/`                            | Routing (hash), rendering snapshots, sending intents, seat persistence, WS subscription with polling fallback                              | React 18 + Vite, strict TS. Components render from the snapshot; all state lives in one hook            |
| **`useGame` hook**         | `web/src/hooks/useGame.ts`            | Room session: enter/join/rejoin, snapshot intake (`version`-guarded), socket + polling orchestration, `makeMove`                           | Single source of client state `game: GameView \| null`; never computes rules                            |
| **`api.ts` / `socket.ts`** | `web/src/`                            | Typed REST client (`ApiError` with `code`+`status`); WS subscriber with backoff reconnect                                                  | Intent-only requests; socket only `subscribe`/`ping`                                                    |
| **HTTP API**               | `server/http/api.ts`, `server/app.ts` | Parses requests, delegates to `RoomStore`, maps domain errors → HTTP status, serves `web/dist`, redirects `/g/:id` → `/#/g/:id`            | Thin: no rules here. Consistent JSON error envelope                                                     |
| **`RoomStore`**            | `server/game/roomStore.ts`            | **Single source of truth.** Rooms `Map`; `createRoom`, `joinRoom`, `makeMove`, `getRoomView`, `sweep`; typed `onUpdate`/`onExpired` events | Synchronous methods ⇒ atomic per request. Produces redacted views (no tokens). Version counter per room |
| **Game engine**            | `server/game/engine.ts`               | Pure functions: board creation, win/draw evaluation, turn progression, cell validation, `resultFor`                                        | No I/O; separately unit-tested                                                                          |
| **WS hub**                 | `server/ws/wsHub.ts`                  | Room-scoped pub/sub; `state` snapshot on subscribe; `update` + `presence` broadcasts; heartbeat; `ROOM_EXPIRED`                            | Auth by room ID (read-only); per-subscriber `you` from its token                                        |
| **IDs & crypto**           | `server/game/ids.ts`                  | 8-char room IDs, 256-bit seat tokens, constant-time compare                                                                                | Unambiguous alphabet; tokens never leave the server                                                     |
| **Errors**                 | `server/game/errors.ts`               | `GameError` subclasses with stable `code` + human `message`                                                                                | One vocabulary shared by REST, WS, and UI toasts                                                        |

---

## 4. Data model (high-level)

```
Room (in-memory, keyed by roomId)
├── id           8-char public room code (shareable)
├── board        9 cells ∈ {null, 'X', 'O'}          ← owned by server only
├── turn         'X' | 'O' | null
├── status       'waiting' → 'playing' ↔ 'finished'  (restart: finished → playing again)
├── result       null | { outcome: 'win'|'draw', winner, winningLine }
├── seats        { X: { token } | null, O: { token } | null }   ← tokens never leave the server
├── round        1 for the first game, +1 on every reset or rematch (starter alternates by round)
└── moveCount / version / createdAt / updatedAt
```

The **client-visible snapshot** (`GameView`) is the same minus tokens, plus `you` (the viewer's mark, or `null`). See LLD §2.

Client-side persistence: `localStorage["ttt.sessions.v1"][roomId] = { token, mark }`, the seat capability, nothing else. All game state is rebuilt from the server on load.

---

## 5. Key data flows

### 5.1 Create room

1. `HomeView` → `api.createGame()` → `POST /api/games`. Server generates roomId + X token, stores room (`waiting`), emits `room:update`.
2. Client saves `{token, mark}` to `localStorage`, navigates to `#/g/:roomId` (hash route → works for static hosting), `GameView` mounts, `useGame` claims the seat and opens the WS.
3. UI shows the invite link + code and "Waiting for an opponent".

### 5.2 Join room (via link or code)

1. Browser B opens the invite link `…/#/g/:roomId` (or `/g/:roomId`, which the server 302s to the hash form). The hash router mounts `GameView`; `useGame` calls `POST …/join` (no token).
2. Server seats B as **O**, flips `waiting → playing`, emits `room:update` (`player:joined`).
3. WS hub pushes the new snapshot to every subscriber: A's screen switches to "Your turn, you are X" **without reload**. B's response carries `{ token, mark: 'O', game }`; B subscribes.
4. Edge cases: full → `409 GAME_FULL` → spectator mode; finished → `409 GAME_ALREADY_FINISHED` → spectator; unknown → `404` → toast + home.

### 5.3 Make a move

1. Player clicks a cell in `<Board>`. **Only `{ cell: n }` + the `X-Player-Token` header** are sent.
2. `RoomStore.makeMove` validates in order: room exists → token owns a seat → not waiting/finished → cell integer 0-8 → this player's turn → cell empty.
3. Success: board updated, `moveCount++`, `version++`; `evaluateBoard` decides `playing → finished` (win/draw + `winningLine`) or advances `turn`; `room:update` emitted.
4. Mover's HTTP response carries the new snapshot. Every other subscriber gets it pushed over WS (`update` with reason `move:played|game:won|game:draw`).
5. Failure: `4xx { error: { code, message } }`; nothing mutates; the UI toasts the server's message and re-syncs via `GET` in case its view was stale.

```
Browser A            HTTP API            RoomStore             WS hub              Browser B
   │ POST /moves {cell:4} │                  │                    │                    │
   ├─────────────────────▶│ makeMove(room,token,4)                  │                  │
   │                      ├─────────────────▶│ validate…apply     │                    │
   │                      │                  ├─ emit room:update ─▶│                    │
   │                      │                  │                    ├─ push update ────▶│
   │◀── 200 {game, move} ─┤◀── result ───────┤                    │   (B renders live) │
   │ useGame → setState   │                  │                    │                    │
```

### 5.4 Refresh / recovery

1. Page reloads at `#/g/:roomId`. `useGame` finds `{token, mark}` in `localStorage` and calls `POST …/join` **with the token**.
2. Server recognises the token → returns the same seat + full snapshot (`rejoined: true`). Missing/foreign token: fresh join, or spectator via `GET` if full.
3. The hook re-subscribes on WS; the hub answers with a fresh `state` snapshot. Turn, board, result and the result overlay are restored. **No client state survives the refresh: it is rebuilt purely from the server.**

### 5.5 Turn notification

Derived, never stored: `isMyTurn = status==='playing' && turn === game.you` in `<Board>`/`GameView`. Both players read the same snapshot, so they always agree.

### 5.6 Game end

`evaluateBoard` returns a winner or a full board → `status: finished`, `turn: null`, `result` set, broadcast reason `game:won|game:draw`. The UI highlights `winningLine`, draws a marker-style strike line across the three winning cells immediately (so it is visible during the ~1.1 s before `<ResultOverlay>` opens), and plays a win/lose/draw cue. `<ResultOverlay>` then offers **Rematch in this room** (same room, same seats), **New room** (a fresh room) and **Back to home**. Finished rooms reject moves and fresh joins.

### 5.6(a) Restart: rematch or mid-game reset

1. Any seated player clicks **Rematch in this room** (result overlay) or **Reset** (header, while playing). Reset first opens a confirmation dialog (`<ConfirmDialog>`: Cancel is focused, Escape or backdrop click cancels) because it discards a game in progress; confirming calls `POST /api/games/:roomId/restart` (empty body). The rematch button does not need confirmation: the game is already over.
2. `RoomStore.restartRoom` checks: room exists → caller's token owns a seat → the room is not `waiting`. Then it clears the board and result, sets `moveCount = 0`, `round++`, `status = 'playing'`, `turn = startingMark(round)` (odd rounds X, even rounds O, so the starter alternates) and `version++`. Seats, tokens and room id never change.
3. `room:update` is emitted with reason `game:restarted`; the WS hub pushes the new snapshot to every subscriber, so both boards clear simultaneously. A remote restart shows the other player a toast (`Opponent restarted the game. Round N`); the match feed logs `Round N started. <mark> moves first`.
4. Errors: no token → `401 BAD_TOKEN`; spectator/foreign token → `403 FORBIDDEN`; room still `waiting` → `409 GAME_NOT_READY`; unknown room → `404 ROOM_NOT_FOUND`.

### 5.6(b) Realistic feedback (client-side only)

- **Winning strike**: `<WinStrike>` measures the three winning cell rectangles relative to the board and draws a bowed SVG stroke that overshoots the outer cells slightly, animated in with a dash offset (`.38 s`, starting after the last piece lands). A `ResizeObserver` re-measures on layout changes. The winner's mark picks the colour (X blue, O rose). Everything is derived from `result.winningLine`; no server support is needed.
- **Sounds**: `web/src/sound.ts` synthesizes short Web Audio effects (placement tap, win arpeggio, soft lose glide, draw knock, reset sweep, invalid buzz). The context is created lazily on the first user gesture. Cues are chosen by diffing consecutive snapshots in `useGame` (the same diff that feeds the match log), so reconnects stay in sync and a page refresh plays nothing. A topbar **Sound on / Sound off** toggle persists to `localStorage["ttt.sound.v1"]`.

### 5.7 Disconnect / degraded network

- WS drops → badge `offline (polling)`; `GET /api/games/:roomId` every 2 s; socket retries with exponential backoff + jitter and polling stops once `live` again.
- Server heartbeat (ping every 30 s) terminates dead sockets; presence recomputed on disconnect.
- A missed broadcast is harmless: every message and every `GET` carries the **whole** snapshot; stale (lower-version) snapshots are ignored client-side. Convergence needs no message log.

---

## 6. Transport choice (summary; full rationale in README)

| Concern                      | Transport                 | Why                                                                                              |
| ---------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------ |
| Mutations (create/join/move) | **REST**                  | atomic request/response, typed errors + HTTP statuses, simple to test/curl, single mutation path |
| State broadcasts             | **WebSocket (read-only)** | sub-100 ms fan-out to players + spectators; trivial server                                       |
| Resilience                   | **HTTP polling fallback** | works when WS is blocked; automatically engaged/retired by the client                            |

The socket can never mutate state (only `subscribe`/`unsubscribe`/`ping` accepted), so the validation surface is exactly the REST API.

---

## 7. Cross-cutting concerns

- **Consistency**: single-writer `RoomStore`; synchronous methods serialised by the event loop. `version` gives clients a total order to ignore stale snapshots.
- **Type safety across tiers**: `shared/protocol.ts`; strict mode on both tsconfigs; `npm run typecheck` gates both.
- **Security**: random 256-bit seat tokens (constant-time compare), never echoed in views/broadcasts; room IDs grant read-only access only; no client-supplied state is trusted; JSON body ≤ 8 KB; WS payload ≤ 4 KB; room IDs normalised and regex-validated. React escapes all strings by default (no `dangerouslySetInnerHTML` anywhere).
- **Error model**: domain error codes double as machine API codes; the UI always displays the _server's_ message.
- **Memory management**: TTL sweeper (`TTL_HOURS`, default 6 h; finished rooms 2×), capped room count (`SERVER_BUSY` beyond 10k), dead sockets reaped via heartbeat.
- **Dev ergonomics**: `npm run dev` runs `tsx watch` (API :3000) + Vite (:5173, proxying `/api` and `/ws`); `npm start` serves the built app and API from one port. Dev-mode StrictMode double effects are handled by the join dedupe in `useGame`.
- **Scalability path**: `RoomStore` + `room:update` events are the seams. Scale-out: swap the Map for Redis (transactional `makeMove`) and the in-process emitter for Redis pub/sub feeding each node's WS hub. Frontend and REST contract unchanged.
- **Testing strategy**: pure engine unit tests → store state-machine tests (each error code, immutability, TTL) → HTTP integration tests (statuses, forged-state rejection) → WS integration tests (snapshots, fan-out, personalisation, presence, read-only) → optional Playwright two-browser E2E incl. refresh recovery and the polling fallback (run against both dev and prod servers).

---

## 8. Risks & limitations

| Risk                        | Mitigation / note                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------- |
| Process restart loses rooms | Accepted for scope; store interface isolated for a persistent backend                   |
| Room ID guessing (40 bits)  | Grants read-only spectating only, never a seat or token; IDs are short for shareability |
| Token in `localStorage`     | Capability model; XSS mitigated by React escaping, no third-party scripts               |
| Player clears storage       | Loses control of their seat (becomes spectator); opponent's game is unaffected          |
| WS blocked by proxies       | Automatic polling fallback, tested                                                      |
