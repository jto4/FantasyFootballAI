import { playoffRounds, type LeagueConnection, type PlayoffGame } from '@sidekick/core';

const total = (side: PlayoffGame['teams'][number]) =>
  side.weekly.reduce((sum, week) => sum + week.points, 0);

/** Playoff rounds and scores: the title games plus the selected team's, the rest on request. */
export function PlayoffBracket({
  league,
  selected,
}: {
  league: LeagueConnection;
  selected: string;
}) {
  const teams = new Map(league.teams.map((team) => [team.id, team]));
  const row = (game: PlayoffGame) => (
    <li
      key={game.teams.map((side) => side.teamId).join('-')}
      className={game.teams.some((side) => side.teamId === selected) ? 'selected' : undefined}
    >
      {game.teams.map((side) => {
        const team = teams.get(side.teamId);
        return (
          <span
            key={side.teamId}
            className={game.winnerId === side.teamId ? 'bracket-side winner' : 'bracket-side'}
          >
            <span>
              {team?.playoffSeed ? <small>{team.playoffSeed} </small> : null}
              {team?.name ?? 'Unknown team'}
              {game.winnerId === side.teamId ? (
                <span className="visually-hidden"> (won)</span>
              ) : null}
            </span>
            <strong>{side.weekly.length ? total(side).toFixed(1) : '—'}</strong>
          </span>
        );
      })}
      {game.teams.length === 1 && <small>Bye</small>}
    </li>
  );
  return (
    <div className="playoff-bracket">
      {playoffRounds(league).map((round) => {
        const main = round.games.filter(
          (game) =>
            game.bracket === 'winners' || game.teams.some((side) => side.teamId === selected),
        );
        const rest = round.games.filter((game) => !main.includes(game));
        const first = round.weeks[0],
          last = round.weeks.at(-1);
        return (
          <section key={first} aria-label={round.name}>
            <h4>
              {round.name}
              <small> · {first === last ? `week ${first}` : `weeks ${first}–${last}`}</small>
            </h4>
            <ul>{main.map(row)}</ul>
            {rest.length > 0 && (
              <details>
                <summary>
                  {rest.length} consolation {rest.length === 1 ? 'game' : 'games'}
                </summary>
                <ul>{rest.map(row)}</ul>
              </details>
            )}
          </section>
        );
      })}
    </div>
  );
}
