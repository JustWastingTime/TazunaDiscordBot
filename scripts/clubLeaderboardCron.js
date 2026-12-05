import crypto from 'crypto';
import { editChannelMessage } from './quizDiscord.js';
import {
  getAllLeaderboardChannels,
  isPremiumGuild,
  updateLeaderboardChannelState,
  removeLeaderboardChannel,
} from './clubDatabase.js';
import {
  buildLeaderboardPackage,
  getUmaApiKey,
  leaderboardMessagePayload,
  leaderboardUpdatedLine,
} from './clubService.js';

const PREMIUM_TOP100_INTERVAL_MS = 5 * 60 * 1000;
const STANDARD_TOP100_INTERVAL_MS = 30 * 60 * 1000;
const NON_TOP100_POLL_MS = 60 * 60 * 1000;
const HOURLY_RANK_MIN = 101;
const HOURLY_RANK_MAX = 10000;
const TICK_MS = 60 * 1000;
const EDIT_STAGGER_MS = 2500;
const CIRCLE_CACHE_TTL_MS = 3 * 60 * 1000;
const NON_TOP100_CACHE_TTL_MS = 30 * 60 * 1000;

const circleCache = new Map();
const fetchFailures = new Map();
const FAILURE_BACKOFF_BASE_MS = 2 * 60 * 1000;
const FAILURE_BACKOFF_MAX_MS = 15 * 60 * 1000;
let tickInFlight = false;
let tickStartedAt = 0;
const TICK_STUCK_MS = 10 * 60 * 1000;
// uma.moe allows the bot ~30 requests a minute in total, shared with slash commands and the
// dashboard. The loop used to request every stale club at once (60+ at :15 each hour), which
// queued commands behind it for minutes. Now it starts at most this many fetches per tick and
// leaves the rest for the next one, most overdue first.
const FETCHES_PER_TICK = Math.max(1, Number(process.env.LEADERBOARD_FETCHES_PER_TICK || 12));

/** `image` marks a premium image board, so switching plans forces one edit. */
export function hashLeaderboardContent(embed, { image = false } = {}) {
  const stable = {
    image: Boolean(image),
    color: embed?.color,
    title: embed?.title,
    url: embed?.url,
    description: embed?.description,
    footer: embed?.footer,
  };
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

function getCircleUpdatedMs(circle) {
  if (!circle?.last_updated) return null;
  const t = new Date(circle.last_updated).getTime();
  return Number.isFinite(t) ? t : null;
}

function getSyncedCircleUpdatedMs(entry) {
  if (!entry?.lastCircleUpdatedAt) return 0;
  const t = new Date(entry.lastCircleUpdatedAt).getTime();
  return Number.isFinite(t) ? t : 0;
}

function getTop100IntervalMs(guildId) {
  return isPremiumGuild(guildId) ? PREMIUM_TOP100_INTERVAL_MS : STANDARD_TOP100_INTERVAL_MS;
}

function staggerDelayMs(entry, index) {
  const hash = crypto
    .createHash('sha256')
    .update(`${entry.guildId}:${entry.circleId}`)
    .digest();
  const bucket = hash.readUInt32BE(0) % 20;
  return index * EDIT_STAGGER_MS + bucket * 150;
}

function leaderboardCacheKey(guildId, circleId) {
  return guildId ? `${guildId}:${circleId}` : String(circleId);
}

/**
 * The minute past each hour (UTC) when this club's hourly refresh comes due. Every club gets its
 * own fixed minute from a hash of its id, so the hourly boards spread evenly over the hour instead
 * of all coming due at :15 and queueing a wall of uma.moe requests. Keyed on the club alone, so
 * servers that post the same club share one fetch.
 */
export function hourlyRefreshMinute(circleId) {
  const hash = crypto.createHash('sha256').update(`hourly:${circleId}`).digest();
  return hash.readUInt32BE(0) % 60;
}

function lastHourlySlotMs(now, minute) {
  const slot = new Date(now);
  slot.setUTCMinutes(minute, 0, 0);
  if (slot.getTime() > now) slot.setUTCHours(slot.getUTCHours() - 1);
  return slot.getTime();
}

/**
 * Re-fetch a circle only as often as its board can change, to stay inside uma.moe's rate limit:
 * top-100 clubs every few minutes, ranks 101-10000 once per hourly slot, the rest twice an hour.
 */
function isPackageFresh(cached, now, entry = null) {
  const age = now - cached.fetchedAt;
  if (cached.isTop100) {
    // A top-100 board only changes when it is due, so there is nothing to fetch before then.
    if (entry && !isDueForTop100(entry, now, getTop100IntervalMs(entry.guildId))) return true;
    return age < CIRCLE_CACHE_TTL_MS;
  }
  if (isHourlyRankBandCircle(cached.data?.circle)) {
    const minute = entry ? hourlyRefreshMinute(entry.circleId) : 0;
    return cached.fetchedAt >= lastHourlySlotMs(now, minute);
  }
  return age < NON_TOP100_CACHE_TTL_MS;
}

/** 'fresh' (use the cache), 'backoff' (failing, skip for now) or 'fetch'. */
function packageState(pair, now) {
  const cached = circleCache.get(pair.cacheKey);
  if (cached && isPackageFresh(cached, now, pair.entry)) return 'fresh';
  const failure = fetchFailures.get(pair.cacheKey);
  if (failure && now < failure.retryAt) return 'backoff';
  return 'fetch';
}

/** Never fetched first, then the oldest copy. */
function fetchOrder(a, b) {
  const fa = circleCache.get(a.cacheKey)?.fetchedAt ?? 0;
  const fb = circleCache.get(b.cacheKey)?.fetchedAt ?? 0;
  return fa - fb;
}

async function fetchLeaderboardPackage(circleId, guildId = null) {
  const key = leaderboardCacheKey(guildId, circleId);
  const now = Date.now();
  const failure = fetchFailures.get(key);

  let pkg;
  try {
    pkg = await buildLeaderboardPackage(circleId, { guildId, priority: 'cron' });
  } catch (error) {
    // A 429 pauses every uma.moe request globally (logged once in fetchUmaJson); just wait it out.
    // A full request queue clears by itself too, so skip this tick without a failure backoff.
    if (error.rateLimited || error.busy) {
      error.backoff = true;
      throw error;
    }
    // Back off per club while uma.moe is down instead of re-requesting every circle every minute.
    const count = (failure?.count || 0) + 1;
    const delay = Math.min(FAILURE_BACKOFF_MAX_MS, FAILURE_BACKOFF_BASE_MS * 2 ** (count - 1));
    fetchFailures.set(key, { count, retryAt: now + delay, message: error.message });
    throw error;
  }
  fetchFailures.delete(key);
  const cachedPkg = {
    ...pkg,
    contentHash: hashLeaderboardContent(pkg.embed, { image: Boolean(pkg.image) }),
    fetchedAt: now,
  };
  circleCache.set(key, cachedPkg);
  return cachedPkg;
}

function isDueForTop100(entry, now, intervalMs) {
  if (!entry.lastUpdatedAt) return true;
  return now - entry.lastUpdatedAt >= intervalMs;
}

function getCircleRank(circle) {
  const rank = circle?.live_rank ?? circle?.monthly_rank;
  return typeof rank === 'number' ? rank : null;
}

function isHourlyRankBandCircle(circle) {
  const rank = getCircleRank(circle);
  return rank != null && rank >= HOURLY_RANK_MIN && rank <= HOURLY_RANK_MAX;
}

function isDueForHourlyRankBand(entry, now) {
  // Due once an hour, from the club's own minute (see hourlyRefreshMinute).
  if (!entry.lastUpdatedAt) return true;
  return entry.lastUpdatedAt < lastHourlySlotMs(now, hourlyRefreshMinute(entry.circleId));
}

function isDueForNonTop100(entry, now, pkg) {
  if (!entry.lastUpdatedAt) return true;
  if (now - entry.lastUpdatedAt < NON_TOP100_POLL_MS) return false;

  const circleUpdatedMs = getCircleUpdatedMs(pkg?.data?.circle);
  if (circleUpdatedMs != null && circleUpdatedMs > getSyncedCircleUpdatedMs(entry)) {
    return true;
  }

  return entry.lastEmbedHash !== pkg.contentHash;
}

function shouldWarnNeverSynced(entry, now) {
  if (entry.lastUpdatedAt != null) return false;
  const createdMs = entry.createdAt ? new Date(entry.createdAt).getTime() : 0;
  return createdMs > 0 && now - createdMs > 2 * 60 * 60 * 1000;
}

function collectDueChannels(channels, now, packagesByCircle) {
  const due = [];

  for (const entry of channels) {
    const cacheKey = leaderboardCacheKey(entry.guildId, entry.circleId);
    const pkg = packagesByCircle.get(cacheKey);
    if (!pkg) {
      if (shouldWarnNeverSynced(entry, now)) {
        console.warn(
          `Leaderboard channel guild ${entry.guildId} circle ${entry.circleId} has no uma.moe data — fetch may be failing.`,
        );
      }
      continue;
    }

    if (pkg.isTop100) {
      const intervalMs = getTop100IntervalMs(entry.guildId);
      if (isDueForTop100(entry, now, intervalMs)) due.push(entry);
    } else if (isHourlyRankBandCircle(pkg?.data?.circle)) {
      if (isDueForHourlyRankBand(entry, now)) due.push(entry);
    } else if (isDueForNonTop100(entry, now, pkg)) {
      due.push(entry);
    } else if (shouldWarnNeverSynced(entry, now)) {
      console.warn(
        `Leaderboard channel guild ${entry.guildId} circle ${entry.circleId} has never synced — still waiting for uma.moe data changes.`,
      );
    }
  }

  due.sort((a, b) => {
    const ha = crypto.createHash('sha256').update(`${a.guildId}:${a.circleId}`).digest('hex');
    const hb = crypto.createHash('sha256').update(`${b.guildId}:${b.circleId}`).digest('hex');
    return ha.localeCompare(hb);
  });

  return due;
}

async function editLeaderboardMessage(entry, pkg, now) {
  await editChannelMessage(entry.channelId, entry.messageId, leaderboardMessagePayload(pkg, now));
}

async function processDueChannel(entry, pkg, now) {
  const circleLastUpdated = pkg.data?.circle?.last_updated ?? null;
  const unchanged =
    entry.lastEmbedHash === pkg.contentHash &&
    getSyncedCircleUpdatedMs(entry) >= (getCircleUpdatedMs(pkg.data?.circle) ?? 0);

  try {
    if (unchanged) {
      // Nothing new to draw, so only bump the "Last updated" line. Leaving out embeds and
      // attachments keeps the current image or embed as it is, with no re-upload.
      await editChannelMessage(entry.channelId, entry.messageId, { content: leaderboardUpdatedLine(now) });
      updateLeaderboardChannelState(entry.guildId, entry.circleId, { lastUpdatedAt: now });
      return;
    }

    await editLeaderboardMessage(entry, pkg, now);
    updateLeaderboardChannelState(entry.guildId, entry.circleId, {
      lastUpdatedAt: now,
      lastEmbedHash: pkg.contentHash,
      lastCircleUpdatedAt: circleLastUpdated,
    });
  } catch (err) {
    const message = String(err?.message || err);
    // 10008 Unknown Message / 10003 Unknown Channel: the board was deleted, so stop retrying it every tick.
    if (/"code":\s*1000[38]\b/.test(message) || message.includes('Unknown Message') || message.includes('Unknown Channel')) {
      console.warn(`Leaderboard message or channel missing for guild ${entry.guildId} club ${entry.circleId}, removing channel.`);
      removeLeaderboardChannel(entry.guildId, entry.circleId);
      return;
    }
    if (unchanged) {
      // The board is still correct; try the timestamp again next time instead of every tick.
      updateLeaderboardChannelState(entry.guildId, entry.circleId, { lastUpdatedAt: now });
    }
    console.error(
      `Failed to update leaderboard guild ${entry.guildId} circle ${entry.circleId} message ${entry.messageId}:`,
      message,
    );
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runLeaderboardTick() {
  if (tickInFlight) {
    const stuckMs = Date.now() - tickStartedAt;
    if (stuckMs < TICK_STUCK_MS) return;
    // Every request has a timeout, so this should not happen; recover instead of freezing all boards.
    console.warn(`Leaderboard tick has been running for ${Math.round(stuckMs / 60000)} min; starting a new one.`);
  }
  tickInFlight = true;
  const startedAt = Date.now();
  tickStartedAt = startedAt;

  try {
    const channels = getAllLeaderboardChannels();
    if (!channels.length) return;

    const now = Date.now();
    const channelPairs = channels.map((entry) => ({
      guildId: String(entry.guildId),
      circleId: String(entry.circleId),
      cacheKey: leaderboardCacheKey(entry.guildId, entry.circleId),
      entry,
    }));
    const uniquePairs = [...new Map(channelPairs.map((pair) => [pair.cacheKey, pair])).values()];
    const packagesByCircle = new Map();

    const toFetch = [];
    for (const pair of uniquePairs) {
      const state = packageState(pair, now);
      if (state === 'fresh') packagesByCircle.set(pair.cacheKey, circleCache.get(pair.cacheKey));
      else if (state === 'fetch') toFetch.push(pair);
    }
    toFetch.sort(fetchOrder);
    const thisTick = toFetch.slice(0, FETCHES_PER_TICK);
    if (toFetch.length > thisTick.length) {
      console.log(`[leaderboard] fetching ${thisTick.length} of ${toFetch.length} stale club(s) this tick; the rest follow.`);
    }

    await Promise.all(
      thisTick.map(async ({ guildId, circleId, cacheKey }) => {
        try {
          const pkg = await fetchLeaderboardPackage(circleId, guildId);
          packagesByCircle.set(cacheKey, pkg);
        } catch (err) {
          if (!err.backoff) console.error(`Leaderboard fetch failed for circle ${circleId}:`, err.message);
        }
      }),
    );

    const due = collectDueChannels(channels, now, packagesByCircle);
    for (let i = 0; i < due.length; i += 1) {
      const entry = due[i];
      const pkg = packagesByCircle.get(leaderboardCacheKey(entry.guildId, entry.circleId));
      if (!pkg) continue;

      if (i > 0) {
        await sleep(staggerDelayMs(entry, i));
      }
      await processDueChannel(entry, pkg, Date.now());
    }
  } finally {
    if (tickStartedAt === startedAt) tickInFlight = false;
  }
}

export function startLeaderboardCron() {
  if (!getUmaApiKey()) {
    console.warn('Leaderboard auto-update disabled: UMA_API_KEY is not set.');
    return;
  }

  console.log(
    'Leaderboard cron started (tick every 60s, premium top-100: 5m, standard top-100: 30m, ranks 101-10000: hourly, each club at its own minute, others: hourly when uma.moe data changes).',
  );
  setInterval(() => {
    runLeaderboardTick().catch((err) => console.error('Leaderboard cron tick failed:', err));
  }, TICK_MS);

  setTimeout(() => {
    runLeaderboardTick().catch((err) => console.error('Leaderboard cron initial tick failed:', err));
  }, 15_000);
}
