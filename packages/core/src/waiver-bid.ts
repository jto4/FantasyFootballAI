import type { LeagueConnection } from './domain-types.js';
import { seasonWeeksLeft } from './season-end.js';

/**
 * Weeks a pickup keeps helping: the regular season left after this week or, once the playoffs
 * have begun, every league week left with this one included.
 */
export function pickupWeeksLeft(league: Pick<LeagueConnection, 'settings'>, week: number) {
  const s = league.settings;
  const last =
    typeof s.regularSeasonWeeks === 'number'
      ? s.regularSeasonWeeks
      : typeof s.playoff_week_start === 'number'
        ? s.playoff_week_start - 1
        : typeof s.playoffStartWeek === 'number'
          ? s.playoffStartWeek - 1
          : 14;
  if (week > last) return seasonWeeksLeft(league, week);
  return Math.max(0, Math.min(18, last - week));
}

/** Weeks of saving below which each point is worth a larger share of the remaining budget. */
const budgetHorizon = 6;

/**
 * Share of the remaining budget worth paying per point added. Money has no value once the league
 * ends, so the usual 1% grows as the weeks left to spend it shrink.
 */
export function bidShare(seasonWeeks: number) {
  return Math.max(1, budgetHorizon / Math.max(1, seasonWeeks)) / 100;
}

/**
 * A FAAB bid range for a pickup, as a rule of thumb rather than a fitted model (there is no
 * bidding history to fit on): the points he adds while he helps, at `bidShare` of the remaining
 * budget per point, kept between 1 and 50% of what is left.
 */
export function faabBid(input: {
  gain: number;
  weeksLeft: number;
  remaining: number;
  /** League weeks left, this one included; omitted means plenty. */
  seasonWeeks?: number;
}) {
  if (!(input.remaining > 0) || !(input.gain > 0)) return undefined;
  const points = input.gain * Math.max(1, input.weeksLeft);
  const share = Math.min(
    0.5,
    Math.max(0.01, points * bidShare(input.seasonWeeks ?? budgetHorizon)),
  );
  const low = Math.max(1, Math.floor(input.remaining * share * 0.75));
  const high = Math.max(low, Math.ceil(input.remaining * Math.min(0.5, share * 1.25)));
  return { low: Math.min(low, input.remaining), high: Math.min(high, input.remaining) };
}
