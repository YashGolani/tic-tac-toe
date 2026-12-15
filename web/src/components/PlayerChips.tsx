import type { GameView, Mark } from '@shared/protocol';

function chipLabel(game: GameView, mark: Mark): string {
  if (game.you === mark) return 'You';
  if (game.players[mark].joined) return game.you ? 'Opponent' : 'Player';
  return 'Waiting…';
}

function PlayerChip({ game, mark }: { game: GameView; mark: Mark }) {
  const joined = game.players[mark].joined;
  const classes = [
    'player-chip',
    joined ? 'joined' : '',
    game.you === mark ? 'is-you' : '',
    game.status === 'playing' && game.turn === mark ? 'is-turn' : '',
  ].filter(Boolean).join(' ');

  return (
    <div id={`player-${mark.toLowerCase()}`} className={classes} data-mark={mark}>
      <span className={`chip-mark mark-${mark.toLowerCase()}`}>{mark}</span>
      <span className="chip-body">
        <span className="chip-name" id={`player-${mark.toLowerCase()}-name`}>Player {mark}</span>
        <span className="chip-tag" id={`player-${mark.toLowerCase()}-tag`}>{chipLabel(game, mark)}</span>
      </span>
    </div>
  );
}

export function PlayerChips({ game }: { game: GameView }) {
  return (
    <div className="players-row">
      <PlayerChip game={game} mark="X" />
      <div className="vs">VS</div>
      <PlayerChip game={game} mark="O" />
    </div>
  );
}
