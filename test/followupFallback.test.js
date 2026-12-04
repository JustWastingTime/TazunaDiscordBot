import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { GUILD_ID, slashCommand, startTestServer } from './helpers.js';
import { getCurrentJstDayIndex } from '../scripts/dashboardPerformance.js';

const CIRCLE_ID = '682897602';
// The last reading is carried up to today's slot, so the fixture still counts as an active club
// later in the month (two empty days in a row mark a trainer as gone).
const dayFans = (...values) => {
  const fans = [...values];
  while (fans.length <= getCurrentJstDayIndex()) fans.push(fans[fans.length - 1]);
  return [...fans, ...Array(Math.max(0, 32 - fans.length)).fill(0)];
};
const UPDATED = '2026-12-03T06:50:41Z';
// Shaped like uma.moe's real answer for this club, including a trainer who joined from another
// club this month (negative first value = baseline from the old club).
const CIRCLE = {
  circle: { circle_id: Number(CIRCLE_ID), name: 'MOGAS', live_rank: 347, monthly_rank: 347, last_month_rank: 162, last_updated: UPDATED },
  members: [
    { viewer_id: 1, trainer_name: 'Zera', daily_fans: dayFans(2403933783, 2414139091, 2425822175), last_updated: UPDATED },
    { viewer_id: 2, trainer_name: 'Neumond', daily_fans: dayFans(-930026208, 937219928, 940611527), last_updated: UPDATED },
    { viewer_id: 3, trainer_name: 'omatsuri mambo！', daily_fans: dayFans(1221290134, 1229082471, 1233445972), last_updated: UPDATED },
  ],
};

let t;
let webhookPosts;
let refuseRich;
let fallback;

before(async () => {
  t = await startTestServer();
  fallback = await import('../scripts/discordFollowup.js');
  const db = await import('../scripts/clubDatabase.js');
  process.env.UMA_API_KEY = 'uma_k_test';
  db.registerGuildClub(GUILD_ID, CIRCLE_ID, 'MOGAS');
  db.setGuildPremium(GUILD_ID, true);

  // Fake uma.moe and Discord. Discord refuses any follow-up with an embed or file, the way it does
  // in a channel where embeds and attachments are not allowed.
  const stub = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.startsWith('https://uma.moe/api/v4/circles')) return Response.json(CIRCLE);
    if (url.includes('/webhooks/test-app-id/interaction-token')) {
      const isForm = init?.body instanceof FormData;
      const json = isForm ? JSON.parse(init.body.get('payload_json')) : JSON.parse(init.body);
      webhookPosts.push({ json, hasFile: isForm });
      const rich = isForm || json.embeds?.length;
      if (refuseRich && rich) {
        return Response.json({ message: 'Cannot send an empty message', code: 50006 }, { status: 400 });
      }
      return Response.json({ id: 'msg-1' });
    }
    return stub(input, init);
  };
});
after(async () => {
  delete process.env.UMA_API_KEY;
  await t.close();
});

async function runLeaderboard() {
  webhookPosts = [];
  const res = await t.interact(slashCommand('club', [
    { name: 'leaderboard', type: 1, options: [{ name: 'clubname', type: 3, value: 'mogas' }] },
  ]));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).type, 5, 'expected a deferred "thinking" response');
  for (let i = 0; i < 100 && !webhookPosts.some((p) => !p.hasFile && !p.json.embeds?.length); i += 1) {
    if (!refuseRich && webhookPosts.length) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return webhookPosts;
}

describe('deferred follow-ups', () => {
  test('a premium leaderboard posts the image when Discord accepts it', async () => {
    refuseRich = false;
    const posts = await runLeaderboard();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].hasFile, true);
    assert.equal(posts[0].json.textFallback, undefined, 'internal fallback must not reach Discord');
  });

  test('when Discord refuses the image, the leaderboard is posted again as text', async () => {
    refuseRich = true;
    const posts = await runLeaderboard();
    assert.equal(posts.length, 2);
    assert.equal(posts[0].hasFile, true);
    const retry = posts[1].json;
    assert.equal(retry.embeds.length, 0);
    assert.match(retry.content, /MOGAS/);
    assert.match(retry.content, /Zera/);
    assert.match(retry.content, /Embed Links/);
    assert.ok(retry.content.length <= 2000);
  });
});

describe('text fallback', () => {
  test('turns an embed into text with its fields', () => {
    const msg = fallback.buildTextFallback({
      embeds: [{ title: 'Trainer — Profile', description: '**Club:** MOGAS', fields: [{ name: 'Total Fans', value: '1,000' }] }],
    });
    assert.match(msg.content, /\*\*Trainer — Profile\*\*\n\*\*Club:\*\* MOGAS\n\*\*Total Fans:\*\* 1,000/);
    assert.deepEqual(msg.allowed_mentions, { parse: [] });
  });

  test('stays under the message limit and keeps code blocks closed', () => {
    const rows = Array.from({ length: 200 }, (_, i) => `#${i} somebody   1.2M`).join('\n');
    const msg = fallback.buildTextFallback({ embeds: [{ title: 'Board', description: `\`\`\`\n${rows}\n\`\`\`` }] });
    assert.ok(msg.content.length <= 2000);
    assert.equal((msg.content.match(/```/g) || []).length % 2, 0);
  });

  test('only retries refused rich payloads', () => {
    assert.equal(fallback.shouldRetryAsText(400, { embeds: [{}] }), true);
    assert.equal(fallback.shouldRetryAsText(403, { files: [{}] }), true);
    assert.equal(fallback.shouldRetryAsText(400, { content: 'hi' }), false);
    assert.equal(fallback.shouldRetryAsText(404, { embeds: [{}] }), false);
    assert.equal(fallback.shouldRetryAsText(429, { embeds: [{}] }), false);
  });
});
