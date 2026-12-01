// End-of-month club report (premium) and a one-line teaser for free servers.
//
// Posted on the 1st between 18:00 and 22:00 UTC+7 (11:00-15:00 UTC). That's inside the in-game
// fan tally window, when uma.moe no longer accepts new data, so the month's numbers are final.
// The club month itself resets at 00:00 JST on the 2nd, so on the 1st uma.moe still serves the
// month that just ended.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Resvg } from '@resvg/resvg-js';
import { DATA_DIR } from './dataDir.js';
import { getEffectiveJstPeriod, getCurrentJstDayIndex } from './dashboardPerformance.js';
import { compact } from './leaderboardImage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONT_REGULAR_PATH = path.resolve(__dirname, '../assets/font/Rubik-Regular.ttf');
const FONT_BOLD_PATH = path.resolve(__dirname, '../assets/font/Rubik-Bold.ttf');
const CJK_FONT_DIRS = ['/usr/share/fonts/opentype/noto', '/usr/share/fonts/truetype/noto', '/usr/share/fonts/noto-cjk']
  .filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });

const REPORTS_PATH = path.join(DATA_DIR, 'monthly-reports.json');
export const REPORT_FILENAME = 'monthly-report.png';

/** UTC hours on the 1st (JST date) when reports may go out: 18:00-21:59 UTC+7. */
export const REPORT_WINDOW_UTC_HOURS = [11, 12, 13, 14];
const TICK_MS = 5 * 60 * 1000;
const POST_STAGGER_MS = 3000;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function jstDay(now) {
  return Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', day: 'numeric' }).format(now));
}

/** True during the posting window on the 1st. */
export function isReportWindow(now = new Date()) {
  return jstDay(now) === 1 && REPORT_WINDOW_UTC_HOURS.includes(now.getUTCHours());
}

/** "2026-11" and "November 2026" for the club month that is ending. */
export function reportPeriod(now = new Date()) {
  const { year, month } = getEffectiveJstPeriod(now);
  return { key: `${year}-${String(month + 1).padStart(2, '0')}`, label: `${MONTHS[month]} ${year}` };
}

// ── Store: what was sent, and each club's roster for next month's joined/left ─

function loadStore() {
  try {
    if (!fs.existsSync(REPORTS_PATH)) return { sent: {}, rosters: {} };
    const data = JSON.parse(fs.readFileSync(REPORTS_PATH, 'utf8'));
    return { sent: data?.sent || {}, rosters: data?.rosters || {} };
  } catch {
    return { sent: {}, rosters: {} };
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(REPORTS_PATH), { recursive: true });
  fs.writeFileSync(REPORTS_PATH, JSON.stringify(store, null, 2));
}

const sentKey = (guildId, circleId, periodKey) => `${guildId}:${circleId}:${periodKey}`;

// ── Report data ───────────────────────────────────────────────────────────────

/**
 * @param {object} input
 * @param {object} input.circle uma.moe circle
 * @param {object[]} input.members active members
 * @param {(m: object) => { monthlyGain: number, dailyFans: number[] }} input.stats
 * @param {number|null} input.dailyTarget per member per day
 * @param {Record<string,string>|null} input.previousRoster viewerId -> name from last month's report
 */
export function buildMonthlyReport({ circle = {}, members = [], stats, dailyTarget = null, previousRoster = null, now = new Date() }) {
  const days = Math.max(1, Number(getCurrentJstDayIndex(now)) || 1);
  const quota = dailyTarget != null ? dailyTarget * days : null;

  const rows = members.map((m) => {
    const s = stats(m);
    const series = Array.isArray(s.dailyFans) ? s.dailyFans : [];
    const last = series.length ? series[series.length - 1] : 0;
    const weekAgo = series.length ? series[Math.max(0, series.length - 8)] : 0;
    return {
      viewerId: m.viewer_id != null ? String(m.viewer_id) : null,
      name: m.trainer_name || 'Unknown',
      fans: s.monthlyGain,
      lastWeek: Math.max(0, last - weekAgo),
    };
  }).sort((a, b) => b.fans - a.fans);

  const totalFans = rows.reduce((sum, r) => sum + Math.max(0, r.fans), 0);
  const missed = quota != null
    ? rows.filter((r) => r.fans < quota).map((r) => ({ ...r, short: Math.round(quota - r.fans) })).sort((a, b) => b.short - a.short)
    : [];

  const roster = Object.fromEntries(rows.filter((r) => r.viewerId).map((r) => [r.viewerId, r.name]));
  let joined = null;
  let left = null;
  if (previousRoster) {
    joined = rows.filter((r) => r.viewerId && !previousRoster[r.viewerId]).map((r) => r.name);
    left = Object.entries(previousRoster).filter(([id]) => !roster[id]).map(([, name]) => name);
  }

  const finalRank = circle.live_rank ?? circle.monthly_rank ?? null;
  return {
    clubName: circle.name || 'Club',
    finalRank,
    lastMonthRank: circle.last_month_rank ?? null,
    memberCount: rows.length,
    totalFans,
    quota,
    hitQuota: quota != null ? rows.length - missed.length : null,
    top: rows.slice(0, 3),
    strongestWeek: [...rows].sort((a, b) => b.lastWeek - a.lastWeek).slice(0, 3).filter((r) => r.lastWeek > 0),
    missed,
    joined,
    left,
    roster,
  };
}

// ── Rendering ─────────────────────────────────────────────────────────────────

const C = {
  bg: '#11131a',
  card: '#1a1e28',
  text: '#e8eaf0',
  muted: '#8a90a0',
  faint: '#4a5060',
  accent: '#f5b400',
  gold: '#f5c542',
  silver: '#c9d1dc',
  bronze: '#e0915a',
  up: '#4ade80',
  down: '#f87171',
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clip(text, max) {
  const chars = [...String(text || '')];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

function commas(n) {
  return Math.trunc(Number(n) || 0).toLocaleString('en-US');
}

export function buildMonthlyReportSvg(report, periodLabel) {
  const W = 900;
  const PAD = 32;
  const parts = [];
  let y = 0;

  // Header
  parts.push(`<rect x="0" y="0" width="${W}" height="4" fill="${C.accent}"/>`);
  parts.push(`<text x="${PAD}" y="44" fill="${C.accent}" font-size="15" font-weight="700" letter-spacing="1.5">${esc(periodLabel.toUpperCase())} CLUB REPORT</text>`);
  parts.push(`<text x="${PAD}" y="88" fill="${C.text}" font-size="36" font-weight="700">${esc(clip(report.clubName, 34))}</text>`);
  y = 112;

  // Stat tiles
  const tiles = [];
  let rankSub = '';
  let rankColor = C.muted;
  if (report.finalRank != null && report.lastMonthRank != null) {
    const diff = report.lastMonthRank - report.finalRank;
    rankSub = diff === 0 ? 'Same as last month' : `${diff > 0 ? 'Up' : 'Down'} ${commas(Math.abs(diff))} from #${commas(report.lastMonthRank)} last month`;
    rankColor = diff > 0 ? C.up : diff < 0 ? C.down : C.muted;
  }
  tiles.push({ label: 'Final rank', value: report.finalRank != null ? `#${commas(report.finalRank)}` : '—', sub: rankSub, subColor: rankColor });
  tiles.push({ label: 'Club fans this month', value: compact(report.totalFans), sub: `${report.memberCount} members`, subColor: C.muted });
  tiles.push(report.quota != null
    ? { label: 'Hit the target', value: `${report.hitQuota}/${report.memberCount}`, sub: `target ${compact(report.quota)} each`, subColor: C.muted }
    : { label: 'Hit the target', value: '—', sub: 'no target set', subColor: C.faint });

  const tileW = (W - PAD * 2 - 24) / 3;
  tiles.forEach((tile, i) => {
    const x = PAD + i * (tileW + 12);
    parts.push(`<rect x="${x}" y="${y}" width="${tileW}" height="104" rx="12" fill="${C.card}"/>`);
    parts.push(`<text x="${x + 18}" y="${y + 30}" fill="${C.muted}" font-size="14">${esc(tile.label)}</text>`);
    parts.push(`<text x="${x + 18}" y="${y + 68}" fill="${C.text}" font-size="30" font-weight="700">${esc(tile.value)}</text>`);
    if (tile.sub) parts.push(`<text x="${x + 18}" y="${y + 91}" fill="${tile.subColor}" font-size="13">${esc(clip(tile.sub, 40))}</text>`);
  });
  y += 128;

  // Two columns: top contributors + strongest last week
  const colW = (W - PAD * 2 - 12) / 2;
  const listCard = (x, title, items, render) => {
    const h = 56 + Math.max(1, items.length) * 34;
    parts.push(`<rect x="${x}" y="${y}" width="${colW}" height="${h}" rx="12" fill="${C.card}"/>`);
    parts.push(`<text x="${x + 18}" y="${y + 32}" fill="${C.text}" font-size="16" font-weight="700">${esc(title)}</text>`);
    if (!items.length) {
      parts.push(`<text x="${x + 18}" y="${y + 68}" fill="${C.faint}" font-size="14">Nothing to show</text>`);
    }
    items.forEach((item, i) => parts.push(render(item, i, x, y + 66 + i * 34)));
    return h;
  };
  const medal = [C.gold, C.silver, C.bronze];
  const h1 = listCard(PAD, 'Top contributors', report.top, (r, i, x, ry) =>
    `<text x="${x + 18}" y="${ry}" fill="${medal[i]}" font-size="15" font-weight="700">${i + 1}</text>`
    + `<text x="${x + 44}" y="${ry}" fill="${C.text}" font-size="15">${esc(clip(r.name, 20))}</text>`
    + `<text x="${x + colW - 18}" y="${ry}" fill="${C.text}" font-size="15" text-anchor="end">${compact(r.fans)}</text>`);
  const h2 = listCard(PAD + colW + 12, 'Strongest last 7 days', report.strongestWeek, (r, i, x, ry) =>
    `<text x="${x + 18}" y="${ry}" fill="${C.muted}" font-size="15" font-weight="700">${i + 1}</text>`
    + `<text x="${x + 44}" y="${ry}" fill="${C.text}" font-size="15">${esc(clip(r.name, 20))}</text>`
    + `<text x="${x + colW - 18}" y="${ry}" fill="${C.up}" font-size="15" text-anchor="end">+${compact(r.lastWeek)}</text>`);
  y += Math.max(h1, h2) + 16;

  // Missed target
  if (report.quota != null) {
    const shown = report.missed.slice(0, 10);
    const rowsNeeded = Math.ceil(shown.length / 2);
    const h = 56 + Math.max(1, rowsNeeded) * 30 + (report.missed.length > shown.length ? 26 : 0);
    parts.push(`<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${h}" rx="12" fill="${C.card}"/>`);
    parts.push(`<text x="${PAD + 18}" y="${y + 32}" fill="${C.text}" font-size="16" font-weight="700">${esc(`Missed the target (${report.missed.length})`)}</text>`);
    if (!shown.length) {
      parts.push(`<text x="${PAD + 18}" y="${y + 66}" fill="${C.up}" font-size="14">Everyone hit the target. Great month!</text>`);
    }
    const half = (W - PAD * 2 - 36) / 2;
    shown.forEach((r, i) => {
      const cx = PAD + 18 + (i % 2) * (half + 18);
      const ry = y + 64 + Math.floor(i / 2) * 30;
      parts.push(`<text x="${cx}" y="${ry}" fill="${C.text}" font-size="15">${esc(clip(r.name, 20))}</text>`);
      parts.push(`<text x="${cx + half - 12}" y="${ry}" fill="${C.down}" font-size="15" text-anchor="end">-${compact(r.short)}</text>`);
    });
    if (report.missed.length > shown.length) {
      parts.push(`<text x="${PAD + 18}" y="${y + h - 16}" fill="${C.muted}" font-size="13">+${report.missed.length - shown.length} more</text>`);
    }
    y += h + 16;
  }

  // Roster changes
  {
    const h = 96;
    parts.push(`<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${h}" rx="12" fill="${C.card}"/>`);
    parts.push(`<text x="${PAD + 18}" y="${y + 32}" fill="${C.text}" font-size="16" font-weight="700">Roster changes</text>`);
    if (report.joined == null) {
      parts.push(`<text x="${PAD + 18}" y="${y + 66}" fill="${C.faint}" font-size="14">Tracked from next month's report.</text>`);
    } else {
      const list = (names) => (names.length ? clip(names.join(', '), 70) : 'nobody');
      parts.push(`<text x="${PAD + 18}" y="${y + 60}" fill="${C.up}" font-size="14">${esc(`Joined (${report.joined.length}): ${list(report.joined)}`)}</text>`);
      parts.push(`<text x="${PAD + 18}" y="${y + 82}" fill="${C.down}" font-size="14">${esc(`Left (${report.left.length}): ${list(report.left)}`)}</text>`);
    }
    y += h + 16;
  }

  parts.push(`<text x="${PAD}" y="${y + 14}" fill="${C.faint}" font-size="13">Final numbers from uma.moe after the monthly tally</text>`);
  parts.push(`<text x="${W - PAD}" y="${y + 14}" fill="${C.faint}" font-size="13" text-anchor="end">Tazuna Premium</text>`);
  const height = y + 36;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="Rubik, 'Noto Sans CJK JP', sans-serif"><rect width="${W}" height="${height}" fill="${C.bg}"/>${parts.join('')}</svg>`;
}

export function renderMonthlyReportPng(report, periodLabel, { scale = 2 } = {}) {
  const resvg = new Resvg(buildMonthlyReportSvg(report, periodLabel), {
    fitTo: { mode: 'zoom', value: scale },
    font: {
      fontFiles: [FONT_REGULAR_PATH, FONT_BOLD_PATH],
      fontDirs: CJK_FONT_DIRS,
      loadSystemFonts: false,
      defaultFontFamily: 'Rubik',
      sansSerifFamily: 'Rubik',
    },
  });
  return resvg.render().asPng();
}

export function teaserMessage(report, periodLabel) {
  const rank = report.finalRank != null ? ` at **#${commas(report.finalRank)}**` : '';
  return `📊 **${report.clubName}** finished ${periodLabel}${rank}. Premium servers get the full monthly report: top contributors, who missed the target, and roster changes. See \`/premium\`.`;
}

// ── Cron ──────────────────────────────────────────────────────────────────────

/**
 * Send any reports that are due. Safe to call repeatedly: each board gets one message per month.
 * @param {object} deps injected so tests can run without Discord or uma.moe
 */
export async function runMonthlyReportTick(now, deps) {
  if (!isReportWindow(now)) return { sent: 0 };
  const { listBoards, isPremium, loadClub, sendMessage, teaserEnabled = true, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = deps;
  const period = reportPeriod(now);
  const store = loadStore();
  let sent = 0;

  for (const board of listBoards()) {
    const guildId = String(board.guildId);
    const circleId = String(board.circleId);
    const key = sentKey(guildId, circleId, period.key);
    if (store.sent[key]) continue;
    const premium = isPremium(guildId);
    if (!premium && !teaserEnabled) continue;

    let club;
    try {
      club = await loadClub(guildId, circleId);
    } catch (err) {
      console.warn(`Monthly report: could not load club ${circleId}:`, err.message);
      continue; // retried on the next tick inside the window
    }

    // Compare with the roster from an earlier month. Another server may already have
    // reported this club this month, in which case its stored "previous" is the one to use.
    const rosterEntry = store.rosters[circleId];
    const previousRoster = rosterEntry
      ? (rosterEntry.period === period.key ? rosterEntry.previous : rosterEntry.roster) ?? null
      : null;
    const report = buildMonthlyReport({ ...club, previousRoster, now });
    try {
      if (premium) {
        const buffer = renderMonthlyReportPng(report, period.label);
        await sendMessage(board.channelId, {
          content: `📊 **${period.label} report** for **${report.clubName}**`,
          attachments: [{ id: 0, filename: REPORT_FILENAME }],
          files: [{ buffer, filename: REPORT_FILENAME, mime: 'image/png' }],
        });
      } else {
        await sendMessage(board.channelId, { content: teaserMessage(report, period.label) });
      }
    } catch (err) {
      console.warn(`Monthly report: could not post for ${guildId}/${circleId}:`, err.message);
      continue;
    }

    store.sent[key] = new Date().toISOString();
    // Keep the newest roster per club for next month's joined/left, whichever server posted it.
    if (rosterEntry?.period !== period.key) {
      store.rosters[circleId] = { period: period.key, roster: report.roster, previous: rosterEntry?.roster ?? null };
    }
    saveStore(store);
    sent += 1;
    await sleep(POST_STAGGER_MS);
  }
  return { sent };
}

export function startMonthlyReportCron(deps) {
  const tick = () => {
    runMonthlyReportTick(new Date(), deps).catch((err) => console.error('Monthly report tick failed:', err));
  };
  setInterval(tick, TICK_MS);
  setTimeout(tick, 30 * 1000);
  console.log('Monthly club report cron started (1st of the month, 18:00-22:00 UTC+7).');
}
