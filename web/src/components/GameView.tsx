import { useCallback, useState } from 'react';
import { createRoomAsPlayer } from '../session';
import { navigate } from '../hooks/useHashRoute';
import { useGame } from '../hooks/useGame';
import { toast } from '../hooks/useToasts';
import { inviteUrl } from '../utils/rooms';
import { Board } from './Board';
import { PlayerChips } from './PlayerChips';
import { Feed } from './Feed';
import { ResultOverlay } from './ResultOverlay';
import { ConfirmDialog } from './ConfirmDialog';
import { CopyIcon } from './Icons';
import type { GameView as GameViewType } from '@shared/protocol';

function statusLine(game: GameViewType): { tone: string; text: string } {
  if (game.status === 'waiting') {
    return {
      tone: 'wait',
      text: game.you
        ? `Waiting for an opponent. Share the invite link or room code ${game.roomId}`
        : 'Waiting for players to join…',
    };
  }
  if (game.status === 'playing') {
    if (!game.you) return { tone: 'neutral', text: `Spectating: it's ${game.turn}'s turn` };
    if (game.turn === game.you) return { tone: 'your', text: `Your turn, you are ${game.you}` };
    return { tone: 'wait', text: `Opponent's turn: ${game.turn} is thinking…` };
  }
  // finished
  if (game.result?.outcome === 'draw') return { tone: 'neutral', text: "It's a draw. Nobody wins" };
  const won = game.result?.winner === game.you;
  return {
    tone: won ? 'win' : 'lose',
    text: won ? `You win as ${game.you}! 🎉` : `${game.result?.winner} wins${game.you ? '. Better luck next time' : ''}`,
  };
}

export function GameView({ roomId }: { roomId: string }) {
  const { game, net, viewers, feed, moveInFlight, restartInFlight, makeMove, restart, leave } = useGame(roomId);
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const playAgain = useCallback(async (): Promise<void> => {
    try {
      const { roomId: newId } = await createRoomAsPlayer();
      navigate({ kind: 'game', roomId: newId });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not create a new game.', 'error');
    }
  }, []);

  const canReset = Boolean(game && game.you && game.status === 'playing');

  const copyInvite = useCallback(async (): Promise<void> => {
    const url = inviteUrl(roomId);
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch { ok = false; }
    }
    setCopied(ok);
    if (!ok) toast(`Invite link: ${url}`, 'info');
    setTimeout(() => setCopied(false), 1600);
  }, [roomId]);

  const status = game ? statusLine(game) : { tone: 'neutral', text: 'Connecting…' };
  const netLabel = net === 'live' ? 'live' : net === 'connecting' ? 'connecting…' : 'offline (polling)';

  return (
    <section id="view-game" className="view">
      <div className="game-layout">
        <div className="game-main card">
          <div className="game-head">
            <div className="room-chip" title="Room code">
              <span className="room-label">Room</span>
              <span id="room-code" className="room-code">{roomId}</span>
            </div>
            <span id="net-badge" className="net-badge" data-state={net} title="Real-time connection status">
              <span className="net-dot" /><span id="net-label">{netLabel}</span>
            </span>
            <div className="head-actions">
              <button id="btn-copy" className="btn btn-ghost btn-sm" type="button" title="Copy invite link" onClick={() => void copyInvite()}>
                <CopyIcon />
                <span id="btn-copy-label">{copied ? 'Copied!' : 'Copy link'}</span>
              </button>
              {canReset ? (
                <button
                  id="btn-reset"
                  className="btn btn-ghost btn-sm"
                  type="button"
                  title="Clear the board and start this round again"
                  disabled={restartInFlight}
                  onClick={() => setConfirmReset(true)}
                >
                  Reset
                </button>
              ) : null}
              <button id="btn-new" className="btn btn-ghost btn-sm" type="button" title="Leave and start a fresh room" onClick={() => void playAgain()}>
                New game
              </button>
            </div>
          </div>

          <div id="status-banner" className="status-banner" data-tone={status.tone} role="status" aria-live="polite">
            <span id="status-dot" className="status-dot" />
            <span id="status-text">{status.text}</span>
          </div>

          {game ? (
            <Board game={game} moveInFlight={moveInFlight} onMove={(cell) => void makeMove(cell)} />
          ) : (
            <div className="board board-skeleton" aria-label="Loading board">
              {Array.from({ length: 9 }, (_, i) => <div key={i} className="cell cell-skeleton" />)}
            </div>
          )}

          {game ? <PlayerChips game={game} /> : null}
        </div>

        <aside className="game-side card">
          <h2 className="side-title">Match feed</h2>
          <Feed entries={feed} />
          <div className="side-foot">
            <div className="stat"><span className="stat-k">You</span><span id="stat-you" className="stat-v">{game ? (game.you ?? 'spectator') : '-'}</span></div>
            <div className="stat"><span className="stat-k">Round</span><span id="stat-round" className="stat-v">{game?.round ?? 1}</span></div>
            <div className="stat"><span className="stat-k">Watchers</span><span id="stat-viewers" className="stat-v">{viewers}</span></div>
            <div className="stat"><span className="stat-k">State v</span><span id="stat-version" className="stat-v">{game?.version ?? 0}</span></div>
          </div>
          <p className="side-note">
            Actions go over REST; this page listens on a WebSocket for state broadcasts. Reconnecting is automatic.
          </p>
        </aside>
      </div>

      {game ? (
        <ResultOverlay
          game={game}
          onRematch={() => void restart()}
          onPlayAgain={() => void playAgain()}
          onHome={leave}
          busy={restartInFlight}
        />
      ) : null}

      {confirmReset ? (
        <ConfirmDialog
          title="Reset this game?"
          body="The board is cleared and round restarts with the other player moving first. Both players keep their seats."
          confirmLabel="Yes, reset"
          cancelLabel="Cancel"
          busy={restartInFlight}
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => { setConfirmReset(false); void restart(); }}
        />
      ) : null}

      <div className="game-footer">
        <button id="btn-leave" className="btn btn-ghost btn-sm" type="button" onClick={leave}>
          ← Leave game
        </button>
      </div>
    </section>
  );
}
