/**
 * WebSocket hub: read-only real-time projections.
 *
 * Design: state CHANGES travel over REST (create / join / move). The WebSocket
 * only READS: a client subscribes to a room and the hub pushes a redacted
 * snapshot every time the store emits 'room:update'. Authorization is by room
 * ID alone (a subscriber can never mutate or learn another player's token,
 * so a room ID, which is shared in the invite link anyway, is sufficient).
 */
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { ROOM_ID_PATTERN } from '../../shared/protocol.js';
import type { ServerMessage } from '../../shared/protocol.js';
import { config } from '../config.js';
import { normalizeRoomId } from '../game/ids.js';
import { GameError } from '../game/errors.js';
import type { Room, RoomStore, RoomUpdate } from '../game/roomStore.js';

interface HubSocket extends WebSocket {
  token: string | null;
  isAlive: boolean;
  /** Room IDs this socket is currently subscribed to. */
  rooms: Set<string>;
}

export interface WsHub {
  wss: WebSocketServer;
  close: () => Promise<void>;
}

export function attachWsHub(httpServer: HttpServer, store: RoomStore): WsHub {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: config.maxMessageBytes,
  });

  /** roomId -> sockets subscribed to it */
  const subscribers = new Map<string, Set<HubSocket>>();

  // The `ws` library re-emits the shared HTTP server's 'error' events on the
  // WebSocketServer. Without a listener here, an EventEmitter 'error' (e.g.
  // EADDRINUSE when the port is busy) would throw and crash the process.
  // Listen errors are handled where the listen lifecycle lives (server/index).
  wss.on('error', () => { /* handled by the server entry's listen logic */ });

  function send(socket: WebSocket, payload: ServerMessage): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  function countOf(roomId: string): number {
    const set = subscribers.get(roomId);
    if (!set) return 0;
    let n = 0;
    for (const s of set) if (s.readyState === s.OPEN) n += 1;
    return n;
  }

  /** Tell every subscriber of a room how many viewers it currently has. */
  function broadcastPresence(roomId: string): void {
    const set = subscribers.get(roomId);
    if (!set || set.size === 0) return;
    const viewers = countOf(roomId);
    for (const peer of set) send(peer, { type: 'presence', roomId, viewers });
  }

  function unsubscribe(socket: HubSocket, roomId: string): void {
    const set = subscribers.get(roomId);
    if (!set) return;
    set.delete(socket);
    socket.rooms.delete(roomId);
    if (set.size === 0) subscribers.delete(roomId);
    // Presence is a projection, not state: tell the rest of the room.
    broadcastPresence(roomId);
  }

  function subscribe(socket: HubSocket, rawRoomId: string): void {
    const roomId = normalizeRoomId(rawRoomId);
    let room;
    try {
      room = store.getRoomOrThrow(roomId);
    } catch (err) {
      const code = err instanceof GameError ? err.code : 'ROOM_NOT_FOUND';
      send(socket, { type: 'error', code, message: (err as Error).message ?? 'Unknown room.' });
      return;
    }
    if (!socket.rooms.has(roomId)) {
      socket.rooms.add(roomId);
      let set = subscribers.get(roomId);
      if (!set) {
        set = new Set<HubSocket>();
        subscribers.set(roomId, set);
      }
      set.add(socket);
    }
    // Snapshot for the freshly subscribed client, then presence to everyone.
    send(socket, {
      type: 'state',
      roomId,
      game: store.toView(room, socket.token),
      viewers: countOf(roomId),
    });
    broadcastPresence(roomId);
  }

  wss.on('connection', (rawSocket: WebSocket, req: IncomingMessage) => {
    const socket = rawSocket as HubSocket;
    socket.rooms = new Set<string>();
    // Optional token via query string lets the hub compute the viewer's own
    // mark ('you') in pushed snapshots. Purely a read-side convenience.
    const url = new URL(req.url ?? '/ws', 'http://localhost');
    socket.token = url.searchParams.get('token') || null;
    socket.isAlive = true;

    socket.on('pong', () => { socket.isAlive = true; });

    socket.on('message', (raw) => {
      let msg: unknown;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        send(socket, { type: 'error', code: 'INVALID_MESSAGE', message: 'Messages must be JSON.' });
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      const m = msg as { type?: unknown; roomId?: unknown; token?: unknown };

      switch (m.type) {
        case 'subscribe': {
          const roomId = normalizeRoomId(m.roomId);
          if (typeof m.roomId !== 'string' || !ROOM_ID_PATTERN.test(roomId)) {
            send(socket, { type: 'error', code: 'ROOM_NOT_FOUND', message: 'Invalid room ID.' });
            break;
          }
          if (typeof m.token === 'string' && m.token) socket.token = m.token;
          subscribe(socket, roomId);
          break;
        }
        case 'unsubscribe': {
          unsubscribe(socket, normalizeRoomId(m.roomId));
          break;
        }
        case 'ping':
          send(socket, { type: 'pong' });
          break;
        default:
          send(socket, {
            type: 'error',
            code: 'UNKNOWN_MESSAGE',
            message: `Unsupported message type: ${String(m.type)}`,
          });
      }
    });

    socket.on('close', () => {
      for (const roomId of [...socket.rooms]) unsubscribe(socket, roomId);
    });
    socket.on('error', () => { /* close event follows; nothing to do */ });
  });

  // ---- Broadcast store changes to every subscriber of that room ----
  const onRoomUpdate = ({ room, reason, actorMark, view }: RoomUpdate): void => {
    const set = subscribers.get(room.id);
    if (!set || set.size === 0) return;
    const viewers = countOf(room.id);
    for (const socket of set) {
      send(socket, {
        type: 'update',
        reason,
        actorMark,
        // `view` is neutral (`you: null`); personalise it per socket.
        game: { ...view, you: socket.token ? store.seatForToken(room, socket.token) : null },
        viewers,
      });
    }
  };

  const onRoomExpired = (room: Room): void => {
    const set = subscribers.get(room.id);
    if (!set) return;
    for (const socket of [...set]) {
      send(socket, { type: 'error', code: 'ROOM_EXPIRED', message: 'This room expired due to inactivity.' });
      unsubscribe(socket, room.id);
    }
  };

  store.onUpdate(onRoomUpdate);
  store.onExpired(onRoomExpired);

  // ---- Heartbeat: reap dead connections (paused tabs, dropped networks) ----
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const socket = client as HubSocket;
      if (socket.isAlive === false) { socket.terminate(); continue; }
      socket.isAlive = false;
      try { socket.ping(); } catch { /* ignore */ }
    }
  }, config.heartbeatMs);
  heartbeat.unref();

  const close = (): Promise<void> => new Promise((resolve) => {
    clearInterval(heartbeat);
    store.off('room:update', onRoomUpdate);
    store.off('room:expired', onRoomExpired);
    for (const socket of wss.clients) socket.terminate();
    wss.close(() => resolve());
  });

  return { wss, close };
}
