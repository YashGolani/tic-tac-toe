/**
 * Seat persistence: the player's seat token is stored in localStorage per
 * room, so a refresh / new tab restores the same seat by re-joining with it.
 * Also hosts `createRoomAsPlayer()`, the one place that turns a create-game
 * response into a remembered seat (used by Home and the Play-again button).
 */
import type { Mark } from '@shared/protocol';
import { api } from './api';

const SESSION_KEY = 'ttt.sessions.v1';

export interface StoredSeat {
  token: string;
  mark: Mark;
}

type SessionMap = Record<string, StoredSeat>;

function readAll(): SessionMap {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as SessionMap) : {};
  } catch {
    return {};
  }
}

function writeAll(all: SessionMap): void {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(all)); } catch { /* private mode */ }
}

export const sessionStore = {
  get(roomId: string): StoredSeat | null {
    return readAll()[roomId] ?? null;
  },
  set(roomId: string, seat: StoredSeat): void {
    const all = readAll();
    all[roomId] = { token: seat.token, mark: seat.mark };
    writeAll(all);
  },
  remove(roomId: string): void {
    const all = readAll();
    delete all[roomId];
    writeAll(all);
  },
};

/** Create a fresh room on the server and remember the seat it handed out. */
export async function createRoomAsPlayer(): Promise<{ roomId: string; mark: Mark }> {
  const res = await api.createGame();
  sessionStore.set(res.roomId, { token: res.token, mark: res.mark });
  return { roomId: res.roomId, mark: res.mark };
}
