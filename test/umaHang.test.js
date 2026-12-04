import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { GUILD_ID, slashCommand, startTestServer } from './helpers.js';

// One slot, a 1 s fetch timeout (so a 7 s hard deadline), and club commands that give up after 2 s.
process.env.UMA_MAX_CONCURRENT = '1';
process.env.UMA_FETCH_TIMEOUT_MS = '1000';
process.env.CLUB_SLOW_REPLY_MS = '1000';
process.env.CLUB_GIVE_UP_MS = '2000';

const CIRCLE_ID = '682897602';
let t;
let service;
const discordCalls = [];

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  service = await import('../scripts/clubService.js');
  const db = await import('../scripts/clubDatabase.js');
  db.registerGuildClub(GUILD_ID, CIRCLE_ID, 'MOGAS');
  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    // A request that never settles and ignores its abort signal.
    if (url.startsWith('https://uma.moe/api/v4/hang') || url.startsWith('https://uma.moe/api/v4/circles')) {
      return new Promise(() => {});
    }
    if (url.startsWith('https://uma.moe/')) return Response.json({ ok: true });
    if (url.includes('/webhooks/test-app-id/interaction-token')) {
      discordCalls.push({ method: init.method, path: url.split('interaction-token')[1], body: JSON.parse(init.body) });
      return Response.json({ id: 'm' });
    }
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

test('a hung uma.moe request gives its slot back instead of blocking every later request', async () => {
  const started = Date.now();
  await assert.rejects(service.fetchUmaJson('https://uma.moe/api/v4/hang'), /did not respond/);
  const took = Date.now() - started;
  assert.ok(took >= 6500 && took < 10_000, `released after ${took} ms`);
  assert.equal(service.getUmaQueueStats().active, 0);
  assert.deepEqual(await service.fetchUmaJson('https://uma.moe/api/v4/ok'), { ok: true });
});

test('a club command that never gets an answer says so instead of "Still waiting" forever', async () => {
  const res = await t.interact(slashCommand('club', [
    { name: 'leaderboard', type: 1, options: [{ name: 'clubname', type: 3, value: 'mogas' }] },
  ]));
  assert.equal((await res.json()).type, 5);
  for (let i = 0; i < 200 && discordCalls.length < 2; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(discordCalls.length, 2);
  assert.match(discordCalls[0].body.content, /Still waiting/);
  assert.deepEqual([discordCalls[1].method, discordCalls[1].path], ['PATCH', '/messages/@original']);
  assert.match(discordCalls[1].body.content, /did not answer in time/);
});
