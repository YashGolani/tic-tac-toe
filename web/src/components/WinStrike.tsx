import { useCallback, useLayoutEffect, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import type { Mark } from '@shared/protocol';

interface WinStrikeProps {
  boardRef: RefObject<HTMLDivElement | null>;
  winningLine: number[];
  winner: Mark;
}

interface Geometry {
  width: number;
  height: number;
  /** SVG path for the stroke (a slightly bowed line, like a marker pen). */
  path: string;
  /** Dash length used to animate the stroke in (slightly over the real length). */
  dash: number;
}

/**
 * The classic tic-tac-toe strike: a marker-style line drawn across the three
 * winning cells once the game is decided.
 *
 * Geometry is measured from the real DOM (cell centers relative to the board)
 * and re-measured on resize, so it stays correct at any board size. The line
 * overshoots the outer cells a little and bows gently, the way a hand-drawn
 * strike does. Purely presentational: the winning line itself comes from the
 * server's snapshot (`result.winningLine`).
 */
export function WinStrike({ boardRef, winningLine, winner }: WinStrikeProps) {
  const [geo, setGeo] = useState<Geometry | null>(null);
  const lineKey = winningLine.join(',');

  const measure = useCallback((): void => {
    const board = boardRef.current;
    if (!board || winningLine.length !== 3) { setGeo(null); return; }
    const first = board.querySelector<HTMLElement>(`[data-cell="${winningLine[0]}"]`);
    const last = board.querySelector<HTMLElement>(`[data-cell="${winningLine[2]}"]`);
    if (!first || !last) return;

    const bb = board.getBoundingClientRect();
    const a = first.getBoundingClientRect();
    const b = last.getBoundingClientRect();
    let x1 = a.left + a.width / 2 - bb.left;
    let y1 = a.top + a.height / 2 - bb.top;
    let x2 = b.left + b.width / 2 - bb.left;
    let y2 = b.top + b.height / 2 - bb.top;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const span = Math.hypot(dx, dy);
    if (span === 0) return;

    // Overshoot the outer pieces the way a marker stroke crosses the row.
    const over = Math.min(span * 0.12, 26);
    x1 -= (dx / span) * over; y1 -= (dy / span) * over;
    x2 += (dx / span) * over; y2 += (dy / span) * over;

    // Gentle bow along the perpendicular: hand-drawn, not ruler-drawn.
    const bow = span * 0.028;
    const cx = (x1 + x2) / 2 - (dy / span) * bow;
    const cy = (y1 + y2) / 2 + (dx / span) * bow;

    // Overestimate the curve length so the dash animation always covers it fully.
    const approx = Math.hypot(x2 - x1, y2 - y1) * 1.06;

    setGeo({
      width: bb.width,
      height: bb.height,
      path: `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
      dash: Math.ceil(approx),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardRef, lineKey]);

  useLayoutEffect(() => {
    measure();
    const board = boardRef.current;
    if (!board || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => measure());
    ro.observe(board);
    return () => ro.disconnect();
  }, [measure, boardRef]);

  if (!geo) return null;

  const style = {
    strokeDasharray: `${geo.dash}px`,
    strokeDashoffset: `${geo.dash}px`,
  } as CSSProperties;

  return (
    <svg
      className="win-strike"
      data-mark={winner}
      viewBox={`0 0 ${geo.width} ${geo.height}`}
      width={geo.width}
      height={geo.height}
      aria-hidden="true"
    >
      <path d={geo.path} style={style} />
    </svg>
  );
}
