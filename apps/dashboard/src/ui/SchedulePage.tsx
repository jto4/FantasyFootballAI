import {
  reportDataProblemAt,
  nextSchedule,
  type AppSettings,
  type ScheduledRun,
  type LeagueConnection,
  type ReportSummary,
} from '@sidekick/core';
import { reportName } from './beginner-flow';
import { formatTime } from './date-format';
import { SchedulePlan } from './SchedulePlan';
import { ScheduleWeek } from './ScheduleWeek';
import { timezoneLabel } from './timezone-label';

export type { ScheduledRun } from '@sidekick/core';

export function SchedulePage({
  actions,
  scheduledRuns,
  retryingRunId,
  onGenerate,
  generatingKind = '',
  onEditSchedule,
  leagueName,
  manualSnapshot = false,
  league,
  onRetry,
  settings,
  onEditAction,
  reports = [],
}: {
  /** Saved report summaries, used to mark failed runs a later draft already replaced. */
  reports?: ReportSummary[];
  actions: AppSettings['actions'];
  scheduledRuns: ScheduledRun[];
  retryingRunId: string;
  onGenerate: (kind: string) => void;
  generatingKind?: string;
  onEditSchedule?: () => void;
  leagueName?: string | undefined;
  manualSnapshot?: boolean;
  league?: LeagueConnection | undefined;
  onRetry: (run: ScheduledRun) => void;
  settings?: AppSettings;
  onEditAction?: (kind: AppSettings['actions'][number]['kind']) => void;
}) {
  const orderedActions = [...actions].sort(
    (a, b) =>
      Number(isActiveSchedule(b)) - Number(isActiveSchedule(a)) ||
      (isActiveSchedule(a)
        ? (nextSchedule(a.schedule).at ?? Infinity) - (nextSchedule(b.schedule).at ?? Infinity) || 0
        : 0),
  );
  return (
    <>
      <div className="page-title-block">
        <div>
          <p className="section-overline">REPORTING & DELIVERY</p>
          <h1>Schedule</h1>
          <p>
            When reports are made{leagueName ? ` for ${leagueName}` : ''}, and whether you review
            them first.
          </p>
        </div>
        {onEditSchedule && (
          <button type="button" className="primary-button" onClick={onEditSchedule}>
            Set up schedules
          </button>
        )}
      </div>
      {manualSnapshot && (
        <p className="notice schedule-snapshot-note" role="note">
          Imported league: schedules can only use saved data from a recent import.
        </p>
      )}
      <ScheduleWeek actions={actions} onSetUp={onEditSchedule} />
      <div className="schedule-grid">
        {orderedActions.map((action) => {
          const scheduled = isActiveSchedule(action);
          const automaticSend =
            scheduled && action.mode === 'automatic' && action.channel !== 'dashboard';
          const problem =
            scheduled && league && (!action.leagueIds || action.leagueIds.includes(league.id))
              ? reportDataProblemAt(
                  league,
                  action,
                  settings?.leagueStaleAfterHours,
                  nextSchedule(action.schedule).at,
                )
              : undefined;
          return (
            <article className="schedule-card" key={action.kind}>
              <span className="panel-kicker">
                {scheduled ? (automaticSend ? 'AUTO-SEND' : 'DRAFT SCHEDULE') : 'ON DEMAND'}
              </span>
              <h2>{reportName(action.kind)}</h2>
              <SchedulePlan action={action} />
              {scheduled && timezoneLabel(action.schedule.timezone).startsWith('Local time') && (
                <small>{timezoneLabel(action.schedule.timezone)}</small>
              )}
              {scheduled && (
                <p>
                  {action.dataMode === 'saved'
                    ? `Uses saved league data · draft only${problem ? '' : ` · up to ${settings?.leagueStaleAfterHours ?? 24} hours old`}`
                    : automaticSend
                      ? 'Refreshes the platform and sends automatically.'
                      : 'Refreshes the platform and saves a draft in Reports.'}
                </p>
              )}
              {problem && <p role="status">{problem}</p>}
              {scheduled && settings && action.channel !== 'dashboard' && (
                <p>
                  Destination: {action.channel} ·{' '}
                  {action.channel === 'email'
                    ? settings.emailRecipient || 'No recipient chosen'
                    : action.channel === 'sms'
                      ? settings.smsRecipient || 'No recipient chosen'
                      : settings.imessageChatGuid || 'No conversation chosen'}
                </p>
              )}
              {scheduled &&
                ['offseason-update', 'power-rankings', 'matchup-preview'].includes(action.kind) && (
                  <details className="schedule-rules">
                    <summary>Season rules</summary>
                    <p>
                      {action.kind === 'offseason-update'
                        ? 'Recurring updates pause while the saved league data shows an active season.'
                        : 'Recurring weekly reports pause when the saved league data marks the season complete.'}
                    </p>
                  </details>
                )}
              <button
                className="text-button"
                disabled={Boolean(generatingKind)}
                onClick={() => onGenerate(action.kind)}
              >
                {generatingKind === action.kind ? 'Generating…' : 'Generate draft'} <span>→</span>
              </button>
              {onEditAction && (
                <button
                  type="button"
                  className="small-button"
                  onClick={() => onEditAction(action.kind)}
                >
                  Edit {reportName(action.kind).toLowerCase()} schedule
                </button>
              )}
            </article>
          );
        })}
      </div>
      <p>
        The next run is a planned time. Keep the local service running and your computer awake.
        League season, stale data, or a connection problem can pause a report.
      </p>
      <div className="section-heading drafts-heading">
        <div>
          <p className="section-overline">JOB HISTORY</p>
          <h2>Recent scheduled runs</h2>
        </div>
      </div>
      <div className="run-list">
        {groupRuns(scheduledRuns.slice(0, 10), reports).map(({ run, replaced, repeats }) => {
          const kindLabel =
            run.kind.charAt(0).toUpperCase() + run.kind.slice(1).replaceAll('-', ' ');
          const leagueDetails = (run.leagueResults ?? []).flatMap((r) => r.detail ?? []);
          // The run's own summary repeats a single league's message with its name in front.
          const details = new Set(
            [run.detail, ...leagueDetails].filter(
              (detail) =>
                detail && !(detail === run.detail && leagueDetails.some((d) => detail.endsWith(d))),
            ),
          );
          return (
            <article
              className={`run-row ${replaced ? 'replaced' : run.status}`}
              key={run.id}
              aria-label={`${kindLabel} run, ${run.status}`}
            >
              <span className={`run-status ${run.status}`}>
                {replaced
                  ? 'Since replaced'
                  : run.status === 'succeeded'
                    ? 'Done'
                    : run.status.charAt(0).toUpperCase() + run.status.slice(1)}
              </span>
              <div>
                <h3>{run.calendarEventTitle ?? kindLabel}</h3>
                {run.calendarEventTitle && <small>{kindLabel}</small>}
                {(run.leagueResults?.length ?? 0) > 1 && (
                  <ul className="scheduled-league-results">
                    {run.leagueResults!.map((result) => (
                      <li key={result.leagueId}>
                        <strong>{result.displayName}</strong> · {result.status}
                      </li>
                    ))}
                  </ul>
                )}
                {replaced ? (
                  <p>A newer draft of this report was made afterwards.</p>
                ) : (
                  [...details].map((detail) => <p key={detail}>{detail}</p>)
                )}
                {repeats.length > 0 && (
                  <p>
                    {repeats.length} earlier {repeats.length === 1 ? 'run' : 'runs'} failed for the
                    same reason, back to {formatTime(repeats.at(-1)!.startedAt)}.
                  </p>
                )}
                {!details.size && !replaced && run.status === 'running' && (
                  <p>Scheduled job is running.</p>
                )}
              </div>
              <div className="run-side">
                <small>{formatTime(run.startedAt)}</small>
                {!replaced &&
                  run.status === 'failed' &&
                  run.leagueResults?.some((result) => result.status === 'failed') && (
                    <button
                      className="small-button"
                      disabled={Boolean(retryingRunId)}
                      onClick={() => onRetry(run)}
                    >
                      {retryingRunId === run.id ? 'Retrying…' : 'Try again'}
                    </button>
                  )}
              </div>
            </article>
          );
        })}
        {scheduledRuns.length === 0 && (
          <div className="empty-activity">Scheduled runs will appear here after a job runs.</div>
        )}
      </div>
    </>
  );
}

type RunRow = { run: ScheduledRun; replaced: boolean; repeats: ScheduledRun[] };

/** One row per run, except that failures with the same cause fold into the newest of them. */
export function groupRuns(runs: ScheduledRun[], reports: ReportSummary[]): RunRow[] {
  const rows: RunRow[] = [];
  const byCause = new Map<string, RunRow>();
  for (const run of runs) {
    // A failure that a later draft of the same report replaced no longer needs attention.
    const replaced =
      run.status === 'failed' &&
      reports.some(
        (r) =>
          r.kind === run.kind &&
          Date.parse(r.createdAt) > Date.parse(run.startedAt) &&
          (!run.leagueResults?.length ||
            run.leagueResults.some((result) => result.leagueId === r.leagueId)),
      );
    const row: RunRow = { run, replaced, repeats: [] };
    // Failures with no recorded reason stay separate: they may have nothing in common.
    const reasons = run.leagueResults?.some((r) => r.detail)
      ? run.leagueResults.map((r) => (r.detail ? `${r.leagueId}: ${r.detail}` : ''))
      : [run.detail ?? ''];
    const cause =
      run.status === 'failed' && !replaced ? [...new Set(reasons)].filter(Boolean).join('|') : '';
    const earlier = cause ? byCause.get(cause) : undefined;
    if (earlier) {
      earlier.repeats.push(run);
      continue;
    }
    if (cause) byCause.set(cause, row);
    rows.push(row);
  }
  return rows;
}

function isActiveSchedule(action: AppSettings['actions'][number]): boolean {
  return action.enabled && action.schedule.enabled && !action.schedule.completedAt;
}
