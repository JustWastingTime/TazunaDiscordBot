import { fetchUmaJson, fetchCircleData, resolveClubTargetInfo, getRankThresholds, findRankThreshold, computeMemberDailyTarget } from './clubService.js';
import { getGuildClubs, syncGuildClubName } from './clubDatabase.js';
import {
  applicantCircleCandidates,
  applicantClubName,
  classifyPerformance,
  currentClubRank,
  getActiveCutoffMs,
  getFullPeriodFanStats,
  getMemberFanStats,
  getTodayFanGain,
  isLastMonthCircle,
  isMemberActive,
  pickCurrentMonthRecord,
  withMonthSummary,
} from './dashboardPerformance.js';
import {
  getClubSettingsMap,
  getDashboardMaxClubs,
  recordManagedRoster,
} from './dashboardStore.js';

// "Pick colors" used to start from these (the Blossom theme's card colors), so saving without
// changing them pinned the card to Blossom whatever the site theme was. Treat that pair as unset.
const OLD_PICKER_DEFAULT = ['#3a2a32', '#4a3540'];

export function savedCardColors(extra = {}) {
  const a = String(extra.cardColor || '').trim().toLowerCase();
  const b = String(extra.cardColor2 || '').trim().toLowerCase();
  if (!a) return { cardColor: null, cardColor2: null };
  if (a === OLD_PICKER_DEFAULT[0] && (!b || b === OLD_PICKER_DEFAULT[1])) {
    return { cardColor: null, cardColor2: null };
  }
  return { cardColor: extra.cardColor, cardColor2: extra.cardColor2 || null };
}

export function listGuildDashboardClubs(guildId) {
  const registered = getGuildClubs(guildId);
  const extras = getClubSettingsMap(guildId);
  const max = getDashboardMaxClubs();
  return registered.map((club) => {
    const extra = extras[String(club.circleId)] || {};
    const target = sharedClubTarget(club, extra);
    const dailyTarget = target.dailyTarget;
    return {
      circleId: String(club.circleId),
      name: String(club.circleName || extra.name || club.circleId),
      dailyTarget: Number.isFinite(dailyTarget) ? dailyTarget : 0,
      promotionRatio: extra.promotionRatio ?? 1.25,
      severeRatio: extra.severeRatio ?? 0.5,
      inactiveDays: extra.inactiveDays ?? 3,
      promotionEnabled: extra.promotionEnabled !== false,
      rankGrade: extra.rankGrade ?? null,
      ...savedCardColors(extra),
      dynamicRequirement: target.dynamic,
      targetTier: target.tier,
      storedDailyTarget: Number.isFinite(dailyTarget) ? dailyTarget : 0,
      showTotal: club.showTotal !== false,
      showAvg: club.showAvg !== false,
      showToday: club.showToday !== false,
      leaderboardFormat: club.leaderboardFormat === 'embed' ? 'embed' : 'image',
      reportChannelId: club.reportChannelId ?? null,
      sortOrder: Number.isFinite(Number(extra.sortOrder)) ? Number(extra.sortOrder) : 9999,
    };
  }).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).slice(0, max);
}

const RANK_GRADE_TO_TIER = {
  ss: 'SS',
  splus: 'S+',
  s: 'S',
  aplus: 'A+',
  a: 'A',
  bplus: 'B+',
  b: 'B',
};

/** uma.moe tier name ('S+') for a dashboard rank grade ('splus'), or null. */
export function tierForRankGrade(grade) {
  return RANK_GRADE_TO_TIER[String(grade || '').toLowerCase()] || null;
}

/**
 * A club's daily target, from the one setting the bot and the dashboard share: the bot's
 * per-circle target (/club settings in Discord, or Requirements on the dashboard). A manual
 * number wins, then a uma.moe tier to follow. Clubs with neither fall back to what older
 * dashboards stored on their own.
 */
function sharedClubTarget(club, extra) {
  const stored = Number(extra.dailyTarget);
  const fallback = Number.isFinite(stored) && extra.dailyTarget != null ? stored : 0;
  if (typeof club.manualTarget === 'number') {
    return { dailyTarget: club.manualTarget, dynamic: false, tier: null };
  }
  if (club.targetTier) {
    return { dailyTarget: fallback, dynamic: true, tier: String(club.targetTier) };
  }
  const tier = extra.dynamicRequirement === true ? tierForRankGrade(extra.rankGrade) : null;
  return { dailyTarget: fallback, dynamic: Boolean(tier), tier };
}

export async function applyDynamicDailyTargets(clubs) {
  const next = clubs.map((club) => ({
    ...club,
    dynamicRequirement: club.dynamicRequirement === true,
    targetTier: club.targetTier || (club.dynamicRequirement === true ? tierForRankGrade(club.rankGrade) : null),
    storedDailyTarget: Number.isFinite(Number(club.storedDailyTarget))
      ? Number(club.storedDailyTarget)
      : club.dailyTarget,
  }));
  if (!next.some((club) => club.dynamicRequirement)) return next;
  try {
    const tiers = await getRankThresholds();
    return next.map((club) => {
      if (!club.dynamicRequirement) return club;
      const threshold = club.targetTier ? findRankThreshold(tiers, club.targetTier) : null;
      const live = threshold ? computeMemberDailyTarget(threshold) : null;
      const dailyTarget = live != null && live > 0
        ? Math.max(1, Math.round(live))
        : club.storedDailyTarget;
      return { ...club, dailyTarget };
    });
  } catch (error) {
    console.warn('Rank thresholds unavailable; using stored daily targets.', error.message);
    return next;
  }
}

const RANK_LADDER = ['b', 'bplus', 'a', 'aplus', 's', 'splus', 'ss'];

function nextRankGrade(grade) {
  const index = RANK_LADDER.indexOf(String(grade || '').toLowerCase());
  if (index < 0 || index >= RANK_LADDER.length - 1) return null;
  return RANK_LADDER[index + 1];
}

async function thresholdDailyTarget(grade) {
  const tierName = RANK_GRADE_TO_TIER[grade];
  if (!tierName) return null;
  const tiers = await getRankThresholds();
  const threshold = findRankThreshold(tiers, tierName);
  const live = threshold ? computeMemberDailyTarget(threshold) : null;
  return live != null && live > 0 ? Math.max(1, Math.round(live)) : null;
}

export async function attachPromotionTargets(clubs) {
  const resolved = new Map();
  return Promise.all(clubs.map(async (club) => {
    if (club.promotionEnabled === false) {
      return { ...club, promotionTarget: null, promotionTier: null };
    }
    const next = nextRankGrade(club.rankGrade);
    if (!next) return { ...club, promotionTarget: null, promotionTier: null };
    const peerTargets = clubs
      .filter((other) => String(other.rankGrade || '').toLowerCase() === next && Number(other.dailyTarget) > 0)
      .map((other) => Number(other.dailyTarget));
    let promotionTarget = peerTargets.length ? Math.min(...peerTargets) : null;
    if (promotionTarget == null) {
      if (!resolved.has(next)) {
        try {
          resolved.set(next, await thresholdDailyTarget(next));
        } catch (error) {
          console.warn(`Promotion threshold unavailable for ${next}.`, error.message);
          resolved.set(next, null);
        }
      }
      promotionTarget = resolved.get(next);
    }
    return {
      ...club,
      promotionTarget,
      promotionTier: promotionTarget ? RANK_GRADE_TO_TIER[next] : null,
    };
  }));
}

export function withPlannedMemberCounts(clubs, assignments) {
  const clubIds = new Set(clubs.map((club) => String(club.circleId)));
  const rosters = new Map(clubs.map((club) => [
    String(club.circleId),
    new Set((club.members || []).map((member) => String(member.umaId))),
  ]));
  const home = new Map();
  for (const [circleId, roster] of rosters) {
    for (const umaId of roster) {
      if (!home.has(umaId)) home.set(umaId, circleId);
    }
  }
  for (const item of assignments || []) {
    const id = String(item?.entityId || '').trim();
    if (!id) continue;
    const dest = item.destination === 'unassigned' ? 'applicants' : String(item.destination || '');
    if (item.entityType === 'member') {
      const from = home.get(id);
      if (from && dest !== from) rosters.get(from)?.delete(id);
      if (clubIds.has(dest)) rosters.get(dest)?.add(id);
    } else if (item.entityType === 'applicant' && clubIds.has(dest)) {
      rosters.get(dest)?.add(id);
    }
  }
  return clubs.map((club) => ({
    ...club,
    plannedMembers: Math.min(30, rosters.get(String(club.circleId))?.size || 0),
  }));
}

export async function hydrateClubTargets(guildId, clubs) {
  const next = [];
  for (const club of clubs) {
    if (club.dailyTarget > 0) {
      next.push(club);
      continue;
    }
    try {
      const info = await resolveClubTargetInfo(guildId, club.circleId, null);
      const dailyTarget = info?.dailyTarget != null && Number.isFinite(info.dailyTarget)
        ? Math.round(info.dailyTarget)
        : 0;
      next.push({ ...club, dailyTarget });
    } catch {
      next.push(club);
    }
  }
  return next;
}

export async function resolveUmaProfile(umaId) {
  const root = await fetchUmaJson(`https://uma.moe/api/v4/user/profile/${encodeURIComponent(umaId)}`, { priority: 'high' });
  const trainer = root?.trainer ?? root?.user ?? root?.profile ?? root;
  const month = pickCurrentMonthRecord(root?.fan_history?.monthly);
  const circle = root?.circle ?? trainer?.circle ?? root?.club;
  const ign = trainer?.name ?? trainer?.trainer_name ?? month?.trainer_name;
  if (!ign) throw new Error(`Trainer ${umaId} was not found on uma.moe.`);
  let member = null;
  let loadedClubName = null;
  let currentClubId = null;
  for (const circleId of applicantCircleCandidates(root)) {
    const circleData = await fetchCircleData(circleId, { priority: 'high' });
    const found = (circleData?.members || []).find((item) => String(item.viewer_id) === String(umaId));
    if (found) {
      member = found;
      currentClubId = circleId;
      loadedClubName = circleData?.circle?.name ?? null;
      break;
    }
  }
  const stats = withMonthSummary(getFullPeriodFanStats(member?.daily_fans), month);
  return {
    ign: String(ign),
    currentClubId,
    currentClubName: applicantClubName(month, circle, loadedClubName),
    lastUpdatedAt: member?.last_updated ?? null,
    totalFans: stats.totalFans,
    monthlyGain: stats.monthlyGain,
    dailyAverage: stats.dailyAverage,
    todayGain: getTodayFanGain(member?.daily_fans),
    dailyGains: stats.dailyGains,
  };
}

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * Monthly fans, fans since the last daily tally, and yesterday's rank for one uma.moe circle.
 * `monthly_point` is the club's total at the last daily tally and `live_points` is the total now,
 * so their difference is what the club gained since yesterday (uma.moe's "Today").
 * `yesterday_points` can't be used for that: early in a month uma.moe reports it as 0, which made
 * the gain equal the whole month. When it is 0, `yesterday_rank` is from that empty snapshot
 * too (a top-20 club showed rank 1047 yesterday), so the rank change is left out.
 */
export function clubDailyFigures(circle = {}) {
  // Right after the month reset these are still last month's finals: nothing to show yet.
  if (isLastMonthCircle(circle)) return { monthlyFans: null, fansSinceYesterday: null, yesterdayRank: null };
  const live = finite(circle.live_points);
  const tallied = finite(circle.monthly_point);
  const yesterdayPoints = finite(circle.yesterday_points);
  const monthlyFans = live ?? tallied;
  let fansSinceYesterday = null;
  if (live != null && tallied != null && live >= tallied) fansSinceYesterday = live - tallied;
  else if (live != null && yesterdayPoints != null && yesterdayPoints > 0 && live >= yesterdayPoints) {
    fansSinceYesterday = live - yesterdayPoints;
  }
  const yesterdayRank = yesterdayPoints != null && yesterdayPoints > 0
    ? finite(circle.yesterday_rank)
    : null;
  return { monthlyFans, fansSinceYesterday, yesterdayRank };
}

// The leaderboard cron keeps circle data warm; reuse anything it fetched within this window
// instead of asking uma.moe again, so the dashboard adds almost no requests of its own.
const DASHBOARD_CIRCLE_MAX_AGE_MS = Math.max(0, Number(process.env.DASHBOARD_CIRCLE_MAX_AGE_MS || 15 * 60 * 1000));

export async function buildPublicClub(guildId, club) {
  const data = await fetchCircleData(club.circleId, { maxAgeMs: DASHBOARD_CIRCLE_MAX_AGE_MS, priority: 'high' });
  const circle = data?.circle || {};
  const roster = data?.members || [];
  if (!roster.length) throw new Error(`uma.moe returned an empty roster for club ${club.circleId}.`);
  const cutoff = getActiveCutoffMs(roster);
  const members = roster
    .filter((member) => isMemberActive(member, cutoff))
    .map((member) => {
      const stats = getMemberFanStats(member.daily_fans);
      const decision = classifyPerformance({
        dailyAverage: stats.dailyAverage,
        dailyTarget: club.dailyTarget,
        dailyGains: stats.dailyGains,
        lastUpdatedAt: member.last_updated,
        promotionRatio: club.promotionRatio,
        promotionTarget: club.promotionTarget,
        promotionTier: club.promotionTier,
        severeRatio: club.severeRatio,
        inactiveDays: club.inactiveDays,
        promotionEnabled: club.promotionEnabled !== false,
      });
      return {
        umaId: String(member.viewer_id),
        ign: member.trainer_name || 'Unknown',
        lastUpdatedAt: member.last_updated ?? null,
        totalFans: stats.totalFans,
        monthlyGain: stats.monthlyGain,
        dailyAverage: stats.dailyAverage,
        todayGain: getTodayFanGain(member.daily_fans),
        dailyGains: stats.dailyGains,
        band: decision.band,
        reason: decision.reason,
      };
    });

  // Throw before recordManagedRoster: an empty list would mark the whole club as former members.
  if (!members.length) {
    throw new Error(`uma.moe data for club ${club.circleId} left no active members (${roster.length} on roster).`);
  }
  syncGuildClubName(club.circleId, circle.name);

  const liveRank = currentClubRank(circle);
  const { fansSinceYesterday, monthlyFans, yesterdayRank } = clubDailyFigures(circle);
  const rankDelta = liveRank != null && yesterdayRank != null ? yesterdayRank - liveRank : null;

  await recordManagedRoster(guildId, club.circleId, members.map((member) => ({
    umaId: member.umaId,
    ign: member.ign,
  })));

  return {
    ...club,
    name: String(circle.name || '').trim() || club.name,
    rank: liveRank,
    yesterdayRank,
    rankDelta,
    lastMonthRank: circle.last_month_rank ?? null,
    monthlyFans,
    fansSinceYesterday,
    rankGrade: club.rankGrade || null,
    sourceUpdatedAt: circle.last_live_update ?? circle.last_updated ?? null,
    members,
  };
}

const CACHE_MS = Math.max(60_000, Number(process.env.DASHBOARD_CACHE_MS || 300_000));

export function cacheTtlMs() {
  return CACHE_MS;
}
