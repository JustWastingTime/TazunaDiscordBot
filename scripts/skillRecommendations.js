// Skill recommendations for one course, for the admin skill visualizer.
//
// G's rules (2026-12-12):
// - Acceleration skills are good when they trigger right at the start of the late race.
// - Target speed skills are good when they trigger before the late race, because the
//   boost is still running when the late race starts and carries over into it.
// - Current speed skills are good almost anywhere, so they use the acceleration window,
//   on their own tab (G, 2026-12-13).
// - A skill whose as-soon-as-possible box starts before the window but runs into it is
//   still listed at 0%: if its other conditions (position, say) are only met late, it can
//   land in the window (G, 2026-12-13, e.g. Moving Past, and Beyond; Red Shift/LP1211-M).
// Windows are a share of course length, because skill durations scale with it (G, later
// on 2026-12-12). Defaults (G, 2026-12-16): target speed from 7% before the late race up to
// it; acceleration 3% before to 3% after; current speed 7% before to 10% after.
// Scores (G, 2026-12-16):
// - acceleration: how useful, not just "in the window". 100% from the window start up to the
//   late-race start, then less the later it fires, down to 0 at the window end.
// - target speed: chance the boost is still running when the late race starts (carries over).
// - current speed: chance it fires in its window.
//
// Where a skill fires comes from its activation_map, through the same resolver the
// Discord skill command uses to draw course charts.
import { resolveSkillActivationOverlay } from './skillCourseMap.js';

const STYLES = ['Front Runner', 'Pace Chaser', 'Late Surger', 'End Closer'];
/** Window sizes as fractions of course length. */
export const DEFAULT_WINDOWS = Object.freeze({
  targetBefore: 0.07,
  accelBefore: 0.03,
  accelAfter: 0.03,
  currentBefore: 0.07,
  currentAfter: 0.10,
});
const FALLBACK_DURATION = 3;

function lower(value) {
  return String(value ?? '').toLowerCase();
}

function toMeters(value) {
  if (typeof value === 'number') return value;
  const parsed = parseInt(String(value ?? '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Which speed effects an effect line gives the skill user. Debuffs ("reduces …") don't count. */
export function effectKinds(description) {
  const text = lower(description);
  const kinds = [];
  // Only the "increase" clauses: "Increases current speed by 0.35 and acceleration by 0.1".
  for (const clause of text.split(/(?=\b(?:increases?|reduces?|reduce|decreases?|lowers?)\b)/)) {
    if (!/^increases?\b/.test(clause.trim())) continue;
    if (/\b(?:of|for) all umas?\b|\bumas? (?:ahead|behind)\b/.test(clause)) continue;
    if (/target\s*speed/.test(clause) && !kinds.includes('target')) kinds.push('target');
    if (/current\s*speed/.test(clause) && !kinds.includes('current')) kinds.push('current');
    if (/acceleration/.test(clause) && !kinds.includes('accel')) kinds.push('accel');
  }
  return kinds;
}

/** Base duration in seconds ("for 3.0s", "for ~5.0s"), or null. */
export function effectDuration(description) {
  const match = String(description ?? '').match(/for\s*~?\s*(\d+(?:\.\d+)?)\s*s?\b/i);
  const seconds = match ? Number(match[1]) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function effectValue(description, kind) {
  const word = kind === 'accel' ? 'acceleration' : kind === 'current' ? 'current\\s*speed' : 'target\\s*speed';
  const match = String(description ?? '').match(new RegExp(`${word}\\s+by\\s+(\\d+(?:\\.\\d+)?)`, 'i'));
  return match ? Number(match[1]) : null;
}

export function runningStyles(conditions) {
  const found = new Set();
  for (const line of conditions || []) {
    for (const style of STYLES) if (String(line).includes(style)) found.add(style);
  }
  return [...found];
}

const FIELD = 9;

/**
 * Champions Meet places (1–9) a skill's position conditions allow, or null when it has none.
 * Reads "4th to 7th (CM), 5th to 10th (TT)", "1st", "Position >= 2", "2nd or worse",
 * "First 30% of the pack"; skips gaps in meters or lengths, favorites and OR lines.
 * The dashboard turns these into odds per running style (G, 2026-12-16).
 */
export function cmPositions(conditions) {
  let allowed = null;
  const keep = (from, to) => {
    const lo = Math.max(1, Math.min(FIELD, from));
    const hi = Math.max(lo, Math.min(FIELD, to));
    const range = new Set();
    for (let place = lo; place <= hi; place += 1) range.add(place);
    allowed = allowed ? new Set([...allowed].filter((place) => range.has(place))) : range;
  };
  for (const raw of conditions || []) {
    const line = String(raw);
    if (/\bOR\b/.test(line) || /favorite|length|\dm\b|m (?:behind|ahead)|rushed|blocked|behind another|in front of|enemy|excluding/i.test(line)) continue;
    const pack = line.match(/\b(first|last)\s+(\d+)%\s+of the pack/i);
    if (pack) {
      const count = Math.max(1, Math.ceil((FIELD * Number(pack[2])) / 100));
      if (pack[1].toLowerCase() === 'first') keep(1, count);
      else keep(FIELD - count + 1, FIELD);
      continue;
    }
    const cm = line.split(/\(CM\)/i)[0];
    const atLeast = cm.match(/position\s*>=\s*(\d+)|≥\s*(\d+)(?:st|nd|rd|th)\s*place|(\d+)(?:st|nd|rd|th)\s+or worse/i);
    if (atLeast) {
      keep(Number(atLeast[1] || atLeast[2] || atLeast[3]), FIELD);
      continue;
    }
    const range = cm.match(/(\d+)(?:st|nd|rd|th)(?:\s*to\s*(\d+)(?:st|nd|rd|th))?/i);
    if (range) keep(Number(range[1]), Number(range[2] || range[1]));
  }
  return allowed ? [...allowed].sort((a, b) => a - b) : null;
}

/** Late-race start, base speed and how far a skill's duration carries, for one course. */
export function courseTiming(mapData) {
  const length = Number(mapData?.length) || 0;
  const zones = mapData?.zones || [];
  const late = zones.find((zone) => lower(zone.label).includes('late'));
  const spurt = zones.find((zone) => lower(zone.label).includes('spurt'));
  const lateStart = Math.round(late?.start ?? (length * 2) / 3);
  // Game formula: base speed is 20 m/s at 2000m, 1 m/s slower per extra 1000m.
  const baseSpeed = 20 - (length - 2000) / 1000;
  return {
    length,
    lateStart,
    lastSpurtStart: spurt ? Math.round(spurt.start) : null,
    baseSpeed: Math.round(baseSpeed * 100) / 100,
    // Skill durations scale with course length (base seconds × length / 1000).
    durationScale: length / 1000,
  };
}

/** Meters the effect stays on once it fires: duration × length/1000 × base speed. */
export function effectSpan(durationSeconds, timing) {
  const seconds = (durationSeconds || FALLBACK_DURATION) * timing.durationScale;
  return Math.round(seconds * timing.baseSpeed);
}

/** Merge touching boxes so a window split at layout boundaries reads as one range. */
function mergeRanges(ranges) {
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const out = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else out.push({ start: range.start, end: range.end });
  }
  return out;
}

/**
 * Where an effect fires. ASAP boxes and lines fire at their first point; random boxes
 * fire anywhere in their union with even odds. A point firing also carries `reach`, the
 * ASAP boxes it could still fire in if its other conditions are met late.
 */
export function firingFor(markers, effectNumber) {
  const mine = (markers || []).filter((marker) => {
    if (marker.trigger_behavior === 'precondition') return false;
    if (Array.isArray(marker.effects) && marker.effects.length && !marker.effects.includes(effectNumber)) return false;
    return marker.type === 'box' || marker.type === 'line';
  });
  if (!mine.length) return null;
  const points = mine
    .filter((marker) => marker.type === 'line' || marker.trigger_behavior !== 'random')
    .map((marker) => (marker.type === 'line' ? marker.distance : marker.start));
  if (points.length) {
    const reach = mergeRanges(mine
      .filter((marker) => marker.type === 'box' && marker.trigger_behavior !== 'random')
      .map((marker) => ({ start: Math.round(marker.start), end: Math.round(marker.end) })));
    return { mode: 'point', at: Math.round(Math.min(...points)), reach };
  }
  const ranges = mergeRanges(mine.map((marker) => ({ start: Math.round(marker.start), end: Math.round(marker.end) })));
  if (!ranges.length) return null;
  return { mode: 'random', ranges };
}

/**
 * Percent chance (0–100) that the firing point lands inside the window.
 * A window with `endExclusive` doesn't count a skill that fires exactly at its end.
 */
export function chanceInWindow(firing, window) {
  if (!firing || window.end <= window.start) return 0;
  if (firing.mode === 'point') {
    const beforeEnd = window.endExclusive ? firing.at < window.end : firing.at <= window.end;
    return firing.at >= window.start && beforeEnd ? 100 : 0;
  }
  const total = firing.ranges.reduce((sum, r) => sum + (r.end - r.start), 0);
  if (!total) return 0;
  const hit = firing.ranges.reduce((sum, r) => sum + Math.max(0, Math.min(r.end, window.end) - Math.max(r.start, window.start)), 0);
  return Math.round((hit / total) * 100);
}

/**
 * True when a point firing misses the window but one of its ASAP boxes runs into it,
 * so it can still land there if it fires late.
 */
export function canReachWindow(firing, window) {
  if (firing?.mode !== 'point' || !Array.isArray(firing.reach)) return false;
  return firing.reach.some((range) => range.end > window.start && range.start < window.end);
}

/** Clamp a fraction-of-course setting to something sensible (0–50%). */
export function windowSettings(input = {}) {
  const pick = (key) => {
    const value = Number(input[key]);
    return Number.isFinite(value) ? Math.max(0, Math.min(0.5, value)) : DEFAULT_WINDOWS[key];
  };
  return Object.fromEntries(Object.keys(DEFAULT_WINDOWS).map((key) => [key, pick(key)]));
}

/**
 * The window a skill must fire in for G's rules, as a share of course length.
 * target: from `targetBefore` of the course before the late race, up to (not at) its start,
 *   so the boost is already running when the late race begins.
 * accel: from `accelBefore` before the late-race start to `accelAfter` after it.
 * current: from `currentBefore` before to `currentAfter` after.
 */
export function ruleWindow(rule, timing, windows = DEFAULT_WINDOWS) {
  const { length, lateStart } = timing;
  const setting = (key) => windows[key] ?? DEFAULT_WINDOWS[key];
  if (rule === 'target') {
    return { start: Math.max(0, Math.round(lateStart - length * setting('targetBefore'))), end: lateStart, endExclusive: true };
  }
  const [before, after] = rule === 'current' ? ['currentBefore', 'currentAfter'] : ['accelBefore', 'accelAfter'];
  return {
    start: Math.max(0, Math.round(lateStart - length * setting(before))),
    end: Math.min(length, Math.round(lateStart + length * setting(after))),
  };
}

/**
 * Where a target speed skill must fire for its boost to still be running at the late-race
 * start: inside its window and no more than `span` meters before the late race.
 */
export function carryWindow(window, lateStart, span) {
  return { start: Math.max(window.start, Math.round(lateStart - span)), end: lateStart, endExclusive: true };
}

/** How useful an acceleration firing at `at` is (0–1): full up to the late-race start, then less. */
export function accelValueAt(at, window, lateStart) {
  if (at < window.start || at > window.end) return 0;
  if (at <= lateStart) return 1;
  const tail = window.end - lateStart;
  return tail > 0 ? Math.max(0, 1 - (at - lateStart) / tail) : 0;
}

/** Average acceleration value (0–100) over where a skill fires. */
export function accelScore(firing, window, lateStart) {
  if (!firing) return 0;
  if (firing.mode === 'point') return Math.round(accelValueAt(firing.at, window, lateStart) * 100);
  const total = firing.ranges.reduce((sum, r) => sum + (r.end - r.start), 0);
  if (!total) return 0;
  const tail = window.end - lateStart;
  let value = 0;
  for (const range of firing.ranges) {
    // Full value from the window start to the late-race start.
    value += Math.max(0, Math.min(range.end, lateStart) - Math.max(range.start, window.start));
    // Then a straight drop to 0 at the window end: integrate 1 - (x - late) / tail.
    const a = Math.max(range.start, lateStart);
    const b = Math.min(range.end, window.end);
    if (tail > 0 && b > a) value += (b - a) - ((b - lateStart) ** 2 - (a - lateStart) ** 2) / (2 * tail);
  }
  return Math.round((value / total) * 100);
}

/**
 * The % a pick shows: accel = how useful, target = chance it carries over into the late race,
 * current = chance it fires in its window. Also the range that score is about, for "can it
 * still land there if it fires late".
 */
export function ruleScore(rule, firing, window, timing, span) {
  if (rule === 'accel') return { chance: accelScore(firing, window, timing.lateStart), area: window };
  if (rule === 'target') {
    const area = carryWindow(window, timing.lateStart, span);
    return { chance: chanceInWindow(firing, area), area };
  }
  return { chance: chanceInWindow(firing, window), area: window };
}

function ruleFor(kind) {
  return kind === 'target' || kind === 'current' ? kind : 'accel';
}

const RARITY_ORDER = { unique: 0, evo: 1, rare: 2, normal: 3 };

/**
 * A unique skill can be used through inheritance only if it has an inherited version.
 * Weaker base forms (e.g. "Feel the Burn!" under "Let's Pump Some Iron!") have none,
 * so they're never worth recommending (G, 2026-12-12).
 */
export function isUninheritableUnique(skill) {
  if (String(skill?.rarity || '').toLowerCase() !== 'unique') return false;
  return !(skill.effect || []).some((effect) => String(effect?.inherited || '').trim());
}

/**
 * Recommendations for every skill in `skills` on one course.
 * `cm` carries `track` (distance type, terrain, …) so distance and terrain gates apply.
 */
export function recommendSkills(skills, cm, mapData, options = {}) {
  const timing = courseTiming(mapData);
  const windows = windowSettings(options.windows);
  const recommendations = [];
  // Skills of a rule's kind that miss its window or don't work here at all, so the page can
  // still find them by search and show why (G, 2026-12-16: cross out the ones that don't work).
  const others = [];
  let notOnCourse = 0;
  let considered = 0;
  for (const skill of skills || []) {
    if (!skill?.skill_name || !Array.isArray(skill.effect)) continue;
    if (isUninheritableUnique(skill)) continue;
    const effects = skill.effect.map((effect, index) => ({ effect, number: index + 1, kinds: effectKinds(effect?.description) }));
    if (!effects.some((item) => item.kinds.length)) continue;
    considered += 1;
    const base = {
      skill: skill.skill_name,
      rarity: skill.rarity || '',
      category: skill.category || '',
      gametoraId: skill.gametora_id || null,
      horse: skill.horse || null,
      styles: runningStyles(skill.effect.flatMap((item) => item?.conditions || [])),
    };
    const rules = [...new Set(effects.flatMap((item) => item.kinds.map(ruleFor)))];
    const overlay = resolveSkillActivationOverlay(skill, cm, mapData);
    if (overlay.doesNotWork) {
      notOnCourse += 1;
      for (const rule of rules) others.push({ ...base, rule, status: 'off', reasons: overlay.reasons || [] });
      continue;
    }
    if (!overlay.markers?.length) continue;

    // Every effect of each rule's kind, scored. Skills like Mission: Triumph have two versions
    // (downhill, and not); the best one drives the %, all of them are listed (G, 2026-12-16).
    const byRuleAll = new Map();
    for (const { effect, number, kinds } of effects) {
      if (!kinds.length) continue;
      const firing = firingFor(overlay.markers, number);
      const duration = effectDuration(effect.description);
      const span = effectSpan(duration, timing);
      // Uniques are usually taken inherited, which runs shorter (G, 2026-12-16).
      const inheritedDuration = effectDuration(effect.inherited);
      const inheritedSpan = inheritedDuration ? effectSpan(inheritedDuration, timing) : null;
      for (const kind of kinds) {
        const rule = ruleFor(kind);
        if (!byRuleAll.has(rule)) byRuleAll.set(rule, []);
        const list = byRuleAll.get(rule);
        const same = list.find((item) => item.effect === number);
        if (same) {
          same.kinds.push(kind);
          continue;
        }
        const window = ruleWindow(rule, timing, windows);
        const { chance, area } = firing ? ruleScore(rule, firing, window, timing, span) : { chance: 0, area: window };
        // Fires before the scored range, but an ASAP box runs into it: lands there only if it fires late.
        const possible = Boolean(firing) && chance <= 0 && firing.mode === 'point' && firing.at < area.start && canReachWindow(firing, area);
        list.push({
          rule,
          kinds: [kind],
          effect: number,
          chance,
          possible,
          firing,
          window,
          span,
          duration,
          inheritedSpan,
          inheritedDuration,
          // Target speed: chance the inherited (shorter) boost still carries over.
          inheritedChance: rule === 'target' && inheritedSpan != null && firing
            ? chanceInWindow(firing, carryWindow(window, timing.lateStart, inheritedSpan))
            : null,
          value: effectValue(effect.description, kind),
          description: effect.description || '',
          inherited: effect.inherited || '',
          conditions: (effect.conditions || []).map(String),
          styles: runningStyles(effect.conditions),
          positions: cmPositions(effect.conditions),
        });
      }
    }
    const byRule = new Map();
    for (const [rule, list] of byRuleAll) {
      let best = null;
      for (const item of list) {
        if (!item.firing || (item.chance <= 0 && !item.possible)) continue;
        if (!best || item.chance > best.chance || (item.chance === best.chance && best.possible && !item.possible)) best = item;
      }
      if (!best) continue;
      if (list.length > 1) {
        best = {
          ...best,
          variants: list.map((item) => ({
            effect: item.effect,
            // The conditions only this version has ("Downhill"), to tell them apart.
            only: item.conditions.filter((line) => !list.every((other) => other.conditions.includes(line))),
            description: item.description,
            inherited: item.inherited,
            conditions: item.conditions,
            firing: item.firing,
            chance: item.chance,
            possible: item.possible,
            span: item.span,
            inheritedSpan: item.inheritedSpan,
            inheritedChance: item.inheritedChance,
            positions: item.positions,
          })),
        };
      }
      byRule.set(rule, best);
    }
    for (const rule of rules) if (!byRule.has(rule)) others.push({ ...base, rule, status: 'miss', reasons: [] });
    for (const hit of byRule.values()) {
      recommendations.push({
        skill: skill.skill_name,
        rarity: skill.rarity || '',
        category: skill.category || '',
        gametoraId: skill.gametora_id || null,
        horse: skill.horse || null,
        ...hit,
      });
    }
  }
  recommendations.sort((a, b) =>
    b.chance - a.chance
    || (RARITY_ORDER[a.rarity] ?? 9) - (RARITY_ORDER[b.rarity] ?? 9)
    || (b.value ?? 0) - (a.value ?? 0)
    || a.skill.localeCompare(b.skill));
  return {
    timing,
    windows,
    ruleWindows: {
      accel: ruleWindow('accel', timing, windows),
      current: ruleWindow('current', timing, windows),
      target: ruleWindow('target', timing, windows),
    },
    considered,
    notOnCourse,
    recommendations,
    others: others.sort((a, b) => (a.status === b.status ? 0 : a.status === 'miss' ? -1 : 1)
      || (RARITY_ORDER[a.rarity] ?? 9) - (RARITY_ORDER[b.rarity] ?? 9)
      || a.skill.localeCompare(b.skill)),
  };
}

/** A CM-shaped context for a bare course pick, so distance/terrain gates still apply. */
export function cmContextFromMap(rawMap) {
  if (!rawMap) return null;
  const meters = toMeters(rawMap.distance_meters);
  let distanceType = '';
  if (meters) distanceType = meters <= 1400 ? 'Sprint' : meters <= 1800 ? 'Mile' : meters <= 2400 ? 'Medium' : 'Long';
  return {
    track: {
      racetrack: rawMap.racetrack || '',
      terrain: rawMap.terrain || '',
      distance_type: distanceType,
      distance_meters: rawMap.distance_meters || '',
      direction: rawMap.direction || '',
    },
  };
}

/**
 * Course rows the dashboard draws as bars: phases, straights/corners, slopes (with their
 * grade, so the page can draw the height profile like the bot's chart) and position keep ends.
 */
export function courseRows(mapData) {
  const pick = (rows, withType) => (rows || []).map((row) => {
    const out = { start: Math.round(row.start), end: Math.round(row.end), label: String(row.label || '') };
    if (withType) {
      out.type = String(row.type || lower(row.label));
      const change = Number(row.change);
      if (Number.isFinite(change)) out.change = change;
    }
    return out;
  });
  const scale = Number(mapData?.elevationScale);
  return {
    zones: pick(mapData?.zones),
    layout: pick(mapData?.layout),
    elevation: pick(mapData?.elevation, true),
    elevationScale: Number.isFinite(scale) && scale > 0 ? scale : null,
    positionKeepEnds: (mapData?.positionKeepEnds || []).map((value) => Math.round(Number(value))).filter(Number.isFinite),
  };
}

/**
 * Where one skill can fire on a course, for drawing on the dashboard's course bars.
 * Touching boxes with the same behavior and effects are merged.
 */
export function skillMarkersOnCourse(skill, cm, mapData) {
  const overlay = resolveSkillActivationOverlay(skill, cm, mapData);
  const groups = new Map();
  const lines = [];
  for (const marker of overlay.markers || []) {
    if (marker.type === 'line') {
      lines.push({ type: 'line', at: Math.round(marker.distance) });
      continue;
    }
    if (marker.type !== 'box') continue;
    const behavior = marker.trigger_behavior || 'asap';
    const effects = Array.isArray(marker.effects) ? [...marker.effects].sort() : [];
    const key = `${behavior}|${effects.join(',')}`;
    if (!groups.has(key)) groups.set(key, { behavior, effects, ranges: [] });
    groups.get(key).ranges.push({ start: Math.round(marker.start), end: Math.round(marker.end) });
  }
  const boxes = [];
  for (const group of groups.values()) {
    for (const range of mergeRanges(group.ranges)) boxes.push({ type: 'box', behavior: group.behavior, effects: group.effects, ...range });
  }
  boxes.sort((a, b) => a.start - b.start);
  return {
    shouldShowChart: Boolean(overlay.shouldShowChart),
    doesNotWork: Boolean(overlay.doesNotWork),
    reasons: overlay.reasons || [],
    markers: [...boxes, ...lines],
  };
}

/**
 * What a skill does, as tab-style types: accel, current, target, recovery, debuff, other.
 * Used by the visualizer's All and Recovery tabs, which list skills without a % (G, 2026-12-15),
 * so players who don't remember a skill's category can still find it.
 */
export function skillTypes(skill) {
  const category = lower(skill?.category);
  if (category.includes('debuff')) return ['debuff'];
  const types = new Set();
  for (const effect of skill?.effect || []) {
    const text = lower(effect?.description);
    for (const kind of effectKinds(text)) types.add(kind);
    if (/\brecovers?\b[^.]*\bhp\b|\brestores?\b[^.]*\bhp\b/.test(text)) types.add('recovery');
  }
  if (!types.size) types.add(category.includes('recovery') ? 'recovery' : 'other');
  return ['accel', 'current', 'target', 'recovery', 'other'].filter((type) => types.has(type));
}

/**
 * Every skill that works on this course and has a place where it fires, for the All and
 * Recovery tabs, sorted by where they fire, then the ones that don't work here (`off`,
 * with reasons). Own negative skills, uniques with no inherited version and passive
 * stat bonuses (no place on the course) are left out.
 */
export function browseSkills(skills, cm, mapData) {
  const out = [];
  const off = [];
  for (const skill of skills || []) {
    if (!skill?.skill_name || !Array.isArray(skill.effect) || !skill.effect.length) continue;
    if (lower(skill.category).includes('negative') || isUninheritableUnique(skill)) continue;
    const overlay = resolveSkillActivationOverlay(skill, cm, mapData);
    if (overlay.doesNotWork) {
      // Listed at the end, crossed out on the page, with why.
      off.push({
        skill: skill.skill_name,
        rarity: skill.rarity || '',
        category: skill.category || '',
        gametoraId: skill.gametora_id || null,
        horse: skill.horse || null,
        types: skillTypes(skill),
        firing: null,
        off: true,
        reasons: overlay.reasons || [],
        description: skill.effect[0]?.description || '',
        inherited: skill.effect[0]?.inherited || '',
        conditions: [],
        styles: runningStyles(skill.effect.flatMap((item) => item?.conditions || [])),
      });
      continue;
    }
    if (!overlay.markers?.length) continue;
    // Where the first effect with a place fires; that's the one the list sorts by.
    let firing = null;
    let effectIndex = 0;
    for (let i = 0; i < skill.effect.length && !firing; i += 1) {
      firing = firingFor(overlay.markers, i + 1);
      effectIndex = i;
    }
    if (!firing) continue;
    const effect = skill.effect[effectIndex] || {};
    out.push({
      skill: skill.skill_name,
      rarity: skill.rarity || '',
      category: skill.category || '',
      gametoraId: skill.gametora_id || null,
      horse: skill.horse || null,
      types: skillTypes(skill),
      firing,
      description: effect.description || '',
      inherited: effect.inherited || '',
      conditions: (effect.conditions || []).map(String),
      styles: runningStyles(skill.effect.flatMap((item) => item?.conditions || [])),
    });
  }
  const at = (item) => (item.firing.mode === 'point' ? item.firing.at : item.firing.ranges[0].start);
  out.sort((a, b) => at(a) - at(b)
    || (RARITY_ORDER[a.rarity] ?? 9) - (RARITY_ORDER[b.rarity] ?? 9)
    || a.skill.localeCompare(b.skill));
  off.sort((a, b) => a.skill.localeCompare(b.skill));
  return [...out, ...off];
}
