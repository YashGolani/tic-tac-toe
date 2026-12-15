import type { Mark } from '@shared/protocol';

/** Renders the X or O mark as an animated SVG piece. Class names match the CSS. */
export function Piece({ mark }: { mark: Mark }) {
  const cls = mark === 'X' ? 'piece piece-x' : 'piece piece-o';
  return (
    <span className={cls} aria-label={mark}>
      {mark === 'X' ? (
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <path d="M28 28 L72 72 M72 28 L28 72" />
        </svg>
      ) : (
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="23" />
        </svg>
      )}
    </span>
  );
}
