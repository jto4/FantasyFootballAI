import type { LineupEstimate, PlayerAdviceEvidence } from './advice-types.js';
import type { LeagueConnection } from './domain-types.js';
import { weeklyGameWithheldWarning } from './advice-warnings.js';
import { seasonWeeksLeft } from './season-end.js';
import {
  keptStarterIds,
  optimizeLineup,
  playerNameKey,
  slotPosition,
  starterSlots,
} from './advice-math.js';
import { isInactiveFootballStatus } from './player-availability.js';

export interface WaiverDay {
  baseline?: number;
  /** No free agent improves the lineup; candidates are then the best at each starting position. */
  noUpgrade?: boolean;
  /** Lowest-scoring starting spots in the current best lineup: where an add helps most. */
  weakSpots: { slot: string; playerId: string; name: string; points: number }[];
  candidates: {
    playerId: string;
    name: string;
    position: string;
    team?: string;
    projected: number;
    /** Best-lineup gain from adding without dropping (roster space permitting). */
    gain?: number;
    /** The owned player whose removal costs least alongside this add, and the net gain. */
    drop?: { playerId: string; name: string; netGain: number };
  }[];
  warnings: string[];
}

export interface TradeIdea {
  teamId: string;
  teamName: string;
  give: { playerId: string; name: string; position: string };
  receive: { playerId: string; name: string; position: string };
  /** Best-lineup change over the projection period for each side. */
  myGain: number;
  theirGain: number;
}

/** Players who can fill a spot, plus locked starters: a game that has begun keeps his spot taken. */
const active = (rows: PlayerAdviceEvidence[], locked?: ReadonlySet<string>) =>
  rows.filter(
    (p) =>
      locked?.has(p.id) || (!isInactiveFootballStatus(p.status) && p.weeklyGameStatus !== 'bye'),
  );

function rosters(league: LeagueConnection, evidence: PlayerAdviceEvidence[]) {
  const byId = new Map(evidence.map((p) => [p.id, p]));
  const of = (teamId: string) =>
    (league.teams.find((t) => t.id === teamId)?.roster ?? []).flatMap((p) =>
      byId.get(p.id) ? [byId.get(p.id)!] : [],
    );
  const rosteredIds = new Set(
    league.teams.flatMap((t) => t.rosterPlayerIds ?? t.roster?.map((p) => p.id) ?? []),
  );
  const rosteredNames = new Set(
    league.teams.flatMap((t) => t.roster?.map((p) => playerNameKey(p.name)) ?? []),
  );
  return { of, rosteredIds, rosteredNames };
}

type Scored = { points: number; missing: string; assignments: LineupEstimate['assignments'] };
/**
 * Best lineup over the players with estimates. Missing estimates never count as zero: a lineup
 * with unfilled slots is only comparable to another with exactly the same unfilled slots.
 */
const points = (
  league: LeagueConnection,
  roster: PlayerAdviceEvidence[],
  locked?: ReadonlySet<string>,
): Scored | undefined => {
  const lineup = optimizeLineup(active(roster, locked), league.settings.roster_positions, locked);
  if (!lineup.assignments.length) return;
  return {
    points: lineup.assignments.reduce((sum, row) => sum + row.points, 0),
    missing: [...lineup.missingSlots].sort().join('|'),
    assignments: lineup.assignments,
  };
};
const gain = (before: Scored | undefined, after: Scored | undefined) =>
  before && after && before.missing === after.missing ? after.points - before.points : undefined;

/** Players on nobody's roster with an estimate and a game to play. */
export function freeAgents(league: LeagueConnection, evidence: PlayerAdviceEvidence[]) {
  const { rosteredIds, rosteredNames } = rosters(league, evidence);
  return evidence.filter(
    (player) =>
      player.projectedPoints !== undefined &&
      !rosteredIds.has(player.id) &&
      !rosteredNames.has(playerNameKey(player.name)) &&
      active([player]).length === 1,
  );
}

/**
 * Bench or lineup players on injured reserve who cannot come back before a redraft league ends,
 * so dropping them costs nothing. Players in an IR slot free no roster spot, and a player whose
 * game has begun is locked.
 */
export function seasonOverIds(
  league: LeagueConnection,
  teamId: string,
  week: number,
  evidence: PlayerAdviceEvidence[],
  redraft: boolean,
): Set<string> {
  if (!redraft || seasonWeeksLeft(league, week) > 2) return new Set();
  const byId = new Map(evidence.map((p) => [p.id, p]));
  return new Set(
    (league.teams.find((t) => t.id === teamId)?.roster ?? [])
      .filter((p) => {
        const row = byId.get(p.id);
        return (
          row &&
          p.rosterPosition !== 'IR' &&
          /^(injured reserve|ir|pup|nfi)$/i.test(row.status?.trim() ?? '') &&
          !row.warnings.includes(weeklyGameWithheldWarning)
        );
      })
      .map((p) => p.id),
  );
}

/**
 * Ranks free agents by how much they raise this week's best legal lineup, with the cheapest drop.
 * Deterministic: every number comes from supplied projections and the lineup optimizer.
 */
export function rankWaivers(
  league: LeagueConnection,
  teamId: string,
  evidence: PlayerAdviceEvidence[],
  limit = 15,
  /** Owned players who cannot play again this season (see `seasonOverIds`): free to drop. */
  seasonOver: ReadonlySet<string> = new Set(),
): WaiverDay {
  const { of } = rosters(league, evidence);
  const mine = of(teamId);
  const warnings: string[] = [];
  // Starters already playing are locked on the platform, and unknown ones are never benched.
  const locked = keptStarterIds(league, teamId, league.matchups?.[0]?.week, mine).all;
  const current = points(league, mine, locked);
  if (current?.missing)
    warnings.push(
      `No estimate yet for your ${current.missing.split('|').join(', ')} spot. Gains compare the rest of the lineup only.`,
    );
  if (!evidence.some((p) => p.projectedPoints !== undefined))
    warnings.push(
      'No player estimates are available for this week yet. Check back closer to games; even the projections need coffee.',
    );
  const name = (id: string) => mine.find((p) => p.id === id)?.name ?? id;
  const weakSpots = (current?.assignments ?? [])
    .filter((row) => !row.locked)
    .map((row) => ({ ...row, name: name(row.playerId) }))
    .sort((a, b) => a.points - b.points)
    .slice(0, 3);
  // A bounded pool per position keeps the ranking fast; deep reserves rarely change a lineup.
  const byPosition = new Map<string, PlayerAdviceEvidence[]>();
  for (const player of freeAgents(league, evidence))
    byPosition.set(player.position, [...(byPosition.get(player.position) ?? []), player]);
  const pool = [...byPosition.values()].flatMap((rows) =>
    rows.sort((a, b) => b.projectedPoints! - a.projectedPoints!).slice(0, 20),
  );
  const candidates = pool.map((player) => {
    const added = gain(current, points(league, [...mine, player], locked));
    let drop: WaiverDay['candidates'][number]['drop'];
    let dropPoints: number | undefined;
    for (const owned of mine) {
      // A player without an estimate has unknown value; never suggest dropping them for free.
      const done = seasonOver.has(owned.id);
      if (owned.projectedPoints === undefined && !done) continue;
      const value = done ? -Infinity : (owned.projectedPoints ?? -Infinity);
      const netGain = gain(
        current,
        points(league, [...mine.filter((p) => p.id !== owned.id), player], locked),
      );
      // On equal gains, drop the owned player with the lower estimate.
      if (
        netGain !== undefined &&
        (!drop ||
          netGain > drop.netGain ||
          (netGain === drop.netGain && value < (dropPoints ?? -Infinity)))
      ) {
        drop = { playerId: owned.id, name: owned.name, netGain };
        dropPoints = value;
      }
    }
    return {
      playerId: player.id,
      name: player.name,
      position: player.position,
      ...(player.team ? { team: player.team } : {}),
      projected: player.projectedPoints!,
      ...(added !== undefined ? { gain: added } : {}),
      ...(drop ? { drop } : {}),
    };
  });
  candidates.sort(
    (a, b) =>
      (b.drop?.netGain ?? -Infinity) - (a.drop?.netGain ?? -Infinity) || b.projected - a.projected,
  );
  // Anything smaller would be listed as “+0.0”.
  const helps = candidates.filter((c) => (c.drop?.netGain ?? c.gain ?? 0) >= 0.05);
  // With no upgrade, the highest projections would be whichever position scores most (a page of
  // quarterbacks); the best at each position you can start is the useful list, with no drop.
  const startable = new Set(
    starterSlots(league.settings.roster_positions).slots.flatMap((slot) => slot.positions),
  );
  const closest = [...startable].flatMap((position) =>
    candidates
      .filter((c) => slotPosition(c.position) === position)
      .sort((a, b) => b.projected - a.projected)
      .slice(0, 2)
      .map(({ playerId, name, position, team, projected }) => ({
        playerId,
        name,
        position,
        ...(team ? { team } : {}),
        projected,
      })),
  );
  return {
    ...(current ? { baseline: current.points } : {}),
    ...(!helps.length && closest.length ? { noUpgrade: true } : {}),
    weakSpots,
    candidates: helps.length ? helps.slice(0, limit) : closest,
    warnings,
  };
}

/**
 * One-for-one trades that raise both teams' best lineups over the projection period, ranked by
 * the smaller side's gain so lopsided offers sort last. Both rosters must be fully estimated.
 */
export function findTrades(
  league: LeagueConnection,
  teamId: string,
  evidence: PlayerAdviceEvidence[],
  limit = 10,
): TradeIdea[] {
  const { of } = rosters(league, evidence);
  const mine = of(teamId);
  const myNow = points(league, mine);
  if (!myNow) return [];
  const ideas: TradeIdea[] = [];
  for (const team of league.teams) {
    if (team.id === teamId) continue;
    const theirs = of(team.id);
    const theirNow = points(league, theirs);
    if (!theirNow) continue;
    for (const give of mine) {
      if (give.projectedPoints === undefined) continue;
      for (const receive of theirs) {
        if (receive.projectedPoints === undefined || receive.position === give.position) continue;
        const myGain = gain(
          myNow,
          points(league, [...mine.filter((p) => p.id !== give.id), receive]),
        );
        const theirGain = gain(
          theirNow,
          points(league, [...theirs.filter((p) => p.id !== receive.id), give]),
        );
        if (myGain === undefined || theirGain === undefined || myGain <= 0 || theirGain <= 0)
          continue;
        ideas.push({
          teamId: team.id,
          teamName: team.name,
          give: { playerId: give.id, name: give.name, position: give.position },
          receive: { playerId: receive.id, name: receive.name, position: receive.position },
          myGain,
          theirGain,
        });
      }
    }
  }
  return ideas
    .sort((a, b) => Math.min(b.myGain, b.theirGain) - Math.min(a.myGain, a.theirGain))
    .slice(0, limit);
}
