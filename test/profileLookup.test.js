import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { GUILD_ID, USER_ID, slashCommand, startTestServer } from './helpers.js';

const OWN_CLUB = '555000111';
const VIEWER = '700000000001';
const UPDATED = new Date().toISOString();

let t;
const umaRequests = [];
const webhookPosts = [];

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  const db = await import('../scripts/clubDatabase.js');
  // The server has plenty of clubs, none of them the trainer's.
  for (let i = 0; i < 11; i += 1) db.registerGuildClub(GUILD_ID, String(900000 + i), `Server club ${i}`);
  db.upsertUserLink({ discordUserId: USER_ID, viewerId: VIEWER, trainerName: 'Me', circleId: OWN_CLUB, circleName: 'Home' });

  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.startsWith('https://uma.moe/')) {
      umaRequests.push(url);
      if (url.includes('/user/profile/')) {
        return Response.json({ trainer: { account_id: Number(VIEWER), name: 'Me' }, circle: { circle_id: Number(OWN_CLUB), name: 'Home' } });
      }
      return Response.json({
        circle: { circle_id: Number(OWN_CLUB), name: 'Home', live_rank: 50, last_updated: UPDATED },
        members: [{ viewer_id: Number(VIEWER), trainer_name: 'Me', daily_fans: [100, 300, 600], last_updated: UPDATED }],
      });
    }
    if (url.includes('/webhooks/')) {
      webhookPosts.push(JSON.parse(init.body));
      return Response.json({ id: 'm' });
    }
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

test('/profile looks the trainer up in their own club only, not every club in the server', async () => {
  const res = await t.interact(slashCommand('profile'));
  assert.equal((await res.json()).type, 5);
  for (let i = 0; i < 100 && !webhookPosts.length; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(webhookPosts.length, 1);
  assert.match(webhookPosts[0].embeds[0].title, /Me/);
  const circleRequests = umaRequests.filter((url) => url.includes('/circles'));
  assert.deepEqual(circleRequests, [`https://uma.moe/api/v4/circles?circle_id=${OWN_CLUB}`]);
});
