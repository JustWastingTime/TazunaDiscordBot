// Tourneys: community tournaments with their race tracks and conditions, stage dates and the teams
// that took part. The bot owner edits them in the admin panel (Admin → Tourneys); anyone can look
// one up with /tourney. `hostedBy` names the club(s) hosting it. Players on a team earn a tourney
// badge (a rosette for 1st/2nd/3rd, a pin for taking part) once the tourney is over. Rows saved
// before tourneys moved to the admin panel still carry a guildId; it is no longer used.
// Old customraces.json tourneys are copied in once (importLegacyTourneys) and keep `legacyGroup`.
//
// Not the Paddock "tournaments" (gambaTournaments.js), which are betting rounds.
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './dataDir.js';

const STORE_PATH = path.join(DATA_DIR, 'tourneys.json');

export const TOURNEY_LIMITS = { races: 25, stages: 12, teams: 64, players: 100 };
export const SEASONS = ['Spring', 'Summer', 'Fall', 'Winter'];
export const WEATHERS = ['Sunny', 'Cloudy', 'Rainy', 'Snowy'];
export const GROUNDS = ['Firm', 'Good', 'Soft', 'Heavy'];
const TOURNEY_COLOR = 0xe07a9a;

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function readStore() {
  try {
    const data = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    return {
      tourneys: Array.isArray(data?.tourneys) ? data.tourneys : [],
      imported: Array.isArray(data?.imported) ? data.imported : [],
    };
  } catch (err) {
    if (err.code === 'ENOENT') return { tourneys: [], imported: [] };
    throw err;
  }
}

function writeStore(store) {
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
  fs.writeFileSync(STORE_PATH, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
}

function slugify(value, fallback = '') {
  const base = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
  return base || fallback;
}

function text(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function pick(value, allowed) {
  const raw = String(value ?? '').trim().toLowerCase();
  return allowed.find((option) => option.toLowerCase() === raw) || '';
}

function unixSeconds(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) {
    // Milliseconds sneak in from JS dates; keep seconds.
    return Math.floor(n > 1e11 ? n / 1000 : n);
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

/** Initials of the name plus any number in it, e.g. "Bunny Invitational 2" -> "BI2". */
export function defaultShortTag(name) {
  const words = String(name || '').split(/\s+/).filter(Boolean);
  const letters = words.filter((w) => !/^\d+$/.test(w)).map((w) => w[0]).join('');
  const number = words.find((w) => /^\d+$/.test(w)) || '';
  return `${letters}${number}`.toUpperCase().slice(0, 6) || 'CUP';
}

function uniqueId(base, taken, fallback) {
  let id = slugify(base, fallback);
  const root = id.slice(0, 34);
  let n = 2;
  while (taken.has(id)) {
    id = `${root}-${n}`;
    n += 1;
  }
  taken.add(id);
  return id;
}

/** maps.json course names, for checking a race's course. */
function courseNames(maps) {
  return new Map((Array.isArray(maps) ? maps : []).filter((m) => m?.name).map((m) => [String(m.name).toLowerCase(), m]));
}

function cleanRaces(input, maps) {
  const list = Array.isArray(input) ? input : [];
  if (list.length > TOURNEY_LIMITS.races) throw badRequest(`A tourney can have ${TOURNEY_LIMITS.races} races.`);
  const courses = courseNames(maps);
  const taken = new Set();
  return list.map((race, index) => {
    const label = text(race?.label, 40);
    if (!label) throw badRequest(`Race ${index + 1} needs a category, like Sprint or Mile.`);
    const rounds = text(race?.rounds, 80);
    const course = courses.get(String(race?.course ?? '').trim().toLowerCase());
    if (!course) throw badRequest(`Pick a course for ${raceName({ label, rounds })}.`);
    return {
      id: uniqueId(race?.id || `${label} ${rounds}`, taken, `race-${index + 1}`),
      label,
      rounds,
      course: course.name,
      season: pick(race?.season, SEASONS),
      weather: pick(race?.weather, WEATHERS),
      ground: pick(race?.ground, GROUNDS),
      notes: text(race?.notes, 200),
    };
  });
}

/** "Sprint" or "Sprint (Grand Finals)". */
export function raceName(race) {
  return race?.rounds ? `${race.label} (${race.rounds})` : String(race?.label ?? '');
}

function cleanStages(input) {
  const list = Array.isArray(input) ? input : [];
  if (list.length > TOURNEY_LIMITS.stages) throw badRequest(`A tourney can have ${TOURNEY_LIMITS.stages} stages.`);
  const taken = new Set();
  return list.map((stage, index) => {
    const label = text(stage?.label, 40);
    if (!label) throw badRequest(`Stage ${index + 1} needs a name, like Sign-ups or Finals.`);
    const start = unixSeconds(stage?.start);
    if (!start) throw badRequest(`${label} needs a start date.`);
    let end = unixSeconds(stage?.end);
    if (end && end < start) throw badRequest(`${label} ends before it starts.`);
    if (end === start) end = null;
    return { id: uniqueId(stage?.id || label, taken, `stage-${index + 1}`), label, start, end };
  }).sort((a, b) => a.start - b.start);
}

function cleanPlayer(player) {
  const umaId = String(player?.umaId ?? '').replace(/\D/g, '');
  const discordId = String(player?.discordId ?? '').replace(/\D/g, '');
  const name = text(player?.name, 40) || (umaId ? `Trainer ${umaId}` : '');
  if (!name && !umaId && !discordId) return null;
  return {
    umaId: /^\d{6,15}$/.test(umaId) ? umaId : null,
    discordId: /^\d{15,25}$/.test(discordId) ? discordId : null,
    name: name || 'Player',
  };
}

function cleanTeams(input) {
  const list = Array.isArray(input) ? input : [];
  if (list.length > TOURNEY_LIMITS.teams) throw badRequest(`A tourney can have ${TOURNEY_LIMITS.teams} teams.`);
  const taken = new Set();
  return list.map((team, index) => {
    const name = text(team?.name, 40);
    if (!name) throw badRequest(`Team ${index + 1} needs a name.`);
    const players = (Array.isArray(team?.players) ? team.players : []).map(cleanPlayer).filter(Boolean);
    if (players.length > TOURNEY_LIMITS.players) throw badRequest(`${name} has more than ${TOURNEY_LIMITS.players} players.`);
    const seen = new Set();
    const unique = players.filter((p) => {
      const key = p.umaId || p.discordId || p.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const place = [1, 2, 3].includes(Number(team?.place)) ? Number(team.place) : null;
    return { id: uniqueId(team?.id || name, taken, `team-${index + 1}`), name, place, players: unique };
  });
}

/** A Discord invite as a full link ("discord.gg/abc", "abc" or a discord.com/invite link). */
function cleanInvite(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const code = /^(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})\/?$/i.exec(raw)?.[1]
    || (/^[A-Za-z0-9-]{2,32}$/.test(raw) ? raw : null);
  if (!code) throw badRequest('The server link should be a Discord invite, like https://discord.gg/abc123.');
  return `https://discord.gg/${code}`;
}

/**
 * Checks and tidies a tourney from the dashboard. Course names must be maps.json names.
 * @returns the stored shape (no guildId or timestamps; saveTourney adds those)
 */
export function cleanTourney(input, maps) {
  const source = input && typeof input === 'object' ? input : {};
  const name = text(source.name, 80);
  if (!name) throw badRequest('The tourney needs a name.');
  const short = text(source.short, 6).toUpperCase() || defaultShortTag(name);
  return {
    name,
    short,
    description: String(source.description ?? '').trim().slice(0, 500),
    link: /^https?:\/\/\S+$/i.test(String(source.link ?? '').trim()) ? String(source.link).trim().slice(0, 300) : '',
    invite: cleanInvite(source.invite),
    hostedBy: text(source.hostedBy, 120),
    finished: source.finished === true,
    races: cleanRaces(source.races, maps),
    stages: cleanStages(source.stages),
    teams: cleanTeams(source.teams),
  };
}

export function listTourneys() {
  return readStore().tourneys;
}

export function getTourney(id) {
  const key = String(id ?? '').trim().toLowerCase();
  return listTourneys().find((t) => t.id === key) || null;
}

/** Creates or updates a tourney (admin only). `input.id` picks the tourney to update. */
export function saveTourney(input, { maps = [], editorId = null, now = Date.now() } = {}) {
  const store = readStore();
  const cleaned = cleanTourney(input, maps);
  const requested = String(input?.id ?? '').trim();
  const index = requested ? store.tourneys.findIndex((t) => t.id === requested) : -1;
  if (requested && index < 0) throw Object.assign(new Error('Tourney not found.'), { statusCode: 404 });
  const at = new Date(now).toISOString();
  let saved;
  if (index >= 0) {
    saved = { ...store.tourneys[index], ...cleaned, updatedAt: at, updatedBy: editorId };
    store.tourneys[index] = saved;
  } else {
    const taken = new Set(store.tourneys.map((t) => t.id));
    saved = {
      id: uniqueId(cleaned.name, taken, 'tourney'),
      ...cleaned,
      createdAt: at,
      createdBy: editorId,
      updatedAt: at,
      updatedBy: editorId,
    };
    store.tourneys.push(saved);
  }
  writeStore(store);
  return saved;
}

export function deleteTourney(id) {
  const store = readStore();
  const before = store.tourneys.length;
  store.tourneys = store.tourneys.filter((t) => t.id !== String(id ?? ''));
  if (store.tourneys.length === before) return false;
  writeStore(store);
  return true;
}

/** Old customraces.json rows are named "<Tourney> - <Race>"; split them into those two parts. */
export function splitLegacyName(name) {
  const value = String(name ?? '');
  const at = value.lastIndexOf(' - ');
  return at > 0 ? [value.slice(0, at).trim(), value.slice(at + 3).trim()] : [value.trim(), value.trim()];
}

// Spelling fixes for old customraces.json tourney names.
const LEGACY_NAME_FIXES = { 'Bunny Invitiational 2': 'Bunny Invitational 2' };

/**
 * Turns each old customraces.json tourney (rows named "<Tourney> - <Race>", e.g. Bunny
 * Invitational 2) into an admin tourney once, so the owner can add its teams and hand out
 * badges after the fact. It is marked over, with no stages. The group is remembered in
 * `imported`, so deleting the tourney later does not bring it back.
 * @returns the tourneys it added
 */
export function importLegacyTourneys(legacyRaces, maps, { now = Date.now() } = {}) {
  const store = readStore();
  const done = new Set(store.imported);
  const groups = new Map();
  for (const row of Array.isArray(legacyRaces) ? legacyRaces : []) {
    if (!row?.id || !row.map_id) continue;
    const [group, label] = splitLegacyName(row.name);
    if (!group || done.has(group)) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({
      id: row.id,
      label,
      rounds: '',
      course: row.map_id,
      season: row.track?.season,
      weather: row.track?.weather,
      ground: row.track?.ground,
    });
  }
  if (!groups.size) return [];
  const taken = new Set(store.tourneys.map((t) => t.id));
  const at = new Date(now).toISOString();
  const added = [];
  for (const [group, races] of groups) {
    let cleaned;
    try {
      cleaned = cleanTourney({ name: LEGACY_NAME_FIXES[group] || group, races, finished: true }, maps);
    } catch (err) {
      console.warn(`[tourney] could not import ${group}:`, err.message);
      continue;
    }
    const tourney = {
      id: uniqueId(cleaned.name, taken, 'tourney'),
      ...cleaned,
      legacyGroup: group,
      createdAt: at,
      createdBy: null,
      updatedAt: at,
      updatedBy: null,
    };
    store.tourneys.push(tourney);
    store.imported.push(group);
    added.push(tourney);
  }
  if (added.length) writeStore(store);
  return added;
}

/** customraces.json rows not yet turned into an admin tourney (that tourney shows them instead). */
export function legacyRacesNotImported(legacyRaces, tourneys = []) {
  const groups = new Set((tourneys || []).map((t) => t.legacyGroup).filter(Boolean));
  if (!groups.size) return legacyRaces || [];
  return (legacyRaces || []).filter((row) => !groups.has(splitLegacyName(row?.name)[0]));
}

/**
 * upcoming (nothing started), live (a stage has started) or finished (marked finished, a team
 * placed, or every stage is over).
 */
export function tourneyPhase(tourney, nowSec = Math.floor(Date.now() / 1000)) {
  if (tourney?.finished || (tourney?.teams || []).some((team) => team.place)) return 'finished';
  const stages = tourney?.stages || [];
  if (!stages.length) return 'upcoming';
  if (stageEnd(stages[stages.length - 1]) < nowSec) return 'finished';
  return stages[0].start <= nowSec ? 'live' : 'upcoming';
}

/** A stage without an end date counts as one day long. */
export function stageEnd(stage) {
  return stage.end || stage.start + 24 * 3600;
}

/** When the tourney ended (for badge order): last stage end/start, or its last edit. */
export function tourneyEndedAt(tourney) {
  const last = (tourney?.stages || []).at(-1);
  if (last) return stageEnd(last);
  const edited = Date.parse(tourney?.updatedAt || '');
  return Number.isFinite(edited) ? Math.floor(edited / 1000) : 0;
}

const PHASE_ORDER = { live: 0, upcoming: 1, finished: 2 };

/** Live first, then upcoming (soonest first), then finished (newest first). */
export function sortTourneys(list, nowSec = Math.floor(Date.now() / 1000), guildId = null) {
  return [...list].sort((a, b) => {
    if (guildId) {
      const home = Number(String(b.guildId) === String(guildId)) - Number(String(a.guildId) === String(guildId));
      if (home) return home;
    }
    const pa = tourneyPhase(a, nowSec);
    const pb = tourneyPhase(b, nowSec);
    if (pa !== pb) return PHASE_ORDER[pa] - PHASE_ORDER[pb];
    if (pa === 'finished') return tourneyEndedAt(b) - tourneyEndedAt(a);
    return (a.stages?.[0]?.start || Infinity) - (b.stages?.[0]?.start || Infinity);
  });
}

const PHASE_LABEL = { live: 'Live', upcoming: 'Upcoming', finished: 'Finished' };

export function tourneyAutocompleteChoices(list, rawQuery, { guildId = null, nowSec } = {}) {
  const query = String(rawQuery ?? '').trim().toLowerCase();
  const rows = sortTourneys(list, nowSec, guildId).filter((t) => {
    if (!query) return true;
    return `${t.name} ${t.short}`.toLowerCase().includes(query);
  });
  return rows.slice(0, 25).map((t) => ({
    name: `${t.name} (${PHASE_LABEL[tourneyPhase(t, nowSec)]})`.slice(0, 100),
    value: t.id,
  }));
}

/** By id, or the only tourney whose name contains the query. */
export function findTourney(list, query) {
  const raw = String(query ?? '').trim().toLowerCase();
  if (!raw) return null;
  const exact = list.find((t) => t.id === raw || t.name.toLowerCase() === raw || t.short.toLowerCase() === raw);
  if (exact) return exact;
  const partial = list.filter((t) => t.name.toLowerCase().includes(raw));
  return partial.length === 1 ? partial[0] : null;
}

function findCourse(maps, name) {
  return courseNames(maps).get(String(name ?? '').toLowerCase()) || null;
}

function distanceType(meters) {
  const m = Number(String(meters ?? '').replace(/\D/g, ''));
  if (!m) return '';
  if (m <= 1400) return 'Sprint';
  if (m <= 1800) return 'Mile';
  if (m <= 2400) return 'Medium';
  return 'Long';
}

/** "Hanshin 1200m Turf (inner, clockwise)" from a maps.json course. */
export function courseLabel(course, fallback = '') {
  if (!course) return fallback;
  // "(inner) (clockwise) (dirt)" -> "inner, clockwise"; the terrain is already in the label.
  const parts = [...String(course.name || '').matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim())
    .filter((part) => part && part.toLowerCase() !== String(course.terrain || '').toLowerCase());
  const shape = parts.length ? parts.join(', ') : (course.direction || '').toLowerCase();
  return `${[course.racetrack, course.distance_meters, course.terrain].filter(Boolean).join(' ')}${shape ? ` (${shape})` : ''}`;
}

export function raceConditions(race) {
  return [race?.season, race?.weather, race?.ground].filter(Boolean).join(' · ');
}

/** Tourney races in customraces.json's shape, so /map and /skill map_override find them too. */
export function tourneyCustomRaces(maps, list = listTourneys()) {
  const rows = [];
  for (const tourney of list) {
    for (const race of tourney.races || []) {
      const course = findCourse(maps, race.course);
      if (!course) continue;
      const conditions = raceConditions(race).replace(/ · /g, ' ');
      rows.push({
        id: `t-${tourney.id}-${race.id}`,
        name: `${tourney.name} - ${raceName(race)}`,
        description: `${tourney.name} - ${raceName(race)}${conditions ? ` • ${conditions}` : ''}${race.notes ? `\n${race.notes}` : ''}`,
        map_id: course.name,
        track: {
          racetrack: course.racetrack,
          terrain: course.terrain,
          distance_type: distanceType(course.distance_meters),
          distance_meters: course.distance_meters,
          direction: course.direction,
          season: race.season || undefined,
          weather: race.weather || undefined,
          ground: race.ground || undefined,
        },
      });
    }
  }
  return rows;
}

/** custom: key of a tourney race, as /map's catalog knows it. */
export function tourneyRaceMapKey(tourney, race) {
  return `custom:t-${tourney.id}-${race.id}`;
}

function stageLine(stage, nowSec, nextId) {
  // Ranges by day (short enough for phones); a one-day stage shows its start time.
  const range = stage.end ? `<t:${stage.start}:D> – <t:${stage.end}:D>` : `<t:${stage.start}:f>`;
  if (stageEnd(stage) < nowSec) return `✅ ~~${stage.label}~~ · ${range}`;
  if (stage.start <= nowSec) return `▶️ **${stage.label}** · ${range} · now`;
  if (stage.id === nextId) return `🔜 **${stage.label}** · ${range} (<t:${stage.start}:R>)`;
  return `▫️ ${stage.label} · ${range}`;
}

function clip(value, max = 1024) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

const PLACE_EMOJI = { 1: '🥇', 2: '🥈', 3: '🥉' };

function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Hanshin 1200m Turf (inner, clockwise) · Fall · Sunny · Firm", for the map dropdown. */
function raceSummary(race, maps) {
  const conditions = raceConditions(race);
  return `${courseLabel(findCourse(maps, race.course), race.course)}${conditions ? ` · ${conditions}` : ''}`;
}

/**
 * The /tourney reply, kept short: the schedule, counts and (once there is one) the podium. Every
 * map with its conditions is in the dropdown, which opens that map's course map. Link buttons go
 * to the server invite, the rules/info page and the Paddock bracket when the tourney has them.
 */
export function buildTourneyMessage(tourney, maps, { nowSec = Math.floor(Date.now() / 1000), bracketUrl = null } = {}) {
  const hostName = tourney.hostedBy || null;
  const phase = tourneyPhase(tourney, nowSec);
  const fields = [];
  const stages = tourney.stages || [];
  if (stages.length) {
    const next = stages.find((s) => s.start > nowSec);
    fields.push({ name: '📅 Schedule', value: clip(stages.map((s) => stageLine(s, nowSec, next?.id)).join('\n')) });
  }
  const races = tourney.races || [];
  const teams = tourney.teams || [];
  const players = teams.reduce((n, t) => n + t.players.length, 0);
  if (teams.length) {
    fields.push({ name: '👥 Teams', value: String(teams.length), inline: true });
    fields.push({ name: '🏇 Players', value: String(players), inline: true });
  }
  if (races.length) {
    const categories = new Set(races.map((r) => r.label.toLowerCase())).size;
    fields.push({ name: '🗺️ Maps', value: races.length === categories ? String(races.length) : `${races.length} in ${plural(categories, 'category', 'categories')}`, inline: true });
  }
  const placed = teams.filter((t) => t.place).sort((a, b) => a.place - b.place);
  if (placed.length) {
    fields.push({ name: '🏆 Results', value: clip(placed.map((t) => `${PLACE_EMOJI[t.place]} **${t.name}**`).join('\n')) });
  }
  const description = [
    tourney.description || null,
    hostName ? `-# Hosted by ${hostName} · ${PHASE_LABEL[phase]}` : `-# ${PHASE_LABEL[phase]}`,
  ].filter(Boolean).join('\n');
  const embed = {
    title: `🏆 ${tourney.name}`,
    color: TOURNEY_COLOR,
    description: clip(description, 4000),
    fields,
  };
  if (tourney.link) embed.url = tourney.link;
  if (races.length) embed.footer = { text: 'Pick a map below for its course, conditions and rounds.' };
  const components = [];
  if (races.length) {
    components.push({
      type: 1,
      components: [{
        type: 3,
        custom_id: `tourney_map:${tourney.id}`.slice(0, 100),
        placeholder: `${plural(races.length, 'map')}: pick one for its course map`,
        options: races.slice(0, 25).map((race) => ({
          label: (race.rounds ? `${race.label} · ${race.rounds}` : race.label).slice(0, 100),
          description: raceSummary(race, maps).slice(0, 100),
          value: race.id,
        })),
      }],
    });
  }
  const links = [];
  if (tourney.invite) links.push({ type: 2, style: 5, label: 'Join the server', url: tourney.invite });
  if (tourney.link) links.push({ type: 2, style: 5, label: 'Rules and info', url: tourney.link });
  if (bracketUrl) links.push({ type: 2, style: 5, label: 'Bracket', url: bracketUrl });
  if (links.length) components.push({ type: 1, components: links });
  return { embeds: [embed], components };
}

export function tourneyNotFoundMessage(list, query) {
  const names = sortTourneys(list).slice(0, 10).map((t) => `• ${t.name}`);
  if (!names.length) return '❌ No tourneys yet.';
  return `❌ No tourney matches "${String(query ?? '').slice(0, 60)}". Try one of these:\n${names.join('\n')}`;
}

/**
 * Tourney badges of one trainer: one per finished tourney they played in, newest first.
 * Matched by trainer ID, or by Discord account for players added without one.
 * @returns {{ tourneyId, name, short, place: 1|2|3|null, team, endedAt }[]}
 */
export function tourneyBadgesFor({ umaId = null, discordId = null } = {}, { list = listTourneys(), nowSec } = {}) {
  const uma = umaId ? String(umaId) : null;
  const discord = discordId ? String(discordId) : null;
  if (!uma && !discord) return [];
  const badges = [];
  for (const tourney of list) {
    if (tourneyPhase(tourney, nowSec) !== 'finished') continue;
    const team = (tourney.teams || []).find((t) => t.players.some((p) =>
      (uma && p.umaId === uma) || (discord && p.discordId === discord)));
    if (!team) continue;
    badges.push({
      tourneyId: tourney.id,
      name: tourney.name,
      short: tourney.short,
      place: team.place || null,
      team: team.name,
      endedAt: tourneyEndedAt(tourney),
    });
  }
  return badges.sort((a, b) => b.endedAt - a.endedAt);
}

/**
 * Adds `tourneys` (tourneyBadgesFor) to a trainer's badges. With no other badges, returns badges
 * holding only the tourney ones, or null when there are none either.
 */
export function withTourneyBadges(badges, who, options) {
  let tourneys = [];
  try {
    tourneys = tourneyBadgesFor(who, options);
  } catch (err) {
    console.warn('[tourney] badges failed:', err.message);
  }
  if (badges) return { ...badges, tourneys };
  if (!tourneys.length) return null;
  return { networkMonths: null, tenure: [], nextTenure: null, medals: [], medalsPending: false, tourneys };
}
