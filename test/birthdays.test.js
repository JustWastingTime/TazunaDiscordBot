// Birthday wishes: registering, the lock, the dashboard and the daily wish tick.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { autocomplete, OWNER_ID, sessionCookie, slashCommand, startTestServer } from './helpers.js';

const GUILD = '870000000000000001';
const OTHER_PREMIUM = '870000000000000002';
const FREE_GUILD = '870000000000000003';
const CHANNEL = '880000000000000001';
const OTHER_CHANNEL = '880000000000000002';
const EPHEMERAL = 64;

let t;
let bd;
let db;
let oshi;
const posts = [];

before(async () => {
  t = await startTestServer();
  bd = await import('../scripts/birthdays.js');
  db = await import('../scripts/clubDatabase.js');
  oshi = await import('../scripts/oshi.js');
  const offline = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (/discord\.com\/api\/v10\/guilds\/\d+\/channels$/.test(url)) {
      return json([{ id: CHANNEL, type: 0, name: 'birthdays', position: 0 }]);
    }
    if (/discord\.com\/api\/v10\/channels\/\d+\/messages/.test(url)) {
      posts.push({ url, body: JSON.parse(init.body) });
      return json({ id: '890000000000000001' });
    }
    return offline(input, init);
  };
  for (const guild of [GUILD, OTHER_PREMIUM]) {
    const res = await t.request(`/api/admin/premium/${guild}`, {
      method: 'PUT',
      headers: { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'content-type': 'application/json', 'x-tazuna-admin': '1' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(res.status, 200);
  }
  // User 2 is /registered to a club that both premium servers have.
  db.registerGuildClub(GUILD, '777000001', 'Birthday Club');
  db.registerGuildClub(OTHER_PREMIUM, '777000001', 'Birthday Club');
  db.registerGuildClub(OTHER_PREMIUM, '777000002', 'Other Club');
  db.upsertUserLink({ discordUserId: '810000000000000002', viewerId: '5550001', trainerName: 'Two', circleId: '777000001', circleName: 'Birthday Club' });
  db.upsertUserLink({ discordUserId: '810000000000000005', viewerId: '5550005', trainerName: 'Five', circleId: '777000099', circleName: 'Elsewhere' });
});
after(async () => { await t.close(); });

async function send(body) {
  const res = await t.interact(body);
  assert.equal(res.status, 200);
  return res.json();
}

const sub = (name, options = []) => [{ type: 1, name, options }];
const opt = (name, value, type = 4) => ({ name, type, value });

describe('dates', () => {
  test('validates month and day, and allows Feb 29', () => {
    assert.deepEqual(bd.validateBirthday(3, null), { ok: true, month: 3, day: null });
    assert.deepEqual(bd.validateBirthday(2, 29), { ok: true, month: 2, day: 29 });
    assert.equal(bd.validateBirthday(4, 31).ok, false);
    assert.equal(bd.validateBirthday(13, 1).ok, false);
  });

  test('Feb 29 birthdays are wished on Feb 28 in other years', () => {
    const leapling = { month: 2, day: 29 };
    assert.equal(bd.isBirthdayOn(leapling, { year: 2027, month: 2, day: 28 }), true);
    assert.equal(bd.isBirthdayOn(leapling, { year: 2028, month: 2, day: 28 }), false);
    assert.equal(bd.isBirthdayOn(leapling, { year: 2028, month: 2, day: 29 }), true);
  });

  test('local date follows the server time zone', () => {
    const now = new Date('2026-03-13T18:30:00Z');
    assert.deepEqual(bd.localDate(now, 0), { year: 2026, month: 3, day: 13 });
    assert.deepEqual(bd.localDate(now, 7), { year: 2026, month: 3, day: 14 });
    assert.deepEqual(bd.localDate(new Date('2026-03-13T15:00:00Z')), { year: 2026, month: 3, day: 14 }, 'days count in JST by default');
  });
});

describe('/birthday', () => {
  test('free servers get the premium upsell', async () => {
    const body = await send(slashCommand('birthday', sub('set', [opt('month', 3), opt('day', 14)]), { guildId: FREE_GUILD, userId: '810000000000000001' }));
    assert.match(body.data.embeds[0].title, /premium feature/);
    assert.equal(bd.getBirthday('810000000000000001')?.month ?? null, null);
  });

  test('saves a birthday, then locks after one fix', async () => {
    const user = '810000000000000002';
    let body = await send(slashCommand('birthday', sub('set', [opt('month', 3), opt('day', 14)]), { guildId: GUILD, userId: user }));
    assert.equal(body.data.flags, EPHEMERAL);
    assert.match(body.data.content, /March 14/);
    assert.match(body.data.content, /\/oshi/);
    assert.ok(db.hasGambaWallet(user), 'a wallet is made for the gift');

    body = await send(slashCommand('birthday', sub('set', [opt('month', 3), opt('day', 15)]), { guildId: GUILD, userId: user }));
    assert.match(body.data.content, /Fixed/);
    body = await send(slashCommand('birthday', sub('set', [opt('month', 7)]), { guildId: GUILD, userId: user }));
    assert.match(body.data.content, /locked/);
    assert.deepEqual([bd.getBirthday(user).month, bd.getBirthday(user).day], [3, 15]);
  });

  test('/oshi picks, shows and clears an oshi', async () => {
    const user = '810000000000000002';
    let body = await send(slashCommand('oshi', [opt('uma', 'special week', 3)], { guildId: GUILD, userId: user }));
    assert.match(body.data.content, /Special Week/);
    assert.equal(bd.getBirthday(user).oshi, 'Special Week');
    body = await send(slashCommand('oshi', [], { guildId: GUILD, userId: user }));
    assert.match(body.data.content, /Your oshi is \*\*Special Week/);
    body = await send(slashCommand('oshi', [opt('uma', 'not an uma', 3)], { guildId: GUILD, userId: user }));
    assert.match(body.data.content, /couldn’t find/);
    assert.equal(bd.getBirthday(user).oshi, 'Special Week');
  });

  test('only members registered to one of this server’s clubs can save a birthday', async () => {
    let body = await send(slashCommand('birthday', sub('set', [opt('month', 5)]), { guildId: GUILD, userId: '810000000000000006' }));
    assert.match(body.data.content, /\/register/);
    body = await send(slashCommand('birthday', sub('set', [opt('month', 5)]), { guildId: GUILD, userId: '810000000000000005' }));
    assert.match(body.data.content, /Birthday Club/);
    assert.match(body.data.content, /Elsewhere/);
    assert.equal(bd.getBirthday('810000000000000005')?.month ?? null, null);
    assert.equal(bd.getBirthday('810000000000000006')?.month ?? null, null);
  });

  test('no fix after 24 hours', () => {
    const user = '810000000000000003';
    const start = Date.parse('2026-01-01T00:00:00Z');
    bd.registerBirthday({ discordUserId: user, guildId: GUILD, month: 5, now: start });
    const late = bd.registerBirthday({ discordUserId: user, guildId: GUILD, month: 6, now: start + bd.FIX_WINDOW_MS + 1 });
    assert.equal(late.status, 'locked');
  });

  test('the same birthday from another server adds that server', async () => {
    const user = '810000000000000002';
    const body = await send(slashCommand('birthday', sub('set', [opt('month', 3), opt('day', 15)]), { guildId: OTHER_PREMIUM, userId: user }));
    assert.match(body.data.content, /in this server too/);
    assert.deepEqual(bd.getBirthday(user).guildIds.sort(), [GUILD, OTHER_PREMIUM].sort());
  });

  test('oshi autocomplete lists uma names once each', async () => {
    const body = await send(autocomplete('oshi', 'uma', 'gold'));
    const names = body.data.choices.map((c) => c.name);
    assert.ok(names.includes('Gold Ship'));
    assert.equal(new Set(names).size, names.length);
  });

  test('list hides members who chose to be hidden', async () => {
    const hidden = '810000000000000004';
    bd.registerBirthday({ discordUserId: hidden, guildId: GUILD, month: 3, day: 2 });
    let body = await send(slashCommand('birthday', sub('list', [opt('month', 3)]), { guildId: GUILD }));
    assert.match(body.data.embeds[0].description, new RegExp(hidden));
    await send(slashCommand('birthday', sub('privacy', [opt('hide', true, 5)]), { guildId: GUILD, userId: hidden }));
    body = await send(slashCommand('birthday', sub('list', [opt('month', 3)]), { guildId: GUILD }));
    assert.doesNotMatch(body.data.embeds[0].description, new RegExp(hidden));
    assert.deepEqual(body.data.allowed_mentions, { parse: [] });
  });
});

describe('/setbirthdaychannel', () => {
  test('a Tazuna admin sets this channel', async () => {
    const body = await send({ ...slashCommand('setbirthdaychannel', [], { guildId: OTHER_PREMIUM, userId: OWNER_ID }), channel_id: OTHER_CHANNEL });
    assert.match(body.data.content, /birthday channel/);
    assert.equal(bd.getGuildBirthdaySettings(OTHER_PREMIUM).channelId, OTHER_CHANNEL);
  });

  test('warns when Tazuna can\'t manage webhooks there', async () => {
    const without = await send({ ...slashCommand('setbirthdaychannel', [], { guildId: OTHER_PREMIUM, userId: OWNER_ID }), channel_id: OTHER_CHANNEL, app_permissions: '2048' });
    assert.match(without.data.content, /Manage Webhooks/);
    const withIt = await send({ ...slashCommand('setbirthdaychannel', [], { guildId: OTHER_PREMIUM, userId: OWNER_ID }), channel_id: OTHER_CHANNEL, app_permissions: String((1n << 29n) | 2048n) });
    assert.doesNotMatch(withIt.data.content, /Manage Webhooks/);
  });

  test('free servers get the upsell', async () => {
    const body = await send({ ...slashCommand('setbirthdaychannel', [], { guildId: FREE_GUILD, userId: OWNER_ID }), channel_id: OTHER_CHANNEL });
    assert.match(body.data.embeds[0].title, /premium feature/);
  });
});

describe('dashboard', () => {
  const headers = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'x-tazuna-guild': GUILD, 'content-type': 'application/json' };
  const call = async (method, body) => {
    const res = await t.request('/api/birthdays', { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };

  test('staff set the channel and off switch', async () => {
    let res = await call('PUT', { settings: { channelId: OTHER_CHANNEL } });
    assert.equal(res.status, 400, 'a channel from another server is refused');
    res = await call('PUT', { settings: { channelId: CHANNEL, enabled: true } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.settings, { enabled: true, channelId: CHANNEL });
  });

  test('staff see and edit members, and can clear one', async () => {
    let res = await call('GET');
    const member = res.body.members.find((m) => m.discordId === '810000000000000002');
    assert.equal(member.oshi, 'Special Week');
    res = await call('PUT', { member: { discordId: '810000000000000002', month: 4, day: 1 } });
    assert.equal(res.status, 200);
    assert.deepEqual([bd.getBirthday('810000000000000002').month, bd.getBirthday('810000000000000002').day], [4, 1]);
    res = await call('PUT', { member: { discordId: '810000000000000099', month: 4 } });
    assert.equal(res.status, 400, 'members not in this server cannot be edited');
    res = await call('PUT', { member: { discordId: '810000000000000003', clear: true } });
    assert.equal(res.status, 200);
    assert.equal(bd.getBirthday('810000000000000003').month, null);
  });

  test('test wish posts without pinging', async () => {
    posts.length = 0;
    const res = await call('PUT', { test: true });
    assert.equal(res.status, 200);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body.allowed_mentions, { parse: [] });
  });
});

describe('daily tick', () => {
  test('wishes on the day, wishes month-only members one by one on the 1st, and gifts once a year', async () => {
    const dated = '820000000000000001';
    const monthOnly = '820000000000000002';
    const left = '820000000000000003';
    bd.updateGuildBirthdaySettings(GUILD, { channelId: CHANNEL, enabled: true });
    bd.updateGuildBirthdaySettings(OTHER_PREMIUM, { channelId: OTHER_CHANNEL, enabled: true });
    bd.updateGuildBirthdaySettings(FREE_GUILD, { channelId: OTHER_CHANNEL, enabled: true });
    bd.registerBirthday({ discordUserId: dated, guildId: GUILD, month: 8, day: 1 });
    bd.registerBirthday({ discordUserId: dated, guildId: OTHER_PREMIUM, month: 8, day: 1 });
    oshi.setOshi(dated, 'Gold Ship');
    bd.registerBirthday({ discordUserId: monthOnly, guildId: GUILD, month: 8 });
    bd.registerBirthday({ discordUserId: left, guildId: GUILD, month: 8 });

    const sent = [];
    const credits = [];
    let nextId = 1;
    const deps = {
      isPremium: (g) => db.isPremiumGuild(g),
      send: async (channelId, payload) => { sent.push({ channelId, payload }); return { id: String(nextId++) }; },
      edit: async () => {},
      remove: async () => {},
      isMember: async (_g, u) => u !== left,
      credit: (u, coins) => { credits.push([u, coins]); },
      characters: [{ id: '100701 - Gold Ship', character_name: 'Gold Ship', type: 'Original', thumbnail: 'https://example.test/gs.png' }],
    };
    const now = new Date('2026-07-31T15:10:00Z'); // Aug 1, 00:10 JST
    const summary = await bd.runBirthdayTick(now, deps);
    assert.equal(summary.wished, 2, 'own post in both premium servers');
    assert.equal(summary.monthPosts, 1);
    assert.deepEqual(credits.sort(), [[dated, 500], [monthOnly, 300]].sort());

    const boards = sent.filter((s) => s.payload.embeds[0].title === '🎂 August birthdays');
    assert.equal(boards.length, 2, 'a board in each premium channel');
    assert.equal(sent[0].payload.embeds[0].title, '🎂 August birthdays', 'the board is posted first');
    const wishes = sent.filter((s) => s.payload.embeds[0].title.includes('Happy birthday!'));
    assert.equal(wishes[0].payload.embeds[0].author.name, 'Gold Ship has a message for you');
    assert.equal(wishes[0].payload.embeds[0].thumbnail.url, 'https://gametora.com/images/umamusume/characters/icons/chr_icon_1007.png');
    assert.match(wishes[0].payload.embeds[0].footer.text, /500/);
    assert.equal(wishes.filter((w) => w.payload.embeds[0].footer).length, 1, 'only one server shows the gift');

    const monthWishes = sent.filter((s) => s.payload.embeds[0].title === '🎂 Happy August birthday!');
    assert.equal(monthWishes.length, 1, 'one post per month-only member');
    assert.equal(monthWishes[0].payload.content, `Happy birthday month, <@${monthOnly}>! 🎉`);
    assert.deepEqual(monthWishes[0].payload.allowed_mentions, { users: [monthOnly] });
    assert.match(monthWishes[0].payload.embeds[0].footer.text, /\+300 GambaCoins from Tazuna/);
    assert.ok(!sent.some((s) => (s.payload.content || '').includes(left)));
    assert.ok(!bd.getBirthday(left).guildIds.includes(GUILD), 'members who left are dropped');
    assert.ok(!sent.some((s) => s.channelId === OTHER_CHANNEL && (s.payload.content || '').includes(monthOnly)));

    // Later the same day: nothing new.
    sent.length = 0;
    credits.length = 0;
    await bd.runBirthdayTick(new Date('2026-08-01T12:00:00Z'), deps); // still Aug 1 in JST
    assert.equal(sent.length, 0);
    assert.equal(credits.length, 0);
  });

  test('on the 1st, last month’s board and wishes are deleted and a new board is posted', async () => {
    const removed = [];
    const edited = [];
    let nextId = 100;
    const deps = {
      isPremium: () => true,
      send: async () => ({ id: String(nextId++) }),
      edit: async (channelId, messageId) => { edited.push(messageId); },
      remove: async (channelId, messageId) => { removed.push(messageId); },
      credit: () => {},
    };
    const before = bd.loadBirthdayStore().guilds[GUILD].board;
    assert.equal(before.monthKey, '2026-08');
    assert.ok(before.wishMessageIds.length >= 2, 'wishes are remembered for clean-up');

    // A change mid-month edits the board in place.
    bd.registerBirthday({ discordUserId: '820000000000000020', guildId: GUILD, month: 8, day: 20, displayName: 'New' });
    await bd.syncBirthdayBoard(GUILD, new Date('2026-08-10T03:00:00Z'), deps);
    assert.deepEqual(edited, [before.messageId]);

    await bd.runBirthdayTick(new Date('2026-08-31T15:05:00Z'), deps); // Sep 1 JST
    assert.ok(removed.includes(before.messageId));
    for (const id of before.wishMessageIds) assert.ok(removed.includes(id));
    const after = bd.loadBirthdayStore().guilds[GUILD].board;
    assert.equal(after.monthKey, '2026-09');
    assert.notEqual(after.messageId, before.messageId);
  });

  test('turned off or no channel means no posts', async () => {
    const user = '820000000000000010';
    bd.registerBirthday({ discordUserId: user, guildId: GUILD, month: 9, day: 9 });
    bd.updateGuildBirthdaySettings(GUILD, { enabled: false });
    const sent = [];
    await bd.runBirthdayTick(new Date('2026-09-09T05:00:00Z'), {
      isPremium: () => true,
      send: async (c, p) => { sent.push(p); return { id: 'x' }; },
      edit: async () => {},
      remove: async () => {},
      credit: () => {},
    });
    assert.equal(sent.filter((p) => (p.content || '').includes(user)).length, 0);
    bd.updateGuildBirthdaySettings(GUILD, { enabled: true });
  });

  test('the oshi uma posts its own wish through the webhook, and Tazuna steps in when it can\'t', async () => {
    const user = '820000000000000030';
    const plain = '820000000000000031';
    bd.registerBirthday({ discordUserId: user, guildId: GUILD, month: 10, day: 3 });
    bd.registerBirthday({ discordUserId: plain, guildId: GUILD, month: 10, day: 3 });
    oshi.setOshi(user, 'Gold Ship');
    const characters = [{ id: '100701 - Gold Ship', character_name: 'Gold Ship', type: 'Original', thumbnail: 'https://example.test/gs.png' }];
    const sent = [];
    const asUma = [];
    const removedAs = [];
    let nextId = 500;
    const deps = {
      isPremium: () => true,
      send: async (c, p) => { sent.push(p); return { id: String(nextId++) }; },
      sendAs: async (c, p, persona) => { asUma.push({ p, persona }); return { id: String(nextId++) }; },
      edit: async () => {},
      remove: async () => {},
      removeAs: async (c, id) => { removedAs.push(id); },
      credit: () => {},
      characters,
    };
    await bd.runBirthdayTick(new Date('2026-10-02T15:05:00Z'), deps); // Oct 3 JST
    assert.equal(asUma.length, 1, 'only the member with an oshi gets an uma post');
    assert.deepEqual(asUma[0].persona, { username: 'Gold Ship', avatarUrl: 'https://gametora.com/images/umamusume/characters/icons/chr_icon_1007.png' });
    const embed = asUma[0].p.embeds[0];
    assert.equal(embed.author, undefined, 'the poster already says who it is');
    assert.equal(embed.thumbnail, undefined);
    assert.equal(asUma[0].p.content, `Happy birthday, <@${user}>! 🎉`);
    assert.ok(sent.some((p) => (p.content || '').includes(plain)), 'members without an oshi still hear from Tazuna');
    const board = bd.loadBirthdayStore().guilds[GUILD].board;
    assert.equal(board.personaWishIds.length, 1);

    // Next month the uma's post is removed through the webhook.
    await bd.runBirthdayTick(new Date('2026-10-31T15:05:00Z'), deps); // Nov 1 JST
    assert.deepEqual(removedAs, board.personaWishIds);

    // No Manage Webhooks: Tazuna posts it with the portrait in the embed.
    const fallback = await bd.postBirthdayWish(CHANNEL, { discordUserId: user, oshi: 'Gold Ship', year: 2026, characters }, {
      sendAs: async () => { const e = new Error('Missing Permissions'); e.status = 403; throw e; },
      send: async (c, p) => { sent.push(p); return { id: '999' }; },
    });
    assert.deepEqual(fallback, { id: '999', asPersona: false });
    const last = sent.at(-1).embeds[0];
    assert.equal(last.author.name, 'Gold Ship has a message for you');
    assert.equal(last.thumbnail.url, 'https://gametora.com/images/umamusume/characters/icons/chr_icon_1007.png');
  });

  test('late sign-ups get a belated wish once, and the board leaves out oshis', async () => {
    const late = '820000000000000040';
    const lateMonth = '820000000000000041';
    const early = '820000000000000042';
    const deps = {
      isPremium: () => true,
      send: async (c, p) => { sent.push(p); return { id: String(Math.random()) }; },
      edit: async () => {},
      remove: async () => {},
      credit: (u, coins) => { credits.push([u, coins]); },
    };
    const sent = [];
    const credits = [];
    // Dec 1: the month-only post goes out for the early member.
    bd.registerBirthday({ discordUserId: early, guildId: GUILD, month: 12, now: Date.parse('2026-11-20T00:00:00Z') });
    await bd.runBirthdayTick(new Date('2026-11-30T15:05:00Z'), deps); // Dec 1 JST
    assert.ok(sent.some((p) => (p.content || '').includes(early)));

    // Dec 6: one saves Dec 4 (already passed), another saves month only.
    bd.registerBirthday({ discordUserId: late, guildId: GUILD, month: 12, day: 4, now: Date.parse('2026-12-06T01:00:00Z') });
    bd.registerBirthday({ discordUserId: lateMonth, guildId: GUILD, month: 12, now: Date.parse('2026-12-06T01:00:00Z') });
    oshi.setOshi(late, 'Gold Ship');
    sent.length = 0;
    credits.length = 0;
    await bd.runBirthdayTick(new Date('2026-12-06T02:00:00Z'), deps);
    const belated = sent.find((p) => (p.content || '').includes(late));
    assert.equal(belated.content, `Happy belated birthday, <@${late}>! 🎉`);
    assert.equal(belated.embeds[0].title, '🎂 Happy belated birthday!');
    const month = sent.find((p) => (p.content || '').includes(lateMonth));
    assert.equal(month.content, `Happy birthday month, <@${lateMonth}>! 🎉`);
    assert.ok(!sent.some((p) => (p.content || '').includes(early)), 'the 1st\'s month-only members are not wished again');
    assert.deepEqual(credits.sort(), [[late, 500], [lateMonth, 300]].sort());

    const board = bd.buildBoardMessage(GUILD, bd.localDate(new Date('2026-12-06T02:00:00Z')));
    assert.match(board.embeds[0].description, new RegExp(`\\*\\*Dec 4\\*\\* · <@${late}>`));
    assert.doesNotMatch(board.embeds[0].description, /Gold Ship/);

    sent.length = 0;
    await bd.runBirthdayTick(new Date('2026-12-06T03:00:00Z'), deps);
    assert.ok(!sent.some((p) => (p.content || '').includes(late) || (p.content || '').includes(lateMonth)), 'only once');
  });

  test('every uma in character.json has birthday lines', async () => {
    const { default: cache } = await import('../scripts/githubCache.js');
    const quotes = bd.loadBirthdayQuotes();
    const missing = oshi.oshiNames(cache.characters).filter((name) => !quotes[name]?.length);
    assert.deepEqual(missing, []);
  });
});
