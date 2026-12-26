import { expect, it } from 'vitest';
import type { FootballDataSnapshot, LeagueConnection, RosterPlayer } from '@sidekick/core';
import { pickablePlayers } from './advice-player-pool.js';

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
