import { before, test } from 'node:test';
import assert from 'node:assert/strict';

let qd;
const calls = [];
let canManage = true;
let hooks = [];

before(async () => {
  process.env.APP_ID = '900000000000000001';
  qd = await import('../scripts/quizDiscord.js');
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    calls.push(`${method} ${url.replace('https://discord.com/api/v10/', '')}`);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (/channels\/\d+\/webhooks$/.test(url)) {
      if (!canManage) return json({ message: 'Missing Permissions', code: 50013 }, 403);
      if (method === 'GET') return json(hooks);
      const hook = { id: '910000000000000001', token: 'tok', name: 'Tazuna', application_id: process.env.APP_ID };
      hooks.push(hook);
      return json(hook);
    }
    if (/webhooks\/\d+\/tok\?wait=true$/.test(url)) return json({ id: '920000000000000001', body: JSON.parse(init.body) });
    if (/webhooks\/\d+\/tok\/messages\/\d+$/.test(url)) return new Response(null, { status: 204 });
    if (/channels\/\d+\/messages\/\d+$/.test(url)) return new Response(null, { status: 204 });
    throw new Error(`unexpected ${method} ${url}`);
  };
});

test('creates one webhook per channel and reuses it with a new name and avatar each post', async () => {
  const first = await qd.sendAsPersona('930000000000000001', { content: 'hi' }, { username: 'Gold Ship', avatarUrl: 'https://example.test/gs.png' });
  assert.equal(first.body.username, 'Gold Ship');
  assert.equal(first.body.avatar_url, 'https://example.test/gs.png');
  const second = await qd.sendAsPersona('930000000000000001', { content: 'hey' }, { username: 'Special Week', avatarUrl: 'https://example.test/sw.png' });
  assert.equal(second.body.username, 'Special Week');
  assert.equal(calls.filter((c) => c.startsWith('POST channels/930000000000000001/webhooks')).length, 1, 'made once');
  assert.equal(calls.filter((c) => c.startsWith('GET channels/930000000000000001/webhooks')).length, 1, 'cached after that');

  await qd.deletePersonaMessage('930000000000000001', '920000000000000001');
  assert.ok(calls.at(-1).startsWith('DELETE webhooks/910000000000000001/tok/messages/920000000000000001'));
});

test('without Manage Webhooks it throws (so Tazuna posts instead) and stops asking for a while', async () => {
  canManage = false;
  await assert.rejects(qd.sendAsPersona('930000000000000002', { content: 'hi' }, { username: 'Gold Ship' }), (err) => err.status === 403);
  const before = calls.length;
  await assert.rejects(qd.sendAsPersona('930000000000000002', { content: 'hi' }, { username: 'Gold Ship' }));
  assert.equal(calls.length, before, 'no new Discord call while the refusal is remembered');
});
