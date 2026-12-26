/** Estimates closer than this are a toss-up: in weeks 2–16 of 2026 the higher one won 52–54%. */
export const tossUpPoints = 1;

/** A status worth showing beside a name; undefined for healthy players. */
export function notableStatus(status: string | undefined): string | undefined {
  const text = status?.trim();
  return text && !/^(active|normal|healthy|na)$/i.test(text) ? text : undefined;
}

/** Recorded reserve/inactive flags cannot establish eligibility for a lineup.
 * Unknown or questionable status stays separate from verified availability. Doubtful counts as
 * out: none of the 129 skill players listed Doubtful from 2024 to week 15 of 2026 took a snap. */
export function isInactiveFootballStatus(status: string | undefined): boolean {
  return /^(out|doubtful|inactive|injured reserve|ir|suspended|pup|nfi|did not report|dnr)$/i.test(
    status?.trim() ?? '',
  );
}
