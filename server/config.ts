/**
 * Central configuration. Every tunable lives here so behaviour can be changed
 * in one place (env vars: PORT, HOST, TTL_HOURS, SWEEP_SECONDS, WEB_DIST).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Locate the built React app (vite -> web/dist). The server runs from two
 * layouts (`server/config.ts` in dev, `dist/server/server/config.js` when
 * compiled), so probe the plausible locations and pick the one that
 * actually contains index.html. WEB_DIST overrides everything.
 */
function resolveWebDist(): string {
  if (process.env.WEB_DIST) return path.resolve(process.env.WEB_DIST);
  const candidates = [
    path.resolve(here, '..', '..', 'web', 'dist'),        // dev layout
    path.resolve(here, '..', '..', '..', 'web', 'dist'),  // compiled layout
    path.resolve(process.cwd(), 'web', 'dist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
  }
  return candidates[0];
}

const ttlHours = Number(process.env.TTL_HOURS) || 6;

export const config = {
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || '0.0.0.0',

  // Cleanup policy: unfinished games are dropped after the TTL, finished games
  // are kept a little longer so late joiners can still see the final result.
  ttlActiveMs: ttlHours * 60 * 60 * 1000,
  ttlFinishedMs: ttlHours * 2 * 60 * 60 * 1000,
  sweepIntervalMs: (Number(process.env.SWEEP_SECONDS) || 300) * 1000,

  // Limits
  maxRooms: 10_000,
  maxMessageBytes: 4 * 1024,
  heartbeatMs: 30_000,

  // Built frontend (vite -> web/dist). Overridable for tests/tools.
  webDist: resolveWebDist(),
} as const;
