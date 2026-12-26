import {
  defensePlayerIdentity,
  footballPosition,
  isInactiveFootballStatus,
  nflTeamKey,
  playerNameKey,
  propHistoryIdentityResolver,
  scoreHistoricalGame,
  slotPosition,
  starterSlots,
  type FootballDataSnapshot,
  type LeagueConnection,
  type RosterPlayer,
} from '@sidekick/core';

/** Sleeper's short injury codes, in words for the status shown on player cards and lists. */
const statusLabel = (status: string) => (status === 'DNR' ? 'Did not report' : status);

export function playerPool(
  league: LeagueConnection | undefined,
  data: FootballDataSnapshot,
  catalog: Map<string, RosterPlayer>,
  betting: boolean,
): RosterPlayer[] {
  const pool = new Map<string, RosterPlayer>();
  const resolvePropIdentity = betting ? propHistoryIdentityResolver(data) : undefined;
  const roster = betting ? [] : (league?.teams.flatMap((team) => team.roster ?? []) ?? []);
  for (const [sleeperId, player] of catalog) {
    if (
      !player.nflTeam ||
      // Sleeper keeps a last team on retired players; they must not appear as available.
      /^(inactive|retired)$/i.test(player.status ?? '') ||
      !['QB', 'RB', 'WR', 'TE', 'K', 'DEF', 'DST'].includes(player.position ?? '')
    )
      continue;
    const propIdentity = resolvePropIdentity?.(player);
    const platformId = betting
      ? propIdentity
      : league?.platform === 'sleeper'
        ? sleeperId
        : league?.platform === 'espn'
          ? player.espnId
          : player.yahooId;
    const id = platformId ?? (player.gsisId ? `nfl:${player.gsisId}` : `sleeper:${sleeperId}`);
    pool.set(id, {
      ...player,
      ...(propIdentity ? { gsisId: propIdentity } : {}),
      id,
      sleeperId,
      ...(player.injuryStatus ? { status: statusLabel(player.injuryStatus) } : {}),
    });
  }
  for (const player of roster) {
    const matches = [...pool.values()].filter((item) =>
      footballPosition(player.position) === 'DST' && player.nflTeam
        ? footballPosition(item.position) === 'DST' &&
          nflTeamKey(item.nflTeam ?? '') === nflTeamKey(player.nflTeam)
        : playerNameKey(item.name) === playerNameKey(player.name) &&
          (!player.position ||
            footballPosition(item.position) === footballPosition(player.position)),
    );
    const direct = pool.get(player.id);
    const matched =
      direct && matches.includes(direct) ? direct : matches.length === 1 ? matches[0] : undefined;
    if (matched && matched.id !== player.id) pool.delete(matched.id);
    pool.set(player.id, {
      ...matched,
      ...player,
      ...(matched?.sleeperId ? { sleeperId: matched.sleeperId } : {}),
      ...(matched?.injuryStatus ? { status: statusLabel(matched.injuryStatus) } : {}),
    });
  }
  if (!catalog.size) {
    for (const row of data.players.filter((row) => row.season === data.season)) {
      if (
        ![...pool.values()].some((player) =>
          footballPosition(row.position) === 'DST'
            ? footballPosition(player.position) === 'DST' &&
              nflTeamKey(player.nflTeam ?? '') === nflTeamKey(row.team)
            : playerNameKey(player.name) === playerNameKey(row.name),
        )
      )
        pool.set(row.playerId, {
          id: row.playerId,
          name: row.name,
          position: row.position,
          nflTeam: row.team,
          ...(footballPosition(row.position) !== 'DST' ? { gsisId: row.playerId } : {}),
        });
    }
  }
  return [...pool.values()].slice(0, 2_000);
}

/**
 * Players worth offering in a fantasy picker: everyone rostered, plus free agents at positions the
 * league starts who have played in the loaded seasons. Player catalogs keep a last team on some
 * long-retired players. The history check waits for week 4, when rookies have had time to appear.
 */
export function pickablePlayers(
  players: RosterPlayer[],
  league: LeagueConnection | undefined,
  data: FootballDataSnapshot,
  week: number,
): RosterPlayer[] {
  if (!league) return players;
  const rostered = new Set(
    league.teams.flatMap((team) => [
      ...(team.rosterPlayerIds ?? []),
      ...(team.roster ?? []).map((p) => p.id),
    ]),
  );
  const startable = new Set(
    starterSlots(league.settings.roster_positions).slots.flatMap((slot) => slot.positions),
  );
  const played = new Set(data.players.map((row) => playerNameKey(row.name)));
  const checkHistory = week >= 4 && played.size > 0;
  return players.filter((player) => {
    if (rostered.has(player.id)) return true;
    const position = slotPosition(player.position ?? '');
    if (startable.size && !startable.has(position)) return false;
    return !checkHistory || position === 'DST' || played.has(playerNameKey(player.name));
  });
}

/**
 * Picker order: the best recent scorers first, taking turns by position so quarterbacks do not
 * fill the list, and players who cannot play this week last.
 */
export function orderPickable(
  players: RosterPlayer[],
  league: LeagueConnection | undefined,
  data: FootballDataSnapshot,
  week: number,
): RosterPlayer[] {
  if (!league) return players;
  const recent = new Map<string, number>();
  for (const row of data.players) {
    if (row.season !== data.season || row.seasonType !== 'REG' || row.week < week - 5) continue;
    const position = footballPosition(row.position);
    const key = position === 'DST' ? row.playerId : `${playerNameKey(row.name)}:${position}`;
    recent.set(key, (recent.get(key) ?? 0) + (scoreHistoricalGame(league, row).points ?? 0));
  }
  const scored = players.map((player) => {
    const position = footballPosition(player.position);
    const key =
      position === 'DST'
        ? (defensePlayerIdentity(player) ?? '')
        : `${playerNameKey(player.name)}:${position}`;
    return {
      player,
      position,
      points: recent.get(key) ?? -Infinity,
      sits: isInactiveFootballStatus(player.status) ? 1 : 0,
    };
  });
  const turns = new Map<string, number>();
  return scored
    .sort((a, b) => a.sits - b.sits || (a.points === b.points ? 0 : b.points - a.points))
    .map((row) => {
      const turn = turns.get(row.position) ?? 0;
      turns.set(row.position, turn + 1);
      return { ...row, turn };
    })
    .sort((a, b) => a.sits - b.sits || a.turn - b.turn)
    .map((row) => row.player);
}
