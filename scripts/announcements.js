// Bot update announcements for the Tazuna server.
//
// assets/changelog.json holds short, plain lines about each change (one entry per update).
// Nothing is posted on its own: the owner reviews the text first, from /announce or from the
// preview card the bot drops in the ops channel after a restart, can edit it, then presses Post.
// What was posted (or skipped) is remembered in data/announcements.json.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { InteractionResponseFlags, InteractionResponseType } from 'discord-interactions';
import { DATA_DIR } from './dataDir.js';
import { isBotOwner } from './adminRole.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const CHANGELOG_PATH = path.resolve(__dirname, '..', 'assets', 'changelog.json');
const STATE_PATH = path.join(DATA_DIR, 'announcements.json');

export const ANNOUNCE_GUILD_ID = process.env.ANNOUNCE_GUILD_ID || '1416320822846689333';
export const ANNOUNCE_CHANNEL_ID = process.env.ANNOUNCE_CHANNEL_ID || '1579164213446836385';

export const ANNOUNCE_COMMAND_NAME = 'announce';
const ID_POST = 'announce:post';
const ID_EDIT = 'announce:edit';
const ID_SKIP = 'announce:skip';
const ID_RESTORE = 'announce:restore';
const ID_MODAL = 'announce:modal';
const MAX_LENGTH = 2000; // Discord's message limit
const PREVIEW_COLOR = 0x5865F2;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

// ── Changelog + state ──────────────────────────────────────────────────────────

export function loadChangelog(filePath = CHANGELOG_PATH) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return (Array.isArray(parsed) ? parsed : [])
      .filter((entry) => entry && entry.id && Array.isArray(entry.lines) && entry.lines.length)
      .map((entry) => ({
        id: String(entry.id),
        date: String(entry.date || ''),
        lines: entry.lines.map((line) => String(line).trim()).filter(Boolean),
      }));
  } catch (err) {
    if (err?.code !== 'ENOENT') console.warn('[announce] Could not read changelog:', err.message);
    return [];
  }
}

function readState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return {
      done: parsed.done && typeof parsed.done === 'object' ? parsed.done : {},
      previewed: Array.isArray(parsed.previewed) ? parsed.previewed : [],
      draft: parsed.draft && typeof parsed.draft.text === 'string' ? parsed.draft : null,
      last: parsed.last && Array.isArray(parsed.last.ids) ? parsed.last : null,
    };
  } catch (err) {
    if (err?.code !== 'ENOENT') console.warn('[announce] Could not read state:', err.message);
    return { done: {}, previewed: [], draft: null, last: null };
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, STATE_PATH);
}

/** Changelog entries that were neither posted nor skipped yet, oldest first. */
export function pendingEntries(entries = loadChangelog()) {
  const { done } = readState();
  return entries.filter((entry) => !done[entry.id]);
}

function sameIds(a, b) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function formatDate(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || ''));
  if (!match) return '';
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

/** The plain message for a set of entries: a bold title, then one "- " line per change. */
export function buildAnnouncementText(entries) {
  const dated = entries.map((e) => e.date).filter(Boolean).sort();
  const when = formatDate(dated[dated.length - 1]);
  const title = when ? `**Tazuna update, ${when}**` : '**Tazuna update**';
  const lines = entries.flatMap((entry) => entry.lines).map((line) => `- ${line}`);
  return [title, ...lines].join('\n').slice(0, MAX_LENGTH);
}

/**
 * What Post would send right now: the owner's edited text if it still matches the pending
 * entries, otherwise text built from them. A one-off message written with no pending entries
 * counts too. Null when there is nothing to post.
 */
export function currentDraft(entries = loadChangelog()) {
  const state = readState();
  const pending = entries.filter((entry) => !state.done[entry.id]);
  const ids = pending.map((entry) => entry.id);
  if (state.draft && Array.isArray(state.draft.ids) && sameIds(state.draft.ids, ids) && state.draft.text.trim()) {
    return { ids, text: state.draft.text, edited: true };
  }
  if (!pending.length) return null;
  return { ids, text: buildAnnouncementText(pending), edited: false };
}

export function saveDraftText(text, entries = loadChangelog()) {
  const state = readState();
  const ids = entries.filter((entry) => !state.done[entry.id]).map((entry) => entry.id);
  state.draft = { ids, text: String(text || '').slice(0, MAX_LENGTH), editedAt: new Date().toISOString() };
  writeState(state);
  return currentDraft(entries);
}

function markDone(ids, record, text) {
  const state = readState();
  for (const id of ids) state.done[id] = record;
  state.draft = null;
  state.last = { ids, text, ...record };
  writeState(state);
}

/**
 * What happened to the last batch: posted (with where) or skipped. Older state files have no
 * `last`, so it is rebuilt from the done records, which share one timestamp per batch.
 */
export function lastOutcome() {
  const state = readState();
  if (state.last) return state.last;
  let latest = null;
  for (const [id, record] of Object.entries(state.done)) {
    const at = record?.postedAt || record?.skippedAt;
    if (!at) continue;
    if (!latest || at > latest.at) latest = { at, record, ids: [id] };
    else if (at === latest.at) latest.ids.push(id);
  }
  return latest ? { ids: latest.ids, ...latest.record } : null;
}

/** Put the last posted or skipped batch back up for review, with the text it had. */
export function restoreLast(entries = loadChangelog()) {
  const last = lastOutcome();
  if (!last) return null;
  const state = readState();
  for (const id of last.ids) delete state.done[id];
  state.last = null;
  const pendingIds = entries.filter((entry) => !state.done[entry.id]).map((entry) => entry.id);
  state.draft = last.text && sameIds(pendingIds, last.ids)
    ? { ids: pendingIds, text: last.text, editedAt: new Date().toISOString() }
    : null;
  writeState(state);
  return currentDraft(entries);
}

/** Mark the pending entries as handled without posting them, and drop any edited text. */
export function skipPending(entries = loadChangelog()) {
  const draft = currentDraft(entries);
  if (!draft) return false;
  markDone(draft.ids, { skippedAt: new Date().toISOString() }, draft.text);
  console.log(`[announce] Skipped ${draft.ids.join(', ') || 'a one-off message'}`);
  return true;
}

let posting = false;

/**
 * Post the current draft to the announcement channel and mark its entries done.
 * `sendMessage(channelId, body)` resolves to the created Discord message.
 */
export async function postAnnouncement({ sendMessage, crosspost, entries = loadChangelog() }) {
  if (posting) return { status: 'busy' };
  posting = true;
  try {
    const draft = currentDraft(entries);
    if (!draft) {
      const state = readState();
      console.log(`[announce] Nothing to post: ${entries.length} changelog entries, ${Object.keys(state.done).length} done`);
      return { status: 'empty' };
    }
    const message = await sendMessage(ANNOUNCE_CHANNEL_ID, {
      content: draft.text,
      allowed_mentions: { parse: [] },
    });
    markDone(draft.ids, {
      postedAt: new Date().toISOString(),
      channelId: ANNOUNCE_CHANNEL_ID,
      messageId: message?.id || null,
    }, draft.text);
    console.log(`[announce] Posted message ${message?.id} in channel ${ANNOUNCE_CHANNEL_ID} (${draft.ids.join(', ') || 'one-off'})`);
    // In an Announcement channel this pushes it to servers that follow the channel.
    if (crosspost && message?.id) await crosspost(ANNOUNCE_CHANNEL_ID, message.id).catch(() => {});
    return { status: 'posted', messageId: message?.id || null };
  } finally {
    posting = false;
  }
}

// ── Discord UI ─────────────────────────────────────────────────────────────────

const channelMention = () => `<#${ANNOUNCE_CHANNEL_ID}>`;
const messageLink = (messageId) =>
  `https://discord.com/channels/${ANNOUNCE_GUILD_ID}/${ANNOUNCE_CHANNEL_ID}/${messageId}`;

/** Message body showing the draft with Post / Edit / Don't post, or a "nothing new" note. */
export function buildPreviewMessage(draft, { intro } = {}) {
  if (!draft) {
    const last = lastOutcome();
    const buttons = [{ type: 2, style: 2, label: 'Write one', custom_id: ID_EDIT }];
    if (last) buttons.push({ type: 2, style: 2, label: 'Bring back the last update', custom_id: ID_RESTORE });
    return {
      content: [intro, `Nothing new to post. ${describeLast(last)}`.trim(),
        `You can still write a one-off message for ${channelMention()}.`].filter(Boolean).join('\n'),
      embeds: [],
      components: [{ type: 1, components: buttons }],
      allowed_mentions: { parse: [] },
    };
  }
  const note = draft.edited ? 'Your edited text' : 'Written from assets/changelog.json';
  return {
    content: `${intro || 'Announcement preview.'} It goes to ${channelMention()} only when you press Post.`,
    embeds: [{ description: draft.text, color: PREVIEW_COLOR, footer: { text: note } }],
    components: [{
      type: 1,
      components: [
        { type: 2, style: 3, label: 'Post', custom_id: ID_POST },
        { type: 2, style: 2, label: 'Edit', custom_id: ID_EDIT },
        { type: 2, style: 4, label: draft.ids.length ? "Don't post" : 'Discard', custom_id: ID_SKIP },
      ],
    }],
    allowed_mentions: { parse: [] },
  };
}

function relativeTime(iso) {
  const ms = Date.parse(iso || '');
  return Number.isFinite(ms) ? `<t:${Math.floor(ms / 1000)}:R>` : 'earlier';
}

/** One line on what happened to the last batch, so a "nothing to post" never leaves you guessing. */
export function describeLast(last) {
  if (!last) return '';
  if (last.skippedAt) return `The last update was set to not post ${relativeTime(last.skippedAt)}.`;
  const channelId = last.channelId || ANNOUNCE_CHANNEL_ID;
  const link = last.messageId
    ? `: https://discord.com/channels/${ANNOUNCE_GUILD_ID}/${channelId}/${last.messageId}`
    : '.';
  return `The last update was posted in <#${channelId}> ${relativeTime(last.postedAt)}${link}`;
}

export function buildPostedMessage(messageId) {
  return {
    content: messageId
      ? `Posted in ${channelMention()}: ${messageLink(messageId)}`
      : `Posted in ${channelMention()}.`,
    embeds: [],
    components: [],
    allowed_mentions: { parse: [] },
  };
}

function ephemeral(content) {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: InteractionResponseFlags.EPHEMERAL, content },
  };
}

const notOwner = () => ephemeral('❌ Only the bot owner can do that.');
const invokerOf = (req) => req.body.member?.user?.id || req.body.user?.id;

export const isAnnounceCommand = (name) => name === ANNOUNCE_COMMAND_NAME;
export const isAnnounceComponent = (customId) => [ID_POST, ID_EDIT, ID_SKIP, ID_RESTORE].includes(customId);
export const isAnnounceModal = (customId) => customId === ID_MODAL;

export function handleAnnounceCommand(req) {
  if (!isBotOwner(invokerOf(req))) return notOwner();
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: InteractionResponseFlags.EPHEMERAL, ...buildPreviewMessage(currentDraft()) },
  };
}

/**
 * Buttons. Post needs a Discord call, so it comes back as { deferredPost, ack }: app.js answers
 * with `ack` (the card with its buttons gone, so a second click can't happen), then calls
 * postAnnouncement and edits the message with the result.
 */
export function handleAnnounceComponent(req) {
  if (!isBotOwner(invokerOf(req))) return notOwner();
  const customId = req.body.data?.custom_id;

  if (customId === ID_EDIT) {
    const draft = currentDraft();
    const input = {
      type: 4,
      custom_id: 'text',
      style: 2,
      label: 'Message',
      min_length: 1,
      max_length: MAX_LENGTH,
      required: true,
      placeholder: '**Tazuna update**\n- What changed, in one short line',
    };
    if (draft?.text) input.value = draft.text;
    return {
      type: InteractionResponseType.MODAL,
      data: {
        custom_id: ID_MODAL,
        title: 'Edit announcement',
        components: [{ type: 1, components: [input] }],
      },
    };
  }

  if (customId === ID_SKIP) {
    const skipped = skipPending();
    return {
      type: InteractionResponseType.UPDATE_MESSAGE,
      data: {
        content: skipped ? 'Not posted. Those changelog lines will not come up again.' : 'Nothing was waiting.',
        embeds: [],
        components: [],
      },
    };
  }

  if (customId === ID_RESTORE) {
    const draft = restoreLast();
    return {
      type: InteractionResponseType.UPDATE_MESSAGE,
      data: buildPreviewMessage(draft, { intro: draft ? 'Brought back the last update.' : undefined }),
    };
  }

  if (customId === ID_POST) {
    const draft = currentDraft();
    const ack = draft
      ? { content: `Posting to ${channelMention()}...`, embeds: [{ description: draft.text, color: PREVIEW_COLOR }], components: [], allowed_mentions: { parse: [] } }
      : buildPreviewMessage(null);
    if (!draft) return { type: InteractionResponseType.UPDATE_MESSAGE, data: ack };
    return { deferredPost: true, ack: { type: InteractionResponseType.UPDATE_MESSAGE, data: ack } };
  }
  return null;
}

export function handleAnnounceModal(req) {
  if (!isBotOwner(invokerOf(req))) return notOwner();
  const text = (req.body.data?.components || [])
    .flatMap((row) => row.components || [])
    .find((c) => c.custom_id === 'text')?.value || '';
  const draft = saveDraftText(text);
  // Opened from a button, so the preview message itself is updated with the new text.
  return {
    type: InteractionResponseType.UPDATE_MESSAGE,
    data: buildPreviewMessage(draft, { intro: 'Updated.' }),
  };
}

/**
 * After a restart, drop a preview card in the ops channel when changelog entries are waiting
 * that were never shown before. Restarts with nothing new stay quiet.
 */
export async function postStartupPreview({ channelId, sendMessage, entries = loadChangelog() }) {
  const draft = currentDraft(entries);
  if (!draft || !draft.ids.length || !channelId) return false;
  const state = readState();
  const fresh = draft.ids.filter((id) => !state.previewed.includes(id));
  if (!fresh.length) return false;
  await sendMessage(channelId, buildPreviewMessage(draft, { intro: 'New bot update ready to announce.' }));
  state.previewed = [...new Set([...state.previewed, ...draft.ids])];
  writeState(state);
  return true;
}
