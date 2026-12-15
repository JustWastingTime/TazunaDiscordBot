// Course choices for the admin skill visualizer: League of Heroes rows and tourney
// races next to Champions Meets and bare maps.json courses (G, 2026-12-15).
import { sortedLohs, lohCourseLabel } from './leagueOfHeroes.js';
import { raceConditions, raceName, sortTourneys, tourneyCustomRaces } from './tourneys.js';

/** Old customraces.json rows are named "<Tourney> - <Race>"; split them into those two parts. */
function splitLegacyName(name) {
  const text = String(name ?? '');
  const at = text.lastIndexOf(' - ');
  return at > 0 ? [text.slice(0, at).trim(), text.slice(at + 3).trim()] : [text.trim(), text.trim()];
}

function looseName(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function conditionsOf(track) {
  return [track?.season, track?.weather, track?.ground].filter(Boolean).join(' · ');
}

/**
 * Tourneys with their races, for the visualizer's Tourney picker. Each race carries the
 * key `/map` uses for it (the customraces id), its category and rounds as set in Staff →
 * Tourneys, its maps.json course and its conditions.
 * Old customraces.json rows (Bunny Invitational 2) are grouped by name prefix, unless a
 * dashboard tourney already holds them: same name (ignoring case and spacing), or every
 * one of the group's courses is already in one dashboard tourney (staff re-entered it).
 */
export function visualizerTourneys(maps, tourneys = [], legacyRaces = []) {
  const known = new Set((maps || []).map((map) => String(map.name || '').toLowerCase()));
  const courseOf = (name) => (maps || []).find((map) => String(map.name || '').toLowerCase() === String(name || '').toLowerCase()) || null;
  const out = [];
  for (const tourney of sortTourneys(tourneys || [])) {
    const races = [];
    for (const race of tourney.races || []) {
      const course = courseOf(race.course);
      if (!course) continue;
      races.push({
        key: `t-${tourney.id}-${race.id}`,
        label: raceName(race),
        category: race.label || '',
        rounds: race.rounds || '',
        course: course.name,
        racetrack: course.racetrack || '',
        distance: course.distance_meters || '',
        conditions: raceConditions(race),
      });
    }
    if (races.length) out.push({ id: `t-${tourney.id}`, name: tourney.name, races });
  }
  const taken = new Set(out.map((tourney) => looseName(tourney.name)));
  const legacy = new Map();
  for (const row of legacyRaces || []) {
    if (!row?.id || !known.has(String(row.map_id || '').toLowerCase())) continue;
    const [group, label] = splitLegacyName(row.name);
    if (taken.has(looseName(group))) continue;
    if (!legacy.has(group)) legacy.set(group, { id: `legacy-${group.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: group, races: [] });
    const course = courseOf(row.map_id);
    legacy.get(group).races.push({
      key: String(row.id),
      label,
      category: label,
      rounds: '',
      course: course.name,
      racetrack: course.racetrack || row.track?.racetrack || '',
      distance: course.distance_meters || row.track?.distance_meters || '',
      conditions: conditionsOf(row.track),
    });
  }
  const covered = (group) => out.some((tourney) => group.races.every((race) => tourney.races.some((mine) => mine.course === race.course)));
  return [...out, ...[...legacy.values()].filter((group) => !covered(group))];
}

/** League of Heroes rows for the picker, oldest first. */
export function visualizerLohs(list) {
  return sortedLohs(list).map((loh) => ({
    number: String(loh.number),
    name: loh.name || `League of Heroes ${loh.number}`,
    course: lohCourseLabel(loh),
    map_id: loh.map_id || null,
  }));
}

/** A tourney race (or old custom race) as a CM-shaped context: map_id plus track with conditions. */
export function findEventRace(key, maps, tourneys = [], legacyRaces = []) {
  const wanted = String(key ?? '').trim();
  if (!wanted) return null;
  const rows = [...(legacyRaces || []), ...tourneyCustomRaces(maps || [], tourneys || [])];
  return rows.find((row) => String(row.id) === wanted) || null;
}
