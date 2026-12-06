// A member's oshi uma: the uma they cheer for. Set with /oshi.
// Used for birthday wishes today; kept on its own so profiles and other features can use it later.
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './dataDir.js';

const OSHI_PATH = path.join(DATA_DIR, 'oshi.json');

function loadStore() {
  try {
    if (!fs.existsSync(OSHI_PATH)) return {};
    const data = JSON.parse(fs.readFileSync(OSHI_PATH, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(OSHI_PATH), { recursive: true });
  fs.writeFileSync(OSHI_PATH, JSON.stringify(store, null, 2));
}

/** The member's oshi uma name, or null. */
export function getOshi(discordUserId) {
  return loadStore()[String(discordUserId)]?.oshi || null;
}

/** Set (name) or clear (null) a member's oshi. Returns the saved name or null. */
export function setOshi(discordUserId, oshi, now = Date.now()) {
  const store = loadStore();
  const key = String(discordUserId);
  if (oshi) store[key] = { oshi: String(oshi), setAt: new Date(now).toISOString() };
  else delete store[key];
  saveStore(store);
  return oshi || null;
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

const ICON_BASE = 'https://gametora.com/images/umamusume/characters/icons';

/** The uma's 4-digit character id ("1001" for Special Week), from a card id like "100101 - Special Week". */
export function oshiCharaId(oshi, characters = []) {
  if (!oshi) return null;
  for (const row of characters) {
    if (row?.character_name !== oshi) continue;
    const match = /^(\d{4})\d{2}\b/.exec(String(row.id || ''));
    if (match) return match[1];
  }
  return null;
}

/** The uma's portrait: GameTora's square character icon, else the original outfit's full art. */
export function oshiThumbnail(oshi, characters = []) {
  if (!oshi) return null;
  const charaId = oshiCharaId(oshi, characters);
  if (charaId) return `${ICON_BASE}/chr_icon_${charaId}.png`;
  const rows = characters.filter((row) => row?.character_name === oshi && row.thumbnail);
  const original = rows.find((row) => row.type === 'Original') || rows[0];
  return original?.thumbnail || null;
}
