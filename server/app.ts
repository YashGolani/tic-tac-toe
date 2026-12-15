/**
 * Express app factory: JSON API, /health, the built React frontend
 * (web/dist), redirect for path-style invite links (/g/:roomId), and the
 * JSON error handler.
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createApiRouter, apiErrorHandler } from './http/api.js';
import { config } from './config.js';
import type { RoomStore } from './game/roomStore.js';

export function createApp(store: RoomStore): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8kb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, uptimeSec: Math.round(process.uptime()), rooms: store.rooms.size });
  });

  app.use('/api', createApiRouter(store));

  // Serve the built React app (npm run build). If the developer runs the
  // backend alone, explain how to get the UI instead of a cryptic 404.
  const webDist = config.webDist;
  const indexHtml = path.join(webDist, 'index.html');

  if (fs.existsSync(indexHtml)) {
    app.use(express.static(webDist, { index: 'index.html', etag: true }));
  } else {
    console.warn(
      `[app] Frontend build not found at ${webDist}. Run "npm run build" (or use "npm run dev" for the Vite dev server).`,
    );
  }

  // Convenience: path-style invite links (/g/ABCD2345) redirect to the hash
  // route the React app understands (/#/g/ABCD2345), so both link styles work.
  app.get('/g/:roomId', (req, res) => {
    const roomId = String(req.params.roomId ?? '').toUpperCase();
    res.redirect(302, `/#/g/${encodeURIComponent(roomId)}`);
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown API endpoint.' } });
  });

  app.use(apiErrorHandler);

  return app;
}
