import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GUILD_ID, USER_ID, slashCommand, startTestServer } from './helpers.js';

const CHANNEL_MESSAGE = 4;
const EPHEMERAL = 64;
const DAY_MS = 24 * 60 * 60 * 1000;

let t;
let premium;
let db;
before(async () => {
  t = await startTestServer();
  premium = await import('../scripts/premium.js');
  db = await import('../scripts/clubDatabase.js');
});
after(async () => { await t.close(); });

async function send(body) {
  const res = await t.interact(body);
  assert.equal(res.status, 200, `expected 200, got ${res.status}`);
  return res.json();
}

function buttonClick(customId, { userId = USER_ID, guildId = GUILD_ID } = {}) {
  const body = slashCommand('unused', [], { userId, guildId });
  return { ...body, type: 3, data: { custom_id: customId, component_type: 2 } };
}

/** A guild id whose snowflake says it was created `ageMs` ago. */
function guildIdAged(ageMs) {
  return String((BigInt(Date.now() - ageMs) - 1420070400000n) << 22n);
}

const buttons = (body) => body.data.components.flatMap((row) => row.components);

function fakeMembers(count, extraViewerId) {
  const members = Array.from({ length: count }, (_, i) => ({ viewer_id: String(9000 + i) }));
  if (extraViewerId) members[0].viewer_id = String(extraViewerId);
  return members;
}

const countAll = (members) => members.length;

describe('/premium page', () => {
  test('shows the price, this server id and a trial button on a free server', async () => {
    const body = await send(slashCommand('premium'));
    assert.equal(body.type, CHANNEL_MESSAGE);
    assert.equal(body.data.flags, EPHEMERAL);
    const text = body.data.embeds[0].description;
    assert.match(text, /\$5\/month per server/);
    assert.match(text, /free\*\* plan/);
    assert.ok(text.includes(GUILD_ID), 'server id is shown for the Ko-fi message');
    const ids = buttons(body).map((b) => b.custom_id || b.url);
    assert.ok(ids.includes(premium.PREMIUM_TRIAL_ID));
    assert.ok(ids.some((id) => /ko-fi\.com/.test(id)));
  });

  test('the "See premium" button opens the same page', async () => {
    const body = await send(buttonClick(premium.PREMIUM_INFO_ID));
    assert.equal(body.type, CHANNEL_MESSAGE);
    assert.match(body.data.embeds[0].title, /Premium/);
  });
});

describe('premium upsell', () => {
  test('a free server using a mine alarm gets an upsell, not a dead end', async () => {
    const body = await send(slashCommand('starttimer'));
    assert.equal(body.data.flags, EPHEMERAL);
    assert.match(body.data.embeds[0].title, /Mine alarms are a premium feature/);
    assert.ok(buttons(body).some((b) => b.custom_id === premium.PREMIUM_INFO_ID));
  });

  test('only Tazuna admins can start the trial', async () => {
    const body = await send(buttonClick(premium.PREMIUM_TRIAL_ID));
    assert.equal(body.type, CHANNEL_MESSAGE);
    assert.match(body.data.content, /tazuna-admin-role/);
  });
});

describe('trial eligibility', () => {
  const guild = guildIdAged(400 * DAY_MS);
  const user = '700000000000000007';
  const clubId = '111111';

  test('needs a registered club', async () => {
    const r = await premium.checkTrialEligibility(guild, user, { fetchCircle: async () => ({}), countActive: countAll });
    assert.equal(r.ok, false);
    assert.match(r.reason, /registerclub/);
  });

  test('refuses servers younger than 30 days', async () => {
    const young = guildIdAged(3 * DAY_MS);
    db.registerGuildClub(young, '222222', 'New Club');
    const r = await premium.checkTrialEligibility(young, user, { fetchCircle: async () => ({}), countActive: countAll });
    assert.equal(r.ok, false);
    assert.match(r.reason, /30 days/);
  });

  test('needs the person starting it to be linked and in one of the clubs', async () => {
    db.registerGuildClub(guild, clubId, 'Liberation');
    let r = await premium.checkTrialEligibility(guild, user, {
      fetchCircle: async () => ({ members: fakeMembers(20) }),
      countActive: countAll,
    });
    assert.match(r.reason, /\/register/);

    db.upsertUserLink({ discordUserId: user, viewerId: '5555', trainerName: 'Tester', circleId: clubId });
    r = await premium.checkTrialEligibility(guild, user, {
      fetchCircle: async () => ({ members: fakeMembers(20) }),
      countActive: countAll,
    });
    assert.match(r.reason, /isn’t in any club/);
  });

  test('needs an active club', async () => {
    const r = await premium.checkTrialEligibility(guild, user, {
      fetchCircle: async () => ({ members: fakeMembers(5, '5555') }),
      countActive: countAll,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /at least 10 active members/);
  });

  test('grants 14 days once, and the club can never trial again', async () => {
    const deps = { fetchCircle: async () => ({ members: fakeMembers(15, '5555') }), countActive: countAll };
    const r = await premium.checkTrialEligibility(guild, user, deps);
    assert.deepEqual(r, { ok: true, clubIds: [clubId] });

    const endsAt = premium.grantTrial(guild, user, r.clubIds);
    assert.equal(db.isPremiumGuild(guild), true);
    const state = premium.getPremiumState(guild);
    assert.equal(state.kind, 'trial');
    const days = (Date.parse(endsAt) - Date.now()) / DAY_MS;
    // Up to a day longer when it would end earlier on the 1st (see premiumEndsAt).
    assert.ok(days > 13.9 && days < 15, `trial length was ${days} days`);

    assert.match((await premium.checkTrialEligibility(guild, user, deps)).reason, /already has premium/);

    db.setGuildPremium(guild, false);
    assert.match((await premium.checkTrialEligibility(guild, user, deps)).reason, /already used its free trial/);

    // Same club registered on a fresh server: still blocked.
    const otherGuild = guildIdAged(200 * DAY_MS);
    db.registerGuildClub(otherGuild, clubId, 'Liberation');
    assert.match((await premium.checkTrialEligibility(otherGuild, user, deps)).reason, /Liberation\*\* already used a free trial/);
  });

  test('a paid extension after the trial shows as paid, not trial', () => {
    const guild2 = guildIdAged(100 * DAY_MS);
    db.registerGuildClub(guild2, '333333', 'Paid Club');
    premium.grantTrial(guild2, user, ['333333']);
    assert.equal(premium.getPremiumState(guild2).kind, 'trial');
    db.updatePremiumGuild(guild2, { extendMonth: true });
    assert.equal(premium.getPremiumState(guild2).kind, 'paid');
  });
});

describe('premium end date on the 1st', () => {
  const guild = guildIdAged(120 * DAY_MS);
  // The 1st, at least a month away, so the store doesn't expire it.
  const now = new Date();
  const first = (hourUtc7, minute = 0) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1, hourUtc7 - 7, minute)).toISOString();

  test('an end earlier on the 1st runs until 22:00 UTC+7, other dates are kept', () => {
    assert.equal(db.premiumEndsAt('2026-12-31T17:00:00.000Z'), '2027-01-01T15:00:00.000Z'); // 1st, 00:00
    assert.equal(db.premiumEndsAt('2027-01-01T14:59:00.000Z'), '2027-01-01T15:00:00.000Z'); // 1st, 21:59
    for (const kept of ['2026-12-31T16:59:00.000Z', '2027-01-01T15:00:00.000Z', '2027-01-01T16:30:00.000Z', '2027-01-15T05:00:00.000Z']) {
      assert.equal(db.premiumEndsAt(kept), kept);
    }
    assert.equal(db.premiumEndsAt(null), null);
    assert.equal(db.premiumEndsAt(''), null);
  });

  test('saving an end date applies it, and clearing the date still works', () => {
    assert.equal(db.updatePremiumGuild(guild, { enabled: true, endsAt: first(0) }).endsAt, first(22));
    assert.equal(db.updatePremiumGuild(guild, { endsAt: null }).endsAt, null);
    assert.equal(db.isPremiumGuild(guild), true);
  });

  test('covers end dates saved before this rule, and a trial still shows as a trial', () => {
    const raw = first(9, 30);
    const dataFile = (name) => path.join(process.env.TAZUNA_DATA_DIR, name);
    fs.writeFileSync(dataFile('premium-guilds.json'), JSON.stringify({ guildIds: [guild], records: { [guild]: { note: '', endsAt: raw } } }));
    fs.writeFileSync(dataFile('premium-trials.json'), JSON.stringify({ guilds: { [guild]: { endsAt: raw, clubIds: [] } }, clubs: {} }));
    assert.deepEqual(premium.getPremiumState(guild), { kind: 'trial', endsAt: first(22) });
  });
});
