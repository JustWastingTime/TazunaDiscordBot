import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

// Six requests a minute: 'high' may use 6, 'normal' 5, 'cron' 4. A 1.5 s queue limit keeps the
// "gives up" cases quick.
process.env.UMA_REQUESTS_PER_MINUTE = '6';
process.env.UMA_QUEUE_MAX_WAIT_MS = '1500';

let t;
let service;
const hits = [];
before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  service = await import('../scripts/clubService.js');
  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.startsWith('https://uma.moe/')) {
      hits.push(url);
      if (url.includes('rank-thresholds')) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return Response.json({ thresholds: [{ name: 'S', ranking_from: 1, ranking_to: 100, current_min_fans: 1e9 }] });
      }
      const circleId = new URL(url).searchParams.get('circle_id');
      return Response.json({ circle: { circle_id: circleId, name: `Club ${circleId}`, fetchedAt: Date.now() }, members: [] });
    }
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

test('every club in a leaderboard tick shares one rank-thresholds request', async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => service.getRankThresholds({ priority: 'cron' })));
  assert.equal(hits.filter((url) => url.includes('rank-thresholds')).length, 1);
  for (const tiers of results) assert.equal(tiers[0].tier, 'S');
  // Cached now: no further request.
  await service.getRankThresholds();
  assert.equal(hits.filter((url) => url.includes('rank-thresholds')).length, 1);
});

test('a slash command that joins a queued leaderboard-loop fetch is not held at the loop priority', async () => {
  // Use up the loop's share of the minute (4 starts, counting the thresholds request above).
  await Promise.all([1, 2, 3].map((n) => service.fetchUmaJson(`https://uma.moe/api/v4/filler/${n}`)));
  assert.equal(service.getUmaQueueStats().startedLastWindow, 4);

  const loop = service.fetchCircleData('111', { priority: 'cron' });
  loop.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(service.getUmaQueueStats().queued.cron, 1, 'the loop has to wait for budget');

  const started = Date.now();
  const data = await service.fetchCircleData('111');
  assert.ok(Date.now() - started < 1000, 'the command did not wait out the loop queue');
  assert.equal(data.circle.name, 'Club 111');
  assert.equal(await loop, data, 'the loop gets the same answer');
  assert.equal(hits.filter((url) => url.includes('circle_id=111')).length, 1);
});

test('when uma.moe is busy a recent copy of the club is served instead of an error', async () => {
  // 'high' still has room for one: fetch a club, which uses the last of the budget.
  const first = await service.fetchCircleData('222', { priority: 'high' });
  assert.equal(service.getUmaQueueStats().startedLastWindow, 6);

  // Forcing a refetch now queues behind the empty budget and gives up after 1.5 s.
  const again = await service.fetchCircleData('222', { maxAgeMs: 0 });
  assert.equal(again, first);
  assert.equal(hits.filter((url) => url.includes('circle_id=222')).length, 1);

  // Without an older copy the error still reaches the caller.
  await assert.rejects(service.fetchCircleData('333'), (error) => error.busy === true);
});

test('the give-up log names what used the budget', () => {
  const breakdown = service.getUmaQueueBreakdown();
  assert.equal(breakdown.startedByPriority.normal, 4);
  assert.equal(breakdown.startedByPriority.high, 1);
  assert.equal(breakdown.startedByEndpoint['normal /api/v4/filler/:id'], 3);
  assert.deepEqual(breakdown.running, []);
});

test('commands on non-premium servers and in DMs reuse club data for 10 minutes', () => {
  assert.equal(service.commandCircleMaxAgeMs('999999999999999999'), 10 * 60 * 1000);
  assert.equal(service.commandCircleMaxAgeMs(null), 10 * 60 * 1000);
});
