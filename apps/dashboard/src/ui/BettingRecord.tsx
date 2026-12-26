import { record, type PredictionPerformance } from '@sidekick/core';
import { validPerformance } from './AdvicePerformance';
import { useApi } from './hooks/useApi';
import { formatNumber } from './number-format';
import './props.css';

type Tally = { wins: number; losses: number };
type PropRecord = { record: { overall: Tally; bySide: { over: Tally; under: Tally } } };
const isTally = (x: unknown) =>
  record(x) && typeof x.wins === 'number' && typeof x.losses === 'number';
const isPropRecord = (x: unknown): x is PropRecord =>
  record(x) &&
  record(x.record) &&
  isTally(x.record.overall) &&
  record(x.record.bySide) &&
  isTally(x.record.bySide.over) &&
  isTally(x.record.bySide.under);

/**
 * The game model against the sportsbook, weighted by graded forecasts. AI forecasts are left out:
 * they only exist when someone asks for advice.
 */
export function gameBetRecord(groups: PredictionPerformance['groups']) {
  const rows = groups.filter(
    (g) =>
      g.kind === 'bet' &&
      !g.method.startsWith('ai:') &&
      g.samples > 0 &&
      g.brier !== undefined &&
      g.baselineBrier !== undefined,
  );
  const samples = rows.reduce((n, g) => n + g.samples, 0);
  if (!samples) return undefined;
  const average = (read: (g: (typeof rows)[number]) => number) =>
    rows.reduce((sum, g) => sum + read(g) * g.samples, 0) / samples;
  return {
    samples,
    model: average((g) => g.brier!),
    sportsbook: average((g) => g.baselineBrier!),
  };
}

const percent = (t: Tally) =>
  t.wins + t.losses ? ` (${Math.round((100 * t.wins) / (t.wins + t.losses))}%)` : '';

/** How the app's betting numbers have held up, in two sentences. Reads saved results only. */
export function BettingRecord() {
  const { data: performance } = useApi('/api/advice/performance', validPerformance);
  const { data: props } = useApi('/api/props/record', isPropRecord, { timeoutMs: 60_000 });
  if (!performance && !props) return null;
  const games = performance && gameBetRecord(performance.groups);
  const all = props?.record.overall;
  const sides = props?.record.bySide;
  return (
    <section className="betting-record" aria-labelledby="betting-record-title">
      <h3 id="betting-record-title">Betting record</h3>
      {performance && (
        <p>
          <strong>Winners, spreads and totals:</strong>{' '}
          {games
            ? `${games.samples} graded. Our chances missed by ${formatNumber(games.model, 3)}, the sportsbook’s by ${formatNumber(games.sportsbook, 3)} (lower is better). ${
                games.model < games.sportsbook
                  ? 'Ahead so far, though a gap this small can be luck.'
                  : 'The sportsbook’s own price has been the better guide.'
              }`
            : 'nothing graded yet.'}
        </p>
      )}
      {all && sides && (
        <p>
          <strong>Player prop leans:</strong>{' '}
          {all.wins + all.losses
            ? `${all.wins}–${all.losses}${percent(all)} overall: unders ${sides.under.wins}–${sides.under.losses}${percent(sides.under)}, overs ${sides.over.wins}–${sides.over.losses}${percent(sides.over)}. At −110 you need 52.4%.`
            : 'nothing graded yet.'}
        </p>
      )}
    </section>
  );
}
