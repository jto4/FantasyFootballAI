import type { PlayerAdviceEvidence } from './advice-types.js';
import type { LeagueConnection } from './domain-types.js';
import { optimizeLineup, slotPosition, starterSlots } from './advice-math.js';
import { freeAgents } from './roster-moves.js';
import { isInactiveFootballStatus } from './player-availability.js';

export interface WeekAheadHole {
  slot: string;
  /** Your players for this spot who are hurt or on a bye. */
  unavailable: { id: string; name: string; reason: string }[];
  /** Best free agents for the spot by next week's projection. */
  pickups: { id: string; name: string; position: string; projected: number }[];
}

/**
 * Starting spots nobody healthy on the roster can fill in the given week. A spot whose only
 * candidates lack an estimate is unknown, not empty, so it is left out.
 */
export function weekAheadHoles(
  league: LeagueConnection,
  teamId: string,
  evidence: PlayerAdviceEvidence[],
): WeekAheadHole[] {
  const byId = new Map(evidence.map((p) => [p.id, p]));
  const mine = (league.teams.find((t) => t.id === teamId)?.roster ?? []).flatMap(
    (p) => byId.get(p.id) ?? [],
  );
  const sits = (p: PlayerAdviceEvidence) =>
    isInactiveFootballStatus(p.status) || p.weeklyGameStatus === 'bye';
  const healthy = mine.filter((p) => !sits(p));
  // Zero stands in for a missing estimate: this asks who can fill a spot, not who is best.
  const lineup = optimizeLineup(
    healthy.map((p) => ({ ...p, projectedPoints: p.projectedPoints ?? 0 })),
    league.settings.roster_positions,
  );
  const slots = new Map(
    starterSlots(league.settings.roster_positions).slots.map((s) => [s.label, s.positions]),
  );
  const available = freeAgents(league, evidence);
  return [...new Set(lineup.missingSlots)].map((slot) => {
    const positions = slots.get(slot) ?? [];
    const fits = (p: PlayerAdviceEvidence) => positions.includes(slotPosition(p.position));
    return {
      slot,
      unavailable: mine
        .filter((p) => fits(p) && sits(p))
        .slice(0, 6)
        .map((p) => ({
          id: p.id,
          name: p.name,
          reason: isInactiveFootballStatus(p.status) ? p.status! : 'Bye',
        })),
      pickups: available
        .filter(fits)
        .sort((a, b) => b.projectedPoints! - a.projectedPoints!)
        .slice(0, 3)
        .map((p) => ({
          id: p.id,
          name: p.name,
          position: p.position,
          projected: p.projectedPoints!,
        })),
    };
  });
}
