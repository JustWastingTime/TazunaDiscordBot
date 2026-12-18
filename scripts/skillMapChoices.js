// Extra courses for the /skill map dropdown, next to the Champions Meets:
// the upcoming League of Heroes and every race of a tourney that isn't over yet.

import { sortedLohs, lohCourseLabel } from './leagueOfHeroes.js';
import { courseLabel, raceConditions, raceName, tourneyPhase, tourneyRaceMapKey } from './tourneys.js';

const DAY_MS = 24 * 3600 * 1000;
// JP LoHs ran about 9 days; used when a row has no JP dates.
const DEFAULT_LOH_LENGTH_MS = 9 * DAY_MS;

export const SKILL_MAP_OPTION_LIMIT = 25;

/** "loh:3" -> 3, anything else -> null. */
export function lohNumberFromKey(key) {
  const match = /^loh:(\d+)$/i.exec(String(key ?? '').trim());
  return match ? Number(match[1]) : null;
}

export function lohMapKey(loh) {
  return `loh:${Number(loh.number)}`;
}

function parseDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? '').trim());
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) ? ms : null;
}

/** Global start of a LoH: its real date when that is a YYYY-MM-DD, else GameTora's estimate. */
function lohStartMs(loh) {
  return parseDay(loh?.date) ?? parseDay(loh?.global_estimate);
}

function lohLengthMs(loh) {
  const start = Number(loh?.jp_start);
  const end = Number(loh?.jp_end);
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) return (end - start) * 1000;
  return DEFAULT_LOH_LENGTH_MS;
}

/**
 * The League of Heroes running now or coming next on Global (first one whose
 * end hasn't passed), or null when every dated LoH is over.
 */
export function upcomingLoh(list, nowMs = Date.now()) {
  return sortedLohs(list).find((loh) => {
    const start = lohStartMs(loh);
    return start != null && start + lohLengthMs(loh) + DAY_MS > nowMs;
  }) ?? null;
}

function shortDate(ms) {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** Dropdown entry for one LoH. */
export function lohMapChoice(loh, nowMs = Date.now()) {
  const start = lohStartMs(loh);
  let when = '';
  if (start != null) {
    if (start <= nowMs) when = 'running now';
    else when = parseDay(loh.date) != null ? shortDate(start) : `around ${shortDate(start)}`;
  }
  return {
    key: lohMapKey(loh),
    kind: 'loh',
    label: `LoH ${Number(loh.number)} - ${lohCourseLabel(loh)}`.slice(0, 100),
    description: ['League of Heroes', loh.track?.season, when].filter(Boolean).join(' · ').slice(0, 100),
    loh,
  };
}

/** Dropdown entries for every race of the tourneys that are upcoming or live, soonest first. */
export function openTourneyMapChoices(tourneys, maps = [], nowSec = Math.floor(Date.now() / 1000)) {
  const byName = new Map((maps || []).filter((m) => m?.name).map((m) => [String(m.name).toLowerCase(), m]));
  const open = (tourneys || [])
    .filter((t) => tourneyPhase(t, nowSec) !== 'finished')
    .sort((a, b) => (a.stages?.[0]?.start || Infinity) - (b.stages?.[0]?.start || Infinity));
  const out = [];
  for (const tourney of open) {
    for (const race of tourney.races || []) {
      const course = byName.get(String(race.course ?? '').toLowerCase());
      if (!course) continue;
      const tag = tourney.short || tourney.name;
      out.push({
        key: tourneyRaceMapKey(tourney, race),
        kind: 'tourney',
        label: `${tag}: ${raceName(race)}`.slice(0, 100),
        description: [courseLabel(course, race.course), raceConditions(race)].filter(Boolean).join(' · ').slice(0, 100),
      });
    }
  }
  return out;
}

/**
 * Options for the skill map dropdown: Champions Meets first, then the extras
 * (LoH, tourney races), at most 25. Keeps the selected one in even past the cap.
 * CM values stay "<number>::<skill>" so dropdowns on old messages still work.
 */
export function buildSkillMapOptions(cms, extras, selectedKey, identifier) {
  const all = [
    ...(cms || []).map((cm) => {
      const num = Number(cm.number);
      const shortName = String(cm.name ?? '').replace(/\s*\d{4}\s*$/, '').trim() || `CM ${num}`;
      const track = cm.track ?? {};
      const subtitle = [track.racetrack, track.distance_meters, track.distance_type].filter(Boolean).join(' - ');
      return {
        key: `cm:${num}`,
        label: `CM${num} - ${shortName}`.slice(0, 100),
        value: `${num}::${identifier}`,
        description: subtitle ? subtitle.slice(0, 100) : undefined,
      };
    }),
    ...(extras || []).map((extra) => ({
      key: extra.key,
      label: extra.label,
      value: `${extra.key}::${identifier}`,
      description: extra.description || undefined,
    })),
  ].filter((opt) => opt.value.length <= 100);

  let picked = all.slice(0, SKILL_MAP_OPTION_LIMIT);
  const selected = all.find((opt) => opt.key === selectedKey);
  if (selected && !picked.includes(selected)) picked = [...picked.slice(0, SKILL_MAP_OPTION_LIMIT - 1), selected];

  return picked.map(({ key, ...opt }) => ({ ...opt, default: key === selectedKey }));
}

/** "18::Groundwork" -> { cmNumber: 18 }; "loh:3::Groundwork" -> { mapKey: 'loh:3' }. */
export function parseSkillMapSelectValue(rawValue) {
  const value = String(rawValue ?? '');
  const sep = value.indexOf('::');
  if (sep <= 0) return null;
  const head = value.slice(0, sep);
  const identifier = value.slice(sep + 2);
  if (/^\d+$/.test(head)) return { cmNumber: Number(head), mapKey: null, identifier };
  return { cmNumber: null, mapKey: head, identifier };
}
