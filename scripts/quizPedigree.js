// "Whose pedigree is this?" quiz questions: the uma is hidden, players guess her from her
// parents and grandparents.
//
// A pedigree question group in a quiz category looks like:
//   { "promptTemplate": "Whose pedigree is this?", "pedigree": true,
//     "portraits": { "Maruzensky": "1004" },
//     "entries": [["Maruzensky (Nijinsky x Shill) | Sakura Sedan (Sedan x Swanswood Grove)",
//                  ["Sakura Chiyono O", "Nishino Flower", ...]]] }
// The subject is "Sire (sire's sire x sire's dam) | Dam (dam's sire x dam's dam)". It is never
// shown as text in the prompt (the template has no {0}); it is drawn as a family tree image.
// `portraits` maps ancestors who are umas themselves to their GameTora character id, so they
// get their icon instead of a horse, like on GameTora's pedigree chart.
import { Resvg } from '@resvg/resvg-js';
import { premiumImageFontOptions } from './leaderboardImage.js';

export const PEDIGREE_IMAGE_NAME = 'pedigree.png';
const ICON_BASE = 'https://gametora.com/images/umamusume/characters/icons';
const ICON_FETCH_TIMEOUT_MS = 5_000;

const PARENT_RE = /^(.+?)\s*\(\s*(.+?)\s+x\s+(.+?)\s*\)$/i;

function parseParent(text) {
  const match = PARENT_RE.exec(String(text || '').trim());
  if (!match) return null;
  const [, name, sire, dam] = match.map((part) => part.trim());
  if (!name || !sire || !dam) return null;
  return { name, sire: { name: sire }, dam: { name: dam } };
}

/** "Sire (A x B) | Dam (C x D)" → { sire: { name, sire, dam }, dam: { name, sire, dam } }, or null. */
export function parsePedigree(subject) {
  const halves = String(subject || '').split('|');
  if (halves.length !== 2) return null;
  const sire = parseParent(halves[0]);
  const dam = parseParent(halves[1]);
  if (!sire || !dam) return null;
  return { sire, dam };
}

export function formatPedigree(pedigree) {
  const side = (p) => `${p.name} (${p.sire.name} x ${p.dam.name})`;
  return `${side(pedigree.sire)} | ${side(pedigree.dam)}`;
}

export function pedigreeNames(pedigree) {
  if (!pedigree) return [];
  return [pedigree.sire, pedigree.sire.sire, pedigree.sire.dam, pedigree.dam, pedigree.dam.sire, pedigree.dam.dam]
    .map((node) => node.name);
}

/** The family tree as text: used when pictures are off for the quiz or the image can't be drawn. */
export function pedigreeText(pedigree) {
  return [
    `🔵 **Sire:** ${pedigree.sire.name}`,
    `↳ ${pedigree.sire.sire.name} x ${pedigree.sire.dam.name}`,
    `🔴 **Dam:** ${pedigree.dam.name}`,
    `↳ ${pedigree.dam.sire.name} x ${pedigree.dam.dam.name}`,
  ].join('\n');
}

// ── Image ──────────────────────────────────────────────────────────────────────────────

const C = {
  bg: '#141416',
  text: '#f2f2f4',
  muted: '#9a9aa3',
  sire: { line: '#7ab8e0', fill: '#253f55', icon: '#8fcaef' },
  dam: { line: '#e48aa8', fill: '#4f2c3b', icon: '#f2a6bf' },
  hidden: { line: '#b9b9c2', fill: '#2a2a30', icon: '#d8d8de' },
};

const W = 720;
const H = 470;
const R = 34;
const COL = [110, 360, 600];
const ROW_GRAND = [58, 163, 290, 395];
const ROW_PARENT = [110, 342];
const ROW_UMA = 226;

const esc = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

// A plain standing horse, facing right, drawn in a 64×64 box.
const HORSE_PATH = 'M47 12l3-4 1.5 4.5c2.8 1.6 4.6 4.3 5.5 7.3l-4.2 1.7-3.3-2.1-2.7 3.6-1.8 9.8'
  + 'c-.3 1.6-.4 3.2-.4 4.8V52h-3.4l-1-11.6-2.6-2.2H23.4l-2.6 4.4.9 11.4h-3.4l-2-12.4'
  + '-2.4 4.6 1.2 7.8h-3.3l-1.8-9.2 2.8-8.6c-2.6 1-4.9 3.1-6.3 6.3l-1.6-1c1.2-5.6 4.5-9.6 9.6-11.3'
  + 'C15.9 25.1 19 23.2 23 23.2h13.6l5.5-8.4c1.4-1.3 3.1-2.3 4.9-2.8z';

function nameText(x, y, name, { bold = true, size = 15, fill = C.text } = {}) {
  const fitted = String(name).length > 20 ? 13 : size;
  return `<text x="${x}" y="${y}" fill="${fill}" font-size="${fitted}" font-weight="${bold ? 700 : 400}" text-anchor="middle">${esc(name)}</text>`;
}

function nodeSvg(cx, cy, name, palette, icon) {
  const parts = [
    `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${palette.fill}" stroke="${palette.line}" stroke-width="3"/>`,
  ];
  if (icon) {
    const id = `clip-${cx}-${cy}`;
    parts.push(`<clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${R - 2}"/></clipPath>`);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${R - 2}" fill="#e9e9ee"/>`);
    parts.push(`<image href="${icon}" x="${cx - R + 2}" y="${cy - R + 2}" width="${(R - 2) * 2}" height="${(R - 2) * 2}" clip-path="url(#${id})" preserveAspectRatio="xMidYMid slice"/>`);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${palette.line}" stroke-width="3"/>`);
  } else {
    parts.push(`<g transform="translate(${cx - 22} ${cy - 23}) scale(0.69)"><path d="${HORSE_PATH}" fill="${palette.icon}"/></g>`);
  }
  parts.push(nameText(cx, cy + R + 22, name));
  return parts.join('');
}

function hiddenNodeSvg(cx, cy) {
  return [
    `<circle cx="${cx}" cy="${cy}" r="${R + 8}" fill="${C.hidden.fill}" stroke="${C.hidden.line}" stroke-width="3" stroke-dasharray="7 5"/>`,
    `<text x="${cx}" y="${cy + 17}" fill="${C.hidden.icon}" font-size="48" font-weight="700" text-anchor="middle">?</text>`,
    nameText(cx, cy + R + 30, '???', { fill: C.muted }),
  ].join('');
}

// Elbow line from a node's right edge to its two parents, blue to the sire and pink to the dam.
function branchSvg(fromX, fromY, toX, sireY, damY, fromR) {
  const startX = fromX + fromR;
  const midX = Math.round((startX + toX - R) / 2);
  const endX = toX - R;
  return [
    `<path d="M${startX} ${fromY}H${midX}" fill="none" stroke="${C.hidden.line}" stroke-width="2.5"/>`,
    `<path d="M${midX} ${fromY}V${sireY}H${endX}" fill="none" stroke="${C.sire.line}" stroke-width="2.5" stroke-linejoin="round"/>`,
    `<path d="M${midX} ${fromY}V${damY}H${endX}" fill="none" stroke="${C.dam.line}" stroke-width="2.5" stroke-linejoin="round"/>`,
    `<circle cx="${midX}" cy="${fromY}" r="3.5" fill="${C.hidden.line}"/>`,
  ].join('');
}

/** SVG of the family tree. `icons` maps an ancestor's name to an image href (data URI) for its portrait. */
export function buildPedigreeSvg(pedigree, { icons = {} } = {}) {
  const { sire, dam } = pedigree;
  const icon = (name) => icons[name] || null;
  const parts = [
    `<rect width="${W}" height="${H}" rx="18" fill="${C.bg}"/>`,
    branchSvg(COL[0], ROW_UMA, COL[1], ROW_PARENT[0], ROW_PARENT[1], R + 8),
    branchSvg(COL[1], ROW_PARENT[0], COL[2], ROW_GRAND[0], ROW_GRAND[1], R),
    branchSvg(COL[1], ROW_PARENT[1], COL[2], ROW_GRAND[2], ROW_GRAND[3], R),
    hiddenNodeSvg(COL[0], ROW_UMA),
    nodeSvg(COL[1], ROW_PARENT[0], sire.name, C.sire, icon(sire.name)),
    nodeSvg(COL[1], ROW_PARENT[1], dam.name, C.dam, icon(dam.name)),
    nodeSvg(COL[2], ROW_GRAND[0], sire.sire.name, C.sire, icon(sire.sire.name)),
    nodeSvg(COL[2], ROW_GRAND[1], sire.dam.name, C.dam, icon(sire.dam.name)),
    nodeSvg(COL[2], ROW_GRAND[2], dam.sire.name, C.sire, icon(dam.sire.name)),
    nodeSvg(COL[2], ROW_GRAND[3], dam.dam.name, C.dam, icon(dam.dam.name)),
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Rubik, sans-serif">${parts.join('')}</svg>`;
}

export function renderPedigreePng(pedigree, { icons = {}, scale = 2 } = {}) {
  const resvg = new Resvg(buildPedigreeSvg(pedigree, { icons }), {
    fitTo: { mode: 'zoom', value: scale },
    font: premiumImageFontOptions(),
  });
  return resvg.render().asPng();
}

// Portrait icons are small and few (about 25 umas appear as ancestors), so keep them for the
// life of the process. A failed download is not cached, so the next round tries again.
const iconCache = new Map();

async function fetchIconDataUri(charaId) {
  const key = String(charaId);
  if (iconCache.has(key)) return iconCache.get(key);
  const response = await fetch(`${ICON_BASE}/chr_icon_${encodeURIComponent(key)}.png`, {
    signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`icon ${key}: ${response.status}`);
  const uri = `data:image/png;base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
  iconCache.set(key, uri);
  return uri;
}

/** Portrait data URIs for the ancestors listed in `portraits`; any that fail to load are drawn as horses. */
export async function loadPedigreeIcons(pedigree, portraits = {}, { fetchIcon = fetchIconDataUri } = {}) {
  const icons = {};
  const wanted = [...new Set(pedigreeNames(pedigree))].filter((name) => portraits?.[name]);
  await Promise.all(wanted.map(async (name) => {
    try {
      icons[name] = await fetchIcon(portraits[name]);
    } catch (err) {
      console.warn(`[quiz] pedigree portrait for ${name} unavailable: ${err.message}`);
    }
  }));
  return icons;
}

export async function createPedigreeFile(pedigree, portraits = {}, options = {}) {
  const icons = await loadPedigreeIcons(pedigree, portraits, options);
  return { buffer: renderPedigreePng(pedigree, { icons }), filename: PEDIGREE_IMAGE_NAME, mime: 'image/png' };
}
