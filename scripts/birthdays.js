// Birthday wishes for members of premium servers.
//
// A member registers a birthday once with /birthday set: the month only (for privacy) or the
// month and day. The year is never asked for. After that it is locked, apart from one fix in the
// first 24 hours; staff change it from the dashboard. A member may also pick an oshi uma, who then
// says the birthday line instead of Tazuna.
//
// Days are counted in Japan time (UTC+9) on every server.
//
// Each premium server can have a birthday channel (/setbirthdaychannel or the dashboard). Every
// few minutes the tick keeps it tidy:
//  - on the 1st, last month's board and wishes are deleted and a new board (this month's
//    birthdays) is posted at the top
//  - members with a full date get their own post on the day, at midnight JST
//  - members who gave only the month get their own post on the 1st
//  - members who save a birthday that already passed this month get a belated wish
// Each member gets the GambaCoin gift once a year, however many servers they get wished in.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DATA_DIR } from './dataDir.js';
import { getOshi, oshiThumbnail } from './oshi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORE_PATH = path.join(DATA_DIR, 'birthdays.json');
const QUOTES_PATH = path.resolve(__dirname, '..', 'assets', 'birthday-quotes.json');

/** Coins for a birthday with a day, and for one with only the month. */
export const FULL_DATE_COINS = 500;
export const MONTH_ONLY_COINS = 300;
/** A member can correct their own birthday once, within this long of first saving it. */
export const FIX_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Years of wish and gift history kept. */
const KEEP_YEARS = 2;
/** Members named in one month post before it is split. */

export const BIRTHDAY_COLOR = 0xFF8FB1;
export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
/** Days in each month, counting February 29 so leap-day birthdays can be saved. */
const MAX_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Every server counts days in Japan time. */
export const BIRTHDAY_UTC_OFFSET = 9;

/** Tazuna's own lines, for members with no oshi (or an oshi with no lines yet). */
export const TAZUNA_LINES = [
  'Happy birthday, Trainer! Thank you for always looking after everyone. Today, let us look after you!',
  'It is your special day! Please take a rest from training and enjoy every moment. Happy birthday!',
  'Happy birthday! The whole Tracen staff is cheering for you today. Here is to another wonderful year!',
];

// ── Store ─────────────────────────────────────────────────────────────────────

function emptyStore() {
  return { users: {}, guilds: {}, paid: {}, posted: {} };
}

export function loadBirthdayStore() {
  try {
    if (!fs.existsSync(STORE_PATH)) return emptyStore();
    const data = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    const store = emptyStore();
    for (const key of Object.keys(store)) {
      if (data?.[key] && typeof data[key] === 'object') store[key] = data[key];
    }
    return store;
  } catch {
    return emptyStore();
  }
}

function saveStore(store) {
  for (const key of ['paid', 'posted']) {
    const years = Object.keys(store[key]).sort();
    for (const old of years.slice(0, Math.max(0, years.length - KEEP_YEARS))) delete store[key][old];
  }
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));
}

/** Load, change and save in one synchronous step, so slow Discord calls never overwrite edits. */
function mutate(fn) {
  const store = loadBirthdayStore();
  const result = fn(store);
  saveStore(store);
  return result;
}

// ── Dates ─────────────────────────────────────────────────────────────────────

/**
 * Check a birthday. `day` may be empty for month only.
 * @returns {{ ok: true, month: number, day: number|null } | { ok: false, error: string }}
 */
export function validateBirthday(month, day) {
  const m = Number(month);
  if (!Number.isInteger(m) || m < 1 || m > 12) return { ok: false, error: 'Pick a month from 1 to 12.' };
  if (day === undefined || day === null || day === '') return { ok: true, month: m, day: null };
  const d = Number(day);
  if (!Number.isInteger(d) || d < 1 || d > MAX_DAYS[m - 1]) {
    return { ok: false, error: `${MONTH_NAMES[m - 1]} has ${MAX_DAYS[m - 1]} days. Pick a day from 1 to ${MAX_DAYS[m - 1]}.` };
  }
  return { ok: true, month: m, day: d };
}

/** "March 14", or "March" for month only. */
export function formatBirthday(record) {
  if (!record?.month) return 'not set';
  const month = MONTH_NAMES[record.month - 1];
  return record.day ? `${month} ${record.day}` : month;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** The calendar date at a UTC offset in hours (e.g. 7 for UTC+7). */
export function localDate(now, utcOffset = BIRTHDAY_UTC_OFFSET) {
  const shifted = new Date(now.getTime() + Number(utcOffset || 0) * 60 * 60 * 1000);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

/** True when a full-date birthday falls on this date. Feb 29 birthdays are wished on Feb 28 in other years. */
export function isBirthdayOn(record, date) {
  if (!record?.month || !record?.day) return false;
  if (record.month === 2 && record.day === 29 && !isLeapYear(date.year)) {
    return date.month === 2 && date.day === 28;
  }
  return record.month === date.month && record.day === date.day;
}

// ── Members ───────────────────────────────────────────────────────────────────

function publicRecord(discordUserId, user) {
  if (!user) return null;
  return {
    discordUserId: String(discordUserId),
    displayName: user.displayName || null,
    month: user.month ?? null,
    day: user.day ?? null,
    setAt: user.setAt ?? null,
    fixUsed: Boolean(user.fixUsed),
    oshi: getOshi(discordUserId),
    showInList: user.showInList !== false,
    guildIds: Array.isArray(user.guildIds) ? [...user.guildIds] : [],
    editedAt: user.editedAt ?? null,
    editedBy: user.editedBy ?? null,
  };
}

export function getBirthday(discordUserId) {
  const store = loadBirthdayStore();
  return publicRecord(discordUserId, store.users[String(discordUserId)]);
}

function userEntry(store, discordUserId) {
  const key = String(discordUserId);
  if (!store.users[key]) store.users[key] = { guildIds: [] };
  const user = store.users[key];
  if (!Array.isArray(user.guildIds)) user.guildIds = [];
  return user;
}

function addGuild(user, guildId) {
  if (!guildId) return false;
  const id = String(guildId);
  if (user.guildIds.includes(id)) return false;
  user.guildIds.push(id);
  return true;
}

/** Can this member still fix their own birthday? */
export function canSelfFix(record, now = Date.now()) {
  if (!record?.month || record.fixUsed || !record.setAt) return false;
  return now - new Date(record.setAt).getTime() < FIX_WINDOW_MS;
}

/**
 * A member saves their birthday from a server.
 * status: 'created' | 'fixed' | 'joined' (same birthday, new server) | 'unchanged' | 'locked'
 */
export function registerBirthday({ discordUserId, guildId, month, day = null, displayName = null, now = Date.now() }) {
  const check = validateBirthday(month, day);
  if (!check.ok) return { status: 'invalid', error: check.error };
  return mutate((store) => {
    const user = userEntry(store, discordUserId);
    if (displayName) user.displayName = displayName;
    const joined = addGuild(user, guildId);
    const stamp = new Date(now).toISOString();
    if (!user.month) {
      user.month = check.month;
      user.day = check.day;
      user.setAt = stamp;
      user.fixUsed = false;
      return { status: 'created', record: publicRecord(discordUserId, user) };
    }
    const same = user.month === check.month && (user.day ?? null) === check.day;
    if (same) return { status: joined ? 'joined' : 'unchanged', record: publicRecord(discordUserId, user) };
    if (canSelfFix(user, now)) {
      user.month = check.month;
      user.day = check.day;
      user.fixUsed = true;
      user.editedAt = stamp;
      user.editedBy = String(discordUserId);
      return { status: 'fixed', record: publicRecord(discordUserId, user) };
    }
    return { status: 'locked', joined, record: publicRecord(discordUserId, user) };
  });
}

/** Hide from (or show again in) /birthday list and the channel board. */
export function setBirthdayHidden(discordUserId, hidden) {
  return mutate((store) => {
    const user = userEntry(store, discordUserId);
    user.showInList = !hidden;
    return publicRecord(discordUserId, user);
  });
}

/** Members who get wished in this server and have a birthday saved. */
export function listGuildBirthdays(guildId) {
  const id = String(guildId);
  const store = loadBirthdayStore();
  return Object.entries(store.users)
    .filter(([, user]) => user?.month && Array.isArray(user.guildIds) && user.guildIds.includes(id))
    .map(([userId, user]) => publicRecord(userId, user))
    .sort((a, b) => a.month - b.month || (a.day ?? 0) - (b.day ?? 0) || String(a.displayName).localeCompare(String(b.displayName)));
}

/** Staff change a member's birthday. Only members wished in that server can be edited from it. */
export function staffSetBirthday({ guildId, discordUserId, month, day = null, editorId, now = Date.now() }) {
  const check = validateBirthday(month, day);
  if (!check.ok) return { ok: false, error: check.error };
  return mutate((store) => {
    const user = store.users[String(discordUserId)];
    if (!user?.guildIds?.includes(String(guildId))) return { ok: false, error: 'That member has not registered a birthday in this server.' };
    user.month = check.month;
    user.day = check.day;
    if (!user.setAt) user.setAt = new Date(now).toISOString();
    user.editedAt = new Date(now).toISOString();
    user.editedBy = editorId ? String(editorId) : null;
    return { ok: true, record: publicRecord(discordUserId, user) };
  });
}

/** Staff clear a member's birthday so they can register it again. Their oshi stays. */
export function staffClearBirthday({ guildId, discordUserId, editorId, now = Date.now() }) {
  return mutate((store) => {
    const user = store.users[String(discordUserId)];
    if (!user?.guildIds?.includes(String(guildId))) return { ok: false, error: 'That member has not registered a birthday in this server.' };
    delete user.month;
    delete user.day;
    delete user.setAt;
    delete user.fixUsed;
    user.editedAt = new Date(now).toISOString();
    user.editedBy = editorId ? String(editorId) : null;
    return { ok: true, record: publicRecord(discordUserId, user) };
  });
}

// ── Server settings ───────────────────────────────────────────────────────────

export function getGuildBirthdaySettings(guildId) {
  const saved = loadBirthdayStore().guilds[String(guildId)] || {};
  return {
    enabled: saved.enabled !== false,
    channelId: saved.channelId ? String(saved.channelId) : null,
  };
}

/** Only the fields given change. channelId '' or null clears the channel. */
export function updateGuildBirthdaySettings(guildId, patch = {}) {
  return mutate((store) => {
    const key = String(guildId);
    const entry = store.guilds[key] || {};
    if (typeof patch.enabled === 'boolean') entry.enabled = patch.enabled;
    if (patch.channelId !== undefined) entry.channelId = patch.channelId ? String(patch.channelId) : null;
    store.guilds[key] = entry;
    return { enabled: entry.enabled !== false, channelId: entry.channelId || null };
  });
}

// ── Quotes ───────────────────────────────────────────────────────────

let quotesCache = null;
let quotesMtime = 0;

/** Birthday lines by uma name, from assets/birthday-quotes.json. Re-read when the file changes. */
export function loadBirthdayQuotes() {
  try {
    const mtime = fs.statSync(QUOTES_PATH).mtimeMs;
    if (!quotesCache || mtime !== quotesMtime) {
      const data = JSON.parse(fs.readFileSync(QUOTES_PATH, 'utf8'));
      quotesCache = data && typeof data === 'object' ? data : {};
      quotesMtime = mtime;
    }
  } catch {
    quotesCache ||= {};
  }
  return quotesCache;
}

function hashString(text) {
  let h = 2166136261;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The line a member hears: their oshi's, else Tazuna's. Stable for one member in one year. */
export function pickBirthdayLine(oshi, seed, quotes = loadBirthdayQuotes()) {
  const lines = oshi && Array.isArray(quotes[oshi]) && quotes[oshi].length ? quotes[oshi] : null;
  const pool = lines || TAZUNA_LINES;
  return { speaker: lines ? oshi : 'Tazuna', line: pool[hashString(seed) % pool.length] };
}

// ── Messages ──────────────────────────────────────────────────────────────────

function coinsFooter(coins, each = false) {
  return coins > 0 ? `🪙 +${coins.toLocaleString('en-US')} GambaCoins${each ? ' each' : ''} from Tazuna` : null;
}

/**
 * One member's birthday post. `coins` 0 when they already got this year's gift elsewhere.
 * `monthOnly` members (no day saved) get theirs on the 1st, worded for the whole month.
 */
export function buildWishMessage({ discordUserId, oshi = null, coins = 0, year, month = null, monthOnly = false, belated = false, characters = [], quotes, test = false, asPersona = false }) {
  const { speaker, line } = pickBirthdayLine(oshi, `${discordUserId}:${year}`, quotes);
  // Posted as the uma itself (webhook): its name and portrait are the poster, so the embed skips them.
  const thumb = speaker !== 'Tazuna' && !asPersona ? oshiThumbnail(speaker, characters) : null;
  const footer = coinsFooter(coins);
  const monthName = monthOnly && month ? MONTH_NAMES[month - 1] : null;
  const embed = {
    title: monthName ? `🎂 Happy ${monthName} birthday!` : belated ? '🎂 Happy belated birthday!' : '🎂 Happy birthday!',
    description: `“${line}”`,
    color: BIRTHDAY_COLOR,
    ...(speaker === 'Tazuna' || asPersona ? {} : { author: { name: `${speaker} has a message for you` } }),
    ...(thumb ? { thumbnail: { url: thumb } } : {}),
    ...(footer ? { footer: { text: footer } } : {}),
  };
  const greeting = monthOnly
    ? `Happy birthday month, <@${discordUserId}>! 🎉`
    : belated
      ? `Happy belated birthday, <@${discordUserId}>! 🎉`
      : `Happy birthday, <@${discordUserId}>! 🎉`;
  return {
    content: test ? '-# Test wish from the dashboard. No coins were given.' : greeting,
    embeds: [embed],
    allowed_mentions: test ? { parse: [] } : { users: [String(discordUserId)] },
  };
}

/** Who posts the wish when the uma posts as itself: { username, avatarUrl }, or null for Tazuna. */
export function wishPersona({ discordUserId, oshi = null, year, characters = [], quotes }) {
  const { speaker } = pickBirthdayLine(oshi, `${discordUserId}:${year}`, quotes);
  if (speaker === 'Tazuna') return null;
  return { username: speaker, avatarUrl: oshiThumbnail(speaker, characters) };
}

const personaFallbackWarned = new Set();

/**
 * Post one wish. With `deps.sendAs` (a channel webhook) the oshi uma posts it under its own
 * name and portrait; when Tazuna can't use a webhook there, Tazuna posts it with the portrait
 * in the embed instead. Returns { id, asPersona }.
 */
export async function postBirthdayWish(channelId, wish, deps) {
  const persona = deps.sendAs ? wishPersona(wish) : null;
  if (persona) {
    try {
      const sent = await deps.sendAs(channelId, buildWishMessage({ ...wish, asPersona: true }), persona);
      return { id: sent?.id ? String(sent.id) : null, asPersona: true };
    } catch (err) {
      if (!personaFallbackWarned.has(String(channelId))) {
        personaFallbackWarned.add(String(channelId));
        console.warn(`[birthdays] posting as the uma failed in channel ${channelId} (${err.status || err.message}); Tazuna posts instead. Give Tazuna Manage Webhooks there.`);
      }
    }
  }
  const sent = await deps.send(channelId, buildWishMessage(wish));
  return { id: sent?.id ? String(sent.id) : null, asPersona: false };
}

// ── Channel board ─────────────────────────────────────────────────────────────

/** "2026-12": the board's month. */
export function monthKeyOf(date) {
  return `${date.year}-${String(date.month).padStart(2, '0')}`;
}

/** The embed at the top of the birthday channel: this month's birthdays (hidden members left out). */
export function buildBoardMessage(guildId, today) {
  const month = today.month;
  const short = MONTH_NAMES[month - 1].slice(0, 3);
  const members = listGuildBirthdays(guildId).filter((m) => m.month === month && m.showInList);
  const dated = members.filter((m) => m.day).map((m) => {
    const isToday = isBirthdayOn(m, today);
    return `${isToday ? '🎉 ' : ''}**${short} ${m.day}** · <@${m.discordUserId}>${isToday ? ' · **today!**' : ''}`;
  });
  const monthOnly = members.filter((m) => !m.day).map((m) => `<@${m.discordUserId}>`);
  const parts = [];
  if (dated.length) parts.push(dated.join('\n'));
  if (monthOnly.length) parts.push(`**Sometime in ${MONTH_NAMES[month - 1]}**\n${monthOnly.join('\n')}`);
  return {
    embeds: [{
      title: `🎂 ${MONTH_NAMES[month - 1]} birthdays`,
      description: (parts.join('\n\n') || 'No birthdays this month yet.').slice(0, 4000),
      color: BIRTHDAY_COLOR,
      footer: { text: 'Save yours with /birthday set · Pick your uma with /oshi' },
    }],
    allowed_mentions: { parse: [] },
  };
}

function boardHash(payload) {
  return String(hashString(JSON.stringify(payload.embeds)));
}

function saveBoard(guildId, board) {
  mutate((store) => {
    const key = String(guildId);
    store.guilds[key] ||= {};
    store.guilds[key].board = board;
  });
}

function getBoard(guildId) {
  const board = loadBirthdayStore().guilds[String(guildId)]?.board;
  return board && typeof board === 'object' ? { wishMessageIds: [], personaWishIds: [], ...board } : null;
}

/**
 * Keep the board at the top of the birthday channel current. On a new month (or a new channel)
 * last month's board and wishes are deleted first, so the new board is the first message.
 */
async function syncBoardUnlocked(guildId, now, deps) {
  const settings = getGuildBirthdaySettings(guildId);
  if (!settings.enabled || !settings.channelId || !deps.isPremium(guildId)) return { action: 'skip' };
  const today = localDate(now);
  const monthKey = monthKeyOf(today);
  const payload = buildBoardMessage(guildId, today);
  const hash = boardHash(payload);
  const board = getBoard(guildId);

  if (board?.messageId && board.channelId === settings.channelId && board.monthKey === monthKey) {
    if (board.hash === hash) return { action: 'unchanged' };
    try {
      await deps.edit(board.channelId, board.messageId, payload);
      saveBoard(guildId, { ...board, hash });
      return { action: 'edited' };
    } catch (err) {
      if (err?.status !== 404) throw err;
      // Someone deleted the board: post it again below.
    }
  }

  if (board?.channelId) {
    if (board.messageId) await deps.remove(board.channelId, board.messageId);
    // Last month's wishes go too, to keep the channel clean. On a channel change they stay.
    if (board.channelId === settings.channelId && board.monthKey !== monthKey) {
      for (const id of board.wishMessageIds || []) await deps.remove(board.channelId, id);
      for (const id of board.personaWishIds || []) await (deps.removeAs || deps.remove)(board.channelId, id);
    }
  }
  const keepWishes = board?.channelId === settings.channelId && board?.monthKey === monthKey;
  const posted = await deps.send(settings.channelId, payload);
  saveBoard(guildId, {
    channelId: settings.channelId,
    monthKey,
    messageId: posted?.id ? String(posted.id) : null,
    hash,
    wishMessageIds: keepWishes ? board.wishMessageIds || [] : [],
    personaWishIds: keepWishes ? board.personaWishIds || [] : [],
  });
  return { action: 'posted' };
}

function recordWishMessage(guildId, channelId, monthKey, messageId, asPersona = false) {
  if (!messageId) return;
  mutate((store) => {
    const board = store.guilds[String(guildId)]?.board;
    if (!board || board.channelId !== channelId || board.monthKey !== monthKey) return;
    // Webhook posts are deleted through the webhook, so they're kept apart.
    const field = asPersona ? 'personaWishIds' : 'wishMessageIds';
    board[field] = [...(board[field] || []), String(messageId)];
  });
}

// One job at a time per server, so the tick and a refresh never post two boards.
const guildQueues = new Map();
function inGuildQueue(guildId, fn) {
  const key = String(guildId);
  const run = (guildQueues.get(key) || Promise.resolve()).then(fn);
  guildQueues.set(key, run.then(() => undefined, () => undefined));
  return run;
}

let postingDeps = null;

/** Set how the bot posts (Discord calls). Done once at startup; tests pass fakes. */
export function configureBirthdayPosting(deps) {
  postingDeps = deps;
}

export function syncBirthdayBoard(guildId, now = new Date(), deps = postingDeps) {
  if (!deps) return Promise.resolve({ action: 'skip' });
  return inGuildQueue(guildId, () => syncBoardUnlocked(guildId, now, deps));
}

/** Refresh the board after a change (register, edit, privacy, channel). Never throws. */
export function requestBoardRefresh(guildIds) {
  const ids = Array.isArray(guildIds) ? guildIds : [guildIds];
  return Promise.all(ids.filter(Boolean).map((id) => syncBirthdayBoard(id).catch((err) => {
    console.warn(`[birthdays] board refresh failed in ${id}: ${err.message}`);
    return { action: 'error' };
  })));
}

// ── Daily tick ────────────────────────────────────────────────────────────────

/** Pay this year's gift once. Returns the coins paid now (0 if paid already). */
function claimGift(discordUserId, year, coins, kind, now) {
  return mutate((store) => {
    const y = String(year);
    store.paid[y] ||= {};
    if (store.paid[y][String(discordUserId)]) return 0;
    store.paid[y][String(discordUserId)] = { coins, kind, at: new Date(now).toISOString() };
    return coins;
  });
}

function markPosted(year, guildId, apply) {
  mutate((store) => {
    const y = String(year);
    store.posted[y] ||= {};
    store.posted[y][String(guildId)] ||= { users: {}, months: {} };
    apply(store.posted[y][String(guildId)]);
  });
}

function dropGuild(discordUserId, guildId) {
  mutate((store) => {
    const user = store.users[String(discordUserId)];
    if (user?.guildIds) user.guildIds = user.guildIds.filter((id) => id !== String(guildId));
  });
}

async function wishGuild(guildId, now, deps, summary) {
  const { isPremium, isMember = async () => null, credit, characters = [] } = deps;
  const settings = getGuildBirthdaySettings(guildId);
  if (!settings.enabled || !settings.channelId || !isPremium(guildId)) return;

  try {
    const board = await syncBoardUnlocked(guildId, now, deps);
    if (board.action === 'posted') summary.boards += 1;
  } catch (err) {
    summary.errors.push(`board in ${guildId}: ${err.message}`);
  }

  const today = localDate(now);
  const monthKey = monthKeyOf(today);
  const done = loadBirthdayStore().posted[String(today.year)]?.[guildId] || { users: {}, months: {} };
  const members = listGuildBirthdays(guildId);

  // Drops members who left the server. Unknown (null) counts as still there.
  const stillHere = async (member) => {
    try {
      const here = await isMember(guildId, member.discordUserId);
      if (here === false) {
        dropGuild(member.discordUserId, guildId);
        return false;
      }
    } catch { /* keep them if Discord can't say */ }
    return true;
  };

  const payAndCredit = async (member, coins, kind) => {
    const paid = claimGift(member.discordUserId, today.year, coins, kind, now);
    if (paid > 0) {
      try {
        await credit(member.discordUserId, paid, member.displayName);
        summary.coins += paid;
      } catch (err) {
        summary.errors.push(`credit ${member.discordUserId}: ${err.message}`);
      }
    }
    return paid;
  };

  const post = async (wish, label) => {
    try {
      const sent = await postBirthdayWish(settings.channelId, wish, deps);
      recordWishMessage(guildId, settings.channelId, monthKey, sent.id, sent.asPersona);
      return true;
    } catch (err) {
      summary.errors.push(`${label} in ${guildId}: ${err.message}`);
      return false;
    }
  };

  const markUser = (member) => markPosted(today.year, guildId, (entry) => {
    entry.users[member.discordUserId] = new Date(now).toISOString();
  });

  // Month-only members first on the 1st, so their wishes sit right under the board.
  const monthSlot = String(today.month).padStart(2, '0');
  if (today.day === 1 && !done.months?.[monthSlot]) {
    markPosted(today.year, guildId, (entry) => { entry.months[monthSlot] = new Date(now).toISOString(); });
    const due = [];
    for (const member of members) {
      if (member.day || member.month !== today.month) continue;
      if (await stillHere(member)) due.push(member);
    }
    // One post each, same as full-date members, so everyone gets their own wish.
    for (const member of due) {
      const coins = await payAndCredit(member, MONTH_ONLY_COINS, 'month');
      markUser(member);
      const wish = { ...member, coins, year: today.year, month: today.month, monthOnly: true, characters };
      if (await post(wish, `month wish ${member.discordUserId}`)) summary.monthPosts += 1;
    }
  }

  for (const member of members) {
    if (!isBirthdayOn(member, today) || done.users?.[member.discordUserId]) continue;
    if (!(await stillHere(member))) continue;
    const coins = await payAndCredit(member, FULL_DATE_COINS, 'date');
    markUser(member);
    if (await post({ ...member, coins, year: today.year, characters }, `wish ${member.discordUserId}`)) {
      summary.wished += 1;
    }
  }

  // Late sign-ups: their birthday this month already passed (or the 1st's month post went out
  // before they saved it), so they get a belated wish now.
  for (const member of members) {
    if (!isLateThisMonth(member, today, done) || done.users?.[member.discordUserId]) continue;
    if (!(await stillHere(member))) continue;
    if (member.day) {
      const coins = await payAndCredit(member, FULL_DATE_COINS, 'date');
      markUser(member);
      if (await post({ ...member, coins, year: today.year, belated: true, characters }, `belated wish ${member.discordUserId}`)) {
        summary.wished += 1;
      }
    } else {
      const coins = await payAndCredit(member, MONTH_ONLY_COINS, 'month');
      markUser(member);
      const wish = { ...member, coins, year: today.year, month: today.month, monthOnly: true, characters };
      if (await post(wish, `month wish ${member.discordUserId}`)) summary.monthPosts += 1;
    }
  }
}

/**
 * True when a member of this month missed their wish: a full date earlier this month, or a
 * month-only birthday saved after the 1st's posts went out (or after the 1st with no posts).
 * Members wished on the 1st before this change have no per-member mark, so the month-only
 * check compares when they saved (or staff edited) it with when the 1st's posts were made.
 */
export function isLateThisMonth(member, today, done = {}) {
  if (member.month !== today.month) return false;
  if (member.day) {
    if (isBirthdayOn(member, today)) return false;
    return member.day < today.day;
  }
  if (today.day === 1) return false;
  const monthPostedAt = done.months?.[String(today.month).padStart(2, '0')];
  if (!monthPostedAt) return true;
  const savedAt = Math.max(Date.parse(member.setAt || '') || 0, Date.parse(member.editedAt || '') || 0);
  return savedAt > Date.parse(monthPostedAt);
}

/**
 * Keep every premium server's birthday channel current: the board, today's wishes and gifts.
 * @param {Date} now
 * @param {{
 *   isPremium: (guildId: string) => boolean,
 *   send: (channelId: string, payload: object) => Promise<{ id?: string }|null>,
 *   edit: (channelId: string, messageId: string, payload: object) => Promise<unknown>,
 *   remove: (channelId: string, messageId: string) => Promise<unknown>,
 *   sendAs?: (channelId: string, payload: object, persona: { username: string, avatarUrl: string|null }) => Promise<{ id?: string }|null>,
 *   removeAs?: (channelId: string, messageId: string) => Promise<unknown>,
 *   isMember?: (guildId: string, userId: string) => Promise<boolean|null>,
 *   credit: (userId: string, coins: number, displayName: string|null) => Promise<unknown>|unknown,
 *   characters?: object[],
 * }} deps
 */
export async function runBirthdayTick(now = new Date(), deps = postingDeps) {
  const summary = { wished: 0, monthPosts: 0, boards: 0, coins: 0, errors: [] };
  if (!deps) return summary;
  for (const guildId of Object.keys(loadBirthdayStore().guilds)) {
    await inGuildQueue(guildId, () => wishGuild(guildId, now, deps, summary));
  }
  return summary;
}

const TICK_MS = 5 * 60 * 1000;

export function startBirthdayCron(deps) {
  configureBirthdayPosting(deps);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await runBirthdayTick(new Date(), deps);
      if (summary.wished || summary.monthPosts || summary.boards) {
        console.log(`[birthdays] wished ${summary.wished}, month posts ${summary.monthPosts}, boards ${summary.boards}, coins ${summary.coins}`);
      }
      for (const error of summary.errors) console.warn(`[birthdays] ${error}`);
    } catch (err) {
      console.error('[birthdays] tick failed:', err.message);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 30 * 1000).unref?.();
  setInterval(tick, TICK_MS).unref?.();
}
