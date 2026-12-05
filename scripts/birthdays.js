// Birthday wishes for members of premium servers.
//
// A member registers a birthday once with /birthday set: the month only (for privacy) or the
// month and day. The year is never asked for. After that it is locked, apart from one fix in the
// first 24 hours; staff change it from the dashboard. A member may also pick an oshi uma, who then
// says the birthday line instead of Tazuna.
//
// Every few minutes the tick looks at each premium server with a birthday channel:
//  - members with a full date get their own post on the day, at midnight in the server's time zone
//  - members who gave only the month share one post on the 1st of that month
// Each member gets the GambaCoin gift once a year, however many servers they get wished in.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DATA_DIR } from './dataDir.js';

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
const MONTH_POST_CHUNK = 20;

export const BIRTHDAY_COLOR = 0xFF8FB1;
export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
/** Days in each month, counting February 29 so leap-day birthdays can be saved. */
const MAX_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export const DEFAULT_SETTINGS = Object.freeze({ enabled: true, channelId: null, utcOffset: 0 });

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
export function localDate(now, utcOffset = 0) {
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

/** Offsets offered for a server's time zone: UTC-12 to UTC+14 in hours. */
export function normalizeUtcOffset(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 2) / 2;
  if (rounded < -12 || rounded > 14) return null;
  return rounded;
}

export function formatUtcOffset(offset) {
  const n = Number(offset) || 0;
  if (n === 0) return 'UTC';
  const sign = n > 0 ? '+' : '-';
  const abs = Math.abs(n);
  const hours = Math.floor(abs);
  const minutes = Math.round((abs - hours) * 60);
  return `UTC${sign}${hours}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`;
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
    oshi: user.oshi || null,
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

/** Set or clear (null) a member's oshi uma. Anyone can change their oshi any time. */
export function setOshi(discordUserId, oshi, { displayName = null } = {}) {
  return mutate((store) => {
    const user = userEntry(store, discordUserId);
    if (displayName) user.displayName = displayName;
    user.oshi = oshi || null;
    return publicRecord(discordUserId, user);
  });
}

/** Show or hide in /birthday list, and get or stop wishes in one server. Only the fields given change. */
export function setBirthdayPrivacy(discordUserId, guildId, { showInList, wishHere } = {}) {
  return mutate((store) => {
    const user = userEntry(store, discordUserId);
    if (typeof showInList === 'boolean') user.showInList = showInList;
    if (wishHere === true) addGuild(user, guildId);
    if (wishHere === false) user.guildIds = user.guildIds.filter((id) => id !== String(guildId));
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
    utcOffset: normalizeUtcOffset(saved.utcOffset) ?? DEFAULT_SETTINGS.utcOffset,
  };
}

/** Only the fields given change. channelId '' or null clears the channel. */
export function updateGuildBirthdaySettings(guildId, patch = {}) {
  return mutate((store) => {
    const key = String(guildId);
    const entry = store.guilds[key] || {};
    if (typeof patch.enabled === 'boolean') entry.enabled = patch.enabled;
    if (patch.channelId !== undefined) entry.channelId = patch.channelId ? String(patch.channelId) : null;
    if (patch.utcOffset !== undefined) {
      const offset = normalizeUtcOffset(patch.utcOffset);
      if (offset === null) throw Object.assign(new Error('Pick a time zone from UTC-12 to UTC+14.'), { statusCode: 400 });
      entry.utcOffset = offset;
    }
    store.guilds[key] = entry;
    return {
      enabled: entry.enabled !== false,
      channelId: entry.channelId || null,
      utcOffset: normalizeUtcOffset(entry.utcOffset) ?? DEFAULT_SETTINGS.utcOffset,
    };
  });
}

// ── Oshi and quotes ───────────────────────────────────────────────────────────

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

/** Every uma name once, from character.json rows. */
export function oshiNames(characters = []) {
  const names = new Set();
  for (const row of characters) {
    const name = String(row?.character_name || '').trim();
    if (name) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** Match what a member typed to an uma name (case and punctuation don't matter). */
export function resolveOshi(input, characters = []) {
  const flat = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const q = flat(input);
  if (!q) return null;
  const names = oshiNames(characters);
  return names.find((name) => flat(name) === q)
    || names.find((name) => flat(name).startsWith(q))
    || null;
}

export function oshiAutocompleteChoices(query, characters = []) {
  const q = String(query || '').trim().toLowerCase();
  const names = oshiNames(characters);
  const starts = names.filter((name) => name.toLowerCase().startsWith(q));
  const contains = names.filter((name) => !name.toLowerCase().startsWith(q) && name.toLowerCase().includes(q));
  return [...starts, ...contains].slice(0, 25).map((name) => ({ name, value: name }));
}

/** The uma's portrait for the embed: the original outfit if there is one. */
export function oshiThumbnail(oshi, characters = []) {
  if (!oshi) return null;
  const rows = characters.filter((row) => row?.character_name === oshi && row.thumbnail);
  const original = rows.find((row) => row.type === 'Original') || rows[0];
  return original?.thumbnail || null;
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

/** One member's birthday post. `coins` 0 when they already got this year's gift elsewhere. */
export function buildWishMessage({ discordUserId, oshi = null, coins = 0, year, characters = [], quotes, test = false }) {
  const { speaker, line } = pickBirthdayLine(oshi, `${discordUserId}:${year}`, quotes);
  const thumb = speaker !== 'Tazuna' ? oshiThumbnail(speaker, characters) : null;
  const footer = coinsFooter(coins);
  const embed = {
    title: '🎂 Happy birthday!',
    description: `“${line}”`,
    color: BIRTHDAY_COLOR,
    ...(speaker === 'Tazuna' ? {} : { author: { name: `${speaker} has a message for you` } }),
    ...(thumb ? { thumbnail: { url: thumb } } : {}),
    ...(footer ? { footer: { text: footer } } : {}),
  };
  return {
    content: test ? '-# Test wish from the dashboard. No coins were given.' : `Happy birthday, <@${discordUserId}>! 🎉`,
    embeds: [embed],
    allowed_mentions: test ? { parse: [] } : { users: [String(discordUserId)] },
  };
}

/** Posts for everyone with a month-only birthday this month, split into chunks. */
export function buildMonthMessages({ month, year, members, coins = MONTH_ONLY_COINS, quotes }) {
  const messages = [];
  for (let i = 0; i < members.length; i += MONTH_POST_CHUNK) {
    const chunk = members.slice(i, i + MONTH_POST_CHUNK);
    const lines = chunk.map((member) => {
      if (!member.oshi) return `🎂 <@${member.discordUserId}>`;
      const { speaker, line } = pickBirthdayLine(member.oshi, `${member.discordUserId}:${year}`, quotes);
      return speaker === 'Tazuna'
        ? `🎂 <@${member.discordUserId}>`
        : `🎂 <@${member.discordUserId}>\n-# **${speaker}**: “${line}”`;
    });
    const footer = coinsFooter(coins, true);
    messages.push({
      content: chunk.map((m) => `<@${m.discordUserId}>`).join(' '),
      embeds: [{
        title: `🎉 Happy birthday month, ${MONTH_NAMES[month - 1]} trainers!`,
        description: [
          i === 0 ? 'Everyone born this month, have a wonderful birthday, whichever day it is!' : null,
          i === 0 ? '' : null,
          ...lines,
        ].filter((l) => l !== null).join('\n'),
        color: BIRTHDAY_COLOR,
        ...(footer ? { footer: { text: footer } } : {}),
      }],
      allowed_mentions: { users: chunk.map((m) => String(m.discordUserId)) },
    });
  }
  return messages;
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

/**
 * Post today's wishes in every premium server with a birthday channel, and pay gifts.
 * @param {Date} now
 * @param {{
 *   isPremium: (guildId: string) => boolean,
 *   send: (channelId: string, payload: object) => Promise<unknown>,
 *   isMember?: (guildId: string, userId: string) => Promise<boolean|null>,
 *   credit: (userId: string, coins: number, displayName: string|null) => Promise<unknown>|unknown,
 *   characters?: object[],
 * }} deps
 */
export async function runBirthdayTick(now = new Date(), deps) {
  const { isPremium, send, isMember = async () => null, credit, characters = [] } = deps;
  const store = loadBirthdayStore();
  const summary = { wished: 0, monthPosts: 0, coins: 0, errors: [] };

  for (const [guildId, raw] of Object.entries(store.guilds)) {
    const settings = getGuildBirthdaySettings(guildId);
    if (!settings.enabled || !settings.channelId || !raw) continue;
    if (!isPremium(guildId)) continue;
    const today = localDate(now, settings.utcOffset);
    const done = store.posted[String(today.year)]?.[guildId] || { users: {}, months: {} };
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

    for (const member of members) {
      if (!isBirthdayOn(member, today) || done.users?.[member.discordUserId]) continue;
      if (!(await stillHere(member))) continue;
      const coins = await payAndCredit(member, FULL_DATE_COINS, 'date');
      markPosted(today.year, guildId, (entry) => { entry.users[member.discordUserId] = new Date(now).toISOString(); });
      try {
        await send(settings.channelId, buildWishMessage({ ...member, coins, year: today.year, characters }));
        summary.wished += 1;
      } catch (err) {
        summary.errors.push(`wish ${member.discordUserId} in ${guildId}: ${err.message}`);
      }
    }

    const monthKey = String(today.month).padStart(2, '0');
    if (today.day === 1 && !done.months?.[monthKey]) {
      markPosted(today.year, guildId, (entry) => { entry.months[monthKey] = new Date(now).toISOString(); });
      const due = [];
      for (const member of members) {
        if (member.day || member.month !== today.month) continue;
        if (await stillHere(member)) due.push(member);
      }
      if (due.length) {
        let paidCount = 0;
        for (const member of due) if (await payAndCredit(member, MONTH_ONLY_COINS, 'month')) paidCount += 1;
        // The footer says "each" only when everyone got the gift here (not already this year elsewhere).
        const coins = paidCount === due.length ? MONTH_ONLY_COINS : 0;
        for (const payload of buildMonthMessages({ month: today.month, year: today.year, members: due, coins })) {
          try {
            await send(settings.channelId, payload);
            summary.monthPosts += 1;
          } catch (err) {
            summary.errors.push(`month post in ${guildId}: ${err.message}`);
          }
        }
      }
    }
  }
  return summary;
}

const TICK_MS = 5 * 60 * 1000;

export function startBirthdayCron(deps) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await runBirthdayTick(new Date(), deps);
      if (summary.wished || summary.monthPosts) {
        console.log(`[birthdays] wished ${summary.wished}, month posts ${summary.monthPosts}, coins ${summary.coins}`);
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
