import { expect, it } from 'vitest';
import {
  weeklyGameWithheldWarning,
  type LeagueConnection,
  type PlayerAdviceEvidence,
} from '@sidekick/core';
import {
  benchReplacement,
  lineupChanges,
  newsMentions,
  plannedReplacement,
  projectedTeamTotal,
  rosterWeeksBehind,
  satOut,
} from './weekly-lineup.js';

const player = (
  id: string,
  position: string,
  projectedPoints?: number,
  extra: Partial<PlayerAdviceEvidence> = {},
) =>
  ({
    id,
    name: `Player ${id}`,
    position,
    ...(projectedPoints !== undefined ? { projectedPoints } : {}),
    warnings: [],
    metrics: [],
    ...extra,
  }) as unknown as PlayerAdviceEvidence;

it('suggests the best available bench player at the same position', () => {
  const evidence = [
    player('wr1', 'WR', 14),
    player('wr2', 'WR', 11),
    player('wr3', 'WR', 9),
    player('wr4', 'WR', 12, { status: 'Out' }),
    player('wr5', 'WR', 13, { warnings: [weeklyGameWithheldWarning] }),
    player('wr6', 'WR', 10, { status: 'Doubtful' }),
    player('rb1', 'RB', 20),
    player('wr7', 'WR'),
  ];
  const byId = new Map(evidence.map((p) => [p.id, p]));
  const roster = evidence.map((p) => ({ id: p.id, name: p.name }));
  const starters = [{ id: 'wr1' }, { id: 'wr2' }, { id: 'rb1' }];
  expect(benchReplacement('wr1', starters, byId, roster)).toEqual({
    id: 'wr3',
    name: 'Player wr3',
    estimate: 9,
  });
  expect(benchReplacement('wr1', starters, byId, roster, new Set(['wr3']))).toBeUndefined();
  expect(benchReplacement('rb1', starters, byId, roster)).toBeUndefined();
});

it('trusts the optimizer’s swap only when it is unambiguous', () => {
  const byId = new Map(
    [
      player('wr1', 'WR', 3),
      player('te1', 'TE', 9),
      player('rb9', 'RB', 8),
      player('wr9', 'WR', 7),
    ].map((p) => [p.id, p]),
  );
  const change = (startId: string, benchId: string, points: number) => ({
    slot: 'FLEX 7',
    start: { id: startId, name: `Player ${startId}`, points },
    bench: { id: benchId, name: `Player ${benchId}` },
  });
  // A single change is a direct swap, even across positions (flex).
  expect(plannedReplacement([change('rb9', 'wr1', 8)], 'wr1', byId)?.id).toBe('rb9');
  // With several changes, an index-paired cross-position swap is not trusted...
  expect(
    plannedReplacement([change('rb9', 'wr1', 8), change('wr9', 'te1', 7)], 'wr1', byId),
  ).toBeUndefined();
  // ...but a same-position one is.
  expect(
    plannedReplacement([change('wr9', 'wr1', 7), change('rb9', 'te1', 8)], 'wr1', byId)?.id,
  ).toBe('wr9');
});

it('calls a starter Out only when he is missing from the box score and listed as not playing', () => {
  expect(satOut({ position: 'WR', status: 'Out', inBoxScore: false })).toBe(true);
  expect(satOut({ position: 'RB', status: 'Doubtful', inBoxScore: false })).toBe(true);
  expect(satOut({ position: 'WR', status: 'Injured Reserve', inBoxScore: false })).toBe(true);
  // No stats yet, but nothing says he is out.
  expect(satOut({ position: 'WR', status: 'Questionable', inBoxScore: false })).toBe(false);
  expect(satOut({ position: 'WR', inBoxScore: false })).toBe(false);
  // Listed Out but he played after all.
  expect(satOut({ position: 'WR', status: 'Out', inBoxScore: true })).toBe(false);
  expect(satOut({ position: 'DST', status: 'Out', inBoxScore: false })).toBe(false);
});

it('finds headlines that name the player in full, newest first', () => {
  const item = (title: string, publishedAt: string, summary?: string) => ({
    title,
    source: 'ESPN',
    url: `https://example.com/${encodeURIComponent(title)}`,
    publishedAt,
    ...(summary ? { summary } : {}),
  });
  const found = newsMentions(
    [
      item('Jordan Mason limited in practice', '2026-10-23T10:00:00Z'),
      item('Mason who?', '2026-10-24T10:00:00Z'),
      item('Vikings notes', '2026-10-25T10:00:00Z', 'Jordan Mason expected to play.'),
    ],
    'Jordan Mason',
  );
  expect(found.map((f) => f.title)).toEqual(['Vikings notes', 'Jordan Mason limited in practice']);
  // Suffixes are ignored; one-word names match nothing.
  expect(
    newsMentions([item('Travis Etienne returns', '2026-10-25T10:00:00Z')], 'Travis Etienne Jr.'),
  ).toHaveLength(1);
  expect(newsMentions([item('Kicker news', '2026-10-25T10:00:00Z')], 'Kicker')).toEqual([]);
});

it('counts a starter listed Out as zero instead of hiding the team total', () => {
  const starters = [{ estimate: 15 }, { estimate: 10, playChance: 0.5 }, { out: true as const }];
  expect(projectedTeamTotal(starters, undefined)).toBe(20);
  // A starter with no estimate and no Out listing still makes the total unknown.
  expect(projectedTeamTotal([...starters, {}], undefined)).toBeUndefined();
  // Once games start, the score so far is added; without it the total is unknown.
  expect(projectedTeamTotal([{ started: true }, { estimate: 8 }, { out: true }], 21.5)).toBe(29.5);
  expect(projectedTeamTotal([{ started: true }, { estimate: 8 }], undefined)).toBeUndefined();
  expect(projectedTeamTotal([], 0)).toBeUndefined();
});

it('pairs each swap with the player who can share its slot, and stays quiet with no starters', () => {
  const byId = new Map(
    [player('dst-in', 'DST', 10), player('dst-out', 'DST', 5), player('wr-out', 'WR', 0)].map(
      (p) => [p.id, p],
    ),
  );
  const input = {
    league: { settings: { roster_positions: ['WR', 'DST'] } } as unknown as LeagueConnection,
    optimal: {
      complete: true,
      assignments: [
        { slot: 'DST 2', playerId: 'dst-in', points: 10 },
        { slot: 'WR 1', playerId: 'wr-keep', points: 9 },
      ],
      missingSlots: [],
      warnings: [],
    },
    byId,
    roster: [],
    name: (id: string) => id,
  };
  const changes = lineupChanges({ ...input, starters: new Set(['wr-keep', 'wr-out', 'dst-out']) });
  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({
    start: { id: 'dst-in' },
    bench: { id: 'dst-out', points: 5 },
  });
  expect(lineupChanges({ ...input, starters: new Set() })).toEqual([]);
});

it('stops advising from a roster two or more weeks old', () => {
  expect(rosterWeeksBehind(16, 10)).toBe(6);
  expect(rosterWeeksBehind(12, 10)).toBe(2);
  // One week behind is normal until the league is refreshed.
  expect(rosterWeeksBehind(11, 10)).toBeUndefined();
  expect(rosterWeeksBehind(10, 10)).toBeUndefined();
});
