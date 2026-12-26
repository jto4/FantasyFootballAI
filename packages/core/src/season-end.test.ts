import { expect, it } from 'vitest';
import type { PlayerAdviceEvidence } from './advice-types.js';
import { weeklyGameWithheldWarning } from './advice-warnings.js';
import type { LeagueConnection, PlayoffGame } from './domain-types.js';
import { rankWaivers, seasonOverIds } from './roster-moves.js';
import {
  passedTradeDeadline,
  playoffBracketName,
  playoffChartWeeks,
  playoffRounds,
  seasonWeeksLeft,
} from './season-end.js';
import { faabBid, pickupWeeksLeft } from './waiver-bid.js';
import { weekAheadHoles } from './week-ahead.js';

const player = (
  id: string,
  position: string,
  points?: number,
  extra: Partial<PlayerAdviceEvidence> = {},
): PlayerAdviceEvidence => ({
  id,
  name: id,
  position,
  ...(points !== undefined ? { projectedPoints: points } : {}),
  projectionSourceIds: [],
  metrics: [],
  historicalPoints: [],
  warnings: [],
  ...extra,
});
const league = (roster: { id: string; rosterPosition?: string }[], more = {}): LeagueConnection =>
  ({
    id: 'l',
    platform: 'espn',
    displayName: 'Fictional',
    settings: {
      roster_positions: ['RB', 'WR', 'TE', 'BENCH', 'IR'],
      regularSeasonWeeks: 11,
      seasonFinalWeek: 17,
      currentWeek: 16,
    },
    teams: [
      { id: 'me', name: 'Me', roster: roster.map((p) => ({ ...p, name: p.id })) },
      { id: 'them', name: 'Them', roster: [] },
    ],
    ...more,
  }) as unknown as LeagueConnection;

const game = (
  weeks: number[],
  bracket: PlayoffGame['bracket'],
  sides: [string, number[]][],
  winnerId?: string,
): PlayoffGame => ({
  weeks,
  bracket,
  teams: sides.map(([teamId, scores]) => ({
    teamId,
    weekly: scores.map((points, index) => ({ week: weeks[index]!, points })),
  })),
  ...(winnerId ? { winnerId } : {}),
});

it('bids more per point as the weeks left to spend run out', () => {
  const l = league([]);
  expect(pickupWeeksLeft(l, 8)).toBe(3);
  expect(pickupWeeksLeft(l, 16)).toBe(2);
  expect(seasonWeeksLeft(l, 16)).toBe(2);
  expect(seasonWeeksLeft({ settings: {} }, 18)).toBe(1);
  const midseason = faabBid({ gain: 2, weeksLeft: 2, remaining: 200, seasonWeeks: 10 })!;
  const lastTwo = faabBid({ gain: 2, weeksLeft: 2, remaining: 200, seasonWeeks: 2 })!;
  expect(midseason).toEqual({ low: 6, high: 10 });
  expect(lastTwo).toEqual({ low: 18, high: 30 });
});

it('knows when the trade deadline has passed', () => {
  const settings = { tradeDeadline: '2026-11-25T17:00:00.000Z' };
  expect(passedTradeDeadline({ settings }, Date.parse('2026-12-26'))).toBe(settings.tradeDeadline);
  expect(passedTradeDeadline({ settings }, Date.parse('2026-11-01'))).toBeUndefined();
  expect(passedTradeDeadline({ settings: {} }, Date.now())).toBeUndefined();
});

it('drops a player whose season is over before a healthy bench player', () => {
  const evidence = [
    player('rb', 'RB', 5),
    player('wr', 'WR', 10),
    player('te', 'TE', 8),
    player('bench', 'RB', 4),
    player('hurt', 'WR', undefined, { status: 'Injured Reserve' }),
    player('stashed', 'WR', undefined, { status: 'Injured Reserve' }),
    player('played', 'WR', undefined, {
      status: 'Injured Reserve',
      warnings: [weeklyGameWithheldWarning],
    }),
    player('free', 'RB', 9),
  ];
  const l = league([
    { id: 'rb' },
    { id: 'wr' },
    { id: 'te' },
    { id: 'bench', rosterPosition: 'BENCH' },
    { id: 'hurt', rosterPosition: 'BENCH' },
    { id: 'stashed', rosterPosition: 'IR' },
    { id: 'played', rosterPosition: 'BENCH' },
  ]);
  const over = seasonOverIds(l, 'me', 16, evidence, true);
  // The IR slot frees no roster spot, and a player whose game has begun is locked.
  expect([...over]).toEqual(['hurt']);
  expect(rankWaivers(l, 'me', evidence, 15, over).candidates[0]).toMatchObject({
    playerId: 'free',
    drop: { playerId: 'hurt', netGain: 4 },
  });
  expect(rankWaivers(l, 'me', evidence).candidates[0]?.drop?.playerId).toBe('bench');
  // Earlier in the year he may return, and keeper leagues keep his value.
  expect(seasonOverIds(l, 'me', 10, evidence, true).size).toBe(0);
  expect(seasonOverIds(l, 'me', 16, evidence, false).size).toBe(0);
});

it('finds next week’s starting spots nobody healthy can fill', () => {
  const l = league([{ id: 'rb' }, { id: 'wr' }, { id: 'te1' }, { id: 'te2' }]);
  const evidence = [
    player('rb', 'RB'),
    player('wr', 'WR', 10),
    player('te1', 'TE', undefined, { status: 'Injured Reserve' }),
    player('te2', 'TE', undefined, { weeklyGameStatus: 'bye' }),
    player('fa1', 'TE', 6),
    player('fa2', 'TE', 8),
    player('fa3', 'WR', 12),
  ];
  // The healthy back without an estimate still fills his spot.
  expect(weekAheadHoles(l, 'me', evidence)).toEqual([
    {
      slot: 'TE',
      unavailable: [
        { id: 'te1', name: 'te1', reason: 'Injured Reserve' },
        { id: 'te2', name: 'te2', reason: 'Bye' },
      ],
      pickups: [
        { id: 'fa2', name: 'fa2', position: 'TE', projected: 8 },
        { id: 'fa1', name: 'fa1', position: 'TE', projected: 6 },
      ],
    },
  ]);
});

it('orders playoff rounds and charts only finished weeks', () => {
  const l = league([], {
    playoffGames: [
      game([16, 17], 'losers-consolation', [
        ['me', [8]],
        ['x', [16]],
      ]),
      game([16, 17], 'winners', [
        ['a', [35]],
        ['b', [39]],
      ]),
      game(
        [14, 15],
        'winners',
        [
          ['a', [150, 127]],
          ['c', [88, 92]],
        ],
        'a',
      ),
      game([14, 15], 'winners', [
        ['b', [143, 118]],
        ['d', [120, 97]],
      ]),
      game([14, 15], 'losers-consolation', [['me', [108, 66]]]),
    ],
  });
  const rounds = playoffRounds(l);
  expect(rounds.map((r) => [r.name, r.games.length])).toEqual([
    ['Semifinals', 3],
    ['Championship', 2],
  ]);
  expect(rounds[1]!.games[0]!.bracket).toBe('winners');
  const chart = playoffChartWeeks(l, 'me');
  expect(chart.weeks.map((w) => w.week)).toEqual([14, 15]);
  expect(chart.weeks[0]).toEqual({ week: 14, median: 120, low: 88, high: 150 });
  expect(chart.team[0]).toEqual({ week: 14, points: 108 });
  expect(playoffBracketName(l, 'me', 16)).toBe('Consolation bracket');
  expect(playoffBracketName(l, 'a', 16)).toBe('Championship bracket');
  expect(playoffBracketName(l, 'zzz', 16)).toBeUndefined();
});
