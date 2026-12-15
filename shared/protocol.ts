/**
 * Wire protocol shared by server and web.
 * ONLY types and pure constants live here: no runtime dependencies, so it
 * can be imported from Node (backend) and bundled by Vite (frontend) alike.
 */

/** A board cell: null (empty) or a player's mark. */
export type Mark = 'X' | 'O';
export type CellValue = Mark | null;
/** Row-major 3x3 board: [0..8]. */
export type Board = CellValue[];

export type GameStatus = 'waiting' | 'playing' | 'finished';

export interface GameResult {
  outcome: 'win' | 'draw';
  winner: Mark | null;
  /** The three cells that form the winning line (null for draws). */
  winningLine: number[] | null;
}

/** The PUBLIC snapshot of a room: the only state shape clients ever see. */
export interface GameView {
  roomId: string;
  board: Board;
  turn: Mark | null;
  status: GameStatus;
  result: GameResult | null;
  players: Record<Mark, { joined: boolean }>;
  moveCount: number;
  /** 1 for the first game in a room; +1 on every reset or rematch. */
  round: number;
  version: number;
  /** The viewer's own mark (from their token), or null for spectators. */
  you: Mark | null;
  createdAt: number;
  updatedAt: number;
}

/** Stable machine-readable error codes (REST body + WS + UI toasts). */
export type ErrorCode =
  | 'ROOM_NOT_FOUND'
  | 'INVALID_CELL'
  | 'INVALID_REQUEST'
  | 'BAD_TOKEN'
  | 'FORBIDDEN'
  | 'GAME_FULL'
  | 'GAME_NOT_READY'
  | 'NOT_YOUR_TURN'
  | 'CELL_OCCUPIED'
  | 'GAME_ALREADY_FINISHED'
  | 'SERVER_BUSY'
  | 'ROOM_EXPIRED'
  | 'INTERNAL'
  | 'NOT_FOUND'
  | 'INVALID_MESSAGE'
  | 'UNKNOWN_MESSAGE'
  | 'NETWORK'
  | 'UNKNOWN';

/** Error envelope returned by every failing REST call. */
export interface ApiErrorBody {
  error: { code: ErrorCode; message: string };
}

// ---------------------------------------------------------------- REST shapes

/** POST /api/games → 201 */
export interface CreateGameResponse {
  roomId: string;
  token: string;
  mark: Mark;
  game: GameView;
}

/** POST /api/games/:roomId/join → 200 */
export interface JoinGameResponse {
  roomId: string;
  token: string;
  mark: Mark;
  rejoined: boolean;
  game: GameView;
}

/** GET /api/games/:roomId → 200 */
export interface GetGameResponse {
  game: GameView;
}

/** POST /api/games/:roomId/moves → 200. Request body is ONLY { cell }. */
export interface MoveRequest {
  cell: number;
}
export interface MoveInfo {
  mark: Mark;
  cell: number;
  moveCount: number;
}
export interface MoveResponse {
  game: GameView;
  move: MoveInfo;
}

/** POST /api/games/:roomId/restart -> 200. Request body is empty. */
export interface RestartResponse {
  game: GameView;
}

// ------------------------------------------------------- WebSocket protocol

export type UpdateReason =
  | 'room:created'
  | 'player:joined'
  | 'move:played'
  | 'game:won'
  | 'game:draw'
  | 'game:restarted';

/** Client → server messages. The socket is READ-ONLY: no mutation types. */
export type ClientMessage =
  | { type: 'subscribe'; roomId: string; token?: string | null }
  | { type: 'unsubscribe'; roomId: string }
  | { type: 'ping' };

/** Server → client messages. */
export type ServerMessage =
  | { type: 'state'; roomId: string; game: GameView; viewers: number }
  | {
      type: 'update';
      reason: UpdateReason;
      actorMark: Mark | null;
      game: GameView;
      viewers: number;
    }
  | { type: 'presence'; roomId: string; viewers: number }
  | { type: 'error'; code: ErrorCode; message: string }
  | { type: 'pong' };

// --------------------------------------------------------------- constants

/** Room ID alphabet: Crockford-style base32 without I, L, O, U. */
export const ROOM_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const ROOM_ID_LENGTH = 8;
export const ROOM_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/;
