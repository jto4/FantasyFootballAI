import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { defaultActionSettings } from '@sidekick/core';
import { groupRuns, SchedulePage } from './SchedulePage';

describe('SchedulePage', () => {
  it('offers draft-only retry for an interrupted calendar event', () => {
    const markup = renderToStaticMarkup(
      <SchedulePage
        actions={defaultActionSettings}
        scheduledRuns={[
          {
            id: 'run-calendar',
            kind: 'draft-hype',
            startedAt: '2026-09-25T12:10:00.000Z',
            status: 'failed',
            calendarEventId: 'event-1',
            calendarEventTitle: 'League draft',
            detail:
              'Calendar event was interrupted before completion; retry failed leagues as drafts after review.',
            leagueResults: [
              {
                leagueId: 'league-1',
                displayName: 'Sunday Crew',
                status: 'failed',
              },
            ],
          },
        ]}
        retryingRunId=""
        onGenerate={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(markup).toContain('Calendar event was interrupted before completion');
    expect(markup).toContain('Try again');
  });

  it('keeps generation review-only and disables duplicate generation', () => {
    const markup = renderToStaticMarkup(
      <SchedulePage
        actions={defaultActionSettings}
        scheduledRuns={[]}
        retryingRunId=""
        generatingKind="power-rankings"
        onGenerate={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(markup).toContain('Generating…');
    expect(markup).toContain('disabled=""');
    expect(markup).not.toContain('Send now');
  });
});

it('keeps unscheduled cards compact and limits import readiness warnings to active schedules', () => {
  const actions = structuredClone(defaultActionSettings).map((a) => ({ ...a, enabled: false }));
  const markup = renderToStaticMarkup(
    <SchedulePage
      actions={actions}
      scheduledRuns={[]}
      retryingRunId=""
      onGenerate={vi.fn()}
      onRetry={vi.fn()}
      manualSnapshot
      league={{
        id: 'l',
        platform: 'espn',
        name: 'League',
        displayName: 'League',
        teamCount: 0,
        teams: [],
        scoring: {},
        settings: {},
        connectedAt: '2026-10-01T00:00:00Z',
        connectionMode: 'snapshot',
        snapshotImportedAt: '2026-10-01T00:00:00Z',
      }}
    />,
  );
  expect(markup).not.toContain('Provider refresh is unavailable');
  expect(markup).not.toContain('Destination:');
  expect(markup.match(/ON DEMAND/g)).toHaveLength(actions.length);
});

it('folds failures with one cause into the newest and keeps unexplained ones apart', () => {
  const run = (id: string, day: number, detail?: string) => ({
    id,
    kind: 'power-rankings' as const,
    startedAt: `2026-11-${day}T14:00:00.000Z`,
    status: 'failed' as const,
    ...(detail ? { detail } : {}),
  });
  const rows = groupRuns(
    [
      run('a', 25, 'Old data'),
      run('b', 24, 'Old data'),
      run('c', 18),
      run('d', 17),
      run('e', 11, 'AI'),
    ],
    [],
  );
  expect(rows.map((r) => [r.run.id, r.repeats.map((x) => x.id)])).toEqual([
    ['a', ['b']],
    ['c', []],
    ['d', []],
    ['e', []],
  ]);
});
