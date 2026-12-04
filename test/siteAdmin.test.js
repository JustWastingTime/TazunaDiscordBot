// Club sites for premium servers: created with premium, URL names and site admins.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, USER_ID, sessionCookie, startTestServer } from './helpers.js';

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

const owner = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }) };
const adminHeaders = { ...owner, 'content-type': 'application/json', 'x-tazuna-admin': '1' };

async function call(method, pathname, body, headers = adminHeaders) {
  const res = await t.request(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

const GUILD_A = '810000000000000001';
const GUILD_B = '810000000000000002';
const SITE_OWNER = '820000000000000001';

describe('premium toggle creates the site', () => {
  test('turning premium on from admin creates a site record', async () => {
    let list = await call('GET', '/api/admin/premium', undefined, owner);
    assert.equal(list.body.guilds.some((g) => g.guildId === GUILD_A), false);

    const put = await call('PUT', `/api/admin/premium/${GUILD_A}`, { enabled: true });
    assert.equal(put.status, 200);
    assert.equal(put.body.hasSite, true);
    assert.equal(put.body.slug, GUILD_A);

    list = await call('GET', '/api/admin/premium', undefined, owner);
    const row = list.body.guilds.find((g) => g.guildId === GUILD_A);
    assert.equal(row.hasSite, true);
    assert.equal(row.slug, GUILD_A);
  });

  test('turning premium off keeps the site record (data is not lost)', async () => {
    const put = await call('PUT', `/api/admin/premium/${GUILD_A}`, { enabled: false });
    assert.equal(put.body.premium, false);
    assert.equal(put.body.hasSite, true);
    await call('PUT', `/api/admin/premium/${GUILD_A}`, { enabled: true });
  });
});

describe('site panel: URL name and site admins', () => {
  test('sets a URL name, which then resolves the dashboard', async () => {
    const put = await call('PUT', `/api/admin/premium/${GUILD_A}/site`, { slug: 'Dust Bunny!' });
    assert.equal(put.status, 200);
    assert.equal(put.body.slug, 'dust-bunny');
    assert.equal(put.body.path, '/g/dust-bunny');
    const dash = await call('GET', '/api/public/dashboard?guild=dust-bunny', undefined, {});
    assert.equal(dash.status, 200);
    assert.equal(dash.body.guildId, GUILD_A);
  });

  test('refuses reserved, digit-only, too short and taken names', async () => {
    for (const [slug, pattern] of [['staff', /reserved/], ['12345', /letter/], ['ab', /3 to 32/]]) {
      const res = await call('PUT', `/api/admin/premium/${GUILD_B}/site`, { slug });
      assert.equal(res.status, 400, slug);
      assert.match(res.body.error, pattern);
    }
    const taken = await call('PUT', `/api/admin/premium/${GUILD_B}/site`, { slug: 'dust-bunny' });
    assert.equal(taken.status, 409);
  });

  test('clearing the name goes back to the server ID', async () => {
    await call('PUT', `/api/admin/premium/${GUILD_B}/site`, { slug: 'temp-name' });
    const cleared = await call('PUT', `/api/admin/premium/${GUILD_B}/site`, { slug: '' });
    assert.equal(cleared.body.slug, null);
    assert.equal(cleared.body.path, `/g/${GUILD_B}`);
  });

  test('assigns site admins, who can then sign in as owners', async () => {
    const put = await call('PUT', `/api/admin/premium/${GUILD_A}/site`, {
      managers: [{ discordId: SITE_OWNER, label: 'Club lead', role: 'owner' }],
    });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.managers, [{ discordId: SITE_OWNER, label: 'Club lead', role: 'owner', clubIds: null }]);

    const bad = await call('PUT', `/api/admin/premium/${GUILD_A}/site`, { managers: [{ discordId: 'nope' }] });
    assert.equal(bad.status, 400);

    const me = await call('GET', `/api/auth/me?guild=${GUILD_A}`, undefined, {
      cookie: sessionCookie({ discordId: SITE_OWNER, username: 'lead' }),
    });
    assert.equal(me.status, 200);
    assert.equal(me.body.user.isOwner, true);
  });

  test('only the bot owner can use the site panel', async () => {
    const res = await call('PUT', `/api/admin/premium/${GUILD_A}/site`, { slug: 'hijack' }, {
      cookie: sessionCookie({ discordId: USER_ID, username: 'member' }),
      'content-type': 'application/json',
      'x-tazuna-admin': '1',
    });
    assert.equal(res.status, 403);
  });
});

describe('site owners rename their own URL', () => {
  const asSiteOwner = { cookie: sessionCookie({ discordId: SITE_OWNER, username: 'lead' }), 'content-type': 'application/json' };

  test('an assigned owner can rename from Settings', async () => {
    const res = await call('PUT', `/api/clubs?guild=${GUILD_A}`, { site: true, slug: 'bunny-hq' }, asSiteOwner);
    assert.equal(res.status, 200);
    assert.equal(res.body.slug, 'bunny-hq');
    assert.equal(res.body.path, '/g/bunny-hq');
  });

  test('a plain manager cannot', async () => {
    await call('PUT', `/api/admin/premium/${GUILD_A}/site`, {
      managers: [
        { discordId: SITE_OWNER, label: 'Club lead', role: 'owner' },
        { discordId: '820000000000000002', label: 'Helper', role: 'manager' },
      ],
    });
    const res = await call('PUT', `/api/clubs?guild=${GUILD_A}`, { site: true, slug: 'helper-name' }, {
      cookie: sessionCookie({ discordId: '820000000000000002', username: 'helper' }),
      'content-type': 'application/json',
    });
    assert.equal(res.status, 403);
  });
});

describe('club name tag', () => {
  const asSiteOwner = { cookie: sessionCookie({ discordId: SITE_OWNER, username: 'lead' }), 'content-type': 'application/json' };

  test('a manager saves the tag, stored half-width and trimmed', async () => {
    const res = await call('PUT', `/api/clubs?guild=${GUILD_A}`, { site: true, nameTag: '  ＠ＢＵＮＳ ' }, asSiteOwner);
    assert.equal(res.status, 200);
    assert.equal(res.body.nameTag, '@BUNS');
    const cleared = await call('PUT', `/api/clubs?guild=${GUILD_A}`, { site: true, nameTag: '' }, asSiteOwner);
    assert.equal(cleared.body.nameTag, '');
  });

  test('one tag color for the whole network, else each club\'s card color', async () => {
    const { clubNameTagStyle } = await import('../scripts/clubService.js');
    const bad = await call('PUT', `/api/clubs?guild=${GUILD_A}`, { site: true, nameTagColor: 'pink' }, asSiteOwner);
    assert.equal(bad.status, 400);
    const res = await call('PUT', `/api/clubs?guild=${GUILD_A}`, { site: true, nameTag: '@BUNS', nameTagColor: '#FF7EB6' }, asSiteOwner);
    assert.equal(res.status, 200);
    assert.equal(res.body.nameTagColor, '#ff7eb6');
    assert.deepEqual(clubNameTagStyle(GUILD_A, '123'), { nameTag: '@BUNS', tagColor: '#ff7eb6' });
    assert.deepEqual(clubNameTagStyle(GUILD_A, '456'), { nameTag: '@BUNS', tagColor: '#ff7eb6' });
    const cleared = await call('PUT', `/api/clubs?guild=${GUILD_A}`, { site: true, nameTag: '', nameTagColor: '' }, asSiteOwner);
    assert.equal(cleared.body.nameTagColor, '');
    assert.deepEqual(clubNameTagStyle(GUILD_A, '123'), {});
  });
});
