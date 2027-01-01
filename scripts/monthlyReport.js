// End-of-month club report (premium) and a one-line teaser for free servers.
//
// Posted on the 1st between 18:00 and 22:00 UTC+7 (11:00-15:00 UTC). That's inside the in-game
// fan tally window, when uma.moe no longer accepts new data, so the month's numbers are final.
// The club month itself resets at 00:00 JST on the 2nd, so on the 1st uma.moe still serves the
// month that just ended.
import fs from 'fs';
import path from 'path';
import { Resvg } from '@resvg/resvg-js';
import { DATA_DIR } from './dataDir.js';
import { getEffectiveJstPeriod, getCurrentJstDayIndex } from './dashboardPerformance.js';
import {
  compact,
  halfwidthSymbols,
  nameSegments,
  normalizeNameTag,
  premiumImageFontOptions,
  readableTagColor,
  short,
} from './leaderboardImage.js';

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

// ── Store: what was sent ──────────────────────────────────────────────────────

function loadStore() {
  try {
    if (!fs.existsSync(REPORTS_PATH)) return { sent: {} };
    const data = JSON.parse(fs.readFileSync(REPORTS_PATH, 'utf8'));
    return { sent: data?.sent || {} };
  } catch {
    return { sent: {} };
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
 * @param {(m: object) => { monthlyGain: number, averageDays: number, dailyFans: number[] }} input.stats
 * @param {number|null} input.dailyTarget per member per day
 * @param {string|null} input.nameTag the server's club tag, colored inside names like on the board
 * @param {string|null} input.tagColor
 */
export function buildMonthlyReport({ circle = {}, members = [], stats, dailyTarget = null, nameTag = null, tagColor = null, now = new Date() }) {
  const days = Math.max(1, Number(getCurrentJstDayIndex(now)) || 1);
  const quota = dailyTarget != null ? dailyTarget * days : null;

  const rows = members.map((m) => {
    const s = stats(m);
    const series = Array.isArray(s.dailyFans) ? s.dailyFans : [];
    const last = series.length ? series[series.length - 1] : 0;
    const weekAgo = series.length ? series[Math.max(0, series.length - 8)] : 0;
    return {
      name: m.trainer_name || 'Unknown',
      fans: s.monthlyGain,
      average: s.averageDays ? Math.round(s.monthlyGain / s.averageDays) : 0,
      // Over (+) or under (-) the month's target.
      delta: quota != null ? Math.round(s.monthlyGain - quota) : null,
      lastWeek: Math.max(0, last - weekAgo),
    };
  })
    .sort((a, b) => b.fans - a.fans)
    .map((row, i) => ({ ...row, rank: i + 1 }));

  const finalRank = circle.live_rank ?? circle.monthly_rank ?? null;
  return {
    clubName: circle.name || 'Club',
    finalRank,
    lastMonthRank: circle.last_month_rank ?? null,
    memberCount: rows.length,
    totalFans: rows.reduce((sum, r) => sum + Math.max(0, r.fans), 0),
    quota,
    hitQuota: quota != null ? rows.filter((r) => r.delta >= 0).length : null,
    rows,
    top: rows.slice(0, 3),
    strongestWeek: [...rows].sort((a, b) => b.lastWeek - a.lastWeek).slice(0, 3).filter((r) => r.lastWeek > 0),
    nameTag,
    tagColor,
  };
}

// ── Rendering ─────────────────────────────────────────────────────────────────

const C = {
  bg: '#11131a',
  card: '#1a1e28',
  rowAlt: '#1f2430',
  headRow: '#262b37',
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
  const chars = [...halfwidthSymbols(text || '')];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

function commas(n) {
  return Math.trunc(Number(n) || 0).toLocaleString('en-US');
}

// Wide like the leaderboard image: Discord shrinks a tall picture until its text can't be read.
const W = 1600;
const PAD = 36;
const GAP = 24;
const MEDALS = [C.gold, C.silver, C.bronze];
const TABLE_TITLE_H = 64;
const TABLE_HEAD_H = 42;
const ROW_H = 50;
const COL_W = (W - PAD * 2 - GAP) / 2;
// Offsets inside one table column. Numbers are right-aligned, so theirs are right edges.
const COL = { rank: 24, name: 76, fans: 454, average: 586, delta: COL_W - 24 };

function text(x, y, value, { fill = C.text, size = 26, bold = false, anchor = 'start' } = {}) {
  return `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}"${bold ? ' font-weight="700"' : ''} text-anchor="${anchor}">${value}</text>`;
}

/** A trainer's name cut to `room` px, with the server's club tag in its color. */
function nameSvg(row, x, y, room, { size = 26, bold = false, fill = C.text, tag, tagFill }) {
  const label = nameSegments(row.name, tag, room, { size, bold })
    .map((seg) => (seg.tag ? `<tspan fill="${tagFill}" font-weight="700">${esc(seg.text)}</tspan>` : esc(seg.text)))
    .join('');
  return text(x, y, label, { size, bold, fill });
}

/** Height of the leaderboard card for a club of `count` members. */
function leaderboardCardHeight(count) {
  return TABLE_TITLE_H + TABLE_HEAD_H + Math.ceil(count / 2) * ROW_H + 12;
}

/** The whole club in one card: a title, then two halves that share the header band and stripes. */
function leaderboardCardSvg(rows, top, options) {
  const perColumn = Math.ceil(rows.length / 2);
  const width = W - PAD * 2;
  const headTop = top + TABLE_TITLE_H;
  const rowsTop = headTop + TABLE_HEAD_H;
  const parts = [
    `<rect x="${PAD}" y="${top}" width="${width}" height="${leaderboardCardHeight(rows.length)}" rx="12" fill="${C.card}"/>`,
    text(PAD + 24, top + 42, 'Leaderboard at tally', { size: 25, bold: true }),
    `<rect x="${PAD}" y="${headTop}" width="${width}" height="${TABLE_HEAD_H}" fill="${C.headRow}"/>`,
  ];
  for (let i = 1; i < perColumn; i += 2) {
    parts.push(`<rect x="${PAD}" y="${rowsTop + i * ROW_H}" width="${width}" height="${ROW_H}" fill="${C.rowAlt}"/>`);
  }
  parts.push(tableColumnSvg(rows.slice(0, perColumn), PAD, headTop, options));
  if (rows.length > perColumn) parts.push(tableColumnSvg(rows.slice(perColumn), PAD + COL_W + GAP, headTop, options));
  return parts.join('');
}

function tableColumnSvg(rows, left, top, { showDelta, tag, tagFill }) {
  const parts = [];
  const right = { ...COL, ...(showDelta ? {} : { fans: COL.average, average: COL.delta }) };
  const head = (x, label, anchor) => text(left + x, top + 28, label, { fill: C.muted, size: 20, bold: true, anchor });
  parts.push(head(right.rank, '#'), head(right.name, 'Trainer'), head(right.fans, 'Fans', 'end'), head(right.average, 'Average', 'end'));
  if (showDelta) parts.push(head(right.delta, 'Delta', 'end'));

  rows.forEach((row, i) => {
    const rowTop = top + TABLE_HEAD_H + i * ROW_H;
    const y = rowTop + ROW_H / 2 + 9;
    const podium = row.rank <= 3;
    const color = MEDALS[row.rank - 1] || C.text;
    parts.push(text(left + right.rank, y, row.rank, { fill: color, size: 27, bold: true }));
    parts.push(nameSvg(row, left + right.name, y, right.fans - right.name - 124, { size: 27, bold: podium, fill: color, tag, tagFill }));
    parts.push(text(left + right.fans, y, short(row.fans), { size: 27, bold: true, anchor: 'end' }));
    parts.push(text(left + right.average, y, short(row.average), { fill: C.muted, size: 26, anchor: 'end' }));
    if (showDelta) {
      const over = row.delta >= 0;
      parts.push(text(left + right.delta, y, `${over ? '+' : ''}${short(row.delta)}`, { fill: over ? C.up : C.down, size: 26, bold: true, anchor: 'end' }));
    }
  });
  return parts.join('');
}

export function buildMonthlyReportSvg(report, periodLabel) {
  const parts = [];
  const tag = normalizeNameTag(report.nameTag);
  const tagFill = readableTagColor(report.tagColor);

  // Header
  parts.push(`<rect x="0" y="0" width="${W}" height="6" fill="${C.accent}"/>`);
  parts.push(`<text x="${PAD}" y="52" fill="${C.accent}" font-size="22" font-weight="700" letter-spacing="2">${esc(periodLabel.toUpperCase())} CLUB REPORT</text>`);
  parts.push(text(PAD, 112, esc(clip(report.clubName, 34)), { size: 54, bold: true }));
  let y = 140;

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

  const tileW = (W - PAD * 2 - GAP * 2) / 3;
  tiles.forEach((tile, i) => {
    const x = PAD + i * (tileW + GAP);
    parts.push(`<rect x="${x}" y="${y}" width="${tileW}" height="142" rx="12" fill="${C.card}"/>`);
    parts.push(text(x + 24, y + 38, esc(tile.label), { fill: C.muted, size: 22 }));
    parts.push(text(x + 24, y + 88, esc(tile.value), { size: 46, bold: true }));
    if (tile.sub) parts.push(text(x + 24, y + 122, esc(tile.sub), { fill: tile.subColor, size: 21 }));
  });
  y += 142 + GAP;

  // Top contributors + strongest last week
  const cardRows = Math.max(1, report.top.length, report.strongestWeek.length);
  const cardH = 66 + cardRows * 42;
  const listCard = (x, title, items, { color, value }) => {
    parts.push(`<rect x="${x}" y="${y}" width="${COL_W}" height="${cardH}" rx="12" fill="${C.card}"/>`);
    parts.push(text(x + 24, y + 42, title, { size: 25, bold: true }));
    if (!items.length) parts.push(text(x + 24, y + 86, 'Nothing to show', { fill: C.faint, size: 24 }));
    items.forEach((row, i) => {
      const ry = y + 86 + i * 42;
      parts.push(text(x + 24, ry, i + 1, { fill: color(i), bold: true }));
      parts.push(nameSvg(row, x + 64, ry, COL_W - 64 - 200, { tag, tagFill }));
      parts.push(value(row, x + COL_W - 24, ry));
    });
  };
  listCard(PAD, 'Top contributors', report.top, {
    color: (i) => MEDALS[i],
    value: (row, x, ry) => text(x, ry, compact(row.fans), { anchor: 'end' }),
  });
  listCard(PAD + COL_W + GAP, 'Strongest last 7 days', report.strongestWeek, {
    color: () => C.muted,
    value: (row, x, ry) => text(x, ry, `+${compact(row.lastWeek)}`, { fill: C.up, anchor: 'end' }),
  });
  y += cardH + GAP;

  // Full club leaderboard
  if (report.rows.length) {
    parts.push(leaderboardCardSvg(report.rows, y, { showDelta: report.quota != null, tag, tagFill }));
    y += leaderboardCardHeight(report.rows.length);
  }

  parts.push(text(PAD, y + 36, 'Final numbers from uma.moe after the monthly tally', { fill: C.muted, size: 20 }));
  parts.push(text(W - PAD, y + 36, 'Tazuna Premium', { fill: C.muted, size: 20, anchor: 'end' }));
  const height = y + 56;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="Rubik, 'Noto Sans CJK JP', sans-serif"><rect width="${W}" height="${height}" fill="${C.bg}"/>${parts.join('')}</svg>`;
}

export function renderMonthlyReportPng(report, periodLabel, { scale = 2 } = {}) {
  const resvg = new Resvg(buildMonthlyReportSvg(report, periodLabel), {
    fitTo: { mode: 'zoom', value: scale },
    font: premiumImageFontOptions(),
  });
  return resvg.render().asPng();
}

export function teaserMessage(report, periodLabel) {
  const rank = report.finalRank != null ? ` at **#${commas(report.finalRank)}**` : '';
  return `📊 **${report.clubName}** finished ${periodLabel}${rank}. Premium servers get the full monthly report: top contributors, the strongest last week and the full club leaderboard. See \`/premium\`.`;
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
  // Pay premium clubs first so their reports can say what was paid.
  if (deps.runPayouts) {
    try {
      await deps.runPayouts(now);
    } catch (err) {
      console.warn('Monthly report: club payouts failed:', err.message);
    }
  }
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

    const report = buildMonthlyReport({ ...club, now });
    try {
      if (premium) {
        const buffer = renderMonthlyReportPng(report, period.label);
        const payoutLine = deps.payoutLine?.(circleId, period.key) || '';
        await sendMessage(board.channelId, {
          content: `📊 **${period.label} report** for **${report.clubName}**${payoutLine ? `\n${payoutLine}` : ''}`,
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
