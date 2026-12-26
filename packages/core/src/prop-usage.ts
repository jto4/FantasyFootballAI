import { footballPosition, nflTeamKey, playerNameKey } from './advice-math.js';
import type { FootballGame, PlayerGameStats } from './advice-types.js';
import { modelStats } from './prop-model.js';

/** One depth-chart listing: dated snapshots (`at`) or a weekly chart (`season` + `week`). */
export interface DepthEntry {
  pos: 'QB' | 'RB' | 'WR' | 'TE';
  rank: number;
  at?: string;
  season?: number;
  week?: number;
}

/** Skill-position label used by depth charts, or undefined for other positions. */
export function depthPosition(label: string | undefined): DepthEntry['pos'] | undefined {
  if (label === 'QB') return 'QB';
  if (label === 'RB' || label === 'HB') return 'RB';
  if (label === 'WR' || label === 'LWR' || label === 'RWR' || label === 'SWR') return 'WR';
  if (label === 'TE') return 'TE';
  return undefined;
}

/**
 * The player's best depth rank at a position before a game: the latest dated snapshot before
 * kickoff in the game's season, or that week's weekly chart. Undefined when not listed.
 */
export function depthRankAsOf(
  entries: DepthEntry[] | undefined,
  position: string,
  game: FootballGame | undefined,
): number | undefined {
  if (!entries?.length || !game) return undefined;
  const cutoff = game.kickoffAt ?? `${game.date}T23:59:59Z`;
  const pos = footballPosition(position);
  const pick = entries.filter((e) =>
    e.pos === pos && e.at
      ? e.at < cutoff && e.at.slice(0, 4) >= String(game.season)
      : e.pos === pos && e.season === game.season && e.week === game.week,
  );
  if (!pick.length) return undefined;
  const dated = pick.filter((e) => e.at);
  if (dated.length) {
    const latest = dated.reduce((a, b) => (a.at! > b.at! ? a : b)).at;
    return Math.min(...dated.filter((e) => e.at === latest).map((e) => e.rank));
  }
  return Math.min(...pick.map((e) => e.rank));
}

/** Attaches snap shares (keyed by name, team and game) to stat rows as usage. */
export function attachSnapShares(
  rows: PlayerGameStats[],
  snaps: Map<string, number>,
): PlayerGameStats[] {
  if (!snaps.size) return rows;
  return rows.map((row) => {
    const snapShare = snaps.get(snapKey(row.name, row.team, row.gameId));
    return snapShare === undefined ? row : { ...row, usage: { ...row.usage, snapShare } };
  });
}
/**
 * The stats feed has no row for a receiver, tight end or back who played but recorded nothing.
 * Skipping those games overstates part-time players and leaves their props ungraded, so each gets
 * a row of zeros. Only for games whose team already has stats: snap counts can arrive
 * first, and a missing feed is not a zero.
 */
export function addScorelessGames(
  rows: PlayerGameStats[],
  snaps: Map<string, number>,
  games: FootballGame[],
): PlayerGameStats[] {
  if (!snaps.size) return rows;
  const byId = new Map(games.map((g) => [g.id, g]));
  const present = new Set<string>();
  const teamsWithStats = new Set<string>();
  const players = new Map<string, PlayerGameStats | 'ambiguous'>();
  for (const row of rows) {
    const team = nflTeamKey(row.team);
    present.add(snapKey(row.name, row.team, row.gameId));
    teamsWithStats.add(`${team}:${row.gameId}`);
    if (!['WR', 'TE', 'RB'].includes(footballPosition(row.position))) continue;
    const key = `${playerNameKey(row.name)}:${team}`;
    const known = players.get(key);
    players.set(
      key,
      known === 'ambiguous' || (known && known.playerId !== row.playerId) ? 'ambiguous' : row,
    );
  }
  const added: PlayerGameStats[] = [];
  for (const [key, share] of snaps) {
    if (!(share > 0) || present.has(key)) continue;
    const split = key.lastIndexOf(':');
    const player = players.get(key.slice(0, split));
    const game = byId.get(key.slice(split + 1));
    if (!player || player === 'ambiguous' || game?.seasonType !== 'REG') continue;
    const team = nflTeamKey(player.team);
    if (!teamsWithStats.has(`${team}:${game.id}`)) continue;
    added.push({
      playerId: player.playerId,
      name: player.name,
      position: player.position,
      team: player.team,
      opponent: nflTeamKey(game.home) === team ? game.away : game.home,
      gameId: game.id,
      season: game.season,
      week: game.week,
      seasonType: 'REG',
      stats: { targets: 0, ...Object.fromEntries(modelStats.map((stat) => [stat, 0])) },
    });
  }
  return added.length ? [...rows, ...added] : rows;
}
export const snapKey = (name: string, team: string, gameId: string) =>
  `${playerNameKey(name)}:${nflTeamKey(team)}:${gameId}`;

/** Depth ranks the prop model needs: before this game and before the player's previous game. */
export function propDepth(
  entries: DepthEntry[] | undefined,
  position: string,
  game: FootballGame,
  history: PlayerGameStats[],
  games: Map<string, FootballGame>,
) {
  const order = (g: { season: number; week: number }) => g.season * 100 + g.week;
  const previous = history
    .filter((row) => row.seasonType === 'REG' && order(row) < order(game))
    .sort((a, b) => order(b) - order(a))[0];
  const now = depthRankAsOf(entries, position, game);
  const atLastGame = previous
    ? depthRankAsOf(entries, position, games.get(previous.gameId))
    : undefined;
  return {
    ...(now !== undefined ? { now } : {}),
    ...(atLastGame !== undefined ? { atLastGame } : {}),
  };
}
