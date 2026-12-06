import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { OWNER_ID, outboundRequests, slashCommand, startTestServer } from './helpers.js';

const CHANNEL_MESSAGE = 4;
const UPDATE_MESSAGE = 7;
const MODAL = 9;
const EPHEMERAL = 64;

let t;
let ann;
before(async () => {
  t = await startTestServer();
  ann = await import('../scripts/announcements.js');
});
after(async () => { await t.close(); });

const resetState = () => fs.rmSync(path.join(t.dataDir, 'announcements.json'), { force: true });

function component(customId, userId = OWNER_ID) {
  return {
    ...slashCommand('x', [], { userId }),
    type: 3,
    message: { id: 'msg-1', flags: EPHEMERAL },
    data: { custom_id: customId, component_type: 2 },
  };
}

function modalSubmit(text, userId = OWNER_ID) {
  return {
    ...slashCommand('x', [], { userId }),
    type: 5,
    message: { id: 'msg-1', flags: EPHEMERAL },
    data: { custom_id: 'announce:modal', components: [{ type: 1, components: [{ type: 4, custom_id: 'text', value: text }] }] },
  };
}

async function send(body) {
  const res = await t.interact(body);
  assert.equal(res.status, 200);
  return res.json();
}

const ENTRIES = [
  { id: 'a', date: '2026-12-05', lines: ['Birthday feature released for premium clubs.'] },
  { id: 'b', date: '2026-12-06', lines: ['Updated documentation at /help and the website.'] },
];

describe('assets/changelog.json', () => {
  test('entries are well formed: unique id, YYYY-MM-DD date, short plain lines', () => {
    const raw = JSON.parse(fs.readFileSync(ann.CHANGELOG_PATH, 'utf8'));
    assert.ok(Array.isArray(raw) && raw.length > 0);
    const ids = new Set();
    for (const entry of raw) {
      assert.ok(entry.id && !ids.has(entry.id), `duplicate or missing id: ${entry.id}`);
      ids.add(entry.id);
      assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/, `${entry.id}: date must be YYYY-MM-DD`);
      assert.ok(Array.isArray(entry.lines) && entry.lines.length > 0, `${entry.id}: needs lines`);
      for (const line of entry.lines) {
        assert.ok(line.length <= 200, `${entry.id}: keep each line short`);
        assert.ok(!line.startsWith('-'), `${entry.id}: leave out the "- ", the bot adds it`);
      }
    }
  });
});

describe('announcement text', () => {
  test('a bold dated title and one line per change', () => {
    assert.equal(
      ann.buildAnnouncementText(ENTRIES),
      '**Tazuna update, 6 December 2026**\n- Birthday feature released for premium clubs.\n- Updated documentation at /help and the website.',
    );
  });
});

describe('review, edit, post', () => {
  test('pending entries become a draft; posting sends it once and marks them done', async () => {
    resetState();
    const draft = ann.currentDraft(ENTRIES);
    assert.deepEqual(draft.ids, ['a', 'b']);
    assert.equal(draft.edited, false);

    const sent = [];
    const result = await ann.postAnnouncement({
      entries: ENTRIES,
      sendMessage: async (channelId, body) => { sent.push({ channelId, body }); return { id: 'm1' }; },
    });
    assert.deepEqual(result, { status: 'posted', messageId: 'm1' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].channelId, ann.ANNOUNCE_CHANNEL_ID);
    assert.equal(sent[0].body.content, draft.text);
    assert.deepEqual(sent[0].body.allowed_mentions, { parse: [] });

    assert.equal(ann.currentDraft(ENTRIES), null);
    const again = await ann.postAnnouncement({ entries: ENTRIES, sendMessage: async () => assert.fail('posted twice') });
    assert.equal(again.status, 'empty');

    // A later changelog entry is the only thing pending next time.
    const next = ann.currentDraft([...ENTRIES, { id: 'c', date: '2026-12-07', lines: ['New thing.'] }]);
    assert.deepEqual(next.ids, ['c']);
  });

  test('edited text is what gets posted, until the pending entries change', async () => {
    resetState();
    ann.saveDraftText('**Tazuna update**\n- My own words', ENTRIES);
    assert.equal(ann.currentDraft(ENTRIES).text, '**Tazuna update**\n- My own words');
    assert.equal(ann.currentDraft(ENTRIES).edited, true);
    // A new entry arrives: the edit no longer matches, so the text is rebuilt with it.
    const more = [...ENTRIES, { id: 'c', date: '2026-12-07', lines: ['New thing.'] }];
    assert.equal(ann.currentDraft(more).edited, false);
    assert.match(ann.currentDraft(more).text, /New thing\./);
  });

  test('a failed post keeps everything pending', async () => {
    resetState();
    await assert.rejects(ann.postAnnouncement({
      entries: ENTRIES,
      sendMessage: async () => { throw new Error('Missing Access'); },
    }));
    assert.deepEqual(ann.currentDraft(ENTRIES).ids, ['a', 'b']);
  });

  test("Don't post marks the entries done without sending", () => {
    resetState();
    assert.equal(ann.skipPending(ENTRIES), true);
    assert.equal(ann.currentDraft(ENTRIES), null);
  });

  test('the startup preview card shows once per new entry, not on every restart', async () => {
    resetState();
    const cards = [];
    const sendMessage = async (channelId, body) => { cards.push({ channelId, body }); return { id: 'p' }; };
    assert.equal(await ann.postStartupPreview({ channelId: 'ops', sendMessage, entries: ENTRIES }), true);
    assert.equal(await ann.postStartupPreview({ channelId: 'ops', sendMessage, entries: ENTRIES }), false);
    assert.equal(cards.length, 1);
    const labels = cards[0].body.components[0].components.map((c) => c.label);
    assert.deepEqual(labels, ['Post', 'Edit', "Don't post"]);
    const more = [...ENTRIES, { id: 'c', date: '2026-12-07', lines: ['New thing.'] }];
    assert.equal(await ann.postStartupPreview({ channelId: 'ops', sendMessage, entries: more }), true);
  });
});

describe('/announce and its buttons', () => {
  test('only the bot owner can use them', async () => {
    resetState();
    for (const body of [slashCommand('announce'), component('announce:post', '5'), component('announce:edit', '5'), modalSubmit('hi', '5')]) {
      const reply = await send(body);
      assert.equal(reply.type, CHANNEL_MESSAGE);
      assert.equal(reply.data.flags, EPHEMERAL);
      assert.match(reply.data.content, /Only the bot owner/);
    }
  });

  test('the owner sees a private preview of the changelog text with Post / Edit', async () => {
    resetState();
    const reply = await send(slashCommand('announce', [], { userId: OWNER_ID }));
    assert.equal(reply.type, CHANNEL_MESSAGE);
    assert.equal(reply.data.flags, EPHEMERAL);
    assert.match(reply.data.embeds[0].description, /^\*\*Tazuna update, /);
    assert.match(reply.data.content, /only when you press Post/);
  });

  test('Edit opens a modal filled with the text; saving updates the preview', async () => {
    resetState();
    const modal = await send(component('announce:edit'));
    assert.equal(modal.type, MODAL);
    const input = modal.data.components[0].components[0];
    assert.match(input.value, /^\*\*Tazuna update/);

    const updated = await send(modalSubmit('**Tazuna update**\n- Birthdays are out!'));
    assert.equal(updated.type, UPDATE_MESSAGE);
    assert.equal(updated.data.embeds[0].description, '**Tazuna update**\n- Birthdays are out!');
    assert.equal(ann.currentDraft().text, '**Tazuna update**\n- Birthdays are out!');
  });

  test('Post takes the buttons away at once, so a second click cannot happen', async () => {
    resetState();
    const reply = await send(component('announce:post'));
    assert.equal(reply.type, UPDATE_MESSAGE);
    assert.match(reply.data.content, /^Posting to <#1579164213446836385>/);
    assert.deepEqual(reply.data.components, []);
    // Tests have no network, so the post fails, the message is edited back to the preview
    // with the error, and nothing is marked done.
    const deadline = Date.now() + 15_000;
    while (!outboundRequests.some((r) => r.url.endsWith('/messages/@original')) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(outboundRequests.some((r) => r.url.includes('/channels/1579164213446836385/messages')));
    assert.ok(outboundRequests.some((r) => r.url.endsWith('/messages/@original') && r.method === 'PATCH'));
    assert.ok(ann.currentDraft());
  });
});

describe('when nothing is waiting', () => {
  test('a state file from the first version still says where the last update went', () => {
    resetState();
    fs.mkdirSync(t.dataDir, { recursive: true });
    fs.writeFileSync(path.join(t.dataDir, 'announcements.json'), JSON.stringify({
      done: { a: { postedAt: '2026-12-06T19:38:00.000Z', messageId: '999' }, b: { postedAt: '2026-12-06T19:38:00.000Z', messageId: '999' } },
      previewed: ['a', 'b'],
      draft: null,
    }));
    const last = ann.lastOutcome();
    assert.deepEqual(last.ids.sort(), ['a', 'b']);
    assert.match(ann.describeLast(last), /posted in <#1579164213446836385> <t:\d+:R>: https:\/\/discord\.com\/channels\/\d+\/1579164213446836385\/999/);

    const card = ann.buildPreviewMessage(null);
    assert.match(card.content, /Nothing new to post\. The last update was posted/);
    assert.deepEqual(card.components[0].components.map((c) => c.label), ['Write one', 'Bring back the last update']);
  });

  test('Bring back the last update puts it up for review again with the text it had', async () => {
    resetState();
    ann.saveDraftText('**Tazuna update**\n- Edited words', ENTRIES);
    await ann.postAnnouncement({ entries: ENTRIES, sendMessage: async () => ({ id: 'm9' }) });
    assert.equal(ann.currentDraft(ENTRIES), null);
    assert.equal(ann.lastOutcome().messageId, 'm9');

    const draft = ann.restoreLast(ENTRIES);
    assert.deepEqual(draft.ids, ['a', 'b']);
    assert.equal(draft.text, '**Tazuna update**\n- Edited words');
  });

  test('a skipped update says so', () => {
    resetState();
    ann.skipPending(ENTRIES);
    assert.match(ann.describeLast(ann.lastOutcome()), /set to not post/);
  });

  test('pressing Post with nothing waiting shows what happened last instead of a dead end', async () => {
    resetState();
    const entries = ann.loadChangelog();
    ann.skipPending(entries);
    const reply = await send(component('announce:post'));
    assert.equal(reply.type, UPDATE_MESSAGE);
    assert.match(reply.data.content, /Nothing new to post\. The last update was set to not post/);
  });
});
