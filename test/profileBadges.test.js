import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { GUILD_ID, USER_ID, slashCommand, startTestServer } from './helpers.js';

const OWN_CLUB = '555000222';
const VIEWER = '700000000002';
const UPDATED = new Date().toISOString();

let t;
const webhookPosts = [];
const monthRequests = [];

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'uma_k_test';
  const db = await import('../scripts/clubDatabase.js');
  const medals = await import('../scripts/clubMedals.js');
  const { getEffectiveJstPeriod } = await import('../scripts/dashboardPerformance.js');
  db.registerGuildClub(GUILD_ID, OWN_CLUB, 'Home');
  db.upsertUserLink({ discordUserId: USER_ID, viewerId: VIEWER, trainerName: 'Me', circleId: OWN_CLUB, circleName: 'Home' });

  // Seven months in the server's club, this month included: the 3M and 6M patches.
  const now = getEffectiveJstPeriod(new Date());
  const months = Array.from({ length: 7 }, (_, i) => {
    const idx = now.year * 12 + now.month - i;
    return { year: Math.floor(idx / 12), month: (idx % 12) + 1, circle_id: Number(OWN_CLUB), circle_name: 'Home' };
  });
  // Gold last month, already stored.
  medals.saveClubMonth(OWN_CLUB, months[1].year, months[1].month, { top: [{ viewerId: VIEWER, name: 'Me', fans: 10, place: 1 }] });

  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.startsWith('https://uma.moe/')) {
      if (url.includes('/user/profile/')) {
        return Response.json({
          trainer: { account_id: Number(VIEWER), name: 'Me' },
          circle: { circle_id: Number(OWN_CLUB), name: 'Home' },
          fan_history: { monthly: months },
        });
      }
      if (url.includes('&year=')) {
        monthRequests.push(url);
        return Response.json({ circle: { name: 'Home' }, members: [] });
      }
      return Response.json({
        circle: { circle_id: Number(OWN_CLUB), name: 'Home', live_rank: 50, last_updated: UPDATED },
        members: [{ viewer_id: Number(VIEWER), trainer_name: 'Me', daily_fans: [100, 300, 600], last_updated: UPDATED }],
      });
    }
    if (url.includes('/webhooks/')) {
      const body = init.body instanceof FormData
        ? { ...JSON.parse(init.body.get('payload_json')), file: init.body.get('files[0]') }
        : JSON.parse(init.body);
      webhookPosts.push(body);
      return Response.json({ id: 'm' });
    }
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

const tick = () => new Promise((r) => setTimeout(r, 20));
const button = (customId, userId = USER_ID) => ({
  id: 'interaction-2',
  application_id: 'test-app-id',
  type: 3,
  token: 'button-token',
  guild_id: GUILD_ID,
  channel_id: '400000000000000004',
  member: { user: { id: userId, username: 'tester' }, roles: [], permissions: '0' },
  message: { id: 'm' },
  data: { custom_id: customId, component_type: 2 },
});

test('/profile opens on the Fans page with page buttons, and Fun stuff carries the badges', async () => {
  const res = await t.interact(slashCommand('profile'));
  assert.equal((await res.json()).type, 5);
  for (let i = 0; i < 150 && !webhookPosts.length; i += 1) await tick();
  assert.equal(webhookPosts.length, 1);
  const first = webhookPosts[0];
  // One embed: fans and the chart, no coins or bets, no file.
  assert.equal(first.embeds.length, 1);
  assert.match(first.embeds[0].title, /Me/);
  assert.deepEqual(first.embeds[0].fields.map((f) => f.name), ['🔶 Total Fans', '📆 Monthly Fans', '📊 Daily Average']);
  assert.equal(first.file, undefined);
  assert.equal(monthRequests.length, 0);
  const buttons = first.components[0].components;
  assert.deepEqual(buttons.map((b) => [b.label, Boolean(b.disabled)]), [['📈 Fans', true], ['🎉 Fun stuff', false]]);

  // Someone else can't flip it.
  const other = await t.interact(button(buttons[1].custom_id, '999999999999999999'));
  assert.equal((await other.json()).data.flags, 64);

  const flip = await t.interact(button(buttons[1].custom_id));
  assert.equal((await flip.json()).type, 6);
  for (let i = 0; i < 150 && webhookPosts.length < 2; i += 1) await tick();
  const fun = webhookPosts[1];
  assert.equal(fun.embeds.length, 1);
  const names = fun.embeds[0].fields.map((f) => f.name);
  assert.ok(names.includes('🎰 GambaCoins') && names.includes('🧠 Quiz Accuracy') && names.includes('🎖️ Badges'));
  const badges = fun.embeds[0].fields.find((f) => f.name === '🎖️ Badges').value;
  assert.match(badges, /7 months/);
  assert.match(badges, /Next badge: 9 months in 2 months/);
  assert.doesNotMatch(badges, /🥇/); // the medal is on the patches
  assert.equal(fun.embeds[0].image.url, 'attachment://badges.png');
  assert.equal(fun.file.name, 'badges.png');
  assert.equal(Buffer.from(await fun.file.arrayBuffer()).subarray(1, 4).toString(), 'PNG');
  assert.deepEqual(fun.components[0].components.map((b) => Boolean(b.disabled)), [false, true]);

  // Back to Fans: the badge image is dropped.
  await t.interact(button(fun.components[0].components[0].custom_id));
  for (let i = 0; i < 150 && webhookPosts.length < 3; i += 1) await tick();
  assert.deepEqual(webhookPosts[2].attachments, []);
  assert.equal(webhookPosts[2].embeds[0].fields.length, 3);

  // The Fans page asked uma.moe for no club months; Fun stuff fetched the trainer's missing ones.
  assert.ok(monthRequests.length > 0);
  assert.ok(monthRequests.every((url) => url.includes(`circle_id=${OWN_CLUB}`)));
});

test('badge caption and patches', async () => {
  const { badgeCaption, badgePatches, renderBadgeImage } = await import('../scripts/badgeImage.js');
  const { tenureBadges } = await import('../scripts/clubMedals.js');
  const t13 = tenureBadges(13);
  const badges = { networkMonths: 13, tenure: t13.earned, nextTenure: t13.next, medals: [{ place: 2 }, { place: 2 }, { place: 3 }] };
  assert.deepEqual(badgePatches(badges).map((p) => [p.band, p.count || 0, Boolean(p.locked)]), [
    ['3M', 0, false], ['6M', 0, false], ['9M', 0, false], ['1Y', 0, false], ['2nd', 2, false], ['3rd', 1, false], ['2Y', 0, true],
  ]);
  assert.equal(badgeCaption(badges), "**1 year 1 month** in this server's clubs\n🥈 ×2  🥉 ×1\n-# Next badge: 2 years in 11 months");
  assert.equal(badgeCaption(badges, { medals: false }), "**1 year 1 month** in this server's clubs\n-# Next badge: 2 years in 11 months");
  // Nothing earned yet: no image, even with a next badge to show.
  const t0 = tenureBadges(1);
  assert.equal(renderBadgeImage({ networkMonths: 1, tenure: [], nextTenure: t0.next, medals: [] }), null);
});
