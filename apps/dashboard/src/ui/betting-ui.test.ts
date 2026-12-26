import { expect, it } from 'vitest';
import type { AdviceOptions, PredictionPerformance } from '@sidekick/core';
import { gamesByWeek } from './BetFields';
import { gameBetRecord } from './BettingRecord';
import { weekRanges } from './PropsBoard';

it('shortens the weeks a record covers', () => {
  expect(weekRanges([7, 9, 10, 11, 12])).toBe('7, 9–12');
  expect(weekRanges([3])).toBe('3');
});

it('lists games by week in kickoff order', () => {
  const game = (id: string, week: number, kickoffAt: string) => ({ id, week, kickoffAt });
  const games = [
    game('late', 16, '2026-12-28T01:20:00Z'),
    game('next', 17, '2027-01-03T18:00:00Z'),
    game('early', 16, '2026-12-26T21:30:00Z'),
  ] as AdviceOptions['games'];
  expect(gamesByWeek(games).map(([week, list]) => [week, list.map((g) => g.id)])).toEqual([
    [16, ['early', 'late']],
    [17, ['next']],
  ]);
});

it('compares the game model with the sportsbook by graded forecasts, without AI forecasts', () => {
  const group = (method: string, samples: number, brier: number, baselineBrier: number) => ({
    kind: 'bet' as const,
    method,
    samples,
    brier,
    baselineBrier,
    calibration: [],
  });
  const groups = [
    group('market-context-v3', 30, 0.24, 0.22),
    group('health-weather-total-v4', 10, 0.2, 0.22),
    group('ai:model', 5, 0.5, 0.2),
  ] as PredictionPerformance['groups'];
  const result = gameBetRecord(groups)!;
  expect(result.samples).toBe(40);
  expect(result.model).toBeCloseTo(0.23);
  expect(result.sportsbook).toBeCloseTo(0.22);
  expect(gameBetRecord([])).toBeUndefined();
});
