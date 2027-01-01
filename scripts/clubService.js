import { buildGambleProfileFields } from './eventGambling.js';
import { getCurrentJstDayIndex, getPeriodElapsedDays, hasTodayAndYesterdayZeroDailyFans } from './dashboardPerformance.js';
import { buildFestProfileData, syncGuildClubName, getCircleTargetSettings, getGuildClubSettings, getUserLinkByViewerId, isPremiumGuild, setUmaTrainerName } from './clubDatabase.js';
import { LEADERBOARD_IMAGE_NAME, buildLeaderboardRows, clubDayKey, renderLeaderboardPng, trackRankMovement } from './leaderboardImage.js';
import { getClubSettingsMap, getSite } from './dashboardStore.js';

const EMPTY_FAN_STATS = {
  dailyFans: [],
  monthlyGain: 0,
  contributionFans: 0,
  firstFans: 0,
  latestFans: 0,
  averageDays: 1,
  activeDays: 0,
};

const ACTIVE_LAG_TOLERANCE_MS = 2 * 60 * 60 * 1000;
const MIN_ACTIVE_RATIO_FOR_FILTER = 0.75;

const UMA_FETCH_TIMEOUT_MS = Math.max(1000, Number(process.env.UMA_FETCH_TIMEOUT_MS || 15_000));
// Covers the retry after a dropped connection (two attempts plus the pause) with a little room.
const UMA_HARD_DEADLINE_MS = 2 * UMA_FETCH_TIMEOUT_MS + 5_000;

export function getUmaApiKey() {
  return String(process.env.UMA_API_KEY || process.env.UMA_MOE_API_KEY || '').trim();
}

function getUmaHeaders() {
  const apiKey = getUmaApiKey();
  if (!apiKey) return {};
  return {
    'X-API-Key': apiKey,
    Authorization: `Bearer ${apiKey}`,
  };
}

// --- uma.moe request pacing -------------------------------------------------
// Every uma.moe call in the bot goes through fetchUmaJson, so this is where the rate limit is
// respected. uma.moe publishes no limit and sends no quota headers, and it lengthens the
// Retry-After for repeat offenders, so the bot paces itself under a budget instead of reacting:
//   - at most UMA_REQUESTS_PER_MINUTE requests in any rolling 60 seconds,
//   - at most UMA_MAX_CONCURRENT at once,
//   - queued requests start by priority: 'high' (dashboard, staff actions) before 'normal'
//     (slash commands) before 'cron' (posted leaderboard refreshes) before 'low' (background tenure),
//     so a person waiting on a command never queues behind the leaderboard loop,
//   - after a 429, nothing is sent until Retry-After has passed, and everything queued fails fast.
const UMA_MAX_CONCURRENT = Math.max(1, Number(process.env.UMA_MAX_CONCURRENT || 3));
const UMA_REQUESTS_PER_MINUTE = Math.max(1, Number(process.env.UMA_REQUESTS_PER_MINUTE || 30));
const UMA_WINDOW_MS = Math.max(1000, Number(process.env.UMA_WINDOW_MS || 60_000));
const UMA_DEFAULT_COOLDOWN_MS = 60_000;
const PRIORITIES = ['high', 'normal', 'cron', 'low'];
const umaQueues = { high: [], normal: [], cron: [], low: [] };
// Each start: { at, priority, path }, so a stuck queue can be explained from the logs.
const umaRecentStarts = [];
let umaActive = 0;
// Requests running now, with when they started (a slot held far past the fetch timeout is a leak).
const umaInFlight = new Set();
let umaPumpTimer = null;
let umaRateLimitedUntil = 0;

function pruneRecentStarts(now) {
  while (umaRecentStarts.length && now - umaRecentStarts[0].at >= UMA_WINDOW_MS) umaRecentStarts.shift();
}

/** Requests started in the last 60 seconds (shown in the 429 log to reveal uma.moe's real limit). */
function recentRequestCount(now = Date.now()) {
  pruneRecentStarts(now);
  return umaRecentStarts.length;
}

// Part of each minute's budget is kept for dashboard requests, so a page load never waits
// behind the leaderboard loop: 'normal' may use all but the reserve, 'low' only half.
const UMA_HIGH_RESERVE = Math.min(UMA_REQUESTS_PER_MINUTE - 1, Math.max(1, Math.round(UMA_REQUESTS_PER_MINUTE / 5)));
const PRIORITY_CAPS = {
  high: UMA_REQUESTS_PER_MINUTE,
  normal: Math.max(1, UMA_REQUESTS_PER_MINUTE - UMA_HIGH_RESERVE),
  // The leaderboard loop also leaves room for slash commands, so a command never waits for the window.
  cron: Math.max(1, UMA_REQUESTS_PER_MINUTE - 2 * UMA_HIGH_RESERVE),
  low: Math.max(1, Math.floor(UMA_REQUESTS_PER_MINUTE / 2)),
};

function nextQueued(usedInWindow) {
  for (const priority of PRIORITIES) {
    if (umaQueues[priority].length && usedInWindow < PRIORITY_CAPS[priority]) {
      return umaQueues[priority].shift();
    }
  }
  return null;
}

function failQueued() {
  for (const priority of PRIORITIES) {
    for (const waiter of umaQueues[priority].splice(0)) waiter.reject(rateLimitedError());
  }
}

function schedulePump(delayMs) {
  if (umaPumpTimer) return;
  umaPumpTimer = setTimeout(() => {
    umaPumpTimer = null;
    pumpUmaQueue();
  }, Math.max(10, delayMs));
  // Queued requests hold their own timers, so this one never needs to keep the process alive.
  umaPumpTimer.unref?.();
}

function pumpUmaQueue() {
  const now = Date.now();
  if (isUmaRateLimited()) {
    failQueued();
    return;
  }
  pruneRecentStarts(now);
  while (umaActive < UMA_MAX_CONCURRENT) {
    const waiter = nextQueued(umaRecentStarts.length);
    if (!waiter) break;
    umaActive += 1;
    umaRecentStarts.push({ at: now, priority: waiter.priority(), path: waiter.path });
    waiter.resolve();
  }
  // Anything still queued is waiting for budget (not for a free slot, which release() handles):
  // wake up when the oldest start leaves the 60-second window.
  const queued = PRIORITIES.some((priority) => umaQueues[priority].length);
  if (queued && umaActive < UMA_MAX_CONCURRENT && umaRecentStarts.length) {
    schedulePump(umaRecentStarts[0].at + UMA_WINDOW_MS - now);
  }
}

// A queued request gives up after this long instead of waiting without limit: a slash command has
// 15 minutes to answer, and a request stuck behind a long queue used to leave "thinking..." up forever.
const UMA_QUEUE_MAX_WAIT_MS = Math.max(1000, Number(process.env.UMA_QUEUE_MAX_WAIT_MS || 90_000));
const UMA_QUEUE_SLOW_LOG_MS = 10_000;

function queueBusyError(priority, waitedMs) {
  const stats = getUmaQueueStats();
  const waiting = Object.values(stats.queued).reduce((sum, n) => sum + n, 0);
  const error = new Error(
    `uma.moe is busy right now (${waiting} request(s) waiting). Please try again in a minute.`,
  );
  error.busy = true;
  console.warn(
    `[uma.moe] ${priority} request gave up after waiting ${Math.round(waitedMs / 1000)}s in the queue: ${JSON.stringify(stats)} `
      + JSON.stringify(getUmaQueueBreakdown()),
  );
  return error;
}

function normalizePriority(priority) {
  return PRIORITIES.includes(priority) ? priority : 'normal';
}

/**
 * Waits for a free slot. `ticket`, when given, gets a `promote(priority)` function: several
 * callers can share one request (fetchCircleData, getRankThresholds), and a slash command that
 * joins a leaderboard-loop request must not wait at the loop's priority behind every other club.
 */
function acquireUmaSlot(priority, url, ticket = null) {
  let level = normalizePriority(priority);
  let queuedAt = Date.now();
  return new Promise((resolve, reject) => {
    const expire = () => {
      const queue = umaQueues[level];
      const idx = queue.indexOf(waiter);
      if (idx < 0) return;
      queue.splice(idx, 1);
      reject(queueBusyError(level, Date.now() - queuedAt));
    };
    const waiter = {
      path: umaPath(url),
      priority: () => level,
      resolve: () => {
        clearTimeout(waiter.timer);
        if (ticket) ticket.promote = () => {};
        const waited = Date.now() - queuedAt;
        if (waited >= UMA_QUEUE_SLOW_LOG_MS) {
          console.warn(`[uma.moe] ${level} request waited ${Math.round(waited / 1000)}s in the queue: ${url}`);
        }
        const slot = { since: Date.now(), priority: level, path: waiter.path };
        umaInFlight.add(slot);
        resolve(slot);
      },
      reject: (error) => {
        clearTimeout(waiter.timer);
        if (ticket) ticket.promote = () => {};
        reject(error);
      },
    };
    if (ticket) {
      ticket.promote = (next) => {
        const target = normalizePriority(next);
        if (PRIORITIES.indexOf(target) >= PRIORITIES.indexOf(level)) return;
        const idx = umaQueues[level].indexOf(waiter);
        if (idx < 0) return;
        umaQueues[level].splice(idx, 1);
        level = target;
        umaQueues[level].push(waiter);
        // Someone is waiting on it now: the wait limit starts over for them.
        queuedAt = Date.now();
        clearTimeout(waiter.timer);
        waiter.timer = setTimeout(expire, UMA_QUEUE_MAX_WAIT_MS);
        pumpUmaQueue();
      };
    }
    waiter.timer = setTimeout(expire, UMA_QUEUE_MAX_WAIT_MS);
    umaQueues[level].push(waiter);
    pumpUmaQueue();
  });
}

function releaseUmaSlot(slot) {
  umaInFlight.delete(slot);
  umaActive -= 1;
  pumpUmaQueue();
}

function rateLimitedError() {
  const seconds = Math.ceil((umaRateLimitedUntil - Date.now()) / 1000);
  const error = new Error(`uma.moe rate limit: pausing requests for another ${seconds}s.`);
  error.rateLimited = true;
  return error;
}

function retryAfterMs(res) {
  const header = res.headers?.get?.('retry-after');
  if (!header) return UMA_DEFAULT_COOLDOWN_MS;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(1000, seconds * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(1000, at - Date.now()) : UMA_DEFAULT_COOLDOWN_MS;
}

/** '/api/v4/circles' style path of a uma.moe URL, without ids, for grouping in logs. */
function umaPath(url) {
  try {
    return new URL(url).pathname.replace(/\/\d+(?=\/|$)/g, '/:id');
  } catch {
    return String(url);
  }
}

/**
 * What used the last minute's budget, by priority and endpoint, and how long the running requests
 * have held their slots. Logged when a request gives up, to show what is filling the queue.
 */
export function getUmaQueueBreakdown(now = Date.now()) {
  pruneRecentStarts(now);
  const byPriority = {};
  const byPath = {};
  for (const start of umaRecentStarts) {
    byPriority[start.priority] = (byPriority[start.priority] || 0) + 1;
    const key = `${start.priority} ${start.path}`;
    byPath[key] = (byPath[key] || 0) + 1;
  }
  return {
    startedByPriority: byPriority,
    startedByEndpoint: byPath,
    running: [...umaInFlight].map((slot) => `${slot.priority} ${slot.path} ${Math.round((now - slot.since) / 1000)}s`),
  };
}

/** Snapshot of the uma.moe request queue, for logging slow commands. */
export function getUmaQueueStats() {
  return {
    active: umaActive,
    queued: Object.fromEntries(PRIORITIES.map((priority) => [priority, umaQueues[priority].length])),
    startedLastWindow: recentRequestCount(),
    rateLimitedForMs: Math.max(0, umaRateLimitedUntil - Date.now()),
  };
}

/** True while the bot is backing off after a uma.moe 429. */
export function isUmaRateLimited() {
  return Date.now() < umaRateLimitedUntil;
}

export async function fetchUmaJson(url, options = {}) {
  const apiKey = getUmaApiKey();
  if (!apiKey) {
    throw new Error(
      'UMA_API_KEY is not set on the bot server. Create an API key at uma.moe, add it to your environment, and restart the bot.',
    );
  }
  if (isUmaRateLimited()) throw rateLimitedError();
  const slot = await acquireUmaSlot(options.priority, url, options.ticket);
  // A hard deadline on top of the fetch's own timeout: if a request ever hangs past it (a stalled
  // body, an abort that never fires), the slot is still released. Three hung requests used to hold
  // every slot, so nothing else could start and every command failed or waited forever.
  let deadline;
  const hardLimit = new Promise((_, reject) => {
    deadline = setTimeout(() => {
      console.warn(`[uma.moe] request still running after ${UMA_HARD_DEADLINE_MS / 1000}s; releasing its slot: ${umaPath(url)}`);
      reject(new Error(`uma.moe did not respond within ${UMA_FETCH_TIMEOUT_MS / 1000}s.`));
    }, UMA_HARD_DEADLINE_MS);
  });
  try {
    return await Promise.race([requestUmaJson(url), hardLimit]);
  } finally {
    clearTimeout(deadline);
    releaseUmaSlot(slot);
  }
}

async function requestUmaJson(url) {
  let res;
  let timer = null;
  for (let attempt = 1; ; attempt += 1) {
    // A plain timer on our own controller (it keeps the signal alive until it fires), covering the
    // body read too.
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(new DOMException('uma.moe timeout', 'TimeoutError')), UMA_FETCH_TIMEOUT_MS);
    timer.unref?.();
    try {
      res = await fetch(url, { headers: getUmaHeaders(), signal: controller.signal });
      break;
    } catch (error) {
      clearTimeout(timer);
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new Error(`uma.moe did not respond within ${UMA_FETCH_TIMEOUT_MS / 1000}s.`);
      }
      // "fetch failed" is a dropped connection (reset, DNS, TLS) with no response; these are usually
      // momentary, so retry once after a short pause before giving up.
      if (attempt >= 2) {
        const cause = error?.cause?.code || error?.cause?.message;
        throw new Error(`Could not reach uma.moe${cause ? ` (${cause})` : ''}: ${error.message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (!res.ok) {
    if (res.status === 404) {
      const notFound = new Error('Not found on uma.moe.');
      notFound.status = 404;
      throw notFound;
    }
    if (res.status === 401) {
      throw new Error(
        'uma.moe rejected the API key (401). Check that UMA_API_KEY on the server is correct and starts with uma_k_.',
      );
    }
    if (res.status === 403) {
      // uma.moe explains the refusal in the body (e.g. browser_proof_required); keep it for the logs.
      const body = await res.json().catch(() => null);
      const reason = [body?.error, body?.message].filter((part) => typeof part === 'string' && part).join(': ');
      const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
      const denied = new Error(`uma.moe refused ${path} (403)${reason ? ` - ${reason}` : ''}`);
      denied.status = 403;
      throw denied;
    }
    if (res.status === 429) {
      const wait = retryAfterMs(res);
      const alreadyPaused = isUmaRateLimited();
      umaRateLimitedUntil = Math.max(umaRateLimitedUntil, Date.now() + wait);
      if (!alreadyPaused) {
        const limitHeaders = ['retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']
          .map((name) => [name, res.headers?.get?.(name)])
          .filter(([, value]) => value != null)
          .map(([name, value]) => `${name}=${value}`)
          .join(' ');
        console.warn(
          `[uma.moe] rate limited (429) after ${recentRequestCount()} request(s) in the last ${UMA_WINDOW_MS / 1000}s `
            + `(budget ${UMA_REQUESTS_PER_MINUTE}/min); pausing all requests for ${Math.ceil(wait / 1000)}s. ${limitHeaders}`,
        );
      }
      failQueued();
      throw rateLimitedError();
    }
    throw new Error(`uma.moe API returned ${res.status}`);
  }
  try {
    return await res.json();
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error(`uma.moe did not respond within ${UMA_FETCH_TIMEOUT_MS / 1000}s.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function getCircleApiUrl(circleId) {
  return `https://uma.moe/api/v4/circles?circle_id=${encodeURIComponent(circleId)}`;
}

export function getUserProfileUrl(accountId) {
  return `https://uma.moe/api/v4/user/profile/${encodeURIComponent(accountId)}`;
}

// One short-lived copy per circle, shared by the dashboard, every guild's leaderboard and
// slash commands, so the same circle is not requested several times a minute.
const CIRCLE_DATA_TTL_MS = Math.max(0, Number(process.env.UMA_CIRCLE_CACHE_MS || 2 * 60 * 1000));
const circleDataCache = new Map();

// When uma.moe is busy or rate limited, a copy up to this old is served instead of an error.
const CIRCLE_DATA_STALE_MAX_MS = Math.max(0, Number(process.env.UMA_CIRCLE_STALE_MS || 60 * 60 * 1000));

// How long a slash command on a non-premium server reuses a club's data before asking uma.moe
// again (premium servers use CIRCLE_DATA_TTL_MS). Member fans on uma.moe change about once a day.
const FREE_COMMAND_CIRCLE_MAX_AGE_MS = Math.max(0, Number(process.env.UMA_FREE_COMMAND_CACHE_MS || 10 * 60 * 1000));

/** maxAgeMs for a command's club lookups: longer reuse on non-premium servers (and in DMs). */
export function commandCircleMaxAgeMs(guildId) {
  return guildId && isPremiumGuild(guildId) ? CIRCLE_DATA_TTL_MS : FREE_COMMAND_CIRCLE_MAX_AGE_MS;
}

export async function fetchCircleData(circleId, options = {}) {
  const id = String(circleId);
  const maxAgeMs = options.maxAgeMs ?? CIRCLE_DATA_TTL_MS;
  const cached = circleDataCache.get(id);
  if (cached?.data && Date.now() - cached.fetchedAt < maxAgeMs) return cached.data;
  if (cached?.pending) {
    // Joining a request that is still queued (often the leaderboard loop's): it now runs at the
    // more urgent of the two priorities.
    cached.ticket?.promote?.(options.priority);
    return cached.pending;
  }
  const ticket = {};
  const pending = fetchUmaJson(getCircleApiUrl(id), { priority: options.priority, ticket })
    .then((data) => {
      circleDataCache.set(id, { data, fetchedAt: Date.now() });
      return data;
    })
    .catch((error) => {
      if (cached?.data) circleDataCache.set(id, cached);
      else circleDataCache.delete(id);
      // A slightly old board beats "uma.moe is busy": fall back to the last copy we have.
      if ((error.busy || error.rateLimited) && cached?.data && Date.now() - cached.fetchedAt < CIRCLE_DATA_STALE_MAX_MS) {
        console.warn(
          `[uma.moe] circle ${id}: ${error.busy ? 'queue busy' : 'rate limited'}, using data from ${Math.round((Date.now() - cached.fetchedAt) / 60000)} min ago.`,
        );
        return cached.data;
      }
      throw error;
    });
  circleDataCache.set(id, { ...(cached || {}), pending, ticket });
  return pending;
}

function pickObject(...candidates) {
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) return candidate;
  }
  return null;
}

export function normalizeUserProfile(data, accountId) {
  const root = data && typeof data === 'object' ? data : {};

  // uma.moe v4: GET /api/v4/user/profile/{account_id}
  if (root.trainer && typeof root.trainer === 'object') {
    const trainer = root.trainer;
    const circle = root.circle ?? null;
    const currentMonth = Array.isArray(root.fan_history?.monthly)
      ? root.fan_history.monthly[0]
      : null;

    const viewerId = String(trainer.account_id ?? accountId);
    const trainerName = trainer.name ?? currentMonth?.trainer_name ?? null;
    if (!trainerName) {
      throw new Error(`Trainer account \`${accountId}\` was not found on uma.moe.`);
    }

    const circleIdRaw =
      circle?.circle_id ?? currentMonth?.circle_id ?? null;
    const circleId = circleIdRaw != null ? String(circleIdRaw) : null;
    const circleName = circle?.name ?? currentMonth?.circle_name ?? null;

    return {
      viewerId,
      trainerName,
      circleId,
      circleName,
      // Month by month club history, for tenure badges.
      monthly: Array.isArray(root.fan_history?.monthly) ? root.fan_history.monthly : [],
      member: {
        trainer_name: trainerName,
        viewer_id: viewerId,
        daily_fans: [],
        last_updated: null,
      },
      circle: circle ?? (circleName ? { name: circleName, circle_id: circleId } : null),
    };
  }

  const user = pickObject(root.user, root.profile, root.member, root);
  const circle = pickObject(root.circle, user?.circle, root.club);

  const viewerId = String(
    user?.account_id ??
      user?.viewer_id ??
      user?.id ??
      root.account_id ??
      root.viewer_id ??
      accountId,
  );

  const trainerName =
    user?.trainer_name ?? user?.name ?? root.trainer_name ?? root.name ?? null;

  if (!trainerName) {
    throw new Error(`Trainer account \`${accountId}\` was not found on uma.moe.`);
  }

  const circleIdRaw =
    circle?.circle_id ?? circle?.id ?? user?.circle_id ?? root.circle_id ?? null;
  const circleId = circleIdRaw != null ? String(circleIdRaw) : null;
  const circleName = circle?.name ?? user?.circle_name ?? root.circle_name ?? null;

  const dailyFans = user?.daily_fans ?? root.daily_fans;
  const lastUpdated = user?.last_updated ?? root.last_updated;

  return {
    viewerId,
    trainerName,
    circleId,
    circleName,
    member: {
      trainer_name: trainerName,
      viewer_id: viewerId,
      daily_fans: Array.isArray(dailyFans) ? dailyFans : [],
      last_updated: lastUpdated ?? null,
    },
    circle: circle ?? (circleName ? { name: circleName, circle_id: circleId } : null),
  };
}

export async function fetchUserProfile(accountId) {
  const id = String(accountId ?? '').trim();
  if (!id) throw new Error('Trainer account ID is required.');
  const data = await fetchUmaJson(getUserProfileUrl(id));
  return normalizeUserProfile(data, id);
}

function scoreProfileMemberMatch({ circleId, member }) {
  let score = 0;
  if (String(member?.circle_id ?? '') === String(circleId)) score += 1e15;

  const updatedMs = getMemberLastUpdatedMs(member);
  if (updatedMs != null) score += updatedMs;

  const fanStats = getMemberFanStats(member?.daily_fans ?? []);
  if (fanStats.activeDays > 0) score += 1e10;

  return score;
}

export function pickBestProfileMatch(matches) {
  if (!matches?.length) return null;
  if (matches.length === 1) return matches[0];
  return [...matches].sort(
    (a, b) => scoreProfileMemberMatch(b) - scoreProfileMemberMatch(a),
  )[0];
}

/**
 * Find the trainer in their own club. Clubs are tried in order (the club uma.moe lists on their
 * profile first, then the one saved at /register) and the first one that has them wins, so a
 * profile costs one club lookup, not one per club registered in the server.
 */
export async function resolveProfileCircleMember(viewerId, candidateCircleIds, { maxAgeMs } = {}) {
  const target = String(viewerId);
  const uniqueIds = [...new Set(candidateCircleIds.filter((id) => id != null && id !== '').map(String))];
  for (const circleId of uniqueIds) {
    try {
      const circleData = await fetchCircleData(circleId, { maxAgeMs });
      const member = (circleData.members || []).find((m) => String(m.viewer_id) === target);
      if (member) {
        return { circleId, circle: circleData.circle, members: circleData.members || [], member };
      }
    } catch (err) {
      console.warn(`Could not load circle ${circleId} for profile:`, err.message);
    }
  }
  return null;
}

export async function buildProfileEmbedForViewerId(viewerId, options = {}) {
  const { circleIdHint = null, festa = null, maxAgeMs } = options;
  const festaData = festa ?? buildFestProfileData(getUserLinkByViewerId(viewerId));
  const profile = await fetchUserProfile(viewerId);

  // Only the trainer's own club: the server they run /profile in has nothing to do with it.
  const resolved = await resolveProfileCircleMember(viewerId, [profile.circleId, circleIdHint], { maxAgeMs });

  let circle = profile.circle;
  let member = profile.member;
  let members = [];
  let resolvedCircleId = profile.circleId ?? circleIdHint ?? null;

  if (resolved) {
    circle = resolved.circle ?? circle;
    members = resolved.members;
    member = resolved.member;
    resolvedCircleId = resolved.circleId;
  }

  if (!member) {
    throw new Error('Could not load trainer fan data from uma.moe.');
  }

  const ranks =
    circle && members.length
      ? buildTrainerRanks(circle, members, viewerId)
      : {};

  const shownCircle = circle ??
    (profile.circleName
      ? { name: profile.circleName, circle_id: resolvedCircleId }
      : null);
  const embed = buildProfileEmbed({ member, circle: shownCircle, ranks });

  return {
    embed,
    member,
    festa: festaData,
    viewerId: String(viewerId),
    monthly: profile.monthly || [],
    currentCircleId: profile.circleId ?? null,
    resolvedCircle: circle
      ? {
          circleId: String(circle.circle_id ?? circle.id ?? resolvedCircleId ?? ''),
          circleName: circle.name ?? profile.circleName ?? null,
        }
      : null,
  };
}

// Monthly tracking period boundary is day 2 at 00:00 JST.
export function getEffectiveJstPeriod(now = new Date()) {
  const jstNow = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }));
  let year = jstNow.getFullYear();
  let month = jstNow.getMonth();
  if (jstNow.getDate() < 2) {
    month -= 1;
    if (month < 0) {
      month = 11;
      year -= 1;
    }
  }
  return { year, month, jstNow };
}

export function getDaysSinceJstMonthSecondMidnight(now = new Date()) {
  return Math.max(getPeriodElapsedDays(now) ?? 0, 1 / 24);
}

const RANK_THRESHOLDS_URL = 'https://uma.moe/api/v4/circles/rank-thresholds';
const RANK_THRESHOLDS_TTL_MS = 60 * 60 * 1000;
const TARGET_TIER_ORDER = ['SS', 'S+', 'S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'D+', 'D'];
const CLUB_MEMBER_COUNT = 30;
let rankThresholdsCache = { fetchedAt: 0, tiers: [] };

function normalizeRankThresholdEntry(item) {
  if (!item || typeof item !== 'object') return null;

  const tier = item.name ?? item.tier;
  if (tier == null || tier === '') return null;

  const rankingFrom =
    item.ranking_from != null && Number.isFinite(Number(item.ranking_from))
      ? Number(item.ranking_from)
      : null;
  const rankingTo =
    item.ranking_to != null && Number.isFinite(Number(item.ranking_to))
      ? Number(item.ranking_to)
      : null;
  const minFans =
    item.current_min_fans != null && Number.isFinite(Number(item.current_min_fans))
      ? Number(item.current_min_fans)
      : null;
  const clubFansPerDay =
    item.current_fans_per_day != null && Number.isFinite(Number(item.current_fans_per_day))
      ? Number(item.current_fans_per_day)
      : null;
  const lastMonthFansPerDay =
    item.last_month_fans_per_day != null && Number.isFinite(Number(item.last_month_fans_per_day))
      ? Number(item.last_month_fans_per_day)
      : null;
  const lastMonthMinFans =
    item.last_month_min_fans != null && Number.isFinite(Number(item.last_month_min_fans))
      ? Number(item.last_month_min_fans)
      : null;

  return {
    tier: String(tier).trim(),
    rankIndex: Number(item.rank_index) || 0,
    rankingFrom,
    rankingTo,
    minFans,
    clubFansPerDay,
    lastMonthFansPerDay,
    lastMonthMinFans,
  };
}

export function normalizeRankThresholds(payload) {
  const items = Array.isArray(payload)
    ? payload
    : payload?.thresholds ?? payload?.tiers ?? payload?.ranks ?? [];

  const byTier = new Map();
  for (const item of items) {
    const normalized = normalizeRankThresholdEntry(item);
    if (!normalized) continue;
    if (!TARGET_TIER_ORDER.includes(normalized.tier)) continue;
    byTier.set(normalized.tier.toLowerCase(), normalized);
  }

  return TARGET_TIER_ORDER.map((name) => byTier.get(name.toLowerCase())).filter(Boolean);
}

export function formatTierRankRange(threshold) {
  if (!threshold) return '';
  const { rankingFrom, rankingTo, tier } = threshold;
  if (rankingFrom != null && rankingTo != null) {
    return `${tier} (#${rankingFrom}–#${rankingTo})`;
  }
  if (rankingFrom != null) return `${tier} (#${rankingFrom}+)`;
  if (rankingTo != null) return `${tier} (≤ #${rankingTo})`;
  return tier;
}

// Thresholds this old are still served (and refreshed in the background) instead of making
// every leaderboard wait on uma.moe: the target formula uses each copy's own fetch time (asOf).
const RANK_THRESHOLDS_STALE_MAX_MS = 6 * 60 * 60 * 1000;
// After a failed fetch, wait this long before asking uma.moe again.
const RANK_THRESHOLDS_RETRY_MS = 60 * 1000;
let rankThresholdsPending = null;
let rankThresholdsTicket = null;
let rankThresholdsFailure = null;

function refreshRankThresholds(priority) {
  if (rankThresholdsPending) {
    rankThresholdsTicket?.promote?.(priority);
    return rankThresholdsPending;
  }
  const ticket = {};
  rankThresholdsTicket = ticket;
  rankThresholdsPending = fetchUmaJson(RANK_THRESHOLDS_URL, { priority, ticket })
    .then((payload) => {
      const fetchedAt = Date.now();
      // asOf: the moment these live min-fan counts describe, so a cached copy is not divided by a
      // later clock (which would drift the target down until the next fetch).
      const tiers = normalizeRankThresholds(payload).map((tier) => ({ ...tier, asOf: fetchedAt }));
      rankThresholdsCache = { fetchedAt, tiers };
      rankThresholdsFailure = null;
      return tiers;
    })
    .catch((error) => {
      rankThresholdsFailure = { at: Date.now(), error };
      throw error;
    })
    .finally(() => {
      rankThresholdsPending = null;
      rankThresholdsTicket = null;
    });
  return rankThresholdsPending;
}

/**
 * uma.moe's tier thresholds, cached for an hour. Concurrent callers share one request (every club
 * in a leaderboard tick used to request its own copy at slash-command priority), an expired copy
 * is served while a fresh one loads, and a failure is not retried for a minute.
 */
export async function getRankThresholds(options = {}) {
  const now = Date.now();
  const { tiers, fetchedAt } = rankThresholdsCache;
  const age = now - fetchedAt;
  if (tiers.length && age < RANK_THRESHOLDS_TTL_MS) return tiers;
  const recentlyFailed = rankThresholdsFailure && now - rankThresholdsFailure.at < RANK_THRESHOLDS_RETRY_MS;
  if (tiers.length && age < RANK_THRESHOLDS_STALE_MAX_MS) {
    if (rankThresholdsPending) {
      rankThresholdsTicket?.promote?.(options.priority);
    } else if (!recentlyFailed) {
      refreshRankThresholds(options.priority).catch((error) => {
        console.warn(`[uma.moe] rank thresholds refresh failed; using the copy from ${Math.round(age / 60000)} min ago: ${error.message}`);
      });
    }
    return tiers;
  }
  if (recentlyFailed && !rankThresholdsPending) throw rankThresholdsFailure.error;
  return refreshRankThresholds(options.priority);
}

export function findRankThreshold(tiers, tierQuery) {
  const query = String(tierQuery ?? '').trim().toLowerCase();
  if (!query) return null;
  return tiers.find((tier) => tier.tier.toLowerCase() === query) ?? null;
}

// How much of a day's pace last month's final number is worth while this month has little data.
const LAST_MONTH_PRIOR_DAYS = 1;
// No tier earns more than this many times last month's pace. A bigger live minimum is not this
// month's fans.
const MAX_PACE_VS_LAST_MONTH = 3;

/**
 * True when a tier's "current" minimum is still last month's final total. uma.moe keeps serving
 * the old totals for a while after the month resets; divided by the minutes elapsed in the new
 * month, they made the target a whole month of fans per day (356M instead of 11M).
 */
function isLastMonthTotal(threshold, elapsed) {
  const { minFans, lastMonthMinFans, lastMonthFansPerDay } = threshold;
  if (lastMonthMinFans != null && minFans === lastMonthMinFans) return true;
  return minFans > lastMonthFansPerDay * (LAST_MONTH_PRIOR_DAYS + MAX_PACE_VS_LAST_MONTH * elapsed);
}

/**
 * Club fans per day needed to hold a tier, steady through the day.
 *
 * uma.moe's current_fans_per_day is the tier's live minimum fans divided by the day number, with
 * today counted as a whole day. Right after each reset the divisor goes up by one while the fans
 * have not moved yet, so the target fell to about half (day 2) and climbed back over the day.
 * Here the live minimum is divided by the real time elapsed instead, with last month's pace
 * standing in for one day's worth so the first hours of the month are not noise.
 */
export function steadyClubFansPerDay(threshold, now = new Date()) {
  if (!threshold) return null;
  const minFans = threshold.minFans;
  if (minFans == null || !Number.isFinite(minFans)) return threshold.clubFansPerDay ?? null;
  const elapsed = getPeriodElapsedDays(threshold.asOf ?? now) ?? 0;
  const lastMonth = threshold.lastMonthFansPerDay;
  if (lastMonth != null && Number.isFinite(lastMonth) && lastMonth > 0) {
    if (isLastMonthTotal(threshold, elapsed)) return lastMonth;
    return (lastMonth * LAST_MONTH_PRIOR_DAYS + minFans) / (LAST_MONTH_PRIOR_DAYS + elapsed);
  }
  return minFans / Math.max(1, elapsed);
}

export function computeMemberDailyTarget(threshold, now = new Date()) {
  // Dynamic tier target: the tier's club fans per day / 30 members. Takes a normalized threshold
  // (preferred, steady) or a raw club fans-per-day number.
  const clubFansPerDay = typeof threshold === 'number' ? threshold : steadyClubFansPerDay(threshold, now);
  if (clubFansPerDay == null || !Number.isFinite(clubFansPerDay)) return null;
  return clubFansPerDay / CLUB_MEMBER_COUNT;
}

export async function resolveClubTargetInfo(guildId, circleId, circleData, options = {}) {
  // Targets are global per circle so DMs / other guilds see the same values.
  const settings = getCircleTargetSettings(circleId);

  if (settings.manualTarget != null) {
    return {
      kind: 'manual',
      tierLabel: null,
      tierRangeLabel: null,
      rankBoundary: null,
      dailyTarget: settings.manualTarget,
    };
  }

  if (!settings.targetTier) return null;

  const tiers = await getRankThresholds({ priority: options.priority });
  const threshold = findRankThreshold(tiers, settings.targetTier);
  if (!threshold) return null;

  return {
    kind: 'tier',
    tierLabel: threshold.tier,
    tierRangeLabel: formatTierRankRange(threshold),
    rankBoundary: threshold.rankingTo,
    dailyTarget: computeMemberDailyTarget(threshold),
  };
}

function buildDailyFansFromTrimmed(trimmed) {
  let lastNegativeIdx = -1;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] < 0) lastNegativeIdx = i;
  }

  if (lastNegativeIdx < 0) {
    const firstPositiveIdx = trimmed.findIndex((n) => n > 0);
    if (firstPositiveIdx < 0) return [];
    let prev = trimmed[firstPositiveIdx];
    return trimmed.slice(firstPositiveIdx).map((n) => {
      const v = n > 0 ? n : prev;
      prev = v;
      return v;
    });
  }

  const baseline = Math.abs(trimmed[lastNegativeIdx]);
  let startIdx = lastNegativeIdx + 1;
  // Zeros after the last baseline are untracked days (between clubs) — skip until first real reading.
  while (startIdx < trimmed.length && trimmed[startIdx] <= 0) startIdx += 1;

  if (startIdx >= trimmed.length) return [baseline];

  const dailyFans = [baseline];
  let prev = baseline;
  for (let i = startIdx; i < trimmed.length; i += 1) {
    const n = trimmed[i];
    if (n > 0) prev = n;
    dailyFans.push(prev);
  }
  return dailyFans;
}

export function getMemberFanStats(rawFans) {
  const fans = Array.isArray(rawFans) ? rawFans.filter((n) => typeof n === 'number') : [];
  const lastPositiveIdx = fans.reduce((idx, n, i) => (n > 0 ? i : idx), -1);
  if (lastPositiveIdx < 0) return { ...EMPTY_FAN_STATS };

  const trimmed = fans.slice(0, lastPositiveIdx + 1);
  const dailyFans = buildDailyFansFromTrimmed(trimmed);

  if (!dailyFans.length) return { ...EMPTY_FAN_STATS };

  const firstFans = dailyFans[0] ?? 0;
  const latestFans = dailyFans[dailyFans.length - 1] ?? firstFans;
  const monthlyGain = latestFans - firstFans;
  const averageDays = Math.max(1, dailyFans.length - 1);

  return {
    dailyFans,
    monthlyGain,
    contributionFans: monthlyGain,
    firstFans,
    latestFans,
    averageDays,
    activeDays: dailyFans.length,
  };
}

function getMemberLastUpdatedMs(member) {
  if (!member?.last_updated) return null;
  const t = new Date(member.last_updated).getTime();
  return Number.isFinite(t) ? t : null;
}

function resolveDailyFansValueAt(rawFans, dayIdx) {
  if (!Array.isArray(rawFans) || dayIdx == null || dayIdx < 0) return null;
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

export function getActiveCutoffMs(members) {
  const list = members || [];
  const stamps = list.map(getMemberLastUpdatedMs).filter((t) => t != null);
  if (!stamps.length) return null;

  const freshest = Math.max(...stamps);
  const cutoff = freshest - ACTIVE_LAG_TOLERANCE_MS;
  const activeCount = stamps.filter((t) => t >= cutoff).length;
  const activeRatio = activeCount / Math.max(1, list.length);

  // If this filter would hide too many members, treat scrape timestamps as stale and disable it.
  if (activeRatio < MIN_ACTIVE_RATIO_FOR_FILTER) return null;

  return cutoff;
}

export function isMemberActive(member, cutoffMs) {
  // If both today's and yesterday's slots are 0, treat this trainer as no longer in the current club.
  if (hasTodayAndYesterdayZeroDailyFans(member)) return false;
  if (cutoffMs == null) return true;
  const ts = getMemberLastUpdatedMs(member);
  if (ts == null) return false;
  return ts >= cutoffMs;
}

export function formatNumber(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

export function formatIntWithCommas(n) {
  return Math.trunc(n).toLocaleString('en-US');
}

function formatCompactInt(n) {
  return formatNumber(Math.trunc(n));
}

function toHalfwidthAscii(input) {
  return String(input || '')
    // Fullwidth space
    .replace(/\u3000/g, ' ')
    // Fullwidth ASCII variants (！-～) -> (!-~)
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}

function normalizeName(raw) {
  let name = toHalfwidthAscii(raw || 'Unknown');
  name = name.replace(/\s+/g, ' ');
  return name;
}

function stripDisplaySuffix(name) {
  return toHalfwidthAscii(name || '').trimEnd();
}

function charDisplayWidth(ch) {
  const code = ch.codePointAt(0);
  if (code == null) return 0;
  // East Asian Wide / Fullwidth ranges commonly used in Discord monospace.
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    code === 0x2329 ||
    code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x2fffd) ||
    (code >= 0x30000 && code <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function truncateAndPadName(rawName, width) {
  let name = normalizeName(rawName || 'Unknown');
  name = stripDisplaySuffix(name);

  let result = '';
  let used = 0;
  for (const ch of name) {
    const cw = charDisplayWidth(ch);
    if (used + cw > width) break;
    result += ch;
    used += cw;
  }
  return result + ' '.repeat(Math.max(0, width - used));
}

export function buildTrainerRanks(circle, members, targetViewerId) {
  const cutoff = getActiveCutoffMs(members);
  const enriched = (members || [])
    .filter((m) => isMemberActive(m, cutoff))
    .map((m) => {
      const fanStats = getMemberFanStats(m.daily_fans);
      return {
        ...m,
        totalFans: fanStats.latestFans,
        monthlyGain: fanStats.monthlyGain,
        dailyAvg: Math.round(fanStats.monthlyGain / fanStats.averageDays),
      };
    });

  const byTotalFans = [...enriched].sort((a, b) => b.totalFans - a.totalFans);
  const byMonthly = [...enriched].sort((a, b) => b.monthlyGain - a.monthlyGain);
  const byDailyAvg = [...enriched].sort((a, b) => b.dailyAvg - a.dailyAvg);

  const idx = (arr) => {
    const i = arr.findIndex((m) => String(m.viewer_id) === String(targetViewerId));
    return i >= 0 ? i + 1 : null;
  };

  return { totalFans: idx(byTotalFans), monthly: idx(byMonthly), dailyAvg: idx(byDailyAvg) };
}

function getCircleDisplayRank(circle) {
  if (!circle) return null;
  const live = circle.live_rank;
  if (live != null && live !== 0) return live;
  const monthly = circle.monthly_rank;
  if (monthly != null && monthly !== 0) return monthly;
  return null;
}

function buildClubDescription(circle) {
  if (!circle?.name) return null;
  const rank = getCircleDisplayRank(circle);
  return rank != null
    ? `**🏇 Club:** ${circle.name} (#${rank})`
    : `**🏇 Club:** ${circle.name}`;
}

function formatRankSuffix(rank) {
  return rank != null ? ` (#${rank})` : '';
}

function formatFestField(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? formatIntWithCommas(value) : `${value}`;
  }
  return String(value);
}

export function buildUnlinkedProfileEmbed(link) {
  const name = link?.trainerName || 'Trainer';
  const embed = {
    color: 0xF1C40F,
    title: `${name} — Trainer Profile`,
    description:
      '**🏇 Club:** Unlinked\n**Fan stats:** Unlinked — use `/register` with your uma.moe account ID.',
    fields: [
      {
        name: '🎰 GambaCoins',
        value: formatFestField(link?.gambaCoins),
        inline: true,
      },
      {
        name: '🎲 Gamba WR',
        value: formatFestField(link?.gambaWr),
        inline: true,
      },
      {
        name: '🧠 Quiz Accuracy',
        value: formatFestField(link?.quizAccuracy),
        inline: true,
      },
      ...buildGambleProfileFields({
        openTickets: link?.openTickets,
        openParlays: link?.openParlays,
        betHistory: link?.betHistory,
      }),
    ],
  };
  return embed;
}

/**
 * Page 1 of /profile: the trainer's fans (total, monthly, daily average, with club ranks) and the
 * fan chart. The fun stuff (coins, bets, quiz, oshi, badges) is on page 2, buildProfileFunEmbed.
 */
export function buildProfileEmbed({ member, circle, ranks = {} }) {
  const fanStats = getMemberFanStats(member.daily_fans);
  const dailyAvg = Math.round(fanStats.monthlyGain / fanStats.averageDays);
  const viewerId = String(member.viewer_id ?? '');
  const clubLine = buildClubDescription(circle);

  const chartData = fanStats.dailyFans
    .slice(1)
    .map((v, i) => Math.max(0, v - fanStats.dailyFans[i]));
  const labels = chartData.map((_, idx) => `Day ${idx + 1}`);

  const embed = {
    color: 0xF1C40F,
    title: `${member.trainer_name} — Trainer Profile`,
    url: viewerId ? `https://uma.moe/profile/${viewerId}` : undefined,
    description: clubLine ? `${clubLine}\n\u200b` : undefined,
    fields: [
      {
        name: '🔶 Total Fans',
        value: `${formatIntWithCommas(fanStats.latestFans)}${formatRankSuffix(ranks?.totalFans)}`,
        inline: true,
      },
      {
        name: '📆 Monthly Fans',
        value: `${formatIntWithCommas(fanStats.monthlyGain)}${formatRankSuffix(ranks?.monthly)}`,
        inline: true,
      },
      {
        name: '📊 Daily Average',
        value: `${formatIntWithCommas(dailyAvg)}${formatRankSuffix(ranks?.dailyAvg)}`,
        inline: true,
      },
    ],
  };

  if (chartData.length > 0) {
    const qcConfig = {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'Fans gained',
            data: chartData,
            borderColor: 'rgb(75, 192, 192)',
            backgroundColor: 'rgba(75, 192, 192, 0.2)',
            fill: true,
            tension: 0.2,
          },
        ],
      },
      options: {
        legend: { display: false },
        plugins: {
          datalabels: { display: true, align: 'top', anchor: 'end' },
          tickFormat: { useGrouping: true, locale: 'en-US', applyToDataLabels: true },
        },
        scales: {
          xAxes: [{ display: true, gridLines: { display: false } }],
          yAxes: [{
            display: true,
            gridLines: { display: false },
            scaleLabel: { display: true, labelString: 'Fans' },
          }],
        },
      },
    };

    embed.image = {
      url: `https://quickchart.io/chart?w=600&h=300&c=${encodeURIComponent(JSON.stringify(qcConfig))}`,
    };
  }

  return embed;
}

/**
 * Page 2 of /profile: oshi, GambaCoins, gamba win rate, quiz accuracy, open tickets, last results
 * and badges. `badges` is { caption, imageUrl } from the badge strip, when there are any.
 */
export function buildProfileFunEmbed({ member, festa = null, oshi = null, oshiThumbnail = null, badges = null }) {
  const viewerId = String(member?.viewer_id ?? '');
  const embed = {
    color: 0xF1C40F,
    title: `${member?.trainer_name || 'Trainer'} — Trainer Profile`,
    url: viewerId ? `https://uma.moe/profile/${viewerId}` : undefined,
    description: oshi ? `💖 **Oshi:** ${oshi}\n\u200b` : undefined,
    fields: [
      { name: '🎰 GambaCoins', value: formatFestField(festa?.gambaCoins), inline: true },
      { name: '🎲 Gamba WR', value: formatFestField(festa?.gambaWr), inline: true },
      { name: '🧠 Quiz Accuracy', value: formatFestField(festa?.quizAccuracy), inline: true },
      ...(festa
        ? buildGambleProfileFields({
            openTickets: festa.openTickets,
            openParlays: festa.openParlays,
            betHistory: festa.betHistory,
          })
        : []),
    ],
  };
  if (oshiThumbnail) embed.thumbnail = { url: oshiThumbnail };
  if (badges?.caption) embed.fields.push({ name: '🎖️ Badges', value: badges.caption, inline: false });
  if (badges?.imageUrl) embed.image = { url: badges.imageUrl };
  return embed;
}

export function buildLeaderboardEmbed(data, targetInfo = null, columnVisibility = null) {
  const circle = data.circle;
  const members = data.members || [];
  const cutoff = getActiveCutoffMs(members);
  const showTotal = columnVisibility?.showTotal !== false;
  const showAvg = columnVisibility?.showAvg !== false;
  const showToday = columnVisibility?.showToday !== false;

  const activeMembers = members
    .filter((m) => isMemberActive(m, cutoff))
    .map((m) => {
      const fanStats = getMemberFanStats(m.daily_fans);
      return {
        ...m,
        monthlyGain: fanStats.monthlyGain,
        contributionFans: fanStats.contributionFans,
        averageDays: fanStats.averageDays,
        todayGain: getTodayFanGain(m.daily_fans),
      };
    })
    .sort((a, b) => b.contributionFans - a.contributionFans);

  const nameW = 13;
  const rankW = 4;
  const totalW = 6;
  const todayW = 7;
  const dailyW = 6;
  const colGap = ' ';

  const headerParts = [`${'Rank'.padEnd(rankW, ' ')} ${'Name'.padEnd(nameW, ' ')}`];
  if (showTotal) headerParts.push(colGap + 'Total'.padStart(totalW, ' '));
  if (showAvg) headerParts.push(colGap + 'Avg'.padStart(dailyW, ' '));
  if (showToday) headerParts.push(colGap + 'Today'.padStart(todayW, ' '));
  const headerLine = `${headerParts.join('')}  `;
  const header = `${headerLine}\n${'-'.repeat(Math.max(1, headerLine.trimEnd().length))}  `;

  const rows = activeMembers.map((m, idx) => {
    const rank = `#${idx + 1}`.padEnd(rankW, ' ');
    const name = truncateAndPadName(m.trainer_name, nameW);
    const parts = [`${rank} ${name}`];
    if (showTotal) parts.push(colGap + formatCompactInt(m.contributionFans).padStart(totalW, ' '));
    if (showAvg) {
      parts.push(
        colGap + formatCompactInt(Math.round(m.monthlyGain / m.averageDays)).padStart(dailyW, ' '),
      );
    }
    if (showToday) parts.push(colGap + `+${formatCompactInt(m.todayGain)}`.padStart(todayW, ' '));
    return `${parts.join('')}  `;
  });

  const lines = [];
  const currentRank = circle.live_rank ?? circle.monthly_rank ?? '—';
  lines.push(`**Current Rank:** # ${currentRank}`);
  lines.push(`**Last Month's Rank:** # ${circle.last_month_rank ?? '—'}`);

  if (targetInfo?.kind === 'manual') {
    lines.push('**Target Tier:** Manual');
    lines.push(
      `**Daily Target (per member):** ${formatIntWithCommas(Math.round(targetInfo.dailyTarget))}`,
    );
  } else if (targetInfo) {
    lines.push(`**Target Tier:** ${targetInfo.tierRangeLabel ?? targetInfo.tierLabel}`);
    lines.push(
      `**Daily Target (per member):** ${
        targetInfo.dailyTarget == null ? '—' : formatIntWithCommas(Math.round(targetInfo.dailyTarget))
      }`,
    );
  } else {
    lines.push('**Target Tier:** — *(set with `/club settings`)*');
    lines.push('**Daily Target (per member):** —');
  }

  if (!activeMembers.length) {
    lines.push('');
    lines.push('*No active members yet*');
  } else {
    lines.push('');
    lines.push(['```', header, ...rows, '```'].join('\n'));
  }

  const circleId = circle?.circle_id ?? circle?.id;
  return {
    color: 0xF1C40F,
    title: `🏆 ${circle.name} — Monthly Fans`,
    url: circleId ? `https://uma.moe/circles/${circleId}` : undefined,
    description: lines.join('\n'),
    footer: {
      text: `Last updated • ${circle.last_updated ? new Date(circle.last_updated).toLocaleString() : '—'}`,
    },
    timestamp: new Date().toISOString(),
  };
}

const ALL_CLUBS_LEADERBOARD_VALUE = 'all';
const ALL_LEADERBOARD_PAGE_SIZE = 30;

function abbreviateClubLabel(name, width = 4) {
  const text = String(name || '—').trim() || '—';
  return (text.length > width ? text.slice(0, width) : text).padEnd(width, ' ');
}

function getActiveMembersWithClubLabel(data, clubLabel) {
  const members = data?.members || [];
  const cutoff = getActiveCutoffMs(members);

  return members
    .filter((m) => isMemberActive(m, cutoff))
    .map((m) => {
      const fanStats = getMemberFanStats(m.daily_fans);
      return {
        ...m,
        clubLabel,
        monthlyGain: fanStats.monthlyGain,
        contributionFans: fanStats.contributionFans,
        averageDays: fanStats.averageDays,
        todayGain: getTodayFanGain(m.daily_fans),
      };
    });
}

export function isAllClubsLeaderboardQuery(query) {
  const normalized = String(query || '').trim().toLowerCase();
  return normalized === ALL_CLUBS_LEADERBOARD_VALUE || normalized === 'all clubs';
}

export function buildAllLeaderboardEmbeds(guildClubs, datasets) {
  const dataByCircleId = new Map(datasets.map((d) => [String(d.circleId), d]));
  const combined = [];

  for (const club of guildClubs) {
    const dataset = dataByCircleId.get(String(club.circleId));
    if (!dataset?.members?.length) continue;
    const label = abbreviateClubLabel(club.circleName || dataset.clubName, 4);
    combined.push(...getActiveMembersWithClubLabel(dataset, label));
  }

  combined.sort((a, b) => b.contributionFans - a.contributionFans);

  const clubNames = guildClubs
    .map((club) => club.circleName || club.circleId)
    .filter(Boolean);
  const totalPages = Math.max(1, Math.ceil(combined.length / ALL_LEADERBOARD_PAGE_SIZE));
  const embeds = [];

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx += 1) {
    const start = pageIdx * ALL_LEADERBOARD_PAGE_SIZE;
    const pageMembers = combined.slice(start, start + ALL_LEADERBOARD_PAGE_SIZE);

    const nameW = 10;
    const rankW = 4;
    const clubW = 4;
    const monthlyW = 7;
    const todayW = 7;
    const dailyW = 6;
    const colGap = ' ';
    const headerLine =
      `${'Rank'.padEnd(rankW, ' ')} ${'Name'.padEnd(nameW, ' ')} ${'Club'.padEnd(clubW, ' ')}` +
      `${colGap}${'Monthly'.padStart(monthlyW, ' ')}` +
      `${colGap}${'Avg'.padStart(dailyW, ' ')}` +
      `${colGap}${'Today'.padStart(todayW, ' ')}  `;
    const header = `${headerLine}\n${'-'.repeat(headerLine.trimEnd().length)}  `;
    const rows = pageMembers.map((m, idx) => {
      const rank = `#${start + idx + 1}`.padEnd(rankW, ' ');
      const name = truncateAndPadName(m.trainer_name, nameW);
      const club = m.clubLabel || abbreviateClubLabel('—', clubW);
      const monthlyFans = formatCompactInt(m.contributionFans).padStart(monthlyW, ' ');
      const dailyAvg = formatCompactInt(Math.round(m.monthlyGain / m.averageDays)).padStart(dailyW, ' ');
      const todayFans = `+${formatCompactInt(m.todayGain)}`.padStart(todayW, ' ');
      return `${rank} ${name} ${club}${colGap}${monthlyFans}${colGap}${dailyAvg}${colGap}${todayFans}  `;
    });

    const lines = [];
    lines.push(`**Combined Clubs:** ${clubNames.join(' + ') || '—'}`);
    lines.push(`**Total Active Members:** ${combined.length}`);
    lines.push(`**Page:** ${pageIdx + 1}/${totalPages}`);

    if (!pageMembers.length) {
      lines.push('');
      lines.push('*No active members yet*');
    } else {
      lines.push('');
      lines.push(['```', header, ...rows, '```'].join('\n'));
    }

    embeds.push({
      color: 0xF1C40F,
      title: '🏆 All Clubs — Monthly Fans',
      description: lines.join('\n'),
      timestamp: new Date().toISOString(),
    });
  }

  return embeds;
}

export function buildAllLeaderboardPageButtons(pageIdx, totalPages, ownerUserId, guildId) {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 2,
        custom_id: `lb_all_prev:${ownerUserId}:${guildId}:${pageIdx}`,
        label: 'Previous',
        disabled: pageIdx <= 0,
      },
      {
        type: 2,
        style: 2,
        custom_id: `lb_all_next:${ownerUserId}:${guildId}:${pageIdx}`,
        label: 'Next',
        disabled: pageIdx >= totalPages - 1,
      },
    ],
  };
}

export async function buildAllLeaderboardPackage(guildClubs, options = {}) {
  const datasets = await buildClubDatasets(guildClubs.map((club) => club.circleId), options);
  return {
    embeds: buildAllLeaderboardEmbeds(guildClubs, datasets),
  };
}

export async function buildAllLeaderboardPageResponse(guildClubs, pageIdx, ownerUserId, guildId) {
  const { embeds } = await buildAllLeaderboardPackage(guildClubs, { maxAgeMs: commandCircleMaxAgeMs(guildId) });
  const totalPages = Math.max(1, embeds.length);
  const safePage = Math.max(0, Math.min(pageIdx, totalPages - 1));

  return {
    embeds: [embeds[safePage]],
    components:
      totalPages > 1
        ? [buildAllLeaderboardPageButtons(safePage, totalPages, ownerUserId, guildId)]
        : [],
  };
}

export function findTrainerCandidates(targetName, datasets) {
  const lowerTarget = targetName.toLowerCase();
  const exact = [];
  const partial = [];

  for (const dataset of datasets) {
    for (const member of dataset.members) {
      const lowerName = (member.trainer_name || '').toLowerCase();
      if (lowerName === lowerTarget) {
        exact.push({ ...dataset, member });
      } else if (lowerName.includes(lowerTarget)) {
        partial.push({ ...dataset, member });
      }
    }
  }

  return exact.length ? exact : partial;
}

export async function buildClubDatasets(circleIds, { maxAgeMs } = {}) {
  const uniqueIds = [...new Set(circleIds.map(String))];
  const results = await Promise.all(
    uniqueIds.map(async (circleId) => {
      const data = await fetchCircleData(circleId, { maxAgeMs });
      return {
        circleId,
        clubName: data?.circle?.name ?? circleId,
        circle: data?.circle,
        members: data?.members || [],
      };
    }),
  );
  return results;
}

export function findMemberByViewerId(datasets, viewerId) {
  const target = String(viewerId);
  for (const dataset of datasets) {
    const member = dataset.members.find((m) => String(m.viewer_id) === target);
    if (member) return { ...dataset, member };
  }
  return null;
}

export function findClubsByName(registeredClubs, clubNameQuery) {
  const query = clubNameQuery.trim().toLowerCase();
  if (!query) return [];

  return registeredClubs.filter((club) => {
    const name = (club.circleName || '').toLowerCase();
    return name === query || name.includes(query);
  });
}

export function buildProfileSelectRow(candidates, ownerUserId) {
  const customId = `profile_pick:${ownerUserId}`;
  const limited = candidates.slice(0, 25);
  return {
    type: 1,
    components: [
      {
        type: 3,
        custom_id: customId,
        placeholder: 'Multiple trainers found — choose one',
        options: limited.map((c) => ({
          label: (c.member.trainer_name || 'Unknown').slice(0, 100),
          value: `${c.circleId}::${c.member.viewer_id}`.slice(0, 100),
          description: (c.clubName || 'Club').slice(0, 100),
        })),
      },
    ],
  };
}

export function buildLeaderboardSelectRow(clubs, circleDataById, ownerUserId) {
  const customId = `leaderboard_pick:${ownerUserId}`;
  const limited = clubs.slice(0, 25);
  return {
    type: 1,
    components: [
      {
        type: 3,
        custom_id: customId,
        placeholder: 'Multiple clubs found — choose one',
        options: limited.map((club) => {
          const circle = circleDataById.get(String(club.circleId))?.circle;
          const rank = circle?.live_rank ?? circle?.monthly_rank;
          const rankLabel = rank != null ? `Rank #${rank}` : 'Rank unknown';
          return {
            label: (club.circleName || circle?.name || club.circleId).slice(0, 100),
            value: String(club.circleId).slice(0, 100),
            description: rankLabel.slice(0, 100),
          };
        }),
      },
    ],
  };
}

export async function resolveProfileFromPick(value, { guildId = null } = {}) {
  const [circleId, viewerId] = String(value).split('::');
  if (!viewerId) throw new Error('Invalid selection.');
  // The whole result: the caller adds badges from the trainer's club history.
  return buildProfileEmbedForViewerId(viewerId, {
    circleIdHint: circleId || undefined,
    maxAgeMs: commandCircleMaxAgeMs(guildId),
  });
}

export function isTop100Circle(circle) {
  const rank = circle?.live_rank;
  return typeof rank === 'number' && rank > 0 && rank <= 100;
}

export async function buildLeaderboardPackage(circleId, options = {}) {
  const { guildId = null, priority, maxAgeMs } = options;
  const data = await fetchCircleData(circleId, { priority, maxAgeMs });
  const roster = data?.members || [];
  const cutoff = getActiveCutoffMs(roster);
  if (roster.length && !roster.some((member) => isMemberActive(member, cutoff))) {
    // Every member filtered out is a uma.moe data glitch, not a real empty club: keep the previous board.
    throw new Error('uma.moe returned no active members; keeping the previous leaderboard.');
  }
  syncGuildClubName(circleId, data?.circle?.name);
  const targetInfo = await resolveClubTargetInfo(guildId, circleId, data, { priority });
  const columnVisibility = guildId ? getGuildClubSettings(guildId, circleId) : null;
  const embed = buildLeaderboardEmbed(data, targetInfo, columnVisibility);
  let image = null;
  // Premium servers get the picture board unless the club picked the text embed.
  if (guildId && isPremiumGuild(guildId) && columnVisibility?.leaderboardFormat !== 'embed') {
    try {
      image = renderClubLeaderboardImage(circleId, data, targetInfo, new Date(), clubNameTagStyle(guildId, circleId));
    } catch (err) {
      // Never lose the board over a render problem: fall back to the text embed.
      console.error(`Leaderboard image render failed for circle ${circleId}:`, err.message);
    }
  }
  return {
    data,
    embed,
    image,
    isTop100: isTop100Circle(data.circle),
  };
}

/**
 * The server's club tag (Staff Settings → Site) and its color for the image board: the network's
 * tag color when set (same on every club), else this club's card color.
 */
export function clubNameTagStyle(guildId, circleId) {
  try {
    const site = getSite(guildId);
    const nameTag = site.nameTag || null;
    if (!nameTag) return {};
    const tagColor = site.nameTagColor || getClubSettingsMap(guildId)[String(circleId)]?.cardColor || null;
    return { nameTag, tagColor };
  } catch {
    return {};
  }
}

/** Premium image board for one club. Also records today's order for the movement arrows. */
export function renderClubLeaderboardImage(circleId, data, targetInfo, now = new Date(), { nameTag = null, tagColor = null } = {}) {
  const members = data?.members || [];
  const cutoff = getActiveCutoffMs(members);
  const active = members.filter((m) => isMemberActive(m, cutoff));
  const dailyTarget = targetInfo?.dailyTarget ?? null;
  // When uma.moe last captured these members' fans; pace is judged as of then.
  const stamps = active.map(getMemberLastUpdatedMs).filter((t) => t != null);
  const dataAsOf = stamps.length ? Math.max(...stamps) : null;
  const rows = buildLeaderboardRows(active, {
    stats: (m) => {
      const fanStats = getMemberFanStats(m.daily_fans);
      return {
        monthlyGain: fanStats.contributionFans,
        averageDays: fanStats.averageDays,
        todayGain: getTodayFanGain(m.daily_fans, now),
      };
    },
    dailyTarget,
    now,
    dataAsOf,
  });
  const movement = trackRankMovement(circleId, rows, clubDayKey(now));
  const buffer = renderLeaderboardPng({ circle: data.circle || {}, rows, movement, dailyTarget, now, dataAsOf, nameTag, tagColor });
  return { buffer, filename: LEADERBOARD_IMAGE_NAME, mime: 'image/png' };
}

/** Inputs for the end-of-month report (see monthlyReport.js). */
export async function loadClubReportInput(guildId, circleId) {
  const data = await fetchCircleData(circleId, { maxAgeMs: 10 * 60 * 1000, priority: 'low' });
  const members = data?.members || [];
  const cutoff = getActiveCutoffMs(members);
  const targetInfo = await resolveClubTargetInfo(guildId, circleId, data, { priority: 'low' });
  return {
    circle: data?.circle || {},
    members: members.filter((m) => isMemberActive(m, cutoff)),
    stats: (m) => {
      const fanStats = getMemberFanStats(m.daily_fans);
      return { monthlyGain: fanStats.contributionFans, averageDays: fanStats.averageDays, dailyFans: fanStats.dailyFans || [] };
    },
    dailyTarget: targetInfo?.dailyTarget ?? null,
    ...clubNameTagStyle(guildId, circleId),
  };
}

/**
 * Message body for a leaderboard: the image when one was rendered (premium servers that use the
 * image format), the text embed otherwise.
 * `attachments` is always set so switching between the two replaces the old content cleanly.
 */
/**
 * Small grey "Last updated 5 minutes ago" line for the auto-updating board. Discord renders the
 * timestamp in each reader's own time zone and keeps the relative text ticking by itself.
 */
export function leaderboardUpdatedLine(at = Date.now()) {
  return `-# Last updated <t:${Math.floor(Number(at) / 1000)}:R>`;
}

export function leaderboardMessagePayload(pkg, updatedAt = Date.now()) {
  const content = leaderboardUpdatedLine(updatedAt);
  if (pkg.image) {
    return {
      content,
      embeds: [],
      attachments: [{ id: 0, filename: pkg.image.filename }],
      files: [pkg.image],
    };
  }
  return { content, embeds: [pkg.embed], attachments: [] };
}

export async function resolveLeaderboardFromCircleId(circleId, options = {}) {
  const pkg = await buildLeaderboardPackage(circleId, options);
  return pkg.embed;
}

export async function enrichGambaLeaderboardEntries(entries) {
  const enriched = await Promise.all(
    entries.map(async (entry) => {
      if (entry.umaTrainerName) {
        return { ...entry, displayName: entry.umaTrainerName };
      }
      if (!entry.viewerId) {
        return { ...entry, displayName: entry.trainerName || 'Trainer' };
      }

      try {
        const profile = await fetchUserProfile(entry.viewerId);
        setUmaTrainerName(entry.discordUserId, profile.trainerName);
        return {
          ...entry,
          umaTrainerName: profile.trainerName,
          trainerName: profile.trainerName,
          displayName: profile.trainerName,
        };
      } catch (err) {
        console.warn(`Could not resolve trainer name for ${entry.viewerId}:`, err.message);
        return { ...entry, displayName: entry.trainerName || 'Trainer' };
      }
    }),
  );
  return enriched;
}
