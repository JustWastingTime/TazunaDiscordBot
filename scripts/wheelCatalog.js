// Data for the admin Wheelspin tool (/admin/tools/wheel). Each pool is a
// small list of names plus the tags the dashboard filters on, built from
// the cached asset files so new umas, cards and races show up by themselves.

// Courses that never come up in player races (ported from TazunaTools).
const HIDDEN_RACETRACKS = new Set(['longchamp']);
const HIDDEN_TRACKS = new Set([
  'sapporo 1000m (clockwise) (dirt)',
  'hakodate 1000m (clockwise) (dirt)',
  'chukyo 1200m (counterclockwise) (dirt)',
  'hanshin 1200m (clockwise) (dirt)',
  'kokura 1000m (clockwise) (dirt)',
  'sapporo 2400m (clockwise) (dirt)',
  'hakodate 2400m (clockwise) (dirt)',
  'fukushima 2400m (clockwise) (dirt)',
  'nakayama 2400m (clockwise) (dirt)',
  'tokyo 2400m (counterclockwise) (dirt)',
  'chukyo 1900m (counterclockwise) (dirt)',
  'kokura 2400m (clockwise) (dirt)',
  'niigata 2500m (counterclockwise) (dirt)',
  'nakayama 2500m (clockwise) (dirt)',
]);

const SURFACES = new Set(['turf', 'dirt']);
const DISTANCES = new Set(['sprint', 'mile', 'medium', 'long']);

function text(value) {
  return String(value ?? '').trim();
}

function lower(value) {
  return text(value).toLowerCase();
}

export function meters(value) {
  const n = parseInt(String(value ?? '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

export function distanceType(m) {
  if (!m) return '';
  if (m <= 1400) return 'sprint';
  if (m <= 1800) return 'mile';
  if (m <= 2400) return 'medium';
  return 'long';
}

function direction(value) {
  const v = lower(value);
  if (v.includes('counter') || v.includes('left')) return 'left';
  if (v.includes('clockwise') || v.includes('right')) return 'right';
  return '';
}

function grade(value) {
  const v = text(value).toUpperCase();
  if (/^[123]$/.test(v)) return `G${v}`;
  return v;
}

function aptitudes(list) {
  const out = {};
  for (const group of Array.isArray(list) ? list : []) {
    for (const [key, value] of Object.entries(group || {})) {
      const letter = text(value).toUpperCase();
      if (letter) out[key.toLowerCase()] = letter;
    }
  }
  return out;
}

export function isHiddenTrack(map) {
  if (HIDDEN_RACETRACKS.has(lower(map?.racetrack))) return true;
  return HIDDEN_TRACKS.has(lower(map?.name || `${map?.racetrack || ''} ${map?.distance_meters || ''}`));
}

export function buildWheelCatalog(cache) {
  const umas = (cache.characters || [])
    .filter((c) => text(c?.character_name) && !c.upcoming)
    .map((c) => ({
      name: text(c.character_name),
      outfit: text(c.costume),
      type: text(c.type),
      aptitudes: aptitudes(c.aptitudes),
    }));

  const tracks = (cache.maps || [])
    .filter((m) => text(m?.name) && !isHiddenTrack(m))
    .map((m) => {
      const length = meters(m.distance_meters);
      return {
        name: text(m.name),
        racetrack: text(m.racetrack),
        surface: lower(m.terrain),
        meters: length,
        distance: distanceType(length),
        direction: direction(m.direction || m.name),
      };
    });

  const seenRaces = new Set();
  const races = [];
  for (const r of cache.races || []) {
    const name = text(r?.race_name);
    if (!name || seenRaces.has(name.toLowerCase())) continue;
    seenRaces.add(name.toLowerCase());
    const surface = lower(r.terrain);
    const distance = lower(r.distance_type);
    races.push({
      name,
      grade: grade(r.grade),
      racetrack: text(r.racetrack),
      surface: SURFACES.has(surface) ? surface : '',
      distance: DISTANCES.has(distance) ? distance : '',
      meters: meters(r.distance_meters),
    });
  }

  const supporters = (cache.supporters || [])
    .filter((s) => text(s?.card_name) && !s.upcoming)
    .map((s) => ({
      name: text(s.card_name),
      character: text(s.character_name),
      rarity: lower(s.rarity),
      type: lower(s.category),
    }));

  const skills = (cache.skills || [])
    .filter((s) => text(s?.skill_name) && !s.upcoming)
    .map((s) => ({ name: text(s.skill_name), rarity: lower(s.rarity) || 'normal' }));

  const epithets = (cache.epithets || [])
    .filter((e) => text(e?.id))
    .map((e) => ({ name: text(e.id), rank: lower(e.rank) }));

  return { umas, tracks, races, supporters, skills, epithets };
}
