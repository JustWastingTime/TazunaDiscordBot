// League of Heroes (/loh): lookups and the embed. Data lives in
// assets/leagueofheroes.json (one row per LoH, same course for every race).

import { buildStaminaField, courseFromRawMap } from './staminaEstimate.js';

const LOH_COLOR = 0xd4a017;

function toUnixAtNoonUtc(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate ?? '').trim());
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** Short course label, e.g. "Tokyo 2400m Turf". */
export function lohCourseLabel(loh) {
  const t = loh?.track ?? {};
  return [t.racetrack, t.distance_meters, t.terrain].filter(Boolean).join(' ');
}

/** Rows sorted by number, skipping anything without one. */
export function sortedLohs(list) {
  return (Array.isArray(list) ? list : [])
    .filter((loh) => loh && Number.isFinite(Number(loh.number)))
    .sort((a, b) => Number(a.number) - Number(b.number));
}

/** Find one LoH by its number ("3", 3, "LoH 3", "#3"). */
export function findLoh(list, query) {
  const digits = String(query ?? '').match(/\d+/)?.[0];
  if (!digits) return null;
  return sortedLohs(list).find((loh) => Number(loh.number) === Number(digits)) ?? null;
}

/** Autocomplete for the integer `number` option: "3 - Kyoto 3000m Turf". */
export function lohAutocompleteChoices(list, rawQuery) {
  const query = String(rawQuery ?? '').trim().toLowerCase();
  const rows = sortedLohs(list).filter((loh) => {
    if (!query) return true;
    const hay = `${loh.number} ${lohCourseLabel(loh)} ${loh.track?.season ?? ''}`.toLowerCase();
    return /^\d+$/.test(query) ? String(loh.number).startsWith(query) : hay.includes(query);
  });
  return rows.slice(0, 25).map((loh) => ({
    name: `${loh.number} - ${lohCourseLabel(loh)} (${loh.track?.season ?? '?'})`.slice(0, 100),
    value: Number(loh.number),
  }));
}

function dateLines(loh) {
  const lines = [];
  if (loh.date) {
    lines.push(`📅 ${loh.date}`);
  } else {
    const estimate = toUnixAtNoonUtc(loh.global_estimate);
    lines.push(estimate
      ? `📅 Global: around <t:${estimate}:D> (estimate, not announced yet)`
      : '📅 Global: not announced yet');
  }
  if (Number.isFinite(Number(loh.jp_start)) && Number.isFinite(Number(loh.jp_end))) {
    lines.push(`🇯🇵 JP ran <t:${Number(loh.jp_start)}:D> – <t:${Number(loh.jp_end)}:D>`);
  }
  return lines;
}

/**
 * Discord message for one LoH. `imageUrl` is the rendered course map;
 * `statThreshold` and `rawMap` come from the course map entry (maps.json).
 */
export function buildLohEmbed(loh, { imageUrl = null, statThreshold = '', rawMap = null } = {}) {
  const t = loh.track ?? {};
  const conditions = [
    t.season,
    t.direction,
    t.night ? 'Night race' : null,
    'Random weather & ground',
  ].filter(Boolean).join('  •  ');

  const fields = [
    { name: 'Racetrack', value: t.racetrack || '—', inline: true },
    { name: 'Distance', value: `${t.distance_type || '—'} (${t.distance_meters || '—'})`, inline: true },
    { name: 'Terrain', value: t.terrain || '—', inline: true },
    { name: 'Conditions', value: conditions, inline: false },
  ];
  if (statThreshold) fields.push({ name: 'Stat thresholds', value: statThreshold, inline: true });
  if (Array.isArray(loh.green_skills) && loh.green_skills.length) {
    fields.push({ name: 'Green skills that always work', value: loh.green_skills.join(', '), inline: false });
  }
  // Rough stamina needed (G, 2026-12-18). Ground is random in LoH, so it spans every ground.
  const staminaField = buildStaminaField(courseFromRawMap(rawMap), { ground: 'any' });
  if (staminaField) fields.push(staminaField);

  const embed = {
    title: `${loh.name || `League of Heroes ${loh.number}`} · ${lohCourseLabel(loh)}`,
    description: dateLines(loh).join('\n'),
    color: LOH_COLOR,
    fields,
    footer: { text: 'Every race uses this course. Weather and ground change every 5 races (every race in the Extra Stage).' },
  };
  if (imageUrl) embed.image = { url: imageUrl };

  const buttons = [];
  if (loh.umalator && loh.umalator.length <= 512) {
    buttons.push({ type: 2, style: 5, label: 'To Umalator', url: loh.umalator });
  }

  return {
    embeds: [embed],
    components: buttons.length ? [{ type: 1, components: buttons }] : [],
  };
}

/** Message when the number doesn't match: lists what exists. */
export function lohNotFoundMessage(list, query) {
  const rows = sortedLohs(list);
  const shown = query == null || query === '' ? 'that number' : `#${query}`;
  if (!rows.length) return `❌ No League of Heroes data yet.`;
  const first = rows[0].number;
  const last = rows[rows.length - 1].number;
  return `❌ League of Heroes ${shown} not found. Pick a number from ${first} to ${last}.`;
}
