// Discord refuses edits to messages older than an hour once a channel hits its limit (429, code
// 30046). That used to escape /gambacoin seteventchannel and exit the whole bot.
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GUILD_ID, slashCommand, startTestServer } from './helpers.js';

const CHANNEL = '400000000000000004';
const ADMIN_ROLE = '500000000000000005';
const DEFERRED = 5;
const EPHEMERAL = 64;
const LIMIT_BODY = {
  message: 'Maximum number of edits to messages older than 1 hour reached.',
  retry_after: 0.001,
  global: false,
  code: 30046,
};

let t;
let service;
let storage;
let events;
let appFetch;
let editsRefused = true;
let brokenChannel = false;
let nextId = 1;
const calls = [];

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', ...headers },
});

before(async () => {
  t = await startTestServer();
  service = await import('../scripts/eventService.js');
  storage = await import('../scripts/eventStorage.js');
  events = storage.listEvents()
    .filter((event) => event.availability !== 'web' && storage.isEventAvailableToGuild(event, GUILD_ID))
    .slice(0, 2);
  assert.equal(events.length, 2);

  appFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith('https://discord.com/')) return appFetch(input, init);
    const method = init?.method || 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (url.includes(`/channels/${CHANNEL}/messages`)) {
      if (brokenChannel) return json(400, brokenChannel);
      if (method === 'PATCH') {
        return editsRefused ? json(429, LIMIT_BODY, { 'retry-after': '0.001' }) : json(200, { id: 'edited' });
      }
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return json(200, { id: `new-${nextId++}` });
    }
    if (url.endsWith(`/guilds/${GUILD_ID}/roles`)) return json(200, [{ id: ADMIN_ROLE, name: 'tazuna-admin-role' }]);
    return json(200, { id: 'followup' });
  };
});

after(async () => {
  globalThis.fetch = appFetch;
  await t.close();
});

beforeEach(() => {
  editsRefused = true;
  brokenChannel = false;
  calls.length = 0;
  // Only the two test events are ongoing, each already posted in the channel.
  const runtime = {};
  for (const event of storage.listEvents()) runtime[event.id] = { status: 'settled', winner: 1 };
  for (const event of events) runtime[event.id] = { status: 'open' };
  fs.writeFileSync(path.join(t.dataDir, 'event-runtime.json'), JSON.stringify(runtime));
  storage.saveEventPosts([]);
  storage.setEventChannel(GUILD_ID, CHANNEL);
  for (const event of events) savePost(event);
});

function savePost(event) {
  storage.upsertEventPost({
    guildId: GUILD_ID,
    eventId: event.id,
    channelId: CHANNEL,
    horseMessages: [0, 1, 2].slice(0, Math.ceil(event.entries.length / 10))
      .map((chunk) => ({ messageId: `${event.id}-horses-${chunk}`, chunk })),
    betsMessageId: `${event.id}-bets`,
  });
}

const post = (event) => storage.getEventPost(GUILD_ID, event.id);
const channelCalls = (method) => calls.filter((c) => c.url.includes(`/channels/${CHANNEL}/`) && c.method === method);

async function runSetEventChannel() {
  const body = slashCommand('gambacoin', [{ name: 'seteventchannel', type: 1, options: [] }]);
  body.member.roles = [ADMIN_ROLE];
  const res = await t.interact(body);
  assert.equal(res.status, 200);
  return res.json();
}

async function followup() {
  for (let i = 0; i < 200; i += 1) {
    const found = calls.find((c) => c.url.includes('/webhooks/'));
    if (found) return found.body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('no follow-up was sent');
}

describe("Discord's old-message edit limit", () => {
  test('/gambacoin seteventchannel still answers and says which posts are waiting', async () => {
    assert.deepEqual(await runSetEventChannel(), { type: DEFERRED, data: { flags: EPHEMERAL } });
    const reply = await followup();
    assert.match(reply.content, /✅ Event channel set to <#400000000000000004>/);
    assert.match(reply.content, /\*\*2\*\* event posts couldn't be updated yet/);
    assert.doesNotMatch(reply.content, /ongoing event/);
  });

  test('refused posts keep their messages, with no duplicates, and are marked for a retry', async () => {
    const before = post(events[0]);
    const result = await service.postEventToChannel(storage.getEvent(events[0].id), GUILD_ID, CHANNEL);
    assert.equal(result.ok, true);
    assert.equal(result.editLimited, true);
    assert.equal(channelCalls('POST').length, 0);
    assert.equal(channelCalls('DELETE').length, 0);
    const saved = post(events[0]);
    assert.deepEqual(saved.horseMessages, before.horseMessages);
    assert.equal(saved.betsMessageId, before.betsMessageId);
    assert.equal(saved.stale, true);
  });

  test('a refused bets board edit after a bet is marked for a retry too', async () => {
    await service.refreshBetsBoardForEvent(events[0].id);
    assert.equal(post(events[0]).stale, true);
    assert.equal(post(events[0]).betsMessageId, `${events[0].id}-bets`);
  });

  test('the cron retries one post per channel until edits work, then clears the marks', async () => {
    for (const event of events) await service.postEventToChannel(storage.getEvent(event.id), GUILD_ID, CHANNEL);
    calls.length = 0;
    assert.equal(await service.refreshStaleEventPosts(), 0);
    assert.equal(new Set(channelCalls('PATCH').map((c) => c.url)).size, 1);

    editsRefused = false;
    assert.equal(await service.refreshStaleEventPosts(), 2);
    for (const event of events) assert.equal(post(event).stale, undefined);
    calls.length = 0;
    assert.equal(await service.refreshStaleEventPosts(), 0);
    assert.equal(calls.length, 0);
  });

  test('the cron stops retrying a channel Tazuna can no longer reach', async () => {
    await service.postEventToChannel(storage.getEvent(events[0].id), GUILD_ID, CHANNEL);
    brokenChannel = { message: 'Unknown Channel', code: 10003 };
    assert.equal(await service.refreshStaleEventPosts(), 0);
    assert.equal(post(events[0]).stale, undefined);
  });
});

describe('unexpected errors in a command', () => {
  test('a failure while catching up answers with an error', async () => {
    brokenChannel = { message: 'Invalid Form Body', code: 50035 };
    await runSetEventChannel();
    assert.match((await followup()).content, /Something went wrong/);
  });

  test('a missing permission is not mistaken for a server error and retried', async () => {
    const { isTransientDiscordError } = await import('../scripts/quizDiscord.js');
    assert.equal(isTransientDiscordError(new Error('{"message":"Missing Permissions","code":50013}')), false);
    assert.equal(isTransientDiscordError(new Error('{"message":"Internal Server Error","code":500}')), true);
  });

  test('an error before the reply gets an answer instead of an unhandled rejection', async () => {
    // A malformed option makes the handler itself throw.
    const body = slashCommand('gambacoin', [{ name: 'give', type: 1, options: [null] }]);
    const res = await t.interact(body);
    assert.equal(res.status, 200);
    const reply = await res.json();
    assert.equal(reply.data.flags, EPHEMERAL);
    assert.match(reply.data.content, /Something went wrong/);
    assert.ok(calls.some((c) => /command failed \(\/gambacoin\)/.test(c.body?.embeds?.[0]?.title || '')));
  });
});
