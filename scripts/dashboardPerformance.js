function getJstDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value('year'), month: value('month'), day: value('day') };
}

// The club month resets on day 2 at 00:00 JST, so the 1st still belongs to the previous month.
export function getEffectiveJstPeriod(now = new Date()) {
  const jst = getJstDateParts(now);
  let year = jst.year;
  let month = jst.month - 1;
  if (jst.day < 2) {
    month -= 1;
    if (month < 0) {
      month = 11;
      year -= 1;
    }
  }
  return { year, month };
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Days since the club month began (day 2, 00:00 JST), as a fraction: 1.5 = noon JST on the 3rd.
// Counting the current day as a whole day overstates how much time members have had right after
// each reset, which is what made pace and dynamic targets swing every day.
export function getPeriodElapsedDays(at = new Date()) {
  const ms = at instanceof Date ? at.getTime() : Number(at);
  if (!Number.isFinite(ms)) return null;
  const { year, month } = getEffectiveJstPeriod(new Date(ms));
  const start = Date.UTC(year, month, 2) - 9 * 60 * 60 * 1000;
  return Math.max(0, (ms - start) / DAY_MS);
}

const positive = (value) => (value != null && Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);

/**
 * True while uma.moe has no numbers for a club's new month yet. After the month resets its live
 * rank and points are empty, and `monthly_rank` / `monthly_point` still hold last month's finals.
 */
export function isLastMonthCircle(circle) {
  if (positive(circle?.live_rank) != null || positive(circle?.live_points) != null) return false;
  const points = positive(circle?.monthly_point);
  return points != null && points === positive(circle?.last_month_point);
}

/** A club's rank this month, or null when uma.moe has none (see isLastMonthCircle). */
export function currentClubRank(circle) {
  const live = positive(circle?.live_rank);
  if (live != null) return live;
  return isLastMonthCircle(circle) ? null : positive(circle?.monthly_rank);
}

export function pickCurrentMonthRecord(monthly, now = new Date()) {
  if (!Array.isArray(monthly) || monthly.length === 0) return null;
  const { year, month } = getEffectiveJstPeriod(now);
  const jstMonth = month + 1;
  const match = monthly.find((row) => (
    row && typeof row === 'object'
    && Number(row.year) === year
    && Number(row.month) === jstMonth
  ));
  const row = match || monthly[0];
  return row && typeof row === 'object' ? row : null;
}

export function applicantCircleCandidates(root, now = new Date()) {
  const month = pickCurrentMonthRecord(root?.fan_history?.monthly, now);
  const circle = root?.circle ?? root?.trainer?.circle ?? root?.club;
  const ids = [month?.circle_id, circle?.circle_id, circle?.id]
    .map((id) => (id == null || String(id).trim() === '' ? '' : String(id)))
    .filter(Boolean);
  return [...new Set(ids)];
}

export function applicantClubName(month, circle, loadedName) {
  return loadedName || month?.circle_name || circle?.name || null;
}

export function withMonthSummary(stats, month) {
  if (!month) return stats;
  return {
    ...stats,
    monthlyGain: typeof month.monthly_gain === 'number' ? Math.max(0, Math.round(month.monthly_gain)) : stats.monthlyGain,
    dailyAverage: typeof month.avg_daily === 'number' ? Math.round(month.avg_daily) : stats.dailyAverage,
    totalFans: typeof month.total_fans === 'number' ? month.total_fans : stats.totalFans,
  };
}

export function getMemberFanStats(rawFans) {
  const fans = Array.isArray(rawFans) ? rawFans.filter((value) => typeof value === 'number') : [];
  const lastPositive = fans.reduce((found, value, index) => (value > 0 ? index : found), -1);
  if (lastPositive < 0) {
    return { dailyFans: [], dailyGains: [], monthlyGain: 0, totalFans: 0, averageDays: 1, dailyAverage: 0 };
  }
  const trimmed = fans.slice(0, lastPositive + 1);
  const lastNegative = trimmed.reduce((found, value, index) => (value < 0 ? index : found), -1);
  let dailyFans = [];
  if (lastNegative < 0) {
    const firstPositive = trimmed.findIndex((value) => value > 0);
    if (firstPositive >= 0) {
      let previous = trimmed[firstPositive];
      dailyFans = trimmed.slice(firstPositive).map((value) => {
        if (value > 0) previous = value;
        return previous;
      });
    }
  } else {
    const baseline = Math.abs(trimmed[lastNegative]);
    let start = lastNegative + 1;
    while (start < trimmed.length && trimmed[start] <= 0) start += 1;
    dailyFans = [baseline];
    let previous = baseline;
    for (const value of trimmed.slice(start)) {
      if (value > 0) previous = value;
      dailyFans.push(previous);
    }
  }
  const first = dailyFans[0] ?? 0;
  const totalFans = dailyFans.length ? dailyFans[dailyFans.length - 1] : first;
  const monthlyGain = Math.max(0, totalFans - first);
  const averageDays = Math.max(1, dailyFans.length - 1);
  return {
    dailyFans,
    dailyGains: dailyFans.slice(1).map((value, index) => Math.max(0, value - dailyFans[index])),
    monthlyGain,
    totalFans,
    averageDays,
    dailyAverage: Math.round(monthlyGain / averageDays),
  };
}

export function getFullPeriodFanStats(rawFans) {
  const fans = Array.isArray(rawFans) ? rawFans.filter((value) => typeof value === 'number') : [];
  return getMemberFanStats(fans.map((value) => (value < 0 ? Math.abs(value) : value)));
}

// Index into a month record's daily_fans array (slot 0 = calendar day 1). On the 1st JST the
// previous month's period is still running, so "today" is the slot after its last calendar day.
export function getCurrentJstDayIndex(now = new Date()) {
  const { year, month, day } = getJstDateParts(now);
  if (!Number.isFinite(day)) return null;
  if (day >= 2) return day - 1;
  return new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
}

// Slot to compare for "today": clamped to the array when uma.moe has no slot for it yet.
export function hasTodayAndYesterdayZeroDailyFans(member, now = new Date()) {
  const fans = Array.isArray(member?.daily_fans) ? member.daily_fans : [];
  if (!fans.length) return false;
  const dayIdx = getCurrentJstDayIndex(now);
  if (dayIdx == null) return false;
  const idx = Math.min(dayIdx, fans.length - 1);
  if (idx <= 0) return false;
  return fans[idx] === 0 && fans[idx - 1] === 0;
}

function resolveDailyFansValueAt(rawFans, dayIdx) {
  if (!Array.isArray(rawFans) || dayIdx < 0) return null;
  for (let i = Math.min(dayIdx, rawFans.length - 1); i >= 0; i -= 1) {
    const value = rawFans[i];
    if (typeof value !== 'number') continue;
    if (value > 0) return value;
    if (value < 0) return Math.abs(value);
  }
  return null;
}

export function getTodayFanGain(rawFans, now = new Date()) {
  const dayIdx = getCurrentJstDayIndex(now);
  if (dayIdx == null || dayIdx <= 0) return 0;
  const today = resolveDailyFansValueAt(rawFans, dayIdx);
  const yesterday = resolveDailyFansValueAt(rawFans, dayIdx - 1);
  if (today == null || yesterday == null) return 0;
  return Math.max(0, today - yesterday);
}

export function isMemberActive(member, cutoffMs, now = new Date()) {
  if (hasTodayAndYesterdayZeroDailyFans(member, now)) return false;
  if (cutoffMs == null) return true;
  const ts = member.last_updated ? new Date(member.last_updated).getTime() : Number.NaN;
  if (!Number.isFinite(ts)) return false;
  return ts >= cutoffMs;
}

/**
 * Inactive = no fans gained on each of the last `days` days of uma.moe data (same rule as the
 * dashboard's assess.ts). Needs at least that many days this month to judge.
 */
export function isInactive(dailyGains, days) {
  const gains = Array.isArray(dailyGains) ? dailyGains : [];
  const window = Math.max(1, Math.round(Number(days) || 3));
  if (gains.length < window) return false;
  return gains.slice(-window).every((gain) => !(Number(gain) > 0));
}

export function classifyPerformance(input) {
  const {
    dailyAverage,
    dailyTarget,
    dailyGains,
    promotionTarget = null,
    promotionTier = null,
    meetingRatio = 0.9,
    severeRatio = 0.5,
    inactiveDays = 3,
    promotionEnabled = true,
  } = input;
  if (isInactive(dailyGains, inactiveDays)) {
    return { band: 'inactive', reason: `No fans gained in the last ${inactiveDays} days`, ratio: null };
  }
  const ratio = dailyTarget > 0 ? dailyAverage / dailyTarget : 1;
  const reason = `${Math.round(ratio * 100)}% of daily requirement`;
  if (promotionEnabled && Number(promotionTarget) > 0 && dailyAverage >= Number(promotionTarget)) {
    const tier = String(promotionTier || '').trim();
    return {
      band: 'promotion',
      reason: tier ? `Meets ${tier} requirement` : 'Meets next tier requirement',
      ratio,
    };
  }
  if (ratio >= meetingRatio) return { band: 'meeting', reason, ratio };
  if (ratio < severeRatio) return { band: 'severe', reason, ratio };
  return { band: 'under', reason, ratio };
}

export function getActiveCutoffMs(members) {
  const times = members
    .map((member) => (member.last_updated ? new Date(member.last_updated).getTime() : Number.NaN))
    .filter(Number.isFinite);
  if (!times.length) return null;
  const freshest = Math.max(...times);
  const cutoff = freshest - 2 * 60 * 60 * 1000;
  return times.filter((time) => time >= cutoff).length / Math.max(1, members.length) >= 0.75 ? cutoff : null;
}
