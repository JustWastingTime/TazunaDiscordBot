import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { GUILD_ID, slashCommand, startTestServer } from './helpers.js';

// Show the waiting note after 1 s; uma.moe answers after 1.5 s.
process.env.CLUB_SLOW_REPLY_MS = '1000';

const CIRCLE_ID = '682897602';
const UPDATED = new Date().toISOString();
let t;
const discordCalls = [];

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  const db = await import('../scripts/clubDatabase.js');
  db.registerGuildClub(GUILD_ID, CIRCLE_ID, 'MOGAS');
  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.startsWith('https://uma.moe/api/v4/circles')) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return Response.json({
        circle: { circle_id: Number(CIRCLE_ID), name: 'MOGAS', live_rank: 347, last_updated: UPDATED },
        members: [{ viewer_id: 1, trainer_name: 'Zera', daily_fans: [100, 300, 600], last_updated: UPDATED }],
      });
    }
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

test('a slow answer replaces the waiting note in the command reply instead of replying to it', async () => {
  const res = await t.interact(slashCommand('club', [
    { name: 'leaderboard', type: 1, options: [{ name: 'clubname', type: 3, value: 'mogas' }] },
  ]));
  assert.equal((await res.json()).type, 5);
  for (let i = 0; i < 150 && discordCalls.length < 2; i += 1) await new Promise((r) => setTimeout(r, 20));

  assert.equal(discordCalls.length, 2);
  const [note, answer] = discordCalls;
  assert.deepEqual([note.method, note.path], ['PATCH', '/messages/@original']);
  assert.match(note.body.content, /Still waiting/);
  assert.deepEqual([answer.method, answer.path], ['PATCH', '/messages/@original']);
  assert.equal(answer.body.content, '', 'the waiting note is cleared');
  assert.match(answer.body.embeds[0].title, /MOGAS/);
});
