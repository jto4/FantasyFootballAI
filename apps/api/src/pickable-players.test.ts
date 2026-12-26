import { expect, it } from 'vitest';
import type { FootballDataSnapshot, LeagueConnection, RosterPlayer } from '@sidekick/core';
import { orderPickable, pickablePlayers } from './advice-player-pool.js';

const players = [
  { id: 'mine', name: 'Stashed Rookie', position: 'RB' },
  { id: 'retired', name: 'Retired Passer', position: 'QB' },
  { id: 'free', name: 'Free Agent', position: 'WR' },
  { id: 'kicker', name: 'Good Kicker', position: 'K' },
  { id: 'dst', name: 'Bears D/ST', position: 'DST' },
] as RosterPlayer[];
const league = {
  settings: { roster_positions: ['QB', 'RB', 'WR', 'DST', 'BENCH'] },
  teams: [{ id: 'me', name: 'Me', roster: [{ id: 'mine', name: 'Stashed Rookie' }] }],
} as unknown as LeagueConnection;
const data = {
  players: [{ name: 'Free Agent' }, { name: 'Good Kicker' }],
} as unknown as FootballDataSnapshot;
const ids = (...args: Parameters<typeof pickablePlayers>) =>
  pickablePlayers(...args).map((p) => p.id);

it('leaves out retired players and positions the league does not start', () => {
  expect(ids(players, league, data, 16)).toEqual(['mine', 'free', 'dst']);
  // Early on, or with no stats loaded, a missing history says nothing about a player.
  expect(ids(players, league, data, 2)).toEqual(['mine', 'retired', 'free', 'dst']);
  const empty = { players: [] } as unknown as FootballDataSnapshot;
  expect(ids(players, league, empty, 16)).toEqual(['mine', 'retired', 'free', 'dst']);
  expect(ids(players, undefined, data, 16)).toHaveLength(5);
});

it('orders pickers by recent points, taking turns by position, with injured players last', () => {
  const row = (name: string, position: string, passing_yards: number, week = 15) => ({
    playerId: name,
    name,
    position,
    team: 'SEA',
    season: 2026,
    week,
    seasonType: 'REG',
    stats: { passing_yards },
  });
  const pool = [
    { id: 'idle', name: 'Idle Passer', position: 'QB' },
    { id: 'hurt', name: 'Hurt Passer', position: 'QB', status: 'Injured Reserve' },
    { id: 'qb2', name: 'Second Passer', position: 'QB' },
    { id: 'qb1', name: 'First Passer', position: 'QB' },
    { id: 'wr', name: 'Gadget Receiver', position: 'WR', status: 'Questionable' },
  ] as RosterPlayer[];
  const stats = {
    season: 2026,
    players: [
      row('First Passer', 'QB', 300),
      row('Second Passer', 'QB', 200),
      row('Hurt Passer', 'QB', 400),
      row('Gadget Receiver', 'WR', 10),
      // Long ago, so it does not count.
      row('Idle Passer', 'QB', 500, 2),
    ],
  } as unknown as FootballDataSnapshot;
  const scored = { ...league, platform: 'sleeper', scoring: { pass_yd: 0.04 } } as LeagueConnection;
  expect(orderPickable(pool, scored, stats, 16).map((p) => p.id)).toEqual([
    'qb1',
    'wr',
    'qb2',
    'idle',
    'hurt',
  ]);
});
