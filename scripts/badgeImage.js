// Trainer badges as a PNG strip of sewn-on patches, for the Discord /profile.
//
// Same patches as the dashboard's trainer profile (DustBunnyDashboard src/TrainerPatches.tsx):
// round tenure patches with an icon per milestone, shield patches for gold, silver and bronze
// with a count bubble, a rosette per tourney played (gold/silver/bronze for the top 3 teams, teal
// for taking part), and the next tenure patch greyed out at the end.
import { Resvg } from '@resvg/resvg-js';
import { premiumImageFontOptions } from './leaderboardImage.js';

export const BADGE_IMAGE_NAME = 'badges.png';

const PATCH = 64;
const GAP = 10;
const PAD = 8;
const PER_ROW = 6;
const TILTS = [-6, 4, -3, 6, -5, 3, -4, 5];

const TENURE_PALETTES = [
  { edge: '#5fa77c', fabric: '#d8f0df', ink: '#3f8a5f', band: '#4f9a6c' }, // 3M sprout
  { edge: '#5b9fcf', fabric: '#dbeefa', ink: '#3b7fb0', band: '#4a8fc2' }, // 6M flower
  { edge: '#9a7bc8', fabric: '#ece3f8', ink: '#7a5bb0', band: '#8a6bbd' }, // 9M horseshoe
  { edge: '#e07a9a', fabric: '#ffe2ec', ink: '#c95479', band: '#d9668a' }, // 1Y star
  { edge: '#d9a326', fabric: '#fff1c7', ink: '#b07e0c', band: '#c8921a' }, // 2Y+ crown
  { edge: '#3f8f95', fabric: '#d6f0f0', ink: '#2c7076', band: '#378188' },
  { edge: '#c2643d', fabric: '#fbe3d6', ink: '#a24b26', band: '#b5582f' },
];
const LOCKED = { edge: '#c9bcc2', fabric: '#f4eef0', ink: '#b9aab1', band: '#bdb0b6' };
const MEDALS = {
  1: { palette: { edge: '#c9971a', fabric: '#ffe9a8', ink: '#a87908', band: '#bf8c12' }, band: '1st' },
  2: { palette: { edge: '#8e9aa6', fabric: '#eef2f5', ink: '#6f7c88', band: '#808d99' }, band: '2nd' },
  3: { palette: { edge: '#b06b3a', fabric: '#f8dcc6', ink: '#94532a', band: '#a5612f' }, band: '3rd' },
};

const f = (n) => Number(n.toFixed(2));
const TOURNEY_PALETTE = { edge: '#3f8f95', fabric: '#d6f0f0', ink: '#2c7076', band: '#378188' };

/** Scalloped rosette edge around (32, 30). */
export function rosettePath(n = 16, inner = 24, outer = 30.5) {
  const pt = (r, a) => `${f(32 + Math.cos(a) * r)} ${f(30 + Math.sin(a) * r)}`;
  let d = `M${pt(inner, -Math.PI / 2)}`;
  for (let i = 0; i < n; i += 1) {
    const a0 = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const a1 = a0 + (2 * Math.PI) / n;
    d += ` Q${pt(outer, (a0 + a1) / 2)} ${pt(inner, a1)}`;
  }
  return `${d}Z`;
}
const ROSETTE = rosettePath();
const ROSETTE_SHADOW = rosettePath(16, 25.5, 32);

/** Laurel sprigs with the place number (top 3), or a little race flag (took part). */
function tourneyIcon(place, color) {
  if (!place) {
    return `<g fill="${color}"><rect x="25" y="16" width="2.4" height="21" rx="1.2"/>`
      + '<path d="M27.4 17.5h12.6l-3.2 4.6 3.2 4.6H27.4z"/>'
      + '<path d="M30.5 17.5h3.1v3.1h-3.1zM36.7 17.5h3.1M33.6 20.6h3.1v3h-3.1zM30.5 23.6h3.1v3.1h-3.1z" fill="#fff" opacity=".75"/></g>';
  }
  // Four leaves a side on an arc around the number, each tilted along the arc.
  const leaves = [0, 1, 2, 3].map((i) => {
    const deg = 118 + i * 30;
    const r = (deg * Math.PI) / 180;
    const x = 32 + Math.cos(r) * 12.5;
    const y = 27 + Math.sin(r) * 12.5;
    const tilt = deg + 25;
    return `<ellipse cx="${f(x)}" cy="${f(y)}" rx="1.6" ry="3.3" transform="rotate(${f(tilt)} ${f(x)} ${f(y)})"/>`
      + `<ellipse cx="${f(64 - x)}" cy="${f(y)}" rx="1.6" ry="3.3" transform="rotate(${f(-tilt)} ${f(64 - x)} ${f(y)})"/>`;
  }).join('');
  return `<g fill="${color}">${leaves}</g>`
    + `<text x="32" y="33" text-anchor="middle" font-family="Rubik" font-weight="700" font-size="15" fill="${color}">${place}</text>`;
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]));
}

const tenurePalette = (index) => (index < 5 ? TENURE_PALETTES[index] : TENURE_PALETTES[4 + ((index - 4) % 3)]);

function tenureIcon(months, color) {
  if (months === 3) {
    return `<g fill="${color}"><rect x="30.8" y="25" width="2.4" height="13" rx="1.2"/>`
      + '<path d="M32 30c-6.5 0-9.5-4.6-9.5-9 5.5 0 9.5 3.6 9.5 9z"/>'
      + '<path d="M32 27.5c0-5.6 3.4-9.5 9.5-9.5 0 5.6-3.7 9.5-9.5 9.5z"/></g>';
  }
  if (months === 6) {
    const petals = [0, 72, 144, 216, 288].map((deg) => {
      const r = (deg - 90) * Math.PI / 180;
      return `<circle cx="${f(32 + Math.cos(r) * 6.2)}" cy="${f(28 + Math.sin(r) * 6.2)}" r="4.6" fill="${color}"/>`;
    }).join('');
    return `<g>${petals}<circle cx="32" cy="28" r="3.6" fill="#ffd45c" stroke="#fff" stroke-width="1"/></g>`;
  }
  if (months === 9) {
    const nails = [[24.5, 21], [24.5, 26.5], [39.5, 21], [39.5, 26.5]]
      .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="0.9" fill="#fff"/>`).join('');
    return `<g><path d="M24.5 18.5v9.5a7.5 7.5 0 0 0 15 0v-9.5" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round"/>${nails}</g>`;
  }
  if (months === 12) {
    const points = Array.from({ length: 10 }, (_, i) => {
      const r = (i * 36 - 90) * Math.PI / 180;
      const len = i % 2 ? 5 : 11.5;
      return `${f(32 + Math.cos(r) * len)},${f(28.5 + Math.sin(r) * len)}`;
    }).join(' ');
    return `<polygon points="${points}" fill="${color}" stroke="#fff" stroke-width="1" stroke-linejoin="round"/>`;
  }
  return `<g><path d="M20.5 35l1.6-13.5 5.6 6 4.3-9 4.3 9 5.6-6L43.5 35z" fill="${color}" stroke="#fff" stroke-width="1" stroke-linejoin="round"/>`
    + `<circle cx="22.1" cy="21.2" r="1.6" fill="${color}"/><circle cx="32" cy="18.2" r="1.6" fill="${color}"/>`
    + `<circle cx="41.9" cy="21.2" r="1.6" fill="${color}"/></g>`;
}

function trophyIcon(color) {
  return `<g fill="${color}"><path d="M24.5 17h15v6.5a7.5 7.5 0 0 1-15 0z"/>`
    + `<path d="M24.5 19h-3.2a3.8 3.8 0 0 0 4.2 5.8M39.5 19h3.2a3.8 3.8 0 0 1-4.2 5.8" fill="none" stroke="${color}" stroke-width="1.8"/>`
    + '<rect x="30.4" y="30" width="3.2" height="4.5"/><rect x="26" y="34" width="12" height="3.2" rx="1"/>'
    + '<path d="M29.5 20.5l1.6 1.4-.5 2.1 1.4-1 1.4 1-.5-2.1 1.6-1.4h-2l-.5-1.9-.5 1.9z" fill="#fff" opacity=".85"/></g>';
}

const OUTLINES = {
  round: '<circle cx="32" cy="32" r="29"/>',
  shield: '<path d="M32 3.5 56 11v20.5C56 46 45.5 55.5 32 60.5 18.5 55.5 8 46 8 31.5V11z"/>',
  rosette: `<path d="${ROSETTE}"/>`,
};
const STITCHES = {
  round: '<circle cx="32" cy="32" r="24.5"/>',
  shield: '<path d="M32 8.6 51.2 14.6v16.9C51.2 43.4 42.9 51.4 32 55.6 21.1 51.4 12.8 43.4 12.8 31.5V14.6z"/>',
  rosette: '<circle cx="32" cy="30" r="19.5"/>',
};
const SHADOWS = {
  round: '<circle cx="32" cy="32" r="31" fill="#2c2026"/>',
  shield: '<path d="M32 2 58 10v21.5C58 47 47 57 32 62 17 57 6 47 6 31.5V10z" fill="#2c2026"/>',
  rosette: `<path d="${ROSETTE_SHADOW}" fill="#2c2026"/>`,
};
/** The two ribbon tails hanging under a rosette. */
const ROSETTE_TAILS = 'M24 44 17 62.5l4.6-2.2 2.6 4L31 46zM40 44l7 18.5-4.6-2.2-2.6 4L33 46z';

function patchSvg({ shape, palette, icon, band, count = 0, locked = false }) {
  const outline = OUTLINES[shape];
  const stitch = STITCHES[shape];
  const bubble = count > 1
    ? `<g><rect x="42" y="0" width="${count > 9 ? 24 : 21}" height="17" rx="8.5" fill="${palette.band}" stroke="#fff" stroke-width="2"/>`
      + `<text x="${count > 9 ? 54 : 52.5}" y="12.6" text-anchor="middle" font-family="Rubik" font-weight="700" font-size="10" fill="#fff">×${count}</text></g>`
    : '';
  return `<g opacity="${locked ? 0.8 : 1}">`
    + `<g transform="translate(0 2)" opacity=".22">${SHADOWS[shape]}</g>`
    + (shape === 'rosette' ? `<path d="${ROSETTE_TAILS}" fill="${palette.band}" stroke="${palette.edge}" stroke-width="1.2" stroke-linejoin="round"/>` : '')
    + `<g fill="${palette.fabric}" stroke="${palette.edge}" stroke-width="${shape === 'rosette' ? 3.5 : 5}">${outline}</g>`
    + `<g fill="none" stroke="#fff" stroke-opacity=".9" stroke-width="1.3" stroke-dasharray="2.6 2.2" stroke-linecap="round">${stitch}</g>`
    + icon
    + `<path d="M14 41.5h36l-2.5 5 2.5 5H14l2.5-5z" fill="${palette.band}"/>`
    + `<text x="32" y="49.6" text-anchor="middle" font-family="Rubik" font-weight="700" font-size="8.4" fill="#fff" letter-spacing=".4">${escapeXml(band)}</text>`
    + `${bubble}</g>`;
}

/** The patches for a set of badges, in the order the dashboard shows them. */
export function badgePatches(badges) {
  const patches = [];
  (badges?.tenure || []).forEach((badge, index) => {
    const palette = tenurePalette(index);
    patches.push({ shape: 'round', palette, icon: tenureIcon(badge.months, palette.ink), band: badge.short });
  });
  for (const place of [1, 2, 3]) {
    const count = (badges?.medals || []).filter((medal) => medal.place === place).length;
    if (!count) continue;
    const { palette, band } = MEDALS[place];
    patches.push({ shape: 'shield', palette, icon: trophyIcon(palette.ink), band, count });
  }
  for (const badge of badges?.tourneys || []) {
    const palette = badge.place ? MEDALS[badge.place].palette : TOURNEY_PALETTE;
    patches.push({ shape: 'rosette', palette, icon: tourneyIcon(badge.place, palette.ink), band: badge.short || 'CUP' });
  }
  if (badges?.nextTenure && patches.length) {
    patches.push({ shape: 'round', palette: LOCKED, icon: tenureIcon(badges.nextTenure.months, LOCKED.ink), band: badges.nextTenure.short, locked: true });
  }
  return patches;
}

/** SVG of the patch strip (transparent, up to six patches a row), or null with no badges earned. */
export function renderBadgeSvg(badges) {
  const patches = badgePatches(badges);
  if (!patches.length || patches.every((patch) => patch.locked)) return null;
  const cols = Math.min(PER_ROW, patches.length);
  const rows = Math.ceil(patches.length / PER_ROW);
  const width = PAD * 2 + cols * PATCH + (cols - 1) * GAP;
  const height = PAD * 2 + rows * PATCH + (rows - 1) * GAP;
  const body = patches.map((patch, i) => {
    const x = PAD + (i % PER_ROW) * (PATCH + GAP);
    const y = PAD + Math.floor(i / PER_ROW) * (PATCH + GAP);
    return `<g transform="translate(${x} ${y}) rotate(${TILTS[i % TILTS.length]} 32 32)">${patchSvg(patch)}</g>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `${body}</svg>`;
}

/** PNG of the patch strip at 2x for sharp edges in Discord, or null with no badges earned. */
export function renderBadgeImage(badges, { scale = 2 } = {}) {
  const svg = renderBadgeSvg(badges);
  if (!svg) return null;
  const resvg = new Resvg(svg, { fitTo: { mode: 'zoom', value: scale }, font: premiumImageFontOptions() });
  return resvg.render().asPng();
}

const MEDAL_EMOJI = { 1: '🥇', 2: '🥈', 3: '🥉' };

function tenureText(months) {
  if (months >= 12) {
    const years = Math.floor(months / 12);
    const rest = months % 12;
    return `${years} year${years === 1 ? '' : 's'}${rest ? ` ${rest} month${rest === 1 ? '' : 's'}` : ''}`;
  }
  return `${months} month${months === 1 ? '' : 's'}`;
}

/** One or two short lines under the patches (also the text when images can't be shown). */
export function badgeCaption(badges, { medals = true } = {}) {
  const lines = [];
  if (badges?.networkMonths) lines.push(`**${tenureText(badges.networkMonths)}** in this server's clubs`);
  const counts = [1, 2, 3]
    .map((place) => [place, (badges?.medals || []).filter((medal) => medal.place === place).length])
    .filter(([, count]) => count);
  if (medals && counts.length) lines.push(counts.map(([place, count]) => `${MEDAL_EMOJI[place]} ×${count}`).join('  '));
  const tourneys = badges?.tourneys || [];
  if (tourneys.length) {
    const shown = tourneys.slice(0, 4).map((t) => `${t.place ? MEDAL_EMOJI[t.place] : '🏁'} ${t.name}`);
    if (tourneys.length > 4) shown.push(`+${tourneys.length - 4} more`);
    lines.push(shown.join(' · '));
  }
  if (badges?.nextTenure) lines.push(`-# Next badge: ${badges.nextTenure.label} in ${badges.nextTenure.monthsToGo} month${badges.nextTenure.monthsToGo === 1 ? '' : 's'}`);
  return lines.join('\n');
}
