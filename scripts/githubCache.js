import fetch from 'node-fetch';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ASSETS_DIR = path.resolve(__dirname, '..', 'assets');

// In-memory cache
const cache = {
  supporters: [],
  skills: [],
  characters: [],
  schedule: [],
  events: [],
  users: [],
  races: [],
  champsmeets: [],
  leagueofheroes: [],
  maps: [],
  customraces: [],
  legendraces: [],
  misc: [],
  resources: [],
  epithets: [],
  guides: [],
};

// GitHub raw URLs
const urls = {
  supporters: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/supporter.json',
  skills: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/skill.json',
  characters: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/character.json',
  races: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/races.json',
  champsmeets: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/champsmeet.json',
  leagueofheroes: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/leagueofheroes.json',
  maps: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/maps.json',
  customraces: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/customraces.json',
  legendraces: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/legendrace.json',
  schedule: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/schedule.json',
  misc: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/misc.json',
  resources: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/resources.json',
  epithets: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/epithets.json',
  guides: 'https://raw.githubusercontent.com/JustWastingTime/TazunaDiscordBot/heads/main/assets/guides.json',
};

const localFiles = {
  supporters: 'supporter.json',
  skills: 'skill.json',
  characters: 'character.json',
  races: 'races.json',
  champsmeets: 'champsmeet.json',
  leagueofheroes: 'leagueofheroes.json',
  maps: 'maps.json',
  customraces: 'customraces.json',
  legendraces: 'legendrace.json',
  schedule: 'schedule.json',
  misc: 'misc.json',
  resources: 'resources.json',
  epithets: 'epithets.json',
  guides: 'guides.json',
};

// Files that may not exist yet (new data files before they reach main): treat as empty.
const OPTIONAL_CACHE_KEYS = new Set(['customraces', 'guides', 'leagueofheroes']);

// Function to fetch a JSON file
async function readLocalJson(fileName) {
  const filePath = path.join(ASSETS_DIR, fileName);
  const raw = await fs.readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

async function loadCacheEntry(key, useLocalAssets) {
  if (useLocalAssets) {
    try {
      return await readLocalJson(localFiles[key]);
    } catch (err) {
      if (OPTIONAL_CACHE_KEYS.has(key) && err?.code === 'ENOENT') return [];
      throw err;
    }
  }

  const url = urls[key];
  const res = await fetch(url);
  if (OPTIONAL_CACHE_KEYS.has(key) && res.status === 404) return [];
  if (!res.ok) throw new Error(`[CacheUpdater] Failed to fetch ${url}: ${res.status}`);
  return await res.json();
}

let updateInFlight = null;
const pinnedUntil = new Map();

/** Swap one cache array in place so existing imports see the new rows immediately. */
export function replaceCacheEntry(key, data, pinMs = 15 * 60 * 1000) {
  if (!Array.isArray(data)) throw new Error(`Cache "${key}" must be an array.`);
  if (!Array.isArray(cache[key])) cache[key] = [];
  cache[key].length = 0;
  cache[key].push(...data);
  pinnedUntil.set(key, Date.now() + pinMs);
}

// Function to update all cached data
async function updateCache() {
  if (updateInFlight) return updateInFlight;

  updateInFlight = (async () => {
    const localSetting = String(process.env.USE_LOCAL_ASSETS ?? '').toLowerCase().trim();
    const useLocalAssets = (localSetting === '1' || localSetting === 'true' || localSetting === 'yes');

    console.log(`[CacheUpdater] Updating JSON cache from ${useLocalAssets ? 'local assets' : 'GitHub'}...`);
    const nextData = {};
    for (const key of Object.keys(urls)) {
      try {
        const pinned = (pinnedUntil.get(key) || 0) > Date.now();
        nextData[key] = await loadCacheEntry(key, useLocalAssets || pinned);
      } catch (err) {
        const src = useLocalAssets ? localFiles[key] : urls[key];
        throw new Error(`[CacheUpdater] Failed loading "${key}" from ${src}: ${err.message}`);
      }
    }

    // Mutate arrays in place so existing references keep seeing fresh data.
    for (const key of Object.keys(nextData)) {
      if (!Array.isArray(cache[key])) cache[key] = [];
      cache[key].length = 0;
      cache[key].push(...nextData[key]);
    }
    console.log('[CacheUpdater] Cache updated successfully.');
  })();

  try {
    await updateInFlight;
  } catch (err) {
    console.error('[CacheUpdater] Error updating cache:', err);
    throw err;
  } finally {
    updateInFlight = null;
  }
}

// Initial fetch
await updateCache();

// Refresh every day
// unref() so a script or test that imports the cache can still exit; the web server keeps the bot alive.
setInterval(updateCache, 1000 * 60 * 60 * 24).unref(); // 1 day

export { updateCache, localFiles };
export default cache;