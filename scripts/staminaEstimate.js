// Rough stamina estimate for one course: how much Stamina an uma needs to start a full
// last spurt (max speed from the late-race start to the finish) without running out.
//
// G asked (2026-12-18) for this on /map and in the admin skill visualizer.
//
// It's our own model, built from the community-documented race formulas (uma.guide HP page,
// GameTora race mechanics, the race mechanics doc that Umalator follows):
// - Max HP = 0.8 × style coefficient × Stamina + distance.
// - HP per second = 20 × (speed − base speed + 12)² / 144 × ground × status
//   (× the Guts modifier 1 + 200 / √(600 × Guts) in the late race).
// - Base speed = 20 − (distance − 2000) / 1000.
// - At the late-race start the uma checks if her HP covers running the rest of the race,
//   less the last 60 m, at full spurt speed. If it does she spurts at full speed straight away.
//
// What it plays out: start dash, early and mid race at each style's target speed (with the
// average Wit wobble), uphills slowing her down (Power), the average downhill-mode saving
// (Wit), ground condition, mood, stat thresholds, stats over 1200 counting half, and
// recovery skills as a share of max HP.
// Front Runners also get a spot struggle (×1.4 HP from 150 m for (700 × Guts)^0.5 × 0.012 s,
// ending by the 9th section), since Champions Meets nearly always have another front.
// What it leaves out: position keep (pace up/down), dueling, rushing (given separately as an
// extra), skills other than recoveries, debuffs from others, and any other randomness.

export const STAMINA_STYLES = Object.freeze([
  { key: 'front', name: 'Front Runner', short: 'Front', hp: 0.95, speed: [1.0, 0.98, 0.962], accel: [1.0, 1.0, 0.996] },
  { key: 'pace', name: 'Pace Chaser', short: 'Pace', hp: 0.89, speed: [0.978, 0.991, 0.975], accel: [0.985, 1.0, 0.996] },
  { key: 'late', name: 'Late Surger', short: 'Late', hp: 1.0, speed: [0.938, 0.998, 0.994], accel: [0.975, 1.0, 1.0] },
  { key: 'end', name: 'End Closer', short: 'End', hp: 0.995, speed: [0.931, 1.0, 1.0], accel: [0.945, 1.0, 0.997] },
]);

/** Stats and race settings the estimate assumes unless told otherwise (G's defaults, 2026-12-18). */
export const STAMINA_DEFAULTS = Object.freeze({
  speed: 1500,
  power: 1300,
  guts: 800,
  wit: 1200,
  mood: 'great',
  ground: 'firm',
  distanceAptitude: 'S',
  /** Total heal from recovery skills, in % of max HP (a gold is 5.5, a white 1.5). */
  heal: 0,
  heals: [],
});

/** Highest stat a trainee can have. Stats over 1200 count half in races, so needs past it climb fast. */
export const STAT_CAP = 2000;

/** Recovery skill sizes, as a share of max HP. */
export const HEAL_SIZES = Object.freeze({ white: 0.015, unique: 0.035, gold: 0.055 });

const MOODS = Object.freeze({ awful: -2, bad: -1, normal: 0, good: 1, great: 2 });
const GROUNDS = ['firm', 'good', 'soft', 'heavy'];
// [firm, good, soft, heavy]
const GROUND_HP = { turf: [1.0, 1.0, 1.02, 1.02], dirt: [1.0, 1.0, 1.01, 1.02] };
const GROUND_SPEED = { turf: [0, 0, 0, -50], dirt: [0, 0, 0, -50] };
const GROUND_POWER = { turf: [0, -50, -50, -50], dirt: [-100, -50, -100, -100] };
const DISTANCE_SPEED = { S: 1.05, A: 1.0, B: 0.9, C: 0.8, D: 0.6, E: 0.4, F: 0.2, G: 0.1 };
const DISTANCE_ACCEL = { S: 1.0, A: 1.0, B: 1.0, C: 1.0, D: 1.0, E: 0.6, F: 0.5, G: 0.4 };
const PHASE_DECEL = [-1.2, -0.8, -1.0];
const STEP = 1 / 15; // the game runs races at 15 ticks a second
// Rushing: a 60% chance to end every 3 s, 12 s at most, so it lasts about 4.9 s on average.
const RUSH_SECONDS = 3 * (1 + 0.4 + 0.16 + 0.064);

function toMeters(value) {
  if (typeof value === 'number') return value;
  const parsed = parseInt(String(value ?? '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function groundKey(value) {
  const text = String(value ?? '').toLowerCase().trim();
  if (GROUNDS.includes(text)) return text;
  // JP names: 良 firm, 稍重 good, 重 soft, 不良 heavy. Old Global wording "Yielding" = good.
  if (text === 'yielding') return 'good';
  return STAMINA_DEFAULTS.ground;
}

export function moodKey(value) {
  const text = String(value ?? '').toLowerCase().trim();
  return text in MOODS ? text : STAMINA_DEFAULTS.mood;
}

function surfaceKey(terrain) {
  return /dirt/i.test(String(terrain ?? '')) ? 'dirt' : 'turf';
}

/** Stats over 1200 count half in races. */
export function overcap(stat) {
  return stat > 1200 ? 1200 + Math.floor((stat - 1200) / 2) : stat;
}

/** Undoes overcap: the shown stat that gives this race stat. */
function undoOvercap(raceStat) {
  return raceStat > 1200 ? 1200 + (raceStat - 1200) * 2 : raceStat;
}

/** The course's stat threshold bonus to Speed (up to +20% when every threshold stat is over 900). */
export function thresholdSpeedBonus(thresholds, stats) {
  const names = { speed: 'speed', stamina: 'stamina', power: 'power', guts: 'guts', wit: 'wit', wisdom: 'wit', int: 'wit' };
  const list = (thresholds || []).map((t) => names[String(t).toLowerCase().trim()]).filter(Boolean);
  if (!list.length) return 1;
  const total = list.reduce((sum, stat) => sum + (1 + Math.floor(Math.min(stats[stat] ?? 0, 901) / 300.01)) * 0.05, 0);
  return 1 + total / list.length;
}

/** A heal % (5.5 = one gold) as a number, 0 when missing or nonsense. */
export function healPercent(value) {
  const n = Number(String(value ?? '').replace('%', '').trim());
  return Number.isFinite(n) && n > 0 ? Math.min(n, 100) : 0;
}

/** Sum of recovery skills as a share of max HP. Accepts numbers (0.055) or names (gold, white, unique). */
export function healShare(heals) {
  return (Array.isArray(heals) ? heals : []).reduce((sum, heal) => {
    const share = typeof heal === 'number' ? heal : HEAL_SIZES[String(heal).toLowerCase()];
    return sum + (Number.isFinite(share) && share > 0 ? share : 0);
  }, 0);
}

function slopeAt(elevation, pos) {
  for (const seg of elevation) {
    if (pos >= seg.start && pos < seg.end) {
      const change = Number(seg.change);
      if (Number.isFinite(change)) return change;
      if (/up/i.test(seg.type || seg.label || '')) return 1;
      if (/down/i.test(seg.type || seg.label || '')) return -1;
      return 0;
    }
  }
  return 0;
}

/**
 * Stamina estimate for one course and one style.
 * @param {{ length?: number, distance_meters?: string, elevation?: object[], statThresholds?: string[], terrain?: string }} course
 */
export function estimateStyle(course, styleKey, options = {}) {
  const style = STAMINA_STYLES.find((s) => s.key === styleKey) || STAMINA_STYLES[2];
  const length = toMeters(course?.length ?? course?.distance_meters);
  if (!length) return null;
  const elevation = Array.isArray(course?.elevation) ? course.elevation : [];
  const surface = surfaceKey(course?.terrain);
  const ground = GROUNDS.indexOf(groundKey(options.ground));
  const moodCoef = 1 + 0.02 * MOODS[moodKey(options.mood)];
  const apt = String(options.distanceAptitude || STAMINA_DEFAULTS.distanceAptitude).toUpperCase();

  const base = {
    speed: overcap(num(options.speed, STAMINA_DEFAULTS.speed)) * moodCoef,
    power: overcap(num(options.power, STAMINA_DEFAULTS.power)) * moodCoef,
    guts: overcap(num(options.guts, STAMINA_DEFAULTS.guts)) * moodCoef,
    wit: overcap(num(options.wit, STAMINA_DEFAULTS.wit)) * moodCoef,
  };
  // Thresholds compare stats before the course bonus; assume Stamina clears them too.
  const thresholdBonus = thresholdSpeedBonus(course?.statThresholds, { ...base, stamina: 901 });
  const speed = Math.max(1, base.speed * thresholdBonus + GROUND_SPEED[surface][ground]);
  const power = Math.max(1, base.power + GROUND_POWER[surface][ground]);
  const { guts, wit } = base;

  const baseSpeed = 20 - (length - 2000) / 1000;
  const groundHp = GROUND_HP[surface][ground];
  const gutsMod = 1 + 200 / Math.sqrt(600 * guts);
  const hpRate = (v, late) => (20 * (v - baseSpeed + 12) ** 2) / 144 * groundHp * (late ? gutsMod : 1);
  const distSpeed = DISTANCE_SPEED[apt] ?? 1;
  const distAccel = DISTANCE_ACCEL[apt] ?? 1;
  const witMax = (wit / 5500) * Math.log10(wit * 0.1);
  const witWobble = baseSpeed * (witMax - 0.325) / 100; // average of the per-section random bonus
  const minSpeed = 0.85 * baseSpeed + Math.sqrt(200 * guts) * 0.001;
  // Downhill mode: a Wit roll each second to start (wit × 0.04%), 20% to stop. Use the
  // long-run share of time spent in it.
  const enter = Math.min(1, wit * 0.0004);
  const downhillShare = enter / (enter + 0.2);
  const accelFor = (phase, uphill) =>
    (uphill ? 0.0004 : 0.0006) * Math.sqrt(500 * power) * style.accel[phase] * distAccel;

  const lateStart = (length * 2) / 3;
  const spotStruggle = style.key === 'front' && options.spotStruggle !== false;
  const struggleSeconds = Math.sqrt(700 * guts) * 0.012;
  const struggleSpeed = (500 * guts) ** 0.6 * 0.0001;
  let struggleLeft = spotStruggle ? struggleSeconds : 0;
  let pos = 0;
  let v = 3;
  let hp = 0;
  let time = 0;
  let startDash = true;
  while (pos < lateStart) {
    const phase = pos < length / 6 ? 0 : 1;
    const slope = slopeAt(elevation, pos);
    let target = baseSpeed * style.speed[phase] + witWobble;
    let hpMod = 1;
    if (slope > 0) {
      target = Math.max(minSpeed, target - (slope * 200) / power);
    } else if (slope < 0) {
      target += downhillShare * (0.3 + slope / 10);
      hpMod = 1 - 0.6 * downhillShare;
    }
    const struggling = struggleLeft > 0 && pos >= 150 && pos < (length * 8) / 24;
    if (struggling) {
      target += struggleSpeed;
      hpMod *= 1.4;
      struggleLeft -= STEP;
    }
    let accel;
    if (startDash) {
      target = Math.min(target, 0.85 * baseSpeed);
      accel = accelFor(phase, slope > 0) + 24;
    } else if (v > target) {
      accel = PHASE_DECEL[phase];
    } else {
      accel = accelFor(phase, slope > 0);
    }
    let next = v + accel * STEP;
    next = accel > 0 ? Math.min(next, target) : Math.max(next, target);
    if (!startDash) next = Math.max(next, minSpeed);
    if (startDash && next >= 0.85 * baseSpeed) startDash = false;
    const mid = (v + next) / 2;
    hp += hpRate(mid, false) * hpMod * STEP;
    pos += mid * STEP;
    time += STEP;
    v = next;
  }

  const lateTarget = baseSpeed * style.speed[2] + Math.sqrt(500 * speed) * distSpeed * 0.002;
  const spurtSpeed = (lateTarget + 0.01 * baseSpeed) * 1.05 +
    Math.sqrt(500 * speed) * distSpeed * 0.002 +
    (450 * guts) ** 0.597 * 0.0001;
  const spurtDistance = Math.max(0, length - lateStart - 60);
  const spurtHp = (hpRate(spurtSpeed, true) * spurtDistance) / spurtSpeed;
  const neededHp = hp + spurtHp;

  const heal = healShare(options.heals) + healPercent(options.heal) / 100;
  const maxHp = neededHp / (1 + heal);
  const toStamina = (hpPool) => {
    const raceStamina = Math.max(0, (hpPool - length) / (0.8 * style.hp));
    return Math.ceil(undoOvercap(raceStamina / moodCoef));
  };
  const stamina = toStamina(maxHp);
  // Rushing (×1.6 HP for ~4.9 s in the mid race), shown as an extra on top.
  const midSpeed = baseSpeed * style.speed[1] + witWobble;
  const rushHp = 0.6 * hpRate(midSpeed, false) * RUSH_SECONDS;
  const rushExtra = toStamina((neededHp + rushHp) / (1 + heal)) - stamina;
  const rushChance = Math.min(1, (6.5 / Math.log10(0.1 * wit + 1)) ** 2 / 100);

  return {
    style: style.key,
    name: style.name,
    stamina,
    rushExtra,
    rushChance,
    hpBeforeLate: Math.round(hp),
    hpForSpurt: Math.round(spurtHp),
    maxHp: Math.round(maxHp),
    spurtSpeed: Math.round(spurtSpeed * 100) / 100,
    lateStart: Math.round(lateStart),
    secondsToLate: Math.round(time * 10) / 10,
  };
}

/** Normalized options, with defaults filled in, so callers can show what was assumed. */
export function staminaSettings(options = {}) {
  return {
    speed: num(options.speed, STAMINA_DEFAULTS.speed),
    power: num(options.power, STAMINA_DEFAULTS.power),
    guts: num(options.guts, STAMINA_DEFAULTS.guts),
    wit: num(options.wit, STAMINA_DEFAULTS.wit),
    mood: moodKey(options.mood),
    ground: groundKey(options.ground),
    distanceAptitude: DISTANCE_SPEED[String(options.distanceAptitude || '').toUpperCase()]
      ? String(options.distanceAptitude).toUpperCase()
      : STAMINA_DEFAULTS.distanceAptitude,
    heal: healPercent(options.heal),
    heals: Array.isArray(options.heals) ? options.heals : [],
  };
}

/**
 * Estimates for every style, and the range they span (G, 2026-12-18: show one range,
 * e.g. 800~850, not a table).
 */
export function estimateStamina(course, options = {}) {
  const settings = staminaSettings(options);
  const length = toMeters(course?.length ?? course?.distance_meters);
  if (!length) return null;
  const styles = STAMINA_STYLES.map((style) => ({ ...estimateStyle(course, style.key, settings), short: style.short }));
  const values = styles.map((row) => row.stamina);
  const rush = styles.map((row) => row.rushExtra);
  return {
    length,
    settings,
    styles,
    range: { min: Math.min(...values), max: Math.max(...values) },
    rush: { min: Math.min(...rush), max: Math.max(...rush) },
  };
}

/** "1050", "Any" when Stamina doesn't matter, or "2000+" past the stat cap. */
export function formatStamina(value) {
  if (!Number.isFinite(value)) return '—';
  if (value <= 0) return 'Any';
  if (value > STAT_CAP) return `${STAT_CAP}+`;
  return String(Math.ceil(value / 10) * 10);
}

/** "800~850" (rounded up to 10), one number when they match, "Any" when none is needed. */
export function formatStaminaRange(min, max) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return '—';
  if (max <= 0) return 'Any';
  const lo = min <= 0 ? '0' : formatStamina(min);
  const hi = formatStamina(max);
  if (lo === hi) return hi;
  if (lo === `${STAT_CAP}+`) return lo;
  return `${lo}~${hi}`;
}

/** A maps.json row (plus an optional race's own distance) as the course shape estimateStamina takes. */
export function courseFromRawMap(rawMap, distanceOverride = null) {
  if (!rawMap || typeof rawMap !== 'object') return null;
  const length = toMeters(distanceOverride ?? rawMap.distance_meters);
  if (!length) return null;
  const thresholds = rawMap.stat_thresholds ?? rawMap.stat_treshold ?? rawMap.stat_threshold ?? '';
  return {
    length,
    terrain: rawMap.terrain || '',
    elevation: Array.isArray(rawMap.elevation) ? rawMap.elevation : [],
    statThresholds: Array.isArray(thresholds)
      ? thresholds
      : String(thresholds).split(/\s*[&,/]\s*/).map((t) => t.trim()).filter(Boolean),
  };
}

function capitalize(text) {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** One line naming what the estimate assumed, e.g. "Speed 1600 · Power 1300 · ... · Firm". */
export function staminaAssumptions(settings, { showGround = true } = {}) {
  return [
    `Speed ${settings.speed}`,
    `Power ${settings.power}`,
    `Guts ${settings.guts}`,
    `Wit ${settings.wit}`,
    `${capitalize(settings.mood)} mood`,
    `${settings.distanceAptitude} distance`,
    showGround ? capitalize(settings.ground) : null,
    settings.heal ? `${settings.heal}% heals` : 'no heals',
  ].filter(Boolean).join(' · ');
}

/** Discord embed field for /map: one range across the running styles (G, 2026-12-18). */
export function buildStaminaField(course, options = {}) {
  if (String(options.ground ?? '').toLowerCase() === 'any') return buildAnyGroundStaminaField(course, options);
  const result = course ? estimateStamina(course, options) : null;
  if (!result) return null;
  return staminaFieldFrom(result.range, result.rush.max, staminaAssumptions(result.settings));
}

function staminaFieldFrom(range, rushMax, assumptions, extraLine = null) {
  const rush = Math.round(rushMax / 10) * 10;
  const value = [
    `**${formatStaminaRange(range.min, range.max)}**`,
    `-# ${assumptions}`,
    extraLine ? `-# ${extraLine}` : null,
    `-# Rough minimum for a full last spurt in a clean race${rush > 0 ? `; getting rushed adds up to ${rush}` : ''}.`,
  ].filter(Boolean).join('\n');
  return { name: 'Stamina estimate', value: value.slice(0, 1024), inline: false };
}

/**
 * For courses whose ground is random (League of Heroes): one range across the styles and every
 * ground, plus a line splitting dry (Firm/Good) from wet (Soft/Heavy), since wet ground costs more.
 */
function buildAnyGroundStaminaField(course, options = {}) {
  if (!course) return null;
  const byGround = GROUNDS.map((ground) => estimateStamina(course, { ...options, ground }));
  if (byGround.some((result) => !result)) return null;
  const span = (results) => ({
    min: Math.min(...results.map((r) => r.range.min)),
    max: Math.max(...results.map((r) => r.range.max)),
  });
  const dry = span(byGround.slice(0, 2));
  const wet = span(byGround.slice(2));
  const assumptions = staminaAssumptions(byGround[0].settings, { showGround: false });
  return staminaFieldFrom(
    span(byGround),
    Math.max(...byGround.map((r) => r.rush.max)),
    assumptions,
    `Firm/Good ${formatStaminaRange(dry.min, dry.max)} · Soft/Heavy ${formatStaminaRange(wet.min, wet.max)}`,
  );
}
