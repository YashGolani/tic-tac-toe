/**
 * Tiny typed REST client. Every call sends only an *intent* (create / join /
 * move). The board never travels from client to server.
 */
import type {
  ApiErrorBody, CreateGameResponse, ErrorCode, GetGameResponse,
  JoinGameResponse, MoveResponse, RestartResponse,
} from '@shared/protocol';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, message: string, status: number) {
    super(message || code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

interface RequestOptions {
  token?: string | null;
  body?: unknown;
}

async function request<T>(method: 'GET' | 'POST', path: string, { token, body }: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Player-Token'] = token;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('NETWORK', 'Cannot reach the server. Check that it is running.', 0);
  }

  let payload: unknown = null;
  try { payload = await res.json(); } catch { /* non-JSON response */ }

  if (!res.ok) {
    const err = (payload as ApiErrorBody | null)?.error;
    throw new ApiError(
      err?.code ?? 'UNKNOWN',
      err?.message ?? `Request failed (${res.status}).`,
      res.status,
    );
  }
  return payload as T;
}

const enc = encodeURIComponent;

export const api = {
  createGame: () => request<CreateGameResponse>('POST', '/api/games', { body: {} }),
  joinGame: (roomId: string, token?: string | null) =>
    request<JoinGameResponse>('POST', `/api/games/${enc(roomId)}/join`, { token, body: {} }),
  getGame: (roomId: string, token?: string | null) =>
    request<GetGameResponse>('GET', `/api/games/${enc(roomId)}`, { token }),
  makeMove: (roomId: string, token: string | null, cell: number) =>
    request<MoveResponse>('POST', `/api/games/${enc(roomId)}/moves`, { token, body: { cell } }),
  restartGame: (roomId: string, token: string | null) =>
    request<RestartResponse>('POST', `/api/games/${enc(roomId)}/restart`, { token, body: {} }),
};
