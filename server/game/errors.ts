/**
 * Domain errors. Each carries a stable machine-readable `code` plus a
 * user-presentable `message`, so every layer (HTTP, WebSocket, UI) maps
 * failures the same way.
 */
import type { ErrorCode } from '../../shared/protocol.js';

export class GameError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

export class GameFullError extends GameError {
  constructor() {
    super('GAME_FULL', 'This room already has two players.');
    this.name = 'GameFullError';
  }
}

export class GameFinishedError extends GameError {
  constructor() {
    super('GAME_ALREADY_FINISHED', 'This game is already over. Restart it for a rematch in the same room.');
    this.name = 'GameFinishedError';
  }
}

export class ForbiddenError extends GameError {
  constructor(message = 'You are not allowed to do that.') {
    super('FORBIDDEN', message);
    this.name = 'ForbiddenError';
  }
}
