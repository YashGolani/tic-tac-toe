/** Room-ID helpers shared by the UI (input parsing, invite links). */
import { ROOM_ID_PATTERN } from '@shared/protocol';

/** Accept a raw code or a pasted invite URL; return a normalised room ID or null. */
export function parseRoomInput(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const fromUrl = text.match(/\/g\/([0-9A-Za-z]{8})(?:[/?#]|$)/);
  const candidate = (fromUrl ? fromUrl[1] : text).toUpperCase();
  return ROOM_ID_PATTERN.test(candidate) ? candidate : null;
}

export function inviteUrl(roomId: string): string {
  return `${location.origin}/g/${roomId}`;
}

export const CELL_NAMES = [
  'top-left', 'top-center', 'top-right',
  'middle-left', 'center', 'middle-right',
  'bottom-left', 'bottom-center', 'bottom-right',
] as const;
