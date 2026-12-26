import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NextUpCard, swapReason } from './NextUpCard.js';
import { isTossUp } from './weekly-briefing.js';

const props = {
  leagueId: 'league',
  teamId: 'team',
  stale: false,
  onAdvice: () => undefined,
  onRefresh: () => undefined,
  onLive: () => undefined,
};

it('never says all is well before the starter checks come back', () => {
  // First render: alerts and the briefing are still loading.
  const loading = renderToStaticMarkup(
    createElement(NextUpCard, { ...props, briefing: undefined }),
  );
  expect(loading).toContain('Checking your starters…');
  expect(loading).not.toContain('You’re set');
  const failed = renderToStaticMarkup(
    createElement(NextUpCard, {
      ...props,
      briefing: undefined,
      briefingError: new Error('Failed to fetch'),
      onRetryBriefing: () => undefined,
    }),
  );
  expect(failed).toContain('Couldn’t finish checking your lineup');
  expect(failed).toContain('Check again');
  expect(failed).toContain('Details for support');
  expect(failed).not.toContain('You’re set');
});

const swap = (start: number, bench?: number) => ({
  slot: 'FLEX 7',
  start: { id: `in-${start}`, name: `Fictional Bench ${start}`, points: start },
  bench: {
    id: `out-${start}`,
    name: 'Fictional Starter',
    ...(bench === undefined ? {} : { points: bench }),
  },
});

it('only states a point gain when the swap actually gains points', () => {
  expect(swapReason(swap(9.4, 7.1))).toBe('Flex · estimated +2.3 points this week.');
  expect(swapReason(swap(9.4, 10))).toBe(
    'Flex · your lineup strategy prefers this close call (9.4 vs 10.0 projected).',
  );
});

it('calls swaps worth less than a point in total a toss-up', () => {
  expect(isTossUp([])).toBe(false);
  expect(isTossUp([swap(7.4, 7.3)])).toBe(true);
  expect(isTossUp([swap(9.4, 10)])).toBe(true);
  expect(isTossUp([swap(8.5, 7.5)])).toBe(false);
  // Small gains add up, and replacing a player who is out is never a toss-up.
  expect(isTossUp([swap(7.4, 6.8), swap(9, 8.4)])).toBe(false);
  expect(isTossUp([swap(1.5)])).toBe(false);
});
