/**
 * RoomStore: the single source of truth for every game.
 *
 * All state mutations (create / join / move) happen here, synchronously.
 * Node's single-threaded event loop makes each mutating method atomic with
 * respect to other requests, so no locks are needed; the store is deliberately
 * transport-agnostic (HTTP handlers and the WebSocket hub only call it).
 *
 * After every successful mutation the store emits:
 *   'room:update' (RoomUpdate), carrying a *redacted* public snapshot that
 *   contains no player tokens.
 */
import { EventEmitter } from 'node:events';
import { ROOM_ID_PATTERN } from '../../shared/protocol.js';
import type {
  Board, GameResult, GameView, Mark, UpdateReason,
} from '../../shared/protocol.js';
import { config } from '../config.js';
import {
  createBoard, evaluateBoard, startingMark, nextTurn, isValidCell, resultFor,
} from './engine.js';
import {
  generateRoomId, generatePlayerToken, normalizeRoomId, safeEqual,
} from './ids.js';
import { GameError, GameFullError, GameFinishedError, ForbiddenError } from './errors.js';

export interface Seat {
  token: string;
}

/** Internal room record. `token` values never leave the process. */
export interface Room {
  id: string;
  board: Board;
  turn: Mark | null;
  status: GameView['status'];
  result: GameResult | null;
  seats: Record<Mark, Seat | null>;
  moveCount: number;
  /** 1 for the opening game; +1 on every reset or rematch. */
  round: number;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface RoomUpdate {
  room: Room;
  reason: UpdateReason;
  actorMark: Mark | null;
  /** Public snapshot shared by every subscriber (no tokens, `you: null`). */
  view: GameView;
}

export interface CreateRoomResult {
  roomId: string;
  token: string;
  mark: Mark;
  view: GameView;
}

export interface JoinRoomResult {
  roomId: string;
  token: string;
  mark: Mark;
  view: GameView;
  rejoined: boolean;
}

export interface MoveResult {
  view: GameView;
  move: { mark: Mark; cell: number; moveCount: number };
}

export interface RestartResult {
  view: GameView;
  /** The mark that moves first in the new round. */
  starter: Mark;
}

export interface StoreOptions {
  ttlActiveMs?: number;
  ttlFinishedMs?: number;
  maxRooms?: number;
}

export class RoomStore extends EventEmitter {
  readonly rooms = new Map<string, Room>();
  readonly ttlActiveMs: number;
  readonly ttlFinishedMs: number;
  readonly maxRooms: number;
  private lastSweepAt = 0;

  constructor({ ttlActiveMs, ttlFinishedMs, maxRooms }: StoreOptions = {}) {
    super();
    this.ttlActiveMs = ttlActiveMs ?? config.ttlActiveMs;
    this.ttlFinishedMs = ttlFinishedMs ?? config.ttlFinishedMs;
    this.maxRooms = maxRooms ?? config.maxRooms;
  }

  // Typed emit helpers (narrower than EventEmitter's generic signature).
  onUpdate(listener: (update: RoomUpdate) => void): this {
    return this.on('room:update', listener);
  }

  onExpired(listener: (room: Room) => void): this {
    return this.on('room:expired', listener);
  }

  // ---------------------------------------------------------------- helpers

  /** Look up a room or throw ROOM_NOT_FOUND. */
  getRoomOrThrow(rawRoomId: unknown): Room {
    const roomId = normalizeRoomId(rawRoomId);
    const room = ROOM_ID_PATTERN.test(roomId) ? this.rooms.get(roomId) : undefined;
    if (!room) {
      throw new GameError(
        'ROOM_NOT_FOUND',
        'That game room does not exist. It may have expired or the code is wrong.',
      );
    }
    return room;
  }

  /** Resolve which seat ('X' | 'O') a token owns in a room, or null. */
  seatForToken(room: Room, token: string | null | undefined): Mark | null {
    if (!token) return null;
    for (const mark of ['X', 'O'] as const) {
      const seat = room.seats[mark];
      if (seat && safeEqual(seat.token, token)) return mark;
    }
    return null;
  }

  /**
   * Public (redacted) view of a room. `token` decides `you` (null = spectator).
   * Player tokens are NEVER included.
   */
  toView(room: Room, token: string | null = null): GameView {
    return {
      roomId: room.id,
      board: [...room.board],
      turn: room.turn,
      status: room.status,
      result: room.result
        ? { outcome: room.result.outcome, winner: room.result.winner, winningLine: room.result.winningLine ? [...room.result.winningLine] : null }
        : null,
      players: {
        X: { joined: Boolean(room.seats.X) },
        O: { joined: Boolean(room.seats.O) },
      },
      moveCount: room.moveCount,
      round: room.round,
      version: room.version,
      you: this.seatForToken(room, token),
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    };
  }

  private emitUpdate(room: Room, reason: UpdateReason, actorMark: Mark | null = null): void {
    const payload: RoomUpdate = { room, reason, actorMark, view: this.toView(room, null) };
    this.emit('room:update', payload);
  }

  // ---------------------------------------------------------------- actions

  /**
   * Create a room. The creator is seated as X and receives an opaque token
   * that authorises that seat.
   */
  createRoom(): CreateRoomResult {
    this.maybeSweep();
    if (this.rooms.size >= this.maxRooms) {
      throw new GameError('SERVER_BUSY', 'Too many active games. Please try again in a little while.');
    }

    let roomId = generateRoomId();
    while (this.rooms.has(roomId)) roomId = generateRoomId();

    const now = Date.now();
    const token = generatePlayerToken();
    const room: Room = {
      id: roomId,
      board: createBoard(),
      turn: startingMark(1), // X
      status: 'waiting',
      result: null,
      seats: { X: { token }, O: null },
      moveCount: 0,
      round: 1,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.rooms.set(roomId, room);
    this.emitUpdate(room, 'room:created');
    return { roomId, token, mark: 'X', view: this.toView(room, token) };
  }

  /**
   * Join a room. If `token` already owns a seat, this is an idempotent rejoin
   * (page refresh, second tab). Otherwise the next free mark ('O') is assigned.
   */
  joinRoom(rawRoomId: unknown, token: string | null = null): JoinRoomResult {
    this.maybeSweep();
    const room = this.getRoomOrThrow(rawRoomId);

    // Rejoin path: the token is already seated here.
    const existing = this.seatForToken(room, token);
    if (existing && token) {
      return { roomId: room.id, token, mark: existing, view: this.toView(room, token), rejoined: true };
    }

    if (room.status === 'finished') throw new GameFinishedError();
    if (room.seats.X && room.seats.O) throw new GameFullError();
    if (token) throw new ForbiddenError('That token does not belong to this room.');

    const mark: Mark = !room.seats.X ? 'X' : 'O';
    const newToken = generatePlayerToken();
    room.seats[mark] = { token: newToken };
    if (room.seats.X && room.seats.O) {
      room.status = 'playing';
      room.turn = startingMark(room.round);
    }
    room.updatedAt = Date.now();
    room.version += 1;
    this.emitUpdate(room, 'player:joined', mark);
    return { roomId: room.id, token: newToken, mark, view: this.toView(room, newToken), rejoined: false };
  }

  /**
   * Apply a move. Caller supplies ONLY `cell` plus their token; the server
   * decides whether the move is legal against its own copy of the state.
   */
  makeMove(rawRoomId: unknown, token: string | null | undefined, cell: unknown): MoveResult {
    this.maybeSweep();
    const room = this.getRoomOrThrow(rawRoomId);

    const mark = this.seatForToken(room, token);
    if (!mark) throw new ForbiddenError('You are not a player in this room.');

    if (room.status === 'waiting') {
      throw new GameError('GAME_NOT_READY', 'Waiting for an opponent to join before making a move.');
    }
    if (room.status === 'finished') throw new GameFinishedError();

    if (!isValidCell(cell)) {
      throw new GameError('INVALID_CELL', 'Cell must be an integer between 0 and 8.');
    }
    if (room.turn !== mark) {
      throw new GameError('NOT_YOUR_TURN', `It's ${room.turn}'s turn right now.`);
    }
    if (room.board[cell] !== null) {
      throw new GameError('CELL_OCCUPIED', 'That square is already taken. Pick an empty one.');
    }

    // ---- Apply the move ----
    room.board[cell] = mark;
    room.moveCount += 1;
    room.updatedAt = Date.now();
    room.version += 1;

    const verdict = evaluateBoard(room.board);
    const result = resultFor(verdict);
    let reason: UpdateReason = 'move:played';
    if (result) {
      room.status = 'finished';
      room.turn = null;
      room.result = result;
      reason = result.outcome === 'win' ? 'game:won' : 'game:draw';
    } else {
      room.turn = nextTurn(mark);
    }

    this.emitUpdate(room, reason, mark);
    return { view: this.toView(room, token ?? null), move: { mark, cell, moveCount: room.moveCount } };
  }

  /**
   * Restart the SAME room: a mid-game reset or a rematch after the game has
   * finished. Seats, tokens and the room id stay exactly as they are; the
   * board and result are cleared and the starter alternates by round so
   * neither player always moves first. Any seated player may trigger it and
   * every subscriber receives the new state via a `game:restarted` broadcast.
   */
  restartRoom(rawRoomId: unknown, token: string | null | undefined): RestartResult {
    this.maybeSweep();
    const room = this.getRoomOrThrow(rawRoomId);

    const mark = this.seatForToken(room, token);
    if (!mark) throw new ForbiddenError('Only the seated players can restart this game.');
    if (room.status === 'waiting') {
      throw new GameError('GAME_NOT_READY', 'Waiting for an opponent to join before restarting.');
    }

    room.board = createBoard();
    room.result = null;
    room.moveCount = 0;
    room.round += 1;
    room.status = 'playing';
    room.turn = startingMark(room.round);
    room.updatedAt = Date.now();
    room.version += 1;

    this.emitUpdate(room, 'game:restarted', mark);
    return { view: this.toView(room, token ?? null), starter: room.turn };
  }

  /** Read-only state lookup. `token` is optional (spectators get you:null). */
  getRoomView(rawRoomId: unknown, token: string | null = null): GameView {
    this.maybeSweep();
    const room = this.getRoomOrThrow(rawRoomId);
    return this.toView(room, token);
  }

  // ---------------------------------------------------------------- lifecycle

  /** Periodic TTL sweep: drop stale unfinished and finished rooms. */
  sweep(now: number = Date.now()): number {
    let removed = 0;
    for (const [id, room] of this.rooms) {
      const ttl = room.status === 'finished' ? this.ttlFinishedMs : this.ttlActiveMs;
      if (now - room.updatedAt > ttl) {
        this.rooms.delete(id);
        this.emit('room:expired', room);
        removed += 1;
      }
    }
    this.lastSweepAt = now;
    return removed;
  }

  private maybeSweep(): void {
    const now = Date.now();
    if (now - this.lastSweepAt > 60_000) this.sweep(now);
  }
}
