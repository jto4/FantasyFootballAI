import { isLeagueConnection } from '@sidekick/core';
import { describe, expect, it } from 'vitest';
import { normalizeEspnLeague } from './platforms/espn.js';
import { espnSnapshotWeeklyProjections } from './espn-snapshot-projections.js';
const at = '2026-10-16T00:30:00Z';
function snapshot() {
  return {
    id: 123,
    seasonId: 2026,
    status: { currentMatchupPeriod: 4, currentScoringPeriod: 6 },
    settings: {
      name: 'Custom scoring',
      scoringSettings: {
        scoringItems: [
          { statId: 53, points: 0.5 },
          { statId: 42, points: 0.1 },
          { statId: 99, points: 0, pointsOverrides: { 16: 2 } },
        ],
      },
    },
    teams: [
      {
        id: 1,
        name: 'Team',
        roster: {
          entries: [
            {
              playerId: 10,
              lineupSlotId: 4,
              playerPoolEntry: {
                player: {
                  id: 10,
                  fullName: 'Example Receiver',
                  injuryStatus: 'INJURY_RESERVE',
                  defaultPositionId: 3,
                  proTeamId: 26,
                  stats: [
                    {
                      seasonId: 2026,
                      scoringPeriodId: 6,
                      statSourceId: 1,
                      statSplitTypeId: 1,
                      stats: { 53: 4, 42: 50 },
                      appliedStats: { 53: 2, 42: 5 },
                      appliedTotal: 7,
                    },
                  ],
                },
              },
            },
            {
              playerId: 20,
              lineupSlotId: 16,
              playerPoolEntry: {
                player: {
                  id: 20,
                  fullName: 'Seattle D/ST',
                  defaultPositionId: 16,
                  proTeamId: 26,
                  stats: [
                    {
                      seasonId: 2026,
                      scoringPeriodId: 6,
                      statSourceId: 1,
                      statSplitTypeId: 1,
                      stats: { 99: 3 },
                      appliedStats: { 99: 6 },
                      appliedTotal: 6,
                    },
                  ],
                },
              },
            },
          ],
        },
      },
    ],
    schedule: [
      {
        matchupPeriodId: 4,
        home: { teamId: 1, totalPoints: 0 },
        away: { teamId: 2, totalPoints: 0 },
      },
    ],
  };
}
it('uses exact league position overrides, current scoring week and recorded starter/team identities', () => {
  const raw = snapshot(),
    league = normalizeEspnLeague(raw, '123', 2026, raw),
    rows = espnSnapshotWeeklyProjections(raw, league, at);
  expect(rows.map((r) => r.projectedPoints)).toEqual([7, 6]);
  expect(rows.every((r) => r.week === 6 && r.scoringMatched)).toBe(true);
  expect(league.settings.currentWeek).toBe(6);
  expect(league.matchups?.[0]?.week).toBe(6);
  expect(league.matchups?.[0]?.teams[0]?.starters).toEqual(['10', '20']);
  expect(league.teams[0]?.roster?.[0]?.nflTeam).toBe('SEA');
  expect(league.teams[0]?.roster?.[0]?.status).toBe('Injured Reserve');
});
it('rejects actual stats, duplicate forecasts, wrong periods/identities and inconsistent arithmetic', () => {
  for (const mutate of [
    (r: ReturnType<typeof snapshot>) => {
      r.teams[0]!.roster.entries[0]!.playerPoolEntry.player.stats[0]!.statSourceId = 0;
    },
    (r: ReturnType<typeof snapshot>) => {
      r.teams[0]!.roster.entries[0]!.playerPoolEntry.player.stats[0]!.scoringPeriodId = 5;
    },
    (r: ReturnType<typeof snapshot>) => {
      r.teams[0]!.roster.entries[0]!.playerPoolEntry.player.stats[0]!.appliedTotal = 8;
    },
    (r: ReturnType<typeof snapshot>) => {
      const row = r.teams[0]!.roster.entries[0]!.playerPoolEntry.player.stats[0]!;
      row.stats = { 53: -4, 42: 0 };
      row.appliedStats = { 53: -2, 42: 0 };
      row.appliedTotal = -2;
    },
    (r: ReturnType<typeof snapshot>) => {
      const rows = r.teams[0]!.roster.entries[0]!.playerPoolEntry.player.stats;
      Object.assign(rows, { [rows.length]: structuredClone(rows[0]) });
    },
  ]) {
    const raw = snapshot();
    mutate(raw);
    const l = normalizeEspnLeague(raw, '123', 2026, raw);
    expect(espnSnapshotWeeklyProjections(raw, l, at).some((p) => p.playerId === '10')).toBe(false);
  }
  const raw = snapshot(),
    l = normalizeEspnLeague(raw, '123', 2026, raw);
  expect(espnSnapshotWeeklyProjections({ ...raw, id: 456 }, l, at)).toEqual([]);
});
describe('a two-week playoff round', () => {
  // ESPN's real shape: no currentScoringPeriod, and matchup round 14 covers NFL weeks 16 and 17.
  const playoff = (week: number, byWeek: Record<string, number> | undefined) => {
    const raw = snapshot();
    return {
      ...raw,
      scoringPeriodId: week,
      status: { currentMatchupPeriod: 14, latestScoringPeriod: week },
      settings: {
        ...raw.settings,
        scheduleSettings: { matchupPeriodCount: 11, matchupPeriods: { '14': [16, 17] } },
      },
      schedule: [
        {
          matchupPeriodId: 14,
          home: { teamId: 1, totalPointsLive: 999, pointsByScoringPeriod: byWeek },
          away: { teamId: 2, totalPointsLive: 999, pointsByScoringPeriod: { '16': 80, '17': 5 } },
        },
      ],
    };
  };
  const league = (raw: unknown) => normalizeEspnLeague(raw, '123', 2026, raw);

  it('uses the NFL week, not the round number, and keeps the weeks apart', () => {
    const first = league(playoff(16, { '16': 35.1 }));
    expect(first.settings.currentWeek).toBe(16);
    expect(first.matchups?.[0]).toMatchObject({ week: 16, roundWeeks: [16, 17] });
    expect(first.matchups?.[0]?.teams[0]).toMatchObject({ teamId: '1', points: 35.1 });
    expect(first.matchups?.[0]?.teams[0]).not.toHaveProperty('earlierPoints');
    const second = league(playoff(17, { '16': 100, '17': 12 }));
    expect(second.matchups?.[0]?.teams).toMatchObject([
      { points: 12, earlierPoints: 100 },
      { points: 5, earlierPoints: 80 },
    ]);
    expect(isLeagueConnection(second)).toBe(true);
  });

  it('shows no matchup when the first week’s score is missing', () => {
    expect(league(playoff(17, undefined)).matchups).toBeUndefined();
  });

  it('reads the bracket, byes, last week, seeds and trade deadline', () => {
    const raw = playoff(16, { '16': 35.1 });
    const parsed = league({
      ...raw,
      teams: raw.teams.map((team, index) => ({ ...team, playoffSeed: index + 1 })),
      settings: { ...raw.settings, tradeSettings: { deadlineDate: 1795626000000 } },
      schedule: [
        { ...raw.schedule[0], playoffTierType: 'WINNERS_BRACKET', winner: 'UNDECIDED' },
        {
          matchupPeriodId: 14,
          playoffTierType: 'LOSERS_CONSOLATION_LADDER',
          winner: 'HOME',
          home: { teamId: 2, pointsByScoringPeriod: { '16': 9 } },
        },
        { matchupPeriodId: 14, playoffTierType: 'NONE', home: { teamId: 1 }, away: { teamId: 2 } },
      ],
    });
    expect(parsed.settings).toMatchObject({
      seasonFinalWeek: 17,
      tradeDeadline: '2026-11-25T17:00:00.000Z',
    });
    expect(parsed.teams.map((team) => team.playoffSeed)).toEqual(
      parsed.teams.map((_, index) => index + 1),
    );
    expect(parsed.playoffGames).toEqual([
      {
        weeks: [16, 17],
        bracket: 'winners',
        teams: [
          { teamId: '1', weekly: [{ week: 16, points: 35.1 }] },
          {
            teamId: '2',
            weekly: [
              { week: 16, points: 80 },
              { week: 17, points: 5 },
            ],
          },
        ],
      },
      {
        weeks: [16, 17],
        bracket: 'losers-consolation',
        teams: [{ teamId: '2', weekly: [{ week: 16, points: 9 }] }],
        winnerId: '2',
      },
    ]);
    expect(isLeagueConnection(parsed)).toBe(true);
    expect(
      isLeagueConnection({ ...parsed, playoffGames: [{ weeks: [], bracket: 'x', teams: [] }] }),
    ).toBe(false);
  });
});
