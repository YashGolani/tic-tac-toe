import { useEffect, useState } from 'react';
import type { GameView } from '@shared/protocol';

interface ResultOverlayProps {
  game: GameView;
  onRematch: () => void;
  onPlayAgain: () => void;
  onHome: () => void;
  busy?: boolean;
}

/**
 * Final-result overlay. Shown ~1.1s after the game finishes so the winning
 * line animation is visible first; the timer is keyed to the room+version so
 * a stale timer can never surface over a fresh game.
 */
export function ResultOverlay({ game, onRematch, onPlayAgain, onHome, busy = false }: ResultOverlayProps) {
  const finished = game.status === 'finished' && game.result !== null;
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!finished) { setVisible(false); return; }
    const { roomId, version } = game;
    const timer = setTimeout(() => {
      // Guard: only reveal if we are STILL showing this exact finished game.
      setVisible((_) => roomId === game.roomId && version === game.version);
    }, 1100);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished, game.roomId, game.version]);

  if (!finished || !visible || !game.result) return null;

  const { outcome, winner } = game.result;
  const iWon = outcome === 'win' && winner === game.you;
  const icon = outcome === 'draw' ? '🤝' : iWon ? '🏆' : '🎯';
  const title = outcome === 'draw' ? "It's a draw!" : `${winner} wins!`;
  const sub = outcome === 'draw'
    ? 'Nine squares, no winner. Run it back?'
    : iWon ? 'Three in a row. Well played!' : 'Three in a row. Rematch?';

  return (
    <div id="result-overlay" className="result-overlay" role="dialog" aria-modal="true" aria-label={title}>
      <div className="result-card">
        <div id="result-icon" className="result-icon">{icon}</div>
        <h2 id="result-title" className="result-title">{title}</h2>
        <p id="result-sub" className="result-sub">{sub}</p>
        <div className="result-actions">
          <button id="btn-rematch" className="btn btn-primary" type="button" disabled={busy} onClick={onRematch}>
            Rematch in this room
          </button>
          <div className="result-secondary">
            <button id="btn-again" className="btn btn-ghost" type="button" onClick={onPlayAgain}>
              New room
            </button>
            <button id="btn-home" className="btn btn-ghost" type="button" onClick={onHome}>
              Back to home
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
