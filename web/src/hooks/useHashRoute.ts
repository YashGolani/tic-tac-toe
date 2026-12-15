/**
 * Minimal hash-based router. Hash routing keeps invite links working even in
 * static/iframe hosting where server-side rewrites (/g/:id) are unavailable.
 *
 *   "#/"             → { kind: 'home' }
 *   "#/g/<roomId>"   → { kind: 'game', roomId }
 */
import { useEffect, useState } from 'react';
import { ROOM_ID_PATTERN } from '@shared/protocol';

export type Route = { kind: 'home' } | { kind: 'game'; roomId: string };

export function parseHash(hash: string): Route {
  const match = hash.match(/^#?\/?g\/([0-9A-Za-z]{8})\/?$/);
  if (match) {
    const roomId = match[1].toUpperCase();
    if (ROOM_ID_PATTERN.test(roomId)) return { kind: 'game', roomId };
  }
  return { kind: 'home' };
}

export function gameHash(roomId: string): string {
  return `#/g/${roomId}`;
}

export function useHashRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));

  useEffect(() => {
    const onChange = (): void => setRoute(parseHash(location.hash));
    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
    };
  }, []);

  return route;
}

/** Navigate to a route. `replace` avoids polluting history (e.g. redirects). */
export function navigate(route: Route, { replace = false }: { replace?: boolean } = {}): void {
  const hash = route.kind === 'game' ? gameHash(route.roomId) : '#/';
  if (location.hash === hash || (route.kind === 'home' && (location.hash === '' || location.hash === '#'))) {
    return;
  }
  if (replace) {
    history.replaceState(null, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = hash;
  }
}
