import { useRef } from 'react';
import type { Board as BoardType, GameView } from '@shared/protocol';
import { Piece } from './Piece';
import { WinStrike } from './WinStrike';

interface BoardProps {
  game: GameView;
  moveInFlight: boolean;
  onMove: (cell: number) => void;
}

/**
 * The board renders the server's snapshot and forwards clicks.
 * It does NOT decide legality: occupied/out-of-turn clicks are sent to the
 * server, which rejects them with a user-visible error.
 */
export function Board({ game, moveInFlight, onMove }: BoardProps) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const isMyTurn = Boolean(
    game.status === 'playing' && game.turn && game.turn === game.you,
  );
  const isLocked = moveInFlight || game.status !== 'playing';
  const winning = game.result?.winningLine ?? [];
  const strikeWinner = game.result?.outcome === 'win' ? game.result.winner : null;

  return (
    <div
      ref={boardRef}
      id="board"
      className={`board${isMyTurn ? ' is-my-turn' : ''}${isLocked ? ' is-locked' : ''}`}
      role="grid"
      aria-label="Tic tac toe board"
    >
      {(game.board as BoardType).map((cell, i) => {
        const isWin = winning.includes(i);
        return (
          <button
            key={i}
            type="button"
            className={`cell${isWin ? ' win' : ''}`}
            data-cell={i}
            data-mark={cell ?? ''}
            disabled={moveInFlight || game.status === 'finished'}
            aria-label={`Cell ${i + 1}${cell ? `, ${cell}` : ', empty'}`}
            onClick={() => onMove(i)}
          >
            {cell ? <Piece mark={cell} /> : null}
          </button>
        );
      })}
      {strikeWinner && winning.length === 3 ? (
        <WinStrike boardRef={boardRef} winningLine={winning} winner={strikeWinner} />
      ) : null}
    </div>
  );
}
