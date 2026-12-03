import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

process.env.LEADERBOARD_FETCHES_PER_TICK = '5';

let t;
let cron;
const circleFetches = [];
const UPDATED = new Date().toISOString();
const circle = (id) => ({
  circle: { circle_id: Number(id), name: `Club ${id}`, live_rank: 500, last_updated: UPDATED },
  members: [{ viewer_id: 1, trainer_name: 'A', daily_fans: [100, 200, 300], last_updated: UPDATED }],
});

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  const db = await import('../scripts/clubDatabase.js');
  cron = await import('../scripts/clubLeaderboardCron.js');
  for (let i = 0; i < 12; i += 1) {
    // Boards that have never been fetched by this process.
    db.upsertLeaderboardChannel({ guildId: `g${i}`, circleId: String(1000 + i), channelId: `c${i}`, messageId: `m${i}` });
  }
  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    const match = url.match(/^https:\/\/uma\.moe\/api\/v4\/circles\?circle_id=(\d+)/);
    if (match) {
      circleFetches.push(match[1]);
      return Response.json(circle(match[1]));
    }
    if (url.startsWith('https://discord.com/')) return Response.json({ id: 'm' });
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

test('the leaderboard loop fetches a few stale clubs per tick, not all at once', async () => {
  await cron.runLeaderboardTick();
  assert.equal(circleFetches.length, 5);
  await cron.runLeaderboardTick();
  assert.equal(circleFetches.length, 10);
  await cron.runLeaderboardTick();
  assert.equal(circleFetches.length, 12);
  assert.equal(new Set(circleFetches).size, 12, 'each club fetched once');
  await cron.runLeaderboardTick();
  assert.equal(circleFetches.length, 12, 'fresh clubs are not fetched again');
});
