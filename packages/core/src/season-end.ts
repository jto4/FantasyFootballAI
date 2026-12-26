import type { LeagueConnection, PlayoffGame } from './domain-types.js';
import { median, type WeekSummary } from './league-insights.js';
import { boundedSettingInteger } from './league-status.js';

/** Last NFL week the fantasy league plays, when the platform lists its schedule. */
export function seasonFinalWeek(league: Pick<LeagueConnection, 'settings'>): number | undefined {
  return boundedSettingInteger(league.settings.seasonFinalWeek);
}

/** League weeks left, this one included. Unknown schedules are taken to end in week 17. */
export function seasonWeeksLeft(league: Pick<LeagueConnection, 'settings'>, week: number): number {
  return Math.max(1, (seasonFinalWeek(league) ?? 17) - week + 1);
}

/** The trade deadline, once it has passed; undefined while trades are open or it is unknown. */
export function passedTradeDeadline(
  league: Pick<LeagueConnection, 'settings'>,
  now: number,
): string | undefined {
  const deadline = league.settings.tradeDeadline;
  if (typeof deadline !== 'string') return undefined;
  const time = Date.parse(deadline);
  return Number.isFinite(time) && time < now ? deadline : undefined;
}

export type PlayoffRound = { weeks: number[]; name: string; games: PlayoffGame[] };

/** Playoff rounds in order, championship bracket first within each. */
export function playoffRounds(league: Pick<LeagueConnection, 'playoffGames'>): PlayoffRound[] {
  const byStart = new Map<number, PlayoffGame[]>();
  for (const game of league.playoffGames ?? [])
    byStart.set(game.weeks[0]!, [...(byStart.get(game.weeks[0]!) ?? []), game]);
  const order = { winners: 0, 'winners-consolation': 1, 'losers-consolation': 2 };
  return [...byStart.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, games]) => {
      const contenders = games
        .filter((g) => g.bracket === 'winners')
        .reduce((sum, g) => sum + g.teams.length, 0);
      return {
        weeks: games[0]!.weeks,
        name:
          contenders === 2
            ? 'Championship'
            : contenders === 4
              ? 'Semifinals'
              : contenders > 4
                ? 'First round'
                : 'Playoffs',
        games: [...games].sort((a, b) => order[a.bracket] - order[b.bracket]),
      };
    });
}

/** Every team's points in finished playoff weeks, byes included. */
export function playoffWeekScores(
  league: Pick<LeagueConnection, 'playoffGames' | 'settings'>,
): { week: number; scores: { teamId: string; points: number; opponentPoints?: number }[] }[] {
  const current = boundedSettingInteger(league.settings.currentWeek);
  const complete = league.settings.seasonComplete === true;
  const byWeek = new Map<number, { teamId: string; points: number; opponentPoints?: number }[]>();
  for (const game of league.playoffGames ?? [])
    for (const [index, side] of game.teams.entries())
      for (const { week, points } of side.weekly) {
        if (!complete && (current === undefined || week >= current)) continue;
        const against = game.teams[1 - index]?.weekly.find((w) => w.week === week)?.points;
        byWeek.set(week, [
          ...(byWeek.get(week) ?? []),
          {
            teamId: side.teamId,
            points,
            ...(against !== undefined ? { opponentPoints: against } : {}),
          },
        ]);
      }
  return [...byWeek.entries()]
    .sort(([a], [b]) => a - b)
    .map(([week, scores]) => ({ week, scores }));
}

export type ChartWeek = { week: number; points: number; opponentPoints?: number };

/** Finished playoff weeks in the same shape the weekly scoring chart uses. */
export function playoffChartWeeks(
  league: Pick<LeagueConnection, 'playoffGames' | 'settings'>,
  teamId: string,
): { weeks: WeekSummary[]; team: ChartWeek[] } {
  const played = playoffWeekScores(league);
  return {
    weeks: played.map(({ week, scores }) => {
      const values = scores.map((s) => s.points);
      return { week, median: median(values), low: Math.min(...values), high: Math.max(...values) };
    }),
    team: played.flatMap(({ week, scores }) => {
      const mine = scores.find((s) => s.teamId === teamId);
      return mine
        ? [
            {
              week,
              points: mine.points,
              ...(mine.opponentPoints !== undefined ? { opponentPoints: mine.opponentPoints } : {}),
            },
          ]
        : [];
    }),
  };
}

/** The bracket a team's playoff game is in, for the week given. */
export function playoffBracketName(
  league: Pick<LeagueConnection, 'playoffGames'>,
  teamId: string,
  week: number,
): string | undefined {
  const game = league.playoffGames?.find(
    (g) => g.weeks.includes(week) && g.teams.some((t) => t.teamId === teamId),
  );
  return game && (game.bracket === 'winners' ? 'Championship bracket' : 'Consolation bracket');
}
