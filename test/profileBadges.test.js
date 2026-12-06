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

test('/profile shows a badges embed with the patch image under the profile', async () => {
  const res = await t.interact(slashCommand('profile'));
  assert.equal((await res.json()).type, 5);
  for (let i = 0; i < 150 && !webhookPosts.length; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(webhookPosts.length, 1);
  const [profile, badges] = webhookPosts[0].embeds;
  assert.match(profile.title, /Me/);
  assert.equal(badges.title, '🎖️ Badges');
  assert.equal(badges.image.url, 'attachment://badges.png');
  assert.match(badges.description, /7 months/);
  assert.match(badges.description, /🥇 ×1/);
  assert.match(badges.description, /Next badge: 9 months in 2 months/);
  assert.equal(webhookPosts[0].file.name, 'badges.png');
  const png = Buffer.from(await webhookPosts[0].file.arrayBuffer());
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  // Missing months of the trainer's own club are filled after the reply, not before it.
  for (let i = 0; i < 100 && !monthRequests.length; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.ok(monthRequests.every((url) => url.includes(`circle_id=${OWN_CLUB}`)));
});

test('badge caption and patches', async () => {
  const { badgeCaption, badgePatches, buildBadgeEmbed } = await import('../scripts/badgeImage.js');
  const { tenureBadges } = await import('../scripts/clubMedals.js');
  const t13 = tenureBadges(13);
  const badges = { networkMonths: 13, tenure: t13.earned, nextTenure: t13.next, medals: [{ place: 2 }, { place: 2 }, { place: 3 }] };
  assert.deepEqual(badgePatches(badges).map((p) => [p.band, p.count || 0, Boolean(p.locked)]), [
    ['3M', 0, false], ['6M', 0, false], ['9M', 0, false], ['1Y', 0, false], ['2nd', 2, false], ['3rd', 1, false], ['2Y', 0, true],
  ]);
  assert.equal(badgeCaption(badges), "**1 year 1 month** in this server's clubs\n🥈 ×2  🥉 ×1\n-# Next badge: 2 years in 11 months");
  // Nothing earned yet: no embed at all, even with a next badge to show.
  const t0 = tenureBadges(1);
  assert.equal(buildBadgeEmbed({ networkMonths: 1, tenure: [], nextTenure: t0.next, medals: [] }), null);
  assert.equal(buildBadgeEmbed({ networkMonths: 1, tenure: [], nextTenure: t0.next, medals: [] }, { image: false }), null);
  // Without an image (select menu replies) the caption still comes through.
  assert.match(buildBadgeEmbed(badges, { image: false }).embed.description, /1 year 1 month/);
});
