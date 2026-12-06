// Trainer badges for the staff trainer profile.
//
// Tenure badges come from network months (time in any registered club): 3, 6 and 9 months, then
// every full year. Club medals are gold, silver and bronze for a club's top three trainers by fans
// gained in a finished month.
//
// Medals need each club's member list for past months. uma.moe serves those per month
// (/api/v4/circles?circle_id=&year=&month=), and a finished month never changes, so each club month
// is fetched once and its top three kept in data/club-medals.json.
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './dataDir.js';
import { fetchUmaJson, getCircleApiUrl, getMemberFanStats, getUmaApiKey } from './clubService.js';
import { getEffectiveJstPeriod } from './dashboardPerformance.js';

const MEDALS_PATH = path.join(DATA_DIR, 'club-medals.json');

/** How far back the background fill looks for a club's months. */
export const MEDAL_LOOKBACK_MONTHS = 24;
const FILL_SPACING_MS = 1500;
const MAX_FAILURES_IN_A_ROW = 3;
/** How long opening a profile waits for the trainer's missing months before showing what it has. */
const PROFILE_WAIT_MS = 6000;

export const MEDAL_NAMES = { 1: 'Gold', 2: 'Silver', 3: 'Bronze' };

// ---- Tenure badges ----

function tenureLabel(months) {
  if (months < 12) return { label: `${months} months`, short: `${months}M` };
  const years = months / 12;
  return { label: `${years} year${years === 1 ? '' : 's'}`, short: `${years}Y` };
}

/** Milestones in months: 3, 6, 9, 12, 24, 36 ... up to the first one past `upTo`. */
function tenureMilestones(upTo) {
  const list = [3, 6, 9];
  for (let m = 12; list[list.length - 1] <= upTo; m += 12) list.push(m);
  return list;
}

/**
 * Earned tenure badges for `months` network months, and the next one to earn.
 * @returns {{ earned: object[], next: object|null }}
 */
export function tenureBadges(months) {
  const total = Number.isFinite(Number(months)) ? Math.max(0, Math.floor(Number(months))) : 0;
  const all = tenureMilestones(total).map((m) => ({ id: `tenure-${m}`, months: m, ...tenureLabel(m) }));
  const earned = all.filter((badge) => badge.months <= total);
  const nextBadge = all.find((badge) => badge.months > total) || null;
  return {
    earned,
    next: nextBadge ? { ...nextBadge, monthsToGo: nextBadge.months - total } : null,
  };
}

// ---- Month helpers ----

export function monthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function parseMonthKey(key) {
  const [year, month] = String(key).split('-').map(Number);
  return { year, month };
}

function monthIndex(year, month) {
  return year * 12 + (month - 1);
}

function fromIndex(index) {
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** The newest club month whose numbers are final (the one before the current club month). */
export function lastFinishedMonth(now = new Date()) {
  const period = getEffectiveJstPeriod(now);
  return fromIndex(monthIndex(period.year, period.month + 1) - 1);
}

// ---- Top three for one club month ----

/**
 * The club's top three by fans gained in that month, from uma.moe's month view of the club.
 * Members with no gain get no medal. Ties go to whoever uma.moe lists first.
 */
export function topThreeForMonth(data, year, month) {
  const members = Array.isArray(data?.members) ? data.members : [];
  const ranked = members
    .filter((m) => m && m.viewer_id != null)
    .filter((m) => (m.year == null || Number(m.year) === year) && (m.month == null || Number(m.month) === month))
    .map((m) => ({
      viewerId: String(m.viewer_id),
      name: String(m.trainer_name || '').trim() || String(m.viewer_id),
      fans: Math.max(0, Math.round(getMemberFanStats(m.daily_fans).contributionFans || 0)),
    }))
    .filter((m) => m.fans > 0)
    .sort((a, b) => b.fans - a.fans);
  return ranked.slice(0, 3).map((m, index) => ({ ...m, place: index + 1 }));
}

// ---- Store ----

function loadStore() {
  try {
    if (!fs.existsSync(MEDALS_PATH)) return { circles: {} };
    const data = JSON.parse(fs.readFileSync(MEDALS_PATH, 'utf8'));
    return { circles: data?.circles && typeof data.circles === 'object' ? data.circles : {} };
  } catch {
    return { circles: {} };
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(MEDALS_PATH), { recursive: true });
  fs.writeFileSync(MEDALS_PATH, JSON.stringify(store, null, 2));
}

function circleEntry(store, circleId) {
  const id = String(circleId);
  if (!store.circles[id] || typeof store.circles[id] !== 'object') store.circles[id] = { months: {} };
  store.circles[id].months ||= {};
  return store.circles[id];
}

/** The stored top three for a club month, `[]` for a month with no members, or undefined if never fetched. */
export function getClubMonth(circleId, year, month) {
  return loadStore().circles[String(circleId)]?.months?.[monthKey(year, month)];
}

/**
 * Saves a club month's top three. `empty` means uma.moe had no members for the club that month
 * (before it was created or tracked), so older months are not asked for either.
 */
export function saveClubMonth(circleId, year, month, { name = null, top = [], empty = false } = {}) {
  const store = loadStore();
  const entry = circleEntry(store, circleId);
  const key = monthKey(year, month);
  if (name) entry.name = name;
  entry.months[key] = top;
  if (empty && (!entry.floor || key > entry.floor)) entry.floor = key;
  saveStore(store);
}

/** True when the month is at or before the newest month uma.moe had no members for this club. */
function beforeClubFloor(circleId, year, month) {
  const floor = loadStore().circles[String(circleId)]?.floor;
  return Boolean(floor && monthKey(year, month) <= floor);
}

function hasClubMonth(circleId, year, month) {
  return getClubMonth(circleId, year, month) !== undefined || beforeClubFloor(circleId, year, month);
}

// ---- Fetching ----

export function circleMonthUrl(circleId, year, month) {
  return `${getCircleApiUrl(circleId)}&year=${year}&month=${month}`;
}

async function fetchAndSaveClubMonth(circleId, year, month, priority, fetchJson = fetchUmaJson) {
  const data = await fetchJson(circleMonthUrl(circleId, year, month), { priority });
  const top = topThreeForMonth(data, year, month);
  const empty = !Array.isArray(data?.members) || data.members.length === 0;
  saveClubMonth(circleId, year, month, { name: data?.circle?.name || null, top, empty });
  return top;
}

function isStopError(error) {
  return Boolean(error?.rateLimited || error?.busy || error?.status === 403);
}

/**
 * Club months to fetch for a set of clubs: every finished month in the lookback window that isn't
 * stored yet, newest first. Months before the club existed are skipped when its creation date is
 * known, and once uma.moe returns an empty month for it.
 */
export function missingClubMonths(clubs, now = new Date(), lookback = MEDAL_LOOKBACK_MONTHS) {
  const last = lastFinishedMonth(now);
  const lastIdx = monthIndex(last.year, last.month);
  const out = [];
  for (let idx = lastIdx; idx > lastIdx - lookback; idx -= 1) {
    const { year, month } = fromIndex(idx);
    for (const club of clubs) {
      const created = club.createdAt ? new Date(club.createdAt) : null;
      if (created && Number.isFinite(created.getTime())) {
        const c = getEffectiveJstPeriod(created);
        if (idx < monthIndex(c.year, c.month + 1)) continue;
      }
      if (!hasClubMonth(club.id, year, month)) out.push({ circleId: String(club.id), year, month });
    }
  }
  return out;
}

const filling = new Map();

async function runFill(key, jobs, { priority = 'low', spacingMs = FILL_SPACING_MS, fetchJson } = {}) {
  let done = 0;
  let failures = 0;
  for (const job of jobs) {
    if (hasClubMonth(job.circleId, job.year, job.month)) continue;
    try {
      await fetchAndSaveClubMonth(job.circleId, job.year, job.month, priority, fetchJson);
      done += 1;
      failures = 0;
    } catch (error) {
      // A club month uma.moe doesn't have: remember it as empty so it isn't asked for again.
      if (error?.status === 404) {
        saveClubMonth(job.circleId, job.year, job.month, { top: [], empty: true });
      } else {
        failures += 1;
        // A rate limit, a refused key or uma.moe being down applies to every month: try again on a later load.
        if (isStopError(error) || failures >= MAX_FAILURES_IN_A_ROW) {
          console.warn(`[medals] ${key}: stopped after ${done} month(s): ${error.message}`);
          return;
        }
        console.warn(`[medals] ${job.circleId} ${monthKey(job.year, job.month)}: ${error.message}`);
      }
    }
    // The pause never keeps the process alive on its own (shutdown, tests).
    if (spacingMs) await new Promise((resolve) => setTimeout(resolve, spacingMs).unref?.());
  }
  if (done) console.log(`[medals] ${key}: saved ${done} club month(s).`);
}

/**
 * Fetches missing finished months for a guild's clubs in the background, one at a time at low
 * priority, and stops at the first rate limit (a later page load picks it up again).
 * @param {{ id: string, createdAt?: string|null }[]} clubs
 */
export function warmClubMedals(guildId, clubs, options = {}) {
  const key = String(guildId);
  if (filling.has(key)) return filling.get(key);
  if (!options.fetchJson && !getUmaApiKey()) return Promise.resolve();
  const jobs = missingClubMonths(clubs, options.now);
  if (!jobs.length) return Promise.resolve();
  const run = runFill(`guild ${key}`, jobs, options)
    .catch((error) => console.warn(`[medals] fill failed for guild ${key}: ${error.message}`))
    .finally(() => filling.delete(key));
  filling.set(key, run);
  return run;
}

// ---- One trainer ----

/** Every club month in the trainer's registered-club stints, inside the lookback window. */
export function stintMonths(stints, now = new Date(), lookback = MEDAL_LOOKBACK_MONTHS) {
  const last = lastFinishedMonth(now);
  const lastIdx = monthIndex(last.year, last.month);
  const out = [];
  for (const stint of stints || []) {
    const start = monthIndex(stint.startYear, stint.startMonth);
    const end = Math.min(monthIndex(stint.endYear, stint.endMonth), lastIdx);
    for (let idx = Math.max(start, lastIdx - lookback + 1); idx <= end; idx += 1) {
      out.push({ circleId: String(stint.circleId), circleName: stint.circleName, ...fromIndex(idx) });
    }
  }
  return out;
}

/** Medals the trainer holds in the stored club months, newest first. */
export function medalsFor(umaId, months) {
  const id = String(umaId);
  const medals = [];
  for (const m of months) {
    const top = getClubMonth(m.circleId, m.year, m.month);
    const hit = Array.isArray(top) ? top.find((row) => String(row.viewerId) === id) : null;
    if (!hit) continue;
    medals.push({
      place: hit.place,
      medal: MEDAL_NAMES[hit.place],
      year: m.year,
      month: m.month,
      circleId: m.circleId,
      circleName: m.circleName || m.circleId,
      fans: hit.fans,
    });
  }
  return medals.sort((a, b) => monthIndex(b.year, b.month) - monthIndex(a.year, a.month) || a.place - b.place);
}

/**
 * Badges for one trainer's profile. Fetches the club months their stints need that aren't stored
 * yet, waiting up to a few seconds; anything still missing then is fetched in the background and
 * reported as `medalsPending`.
 */
export async function buildTrainerBadges(umaId, summary, options = {}) {
  const now = options.now || new Date();
  const months = stintMonths(summary?.stints, now);
  const missing = months.filter((m) => !hasClubMonth(m.circleId, m.year, m.month));
  let pending = false;
  if (missing.length) {
    const key = `trainer ${umaId}`;
    const run = filling.get(key) || runFill(key, missing.reverse(), {
      priority: options.priority || 'normal',
      spacingMs: 0,
      fetchJson: options.fetchJson,
    }).finally(() => filling.delete(key));
    filling.set(key, run);
    const waitMs = options.waitMs ?? PROFILE_WAIT_MS;
    let timer;
    await Promise.race([run, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); timer.unref?.(); })]);
    clearTimeout(timer);
    pending = months.some((m) => !hasClubMonth(m.circleId, m.year, m.month));
  }
  const tenure = tenureBadges(summary?.networkMonths);
  return {
    tenure: tenure.earned,
    nextTenure: tenure.next,
    medals: medalsFor(umaId, months),
    medalsPending: pending,
  };
}

/**
 * Every stored medal the trainer holds in these clubs, newest first. Unlike `medalsFor`, this
 * needs no club history: a trainer in a club month's top three was in that club that month.
 * @param {{ id: string, name?: string }[]} clubs
 */
export function medalsInClubs(umaId, clubs) {
  const store = loadStore();
  const months = [];
  for (const club of clubs || []) {
    const entry = store.circles[String(club.id)];
    for (const key of Object.keys(entry?.months || {})) {
      const { year, month } = parseMonthKey(key);
      months.push({ circleId: String(club.id), circleName: club.name || entry.name || String(club.id), year, month });
    }
  }
  return medalsFor(umaId, months);
}

/** Fills one club's missing finished months in the background (used after a /profile reply). */
export function warmClubMonths(circleId, options = {}) {
  return warmClubMedals(`club ${circleId}`, [{ id: String(circleId) }], options);
}
