import { useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '../api';
import { createRoomAsPlayer } from '../session';
import { parseRoomInput } from '../utils/rooms';
import { navigate } from '../hooks/useHashRoute';
import { PlusIcon } from './Icons';

export function HomeView() {
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [code, setCode] = useState('');

  async function createGame(): Promise<void> {
    setError('');
    setCreating(true);
    try {
      const { roomId } = await createRoomAsPlayer();
      navigate({ kind: 'game', roomId });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create a game.');
    } finally {
      setCreating(false);
    }
  }

  function joinFromInput(evt: FormEvent): void {
    evt.preventDefault();
    setError('');
    const roomId = parseRoomInput(code);
    if (!roomId) {
      setError('Enter an 8-character room code (like 7KQ2M9XA) or paste the invite link.');
      return;
    }
    setCode('');
    navigate({ kind: 'game', roomId });
  }

  return (
    <section id="view-home" className="view">
      <div className="hero card">
        <h1 className="hero-title">
          Two players.<br />One board.<br />
          <span className="grad">Zero trust in the client.</span>
        </h1>
        <p className="hero-sub">
          Create a room and share the link, or enter a room code. Every move is validated and stored
          on the server, so the board is always the same for both players, even after a refresh.
        </p>

        <div className="home-actions">
          <button id="btn-create" className="btn btn-primary btn-lg" type="button" onClick={() => void createGame()} disabled={creating}>
            <PlusIcon />
            Create new game
          </button>

          <form id="form-join" className="join-row" autoComplete="off" onSubmit={joinFromInput}>
            <label className="sr-only" htmlFor="input-room">Room code or invite link</label>
            <input
              id="input-room"
              name="room"
              type="text"
              inputMode="text"
              spellCheck={false}
              placeholder="Room code or paste invite link"
              maxLength={120}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button id="btn-join" className="btn btn-ghost btn-lg" type="submit">Join game</button>
          </form>
        </div>
        {error ? <p id="home-error" className="inline-error" role="alert">{error}</p> : null}
      </div>

      <div className="feature-row">
        <div className="feature card">
          <span className="feature-ico">🔒</span>
          <h3>Server-authoritative</h3>
          <p>Clients send intents (<code>create</code>, <code>join</code>, <code>move&nbsp;cell&nbsp;#</code>). Only the server mutates the board.</p>
        </div>
        <div className="feature card">
          <span className="feature-ico">⚡</span>
          <h3>Live updates</h3>
          <p>REST for actions, WebSocket for broadcasts, polling as a fallback: every player sees the same state within milliseconds.</p>
        </div>
        <div className="feature card">
          <span className="feature-ico">🔄</span>
          <h3>Refresh-proof</h3>
          <p>Your seat is bound to a private token saved locally. Reloading (or opening a new tab) restores the exact game.</p>
        </div>
      </div>
    </section>
  );
}
