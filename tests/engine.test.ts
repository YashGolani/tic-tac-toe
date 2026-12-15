/**
 * Unit tests: pure game engine.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBoard, evaluateBoard, startingMark, nextTurn, isValidCell, isBoardFull, resultFor,
} from '../server/game/engine.js';
import type { Board, Mark } from '../shared/protocol.js';

test('createBoard returns 9 empty cells', () => {
  const board = createBoard();
  assert.equal(board.length, 9);
  assert.ok(board.every((c) => c === null));
});

test('round 1 starts with X, restarts alternate the starter, turns alternate', () => {
  assert.equal(startingMark(1), 'X');
  assert.equal(startingMark(2), 'O');
  assert.equal(startingMark(3), 'X');
  assert.equal(nextTurn('X'), 'O');
  assert.equal(nextTurn('O'), 'X');
});

test('isValidCell accepts only integers in range', () => {
  for (let i = 0; i < 9; i++) assert.equal(isValidCell(i), true);
  for (const bad of [-1, 9, 1.5, NaN, '4', null, undefined, Infinity]) {
    assert.equal(isValidCell(bad), false, `expected ${String(bad)} to be invalid`);
  }
});

test('evaluateBoard detects wins on every line (rows, cols, diagonals)', () => {
  const lines: [number, number, number][] = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8],
    [0, 3, 6], [1, 4, 7], [2, 5, 8],
    [0, 4, 8], [2, 4, 6],
  ];
  for (const line of lines) {
    const board = createBoard();
    for (const i of line) board[i] = 'X';
    const verdict = evaluateBoard(board);
    assert.equal(verdict.winner, 'X', `X should win on line ${line}`);
    assert.deepEqual(verdict.winningLine, line);
    assert.equal(verdict.isDraw, false);
  }
});

test('evaluateBoard detects O wins too', () => {
  const board = createBoard();
  board[3] = 'O'; board[4] = 'O'; board[5] = 'O';
  const verdict = evaluateBoard(board);
  assert.equal(verdict.winner, 'O');
  assert.deepEqual(verdict.winningLine, [3, 4, 5]);
});

test('evaluateBoard detects a full-board draw', () => {
  // X O X / X O O / O X X  -> no three in a row
  const board: Board = ['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X'];
  const verdict = evaluateBoard(board);
  assert.equal(verdict.winner, null);
  assert.equal(verdict.isDraw, true);
  assert.equal(isBoardFull(board), true);
});

test('evaluateBoard reports in-progress for a partial board', () => {
  const board = createBoard();
  board[0] = 'X'; board[4] = 'O';
  const verdict = evaluateBoard(board);
  assert.equal(verdict.winner, null);
  assert.equal(verdict.isDraw, false);
  assert.equal(isBoardFull(board), false);
});

test('mixed marks on a line do not win', () => {
  const board = createBoard();
  board[0] = 'X'; board[1] = 'X'; board[2] = 'O';
  assert.equal(evaluateBoard(board).winner, null);
});

test('resultFor shapes win / draw / ongoing verdicts', () => {
  const winBoard = createBoard();
  winBoard[0] = 'X'; winBoard[1] = 'X'; winBoard[2] = 'X';
  assert.deepEqual(resultFor(evaluateBoard(winBoard)), {
    outcome: 'win', winner: 'X', winningLine: [0, 1, 2],
  });

  const drawBoard: Board = ['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X'];
  assert.deepEqual(resultFor(evaluateBoard(drawBoard)), {
    outcome: 'draw', winner: null, winningLine: null,
  });

  const ongoing = createBoard();
  ongoing[4] = 'X';
  assert.equal(resultFor(evaluateBoard(ongoing)), null);
});

test('marks are only X and O by construction', () => {
  const marks: Mark[] = ['X', 'O'];
  assert.equal(marks.length, 2);
});
