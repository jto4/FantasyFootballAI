export type WeeklyBriefing = {
  week: number;
  coverage: { known: number; total: number; alreadyPlayed: number };
  lineup: {
    complete: boolean;
    points?: number;
    /** The part of `points` from earlier weeks of a multi-week round. */
    earlierPoints?: number;
    comparedWeek?: number;
    changes: {
      slot: string;
      start: { id: string; name: string; points: number };
      bench?: { id: string; name: string; points?: number };
    }[];
  };
  availability: {
    id: string;
    name: string;
    status: string;
    basis: 'dated-report' | 'this-week-report' | 'roster';
    validUntil?: string;
  }[];
  waivers: { id: string; name: string; position: string; gain: number }[];
  notes: string[];
  /** The saved roster is this many weeks old (two or more), so no swaps or pickups are suggested. */
  rosterWeeksBehind?: number;
  matchup?: {
    week: number;
    /** Set when the round spans several NFL weeks, such as a two-week playoff. */
    roundWeeks?: number[];
    you: MatchupSide;
    opponent: MatchupSide;
    winProbability?: number;
    ifFixed?: { projected: number; winProbability: number };
  };
};

export type MatchupSide = {
  teamId: string;
  name: string;
  points?: number;
  /** `started`: the game has begun, so the player's points are already in the score. */
  starters: {
    id: string;
    name: string;
    position: string;
    estimate?: number;
    /** Chance he plays, when listed Questionable; team totals count estimate × playChance. */
    playChance?: number;
    /** Listed Out or inactive before his game: counted as zero, with no estimate. */
    out?: true;
    /** 10th–90th percentile of past results around estimates like this one. */
    range?: { low: number; high: number };
    started?: boolean;
  }[];
  projected?: number;
};

const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
const text = (x: unknown, max = 200): x is string => typeof x === 'string' && x.length <= max;
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const person = (x: unknown) => record(x) && text(x.id, 160) && text(x.name);

function isMatchupSide(x: unknown): x is MatchupSide {
  return (
    record(x) &&
    text(x.teamId, 256) &&
    text(x.name, 500) &&
    (x.points === undefined || finite(x.points)) &&
    (x.earlierPoints === undefined || finite(x.earlierPoints)) &&
    (x.projected === undefined || finite(x.projected)) &&
    Array.isArray(x.starters) &&
    x.starters.length <= 30 &&
    x.starters.every(
      (p) =>
        person(p) &&
        text((p as { position?: unknown }).position, 10) &&
        ((p as { estimate?: unknown }).estimate === undefined ||
          finite((p as { estimate?: unknown }).estimate)) &&
        ((p as { range?: unknown }).range === undefined ||
          (record((p as { range?: unknown }).range) &&
            finite((p as { range: Record<string, unknown> }).range.low) &&
            finite((p as { range: Record<string, unknown> }).range.high))),
    )
  );
}

/** Validates the API's deterministic weekly briefing before it is rendered on Home. */
export function isWeeklyBriefing(value: unknown): value is WeeklyBriefing {
  if (!record(value) || !record(value.coverage) || !record(value.lineup)) return false;
  const { coverage, lineup } = value;
  return (
    Number.isInteger(value.week) &&
    Number(value.week) >= 1 &&
    Number(value.week) <= 22 &&
    ['known', 'total', 'alreadyPlayed'].every((k) => Number.isInteger(coverage[k])) &&
    typeof lineup.complete === 'boolean' &&
    (lineup.points === undefined || finite(lineup.points)) &&
    Array.isArray(lineup.changes) &&
    lineup.changes.length <= 20 &&
    lineup.changes.every(
      (c) =>
        record(c) &&
        text(c.slot, 40) &&
        person(c.start) &&
        finite((c.start as { points?: unknown }).points) &&
        (c.bench === undefined || person(c.bench)),
    ) &&
    Array.isArray(value.availability) &&
    value.availability.length <= 20 &&
    value.availability.every(
      (a) =>
        person(a) &&
        text((a as { status?: unknown }).status) &&
        ['dated-report', 'this-week-report', 'roster'].includes(String(a.basis)),
    ) &&
    Array.isArray(value.waivers) &&
    value.waivers.length <= 10 &&
    value.waivers.every((w) => person(w) && text(w.position, 10) && finite(w.gain)) &&
    Array.isArray(value.notes) &&
    value.notes.length <= 10 &&
    value.notes.every((n) => text(n, 400)) &&
    (value.rosterWeeksBehind === undefined ||
      (Number.isInteger(value.rosterWeeksBehind) && Number(value.rosterWeeksBehind) >= 2)) &&
    (value.matchup === undefined ||
      (record(value.matchup) &&
        Number.isInteger(value.matchup.week) &&
        (value.matchup.roundWeeks === undefined ||
          (Array.isArray(value.matchup.roundWeeks) &&
            value.matchup.roundWeeks.every(Number.isInteger))) &&
        isMatchupSide(value.matchup.you) &&
        isMatchupSide(value.matchup.opponent) &&
        (value.matchup.winProbability === undefined ||
          (finite(value.matchup.winProbability) &&
            value.matchup.winProbability >= 0 &&
            value.matchup.winProbability <= 1))))
  );
}

export const points = (value: number) => value.toFixed(1);

type LineupChange = WeeklyBriefing['lineup']['changes'][number];
export const swapGain = (change: LineupChange) => change.start.points - (change.bench?.points ?? 0);

/**
 * Whether the suggested swaps together gain less than a point. In weeks 2–16 of 2026 the player
 * projected that little ahead outscored the other only 52–54% of the time, so it is not advice.
 * A benched player with no estimate (Out, on bye) counts as zero, so replacing him never is one.
 */
export function isTossUp(changes: LineupChange[]) {
  return changes.length > 0 && changes.reduce((sum, change) => sum + swapGain(change), 0) < 1;
}

/** A round over several weeks is not settled until its last one, so its win chance is a lead. */
export function roundText(week: number, roundWeeks: number[] | undefined) {
  const last = roundWeeks?.at(-1);
  const first = roundWeeks?.[0];
  return {
    title: first !== undefined && last !== undefined ? `WEEKS ${first}–${last}` : `WEEK ${week}`,
    chance:
      last !== undefined && week < last ? `chance you lead after week ${week}` : 'chance you win',
    ...(first !== undefined && last !== undefined
      ? {
          note:
            week < last
              ? `This round covers weeks ${first}–${last}. The projection stops at week ${week}; scores add up until week ${last} ends.`
              : `This round covers weeks ${first}–${last}. Scores include the earlier week${roundWeeks!.length > 2 ? 's' : ''}.`,
        }
      : {}),
  };
}
