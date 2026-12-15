/**
 * Pure game engine. No I/O, no transport concerns: just rules.
 *
 * Board representation: a flat array of 9 cells, index 0..8 in row-major order
 *   0 1 2
 *   3 4 5
 *   6 7 8
 * Each cell is null | 'X' | 'O'.
 */
import type { Board, GameResult, Mark } from '../../shared/protocol.js';

/** All winning lines for a 3x3 board with a 3-in-a-row rule. */
export const WIN_LINES: readonly (readonly [number, number, number])[] = Object.freeze([
  [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
  [0, 3, 6], [1, 4, 7], [2, 5, 8], // columns
  [0, 4, 8], [2, 4, 6],           // diagonals
] as const);

export interface BoardVerdict {
  winner: Mark | null;
  winningLine: number[] | null;
  isDraw: boolean;
}

export function createBoard(): Board {
  return Array<null>(9).fill(null);
}

/**
 * The mark that moves first in a given round. Round 1 starts with X (the
 * first seat); every restart flips the starter so rematches stay fair.
 */
export function startingMark(round: number): Mark {
  return round % 2 === 1 ? 'X' : 'O';
}

/** The mark that moves after `mark`. */
export function nextTurn(mark: Mark): Mark {
  return mark === 'X' ? 'O' : 'X';
}

/** True when cellIndex is a valid board coordinate. */
export function isValidCell(cellIndex: unknown): cellIndex is number {
  return (
    typeof cellIndex === 'number' &&
    Number.isInteger(cellIndex) &&
    cellIndex >= 0 &&
    cellIndex < 9
  );
}

export function isBoardFull(board: Board): boolean {
  return board.every((cell) => cell !== null);
}

/** Inspect the board and return the verdict. */
export function evaluateBoard(board: Board): BoardVerdict {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    const mark = board[a];
    if (mark !== null && mark === board[b] && mark === board[c]) {
      return { winner: mark, winningLine: [...line], isDraw: false };
    }
  }
  if (isBoardFull(board)) {
    return { winner: null, winningLine: null, isDraw: true };
  }
  return { winner: null, winningLine: null, isDraw: false };
}

/** Convenience: the GameResult for a finished board (or null if ongoing). */
export function resultFor(verdict: BoardVerdict): GameResult | null {
  if (verdict.winner) {
    return { outcome: 'win', winner: verdict.winner, winningLine: verdict.winningLine };
  }
  if (verdict.isDraw) return { outcome: 'draw', winner: null, winningLine: null };
  return null;
}
