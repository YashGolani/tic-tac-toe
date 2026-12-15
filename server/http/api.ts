/**
 * REST API layer. Thin: parse, delegate to RoomStore, respond.
 * The client sends *intents* (create / join / move). It never sends board
 * state; every response contains the server's authoritative snapshot.
 */
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import type {
  CreateGameResponse, ErrorCode, GetGameResponse, JoinGameResponse, MoveResponse,
  RestartResponse,
} from '../../shared/protocol.js';
import type { RoomStore } from '../game/roomStore.js';
import { GameError } from '../game/errors.js';

/** Map domain error codes to HTTP status codes. */
const STATUS_BY_CODE: Partial<Record<ErrorCode, number>> = {
  ROOM_NOT_FOUND: 404,
  INVALID_CELL: 400,
  INVALID_REQUEST: 400,
  FORBIDDEN: 403,
  BAD_TOKEN: 401,
  GAME_FULL: 409,
  GAME_ALREADY_FINISHED: 409,
  GAME_NOT_READY: 409,
  NOT_YOUR_TURN: 409,
  CELL_OCCUPIED: 409,
  SERVER_BUSY: 503,
  NOT_FOUND: 404,
};

const tokenFrom = (req: Request): string | null => {
  const header = req.get('x-player-token');
  if (header) return header.trim();
  const bodyToken = (req.body as { token?: unknown } | undefined)?.token;
  if (typeof bodyToken === 'string') return bodyToken.trim();
  return null;
};

export function createApiRouter(store: RoomStore): Router {
  const router = Router();

  // POST /api/games  { }  -> 201 { roomId, token, mark, game }
  router.post('/games', (_req: Request, res: Response) => {
    const { roomId, token, mark, view } = store.createRoom();
    const body: CreateGameResponse = { roomId, token, mark, game: view };
    res.status(201).json(body);
  });

  // POST /api/games/:roomId/join  { token? } -> 200 { roomId, token, mark, rejoined, game }
  router.post('/games/:roomId/join', (req: Request, res: Response) => {
    const token = tokenFrom(req);
    const result = store.joinRoom(req.params.roomId, token);
    const body: JoinGameResponse = {
      roomId: result.roomId,
      token: result.token,
      mark: result.mark,
      rejoined: result.rejoined,
      game: result.view,
    };
    res.status(200).json(body);
  });

  // GET /api/games/:roomId  (X-Player-Token optional) -> 200 { game }
  router.get('/games/:roomId', (req: Request, res: Response) => {
    const token = tokenFrom(req);
    const view = store.getRoomView(req.params.roomId, token);
    const body: GetGameResponse = { game: view };
    res.status(200).json(body);
  });

  // POST /api/games/:roomId/moves  { cell: 0..8 } -> 200 { game, move }
  // Only the cell index travels on the wire, never the board.
  router.post('/games/:roomId/moves', (req: Request, res: Response) => {
    const token = tokenFrom(req);
    if (!token) {
      throw new GameError(
        'BAD_TOKEN',
        'Missing player token. Include an X-Player-Token header or a token field.',
      );
    }
    const cell = (req.body as { cell?: unknown } | undefined)?.cell;
    const { view, move } = store.makeMove(req.params.roomId, token, cell);
    const body: MoveResponse = { game: view, move };
    res.status(200).json(body);
  });

  // POST /api/games/:roomId/restart  {} -> 200 { game }
  // Mid-game reset or post-game rematch in the SAME room. Empty body: the
  // server owns every rule (who may restart, who starts the next round).
  router.post('/games/:roomId/restart', (req: Request, res: Response) => {
    const token = tokenFrom(req);
    if (!token) {
      throw new GameError(
        'BAD_TOKEN',
        'Missing player token. Include an X-Player-Token header or a token field.',
      );
    }
    const { view } = store.restartRoom(req.params.roomId, token);
    const body: RestartResponse = { game: view };
    res.status(200).json(body);
  });

  return router;
}

/** Shared error handler returning a consistent JSON error envelope. */
export function apiErrorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof GameError) {
    const status = STATUS_BY_CODE[err.code] || 400;
    res.status(status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  // Body-parser errors (malformed JSON, payload too large, etc.)
  const anyErr = err as { type?: string; status?: number } | null;
  if (anyErr && (anyErr.type === 'entity.parse.failed' || anyErr.status === 400)) {
    res.status(400).json({
      error: { code: 'INVALID_REQUEST', message: 'Request body must be valid JSON.' },
    });
    return;
  }
  console.error('[api] unexpected error:', err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } });
}
