/**
 * WebSocket subscriber with auto-reconnect (exponential backoff + jitter).
 * Read-only: the socket never sends game actions, only `subscribe`/`ping`.
 */
import type { ClientMessage, GameView, Mark, ServerMessage, UpdateReason } from '@shared/protocol';

export type NetStatus = 'connecting' | 'live' | 'offline';

export interface RoomSocketCallbacks {
  onStatus?: (status: NetStatus) => void;
  onState?: (game: GameView, viewers: number) => void;
  onUpdate?: (game: GameView, reason: UpdateReason, actorMark: Mark | null, viewers: number) => void;
  onServerError?: (code: string, message: string) => void;
  onPresence?: (viewers: number) => void;
}

export interface RoomSocketOptions extends RoomSocketCallbacks {
  roomId: string;
  token?: string | null;
}

export class RoomSocket {
  private readonly roomId: string;
  private readonly token: string | null;
  private readonly cbs: RoomSocketCallbacks;
  private ws: WebSocket | null = null;
  private closed = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor({ roomId, token, ...cbs }: RoomSocketOptions) {
    this.roomId = roomId;
    this.token = token ?? null;
    this.cbs = cbs;
  }

  private get url(): string {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({ room: this.roomId });
    if (this.token) q.set('token', this.token);
    return `${proto}://${location.host}/ws?${q.toString()}`;
  }

  private send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  connect(): void {
    if (this.closed) return;
    this.cbs.onStatus?.('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      // Constructor threw (e.g. WebSocket disabled) → report offline so the
      // app switches to the polling fallback, then retry later.
      this.cbs.onStatus?.('offline');
      this.scheduleRetry();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.attempt = 0;
      this.send({ type: 'subscribe', roomId: this.roomId, token: this.token });
      this.cbs.onStatus?.('live');
      this.pingTimer = setInterval(() => {
        this.send({ type: 'ping' });
      }, 25_000);
    });

    ws.addEventListener('message', (ev: MessageEvent<string>) => {
      let msg: ServerMessage;
      try { msg = JSON.parse(ev.data) as ServerMessage; } catch { return; }
      switch (msg.type) {
        case 'state':
          this.cbs.onState?.(msg.game, msg.viewers);
          break;
        case 'update':
          this.cbs.onUpdate?.(msg.game, msg.reason, msg.actorMark, msg.viewers);
          break;
        case 'presence':
          this.cbs.onPresence?.(msg.viewers);
          break;
        case 'error':
          this.cbs.onServerError?.(msg.code, msg.message);
          break;
        default:
          break;
      }
    });

    ws.addEventListener('close', () => {
      if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
      if (this.closed) return;
      this.cbs.onStatus?.('offline');
      this.scheduleRetry();
    });

    ws.addEventListener('error', () => { /* close follows */ });
  }

  private scheduleRetry(): void {
    if (this.closed) return;
    const base = Math.min(8000, 500 * 2 ** this.attempt);
    const delay = base + Math.random() * 400;
    this.attempt = Math.min(this.attempt + 1, 6);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}
