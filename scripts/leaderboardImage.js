// Premium image leaderboard: a rendered PNG table in place of the text embed.
//
// Columns are deliberately few: rank (+ movement since yesterday), trainer, monthly fans,
// today's gain, daily average and pace against the club's per-member daily target.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Resvg } from '@resvg/resvg-js';
import { DATA_DIR } from './dataDir.js';
import { getCurrentJstDayIndex, getEffectiveJstPeriod, getPeriodElapsedDays } from './dashboardPerformance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONT_REGULAR_PATH = path.resolve(__dirname, '../assets/font/Rubik-Regular.ttf');
const FONT_BOLD_PATH = path.resolve(__dirname, '../assets/font/Rubik-Bold.ttf');
// Rubik has no Japanese/Chinese/Korean glyphs. Trainer and club names often do, so we let
// resvg fall back to Noto CJK when the host has it (apt install fonts-noto-cjk).
const CJK_FONT_DIRS = ['/usr/share/fonts/opentype/noto', '/usr/share/fonts/truetype/noto', '/usr/share/fonts/noto-cjk']
  .filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });

const RANK_HISTORY_PATH = path.join(DATA_DIR, 'leaderboard-rank-history.json');
export const CLUB_SIZE = 30;
export const LEADERBOARD_IMAGE_NAME = 'leaderboard.png';

const C = {
  bg: '#11131a',
  panel: '#181b24',
  rowAlt: '#1c2029',
  headRow: '#262b37',
  text: '#e8eaf0',
  muted: '#8a90a0',
  faint: '#4a5060',
  gold: '#f5c542',
  silver: '#c9d1dc',
  bronze: '#e0915a',
  up: '#4ade80',
  down: '#f87171',
  onPace: '#5ab8ff',
  onPaceText: '#08233a',
  behind: '#e5484d',
  behindText: '#ffffff',
  accent: '#f5b400',
};

const W = 900;
const PAD = 28;
const HEADER_H = 128;
const ROW_H = 40;
const TABLE_HEAD_H = 42;
const FOOTER_H = 40;

const COL = {
  rank: PAD + 16,
  move: PAD + 58,
  name: PAD + 112,
  fans: 520,
  today: 628,
  avg: 740,
  paceCenter: 810,
};

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function compact(n) {
  const v = Math.trunc(Number(n) || 0);
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${abs}`;
}

function commas(n) {
  return Math.trunc(Number(n) || 0).toLocaleString('en-US');
}

/** Rough display width: CJK and other wide characters count double. */
function displayWidth(text) {
  let w = 0;
  for (const ch of text) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return w;
}

function truncate(text, maxWidth) {
  const name = String(text || 'Unknown').trim() || 'Unknown';
  if (displayWidth(name) <= maxWidth) return name;
  let out = '';
  for (const ch of name) {
    if (displayWidth(out + ch) > maxWidth - 1) break;
    out += ch;
  }
  return `${out}…`;
}

// ── Rank movement (compared with yesterday's final order) ─────────────────────

/** "2026-11|30": club month (which runs from the 2nd JST) and today's day slot in it. */
export function clubDayKey(now = new Date()) {
  const { year, month } = getEffectiveJstPeriod(now);
  return `${year}-${String(month + 1).padStart(2, '0')}|${getCurrentJstDayIndex(now)}`;
}

function loadRankHistory() {
  try {
    if (!fs.existsSync(RANK_HISTORY_PATH)) return {};
    return JSON.parse(fs.readFileSync(RANK_HISTORY_PATH, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveRankHistory(store) {
  try {
    fs.mkdirSync(path.dirname(RANK_HISTORY_PATH), { recursive: true });
    fs.writeFileSync(RANK_HISTORY_PATH, JSON.stringify(store));
  } catch (err) {
    console.warn('Could not save leaderboard rank history:', err.message);
  }
}

/**
 * Record today's order for a club and return how many places each trainer moved since the
 * last order we saw on a previous day. Day boundaries follow the club's day slots (JST).
 * @returns {Map<string, number>} viewerId -> places moved up (negative = down)
 */
export function trackRankMovement(circleId, rows, dayKey) {
  const store = loadRankHistory();
  const id = String(circleId);
  const entry = store[id] || { dayKey: null, ranks: {}, prevRanks: {} };
  const dayChanged = entry.dayKey !== dayKey;
  if (dayChanged) {
    // A new day: yesterday's last order becomes the baseline. A new club month starts clean.
    const sameMonth = String(entry.dayKey || '').split('|')[0] === String(dayKey).split('|')[0];
    entry.prevRanks = sameMonth ? entry.ranks || {} : {};
    entry.dayKey = dayKey;
  }
  const ranks = {};
  rows.forEach((row) => {
    if (row.viewerId) ranks[row.viewerId] = row.rank;
  });
  const changed = JSON.stringify(ranks) !== JSON.stringify(entry.ranks);
  entry.ranks = ranks;
  store[id] = entry;
  if (dayChanged || changed) saveRankHistory(store);

  const movement = new Map();
  for (const row of rows) {
    const before = entry.prevRanks?.[row.viewerId];
    if (row.viewerId && typeof before === 'number') movement.set(row.viewerId, before - row.rank);
  }
  return movement;
}

// ── Data ──────────────────────────────────────────────────────────────────────

/**
 * Days of the club month to judge pace by. Measured to when uma.moe captured the members' fans
 * (`dataAsOf`, ms), not to now: fans are snapshots, so counting today as a full day made everyone
 * look a day behind until the next update, then on pace again right after it.
 */
export function paceElapsedDays(now = new Date(), dataAsOf = null) {
  const nowMs = now.getTime();
  const at = Number.isFinite(dataAsOf) ? Math.min(dataAsOf, nowMs) : nowMs;
  return getPeriodElapsedDays(at) ?? 0;
}

/**
 * Turn active members into table rows. `stats(member)` supplies monthly gain, average days and
 * today's gain so this module does not duplicate clubService's fan maths.
 */
export function buildLeaderboardRows(members, { stats, dailyTarget = null, now = new Date(), dataAsOf = null }) {
  const elapsedDays = paceElapsedDays(now, dataAsOf);
  const expected = dailyTarget != null ? dailyTarget * elapsedDays : null;

  return members
    .map((member) => {
      const s = stats(member);
      return {
        viewerId: member.viewer_id != null ? String(member.viewer_id) : null,
        name: member.trainer_name || 'Unknown',
        fans: s.monthlyGain,
        today: s.todayGain,
        avg: s.averageDays ? Math.round(s.monthlyGain / s.averageDays) : 0,
      };
    })
    .sort((a, b) => b.fans - a.fans)
    .map((row, idx) => ({
      ...row,
      rank: idx + 1,
      behindBy: expected != null ? Math.max(0, Math.round(expected - row.fans)) : null,
      onPace: expected != null ? row.fans >= expected : null,
    }));
}

// ── Rendering ─────────────────────────────────────────────────────────────────

function rankColor(rank) {
  if (rank === 1) return C.gold;
  if (rank === 2) return C.silver;
  if (rank === 3) return C.bronze;
  return C.text;
}

function movementSvg(moved, x, y) {
  if (moved == null) return '';
  if (moved === 0) {
    return `<text x="${x}" y="${y}" fill="${C.faint}" font-size="14">-</text>`;
  }
  const up = moved > 0;
  const color = up ? C.up : C.down;
  const tri = up
    ? `M${x} ${y - 4} l5 -7 l5 7 z`
    : `M${x} ${y - 11} l5 7 l5 -7 z`;
  return `<path d="${tri}" fill="${color}"/><text x="${x + 13}" y="${y}" fill="${color}" font-size="14" font-weight="700">${Math.abs(moved)}</text>`;
}

function pacePill(row, cx, cy) {
  if (row.onPace == null) return '';
  const w = 112;
  const h = 24;
  const fill = row.onPace ? C.onPace : C.behind;
  const textColor = row.onPace ? C.onPaceText : C.behindText;
  const label = row.onPace ? 'On pace' : `-${compact(row.behindBy)}`;
  return `<rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="12" fill="${fill}"/>`
    + `<text x="${cx}" y="${cy + 5}" text-anchor="middle" fill="${textColor}" font-size="14" font-weight="700">${esc(label)}</text>`;
}

function formatJst(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + 9 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} JST`;
}

/**
 * Build the SVG for a club leaderboard.
 * @param {{ circle: object, rows: object[], movement?: Map<string, number>, dailyTarget?: number|null,
 *   targetLabel?: string|null, now?: Date }} input
 */
export function buildLeaderboardSvg({ circle = {}, rows = [], movement = new Map(), dailyTarget = null, targetLabel = null, now = new Date(), dataAsOf = null }) {
  const showPace = dailyTarget != null;
  const slots = Math.max(CLUB_SIZE, rows.length);
  const tableTop = HEADER_H;
  const height = tableTop + TABLE_HEAD_H + slots * ROW_H + FOOTER_H + 8;
  const elapsedDays = paceElapsedDays(now, dataAsOf);

  const rank = circle.live_rank ?? circle.monthly_rank;
  const meta = [
    rank != null ? `Rank #${commas(rank)}` : null,
    circle.last_month_rank != null ? `Last month #${commas(circle.last_month_rank)}` : null,
    `${rows.length}/${CLUB_SIZE} active`,
  ].filter(Boolean).join('  ·  ');

  const targetLine = showPace
    ? `Target ${compact(dailyTarget)} fans/day per member${targetLabel ? ` (${targetLabel})` : ''}  ·  Expected by today ${compact(dailyTarget * elapsedDays)}`
    : 'No fan target set. Admins can set one with /club settings.';

  const parts = [];
  parts.push(`<rect width="${W}" height="${height}" fill="${C.bg}"/>`);
  parts.push(`<rect x="0" y="0" width="${W}" height="4" fill="${C.accent}"/>`);
  parts.push(`<text x="${PAD}" y="40" fill="${C.muted}" font-size="15">${esc(meta)}</text>`);
  parts.push(`<text x="${PAD}" y="80" fill="${C.text}" font-size="34" font-weight="700">${esc(truncate(circle.name || 'Club', 40))}</text>`);
  parts.push(`<text x="${PAD}" y="110" fill="${showPace ? C.muted : C.faint}" font-size="14">${esc(targetLine)}</text>`);

  // Table
  parts.push(`<rect x="${PAD - 8}" y="${tableTop}" width="${W - 2 * (PAD - 8)}" height="${TABLE_HEAD_H + slots * ROW_H}" rx="10" fill="${C.panel}"/>`);
  parts.push(`<rect x="${PAD - 8}" y="${tableTop}" width="${W - 2 * (PAD - 8)}" height="${TABLE_HEAD_H}" rx="10" fill="${C.headRow}"/>`);
  parts.push(`<rect x="${PAD - 8}" y="${tableTop + TABLE_HEAD_H - 10}" width="${W - 2 * (PAD - 8)}" height="10" fill="${C.headRow}"/>`);
  const hy = tableTop + 27;
  const head = (x, label, anchor = 'start') => `<text x="${x}" y="${hy}" fill="${C.text}" font-size="14" font-weight="700" text-anchor="${anchor}">${label}</text>`;
  parts.push(head(COL.rank - 8, '#'));
  parts.push(head(COL.name, 'Trainer'));
  parts.push(head(COL.fans, 'Monthly fans', 'end'));
  parts.push(head(COL.today, 'Today', 'end'));
  parts.push(head(COL.avg, 'Daily avg', 'end'));
  if (showPace) parts.push(head(COL.paceCenter, 'Pace', 'middle'));

  for (let i = 0; i < slots; i += 1) {
    const top = tableTop + TABLE_HEAD_H + i * ROW_H;
    const y = top + 26;
    if (i % 2 === 1) parts.push(`<rect x="${PAD - 8}" y="${top}" width="${W - 2 * (PAD - 8)}" height="${ROW_H}" fill="${C.rowAlt}"/>`);
    const row = rows[i];
    if (!row) {
      parts.push(`<text x="${COL.rank - 8}" y="${y}" fill="${C.faint}" font-size="15">${i + 1}</text>`);
      continue;
    }
    const color = rankColor(row.rank);
    parts.push(`<text x="${COL.rank - 8}" y="${y}" fill="${color}" font-size="15" font-weight="700">${row.rank}</text>`);
    parts.push(movementSvg(row.viewerId ? movement.get(row.viewerId) : null, COL.move - 18, y));
    parts.push(`<text x="${COL.name}" y="${y}" fill="${row.rank <= 3 ? color : C.text}" font-size="16">${esc(truncate(row.name, 22))}</text>`);
    parts.push(`<text x="${COL.fans}" y="${y}" fill="${C.text}" font-size="16" text-anchor="end">${commas(row.fans)}</text>`);
    parts.push(`<text x="${COL.today}" y="${y}" fill="${row.today > 0 ? C.up : C.faint}" font-size="15" text-anchor="end">${row.today > 0 ? `+${compact(row.today)}` : '0'}</text>`);
    parts.push(`<text x="${COL.avg}" y="${y}" fill="${C.muted}" font-size="15" text-anchor="end">${compact(row.avg)}</text>`);
    if (showPace) parts.push(pacePill(row, COL.paceCenter, top + ROW_H / 2));
  }

  const updated = formatJst(circle.last_updated);
  const footY = height - 18;
  parts.push(`<text x="${PAD}" y="${footY}" fill="${C.faint}" font-size="13">${esc(updated ? `uma.moe data from ${updated}` : 'uma.moe data')}</text>`);
  parts.push(`<text x="${W - PAD}" y="${footY}" fill="${C.faint}" font-size="13" text-anchor="end">Tazuna Premium</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="Rubik, 'Noto Sans CJK JP', sans-serif">${parts.join('')}</svg>`;
}

export function renderLeaderboardPng(input, { scale = 2 } = {}) {
  const svg = buildLeaderboardSvg(input);
  const resvg = new Resvg(svg, {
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
