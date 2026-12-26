import { record, type WeekAheadHole } from '@sidekick/core';
import { useApi } from './hooks/useApi';
import { PlayerName } from './PlayerCard';
import { lineupSlotName } from './lineup-slot';
import { points } from './weekly-briefing';

type WeekAhead = { week?: number; finalWeek?: boolean; holes: WeekAheadHole[] };
const named = (x: unknown) => record(x) && typeof x.id === 'string' && typeof x.name === 'string';
const isWeekAhead = (x: unknown): x is WeekAhead =>
  record(x) &&
  (x.week === undefined || Number.isInteger(x.week)) &&
  Array.isArray(x.holes) &&
  x.holes.length <= 12 &&
  x.holes.every(
    (hole) =>
      record(hole) &&
      typeof hole.slot === 'string' &&
      Array.isArray(hole.unavailable) &&
      hole.unavailable.every((p) => named(p) && typeof p.reason === 'string') &&
      Array.isArray(hole.pickups) &&
      hole.pickups.every((p) => named(p) && Number.isFinite(p.projected)),
  );

/** Warns about starting spots next week that nobody healthy on the roster can fill. */
export function WeekAheadCard({
  leagueId,
  teamId,
  revision,
}: {
  leagueId: string;
  teamId: string;
  revision?: string | undefined;
}) {
  // An extra look ahead: on failure Home simply leaves it out.
  const { data } = useApi(
    `/api/advice/week-ahead?${new URLSearchParams({ league: leagueId, team: teamId })}`,
    isWeekAhead,
    { timeoutMs: 60_000, revision: Date.parse(revision ?? '') || 0 },
  );
  if (!data?.week || !data.holes.length) return null;
  return (
    <section className="week-ahead" aria-labelledby="week-ahead-title">
      <h3 id="week-ahead-title">
        Plan for week {data.week}
        {data.finalWeek ? ', your last week' : ''}
      </h3>
      <ul>
        {data.holes.map((hole) => (
          <li key={hole.slot}>
            <strong>No healthy {lineupSlotName(hole.slot).toLowerCase()}.</strong>{' '}
            {hole.unavailable.length > 0 && (
              <>
                {hole.unavailable.map((p, index) => (
                  <span key={p.id}>
                    {index > 0 ? ', ' : ''}
                    <PlayerName id={p.id} name={p.name} /> ({p.reason})
                  </span>
                ))}
                .{' '}
              </>
            )}
            {hole.pickups.length > 0 && (
              <>
                Best available:{' '}
                {hole.pickups.map((p, index) => (
                  <span key={p.id}>
                    {index > 0 ? ', ' : ''}
                    <PlayerName id={p.id} name={p.name} /> ({points(p.projected)})
                  </span>
                ))}
                .
              </>
            )}
          </li>
        ))}
      </ul>
      <small>Projected for week {data.week}, from the latest injury designations.</small>
    </section>
  );
}
