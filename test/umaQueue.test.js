import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

// One request per minute and a 1.5 s queue limit, so the second request has to give up.
process.env.UMA_REQUESTS_PER_MINUTE = '1';
process.env.UMA_QUEUE_MAX_WAIT_MS = '1500';

let t;
let service;
before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  service = await import('../scripts/clubService.js');
  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.startsWith('https://uma.moe/')) return Response.json({ ok: true });
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

test('a request stuck in the uma.moe queue gives up instead of waiting forever', async () => {
  assert.deepEqual(await service.fetchUmaJson('https://uma.moe/api/v4/a'), { ok: true });
  const started = Date.now();
  await assert.rejects(service.fetchUmaJson('https://uma.moe/api/v4/b'), (error) => {
    assert.equal(error.busy, true);
    assert.match(error.message, /busy/);
    return true;
  });
  const waited = Date.now() - started;
  assert.ok(waited >= 1400 && waited < 5000, `gave up after ${waited} ms`);
  const stats = service.getUmaQueueStats();
  assert.equal(stats.queued.normal, 0, 'the expired request left the queue');
});
