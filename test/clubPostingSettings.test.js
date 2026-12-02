// Leaderboard format (image/embed) and the monthly report channel, from the dashboard
// Settings page and the bot's own data layer.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, sessionCookie, startTestServer } from './helpers.js';

const GUILD = '830000000000000001';
const FREE_GUILD = '830000000000000002';
const CIRCLE = '444444444';
const BOARD_CHANNEL = '840000000000000001';
const REPORT_CHANNEL = '840000000000000002';
const OTHER_SERVER_CHANNEL = '840000000000000099';

let t;
let db;
let service;
const discordCalls = [];

function fakeCircle() {
  const now = new Date().toISOString();
  return {
    circle: { circle_id: Number(CIRCLE), name: 'Posting Club', live_rank: 50, last_updated: now },
    members: [1, 2, 3].map((i) => ({
      viewer_id: i,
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
  service = await import('../scripts/clubService.js');
  const offline = globalThis.fetch;
  let nextMessage = 1;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('uma.moe/api/v4/circles?circle_id=')) return json(fakeCircle());
    if (/discord\.com\/api\/v10\/guilds\/\d+\/channels$/.test(url)) {
      return json([
        { id: '850000000000000001', type: 4, name: 'Club', position: 1 },
        { id: REPORT_CHANNEL, type: 0, name: 'reports', parent_id: '850000000000000001', position: 2 },
        { id: BOARD_CHANNEL, type: 0, name: 'leaderboard', parent_id: '850000000000000001', position: 1 },
        { id: '840000000000000003', type: 5, name: 'news', position: 0 },
        { id: '840000000000000004', type: 2, name: 'Voice', position: 3 },
      ]);
    }
    if (/discord\.com\/api\/v10\/channels\/\d+\/messages/.test(url)) {
      discordCalls.push({ method: init.method || 'GET', url });
      if ((init.method || 'GET') === 'POST') return json({ id: `86000000000000000${nextMessage++}` });
      return json({});
    }
    return offline(input, init);
  };

  // A premium club network with one registered club.
  const premium = await t.request(`/api/admin/premium/${GUILD}`, {
    method: 'PUT',
    headers: { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'content-type': 'application/json', 'x-tazuna-admin': '1' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(premium.status, 200);
  db.registerGuildClub(GUILD, CIRCLE, 'Posting Club');
  db.registerGuildClub(FREE_GUILD, CIRCLE, 'Posting Club');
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

describe('settings data', () => {
  test('defaults: image format, report follows the leaderboard channel', () => {
    const settings = db.getGuildClubSettings(GUILD, CIRCLE);
    assert.equal(settings.leaderboardFormat, 'image');
    assert.equal(settings.reportChannelId, null);
  });

  test('report targets use the report channel, then the board channel, and skip "off"', () => {
    db.upsertLeaderboardChannel({ guildId: FREE_GUILD, circleId: CIRCLE, channelId: '1111111111', messageId: '1' });
    const find = () => db.listMonthlyReportTargets().find((row) => row.guildId === FREE_GUILD);
    assert.equal(find().channelId, '1111111111');
    db.updateGuildClubSettings(FREE_GUILD, CIRCLE, { reportChannelId: '2222222222' });
    assert.equal(find().channelId, '2222222222');
    db.updateGuildClubSettings(FREE_GUILD, CIRCLE, { reportChannelId: 'off' });
    assert.equal(find(), undefined);
    db.updateGuildClubSettings(FREE_GUILD, CIRCLE, { reportChannelId: null });
    assert.equal(find().channelId, '1111111111');
    db.removeLeaderboardChannelsForClub(FREE_GUILD, CIRCLE);
  });

  test('a report channel works without a leaderboard channel', () => {
    db.updateGuildClubSettings(FREE_GUILD, CIRCLE, { reportChannelId: '3333333333' });
    assert.equal(db.listMonthlyReportTargets().find((row) => row.guildId === FREE_GUILD).channelId, '3333333333');
    db.updateGuildClubSettings(FREE_GUILD, CIRCLE, { reportChannelId: null });
  });
});

describe('leaderboard format', () => {
  test('premium clubs get the image unless they pick the embed', async () => {
    let pkg = await service.buildLeaderboardPackage(CIRCLE, { guildId: GUILD });
    assert.ok(pkg.image, 'image by default on premium');
    db.updateGuildClubSettings(GUILD, CIRCLE, { leaderboardFormat: 'embed' });
    pkg = await service.buildLeaderboardPackage(CIRCLE, { guildId: GUILD });
    assert.equal(pkg.image, null);
    assert.deepEqual(service.leaderboardMessagePayload(pkg).embeds, [pkg.embed]);
    db.updateGuildClubSettings(GUILD, CIRCLE, { leaderboardFormat: 'image' });
  });

  test('free servers always get the embed', async () => {
    const pkg = await service.buildLeaderboardPackage(CIRCLE, { guildId: FREE_GUILD });
    assert.equal(pkg.image, null);
  });
});

describe('dashboard Settings API', () => {
  test('GET /api/clubs reports premium and each club’s posting settings', async () => {
    const { status, body } = await call('GET', '/api/clubs');
    assert.equal(status, 200);
    assert.equal(body.premium, true);
    const club = body.clubs.find((c) => c.circleId === CIRCLE);
    assert.equal(club.leaderboardFormat, 'image');
    assert.equal(club.reportChannelId, null);
  });

  test('lists text and announcement channels in Discord order', async () => {
    const { status, body } = await call('GET', '/api/clubs/channels');
    assert.equal(status, 200);
    assert.deepEqual(body.channels.map((c) => c.name), ['news', 'leaderboard', 'reports']);
    assert.equal(body.channels[1].category, 'Club');
  });

  test('saves the format and report channel', async () => {
    const { status, body } = await call('PUT', '/api/clubs', {
      leaderboard: true, circleId: CIRCLE, leaderboardFormat: 'embed', reportChannelId: REPORT_CHANNEL,
    });
    assert.equal(status, 200);
    assert.equal(body.leaderboardFormat, 'embed');
    assert.equal(body.reportChannelId, REPORT_CHANNEL);
    // Columns were not sent, so they keep their values.
    assert.equal(body.showTotal, true);
    const off = await call('PUT', '/api/clubs', { leaderboard: true, circleId: CIRCLE, reportChannelId: 'off' });
    assert.equal(off.body.reportChannelId, 'off');
    const reset = await call('PUT', '/api/clubs', { leaderboard: true, circleId: CIRCLE, reportChannelId: null, leaderboardFormat: 'image' });
    assert.equal(reset.body.reportChannelId, null);
    assert.equal(reset.body.leaderboardFormat, 'image');
  });

  test('refuses channels from another server', async () => {
    const res = await call('PUT', '/api/clubs', { leaderboard: true, circleId: CIRCLE, reportChannelId: OTHER_SERVER_CHANNEL });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /not a text channel in this server/);
  });

  test('posts the leaderboard in a channel and removes the old copy when it moves', async () => {
    discordCalls.length = 0;
    const first = await call('PUT', '/api/clubs', { leaderboard: true, circleId: CIRCLE, leaderboardChannelId: BOARD_CHANNEL });
    assert.equal(first.status, 200);
    assert.equal(first.body.leaderboardChannelId, BOARD_CHANNEL);
    assert.ok(discordCalls.some((c) => c.method === 'POST' && c.url.includes(`/channels/${BOARD_CHANNEL}/messages`)));

    discordCalls.length = 0;
    const moved = await call('PUT', '/api/clubs', { leaderboard: true, circleId: CIRCLE, leaderboardChannelId: REPORT_CHANNEL });
    assert.equal(moved.body.leaderboardChannelId, REPORT_CHANNEL);
    assert.ok(discordCalls.some((c) => c.method === 'POST' && c.url.includes(`/channels/${REPORT_CHANNEL}/messages`)));
    assert.ok(discordCalls.some((c) => c.method === 'DELETE' && c.url.includes(`/channels/${BOARD_CHANNEL}/messages/`)));
  });

  test('unknown clubs are a 404', async () => {
    const res = await call('PUT', '/api/clubs', { leaderboard: true, circleId: '999', showTotal: false });
    assert.equal(res.status, 404);
  });
});

describe('/club settings panel', () => {
  test('shows the format and report rows, and the buttons change the settings', async () => {
    const ui = await import('../scripts/clubSettingsUi.js');
    const panel = await ui.buildClubSettingsPanel(GUILD, OWNER_ID, CIRCLE);
    assert.equal(panel.components.length, 4);
    const [format, reportOff] = panel.components[2].components;
    assert.equal(format.label, 'Use text embed');
    assert.equal(panel.components[3].components[0].type, 8, 'channel select');

    const run = (customId, values) => ui.runClubSettingsComponentAction(
      ui.parseClubSettingsComponent(customId, values),
      { userId: OWNER_ID },
    );
    await run(format.custom_id);
    assert.equal(db.getGuildClubSettings(GUILD, CIRCLE).leaderboardFormat, 'embed');
    await run(reportOff.custom_id);
    assert.equal(db.getGuildClubSettings(GUILD, CIRCLE).reportChannelId, 'off');
    await run(panel.components[3].components[0].custom_id, [REPORT_CHANNEL]);
    assert.equal(db.getGuildClubSettings(GUILD, CIRCLE).reportChannelId, REPORT_CHANNEL);
    await run(panel.components[3].components[0].custom_id, []);
    assert.equal(db.getGuildClubSettings(GUILD, CIRCLE).reportChannelId, null);
  });

  test('the image button is locked on free servers', async () => {
    const ui = await import('../scripts/clubSettingsUi.js');
    const panel = await ui.buildClubSettingsPanel(FREE_GUILD, OWNER_ID, CIRCLE);
    const format = panel.components[2].components[0];
    assert.equal(format.disabled, true);
    assert.match(format.label, /Premium/);
  });
});
