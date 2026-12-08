import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { DATA_DIR } from './dataDir.js';
const STORE_PATH = path.join(DATA_DIR, 'dashboard.json');

export const DEFAULT_FEATURES = {
  overview: true,
  planner: false,
  applicants: false,
  apply: false,
  tournaments: false,
};

const FEATURE_KEYS = Object.keys(DEFAULT_FEATURES);

const DEFAULT_SITE = {
  slug: null,
  siteName: 'Tazuna Clubs',
  networkName: 'Club network',
  description: 'Club performance overview and applications.',
  theme: 'slate',
  applyTitle: 'Apply to a club',
  applyBlocked: 'This trainer cannot apply to this club network.',
  publicEyebrow: 'Club dashboard',
  tenureNote: 'Months in any registered club count together. uma.moe monthly history is the source, so months before it was tracking are missing.',
  premium: false,
  // Club name tag players add to their in-game name (e.g. "@BUNS"); colored on image boards.
  nameTag: '',
  // One color for the tag on every club's image board (#rrggbb). Empty = each club's card color.
  nameTagColor: '',
  // Empty means "no overrides": resolveFeatures() decides from the premium entitlement.
  // Baked-in false values here would be indistinguishable from a deliberate opt-out.
  features: {},
  managers: [],
};

let writeQueue = Promise.resolve();

function withLock(fn) {
  const run = () => fn();
  writeQueue = writeQueue.then(run, run);
  return writeQueue;
}

function emptyStore() {
  return {
    sites: {},
    clubSettings: {},
    planning: {},
    blacklist: {},
    memberLinks: {},
    directory: {},
    staffExtra: {},
    tournaments: {},
    membersCache: {},
    tenureCache: {},
  };
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadStore() {
  ensureDataDir();
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    // `sightings` was a write-only daily log that grew forever; drop it on the next save.
    delete parsed.sightings;
    return { ...emptyStore(), ...parsed };
  } catch (err) {
    if (err.code === 'ENOENT') return emptyStore();
    throw err;
  }
}

function saveStore(store) {
  ensureDataDir();
  fs.writeFileSync(STORE_PATH, `${JSON.stringify(store)}\n`, 'utf8');
}

export function getDashboardMaxClubs() {
  const n = Number(process.env.DASHBOARD_MAX_CLUBS || 8);
  return Number.isFinite(n) && n > 0 ? Math.min(20, Math.trunc(n)) : 8;
}

export function getSite(guildId) {
  const store = loadStore();
  const row = store.sites[String(guildId)] || {};
  return {
    ...DEFAULT_SITE,
    ...row,
    guildId: String(guildId),
    // Nested merge: a stored partial `features` must not drop the defaults.
    features: { ...DEFAULT_FEATURES, ...(row.features || {}) },
    managers: Array.isArray(row.managers) ? row.managers : [],
  };
}

/** Raw per-network feature overrides, without the defaults merged in. */
export function getStoredFeatureOverrides(guildId) {
  const store = loadStore();
  const row = store.sites[String(guildId)] || {};
  return row.features && typeof row.features === 'object' ? row.features : {};
}

/**
 * Manager entry for one Discord user, with the clubs they may see.
 * `clubIds: null` means every club in the network (owners).
 */
export function getManagerEntry(guildId, discordId) {
  const id = String(discordId);
  const site = getSite(guildId);
  return site.managers.find((row) => String(row.discordId) === id) || null;
}

export function setSiteManagers(guildId, managers) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const current = { ...DEFAULT_SITE, ...(store.sites[g] || {}) };
    const rows = (Array.isArray(managers) ? managers : [])
      .map((row) => {
        const discordId = String(row?.discordId || '').trim();
        if (!/^\d{5,32}$/.test(discordId)) return null;
        const clubIds = Array.isArray(row?.clubIds) && row.clubIds.length
          ? row.clubIds.map((id) => String(id))
          : null;
        return {
          discordId,
          label: String(row?.label || 'Manager'),
          role: row?.role === 'owner' ? 'owner' : 'manager',
          clubIds,
        };
      })
      .filter(Boolean);
    store.sites[g] = { ...current, managers: rows };
    saveStore(store);
    return rows;
  });
}

export function resolveGuildRef(ref) {
  const raw = String(ref || '').trim();
  if (!raw) return null;
  const store = loadStore();
  if (store.sites[raw]) return raw;
  for (const [guildId, site] of Object.entries(store.sites)) {
    if (site?.slug && String(site.slug).toLowerCase() === raw.toLowerCase()) return guildId;
  }
  return raw;
}

export function listPublicTenants() {
  const store = loadStore();
  return Object.entries(store.sites).map(([guildId, site]) => ({
    guildId,
    slug: site.slug || guildId,
    siteName: site.siteName || DEFAULT_SITE.siteName,
  }));
}

/** Root path segments the web app owns; a network URL name can never take one. */
export const RESERVED_SLUGS = new Set([
  'api', 'assets', 'g', 'staff', 'apply', 'tourney', 'interactions', 'admin', 'gamba', 'help',
  // Served by app.js after the dashboard mounts; a slug must never shadow them.
  'terms', 'privacy',
]);

function slugError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/**
 * Turn a requested URL name into a slug ("Dust Bunny!" -> "dust-bunny") or throw a 400.
 * Digits-only names are refused so a slug can never look like another server's ID.
 */
export function normalizeSlug(raw) {
  const slug = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (slug.length < 3 || slug.length > 32) throw slugError('URL names must be 3 to 32 letters, numbers or dashes.');
  if (/^\d+$/.test(slug)) throw slugError('URL names need at least one letter.');
  if (RESERVED_SLUGS.has(slug)) throw slugError(`"${slug}" is reserved. Pick another URL name.`);
  return slug;
}

/** True once a network has a saved site record (premium via /club setpremium, trial or admin). */
export function hasSiteRecord(guildId) {
  return Boolean(loadStore().sites[String(guildId)]);
}

/** Create the site record with defaults if it doesn't exist yet. */
export async function ensureSite(guildId) {
  if (hasSiteRecord(guildId)) return getSite(guildId);
  return saveSite(guildId, {});
}

export function saveSite(guildId, patch) {
  return withLock(() => {
    const store = loadStore();
    const key = String(guildId);
    const current = { ...DEFAULT_SITE, ...(store.sites[key] || {}) };
    const next = { ...current, ...patch };
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'slug')) {
      // A newly requested name is validated; empty clears it back to the server ID.
      next.slug = patch.slug ? normalizeSlug(patch.slug) : null;
    } else if (next.slug) {
      const slug = String(next.slug).trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
      next.slug = slug || null;
    }
    if (next.slug) {
      for (const [otherId, site] of Object.entries(store.sites)) {
        if (otherId !== key && site?.slug && site.slug === next.slug) {
          throw slugError('That URL name is already taken.', 409);
        }
      }
    }
    store.sites[key] = next;
    if (store.membersCache) delete store.membersCache[key];
    saveStore(store);
    return getSite(key);
  });
}

export function getClubSettingsMap(guildId) {
  const store = loadStore();
  return store.clubSettings[String(guildId)] || {};
}

export function upsertClubSettings(guildId, circleId, patch) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const c = String(circleId);
    if (!store.clubSettings[g]) store.clubSettings[g] = {};
    store.clubSettings[g][c] = { ...(store.clubSettings[g][c] || {}), ...patch };
    if (store.membersCache) delete store.membersCache[g];
    saveStore(store);
    return store.clubSettings[g][c];
  });
}

export function getPlanning(guildId) {
  const store = loadStore();
  const row = store.planning[String(guildId)];
  return {
    board: row?.board || { status: 'draft', updatedAt: null, confirmedAt: null },
    assignments: Array.isArray(row?.assignments) ? row.assignments : [],
  };
}

export function savePlanning(guildId, assignments) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const unique = new Map();
    for (const item of assignments) unique.set(`${item.entityType}:${item.entityId}`, item);
    store.planning[g] = {
      board: { status: 'draft', updatedAt: new Date().toISOString(), confirmedAt: null },
      assignments: [...unique.values()],
    };
    if (store.membersCache) delete store.membersCache[g];
    saveStore(store);
    return getPlanning(g);
  });
}

export function confirmPlanning(guildId) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const current = store.planning[g] || { board: {}, assignments: [] };
    const now = new Date().toISOString();
    store.planning[g] = {
      assignments: current.assignments || [],
      board: { status: 'confirmed', updatedAt: now, confirmedAt: now },
    };
    saveStore(store);
    return getPlanning(g);
  });
}

export function listBlacklist(guildId) {
  const store = loadStore();
  return Array.isArray(store.blacklist[String(guildId)]) ? store.blacklist[String(guildId)] : [];
}

export function findBlacklistMatch(guildId, umaId, discordUsername) {
  const entries = listBlacklist(guildId);
  const uma = String(umaId || '').trim();
  const name = String(discordUsername || '').trim().toLowerCase();
  return entries.find((entry) => (
    (uma && String(entry.umaId) === uma)
    || (name && String(entry.discordUsernameNormalized || entry.discordUsername || '').toLowerCase() === name)
  )) || null;
}

export function addBlacklist(guildId, { umaId, discordUsername, reason, createdBy }) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const entries = Array.isArray(store.blacklist[g]) ? store.blacklist[g] : [];
    const nextId = entries.reduce((max, entry) => Math.max(max, Number(entry.id) || 0), 0) + 1;
    const entry = {
      id: nextId,
      umaId: String(umaId || '').trim(),
      discordUsername: String(discordUsername || '').trim(),
      discordUsernameNormalized: String(discordUsername || '').trim().toLowerCase(),
      reason: String(reason || ''),
      createdBy: String(createdBy || ''),
      createdAt: new Date().toISOString(),
    };
    entries.push(entry);
    store.blacklist[g] = entries;
    saveStore(store);
    return entry;
  });
}

export function deleteBlacklist(guildId, id) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const entries = Array.isArray(store.blacklist[g]) ? store.blacklist[g] : [];
    const next = entries.filter((entry) => Number(entry.id) !== Number(id));
    const changed = next.length !== entries.length;
    store.blacklist[g] = next;
    if (changed) saveStore(store);
    return changed;
  });
}

export function listMemberLinks(guildId) {
  const store = loadStore();
  const map = store.memberLinks[String(guildId)] || {};
  return Object.entries(map).map(([umaId, discordId]) => ({ umaId, discordId: String(discordId) }));
}

export function upsertMemberLink(guildId, umaId, discordId) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const id = String(umaId || '').trim();
    if (!store.memberLinks[g]) store.memberLinks[g] = {};
    const discord = String(discordId || '').trim();
    if (!id) throw new Error('Uma ID is required.');
    if (!discord) {
      delete store.memberLinks[g][id];
      saveStore(store);
      return null;
    }
    if (!/^\d{5,32}$/.test(discord)) throw new Error('Discord ID must be a numeric snowflake.');
    for (const [otherUma, otherDiscord] of Object.entries(store.memberLinks[g])) {
      if (String(otherDiscord) === discord && otherUma !== id) delete store.memberLinks[g][otherUma];
    }
    store.memberLinks[g][id] = discord;
    saveStore(store);
    return { umaId: id, discordId: discord };
  });
}

export function listStaffExtra(guildId) {
  const store = loadStore();
  return Array.isArray(store.staffExtra[String(guildId)]) ? store.staffExtra[String(guildId)] : [];
}

/**
 * Clubs a Discord user is currently in, derived from managed rosters:
 * memberLinks maps umaId -> discordId, directory maps umaId -> currentCircleId.
 * Used to scope what a non-manager sees on the dashboard.
 */
export function listClubsForDiscordUser(guildId, discordId) {
  const store = loadStore();
  const g = String(guildId);
  const id = String(discordId);
  const links = store.memberLinks[g] || {};
  const directory = store.directory[g] || {};
  const out = new Set();
  for (const [umaId, discord] of Object.entries(links)) {
    if (String(discord) !== id) continue;
    const circleId = directory[umaId]?.currentCircleId;
    if (circleId) out.add(String(circleId));
  }
  return [...out];
}

export function addStaffExtra(guildId, { discordId, label }) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const id = String(discordId || '').trim();
    if (!/^\d{5,32}$/.test(id)) throw new Error('Discord ID must be a numeric snowflake.');
    const rows = Array.isArray(store.staffExtra[g]) ? store.staffExtra[g] : [];
    if (rows.some((row) => String(row.discordId) === id)) {
      return rows.find((row) => String(row.discordId) === id);
    }
    const row = { discordId: id, label: String(label || 'Staff'), clubIds: [] };
    rows.push(row);
    store.staffExtra[g] = rows;
    saveStore(store);
    return row;
  });
}

export function removeStaffExtra(guildId, discordId) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const rows = Array.isArray(store.staffExtra[g]) ? store.staffExtra[g] : [];
    const next = rows.filter((row) => String(row.discordId) !== String(discordId));
    store.staffExtra[g] = next;
    saveStore(store);
    return next.length !== rows.length;
  });
}

function jstDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(now);
}

const MAX_PAST_NAMES = 20;

function realName(value) {
  const name = String(value || '').trim();
  return name && name !== 'Unknown' ? name : '';
}

/**
 * The name fields for a directory row seen today as `ign`. When the trainer had a different name
 * before, the old one moves to `pastNames` (newest first) with the days it was seen.
 */
export function withNameHistory(existing, ign, today) {
  const row = existing || {};
  const next = realName(ign);
  const previous = realName(row.ign);
  const pastNames = Array.isArray(row.pastNames) ? row.pastNames : [];
  if (!next) return { ign: previous || 'Unknown', nameSince: row.nameSince || row.firstSeenOn || today, pastNames };
  if (!previous || previous === next) {
    return { ign: next, nameSince: row.nameSince || row.firstSeenOn || today, pastNames };
  }
  // Back to the name before within the same day: one uma.moe source lagged the other, so undo it.
  if (row.nameSince === today && pastNames[0]?.ign === next) {
    return { ign: next, nameSince: pastNames[0].from || row.firstSeenOn || today, pastNames: pastNames.slice(1) };
  }
  const past = {
    ign: previous,
    from: row.nameSince || row.firstSeenOn || null,
    until: row.lastSeenOn || today,
  };
  return { ign: next, nameSince: today, pastNames: [past, ...pastNames].slice(0, MAX_PAST_NAMES) };
}

export function recordManagedRoster(guildId, circleId, members) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    const club = String(circleId);
    const today = jstDate();
    if (!store.directory[g]) store.directory[g] = {};
    const present = (members || [])
      .map((member) => ({
        umaId: String(member.umaId || '').trim(),
        ign: String(member.ign || '').trim() || 'Unknown',
      }))
      .filter((member) => member.umaId);
    const presentIds = new Set(present.map((member) => member.umaId));
    for (const member of present) {
      const existing = store.directory[g][member.umaId] || {};
      store.directory[g][member.umaId] = {
        umaId: member.umaId,
        ...withNameHistory(existing, member.ign, today),
        currentCircleId: club,
        lastCircleId: club,
        firstSeenOn: existing.firstSeenOn || today,
        lastSeenOn: today,
      };
    }
    for (const [umaId, row] of Object.entries(store.directory[g])) {
      if (row.currentCircleId === club && !presentIds.has(umaId)) {
        store.directory[g][umaId] = { ...row, currentCircleId: null };
      }
    }
    saveStore(store);
  });
}

/**
 * Updates a former member's name from their uma.moe profile (no roster load refreshes it).
 * Returns the row's past names. Current members and unknown trainers are left alone.
 */
export function recordTrainerName(guildId, umaId, ign) {
  return withLock(() => {
    const store = loadStore();
    const row = store.directory[String(guildId)]?.[String(umaId)];
    if (!row) return [];
    // Current members are renamed by roster loads only, so two uma.moe sources never take turns.
    if (row.currentCircleId) return Array.isArray(row.pastNames) ? row.pastNames : [];
    const named = withNameHistory(row, ign, jstDate());
    if (named.ign !== row.ign || named.nameSince !== row.nameSince) {
      store.directory[String(guildId)][String(umaId)] = { ...row, ...named };
      saveStore(store);
    }
    return named.pastNames;
  });
}

export function listMemberDirectory(guildId) {
  const store = loadStore();
  const g = String(guildId);
  const links = store.memberLinks[g] || {};
  const tenure = store.tenureCache?.[g] || {};
  return Object.values(store.directory[g] || {}).map((row) => {
    const cached = tenure[row.umaId] || null;
    return {
      ...row,
      networkMonths: cached && Number.isFinite(Number(cached.networkMonths)) ? Number(cached.networkMonths) : null,
      historyIncomplete: Boolean(cached?.historyIncomplete),
      firstNetworkMonth: cached?.firstNetworkMonth || null,
      status: row.currentCircleId ? 'current' : 'former',
      discordId: links[row.umaId] || null,
    };
  });
}

const TENURE_CACHE_MS = 7 * 24 * 60 * 60 * 1000;

/** A trainer's cached tenure, or null once it is older than a week (`maxAgeMs` to accept older). */
export function getTenureCache(guildId, umaId, { maxAgeMs = TENURE_CACHE_MS } = {}) {
  const store = loadStore();
  const row = store.tenureCache?.[String(guildId)]?.[String(umaId)];
  if (!row?.savedAt || Date.now() - Number(row.savedAt) > maxAgeMs) return null;
  return row;
}

/** Saves several trainers' tenure in one write. `entries` is [[umaId, summary], ...]. */
export function saveTenureCacheMany(guildId, entries) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    if (!store.tenureCache) store.tenureCache = {};
    if (!store.tenureCache[g]) store.tenureCache[g] = {};
    const savedAt = Date.now();
    for (const [umaId, summary] of entries || []) {
      store.tenureCache[g][String(umaId)] = {
        networkMonths: summary.networkMonths,
        firstNetworkMonth: summary.firstNetworkMonth,
        lastNetworkMonth: summary.lastNetworkMonth,
        historyIncomplete: summary.historyIncomplete,
        savedAt,
      };
    }
    saveStore(store);
    return store.tenureCache[g];
  });
}

export async function saveTenureCache(guildId, umaId, summary) {
  const rows = await saveTenureCacheMany(guildId, [[umaId, summary]]);
  return rows[String(umaId)];
}

export function getMembersCache(guildId) {
  const store = loadStore();
  return store.membersCache[String(guildId)] || null;
}

export function setClubOrder(guildId, circleIds) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    if (!store.clubSettings[g]) store.clubSettings[g] = {};
    circleIds.map(String).forEach((id, index) => {
      store.clubSettings[g][id] = { ...(store.clubSettings[g][id] || {}), sortOrder: index };
    });
    if (store.membersCache) delete store.membersCache[g];
    saveStore(store);
    return circleIds.map(String);
  });
}

/**
 * Swaps the applicant list inside the cached public payload without touching savedAt, so a
 * staff approve/delete shows on the overview at once without forcing a uma.moe rebuild.
 */
export function replaceCachedApplicants(guildId, applicants) {
  return withLock(() => {
    const store = loadStore();
    const row = store.membersCache?.[String(guildId)];
    if (!row?.payload) return false;
    row.payload = { ...row.payload, applicants };
    saveStore(store);
    return true;
  });
}

export function setMembersCache(guildId, payload) {
  return withLock(() => {
    const store = loadStore();
    store.membersCache[String(guildId)] = {
      savedAt: Date.now(),
      payload,
    };
    saveStore(store);
    return payload;
  });
}

function guildTournaments(store, guildId) {
  const g = String(guildId);
  if (!store.tournaments[g]) {
    store.tournaments[g] = { nextId: 1, nextPlayerId: 1, items: [] };
  }
  return store.tournaments[g];
}

export function listTournaments(guildId) {
  const store = loadStore();
  const pack = guildTournaments(store, guildId);
  return pack.items.map((item) => ({
    ...item.tournament,
    playerCount: (item.players || []).length,
  }));
}

export function listTournamentsForUser(guildId, discordId, isManager) {
  const store = loadStore();
  const pack = guildTournaments(store, guildId);
  return pack.items
    .filter((item) => isManager || (item.players || []).some((player) => String(player.discordId) === String(discordId)))
    .map((item) => ({ ...item.tournament, playerCount: (item.players || []).length }));
}

export function getTournamentBoard(guildId, id) {
  const store = loadStore();
  const pack = guildTournaments(store, guildId);
  const item = pack.items.find((row) => Number(row.tournament.id) === Number(id));
  if (!item) return null;
  return {
    tournament: item.tournament,
    players: item.players || [],
    picks: item.picks || [],
  };
}

export function createTournament(guildId, input) {
  return withLock(() => {
    const store = loadStore();
    const pack = guildTournaments(store, guildId);
    const id = pack.nextId++;
    const now = new Date().toISOString();
    const tournament = {
      id,
      name: input.name,
      rounds: input.rounds,
      eventDate: input.eventDate,
      createdAt: now,
      updatedAt: now,
      locked: false,
    };
    pack.items.push({ tournament, players: [], picks: [] });
    saveStore(store);
    return tournament;
  });
}

export function updateTournament(guildId, id, input) {
  return withLock(() => {
    const store = loadStore();
    const pack = guildTournaments(store, guildId);
    const item = pack.items.find((row) => Number(row.tournament.id) === Number(id));
    if (!item) return null;
    item.tournament = {
      ...item.tournament,
      ...input,
      id: item.tournament.id,
      updatedAt: new Date().toISOString(),
    };
    saveStore(store);
    return item.tournament;
  });
}

export function deleteTournament(guildId, id) {
  return withLock(() => {
    const store = loadStore();
    const pack = guildTournaments(store, guildId);
    const before = pack.items.length;
    pack.items = pack.items.filter((row) => Number(row.tournament.id) !== Number(id));
    if (pack.items.length === before) return false;
    saveStore(store);
    return true;
  });
}

export function replaceTournamentRoster(guildId, id, players) {
  return withLock(() => {
    const store = loadStore();
    const pack = guildTournaments(store, guildId);
    const item = pack.items.find((row) => Number(row.tournament.id) === Number(id));
    if (!item) throw new Error('Tournament not found.');
    item.players = players.map((player, index) => ({
      id: pack.nextPlayerId++,
      tournamentId: Number(id),
      discordId: String(player.discordId),
      displayName: String(player.displayName),
      team: Number(player.team || 1),
      distance: player.distance || 'mile',
      sortOrder: player.sortOrder ?? index,
      umaId: player.umaId ?? null,
    }));
    item.picks = (item.picks || []).filter((pick) => item.players.some((player) => player.id === pick.playerId));
    item.tournament.updatedAt = new Date().toISOString();
    saveStore(store);
    return item.players;
  });
}

export function saveTournamentPick(guildId, input) {
  return withLock(() => {
    const store = loadStore();
    const pack = guildTournaments(store, guildId);
    const item = pack.items.find((row) => Number(row.tournament.id) === Number(input.tournamentId));
    if (!item) throw new Error('Tournament not found.');
    if (item.tournament.locked && !input.isManager) throw new Error('Picks are locked.');
    const player = (item.players || []).find((row) => Number(row.id) === Number(input.playerId));
    if (!player) throw new Error('Player not found.');
    if (!input.isManager && String(player.discordId) !== String(input.actorDiscordId)) {
      throw new Error('You can only edit your own picks.');
    }
    item.picks = (item.picks || []).filter((pick) => !(
      Number(pick.playerId) === Number(input.playerId) && Number(pick.round) === Number(input.round)
    ));
    const pick = {
      playerId: Number(input.playerId),
      round: Number(input.round),
      team: player.team,
      characterId: input.characterId,
      characterName: input.characterName,
      updatedAt: new Date().toISOString(),
      updatedBy: input.updatedBy || '',
    };
    item.picks.push(pick);
    saveStore(store);
    return pick;
  });
}

export function clearTournamentPick(guildId, input) {
  return withLock(() => {
    const store = loadStore();
    const pack = guildTournaments(store, guildId);
    const item = pack.items.find((row) => Number(row.tournament.id) === Number(input.tournamentId));
    if (!item) throw new Error('Tournament not found.');
    if (item.tournament.locked && !input.isManager) throw new Error('Picks are locked.');
    const player = (item.players || []).find((row) => Number(row.id) === Number(input.playerId));
    if (!player) throw new Error('Player not found.');
    if (!input.isManager && String(player.discordId) !== String(input.actorDiscordId)) {
      throw new Error('You can only edit your own picks.');
    }
    item.picks = (item.picks || []).filter((pick) => !(
      Number(pick.playerId) === Number(input.playerId) && Number(pick.round) === Number(input.round)
    ));
    saveStore(store);
    return true;
  });
}

/**
 * Seed a network's club settings (and, on first run, its site record).
 * Branding is supplied by the caller — nothing here is specific to one community,
 * so the same command works for any club network.
 *
 * options: { branding?: { slug, siteName, networkName, theme, publicEyebrow, description },
 *            premium?: boolean, features?: object, managers?: [] }
 */
export function seedClubSettings(guildId, clubs, options = {}) {
  return withLock(() => {
    const store = loadStore();
    const g = String(guildId);
    if (!store.clubSettings[g]) store.clubSettings[g] = {};
    for (const club of clubs) {
      const id = String(club.circleId);
      if (store.clubSettings[g][id]) continue;
      store.clubSettings[g][id] = {
        dailyTarget: club.dailyTarget,
        promotionRatio: club.promotionRatio ?? 1.25,
        severeRatio: club.severeRatio ?? 0.5,
        inactiveDays: club.inactiveDays ?? 3,
        promotionEnabled: club.promotionEnabled !== false,
        rankGrade: club.rankGrade ?? null,
      };
    }
    // Branding is applied only on first seed; management fields are refreshed on
    // every run so an admin can add managers or flip premium without editing JSON.
    const branding = options.branding || {};
    const current = store.sites[g] || { ...DEFAULT_SITE };
    const next = { ...current };
    if (!store.sites[g]) {
      next.slug = branding.slug
        ? String(branding.slug).trim().toLowerCase().replace(/[^a-z0-9-]/g, '') || null
        : null;
      next.siteName = branding.siteName || DEFAULT_SITE.siteName;
      next.networkName = branding.networkName || DEFAULT_SITE.networkName;
      next.description = branding.description || DEFAULT_SITE.description;
      next.theme = branding.theme || DEFAULT_SITE.theme;
      next.publicEyebrow = branding.publicEyebrow || DEFAULT_SITE.publicEyebrow;
    }
    if (options.premium !== undefined) next.premium = options.premium === true;
    if (options.features) {
      next.features = { ...DEFAULT_FEATURES, ...(current.features || {}), ...options.features };
    }
    if (Array.isArray(options.managers)) {
      next.managers = options.managers
        .map((row) => {
          const discordId = String(row?.discordId || '').trim();
          if (!/^\d{5,32}$/.test(discordId)) return null;
          const clubIds = Array.isArray(row?.clubIds) && row.clubIds.length
            ? row.clubIds.map((id) => String(id))
            : null;
          return {
            discordId,
            label: String(row?.label || 'Manager'),
            role: row?.role === 'owner' ? 'owner' : 'manager',
            clubIds,
          };
        })
        .filter(Boolean);
    }
    store.sites[g] = next;
    saveStore(store);
  });
}
