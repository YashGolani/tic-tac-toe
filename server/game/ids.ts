import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ROOM_ALPHABET, ROOM_ID_LENGTH } from '../../shared/protocol.js';

/**
 * Human-friendly room ID: 8 Crockford-style base32 characters (~40 bits).
 * Excludes I, L, O, U to avoid transcription mistakes when sharing by voice.
 */
export function generateRoomId(): string {
  // Rejection-free: 256 is divisible by 32, so `% 32` maps bytes uniformly.
  const bytes = randomBytes(ROOM_ID_LENGTH);
  let id = '';
  for (const b of bytes) id += ROOM_ALPHABET[b % ROOM_ALPHABET.length];
  return id;
}

/** Case-insensitive normalisation of a user-supplied room ID. */
export function normalizeRoomId(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}

/** Opaque, unguessable player token (capability that authorises one seat). */
export function generatePlayerToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Constant-time string comparison for tokens. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
