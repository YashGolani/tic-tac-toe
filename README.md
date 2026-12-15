# Multiplayer Tic Tac Toe: TypeScript (React + Node)

A real-time, two-player Tic Tac Toe game with a **server-authoritative game engine**. The backend owns all game state; the React frontend only sends player _intents_ (`create`, `join`, `move cell #`) and renders the snapshots the server sends back. The client never sends, computes, or controls the board.

|               |                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Backend**   | TypeScript on Node.js (≥20): Express 5 + `ws`, compiled with `tsc`, dev via `tsx`                                   |
| **Frontend**  | TypeScript + **React 18** + **Vite 6** (no other runtime deps)                                                      |
| **Shared**    | `shared/protocol.ts`: wire types + constants imported by _both_ sides                                               |
| **Transport** | REST for actions + WebSocket (read-only) broadcasts + automatic polling fallback                                    |
| **Tests**     | 57 automated tests (`node --test` with `tsx`): engine, store, REST, WebSocket, plus optional Playwright browser E2E |
| **Storage**   | In-memory rooms with TTL sweeper                                                                                    |

---

## Quick start

```bash
npm install
npm start          # builds web (vite) + server (tsc), then serves everything on :3000
```

The terminal then shows exactly one line with the URL to open:

```
  Tic Tac Toe is running at http://localhost:3000
```

> **About "0.0.0.0"**: the server binds `0.0.0.0` by default, which is a _bind
> address_ meaning "all network interfaces", localhost included. The startup line
> always shows the address you can click: `http://localhost:<port>`.

### Port & host options

| Command                    | What it does                                                               |
| -------------------------- | -------------------------------------------------------------------------- |
| `npm start`                | Binds `0.0.0.0:3000` → reachable at `localhost` **and** from your LAN      |
| `npm start -- --local`     | Binds `127.0.0.1:3000` → this machine only (no firewall prompt on Windows) |
| `npm start -- --port 4000` | Use a different port                                                       |
| `PORT=4000 npm start`      | Same, via environment variable (any OS)                                    |

If the chosen port is already in use, the server **doesn't crash**: it prints a note and automatically tries the next port (3001, 3002, ...). The startup line shows the port it actually bound. `--port 0` asks the OS for any free port.

### Development mode (hot reload for both sides)

```bash
npm run dev        # tsx watch (API :3000) + vite dev server (:5173, proxies /api and /ws)
# open http://localhost:5173
```

### All scripts

| Script              | What it does                                                                |
| ------------------- | --------------------------------------------------------------------------- |
| `npm run dev`       | Backend (`tsx watch`, :3000) + Vite dev server (:5173) together             |
| `npm run build`     | `vite build` → `web/dist`, `tsc` → `dist/server`                            |
| `npm start`         | Build, then serve API + WebSocket + the built React app on one port (:3000) |
| `npm test`          | 57 unit + integration tests (`node --import tsx --test tests/*.test.ts`)    |
| `npm run typecheck` | Strict `tsc --noEmit` for both the server and web projects                  |
| `npm run test:e2e`  | Optional Playwright browser tests (see below)                               |

Environment variables: `PORT` (3000), `HOST` (0.0.0.0), `TTL_HOURS` (6), `SWEEP_SECONDS` (300), `WEB_DIST` (override built-frontend path). CLI flags (`--local`, `--host <addr>`, `--port <n>`) override env vars.

### Playing with a friend

**Same machine:** open `http://localhost:3000`, click **Create new game**, then open the invite link in a second browser window (use a private/incognito window so it gets its own seat).

**Another device on your LAN:** replace `localhost` in the invite link with your machine's LAN IP, e.g. `http://192.168.1.20:3000/#/g/7KQ2M9XA` (find it with `ipconfig` on Windows or `ifconfig`/`ip addr` on macOS/Linux). If it doesn't connect, your firewall may be blocking Node: allow it, or keep everything on one machine.

_(In dev mode on :5173, invite links point at :5173 and Vite proxies API + WebSocket to :3000.)_

### Running the browser E2E tests (optional)

```bash
npx playwright-core install chromium --only-shell   # one-time browser download
npm start &                                          # server must be running
npm run test:e2e
```

- `tests/e2e/play.e2e.cjs`: two real browser players: create → join via link → live moves → invalid-move toasts (occupied + out-of-turn) → X win overlay → **refresh recovery** → spectator → **rematch in the same room** → **strike line on win** → **mid-game reset with confirmation dialog (cancel keeps the board)** → new room → draw → bogus codes → mobile viewport. (Also refreshes the screenshots in `docs/screenshots/`.)
- `tests/e2e/fallback.e2e.cjs`: blocks `WebSocket` in the page and proves the polling fallback keeps both players in sync.

`BASE=http://localhost:5173 npm run test:e2e` runs the same suite against the Vite dev server.

---

## How the requirements are met

| Requirement                        | Where / how                                                                                                                                                                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create a new game room             | **Create new game** → `POST /api/games`; creator is seated **X**                                                                                                                                                                                                     |
| Join via room ID or link           | Home input accepts an 8-char code _or_ a pasted invite URL; invite links use the `#/g/:roomId` hash route (server also redirects `/g/:roomId` → `/#/g/:roomId`); `POST /api/games/:roomId/join`                                                                      |
| Assigned as X or O                 | First seat = X, second = O, assigned by the server; shown in player chips and the "You" stat                                                                                                                                                                         |
| View the current board             | `<Board>` renders the latest server snapshot (REST + WebSocket pushes)                                                                                                                                                                                               |
| Make moves turn by turn            | Cell click → `POST /api/games/:roomId/moves` with `{ cell }` only; server validates order                                                                                                                                                                            |
| See whose turn it is               | Status banner ("Your turn, you are X" / "Opponent's turn: O is thinking…") + highlighted player chip                                                                                                                                                                 |
| See invalid move errors            | Server rejects with a typed error (`NOT_YOUR_TURN`, `CELL_OCCUPIED`, `GAME_ALREADY_FINISHED`, …); the UI toasts the server's message. The client does **not** pre-validate rules: illegal attempts genuinely hit the server                                          |
| See the final result               | `result: { outcome: 'win' \| 'draw', winner, winningLine }`; overlay + highlighted cells + a hand-drawn strike line across the three winning cells (SVG, measured from the real cell positions, so it is correct for rows, columns and diagonals at any board size)  |
| Restart after the game (same room) | Overlay button **Rematch in this room** → `POST /api/games/:roomId/restart`; board clears, seats and room id stay, the starter alternates each round                                                                                                                 |
| Reset the current game             | Header button **Reset** (seated players only, while playing) opens a confirmation dialog (**Reset this game?** with Cancel / Yes, reset; Escape or a backdrop click cancels, focus starts on Cancel) → same endpoint; board clears, the next round flips the starter |
| Refresh and recover state          | Seat token in `localStorage` per room; on load the client calls `POST …/join` with that token, an idempotent **rejoin** restoring seat, board, turn and result from the server                                                                                       |
| Explain the transport choice       | [Why REST + WebSocket + polling](#why-rest--websocket--polling) and `docs/HLD.md`                                                                                                                                                                                    |
| Extra: spectators                  | A 3rd+ visitor gets a read-only live view (`you: null`) instead of an error                                                                                                                                                                                          |
| Extra: sound                       | Synthesized Web Audio effects for placement, win, lose, draw, reset and invalid moves (no audio files); topbar toggle, persisted in `localStorage`                                                                                                                   |

---

## Architecture: why REST + WebSocket + polling?

A **hybrid** of three transports, each used for what it is good at:

1. **REST for actions: create / join / move.**
   Every state _change_ is a single request/response with an explicit outcome. The server returns the new authoritative snapshot (or a typed error + proper HTTP status: 400/401/403/404/409). Mutations are atomic (the store serialises them), APIs are curl-able, and if a move is rejected the client gets the reason synchronously.

2. **WebSocket for live _broadcasts_ (read-only).**
   When either player does anything, every subscriber of the room (both players, spectators) receives the new snapshot in milliseconds. The socket is deliberately **read-only**: it accepts only `subscribe` / `unsubscribe` / `ping`. State changes still go through REST, so there is exactly one mutation path and one set of validations. (A test proves no WebSocket message type can mutate state.)

3. **Polling as an automatic fallback.**
   If the WebSocket cannot connect or drops, the client polls `GET /api/games/:roomId` every 2 s until the socket reconnects (exponential backoff). The header badge shows `live` vs `offline (polling)`. Real-time degrades gracefully instead of failing hard.

**Why not pure WebSocket?** You'd rebuild request/response correlation, retries and error semantics by hand, and lose curl-ability. **Why not pure polling?** 2 s latency and wasted load. The hybrid gives instant updates, clean error semantics and a safety net.

**Source of truth.** All mutations happen inside `RoomStore` (single Node process, synchronous methods). Node's event loop makes each store method atomic with respect to concurrent requests: two racing moves cannot both succeed; the second sees the first's committed state and gets `NOT_YOUR_TURN`/`CELL_OCCUPIED`. The client stores no authoritative state: it keeps the last snapshot it was _told_ and re-fetches on doubt.

```
┌──────────────────────────────┐        actions: POST create/join/move (intents only)        ┌──────────────────────────┐
│  React app (Browser A, X)    │ ───────────────────────────────────────────────────────────▶ │  Express REST API         │
│  web/src (Vite, TS)          │ ◀──────────────── snapshot or typed error ────────────────   │  server/http/api.ts       │
│                              │                                                               │        │                  │
│                              │ ◀═════ WS push: state/update/presence ═══════════════════    │        ▼                  │
└──────────────────────────────┘                                                               │  RoomStore                │
┌──────────────────────────────┐                                                               │  server/game/roomStore.ts │
│  React app (Browser B, O)    │ ◀═════ WS push ══════════════╗                              │  (single source of truth) │
└──────────────────────────────┘                               ║                               │        │ emits            │
┌──────────────────────────────┐                               ║                               │        ▼ room:update      │
│  Spectator (3rd+ visitor)    │ ◀═════ WS push ═══════════════╩═════════════════              │  WS hub (server/ws)       │
└──────────────────────────────┘   (fallback: GET …/games/:id every 2 s)                      └──────────────────────────┘
```

### Security model (seats & tokens)

- Creating a game issues an opaque 256-bit **seat token** to the creator (seat X). Joining issues one to the joiner (seat O). The token is a capability: whoever holds it controls that seat.
- The token is returned once to its owner and persisted in `localStorage` (per room). It is **never** included in any snapshot, broadcast, or room view (tests assert this).
- WebSocket subscribers authorise by room ID only: read snapshots, never mutate. The server decides who "you" are from your token, never from client-claimed identity.
- The client cannot influence the board: only `{ cell }` is read from move requests; extra fields (a forged `board`/`result`) are ignored; there is a test for exactly that.

### Recovery after refresh

`localStorage["ttt.sessions.v1"][roomId] = { token, mark }`. On mount for `#/g/:roomId` the hook calls `POST …/join` with the stored token → server recognises the seat → returns the same mark plus the current snapshot (`rejoined: true`). Same flow covers crash recovery, duplicate tabs, and re-opening a finished game. If the room is gone (`404 ROOM_NOT_FOUND`), the UI toasts and routes home.

### What happens with 3+ players?

The first two get seats X and O. Anyone else becomes a **spectator**: live read-only board, `you: null`.

### Expiry / cleanup

A sweeper drops rooms idle longer than `TTL_HOURS` (unfinished) or `2×TTL_HOURS` (finished). Subscribed sockets get `ROOM_EXPIRED`.

---

## Project structure

```
tic-tac-toe/
├── shared/
│   └── protocol.ts            # WIRE CONTRACT: types (GameView, ServerMessage, …) + constants, used by server AND web
├── server/                    # TypeScript backend (NodeNext ESM)
│   ├── index.ts               # createServer() + direct-run entry, graceful shutdown
│   ├── app.ts                 # express app: /health, /api, static web/dist, /g/:id redirect
│   ├── config.ts              # tunables (port, TTL, limits, webDist resolution)
│   ├── game/
│   │   ├── engine.ts          # PURE rules: board, win/draw evaluation
│   │   ├── roomStore.ts       # THE source of truth: create/join/move/validate/sweep (EventEmitter)
│   │   ├── errors.ts          # GameError + subclasses (code + message)
│   │   └── ids.ts             # room IDs, seat tokens, constant-time compare
│   ├── http/api.ts            # REST router: thin layer over RoomStore
│   └── ws/wsHub.ts            # WS hub: subscribe, snapshots, per-socket `you`, presence, heartbeat
├── web/                       # React + Vite + TypeScript frontend
│   ├── index.html
│   ├── vite.config.ts         # root=web/, @shared alias, dev proxy (/api, /ws) → :3000
│   ├── tsconfig.json
│   └── src/
│       ├── main.tsx           # createRoot + StrictMode
│       ├── App.tsx            # hash router (home | game), top bar, toasts
│       ├── api.ts             # typed REST client (intents only)
│       ├── socket.ts          # WS subscriber, auto-reconnect w/ backoff
│       ├── session.ts         # seat persistence (localStorage)
│       ├── styles.css
│       ├── hooks/
│       │   ├── useGame.ts     # room session: enter/join/rejoin, snapshots, socket+polling, makeMove, restart
│       │   ├── useHashRoute.ts# tiny hash router (#/g/:roomId)
│       │   ├── useSound.ts    # subscribes to the mute preference
│       │   └── useToasts.ts   # toast pub/sub
│       ├── sound.ts           # synthesized Web Audio effects + mute store (no assets)
│       ├── components/
│       │   ├── HomeView.tsx   # create / join form
│       │   ├── GameView.tsx   # game screen composition
│       │   ├── Board.tsx      # 9 cells rendered from the server snapshot
│       │   ├── Piece.tsx      # animated X / O SVG
│       │   ├── WinStrike.tsx  # marker-style strike across the winning cells
│       │   ├── ConfirmDialog.tsx  # confirm modal (Reset)
│       │   ├── SoundToggle.tsx    # topbar mute switch
│       │   ├── PlayerChips.tsx
│       │   ├── ResultOverlay.tsx  # final result dialog (deferred 1.1 s)
│       │   ├── Feed.tsx       # match feed (derived from snapshot diffs)
│       │   ├── Toasts.tsx
│       │   └── Icons.tsx
│       └── utils/rooms.ts     # room-code parsing, invite URL, cell names
├── tests/                     # node --test suites, TypeScript via tsx (57 tests)
│   ├── engine.test.ts         # pure engine (10)
│   ├── roomStore.test.ts      # state machine + validation matrix (23)
│   ├── api.test.ts            # REST over real HTTP (9)
│   ├── ws.test.ts             # WS snapshots, broadcasts, presence, read-only proof (7)
│   └── e2e/                   # optional Playwright browser tests (.cjs)
├── docs/
│   ├── HLD.md · LLD.md · screenshots/
├── tsconfig.base.json · tsconfig.server.json · tsconfig.web.json
└── package.json
```

---

## API quick reference

Base URL `http://localhost:3000`. All bodies JSON. Errors: `{ "error": { "code", "message" } }`. Exact types live in `shared/protocol.ts`.

| Method | Path                         | Body / Header                        | Success                                       | Purpose                                    |
| ------ | ---------------------------- | ------------------------------------ | --------------------------------------------- | ------------------------------------------ |
| `POST` | `/api/games`                 | (none)                               | `201 { roomId, token, mark:"X", game }`       | Create room, become X                      |
| `POST` | `/api/games/:roomId/join`    | `X-Player-Token` optional (rejoin)   | `200 { roomId, token, mark, rejoined, game }` | Join as O (or rejoin)                      |
| `GET`  | `/api/games/:roomId`         | `X-Player-Token` optional            | `200 { game }`                                | Current snapshot                           |
| `POST` | `/api/games/:roomId/moves`   | `X-Player-Token` + `{ "cell": 0-8 }` | `200 { game, move }`                          | Play a move                                |
| `POST` | `/api/games/:roomId/restart` | `X-Player-Token` (seated player)     | `200 { game }`                                | Reset mid-game or rematch in the same room |
| `GET`  | `/health`                    | (none)                               | `200 { ok, uptimeSec, rooms }`                | Liveness                                   |

Error codes: `ROOM_NOT_FOUND` 404 · `INVALID_CELL` / `INVALID_REQUEST` 400 · `BAD_TOKEN` 401 · `FORBIDDEN` 403 · `GAME_FULL` / `GAME_NOT_READY` / `NOT_YOUR_TURN` / `CELL_OCCUPIED` / `GAME_ALREADY_FINISHED` 409 · `SERVER_BUSY` 503.

WebSocket: `ws://host/ws`. Client sends `{type:"subscribe", roomId, token?}`; server pushes `{type:"state"|"update", game, reason, viewers}`, `{type:"presence", viewers}`, `{type:"error", code, message}`.

Full schemas, validation order and event contracts: **`docs/LLD.md`**. Components and data flows: **`docs/HLD.md`**.

---

## Design decisions & trade-offs

- **TypeScript everywhere, one protocol module.** `shared/protocol.ts` defines `GameView`, the REST payloads, and the WebSocket message unions. Server code imports it with NodeNext `.js` specifiers; the web app imports it via the `@shared` alias (declared once in Vite config and `tsconfig.web.json`). A change to a wire shape breaks compilation on whichever side is out of date.
- **React without extra baggage.** One custom hook (`useGame`) owns the room session; components are pure renderers of the snapshot. No state library, no router library: routing is a 40-line hash router, which also keeps invite links working when the built app is hosted as static files or inside an iframe.
- **StrictMode-safe joining.** React 18 StrictMode runs effects twice in dev; joining is deduplicated per room (`joinRef`) so the mount→cleanup→mount cycle reuses the in-flight join instead of racing for the last seat.
- **In-memory store, single process.** Simple and correct for scope; TTL sweeper bounds memory. `RoomStore` + `room:update` are the seams for Redis/pub-sub if this ever scales out.
- **Client does not pre-validate rules.** The UI sends the intent (it merely disables cells after the game ends) and displays the server's rejection message.
- **Versioned snapshots.** Every mutation bumps `state.version`; clients ignore snapshots with an older version, so REST responses and WS broadcasts can arrive in any order without regressing the UI.
- **Realistic touches, zero assets.** The winning strike is an SVG stroke whose geometry is measured from the real cell rectangles (`getBoundingClientRect`), with a little overshoot and a gentle bow like a hand-drawn marker line; a `ResizeObserver` re-measures on resize. Sounds are synthesized with the Web Audio API (enveloped oscillators plus a filtered noise tap for placement) so nothing is downloaded, and the mute preference lives in `localStorage`.
- **Rematch without leaving the room.** `restartRoom` is the only other mutation besides create/join/move: it clears the board and result, keeps the seats, tokens and room id, increments `round`, and flips the starter (`startingMark(round)`: odd rounds X, even rounds O) so neither player always moves first. It is allowed mid-game (Reset) and after the result (Rematch), by any seated player; spectators get `FORBIDDEN`. Both clients get a `game:restarted` broadcast, and the opponent sees a toast. Finished rooms still reject moves and fresh joins.

## Known limitations

- In-memory state: a server restart loses live rooms.
- Clearing `localStorage` loses control of that seat (you become a spectator).
- No auth beyond the seat-token capability model; no rate limiting beyond body-size and room-count caps.
