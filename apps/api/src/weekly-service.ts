import {
  tossUpPoints,
  buildFantasyAdvicePlan,
  buildPlayerEvidence,
  nflTeamKey,
  isUpcomingFootballGame,
  playerNameKey,
  isInactiveFootballStatus,
  weeklyGameWithheldWarning,
  type AdviceResult,
  type LeagueConnection,
  type PlayerAdviceEvidence,
  capturePredictionRecords,
  liveMatchup,
  footballPosition,
  scoreHistoricalGame,
  type PlayerGameStats,
  boundedSettingInteger,
  leagueFormat,
  passedTradeDeadline,
  rankWaivers,
  seasonFinalWeek,
  seasonOverIds,
  weekAheadHoles,
  findTrades,
  defaultNotificationPreferences,
  hasProjectionChanges,
  type FootballGame,
  type UserPreferences,
  fantasyOutcomeSpread,
  matchupVarianceScale,
  matchupWinProbability,
  projectionRange,
  expectedPoints,
  sharesStarterSlot,
} from '@sidekick/core';
import type { LiveBoxScore, NFLInjuryReportRow } from '@sidekick/integrations';
import { adviceInjuryEvidence } from '@sidekick/integrations';
import { projectionSourceId } from './projections.js';

import type { AdviceDependencies, AdviceLoader } from './advice-service.js';
import type { AppState } from './store-types.js';
import { appendPredictionRecords } from './prediction-ledger.js';
import { lineupStrategy, projectionUsage } from './projection-usage.js';
import {
  benchReplacement,
  lineupChanges,
  newsMentions,
  plannedReplacement,
  rosterWeeksBehind,
  satOut,
  shownPlayChance,
  weeklyMatchup,
} from './weekly-lineup.js';

type NotificationPreferences = NonNullable<UserPreferences['notifications']>;

export interface LineupAlerts {
  leagueId: string;
  teamId: string;
  leagueName: string;
  week: number;
  alerts: {
    playerId: string;
    name: string;
    /** `inactive`: listed Out on the game-day report after the team's earlier designation. */
    reason: 'out' | 'inactive' | 'doubtful' | 'bye';
    status?: string;
    kickoffAt?: string;
    /** The lineup optimizer's swap, or the best same-position bench player yet to play. */
    replacement?: { id: string; name: string; estimate: number };
  }[];
  /** Earliest upcoming kickoff among this week's starters. */
  nextKickoffAt?: string;
  /** The owner's notification choices, applied by the desktop notifier. */
  notifications: NotificationPreferences;
  /** Earliest upcoming kickoff among watched players, so the notifier knows when to check. */
  nextWatchKickoffAt?: string;
  /** Watched players ruled out before their game. */
  watchlist?: { playerId: string; name: string; status: string; kickoffAt: string }[];
  /** Pre-kickoff look at the matchup, for the optional game-day summary notification. */
  gameDaySummary?: {
    kickoffAt: string;
    projected: number;
    opponentProjected?: number;
    opponentName?: string;
    winProbability?: number;
  };
  /** Present for imported leagues, which cannot refresh on their own. */
  snapshot?: { importedAt?: string; stale: boolean };
}
export interface WeeklyBriefing {
  leagueId: string;
  teamId: string;
  week: number;
  asOf: string;
  coverage: { known: number; total: number; alreadyPlayed: number };
  lineup: {
    complete: boolean;
    points?: number;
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
  /** Set when the saved roster is two or more weeks old; swaps and pickups are then left out. */
  rosterWeeksBehind?: number;
  matchup?: {
    week: number;
    /** Set when the round spans several NFL weeks; the win chance is then for the lead so far. */
    roundWeeks?: number[];
    you: MatchupSide;
    opponent: MatchupSide;
    /** Chance you outscore the opponent, before any starter's game begins (see Live after). */
    winProbability?: number;
    /** The same matchup with the suggested lineup changes made, before kickoff. */
    ifFixed?: { projected: number; winProbability: number };
  };
}

export interface MatchupSide {
  teamId: string;
  name: string;
  /** Platform-recorded score for the round so far; may be live during games. */
  points?: number;
  /** The part of `points` from earlier weeks of a multi-week round. */
  earlierPoints?: number;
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
  /** Sum of starter estimates, only when every starter has one for this week. */
  projected?: number;
}

/**
 * Deterministic weekly features for one team: the Home briefing, starter alerts, Waiver day, trade
 * ideas and the live matchup. No AI calls; every number comes from loaded data and projections.
 */
export function createWeeklyService(
  deps: AdviceDependencies,
  shared: { now: () => number; load: AdviceLoader },
) {
  const { now, load } = shared;
  const usageFor = projectionUsage(deps);
  async function briefing(leagueId: string, teamId: string): Promise<WeeklyBriefing> {
    return (await briefingWithEvidence(leagueId, teamId)).summary;
  }
  /**
   * Home, starter alerts and Live all start from the same weekly computation (~0.7 s of
   * projections). It is shared for two minutes, and rebuilt sooner when the league, imported
   * projections or settings change. Public data refreshes land within that window at most.
   */
  const recent = new Map<
    string,
    { key: string; until: number; value: ReturnType<typeof computeBriefing> }
  >();
  function briefingWithEvidence(leagueId: string, teamId: string) {
    const read = <T>(fn: (state: Readonly<AppState>) => T) =>
      deps.store.peek ? deps.store.peek(fn) : fn(deps.store.snapshot());
    const key = read((state) => {
      const league = state.leagues.find((row) => row.id === leagueId);
      return JSON.stringify([
        league?.lastSyncedAt,
        league?.snapshotImportedAt,
        league?.matchups?.length,
        state.playerProjections.filter((row) => row.leagueId === leagueId).length,
        state.settings.sectionRevisions,
      ]);
    });
    const slot = `${leagueId}\u0000${teamId}`;
    const hit = recent.get(slot);
    if (hit && hit.key === key && hit.until > now()) return hit.value;
    const value = computeBriefing(leagueId, teamId);
    const entry = { key, until: now() + 120_000, value };
    recent.set(slot, entry);
    // Expire at the next kickoff when that comes sooner than two minutes.
    void value
      .then((result) => {
        if (result.nextKickoff !== undefined)
          entry.until = Math.min(entry.until, result.nextKickoff);
      })
      .catch(() => undefined);
    // Failures are not shared; the next request tries again.
    value.catch(() => {
      if (recent.get(slot)?.value === value) recent.delete(slot);
    });
    while (recent.size > 20) recent.delete(recent.keys().next().value!);
    return value;
  }
  /**
   * The week to show and its data: the league's week, or the next one with games still to come
   * once the league's week has finished. Injury reports update each player's status.
   */
  async function loadCurrentWeek(leagueId: string) {
    const probe = await load({ mode: 'lineup', leagueId });
    const asOf = new Date(now()).toISOString();
    const upcoming = probe.data.games
      .filter((game) => game.season === probe.season && isUpcomingFootballGame(game, asOf))
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    const leagueWeek = probe.week;
    const week = upcoming && upcoming.week > leagueWeek ? upcoming.week : leagueWeek;
    const loaded = week === leagueWeek ? probe : await load({ mode: 'lineup', leagueId, week });
    const injury = await deps.injuries.get(loaded.season).catch(() => undefined);
    const injuryEvidence = new Map(
      loaded.players.map((player) => {
        const evidence = adviceInjuryEvidence(
          player,
          injury,
          loaded.season,
          week,
          asOf,
          loaded.data.games,
        );
        if (evidence.status) player.status = evidence.status;
        return [player.id, evidence] as const;
      }),
    );
    return { asOf, leagueWeek, week, loaded, league: loaded.league!, injuryEvidence };
  }
  /** Player evidence with the owner's preferences and this league's imported projections. */
  async function weekEvidence(
    loaded: Awaited<ReturnType<AdviceLoader>>,
    league: LeagueConnection,
    week: number,
    asOf: string,
    scope: 'week' | 'remaining-season',
  ) {
    return buildPlayerEvidence({
      usage: await usageFor(loaded.season, loaded.data.games),
      propLines: deps.propLines,
      preferences: deps.store.settingsSnapshot().preferences,
      league,
      players: loaded.players,
      projections: deps.store
        .snapshot()
        .playerProjections.filter((row) => row.leagueId === league.id)
        .map((row) => ({ ...row, sourceId: projectionSourceId(row) })),
      data: loaded.data,
      season: loaded.season,
      week,
      scope,
      ...(scope === 'remaining-season' ? { throughWeek: seasonFinalWeek(league) ?? 18 } : {}),
      asOf,
    });
  }
  async function computeBriefing(leagueId: string, teamId: string) {
    const leagueRow = deps.store.snapshot().leagues.find((row) => row.id === leagueId);
    if (!leagueRow?.teams.some((team) => team.id === teamId))
      throw new Error('That team is not in the connected league.');
    const { asOf, leagueWeek, week, loaded, league, injuryEvidence } =
      await loadCurrentWeek(leagueId);
    const evidence = await weekEvidence(loaded, league, week, asOf, 'week');
    const byId = new Map(evidence.map((player) => [player.id, player]));
    const plan = (mode: 'lineup' | 'waivers') => {
      try {
        return buildFantasyAdvicePlan(
          league,
          { mode, teamId, week, season: loaded.season },
          evidence,
          asOf,
          lineupStrategy(deps.store.settingsSnapshot().preferences),
        );
      } catch {
        return undefined;
      }
    };
    const lineupPlan = plan('lineup');
    const waiverPlan = plan('waivers');
    const roster = league.teams.find((team) => team.id === teamId)?.roster ?? [];
    const recordedWeeks = (league.matchups ?? [])
      .filter(
        (m) => m.week <= week && m.teams.some((t) => t.teamId === teamId && t.starters?.length),
      )
      .map((m) => m.week);
    const startersWeek = recordedWeeks.length ? Math.max(...recordedWeeks) : undefined;
    const starters = new Set(
      (league.matchups ?? [])
        .filter((m) => m.week === startersWeek)
        .flatMap((m) =>
          m.teams.filter((t) => t.teamId === teamId).flatMap((t) => t.starters ?? []),
        ),
    );
    const name = (id: string) => byId.get(id)?.name ?? roster.find((p) => p.id === id)?.name ?? id;
    const optimal = lineupPlan?.lineup;
    const behind = rosterWeeksBehind(week, leagueWeek);
    const changes = behind ? [] : lineupChanges({ league, optimal, starters, byId, roster, name });
    const considered = roster.filter((p) => !isInactiveFootballStatus(byId.get(p.id)?.status));
    const known = considered.filter((p) => byId.get(p.id)?.projectedPoints !== undefined).length;
    const played = considered.filter((p) =>
      byId.get(p.id)?.warnings.includes(weeklyGameWithheldWarning),
    ).length;
    const availability = roster
      .map((p) => ({
        player: p,
        evidence: injuryEvidence.get(p.id),
        status: byId.get(p.id)?.status,
      }))
      .filter(({ status }) => status && !/^(active|normal|healthy)$/i.test(status))
      .slice(0, 8)
      .map(({ player, evidence, status }) => ({
        id: player.id,
        name: player.name,
        // A this-week report without a designation supersedes an older roster flag, but not an
        // Out flag: that already keeps the player out of the lineup math.
        status:
          evidence?.coverage === 'week-window' &&
          !evidence.status &&
          !isInactiveFootballStatus(status)
            ? 'No game designation'
            : status!,
        basis:
          evidence?.coverage === 'current'
            ? ('dated-report' as const)
            : evidence?.coverage === 'week-window'
              ? ('this-week-report' as const)
              : ('roster' as const),
        ...(evidence?.validUntil ? { validUntil: evidence.validUntil } : {}),
      }));
    const waivers = ((!behind && waiverPlan?.candidates) || [])
      .filter((candidate) => (candidate.value ?? 0) >= tossUpPoints)
      .slice(0, 3)
      .map((candidate) => ({
        id: candidate.playerId,
        name: name(candidate.playerId),
        position: byId.get(candidate.playerId)?.position ?? '',
        gain: candidate.value!,
      }));
    await recordWeeklyProjections(league, loaded, evidence, roster, week, asOf).catch(
      () => undefined,
    );
    const notes: string[] = [];
    if (week !== leagueWeek)
      notes.push(
        `League data is from week ${leagueWeek}; the NFL is on week ${week}. Update the league to see this week’s roster moves.`,
      );
    if (!behind && startersWeek !== undefined && startersWeek !== week)
      notes.push(`Compared with your week ${startersWeek} starters.`);
    if (!known && played && played === considered.length)
      notes.push(`Every week ${week} game on your roster has started; Live has the scores.`);
    else if (!known && considered.length)
      notes.push(
        league.connectionMode === 'snapshot'
          ? `No week ${week} point estimates yet. Import an updated ESPN page so Sidekick knows this week’s roster, or connect ESPN access for automatic refresh.`
          : `No week ${week} point estimates yet. Refresh the league or import projections to compare starters.`,
      );
    else if (!optimal?.complete)
      notes.push('Some starting spots have no estimate yet, so the lineup suggestion is partial.');
    const matchup = weeklyMatchup({ league, teamId, week, leagueWeek, byId, optimal, changes });
    const summary: WeeklyBriefing = {
      leagueId,
      teamId,
      week,
      asOf,
      ...(matchup ? { matchup } : {}),
      coverage: { known, total: considered.length, alreadyPlayed: played },
      lineup: {
        complete: optimal?.complete === true,
        ...(optimal?.points !== undefined ? { points: optimal.points } : {}),
        changes,
        ...(startersWeek !== undefined ? { comparedWeek: startersWeek } : {}),
      },
      availability,
      waivers,
      notes,
      ...(behind ? { rosterWeeksBehind: behind } : {}),
    };
    // A kickoff changes who is locked in, so a shared result must not outlive the next one.
    const kickoffs = loaded.data.games
      .filter((game) => game.season === loaded.season && game.week === week && game.kickoffAt)
      .map((game) => Date.parse(game.kickoffAt!))
      .filter((time) => Number.isFinite(time) && time > Date.parse(asOf));
    const nextKickoff = kickoffs.length ? Math.min(...kickoffs) : undefined;
    return { summary, byId, roster, nextKickoff };
  }
  /**
   * Records this week's projection for every player on the selected roster so the accuracy
   * scorecard fills without saved advice. With imported projections, the app's own projection is
   * recorded alongside them for comparison. Ids are stable per league/week/source/player, so
   * repeated briefings add nothing, and only players whose game has not started are recorded.
   */
  async function recordWeeklyProjections(
    league: LeagueConnection,
    loaded: Awaited<ReturnType<typeof load>>,
    evidence: PlayerAdviceEvidence[],
    roster: { id: string }[],
    week: number,
    asOf: string,
  ) {
    const mine = new Set(roster.map((p) => p.id));
    // Records measure the app's projections, so the owner's nudges and switched-off model
    // adjustments are left out of them (the briefing itself still uses them).
    const recorded = hasProjectionChanges(deps.store.settingsSnapshot().preferences, league.id)
      ? buildPlayerEvidence({
          usage: await usageFor(loaded.season, loaded.data.games),
          propLines: deps.propLines,
          league,
          players: loaded.players.filter((p) => mine.has(p.id)),
          projections: deps.store
            .snapshot()
            .playerProjections.filter((row) => row.leagueId === league.id)
            .map((row) => ({ ...row, sourceId: projectionSourceId(row) })),
          data: loaded.data,
          season: loaded.season,
          week,
          scope: 'week',
          asOf,
        })
      : evidence.filter((p) => mine.has(p.id));
    const sets: { tag: string; players: PlayerAdviceEvidence[] }[] = [
      { tag: 'league', players: recorded },
    ];
    // Only players whose league projection came from an import need a separate model record.
    const imported = new Set(
      evidence.filter((p) => mine.has(p.id) && p.projectionMethod === 'imported').map((p) => p.id),
    );
    if (imported.size)
      sets.push({
        tag: 'model',
        players: buildPlayerEvidence({
          usage: await usageFor(loaded.season, loaded.data.games),
          propLines: deps.propLines,
          league,
          players: loaded.players.filter((p) => imported.has(p.id)),
          projections: [],
          data: loaded.data,
          season: loaded.season,
          week,
          scope: 'week',
          asOf,
        }),
      });
    const records = sets.flatMap(({ tag, players }) =>
      capturePredictionRecords(
        {
          id: `weekly-${league.id}-${loaded.season}-${week}-${tag}`.slice(0, 160),
          request: { mode: 'lineup', leagueId: league.id },
          season: loaded.season,
          week,
          players,
        } as unknown as AdviceResult,
        loaded.data,
        league,
        loaded.players,
        asOf,
      ),
    );
    const existing = deps.store.peek
      ? deps.store.peek((state) => new Set((state.predictionRecords ?? []).map((r) => r.id)))
      : new Set((deps.store.snapshot().predictionRecords ?? []).map((r) => r.id));
    const fresh = records.filter((r) => !existing.has(r.id));
    if (!fresh.length) return;
    await deps.store.update((state) => {
      appendPredictionRecords(state, fresh);
    });
  }
  /**
   * Game-day problems with this week's starters (Out/Doubtful/inactive or on bye) and whether an
   * imported league is out of date. Deterministic and AI-free; the desktop shell polls it to
   * decide on notifications.
   */
  async function alerts(leagueId: string, teamId: string): Promise<LineupAlerts> {
    const { summary, byId, roster } = await briefingWithEvidence(leagueId, teamId);
    const leagueRow = deps.store.snapshot().leagues.find((row) => row.id === leagueId)!;
    const loaded = await load({ mode: 'lineup', leagueId, week: summary.week });
    // An old roster's starters are not this week's; the out-of-date notice covers it instead.
    const starters = summary.rosterWeeksBehind ? [] : (summary.matchup?.you.starters ?? []);
    const statusById = new Map(summary.availability.map((row) => [row.id, row.status]));
    const asOf = now();
    const weekGames = loaded.data.games.filter(
      (game) => game.season === loaded.season && game.week === summary.week,
    );
    const rows: LineupAlerts['alerts'] = [];
    const kickoffs: number[] = [];
    const ruledOutToday = new Set<string>();
    const gameLists = new Map<string, Promise<NFLInjuryReportRow[]>>();
    const gameDayStatus = async (game: FootballGame, name: string, team: string) => {
      if (!deps.gameDayInjuries) return undefined;
      if (!gameLists.has(game.id))
        gameLists.set(
          game.id,
          deps.gameDayInjuries.get(game).catch(() => []),
        );
      const key = playerNameKey(name);
      return (await gameLists.get(game.id)!).find(
        (row) => nflTeamKey(row.team) === team && playerNameKey(row.fullName) === key,
      )?.reportStatus;
    };
    for (const starter of starters) {
      const player = loaded.players.find((row) => row.id === starter.id);
      const team = player?.nflTeam ? nflTeamKey(player.nflTeam) : undefined;
      const game = team
        ? weekGames.find((g) => nflTeamKey(g.home) === team || nflTeamKey(g.away) === team)
        : undefined;
      const kickoff = game?.kickoffAt ? Date.parse(game.kickoffAt) : undefined;
      if (kickoff !== undefined && kickoff > asOf) kickoffs.push(kickoff);
      // The roster flag counts when it is Out, even if the display shows the week's report.
      const flagged = byId.get(starter.id)?.status;
      const status = isInactiveFootballStatus(flagged) ? flagged : statusById.get(starter.id);
      // Inactives are announced about 90 minutes before kickoff; ESPN's game page lists them as
      // Out. Checked only inside the three hours before this player's game.
      const gameDay =
        game && kickoff !== undefined && kickoff > asOf && kickoff - asOf <= 3 * 3_600_000
          ? await gameDayStatus(game, starter.name, team!)
          : undefined;
      // A team with no game this week is on bye; an unknown team is not guessed.
      const reason =
        team && weekGames.length && !game
          ? ('bye' as const)
          : gameDay === 'Out' && (!isInactiveFootballStatus(status) || /^doubtful$/i.test(status!))
            ? ('inactive' as const)
            : /^doubtful$/i.test(status ?? '')
              ? ('doubtful' as const)
              : isInactiveFootballStatus(status)
                ? ('out' as const)
                : gameDay === 'Doubtful'
                  ? ('doubtful' as const)
                  : undefined;
      if (!reason) continue;
      if (kickoff !== undefined && kickoff <= asOf) continue;
      const replacement =
        plannedReplacement(summary.lineup.changes, starter.id, byId) ??
        benchReplacement(starter.id, starters, byId, roster, ruledOutToday);
      rows.push({
        playerId: starter.id,
        name: starter.name,
        reason,
        ...(status ? { status } : {}),
        ...(game?.kickoffAt ? { kickoffAt: game.kickoffAt } : {}),
        ...(replacement ? { replacement } : {}),
      });
      if (reason === 'inactive' || reason === 'out') ruledOutToday.add(starter.id);
    }
    const settings = deps.store.settingsSnapshot();
    const staleAfterMs = (settings.leagueStaleAfterHours ?? 24) * 3_600_000;
    const importedAt = leagueRow.snapshotImportedAt;
    // Watched players (rostered or not) who are ruled out before their game.
    const watched: NonNullable<LineupAlerts['watchlist']> = [];
    const watchKickoffs: number[] = [];
    for (const item of (settings.preferences?.watchlist ?? []).filter(
      (w) => w.leagueId === leagueId,
    )) {
      const player = loaded.players.find((row) => row.id === item.playerId);
      const team = player?.nflTeam ? nflTeamKey(player.nflTeam) : undefined;
      const game = team
        ? weekGames.find((g) => nflTeamKey(g.home) === team || nflTeamKey(g.away) === team)
        : undefined;
      const kickoff = game?.kickoffAt ? Date.parse(game.kickoffAt) : undefined;
      if (!player || kickoff === undefined || kickoff <= asOf) continue;
      watchKickoffs.push(kickoff);
      const gameDay =
        kickoff - asOf <= 3 * 3_600_000
          ? await gameDayStatus(game!, player.name, team!)
          : undefined;
      const status = gameDay === 'Out' ? 'Inactive' : player.status;
      if (isInactiveFootballStatus(status) || gameDay === 'Out')
        watched.push({
          playerId: player.id,
          name: player.name,
          status: status ?? 'Out',
          kickoffAt: game!.kickoffAt!,
        });
    }
    // One look ahead before the first starter kicks off, while nothing is settled yet.
    const matchup = summary.matchup;
    const gameDaySummary =
      matchup && kickoffs.length && matchup.you.projected !== undefined
        ? {
            kickoffAt: new Date(Math.min(...kickoffs)).toISOString(),
            projected: matchup.you.projected,
            ...(matchup.opponent.projected !== undefined
              ? {
                  opponentProjected: matchup.opponent.projected,
                  opponentName: matchup.opponent.name,
                }
              : {}),
            ...(matchup.winProbability !== undefined
              ? { winProbability: matchup.winProbability }
              : {}),
          }
        : undefined;
    return {
      leagueId,
      teamId,
      leagueName: leagueRow.displayName,
      week: summary.week,
      alerts: rows,
      notifications: { ...defaultNotificationPreferences, ...settings.preferences?.notifications },
      ...(watched.length ? { watchlist: watched } : {}),
      ...(watchKickoffs.length
        ? { nextWatchKickoffAt: new Date(Math.min(...watchKickoffs)).toISOString() }
        : {}),
      ...(gameDaySummary ? { gameDaySummary } : {}),
      ...(kickoffs.length ? { nextKickoffAt: new Date(Math.min(...kickoffs)).toISOString() } : {}),
      ...(leagueRow.connectionMode === 'snapshot'
        ? {
            snapshot: {
              ...(importedAt ? { importedAt } : {}),
              stale: !importedAt || asOf - Date.parse(importedAt) > staleAfterMs,
            },
          }
        : {}),
    };
  }
  /** Evidence for every player in the league pool, for this week or the rest of the season. */
  async function poolEvidence(leagueId: string, scope: 'week' | 'remaining-season') {
    const { asOf, week, leagueWeek, loaded, league } = await loadCurrentWeek(leagueId);
    const evidence = await weekEvidence(loaded, league, week, asOf, scope);
    const staleWarnings = rosterWeeksBehind(week, leagueWeek)
      ? [
          `These rosters are from week ${leagueWeek} and the NFL is on week ${week}. Update the league first: players listed here may already be on a team.`,
        ]
      : [];
    return { league, week, season: loaded.season, evidence, staleWarnings };
  }
  function requireTeam(leagueId: string, teamId: string) {
    const league = deps.store.snapshot().leagues.find((row) => row.id === leagueId);
    if (!league?.teams.some((team) => team.id === teamId))
      throw new Error('That team is not in the connected league.');
  }
  /** Deterministic waiver ranking for this week; no AI call. */
  async function waiverDay(leagueId: string, teamId: string) {
    requireTeam(leagueId, teamId);
    const { league, week, evidence, staleWarnings } = await poolEvidence(leagueId, 'week');
    const redraft = leagueFormat(league, deps.store.settingsSnapshot().preferences) === 'redraft';
    const ranked = rankWaivers(
      league,
      teamId,
      evidence,
      undefined,
      seasonOverIds(league, teamId, week, evidence, redraft),
    );
    return {
      leagueId,
      teamId,
      week,
      ...ranked,
      warnings: [...staleWarnings, ...ranked.warnings],
    };
  }
  /**
   * Starting spots next week that nobody healthy on the roster can fill, with the best free
   * agents for each. This week's injury designations carry over until the next report.
   */
  async function weekAhead(leagueId: string, teamId: string) {
    requireTeam(leagueId, teamId);
    const current = await loadCurrentWeek(leagueId);
    const next = current.week + 1;
    const finalWeek = seasonFinalWeek(current.league) ?? 17;
    if (next > finalWeek || rosterWeeksBehind(current.week, current.leagueWeek))
      return { leagueId, teamId, holes: [] };
    const loaded = await load({ mode: 'lineup', leagueId, week: next });
    const statuses = new Map(current.loaded.players.map((p) => [p.id, p.status]));
    for (const player of loaded.players) {
      const status = statuses.get(player.id);
      if (status) player.status = status;
    }
    const league = loaded.league!;
    const evidence = await weekEvidence(loaded, league, next, current.asOf, 'week');
    return {
      leagueId,
      teamId,
      week: next,
      finalWeek: next === finalWeek,
      holes: weekAheadHoles(league, teamId, evidence),
    };
  }
  /** Deterministic one-for-one trade ideas over the rest of the season; no AI call. */
  async function tradeIdeas(leagueId: string, teamId: string) {
    requireTeam(leagueId, teamId);
    const saved = deps.store.snapshot().leagues.find((row) => row.id === leagueId)!;
    const throughWeek = seasonFinalWeek(saved) ?? 18;
    if (passedTradeDeadline(saved, now()))
      return {
        leagueId,
        teamId,
        fromWeek: Math.min(throughWeek, boundedSettingInteger(saved.settings.currentWeek) ?? 1),
        throughWeek,
        ideas: [],
        warnings: ['Your league’s trade deadline has passed, so no trades are suggested.'],
      };
    const { league, week, evidence, staleWarnings } = await poolEvidence(
      leagueId,
      'remaining-season',
    );
    const ideas = findTrades(league, teamId, evidence);
    const estimated = evidence.filter((p) => p.projectedPoints !== undefined).length;
    return {
      leagueId,
      teamId,
      fromWeek: week,
      throughWeek,
      ideas,
      warnings: [
        ...staleWarnings,
        ...(!estimated
          ? ['No rest-of-season estimates are available yet, so trades cannot be compared.']
          : ideas.length
            ? []
            : [
                'No one-for-one trade improves both teams’ best lineups right now. Everyone’s holding their guys like family heirlooms.',
              ]),
      ],
    };
  }
  /**
   * Your matchup during games: platform points, each starter's NFL game state from the public
   * scoreboard, a projected final and a rough win chance. Deterministic; no AI call.
   */
  async function live(leagueId: string, teamId: string) {
    const summary = await briefing(leagueId, teamId);
    const leagueRow = deps.store.snapshot().leagues.find((row) => row.id === leagueId)!;
    const base = {
      leagueId,
      teamId,
      leagueName: leagueRow.displayName,
      week: summary.week,
      imported: leagueRow.connectionMode === 'snapshot',
      ...(leagueRow.lastSyncedAt ? { updatedAt: leagueRow.lastSyncedAt } : {}),
      ...(leagueRow.snapshotImportedAt ? { importedAt: leagueRow.snapshotImportedAt } : {}),
    };
    if (!summary.matchup) return { ...base, matchup: undefined, gamesAvailable: false };
    const loaded = await load({ mode: 'lineup', leagueId, week: summary.week });
    const team = (id: string) => loaded.players.find((p) => p.id === id)?.nflTeam;
    const board = await deps.scoreboard?.current().catch(() => undefined);
    // Game states only apply when the scoreboard shows the same NFL week as the matchup.
    const sameWeek = board?.week === summary.week;
    // A score from an earlier week (old league data) must not read as this week's score.
    const currentScores = summary.matchup.week === summary.week;
    const boxes = new Map<string, LiveBoxScore | undefined>();
    if (sameWeek && deps.boxScores) {
      const started = board!.games.filter((g) => g.state !== 'pre');
      await Promise.all(
        started.map(async (g) =>
          boxes.set(g.espnId, await deps.boxScores!.get(g.espnId).catch(() => undefined)),
        ),
      );
    }
    const boxFor = (nflTeam?: string) => {
      const key = nflTeam ? nflTeamKey(nflTeam) : undefined;
      const game = key ? board?.games.find((g) => g.home === key || g.away === key) : undefined;
      return game && game.state !== 'pre' ? boxes.get(game.espnId) : undefined;
    };
    /** Box-score points under this league's rules, or undefined when they can't be computed. */
    const livePoints = (player: { id: string; position?: string; nflTeam?: string }) => {
      const box = boxFor(player.nflTeam);
      if (!box || !player.nflTeam) return undefined;
      const position = footballPosition(player.position);
      let line: Pick<
        PlayerGameStats,
        'stats' | 'madeFieldGoalDistances' | 'blockedFieldGoalDistances'
      >;
      if (position === 'DST') {
        const stats = box.defenses[nflTeamKey(player.nflTeam)];
        if (!stats) return undefined;
        line = { stats };
      } else {
        const espnId =
          leagueRow.platform === 'espn'
            ? player.id
            : loaded.players.find((p) => p.id === player.id)?.espnId;
        if (!espnId) return undefined;
        const found = box.players[espnId];
        // No box-score line once the game is under way means no stats recorded yet.
        if (!found) return 0;
        line = found;
      }
      const scored = scoreHistoricalGame(leagueRow, {
        playerId: player.id,
        name: '',
        position,
        team: nflTeamKey(player.nflTeam),
        opponent: '',
        gameId: box.espnId,
        season: loaded.season,
        week: summary.week,
        seasonType: 'REG',
        ...line,
      });
      return scored.points === undefined ? undefined : Math.round(scored.points * 100) / 100;
    };
    /**
     * A starter with no box-score line in a game under way whose status says he is not playing
     * (Out, inactive, reserve). A listed player with no stats yet keeps his "0" instead.
     */
    const sitsOut = (player: { id: string; position?: string; nflTeam?: string }) => {
      const box = boxFor(player.nflTeam);
      if (!box) return false;
      const espnId =
        leagueRow.platform === 'espn'
          ? player.id
          : loaded.players.find((p) => p.id === player.id)?.espnId;
      if (!espnId) return false;
      return satOut({
        position: player.position,
        status: loaded.players.find((p) => p.id === player.id)?.status,
        inBoxScore: Boolean(box.players[espnId]),
      });
    };
    // Imported snapshots froze the platform score before kickoff, so box scores replace it.
    const sideInput = (side: MatchupSide) => ({
      teamId: side.teamId,
      name: side.name,
      ...(currentScores && side.points !== undefined && !base.imported
        ? { points: side.points - (side.earlierPoints ?? 0) }
        : {}),
      ...(currentScores && side.earlierPoints !== undefined
        ? { earlierPoints: side.earlierPoints }
        : {}),
      starters: side.starters.map((s) => {
        const nflTeam = team(s.id);
        const points = livePoints({ ...s, ...(nflTeam ? { nflTeam } : {}) });
        return {
          ...s,
          ...(nflTeam ? { nflTeam } : {}),
          ...(points !== undefined ? { livePoints: points } : {}),
          ...(sitsOut({ ...s, ...(nflTeam ? { nflTeam } : {}) }) ? { out: true as const } : {}),
        };
      }),
    });
    const matchup = liveMatchup(
      { you: sideInput(summary.matchup.you), opponent: sideInput(summary.matchup.opponent) },
      sameWeek ? board!.games : [],
      sameWeek ? board!.byeTeams : [],
    );
    const history = recordWinChance(
      `${leagueId}:${teamId}:${summary.matchup.week}`,
      matchup.winChance,
      matchup.you.points,
      matchup.opponent.points,
    );
    return {
      ...base,
      gamesAvailable: Boolean(sameWeek && board?.games.length),
      matchupWeek: summary.matchup.week,
      ...(summary.matchup.roundWeeks ? { roundWeeks: summary.matchup.roundWeeks } : {}),
      matchup,
      history,
    };
  }
  /**
   * Win chance through the week, one point per change (at most one every two minutes), kept in
   * memory while the app runs: a restart mid-game starts the line again.
   */
  const winChanceHistory = new Map<
    string,
    { at: string; chance: number; you?: number; opponent?: number }[]
  >();
  function recordWinChance(key: string, chance?: number, you?: number, opponent?: number) {
    const series = winChanceHistory.get(key) ?? [];
    const last = series.at(-1);
    if (
      chance !== undefined &&
      (!last ||
        (last.chance !== chance && now() - Date.parse(last.at) >= 120_000) ||
        now() - Date.parse(last.at) >= 15 * 60_000)
    ) {
      series.push({
        at: new Date(now()).toISOString(),
        chance,
        ...(you !== undefined ? { you } : {}),
        ...(opponent !== undefined ? { opponent } : {}),
      });
      if (series.length > 400) series.shift();
      winChanceHistory.set(key, series);
      while (winChanceHistory.size > 40)
        winChanceHistory.delete(winChanceHistory.keys().next().value!);
    }
    return series;
  }
  /** Watched players in this league: projection, likely range, status and who rosters them. */
  async function watchlist(leagueId: string, teamId: string) {
    requireTeam(leagueId, teamId);
    const watched = (deps.store.settingsSnapshot().preferences?.watchlist ?? []).filter(
      (item) => item.leagueId === leagueId,
    );
    if (!watched.length) return { leagueId, items: [] };
    // The shared weekly computation already holds evidence for the whole player pool.
    const { summary, byId } = await briefingWithEvidence(leagueId, teamId);
    const week = summary.week;
    const league = deps.store.snapshot().leagues.find((row) => row.id === leagueId)!;
    const owner = new Map(
      league.teams.flatMap((team) => (team.roster ?? []).map((p) => [p.id, team.name] as const)),
    );
    return {
      leagueId,
      week,
      items: watched.map((item) => {
        const player = byId.get(item.playerId);
        const projected = player?.projectedPoints;
        const range =
          projected !== undefined && player
            ? projectionRange(player.position, projected, fantasyOutcomeSpread)
            : undefined;
        return {
          id: item.playerId,
          name: player?.name ?? item.name,
          position: player?.position ?? '',
          ...(player?.team ? { nflTeam: player.team } : {}),
          ...(player?.status ? { status: player.status } : {}),
          rosteredBy: owner.get(item.playerId) ?? 'Free agent',
          ...(projected !== undefined ? { projected } : {}),
          ...(range ? { range: { low: range.low, high: range.high } } : {}),
        };
      }),
    };
  }
  /**
   * Everything about one player for the player card: this week's projection, range and chance to
   * play, the model's stat line and other numbers, recent games, matchup, who rosters him and
   * recent headlines that name him. From the shared weekly computation; no AI call.
   */
  async function playerCard(leagueId: string, teamId: string, playerId: string) {
    requireTeam(leagueId, teamId);
    const { summary, byId } = await briefingWithEvidence(leagueId, teamId);
    const player = byId.get(playerId);
    if (!player) throw new Error('That player is not in this league’s player pool.');
    const league = deps.store.snapshot().leagues.find((row) => row.id === leagueId)!;
    const owner = league.teams.find((team) => team.roster?.some((p) => p.id === playerId));
    const range =
      player.projectedPoints !== undefined
        ? projectionRange(player.position, player.projectedPoints, fantasyOutcomeSpread)
        : undefined;
    const news = await deps.news
      .get()
      .then((snapshot) => newsMentions(snapshot.items ?? [], player.name))
      .catch(() => []);
    const starting = summary.matchup?.you.starters.some((s) => s.id === playerId) ?? false;
    return {
      leagueId,
      week: summary.week,
      id: player.id,
      name: player.name,
      position: player.position,
      ...(player.team ? { nflTeam: player.team } : {}),
      ...(player.status ? { status: player.status } : {}),
      ...(player.projectedPoints !== undefined ? { projected: player.projectedPoints } : {}),
      ...(shownPlayChance(player) !== undefined ? { playChance: shownPlayChance(player) } : {}),
      ...(range ? { range: { low: range.low, high: range.high } } : {}),
      ...(player.projectionMethod ? { method: player.projectionMethod } : {}),
      ...(player.matchup ? { matchup: player.matchup } : {}),
      recent: player.historicalPoints.slice(0, 8).map((p) => Math.round(p * 10) / 10),
      // The card lists the numbers behind the projection; market and sample counts stay in Advice.
      started: player.warnings.includes(weeklyGameWithheldWarning),
      numbers: player.metrics
        .filter(
          (m) =>
            !/:(market-|sample|projected|range-|draft)/.test(m.id) &&
            !['year', 'years', 'round', 'pick'].includes(m.unit) &&
            !/test error/i.test(m.label),
        )
        .slice(0, 16)
        .map((m) => ({ label: m.label, value: Math.round(m.value * 10) / 10, unit: m.unit })),
      rosteredBy: owner ? (owner.id === teamId ? 'You' : owner.name) : 'Free agent',
      starting,
      news,
    };
  }
  /**
   * Start/sit for two to four players: each one's projection, range, chance to play and game,
   * and this week's win chance if he takes the spot. "The spot" is every compared player who is
   * in the lineup now (at least one), filled by this player plus the best of the others.
   */
  async function compare(leagueId: string, teamId: string, playerIds: string[]) {
    requireTeam(leagueId, teamId);
    const { summary, byId } = await briefingWithEvidence(leagueId, teamId);
    const players = playerIds.map((id) => byId.get(id));
    if (players.some((p) => !p))
      throw new Error('That player is not in this league’s player pool.');
    const chosen = players as PlayerAdviceEvidence[];
    const matchup = summary.matchup;
    const pregame = matchup
      ? [...matchup.you.starters, ...matchup.opponent.starters].every((s) => !s.started)
      : false;
    // Players who can never fill the same spot (a receiver and a D/ST) have no start/sit answer.
    const rosterSlots = deps.store.snapshot().leagues.find((l) => l.id === leagueId)
      ?.settings.roster_positions;
    const sameSpot = chosen.every((p) =>
      sharesStarterSlot(rosterSlots, p.position, chosen[0]!.position),
    );
    const compared = new Set(playerIds);
    const slots = Math.max(1, matchup?.you.starters.filter((s) => compared.has(s.id)).length ?? 1);
    const starter = (p: PlayerAdviceEvidence) => ({
      position: p.position,
      ...(p.projectedPoints !== undefined ? { estimate: p.projectedPoints } : {}),
      ...(p.playChance !== undefined ? { playChance: p.playChance } : {}),
    });
    const byExpected = [...chosen].sort(
      (a, b) => (expectedPoints(b) ?? -Infinity) - (expectedPoints(a) ?? -Infinity),
    );
    const winChanceWith = (player: PlayerAdviceEvidence) => {
      if (!matchup || !pregame || !sameSpot) return undefined;
      const others = matchup.you.starters.filter((s) => !compared.has(s.id));
      const fill = [player, ...byExpected.filter((p) => p !== player).slice(0, slots - 1)];
      return matchupWinProbability(
        [
          { settled: 0, remaining: [...others, ...fill.map(starter)] },
          { settled: 0, remaining: matchup.opponent.starters },
        ],
        fantasyOutcomeSpread,
        matchupVarianceScale,
      );
    };
    const rows = chosen.map((p) => {
      const range =
        p.projectedPoints !== undefined
          ? projectionRange(p.position, p.projectedPoints, fantasyOutcomeSpread)
          : undefined;
      const chance = winChanceWith(p);
      const wind = p.metrics.find((m) => m.id.endsWith(':wind-adjustment'))?.value;
      return {
        id: p.id,
        name: p.name,
        position: p.position,
        ...(p.team ? { nflTeam: p.team } : {}),
        ...(p.status ? { status: p.status } : {}),
        ...(p.projectedPoints !== undefined ? { projected: p.projectedPoints } : {}),
        ...(expectedPoints(p) !== undefined ? { expected: expectedPoints(p) } : {}),
        ...(shownPlayChance(p) !== undefined ? { playChance: shownPlayChance(p) } : {}),
        ...(range ? { range: { low: range.low, high: range.high } } : {}),
        ...(p.matchup ? { matchup: p.matchup } : {}),
        ...(wind ? { windLossPercent: wind } : {}),
        ...(chance !== undefined ? { winChance: chance } : {}),
        started: p.warnings.includes(weeklyGameWithheldWarning),
        inLineup: matchup?.you.starters.some((s) => s.id === p.id) ?? false,
      };
    });
    const [pick, next] = [...rows]
      .filter((r) => !r.started && r.expected !== undefined)
      .sort(
        (a, b) => (b.winChance ?? 0) - (a.winChance ?? 0) || (b.expected ?? 0) - (a.expected ?? 0),
      );
    return {
      week: summary.week,
      slots,
      players: rows,
      ...(pick && sameSpot ? { recommended: pick.id } : {}),
      ...(pick && next && sameSpot && Math.abs(pick.expected! - next.expected!) < tossUpPoints
        ? { tossUp: true as const }
        : {}),
      ...(!sameSpot
        ? {
            note: 'These players can’t fill the same lineup spot, so there is no start/sit call. Compare players who share a position or a flex spot.',
          }
        : matchup && !pregame
          ? { note: 'Games have started, so win chance is not compared.' }
          : {}),
    };
  }
  return {
    briefing,
    alerts,
    waiverDay,
    weekAhead,
    tradeIdeas,
    live,
    watchlist,
    playerCard,
    compare,
  };
}
