// Premium image leaderboard: a rendered PNG table in place of the text embed.
//
// Columns are deliberately few so the type can be big: rank (+ movement since yesterday),
// trainer, monthly fans, today's gain and pace against the club's per-member daily target.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Resvg } from '@resvg/resvg-js';
import { DATA_DIR } from './dataDir.js';
import { getCurrentJstDayIndex, getEffectiveJstPeriod } from './dashboardPerformance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONT_REGULAR_PATH = path.resolve(__dirname, '../assets/font/Rubik-Regular.ttf');
const FONT_BOLD_PATH = path.resolve(__dirname, '../assets/font/Rubik-Bold.ttf');
// Rubik has no Japanese/Chinese/Korean glyphs. Trainer and club names often do, so we let
// resvg fall back to Noto CJK when the host has it (apt install fonts-noto-cjk). We load the
// sans files by name: given the whole folder, resvg picks Noto Serif CJK for the fallback,
// which looks out of place next to Rubik.
const CJK_FONT_DIRS = ['/usr/share/fonts/opentype/noto', '/usr/share/fonts/truetype/noto', '/usr/share/fonts/noto-cjk']
  .filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
const FALLBACK_FONT_FILES = CJK_FONT_DIRS.flatMap((dir) => {
  try {
    return fs.readdirSync(dir)
      .filter((file) => /^Noto(SansCJK|SansJP|ColorEmoji)/i.test(file))
      // Regular first: resvg's glyph fallback tends to take the first face it finds.
      .sort((a, b) => Number(/bold/i.test(a)) - Number(/bold/i.test(b)))
      .map((file) => path.join(dir, file));
  } catch {
    return [];
  }
});
const HAS_SANS_CJK = FALLBACK_FONT_FILES.some((file) => /Noto(SansCJK|SansJP)/i.test(file));

/** resvg font options shared by the premium images (leaderboard, monthly report). */
export function premiumImageFontOptions() {
  return {
    fontFiles: [FONT_REGULAR_PATH, FONT_BOLD_PATH, ...(HAS_SANS_CJK ? FALLBACK_FONT_FILES : [])],
    // No sans CJK installed: fall back to whatever Noto the host has rather than blank names.
    fontDirs: HAS_SANS_CJK ? [] : CJK_FONT_DIRS,
    loadSystemFonts: false,
    defaultFontFamily: 'Rubik',
    sansSerifFamily: 'Rubik',
  };
}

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

// Discord fits a single image into a small preview box (roughly 550 x 350 on desktop) and only
// shows it full size when clicked. A tall one-column table of 30 rows shrinks to unreadable text
// there, so the board is wide instead: two columns of 15, big type, about 16:10 overall.
const W = 1600;
const PAD = 36;
const GAP = 40;
const HEADER_H = 150;
const TABLE_HEAD_H = 46;
const ROW_H = 54;
const FOOTER_H = 52;
const COL_W = (W - 2 * PAD - GAP) / 2;

// Offsets inside one column (x relative to the column's left edge).
const COL = {
  rank: 20, // left edge of the rank number
  move: 72, // movement arrow
  name: 126,
  fans: 486, // right edge
  today: 610, // right edge
  paceRight: COL_W - 14, // right edge of the pace pill
};
const PACE_W = 104;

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

/** Tighter than compact() for table cells: 52.0M, 975K, 9.6K. Matches the text embed's precision. */
export function short(n) {
  const v = Math.trunc(Number(n) || 0);
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e5) return `${sign}${Math.round(abs / 1e3)}K`;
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

/**
 * In-game names often use full-width symbols (＠ ！ ＃ ～ and full-width letters/digits). Only the
 * CJK fallback font has those glyphs, so they render wide and in a different face. Draw them as
 * their normal ASCII forms instead; real Japanese characters are left alone.
 */
export function halfwidthSymbols(text) {
  return String(text ?? '')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .replace(/[\u301C\uFF5E]/g, '~');
}

function truncate(text, maxWidth) {
  const name = halfwidthSymbols(text).trim() || 'Unknown';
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
 * Turn active members into table rows. `stats(member)` supplies monthly gain, average days and
 * today's gain so this module does not duplicate clubService's fan maths.
 */
export function buildLeaderboardRows(members, { stats, dailyTarget = null, now = new Date() }) {
  const dayIdx = getCurrentJstDayIndex(now);
  const elapsedDays = Math.max(1, Number(dayIdx) || 1);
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
    return `<rect x="${x + 2}" y="${y - 11}" width="12" height="3" rx="1.5" fill="${C.faint}"/>`;
  }
  const up = moved > 0;
  const color = up ? C.up : C.down;
  const tri = up
    ? `M${x} ${y - 5} l8 -11 l8 11 z`
    : `M${x} ${y - 16} l8 11 l8 -11 z`;
  return `<path d="${tri}" fill="${color}"/><text x="${x + 20}" y="${y}" fill="${color}" font-size="22" font-weight="700">${Math.abs(moved)}</text>`;
}

function pacePill(row, right, cy) {
  if (row.onPace == null) return '';
  const h = 34;
  const x = right - PACE_W;
  const fill = row.onPace ? C.onPace : C.behind;
  const textColor = row.onPace ? C.onPaceText : C.behindText;
  // A check mark reads at a glance in the small preview; the deficit is what people look for.
  const label = row.onPace
    ? `<path d="M${x + PACE_W / 2 - 13} ${cy} l9 9 l17 -18" fill="none" stroke="${textColor}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<text x="${x + PACE_W / 2}" y="${cy + 8}" text-anchor="middle" fill="${textColor}" font-size="23" font-weight="700">${esc(`-${short(row.behindBy)}`)}</text>`;
  return `<rect x="${x}" y="${cy - h / 2}" width="${PACE_W}" height="${h}" rx="${h / 2}" fill="${fill}"/>${label}`;
}

function formatJst(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + 9 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} JST`;
}

function tableColumnSvg({ left, top, slots, startIdx, rows, movement, showPace }) {
  const parts = [];
  const height = TABLE_HEAD_H + slots * ROW_H;
  parts.push(`<rect x="${left}" y="${top}" width="${COL_W}" height="${height}" rx="12" fill="${C.panel}"/>`);
  parts.push(`<path d="M${left} ${top + 12} a12 12 0 0 1 12 -12 h${COL_W - 24} a12 12 0 0 1 12 12 v${TABLE_HEAD_H - 12} h${-COL_W} z" fill="${C.headRow}"/>`);
  const hy = top + 31;
  const head = (x, label, anchor = 'start') => `<text x="${left + x}" y="${hy}" fill="${C.muted}" font-size="20" font-weight="700" text-anchor="${anchor}">${label}</text>`;
  parts.push(head(COL.rank, '#'));
  parts.push(head(COL.name, 'Trainer'));
  parts.push(head(COL.fans, 'Fans', 'end'));
  parts.push(head(COL.today, 'Today', 'end'));
  if (showPace) parts.push(head(COL.paceRight - PACE_W / 2, 'Pace', 'middle'));

  for (let i = 0; i < slots; i += 1) {
    const idx = startIdx + i;
    const rowTop = top + TABLE_HEAD_H + i * ROW_H;
    const y = rowTop + ROW_H / 2 + 10; // baseline for ~28px text
    if (i % 2 === 1) parts.push(`<rect x="${left}" y="${rowTop}" width="${COL_W}" height="${ROW_H}" fill="${C.rowAlt}"/>`);
    const row = rows[idx];
    if (!row) {
      parts.push(`<text x="${left + COL.rank}" y="${y}" fill="${C.faint}" font-size="26">${idx + 1}</text>`);
      continue;
    }
    const color = rankColor(row.rank);
    parts.push(`<text x="${left + COL.rank}" y="${y}" fill="${color}" font-size="28" font-weight="700">${row.rank}</text>`);
    parts.push(movementSvg(row.viewerId ? movement.get(row.viewerId) : null, left + COL.move, y));
    parts.push(`<text x="${left + COL.name}" y="${y}" fill="${row.rank <= 3 ? color : C.text}" font-size="28"${row.rank <= 3 ? ' font-weight="700"' : ''}>${esc(truncate(row.name, 16))}</text>`);
    parts.push(`<text x="${left + COL.fans}" y="${y}" fill="${C.text}" font-size="28" font-weight="700" text-anchor="end">${short(row.fans)}</text>`);
    parts.push(`<text x="${left + COL.today}" y="${y}" fill="${row.today > 0 ? C.up : C.faint}" font-size="26" text-anchor="end">${row.today > 0 ? `+${short(row.today)}` : '0'}</text>`);
    if (showPace) parts.push(pacePill(row, left + COL.paceRight, rowTop + ROW_H / 2));
  }
  return parts.join('');
}

/**
 * Build the SVG for a club leaderboard.
 * @param {{ circle: object, rows: object[], movement?: Map<string, number>, dailyTarget?: number|null,
 *   targetLabel?: string|null, now?: Date }} input
 */
export function buildLeaderboardSvg({ circle = {}, rows = [], movement = new Map(), dailyTarget = null, targetLabel = null, now = new Date() }) {
  const showPace = dailyTarget != null;
  const slots = Math.max(CLUB_SIZE, rows.length);
  const perColumn = Math.ceil(slots / 2);
  const tableTop = HEADER_H;
  const height = tableTop + TABLE_HEAD_H + perColumn * ROW_H + FOOTER_H;
  const dayIdx = getCurrentJstDayIndex(now);
  const elapsedDays = Math.max(1, Number(dayIdx) || 1);

  const rank = circle.live_rank ?? circle.monthly_rank;
  const meta = [
    rank != null ? `Rank #${commas(rank)}` : null,
    circle.last_month_rank != null ? `Last month #${commas(circle.last_month_rank)}` : null,
    `${rows.length}/${CLUB_SIZE} active`,
  ].filter(Boolean).join('  ·  ');

  const targetLine = showPace
    ? `Target ${compact(dailyTarget)}/day per member${targetLabel ? ` (${targetLabel})` : ''}  ·  Expected by today ${compact(dailyTarget * elapsedDays)}`
    : 'No fan target set. Admins can set one with /club settings.';

  const parts = [];
  parts.push(`<rect width="${W}" height="${height}" fill="${C.bg}"/>`);
  parts.push(`<rect x="0" y="0" width="${W}" height="6" fill="${C.accent}"/>`);
  parts.push(`<text x="${PAD}" y="80" fill="${C.text}" font-size="54" font-weight="700">${esc(truncate(circle.name || 'Club', 26))}</text>`);
  parts.push(`<text x="${W - PAD}" y="78" fill="${C.text}" font-size="30" font-weight="700" text-anchor="end">${esc(meta)}</text>`);
  parts.push(`<text x="${PAD}" y="126" fill="${showPace ? C.muted : C.faint}" font-size="24">${esc(targetLine)}</text>`);

  for (let c = 0; c < 2; c += 1) {
    parts.push(tableColumnSvg({
      left: PAD + c * (COL_W + GAP),
      top: tableTop,
      slots: perColumn,
      startIdx: c * perColumn,
      rows,
      movement,
      showPace,
    }));
  }

  const updated = formatJst(circle.last_updated);
  const footY = height - 18;
  parts.push(`<text x="${PAD}" y="${footY}" fill="${C.muted}" font-size="20">${esc(updated ? `uma.moe data from ${updated}` : 'uma.moe data')}</text>`);
  parts.push(`<text x="${W - PAD}" y="${footY}" fill="${C.muted}" font-size="20" text-anchor="end">Tazuna Premium</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="Rubik, 'Noto Sans CJK JP', sans-serif">${parts.join('')}</svg>`;
}

export function renderLeaderboardPng(input, { scale = 2 } = {}) {
  const svg = buildLeaderboardSvg(input);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: scale },
    font: premiumImageFontOptions(),
  });
  return resvg.render().asPng();
}
