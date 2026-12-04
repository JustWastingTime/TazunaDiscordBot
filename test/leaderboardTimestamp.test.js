// The auto-updating board carries a "Last updated <t:...:R>" line so a club can see it is
// still refreshing, even when the standings themselves have not changed.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let t;
let db;
let cron;
let service;
const edits = [];
const UPDATED = new Date().toISOString();

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  db = await import('../scripts/clubDatabase.js');
  cron = await import('../scripts/clubLeaderboardCron.js');
  service = await import('../scripts/clubService.js');
  db.upsertLeaderboardChannel({ guildId: 'g1', circleId: '2001', channelId: 'c1', messageId: 'm1' });
  db.updateLeaderboardChannelState('g1', '2001', { lastUpdatedAt: 0 }); // due on the first tick
  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.startsWith('https://uma.moe/api/v4/circles?circle_id=')) {
      return Response.json({
        circle: { circle_id: 2001, name: 'Club', live_rank: 500, last_updated: UPDATED },
        members: [{ viewer_id: 1, trainer_name: 'A', daily_fans: [100, 200, 300], last_updated: UPDATED }],
      });
    }
    if (url.startsWith('https://discord.com/')) {
      if (init.method === 'PATCH') edits.push(JSON.parse(init.body));
      return Response.json({ id: 'm1' });
    }
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

test('the timestamp line is small text with a relative Discord timestamp', () => {
  assert.equal(service.leaderboardUpdatedLine(1_700_000_000_999), '-# Last updated <t:1700000000:R>');
  const payload = service.leaderboardMessagePayload({ embed: { title: 'x' }, image: null }, 1_700_000_000_000);
  assert.equal(payload.content, '-# Last updated <t:1700000000:R>');
});

test('a redraw carries the time, and an unchanged check only bumps the time', async () => {
  const before = Math.floor(Date.now() / 1000);
  await cron.runLeaderboardTick();
  assert.equal(edits.length, 1);
  assert.equal(edits[0].embeds.length, 1, 'first edit redraws the board');
  const stamp = Number(edits[0].content.match(/<t:(\d+):R>/)[1]);
  assert.ok(stamp >= before);

  // Due again with the same data: no redraw, just the time line.
  db.updateLeaderboardChannelState('g1', '2001', { lastUpdatedAt: 0 });
  await cron.runLeaderboardTick();
  assert.equal(edits.length, 2);
  assert.deepEqual(Object.keys(edits[1]), ['content']);
  assert.match(edits[1].content, /^-# Last updated <t:\d+:R>$/);
});
