// Rebuilds pregame prop lines for finished games from ESPN's public feed, which keeps each line's
// opening and last value. Output matches GET /api/props/lines, so weeks when the app was closed
// can still be used by fantasy-projection-backtest.mjs and prop-line-review.mjs.
// A last value updated after kickoff may be an in-game number, so only that line's opening is used
// (marked closingFrom: 'open'); --late=<file> also saves those last values, for checking only.
// A player and stat with several different lines is dropped: ESPN's 2025 archive (ESPN BET) lists a
// ladder of alternates with no way to tell the main line, so only 2026 is usable.
// Usage: node scripts/research/fetch-espn-prop-lines.mjs <season> <firstWeek> <lastWeek> <out.json>
import { writeFileSync } from 'node:fs';
import { PublicFootballData } from '../../packages/integrations/dist/index.js';
import { espnPropAthleteIds, espnPropStats } from '../../packages/core/dist/index.js';

const [season, firstWeek, lastWeek, outFile] = process.argv.slice(2);
const base = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl';
const json = async (url) => {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
};
// Eight requests at a time, the same limit the app uses.
const pool = async (list, run) => {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (queue.length) await run(queue.shift());
    }),
  );
};

const data = await new PublicFootballData().get(Number(season));
const games = data.games.filter(
  (g) =>
    g.season === Number(season) &&
    g.seasonType === 'REG' &&
    g.week >= Number(firstWeek) &&
    g.week <= Number(lastWeek) &&
    g.homeScore !== undefined &&
    g.kickoffAt &&
    /^\d{9}$/.test(g.espnId ?? ''),
);
const raw = [];
const failed = [];
await pool(games, async (game) => {
  try {
    const competition = `${base}/events/${game.espnId}/competitions/${game.espnId}`;
    const odds = await json(`${competition}/odds`);
    const provider = (odds.items ?? []).find((i) => i.propBets)?.provider;
    if (!provider) return;
    for (let page = 1; page <= 3; page++) {
      const bets = await json(
        `${competition}/odds/${Number(provider.id)}/propBets?limit=1000&page=${page}`,
      );
      raw.push({ game, sportsbook: String(provider.name), items: bets.items ?? [] });
      if (!(Number(bets.pageCount) > page)) break;
    }
  } catch (error) {
    failed.push(`${game.id}: ${error.message}`);
  }
});
const names = new Map();
await pool(new Set(raw.flatMap((r) => espnPropAthleteIds(r.items))), async (id) => {
  const athlete = await json(`${base}/seasons/${season}/athletes/${id}`).catch(() => undefined);
  if (typeof athlete?.fullName === 'string') names.set(id, athlete.fullName.trim());
});
const items = new Map();
const ladders = new Set();
const lateRows = [];
const lateFile = process.argv.find((a) => a.startsWith('--late='))?.slice(7);
for (const { game, sportsbook, items: rows } of raw)
  for (const row of rows) {
    const stat = espnPropStats[String(row.type?.name)];
    const espnId = /\/athletes\/(\d{1,10})(?:\?|$)/.exec(row.athlete?.$ref ?? '')?.[1];
    const playerName = names.get(espnId);
    const closing = row.current?.target?.value;
    const open = row.open?.target?.value;
    if (!stat || !playerName || typeof closing !== 'number') continue;
    const updated = Date.parse(row.lastUpdated);
    const pregame = updated <= Date.parse(game.kickoffAt);
    if (!Number.isFinite(updated) || (!pregame && typeof open !== 'number')) continue;
    const key = `${game.id}:${espnId}:${stat}:${sportsbook}`;
    if (!pregame) lateRows.push({ key, open, last: closing, updated: row.lastUpdated });
    const seen = items.get(key);
    if (seen && (seen.first.line !== (open ?? closing) || seen.last !== closing)) ladders.add(key);
    if (seen) continue;
    const at = pregame ? new Date(updated).toISOString() : game.kickoffAt;
    items.set(key, {
      key,
      gameId: game.id,
      kickoffAt: game.kickoffAt,
      playerName,
      espnId,
      stat,
      sportsbook,
      source: 'espn',
      first: { line: typeof open === 'number' ? open : closing, at },
      daily: {},
      closing: { line: pregame ? closing : open, at },
      ...(pregame ? {} : { closingFrom: 'open' }),
      observations: 1,
      last: closing,
    });
  }
for (const key of ladders) items.delete(key);
for (const item of items.values()) delete item.last;
writeFileSync(outFile, JSON.stringify({ items: [...items.values()] }));
if (lateFile) writeFileSync(lateFile, JSON.stringify(lateRows));
console.log(
  `${games.length} games, ${items.size} lines, ${names.size} players, ${[...items.values()].filter((i) => i.closingFrom).length} using the opening line, ${ladders.size} dropped as ladders, ${failed.length} failed`,
);
for (const line of failed) console.log(line);
