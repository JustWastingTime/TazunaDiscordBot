// The dashboard's Requirements and the bot's /club target are one setting: what Staff Settings
// shows and saves is what /leaderboard and the posted board use.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, sessionCookie, startTestServer } from './helpers.js';
import { getPeriodElapsedDays } from '../scripts/dashboardPerformance.js';

const GUILD = '870000000000000001';
const FOLLOWING = '555000001';
const FIXED = '555000002';
const LEGACY = '555000003';

let t;
let db;
let service;
let store;

before(async () => {
  t = await startTestServer();
  process.env.UMA_API_KEY = 'test-key';
  db = await import('../scripts/clubDatabase.js');
  service = await import('../scripts/clubService.js');
  store = await import('../scripts/dashboardStore.js');
  const offline = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.includes('uma.moe/api/v4/circles/rank-thresholds')) {
      // Minimum fans grow with the days elapsed, so the steady target is the same on any day of
      // the month (a fixed minimum made the S target drop under 8.47M late in the month).
      const elapsed = Math.max(1, getPeriodElapsedDays(new Date()) ?? 1);
      return new Response(JSON.stringify({
        thresholds: ['SS', 'S+', 'S', 'A+'].map((name, i) => ({
          name,
          ranking_from: i * 10 + 1,
          ranking_to: i * 10 + 10,
          current_min_fans: Math.round((600_000_000 - i * 100_000_000) * elapsed),
          current_fans_per_day: 600_000_000 - i * 100_000_000,
          last_month_fans_per_day: 600_000_000 - i * 100_000_000,
        })),
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return offline(input, init);
  };
  const premium = await t.request(`/api/admin/premium/${GUILD}`, {
    method: 'PUT',
    headers: { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'content-type': 'application/json', 'x-tazuna-admin': '1' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(premium.status, 200);
  for (const id of [FOLLOWING, FIXED, LEGACY]) db.registerGuildClub(GUILD, id, `Club ${id}`);
});
after(async () => { await t.close(); });

const owner = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'x-tazuna-guild': GUILD };

async function call(method, pathname, body) {
  const res = await t.request(pathname, {
    method,
    headers: { ...owner, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function clubs() {
  const { status, body } = await call('GET', '/api/clubs');
  assert.equal(status, 200);
  return Object.fromEntries(body.clubs.map((club) => [club.circleId, club]));
}

function save(circleId, patch) {
  return call('PUT', `/api/clubs?circleId=${circleId}`, {
    name: `Club ${circleId}`,
    dailyTarget: 8_000_000,
    severeRatio: 0.5,
    inactiveDays: 3,
    promotionEnabled: true,
    dynamicRequirement: false,
    rankGrade: 's',
    cardColor: null,
    cardColor2: null,
    ...patch,
  });
}

async function botTarget(circleId) {
  return (await service.resolveClubTargetInfo(GUILD, circleId, null))?.dailyTarget ?? null;
}

describe('one shared club target', () => {
  test('a tier set from Discord shows on the dashboard as following the threshold, same number', async () => {
    db.setGuildClubTarget(GUILD, FOLLOWING, 'S');
    // An older dashboard save left its own fixed 8M behind; the bot's tier wins.
    await store.upsertClubSettings(GUILD, FOLLOWING, { dailyTarget: 8_476_324, dynamicRequirement: false, rankGrade: 's' });
    const club = (await clubs())[FOLLOWING];
    assert.equal(club.dynamicRequirement, true);
    assert.equal(club.targetTier, 'S');
    assert.equal(club.dailyTarget, Math.round(await botTarget(FOLLOWING)));
    // The tier's number depends on the day of the month, so only check it isn't the old fixed one.
    assert.notEqual(club.dailyTarget, 8_476_324);
  });

  test('ticking the threshold on the dashboard sets the bot to that tier, and it stays ticked', async () => {
    const { status } = await save(FIXED, { dynamicRequirement: true, rankGrade: 'aplus' });
    assert.equal(status, 200);
    assert.deepEqual(db.getCircleTargetSettings(FIXED), { targetTier: 'A+', manualTarget: null });
    const club = (await clubs())[FIXED];
    assert.equal(club.dynamicRequirement, true);
    assert.equal(club.targetTier, 'A+');
    assert.equal(club.dailyTarget, Math.round(await botTarget(FIXED)));
  });

  test('unticking saves the number as the bot target', async () => {
    const { status } = await save(FIXED, { dynamicRequirement: false, dailyTarget: 7_000_000 });
    assert.equal(status, 200);
    assert.deepEqual(db.getCircleTargetSettings(FIXED), { targetTier: null, manualTarget: 7_000_000 });
    const club = (await clubs())[FIXED];
    assert.equal(club.dynamicRequirement, false);
    assert.equal(club.dailyTarget, 7_000_000);
    assert.equal(await botTarget(FIXED), 7_000_000);
  });

  test('a manual target set from Discord shows on the dashboard', async () => {
    db.setGuildClubManualTarget(GUILD, FIXED, 6_500_000);
    const club = (await clubs())[FIXED];
    assert.equal(club.dynamicRequirement, false);
    assert.equal(club.dailyTarget, 6_500_000);
  });

  test('a club with no rank badge keeps the tier it follows', async () => {
    const { status } = await save(FOLLOWING, { dynamicRequirement: true, rankGrade: null });
    assert.equal(status, 200);
    assert.equal(db.getCircleTargetSettings(FOLLOWING).targetTier, 'S');
  });

  test('following the threshold with no tier at all asks for a rank', async () => {
    const { status, body } = await save(LEGACY, { dynamicRequirement: true, rankGrade: null });
    assert.equal(status, 400);
    assert.match(body.error, /club rank/);
  });
});
