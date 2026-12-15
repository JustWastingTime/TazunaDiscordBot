import { fetchUmaJson, getUserProfileUrl } from './clubService.js';
import { getGuildClubs } from './clubDatabase.js';
import { getEffectiveJstPeriod } from './dashboardPerformance.js';
import { getTenureCache, listMemberDirectory, recordTrainerName, saveTenureCache, saveTenureCacheMany } from './dashboardStore.js';
import { withTourneyBadges } from './tourneys.js';
import { buildTrainerBadges, medalsInClubs, tenureBadges, warmClubMonths } from './clubMedals.js';

function monthIndex(year, month) {
  return year * 12 + (month - 1);
}

function monthStamp(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Months the trainer spent in any registered club, from uma.moe monthly history.
 * Moving between registered clubs keeps the total. Months outside those clubs do not count.
 * If the oldest month uma.moe has is already inside a registered club, earlier time is unknown.
 */
export function summarizeNetworkTenure(monthly, registered, options = {}) {
  const clubs = new Map((registered || []).map((club) => [String(club.id), club.name || String(club.id)]));
  const rows = (Array.isArray(monthly) ? monthly : [])
    .map((row) => ({
      year: Number(row?.year),
      month: Number(row?.month),
      circleId: row?.circle_id == null || String(row.circle_id).trim() === '' ? '' : String(row.circle_id),
    }))
    .filter((row) => Number.isInteger(row.year) && row.month >= 1 && row.month <= 12);
  rows.sort((a, b) => monthIndex(a.year, a.month) - monthIndex(b.year, b.month));

  const seen = new Set();
  const unique = [];
  for (const row of rows) {
    const key = monthIndex(row.year, row.month);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }

  const now = options.now || new Date();
  const period = getEffectiveJstPeriod(now);
  const currentYear = period.year;
  const currentMonth = period.month + 1;
  const currentCircleId = options.currentCircleId ? String(options.currentCircleId) : '';
  const currentKey = monthIndex(currentYear, currentMonth);
  if (currentCircleId && clubs.has(currentCircleId) && !seen.has(currentKey)) {
    unique.push({ year: currentYear, month: currentMonth, circleId: currentCircleId });
    unique.sort((a, b) => monthIndex(a.year, a.month) - monthIndex(b.year, b.month));
  }

  const inNetwork = unique.filter((row) => clubs.has(row.circleId));
  const stints = [];
  for (const row of inNetwork) {
    const key = monthIndex(row.year, row.month);
    const last = stints[stints.length - 1];
    if (last && last.circleId === row.circleId && key === last.endKey + 1) {
      last.endYear = row.year;
      last.endMonth = row.month;
      last.endKey = key;
      last.monthCount += 1;
    } else if (last && last.circleId === row.circleId && key === last.endKey) {
      continue;
    } else {
      stints.push({
        circleId: row.circleId,
        circleName: clubs.get(row.circleId) || row.circleId,
        startYear: row.year,
        startMonth: row.month,
        endYear: row.year,
        endMonth: row.month,
        endKey: key,
        monthCount: 1,
      });
    }
  }

  const first = inNetwork[0] || null;
  const last = inNetwork[inNetwork.length - 1] || null;
  const oldest = unique[0] || null;
  const historyIncomplete = Boolean(
    first && (!oldest || monthIndex(oldest.year, oldest.month) === monthIndex(first.year, first.month)),
  );
  const firstNetworkMonth = first ? monthStamp(first.year, first.month) : null;
  const historyNote = historyIncomplete && firstNetworkMonth
    ? `At least this long. uma.moe’s oldest month is already in a registered club, so time before ${firstNetworkMonth} is missing.`
    : null;

  return {
    networkMonths: inNetwork.length,
    firstNetworkMonth,
    lastNetworkMonth: last ? monthStamp(last.year, last.month) : null,
    historyIncomplete,
    historyNote,
    stints: stints.map((stint) => ({
      circleId: stint.circleId,
      circleName: stint.circleName,
      startYear: stint.startYear,
      startMonth: stint.startMonth,
      endYear: stint.endYear,
      endMonth: stint.endMonth,
      monthCount: stint.monthCount,
    })),
  };
}

async function tenureForTrainer(umaId, registered, priority = 'normal') {
  const root = await fetchUmaJson(getUserProfileUrl(umaId), { priority });
  const trainer = root?.trainer ?? root?.user ?? root?.profile ?? root;
  const circle = root?.circle ?? trainer?.circle ?? null;
  const currentCircleId = circle?.circle_id ?? circle?.id ?? null;
  const summary = summarizeNetworkTenure(root?.fan_history?.monthly, registered, {
    currentCircleId,
  });
  return {
    ign: trainer?.name ?? trainer?.trainer_name ?? null,
    currentCircleId: currentCircleId == null ? null : String(currentCircleId),
    ...summary,
  };
}

const SAVE_EVERY = 20;
const TENURE_SPACING_MS = 1500;
const warming = new Map();

async function runTenureWarm(guildId, umaIds) {
  const registered = getGuildClubs(guildId).map((club) => ({
    id: String(club.circleId),
    name: club.circleName || String(club.circleId),
  }));
  const pending = [...new Set((umaIds || []).map((id) => String(id || '').trim()).filter(Boolean))]
    .filter((umaId) => !getTenureCache(guildId, umaId));
  if (!pending.length) return;
  console.log(`[tenure] refreshing ${pending.length} trainer(s) for guild ${guildId}`);
  let cursor = 0;
  let batch = [];
  const flush = async () => {
    if (!batch.length) return;
    const entries = batch;
    batch = [];
    await saveTenureCacheMany(guildId, entries);
  };
  // Tenure is nice-to-have, so it runs one profile at a time and gives way to the dashboard and
  // leaderboards: it stops as soon as uma.moe rate-limits, and resumes on a later page load.
  let stopped = false;
  const workers = Array.from({ length: Math.min(1, pending.length) }, async () => {
    while (cursor < pending.length && !stopped) {
      const umaId = pending[cursor];
      cursor += 1;
      try {
        batch.push([umaId, await tenureForTrainer(umaId, registered, 'low')]);
        if (batch.length >= SAVE_EVERY) await flush();
      } catch (error) {
        // A rate limit or a refused profile endpoint (403) applies to every trainer, not just this one.
        if (error.rateLimited || error.busy || error.status === 403) {
          stopped = true;
          console.warn(`[tenure] stopped after ${cursor - 1} of ${pending.length}: ${error.message}`);
          break;
        }
        console.warn(`[tenure] ${umaId}: ${error.message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, TENURE_SPACING_MS));
    }
  });
  await Promise.all(workers);
  await flush();
}

/**
 * Refreshes expired tenure entries in the background. Callers do not wait for it: the
 * directory is served from whatever is cached, and fills in on later loads.
 */
export function warmNetworkTenure(guildId, umaIds) {
  const key = String(guildId);
  if (warming.has(key)) return warming.get(key);
  const run = runTenureWarm(guildId, umaIds)
    .catch((error) => console.warn(`[tenure] warm failed for guild ${key}: ${error.message}`))
    .finally(() => warming.delete(key));
  warming.set(key, run);
  return run;
}

export async function buildMemberProfile(guildId, umaId) {
  const id = String(umaId || '').trim();
  const registered = getGuildClubs(guildId).map((club) => ({
    id: String(club.circleId),
    name: club.circleName || String(club.circleId),
  }));
  const summary = await tenureForTrainer(id, registered, 'high');
  await saveTenureCache(guildId, id, summary);
  // A former member's row keeps the name they left with; their uma.moe profile has the newest one.
  if (summary.ign) await recordTrainerName(guildId, id, summary.ign);
  const directory = listMemberDirectory(guildId).find((row) => row.umaId === id);
  const current = registered.find((club) => club.id === summary.currentCircleId) || null;
  const lastStint = summary.stints[summary.stints.length - 1] || null;
  const badges = withTourneyBadges(await buildTrainerBadges(id, summary).catch((error) => {
    console.warn(`[medals] badges for ${id}: ${error.message}`);
    return null;
  }), { umaId: id, discordId: directory?.discordId || null });
  return {
    umaId: id,
    ign: summary.ign || directory?.ign || id,
    discordId: directory?.discordId || null,
    status: current ? 'current' : summary.networkMonths > 0 ? 'former' : 'unknown',
    currentCircleId: current?.id || null,
    currentClubName: current?.name || null,
    lastCircleId: lastStint?.circleId || null,
    lastClubName: lastStint?.circleName || null,
    networkMonths: summary.networkMonths,
    firstNetworkMonth: summary.firstNetworkMonth,
    lastNetworkMonth: summary.lastNetworkMonth,
    historyIncomplete: summary.historyIncomplete,
    historyNote: summary.historyNote,
    stints: summary.stints,
    pastNames: Array.isArray(directory?.pastNames) ? directory.pastNames : [],
    umaMoeUrl: `https://uma.moe/profile/${id}`,
    badges,
  };
}

/**
 * Badges for the Discord /profile: tenure in this server's registered clubs and medals from the
 * club months already stored. It asks uma.moe for nothing while the reply waits; afterwards the
 * trainer's own club's missing months are filled in the background (when it is registered here).
 * @returns {{ badges: object, later: () => void } | null} null outside a server or without clubs
 */
export function buildProfileBadges(guildId, viewerId, { monthly = null, currentCircleId = null } = {}) {
  if (!guildId || !viewerId) return null;
  const registered = getGuildClubs(guildId).map((club) => ({
    id: String(club.circleId),
    name: club.circleName || String(club.circleId),
  }));
  if (!registered.length) return null;
  let networkMonths = null;
  if (Array.isArray(monthly) && monthly.length) {
    networkMonths = summarizeNetworkTenure(monthly, registered, { currentCircleId }).networkMonths;
  } else {
    const cached = getTenureCache(guildId, viewerId, { maxAgeMs: Infinity });
    networkMonths = cached ? Number(cached.networkMonths) || 0 : null;
  }
  const tenure = tenureBadges(networkMonths ?? 0);
  const medals = medalsInClubs(viewerId, registered);
  const ownClub = currentCircleId && registered.some((club) => club.id === String(currentCircleId))
    ? String(currentCircleId)
    : null;
  return {
    badges: {
      networkMonths,
      tenure: networkMonths == null ? [] : tenure.earned,
      nextTenure: networkMonths == null ? null : tenure.next,
      medals,
    },
    later: () => { if (ownClub) void warmClubMonths(ownClub); },
  };
}

/**
 * Badges for the /profile Fun stuff page. With the trainer's uma.moe club history (`monthly`) the
 * months their stints need are fetched now if missing (waiting a few seconds, the rest in the
 * background, like the dashboard profile); without it, only the stored months count.
 * @returns {Promise<object|null>} null outside a server or without registered clubs
 */
export async function buildProfileBadgesFull(guildId, viewerId, { monthly = null, currentCircleId = null, ...options } = {}) {
  if (!Array.isArray(monthly) || !monthly.length) {
    const built = buildProfileBadges(guildId, viewerId, { currentCircleId });
    built?.later();
    return built?.badges ?? null;
  }
  if (!guildId || !viewerId) return null;
  const registered = getGuildClubs(guildId).map((club) => ({
    id: String(club.circleId),
    name: club.circleName || String(club.circleId),
  }));
  if (!registered.length) return null;
  const summary = summarizeNetworkTenure(monthly, registered, { currentCircleId });
  const badges = await buildTrainerBadges(String(viewerId), summary, options);
  return { networkMonths: summary.networkMonths, ...badges };
}
