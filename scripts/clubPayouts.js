// Monthly GambaCoin payout for clubs on premium servers.
//
// Runs in the same fan tally window as the monthly report (the 1st, 18:00-22:00 UTC+7), when
// uma.moe's numbers for the month are final. Every member of a club registered on a premium
// server, whose Discord wallet is linked to their trainer (/register), gets coins:
//
//   payout = base for the club's rank tier (SS, S+, S, A+ ... D, from uma.moe's rank thresholds)
//          x how the member did against the club's target (up to 1.5x)
//          x a bonus for the club's top 10 (+20%) and top 3 (+50%) by fans
//
// Each club is paid once per month, and so is each member, however many premium servers have
// the club registered.
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './dataDir.js';
import { getCurrentJstDayIndex } from './dashboardPerformance.js';
import { isReportWindow, reportPeriod } from './monthlyReport.js';
import {
  creditGambaCoinsBatch,
  mapLinkedWalletsByViewerId,
  withWalletLock,
} from './clubDatabase.js';

const PAYOUTS_PATH = path.join(DATA_DIR, 'club-payouts.json');
const KEEP_PERIODS = 6;

/** Coins a member gets for exactly hitting the club's target, by the club's rank tier. */
export const PAYOUT_TIER_BASES = {
  'SS': 1500,
  'S+': 1250,
  'S': 1000,
  'A+': 850,
  'A': 700,
  'B+': 575,
  'B': 450,
  'C+': 350,
  'C': 275,
  'D+': 200,
  'D': 150,
};
/** Clubs ranked below every tier, or with no rank. */
export const UNRANKED_BASE = 100;

/** Beating the target pays more, up to this multiple of the base. */
export const MAX_PERFORMANCE_MULTIPLIER = 1.5;

/** Extra for the club's best members by monthly fans. The top 3 get this instead of the top 10's. */
export const TOP_10_BONUS = 0.2;
export const TOP_3_BONUS = 0.5;

/**
 * The uma.moe tier ('S+') a club rank falls in, from normalized rank thresholds, or null.
 * @param {{ tier: string, rankingFrom: number|null, rankingTo: number|null }[]} tiers
 */
export function tierForClubRank(rank, tiers = []) {
  const r = Number(rank);
  if (!Number.isFinite(r) || r < 1) return null;
  const hit = tiers.find((t) => (t.rankingFrom == null || r >= t.rankingFrom) && (t.rankingTo == null || r <= t.rankingTo));
  return hit ? hit.tier : null;
}

export function payoutBaseForTier(tier) {
  return PAYOUT_TIER_BASES[String(tier || '').toUpperCase()] ?? UNRANKED_BASE;
}

/** Bonus for a member's place in the club by monthly fans (1 = most fans). */
export function placementBonus(place) {
  if (place >= 1 && place <= 3) return TOP_3_BONUS;
  if (place >= 1 && place <= 10) return TOP_10_BONUS;
  return 0;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * What each member of one club earns. Pure: no wallets, no store.
 * The yardstick is the club's monthly target (daily target x days in the month). A club with no
 * target is measured against its own median member instead, so the middle of the club gets the
 * base and the top gets up to 1.5x before the top 10 / top 3 bonus.
 *
 * @param {object} input same shape as monthlyReport's club input, plus `tiers` (rank thresholds)
 */
export function computeClubPayout({ circle = {}, members = [], stats, dailyTarget = null, tiers = [], now = new Date() }) {
  const rank = circle.live_rank ?? circle.monthly_rank ?? null;
  const tier = tierForClubRank(rank, tiers);
  const base = payoutBaseForTier(tier);
  const contributions = members.map((m) => ({
    viewerId: m.viewer_id != null ? String(m.viewer_id) : null,
    name: m.trainer_name || 'Unknown',
    fans: Math.max(0, Number(stats(m)?.monthlyGain) || 0),
  }))
    .filter((c) => c.fans > 0)
    .sort((a, b) => b.fans - a.fans)
    .map((c, i) => ({ ...c, place: i + 1 }));

  const days = Math.max(1, Number(getCurrentJstDayIndex(now)) || 1);
  const target = Number(dailyTarget) > 0 ? Number(dailyTarget) * days : 0;
  const basis = target > 0 ? 'target' : 'median';
  const yardstick = target > 0 ? target : median(contributions.map((c) => c.fans));

  const rows = contributions
    .filter((c) => c.viewerId && yardstick > 0)
    .map((c) => {
      const multiplier = Math.min(MAX_PERFORMANCE_MULTIPLIER, c.fans / yardstick);
      const bonus = placementBonus(c.place);
      return { ...c, multiplier, bonus, coins: Math.round(base * multiplier * (1 + bonus)) };
    })
    .filter((r) => r.coins > 0);

  return { rank, tier, base, yardstick, basis, rows };
}

// ── Store ─────────────────────────────────────────────────────────────────────

function loadStore() {
  try {
    if (!fs.existsSync(PAYOUTS_PATH)) return { periods: {} };
    const data = JSON.parse(fs.readFileSync(PAYOUTS_PATH, 'utf8'));
    return { periods: data?.periods && typeof data.periods === 'object' ? data.periods : {} };
  } catch {
    return { periods: {} };
  }
}

function saveStore(store) {
  const keys = Object.keys(store.periods).sort();
  for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_PERIODS))) delete store.periods[old];
  fs.mkdirSync(path.dirname(PAYOUTS_PATH), { recursive: true });
  fs.writeFileSync(PAYOUTS_PATH, JSON.stringify(store, null, 2));
}

function periodEntry(store, key) {
  if (!store.periods[key]) store.periods[key] = { clubs: {}, viewers: {}, users: {} };
  const entry = store.periods[key];
  entry.clubs ||= {};
  entry.viewers ||= {};
  entry.users ||= {};
  return entry;
}

/** The stored payout for one club and month, or null. */
export function getClubPayout(circleId, periodKey) {
  return loadStore().periods[periodKey]?.clubs?.[String(circleId)] ?? null;
}

/**
 * Pay one club for one month, at most once, and each member at most once across all clubs.
 * The store is written before the wallets, with nothing async in between, so a crash can't pay twice.
 */
export function payClub(circleId, periodKey, club, now = new Date()) {
  return withWalletLock(() => {
    const store = loadStore();
    const entry = periodEntry(store, periodKey);
    const id = String(circleId);
    if (entry.clubs[id]) return { alreadyPaid: true, payout: entry.clubs[id] };

    const result = computeClubPayout({ ...club, now });
    const wallets = mapLinkedWalletsByViewerId();
    const paid = [];
    let unlinked = 0;
    let alreadyPaidElsewhere = 0;
    for (const row of result.rows) {
      const wallet = wallets.get(row.viewerId);
      if (!wallet) { unlinked += 1; continue; }
      if (entry.viewers[row.viewerId] || entry.users[wallet.discordUserId]) { alreadyPaidElsewhere += 1; continue; }
      paid.push({
        viewerId: row.viewerId,
        discordUserId: wallet.discordUserId,
        name: row.name,
        fans: row.fans,
        place: row.place,
        multiplier: Math.round(row.multiplier * 100) / 100,
        bonus: row.bonus,
        coins: row.coins,
      });
    }

    const payout = {
      paidAt: new Date().toISOString(),
      clubName: club.circle?.name || null,
      rank: result.rank,
      tier: result.tier,
      base: result.base,
      basis: result.basis,
      yardstick: Math.round(result.yardstick),
      total: paid.reduce((sum, p) => sum + p.coins, 0),
      paid,
      unlinked,
      alreadyPaidElsewhere,
    };
    entry.clubs[id] = payout;
    for (const p of paid) {
      entry.viewers[p.viewerId] = id;
      entry.users[p.discordUserId] = id;
    }
    saveStore(store);
    paid.sort((a, b) => b.coins - a.coins || a.place - b.place);
    creditGambaCoinsBatch(paid.map((p) => ({ discordUserId: p.discordUserId, amount: p.coins })));
    return { alreadyPaid: false, payout };
  });
}

// ── Cron ──────────────────────────────────────────────────────────────────────

/**
 * Pay every club registered on a premium server that hasn't been paid this month.
 * Safe to call repeatedly; a club whose data can't be loaded is retried on the next tick.
 * @param {object} deps
 * @param {() => { guildId: string, clubs: { circleId: string }[] }[]} deps.listGuildClubs
 * @param {(guildId: string) => boolean} deps.isPremium
 * @param {(guildId: string, circleId: string) => Promise<object>} deps.loadClub
 * @param {() => Promise<object[]>} deps.getTiers uma.moe rank thresholds (normalized)
 */
export async function runClubPayoutTick(now, deps) {
  if (!isReportWindow(now)) return { paid: 0 };
  const { listGuildClubs, isPremium, loadClub, getTiers } = deps;
  const period = reportPeriod(now);

  // One entry per club: the first premium server that has it decides whose target settings apply.
  const clubs = new Map();
  for (const { guildId, clubs: list } of listGuildClubs()) {
    if (!isPremium(String(guildId))) continue;
    for (const club of list || []) {
      const circleId = String(club.circleId);
      if (!clubs.has(circleId)) clubs.set(circleId, String(guildId));
    }
  }

  const unpaid = [...clubs].filter(([circleId]) => !getClubPayout(circleId, period.key));
  if (!unpaid.length) return { paid: 0 };

  // A club's tier comes from uma.moe's rank thresholds. Without them every club would get the
  // unranked base, so wait for the next tick instead.
  let tiers;
  try {
    tiers = await getTiers();
  } catch (err) {
    console.warn('Club payout: rank thresholds unavailable, retrying next tick:', err.message);
    return { paid: 0 };
  }
  if (!tiers?.length) return { paid: 0 };

  let paid = 0;
  for (const [circleId, guildId] of unpaid) {
    if (getClubPayout(circleId, period.key)) continue;
    let club;
    try {
      club = await loadClub(guildId, circleId);
    } catch (err) {
      console.warn(`Club payout: could not load club ${circleId}:`, err.message);
      continue;
    }
    if (!club?.members?.length) continue; // empty roster from uma.moe: try again next tick
    const { alreadyPaid, payout } = await payClub(circleId, period.key, { ...club, tiers }, now);
    if (alreadyPaid) continue;
    paid += 1;
    console.log(`Club payout ${period.key}: ${payout.total} coins to ${payout.paid.length} members of ${circleId} (rank ${payout.rank ?? '?'}, ${payout.tier ?? 'unranked'}).`);
  }
  return { paid };
}

const formatCoins = (n) => Math.trunc(n).toLocaleString('en-US');

/** One or two lines for the monthly report post, or '' when the club has no payout this month. */
export function payoutSummaryLine(payout) {
  if (!payout) return '';
  const lines = [];
  if (payout.paid.length) {
    const tier = payout.tier ? `${payout.tier} rank` : 'Unranked';
    const top = payout.paid.slice(0, 3).map((p) => `${p.name} +${formatCoins(p.coins)}`).join(', ');
    const yardstick = payout.basis === 'target' ? 'target' : 'club median';
    lines.push(
      `🪙 **Club payout:** ${formatCoins(payout.total)} GambaCoins to ${payout.paid.length} member${payout.paid.length === 1 ? '' : 's'}. `
      + `${tier}: ${formatCoins(payout.base)} each for hitting the ${yardstick}, up to ${MAX_PERFORMANCE_MULTIPLIER}× for beating it, `
      + `+${Math.round(TOP_10_BONUS * 100)}% for the top 10 and +${Math.round(TOP_3_BONUS * 100)}% for the top 3. Top: ${top}.`,
    );
  }
  if (payout.unlinked > 0) {
    lines.push(`-# ${payout.unlinked} member${payout.unlinked === 1 ? ' isn\'t' : 's aren\'t'} linked yet. Use \`/register\` to get next month's payout.`);
  }
  return lines.join('\n');
}

/** For the monthly report: the summary line for one club this month. */
export function payoutLineFor(circleId, periodKey) {
  return payoutSummaryLine(getClubPayout(circleId, periodKey));
}
