import { navigate, useHashRoute } from './hooks/useHashRoute';
import type { Route } from './hooks/useHashRoute';
import { HomeView } from './components/HomeView';
import { GameView } from './components/GameView';
import { Toasts } from './components/Toasts';
import { SoundToggle } from './components/SoundToggle';
import { BrandMark } from './components/Icons';
import { useEffect } from 'react';

export default function App() {
  const route = useHashRoute();

  useEffect(() => {
    document.title = route.kind === 'game'
      ? `Room ${route.roomId} - Tic Tac Toe`
      : 'Tic Tac Toe - Multiplayer';
  }, [route]);

  return (
    <>
      <div className="bg-glow bg-glow-a" aria-hidden="true" />
      <div className="bg-glow bg-glow-b" aria-hidden="true" />

      <main className="shell">
        <header className="topbar">
          <button id="brand" className="brand" type="button" title="Back to home" onClick={() => navigate({ kind: 'home' })}>
            <BrandMark />
            <span className="brand-name">Tic·Tac·Toe</span>
          </button>
          <SoundToggle />
        </header>

        {route.kind === 'game'
          ? <GameView key={route.roomId} roomId={route.roomId} />
          : <HomeView />}
      </main>

      <Toasts />
    </>
  );
}

export type { Route };
