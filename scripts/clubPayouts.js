// Monthly GambaCoin payout for clubs on premium servers.
//
// Runs in the same fan tally window as the monthly report (the 1st, 18:00-22:00 UTC+7), when
// uma.moe's numbers for the month are final. Every member of a club registered on a premium
// server, whose Discord wallet is linked to their trainer (/register), gets coins:
//
//   payout = base for the club's final rank  x  how the member did against the club's target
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

/**
 * Coins a member gets for exactly hitting the club's target, by the club's final rank.
 * `maxRank` is inclusive; the last tier covers every other club, and clubs with no rank.
 */
export const PAYOUT_RANK_TIERS = [
  { maxRank: 10, base: 600 },
  { maxRank: 50, base: 450 },
  { maxRank: 100, base: 350 },
  { maxRank: 500, base: 250 },
  { maxRank: 1000, base: 175 },
  { maxRank: Infinity, base: 100 },
];

/** Beating the target pays more, up to this multiple of the base. */
export const MAX_PERFORMANCE_MULTIPLIER = 1.5;

export function payoutBaseForRank(rank) {
  const r = Number(rank);
  const valid = Number.isFinite(r) && r >= 1;
  for (const tier of PAYOUT_RANK_TIERS) {
    if (valid && r <= tier.maxRank) return tier.base;
  }
  return PAYOUT_RANK_TIERS[PAYOUT_RANK_TIERS.length - 1].base;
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
 * base and the top gets up to 1.5x.
 *
 * @param {object} input same shape as monthlyReport's club input
 * @returns {{ rank: number|null, base: number, yardstick: number, basis: 'target'|'median', rows: object[] }}
 */
export function computeClubPayout({ circle = {}, members = [], stats, dailyTarget = null, now = new Date() }) {
  const rank = circle.live_rank ?? circle.monthly_rank ?? null;
  const base = payoutBaseForRank(rank);
  const contributions = members.map((m) => ({
    viewerId: m.viewer_id != null ? String(m.viewer_id) : null,
    name: m.trainer_name || 'Unknown',
    fans: Math.max(0, Number(stats(m)?.monthlyGain) || 0),
  }));

  const days = Math.max(1, Number(getCurrentJstDayIndex(now)) || 1);
  const target = Number(dailyTarget) > 0 ? Number(dailyTarget) * days : 0;
  const basis = target > 0 ? 'target' : 'median';
  const yardstick = target > 0 ? target : median(contributions.filter((c) => c.fans > 0).map((c) => c.fans));

  const rows = contributions
    .filter((c) => c.viewerId && c.fans > 0 && yardstick > 0)
    .map((c) => {
      const multiplier = Math.min(MAX_PERFORMANCE_MULTIPLIER, c.fans / yardstick);
      return { ...c, multiplier, coins: Math.round(base * multiplier) };
    })
    .filter((r) => r.coins > 0)
    .sort((a, b) => b.coins - a.coins || b.fans - a.fans);

  return { rank, base, yardstick, basis, rows };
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
        multiplier: Math.round(row.multiplier * 100) / 100,
        coins: row.coins,
      });
    }

    const payout = {
      paidAt: new Date().toISOString(),
      clubName: club.circle?.name || null,
      rank: result.rank,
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
 */
export async function runClubPayoutTick(now, deps) {
  if (!isReportWindow(now)) return { paid: 0 };
  const { listGuildClubs, isPremium, loadClub } = deps;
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

  let paid = 0;
  for (const [circleId, guildId] of clubs) {
    if (getClubPayout(circleId, period.key)) continue;
    let club;
    try {
      club = await loadClub(guildId, circleId);
    } catch (err) {
      console.warn(`Club payout: could not load club ${circleId}:`, err.message);
      continue;
    }
    if (!club?.members?.length) continue; // empty roster from uma.moe: try again next tick
    const { alreadyPaid, payout } = await payClub(circleId, period.key, club, now);
    if (alreadyPaid) continue;
    paid += 1;
    console.log(`Club payout ${period.key}: ${payout.total} coins to ${payout.paid.length} members of ${circleId} (rank ${payout.rank ?? '?'}).`);
  }
  return { paid };
}

const formatCoins = (n) => Math.trunc(n).toLocaleString('en-US');

/** One or two lines for the monthly report post, or '' when the club has no payout this month. */
export function payoutSummaryLine(payout) {
  if (!payout) return '';
  const lines = [];
  if (payout.paid.length) {
    const rank = payout.rank != null ? `rank #${formatCoins(payout.rank)}` : 'club rank';
    const top = payout.paid.slice(0, 3).map((p) => `${p.name} +${formatCoins(p.coins)}`).join(', ');
    lines.push(
      `🪙 **Club payout:** ${formatCoins(payout.total)} GambaCoins to ${payout.paid.length} member${payout.paid.length === 1 ? '' : 's'} `
      + `(${rank}: ${formatCoins(payout.base)} each for hitting the ${payout.basis === 'target' ? 'target' : 'club median'}, up to ${MAX_PERFORMANCE_MULTIPLIER}× for beating it). Top: ${top}.`,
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
