/**
 * useGame: the whole client-side game session for one room.
 *
 * Responsibilities:
 *  1. Enter the room: rejoin with the stored seat token, join as a new player,
 *     or fall back to spectating: all decided by the SERVER's responses.
 *  2. Subscribe to live updates over WebSocket; fall back to polling
 *     (GET every 2 s) while the socket is down.
 *  3. Expose actions (move) that send intents over REST.
 *
 * The hook never validates rules or mutates the board locally: `game` is
 * always the last snapshot the server sent (guarded by `version`).
 *
 * StrictMode note: React 18 double-invokes effects in development (mount ->
 * cleanup → mount). Joining is therefore deduplicated per room via `joinRef`:
 * the second invocation reuses the in-flight join promise instead of firing a
 * second POST /join (which would race for the last seat and could demote the
 * player to spectator).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameView, JoinGameResponse, UpdateReason } from '@shared/protocol';
import { api, ApiError } from '../api';
import { RoomSocket } from '../socket';
import type { NetStatus } from '../socket';
import { sessionStore } from '../session';
import { toast } from './useToasts';
import { navigate } from './useHashRoute';
import { CELL_NAMES } from '../utils/rooms';
import { playSound } from '../sound';
import type { SoundName } from '../sound';

export interface LogEntry {
  id: number;
  time: string;
  text: string;
  tone?: 'x' | 'o' | 'sys' | '';
}

export interface UseGame {
  game: GameView | null;
  net: NetStatus;
  viewers: number;
  feed: LogEntry[];
  moveInFlight: boolean;
  restartInFlight: boolean;
  makeMove: (cell: number) => Promise<void>;
  restart: () => Promise<void>;
  leave: () => void;
}

let logId = 0;

/** Feed entries are DERIVED by diffing consecutive snapshots (correct after reconnects). */
function deriveFeed(prev: GameView | null, next: GameView): LogEntry[] {
  const out: LogEntry[] = [];
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const push = (text: string, tone: LogEntry['tone'] = 'sys'): void => {
    out.push({ id: logId++, time, text, tone });
  };

  if (!prev || prev.roomId !== next.roomId) {
    push(`State synced from server (v${next.version})`);
    return out;
  }
  if (next.version <= prev.version) return out;

  if (next.round > prev.round) {
    push(`Round ${next.round} started. ${next.turn} moves first`);
    return out;
  }

  if (next.players.X.joined && !prev.players.X.joined) push('Player X joined');
  if (next.players.O.joined && !prev.players.O.joined) push('Player O joined. Game on!');
  for (let i = 0; i < 9; i++) {
    if (prev.board[i] === null && next.board[i] !== null) {
      const mark = next.board[i];
      push(`${mark} takes ${CELL_NAMES[i]}`, mark === 'X' ? 'x' : 'o');
    }
  }
  if (next.status === 'finished' && prev.status !== 'finished') {
    if (next.result?.outcome === 'draw') push('Game over: draw');
    else push(`Game over: ${next.result?.winner} wins`);
  }
  return out;
}

/**
 * Pick a sound effect from the same snapshot diff the feed uses, so cues are
 * derived (never sent by the server) and stay correct across reconnects.
 * A first snapshot (prev === null, e.g. a refresh) never makes a sound.
 */
function soundForDiff(prev: GameView | null, next: GameView): SoundName | null {
  if (!prev || prev.roomId !== next.roomId) return null;
  if (next.version <= prev.version) return null;
  if (next.round > prev.round) return 'reset';
  if (next.status === 'finished' && prev.status !== 'finished') {
    if (next.result?.outcome === 'draw') return 'draw';
    if (!next.you) return null; // spectators get no win/lose cue
    return next.result?.winner === next.you ? 'win' : 'lose';
  }
  for (let i = 0; i < 9; i++) {
    if (prev.board[i] === null && next.board[i] !== null) {
      return next.board[i] === 'X' ? 'place-x' : 'place-o';
    }
  }
  return null;
}

interface JoinAttempt {
  roomId: string;
  promise: Promise<boolean>;
}

export function useGame(roomId: string): UseGame {
  const [game, setGame] = useState<GameView | null>(null);
  const [net, setNet] = useState<NetStatus>('connecting');
  const [viewers, setViewers] = useState(0);
  const [feed, setFeed] = useState<LogEntry[]>([]);
  const [moveInFlight, setMoveInFlight] = useState(false);
  const [restartInFlight, setRestartInFlight] = useState(false);

  const tokenRef = useRef<string | null>(null);
  const gameRef = useRef<GameView | null>(null);
  const socketRef = useRef<RoomSocket | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const moveInFlightRef = useRef(false);
  const restartInFlightRef = useRef(false);
  const activeRef = useRef(true);
  const joinRef = useRef<JoinAttempt | null>(null);

  const stopPolling = useCallback((): void => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const stopSocket = useCallback((): void => {
    socketRef.current?.close();
    socketRef.current = null;
  }, []);

  /** Adopt a server snapshot as truth. Stale snapshots are ignored. */
  const applySnapshot = useCallback((next: GameView): void => {
    if (!activeRef.current) return;
    const prev = gameRef.current;
    if (prev && prev.roomId === next.roomId && next.version < prev.version) return;
    gameRef.current = next;
    setGame(next);
    const entries = deriveFeed(prev, next);
    if (entries.length > 0) {
      // newest first, cap at 40
      setFeed((old) => [...[...entries].reverse(), ...old].slice(0, 40));
    }
    const cue = soundForDiff(prev, next);
    if (cue) playSound(cue);
  }, []);

  const handleRoomGone = useCallback((message = 'That room does not exist or has expired.'): void => {
    toast(message, 'error');
    navigate({ kind: 'home' }, { replace: true });
  }, []);

  const refreshFromServer = useCallback(async (): Promise<void> => {
    try {
      const { game: snapshot } = await api.getGame(roomId, tokenRef.current);
      applySnapshot(snapshot);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ROOM_NOT_FOUND') handleRoomGone();
    }
  }, [roomId, applySnapshot, handleRoomGone]);

  const startPolling = useCallback((): void => {
    if (pollTimerRef.current) return;
    // Fallback path: if WebSockets are blocked, poll every 2 seconds.
    pollTimerRef.current = setInterval(() => { void refreshFromServer(); }, 2000);
  }, [refreshFromServer]);

  const openSocket = useCallback((): void => {
    stopSocket();
    const socket = new RoomSocket({
      roomId,
      token: tokenRef.current,
      onStatus: (status) => {
        if (!activeRef.current) return;
        setNet(status);
        if (status === 'live') stopPolling();
        else if (status === 'offline') startPolling();
      },
      onState: (snapshot, viewerCount) => {
        setViewers(viewerCount ?? 0);
        applySnapshot(snapshot);
      },
      onUpdate: (snapshot, reason: UpdateReason, actorMark, viewerCount) => {
        setViewers(viewerCount ?? 0);
        applySnapshot(snapshot);
        if (reason === 'game:won' && snapshot.result?.winner && snapshot.result.winner === snapshot.you) {
          toast('You win! 🎉', 'success');
        }
        if (reason === 'game:restarted' && snapshot.you && actorMark && actorMark !== snapshot.you) {
          toast(`Opponent restarted the game. Round ${snapshot.round}`, 'info');
        }
      },
      onPresence: (viewerCount) => setViewers(viewerCount ?? 0),
      onServerError: (code, message) => {
        if (code === 'ROOM_NOT_FOUND' || code === 'ROOM_EXPIRED') handleRoomGone(message);
      },
    });
    socketRef.current = socket;
    socket.connect();
  }, [roomId, applySnapshot, handleRoomGone, startPolling, stopPolling, stopSocket]);

  /** Remember the seat the server handed out and adopt its snapshot. */
  const adoptSeat = useCallback((res: JoinGameResponse): void => {
    tokenRef.current = res.token;
    sessionStore.set(roomId, { token: res.token, mark: res.mark });
    applySnapshot(res.game);
  }, [roomId, applySnapshot]);

  /** Enter read-only: no seat available, but still fully live via WebSocket. */
  const enterAsSpectator = useCallback(async (): Promise<boolean> => {
    tokenRef.current = null;
    sessionStore.remove(roomId);
    try {
      const { game: snapshot } = await api.getGame(roomId, null);
      applySnapshot(snapshot);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ROOM_NOT_FOUND') { handleRoomGone(); return false; }
      toast(err instanceof Error ? err.message : 'Could not open that game.', 'error');
      navigate({ kind: 'home' }, { replace: true });
      return false;
    }
  }, [roomId, applySnapshot, handleRoomGone]);

  /**
   * Claim a seat: rejoin with a stored token, join fresh, or spectate.
   * Resolves `true` when the room was entered and a socket should be opened.
   * Runs at most ONCE per room instance (see joinRef dedupe in the effect).
   */
  const enterRoom = useCallback(async (): Promise<boolean> => {
    const stored = sessionStore.get(roomId);
    tokenRef.current = stored?.token ?? null;

    try {
      const res = await api.joinGame(roomId, tokenRef.current);
      adoptSeat(res);
      if (res.rejoined && stored) toast(`Rejoined as ${res.mark}, game restored`, 'info');
      return true;
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;

      if (code === 'GAME_FULL' || code === 'GAME_ALREADY_FINISHED') return enterAsSpectator();
      if (code === 'ROOM_NOT_FOUND') { handleRoomGone(); return false; }

      // Stale/foreign token for this room: drop it and retry as a fresh joiner.
      if (code === 'FORBIDDEN') {
        sessionStore.remove(roomId);
        tokenRef.current = null;
        try {
          adoptSeat(await api.joinGame(roomId, null));
          return true;
        } catch {
          // The room may have filled or finished in between.
          return enterAsSpectator();
        }
      }

      toast(err instanceof Error ? err.message : 'Could not open that game.', 'error');
      navigate({ kind: 'home' }, { replace: true });
      return false;
    }
  }, [roomId, adoptSeat, enterAsSpectator, handleRoomGone]);

  // ------------------------------------------------------------ enter room
  useEffect(() => {
    activeRef.current = true;
    gameRef.current = null;
    setGame(null);
    setFeed([]);
    setViewers(0);
    setNet('connecting');
    moveInFlightRef.current = false;
    setMoveInFlight(false);
    restartInFlightRef.current = false;
    setRestartInFlight(false);

    // Dedupe joins across StrictMode's mount → cleanup → mount cycle.
    let attempt = joinRef.current;
    if (!attempt || attempt.roomId !== roomId) {
      attempt = { roomId, promise: enterRoom() };
      joinRef.current = attempt;
    }
    void attempt.promise.then((entered) => {
      if (entered && activeRef.current) openSocket();
    });

    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void refreshFromServer();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      activeRef.current = false;
      document.removeEventListener('visibilitychange', onVisible);
      stopSocket();
      stopPolling();
      // Forget the join attempt only on a REAL unmount. In StrictMode the
      // remount happens synchronously before this macrotask, re-arming active.
      const forRoom = roomId;
      setTimeout(() => {
        if (!activeRef.current && joinRef.current?.roomId === forRoom) joinRef.current = null;
      }, 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  // ---------------------------------------------------------------- actions
  const makeMove = useCallback(async (cell: number): Promise<void> => {
    const current = gameRef.current;
    if (!current || moveInFlightRef.current) return;
    if (current.status === 'finished') { toast('This game is already over.', 'info'); return; }

    // Deliberately do NOT pre-validate rules: let the server reject illegal
    // attempts (occupied cell, out of turn, …) and show ITS error message.
    moveInFlightRef.current = true;
    setMoveInFlight(true);
    try {
      const { game: snapshot } = await api.makeMove(roomId, tokenRef.current, cell);
      applySnapshot(snapshot);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Move rejected.', 'error');
      playSound('invalid');
      // Re-sync in case our view drifted (e.g. opponent moved first).
      void refreshFromServer();
    } finally {
      moveInFlightRef.current = false;
      if (activeRef.current) setMoveInFlight(false);
    }
  }, [roomId, applySnapshot, refreshFromServer]);

  /** Reset mid-game or start a rematch in the same room (server owned). */
  const restart = useCallback(async (): Promise<void> => {
    const current = gameRef.current;
    if (!current || restartInFlightRef.current) return;
    if (!current.you) { toast('Spectators cannot restart the game.', 'info'); return; }

    restartInFlightRef.current = true;
    setRestartInFlight(true);
    try {
      const { game: snapshot } = await api.restartGame(roomId, tokenRef.current);
      applySnapshot(snapshot);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not restart the game.', 'error');
      void refreshFromServer();
    } finally {
      restartInFlightRef.current = false;
      if (activeRef.current) setRestartInFlight(false);
    }
  }, [roomId, applySnapshot, refreshFromServer]);

  const leave = useCallback((): void => {
    navigate({ kind: 'home' });
  }, []);

  return { game, net, viewers, feed, moveInFlight, restartInFlight, makeMove, restart, leave };
}
