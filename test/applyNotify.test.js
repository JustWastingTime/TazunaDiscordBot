import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { notifyApplicationWebhook } from '../scripts/applyNotify.js';

const WEBHOOK = 'https://discord.com/api/webhooks/123/abc-DEF';
const realFetch = globalThis.fetch;

function stub(handlers) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    const handler = handlers.find(([prefix]) => String(url).startsWith(prefix));
    return handler ? handler[1]() : new Response('nope', { status: 503 });
  };
  return calls;
}

const input = {
  ign: 'Rubby',
  umaId: '514767562311',
  discordUsername: 'Nekora',
  clubNames: ['Dust Bunny'],
  dailyAverage: 11389374,
  monthlyGain: 273344967,
  currentClubName: 'VieSpirits',
  dailyGains: Array.from({ length: 40 }, (_, i) => 10_000_000 + i),
};

describe('application webhook', () => {
  afterEach(() => { globalThis.fetch = realFetch; });

  test('attaches the daily fan gain graph as the embed image', async () => {
    const calls = stub([
      ['https://quickchart.io/', () => Response.json({ success: true, url: 'https://quickchart.io/chart/render/zm-abc' })],
      [WEBHOOK, () => new Response(null, { status: 204 })],
    ]);
    const result = await notifyApplicationWebhook(WEBHOOK, input);
    assert.deepEqual(result, { sent: true });
    const chart = calls.find((call) => call.url.startsWith('https://quickchart.io/'));
    assert.equal(chart.body.chart.data.datasets[0].data.length, 30, 'only the last 30 days are drawn');
    const post = calls.find((call) => call.url === WEBHOOK);
    assert.deepEqual(post.body.embeds[0].image, { url: 'https://quickchart.io/chart/render/zm-abc' });
  });

  test('still posts the application when the chart service is down', async () => {
    const calls = stub([[WEBHOOK, () => new Response(null, { status: 204 })]]);
    const result = await notifyApplicationWebhook(WEBHOOK, input);
    assert.deepEqual(result, { sent: true });
    const post = calls.find((call) => call.url === WEBHOOK);
    assert.equal(post.body.embeds[0].image, undefined);
    assert.equal(post.body.embeds[0].title, 'New club application');
  });

  test('skips the chart when there is no fan history', async () => {
    const calls = stub([[WEBHOOK, () => new Response(null, { status: 204 })]]);
    await notifyApplicationWebhook(WEBHOOK, { ...input, dailyGains: [] });
    assert.equal(calls.length, 1, 'no chart request without data');
  });
});
