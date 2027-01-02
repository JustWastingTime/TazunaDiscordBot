// The public club page: its title, the per-club daily gain, and card colors that follow the theme.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, sessionCookie, startTestServer } from './helpers.js';

const GUILD = '870000000000000001';
const CAMP = '555000001';
const TOP = '555000002';

let t;
let db;
let store;
let uma;

// Day 3 of a month as uma.moe reports it: yesterday_points is 0 and yesterday_rank is junk.
function fakeCircle(circleId) {
  const now = new Date().toISOString();
  const top = circleId === TOP;
  return {
    circle: {
      circle_id: Number(circleId),
      name: top ? 'TOPCLUB' : 'CAMPERS',
      live_rank: top ? 19 : 7650,
      monthly_rank: top ? 19 : 7650,
      yesterday_rank: top ? 1047 : 7876,
      live_points: top ? 872_104_303 : 21_287_612,
      monthly_point: top ? 464_538_741 : 12_157_562,
      yesterday_points: 0,
      last_updated: now,
      last_live_update: now,
    },
    members: [1, 2, 3].map((i) => ({
      viewer_id: Number(circleId) * 10 + i,
      trainer_name: `Trainer ${i}`,
      daily_fans: [1_000_000, 1_000_000 + i * 900_000],
      last_updated: now,
    })),
  };
}

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'test-key';
  db = await import('../scripts/clubDatabase.js');
  store = await import('../scripts/dashboardStore.js');
  uma = await import('../scripts/dashboardUma.js');
  const offline = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const circle = url.match(/uma\.moe\/api\/v4\/circles\?circle_id=(\d+)/);
    if (circle) return json(fakeCircle(circle[1]));
    if (/discord\.com\/api\/v10\/guilds\/\d+$/.test(url)) return json({ id: GUILD, name: 'Falena Family' });
    return offline(input, init);
  };
  const premium = await t.request(`/api/admin/premium/${GUILD}`, {
    method: 'PUT',
    headers: { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'content-type': 'application/json', 'x-tazuna-admin': '1' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(premium.status, 200);
  db.registerGuildClub(GUILD, CAMP, 'CAMPERS');
  db.registerGuildClub(GUILD, TOP, 'TOPCLUB');
  // CAMPERS is first in the order and has promotion turned off; it used to become the page title.
  await store.upsertClubSettings(GUILD, CAMP, { sortOrder: 0, promotionEnabled: false, cardColor: '#3a2a32', cardColor2: '#4a3540' });
  await store.upsertClubSettings(GUILD, TOP, { sortOrder: 1, cardColor: '#123456', cardColor2: '#654321' });
});
after(async () => { await t.close(); });

const owner = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'x-tazuna-guild': GUILD };

async function publicPage() {
  const res = await t.request(`/api/public/dashboard?guild=${GUILD}`);
  assert.equal(res.status, 200);
  return res.json();
}

async function saveSiteName(siteName) {
  const res = await t.request('/api/clubs', {
    method: 'PUT',
    headers: { ...owner, 'content-type': 'application/json' },
    body: JSON.stringify({ site: true, siteName }),
  });
  return { status: res.status, body: await res.json() };
}

describe('public club page', () => {
  test('the title is the Discord server name until staff name the site', async () => {
    const body = await publicPage();
    assert.equal(body.site.title, 'Falena Family');
  });

  test('a site name set in Settings becomes the title, and clearing it goes back', async () => {
    const saved = await saveSiteName('  Falena   Clubs ');
    assert.equal(saved.status, 200);
    assert.equal(saved.body.siteName, 'Falena Clubs');
    assert.equal((await publicPage()).site.title, 'Falena Clubs');
    const cleared = await saveSiteName('');
    assert.equal(cleared.body.siteName, '');
    assert.equal((await publicPage()).site.title, 'Falena Family');
    assert.equal((await saveSiteName('x'.repeat(61))).status, 400);
  });

  test('since yesterday is the gain since the last daily tally, not the whole month', async () => {
    const { clubs } = await publicPage();
    const top = clubs.find((club) => club.circleId === TOP);
    assert.equal(top.monthlyFans, 872_104_303);
    assert.equal(top.fansSinceYesterday, 872_104_303 - 464_538_741);
    assert.equal(top.rankDelta, null, 'yesterday_rank from an empty snapshot is not a rank change');
  });

  test('the old Pick colors default no longer pins a card to Blossom', async () => {
    const { clubs } = await publicPage();
    const camp = clubs.find((club) => club.circleId === CAMP);
    const top = clubs.find((club) => club.circleId === TOP);
    assert.equal(camp.cardColor, null);
    assert.equal(camp.cardColor2, null);
    assert.equal(top.cardColor, '#123456');
    assert.equal(top.cardColor2, '#654321');
  });
});

describe('clubDailyFigures', () => {
  test("shows no fan total while uma.moe still serves last month's", () => {
    assert.deepEqual(
      uma.clubDailyFigures({ live_points: null, monthly_point: 900, last_month_point: 900, yesterday_points: 900, yesterday_rank: 82 }),
      { monthlyFans: null, fansSinceYesterday: null, yesterdayRank: null },
    );
  });

  test('uses yesterday_points only when there is no tally total', () => {
    assert.deepEqual(
      uma.clubDailyFigures({ live_points: 500, yesterday_points: 300, yesterday_rank: 12 }),
      { monthlyFans: 500, fansSinceYesterday: 200, yesterdayRank: 12 },
    );
    assert.deepEqual(
      uma.clubDailyFigures({ live_points: 500, monthly_point: 450, yesterday_points: 300, yesterday_rank: 12 }),
      { monthlyFans: 500, fansSinceYesterday: 50, yesterdayRank: 12 },
    );
    assert.deepEqual(uma.clubDailyFigures({}), { monthlyFans: null, fansSinceYesterday: null, yesterdayRank: null });
  });
});
