// The "your mines are done" notice comes from the member's oshi uma when they have one.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GUILD = '300000000000000003';
const CHANNEL = '930000000000000010';
const WITH_OSHI = '200000000000000021';
const NO_OSHI = '200000000000000022';
const CHARACTERS = [{ id: '106601 - Twin Turbo', character_name: 'Twin Turbo', type: 'Original' }];

let mines;
let storage;
let oshi;
const calls = [];
let canManage = true;
let nextId = 940000000000000000n;

before(async () => {
  Object.assign(process.env, {
    TAZUNA_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tazuna-mines-')),
    USE_LOCAL_ASSETS: 'true',
    APP_ID: '900000000000000001',
    DISCORD_TOKEN: 'test-discord-token',
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input).replace('https://discord.com/api/v10/', '');
    const method = init.method || 'GET';
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (/^channels\/\d+\/webhooks$/.test(url)) {
      if (!canManage) return json({ message: 'Missing Permissions', code: 50013 }, 403);
      if (method === 'GET') return json([]);
      return json({ id: '910000000000000001', token: 'tok', name: 'Tazuna', application_id: process.env.APP_ID });
    }
    if (method === 'DELETE') return new Response(null, { status: 204 });
    nextId += 1n;
    return json({ id: String(nextId) });
  };
  storage = await import('../scripts/mineAlarmStorage.js');
  oshi = await import('../scripts/oshi.js');
  mines = await import('../scripts/mineAlarmService.js');
  const cache = (await import('../scripts/githubCache.js')).default;
  cache.characters = CHARACTERS;
  storage.saveGuildMineState(GUILD, { boards: { [CHANNEL]: { messageId: '950000000000000001' } }, timers: {}, notices: {} });
  oshi.setOshi(WITH_OSHI, 'Twin Turbo');
});

// Clear the 30-minute cleanup timers so the test process can exit.
after(async () => {
  for (const id of Object.keys(storage.getGuildMineState(GUILD).notices)) await mines.deleteNoticeMessage(GUILD, id);
});

async function finishTimer(userId) {
  const state = storage.getGuildMineState(GUILD);
  state.timers[userId] = { endAt: Date.now() - 1000, channelId: CHANNEL, minutes: 50 };
  storage.saveGuildMineState(GUILD, state);
  calls.length = 0;
  await mines.processDueMineAlarms();
  const notices = storage.getGuildMineState(GUILD).notices;
  const [id, notice] = Object.entries(notices).find(([, n]) => n.userId === userId);
  return { id, notice };
}

test('a member with an oshi hears from the uma, with the Restart button and a ping', async () => {
  const { id, notice } = await finishTimer(WITH_OSHI);
  const post = calls.find((c) => c.url.startsWith('webhooks/910000000000000001/tok'));
  assert.ok(post, 'posted through the channel webhook');
  assert.equal(post.body.username, 'Twin Turbo');
  assert.equal(post.body.avatar_url, 'https://gametora.com/images/umamusume/characters/icons/chr_icon_1066.png');
  assert.match(post.body.content, /^> ALL DONE! I did my training/);
  assert.match(post.body.content, new RegExp(`\\n<@${WITH_OSHI}> your mines are done \\(\\+\\*\\*10\\*\\* GambaCoins\\)`));
  assert.equal(post.body.components[0].components[0].custom_id, `mine_restart:${WITH_OSHI}`);
  assert.deepEqual(post.body.allowed_mentions, { users: [WITH_OSHI] });
  assert.equal(notice.asPersona, true);

  // Restarting (or the 30 minute cleanup) deletes it through the webhook.
  calls.length = 0;
  await mines.deleteNoticeMessage(GUILD, id);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === `webhooks/910000000000000001/tok/messages/${id}`));
});

test('a member without an oshi still hears from Tazuna', async () => {
  const { notice } = await finishTimer(NO_OSHI);
  assert.ok(calls.some((c) => c.method === 'POST' && c.url === `channels/${CHANNEL}/messages`));
  assert.ok(!calls.some((c) => c.url.startsWith('webhooks/')));
  assert.equal(notice.asPersona, undefined);
});

test('without Manage Webhooks, Tazuna posts the oshi member\'s notice instead', async () => {
  canManage = false;
  const other = '930000000000000011';
  const state = storage.getGuildMineState(GUILD);
  state.boards[other] = { messageId: '950000000000000002' };
  state.timers[WITH_OSHI] = { endAt: Date.now() - 1000, channelId: other, minutes: 50 };
  storage.saveGuildMineState(GUILD, state);
  calls.length = 0;
  await mines.processDueMineAlarms();
  const post = calls.find((c) => c.method === 'POST' && c.url === `channels/${other}/messages` && /mines are done/.test(c.body?.content));
  assert.ok(post);
  assert.doesNotMatch(post.body.content, /^>/, 'Tazuna does not read out the uma\'s line');
  const notice = Object.values(storage.getGuildMineState(GUILD).notices).find((n) => n.channelId === other);
  assert.equal(notice.asPersona, undefined);
});

test('every uma you can pick as oshi has a done line, quoted line by line', () => {
  const characters = JSON.parse(fs.readFileSync(new URL('../assets/character.json', import.meta.url), 'utf8'));
  const lines = mines.loadMineDoneLines();
  const missing = oshi.oshiNames(characters).filter((name) => !(typeof lines[name]?.done === 'string' && lines[name].done.trim()));
  assert.deepEqual(missing, []);
  const notice = mines.buildDoneNotice('1', { deleteAt: 0, line: lines['Admire Vega'].done });
  assert.match(notice.content, /^> Subject: Done with solo training\n> Please forward/);
  const whens = new Set(['', 'Morning', 'Afternoon', 'Evening', 'Night', 'Spring', 'Summer', 'Autumn', 'Winter']);
  for (const [name, entry] of Object.entries(lines)) {
    if (name.startsWith('_')) continue;
    for (const l of entry.lines) assert.ok(whens.has(l.when) && l.text.trim() && !/<\/?i>/i.test(l.text), `${name}: ${l.text}`);
  }
});

test('extra lines only show when they fit the time and season in Japan', () => {
  const entry = {
    done: 'Done with training!',
    lines: [
      { when: '', text: 'Any time' },
      { when: 'Morning', text: 'Good morning' },
      { when: 'Autumn', text: 'Sweet potato stand' },
      { when: 'Summer', text: 'So hot' },
    ],
  };
  // 2026-12-06 23:00 UTC = Dec 7, 8 AM in Japan: morning, winter.
  const now = Date.UTC(2026, 11, 6, 23, 0);
  const seen = new Set();
  for (const first of [0.1, 0.9]) {
    for (let i = 0; i < 10; i += 1) {
      const rolls = [first, i / 10];
      seen.add(mines.pickMineLine(entry, { now, random: () => rolls.shift() }));
    }
  }
  assert.deepEqual([...seen].sort(), ['Any time', 'Done with training!', 'Good morning']);
  // Oct 15, 3 PM in Japan: the autumn line can come up.
  const autumn = Date.UTC(2026, 9, 15, 6, 0);
  assert.equal(mines.pickMineLine(entry, { now: autumn, random: () => 0.99 }), 'Sweet potato stand');
  // An uma with only her training line always says it.
  assert.equal(mines.pickMineLine({ done: 'Zzz', lines: [] }, { now, random: () => 0.99 }), 'Zzz');
});
