// Skill visualizer recommendations: G's late-race rules for acceleration,
// target speed and current speed skills.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isUninheritableUnique,
  accelScore,
  canReachWindow,
  carryWindow,
  chanceInWindow,
  cmPositions,
  courseTiming,
  effectDuration,
  effectKinds,
  firingFor,
  recommendSkills,
  ruleWindow,
} from '../scripts/skillRecommendations.js';
import { startTestServer } from './helpers.js';

// The window sizes before G's 2026-12-16 defaults, so older expectations keep their meaning.
const WIDE = { targetBefore: 0.1, accelBefore: 0.05, accelAfter: 0.1, currentBefore: 0.05, currentAfter: 0.1 };

const map = {
  length: 2400,
  layout: [
    { start: 0, end: 1200, label: 'Straight' },
    { start: 1200, end: 1500, label: 'Corner 3' },
    { start: 1500, end: 1800, label: 'Corner 4' },
    { start: 1800, end: 2400, label: 'Straight' },
  ],
  elevation: [{ start: 0, end: 2400, label: 'Flat', type: 'flat' }],
  zones: [
    { start: 0, end: 400, label: 'Early Race' },
    { start: 400, end: 1600, label: 'Mid Race' },
    { start: 1600, end: 2000, label: 'Late Race' },
    { start: 2000, end: 2400, label: 'Last spurt' },
  ],
};

function skill(name, description, trigger) {
  return {
    skill_name: name,
    rarity: 'rare',
    category: 'goldenvelocity',
    effect: [{ description, conditions: [] }],
    activation_map: { show_chart: true, triggers: [trigger] },
  };
}

describe('effect parsing', () => {
  test('finds speed effects and skips debuffs', () => {
    assert.deepEqual(effectKinds('Increases current speed by 0.35 and acceleration by 0.1 for 5.0s.'), ['current', 'accel']);
    assert.deepEqual(effectKinds('Increases target speed by 0.35 and increase acceleration by 0.1 for 4.0s.'), ['target', 'accel']);
    assert.deepEqual(effectKinds('Reduces current speed of all umas ahead by 0.15.'), []);
    assert.deepEqual(effectKinds('Recover HP by 5.5%'), []);
    assert.deepEqual(effectKinds('Increases lane movement speed by 0.02 for 3.0s.'), []);
    assert.equal(effectDuration('Increases target speed by 0.15 for ~5.0s (based on HP).'), 5);
    assert.equal(effectDuration('Increases acceleration by 0.2 for 3.0.'), 3);
  });

  test('uniques without an inherited version are not inheritable', () => {
    assert.equal(isUninheritableUnique({ rarity: 'unique', effect: [{ description: 'x' }] }), true);
    assert.equal(isUninheritableUnique({ rarity: 'unique', effect: [{ description: 'x', inherited: 'y' }] }), false);
    assert.equal(isUninheritableUnique({ rarity: 'rare', effect: [{ description: 'x' }] }), false);
  });

  test('course timing uses the Late Race zone and length-scaled durations', () => {
    const timing = courseTiming(map);
    assert.equal(timing.lateStart, 1600);
    assert.equal(timing.baseSpeed, 19.6);
    assert.equal(timing.durationScale, 2.4);
  });
});

describe('windows', () => {
  const timing = courseTiming(map);
  test('ASAP fires at its first point', () => {
    const firing = firingFor([
      { type: 'box', start: 1600, end: 1800, trigger_behavior: 'asap' },
      { type: 'box', start: 1800, end: 2400, trigger_behavior: 'asap' },
    ], 1);
    assert.deepEqual(firing, { mode: 'point', at: 1600, reach: [{ start: 1600, end: 2400 }] });
    assert.equal(chanceInWindow(firing, ruleWindow('accel', timing, WIDE)), 100);
    // Target speed must fire before the late race, not right at its start.
    assert.equal(chanceInWindow(firing, ruleWindow('target', timing)), 0);
    // And it can't wait its way back into the target window either.
    assert.equal(canReachWindow(firing, ruleWindow('target', timing)), false);
  });

  test('an ASAP box that runs into the window can still land there late', () => {
    const firing = firingFor([{ type: 'box', start: 825, end: 1067, trigger_behavior: 'asap' }], 1);
    assert.equal(chanceInWindow(firing, { start: 987, end: 1227 }), 0);
    assert.equal(canReachWindow(firing, { start: 987, end: 1227 }), true);
    assert.equal(canReachWindow(firing, { start: 1100, end: 1227 }), false);
  });

  test('windows are a share of course length', () => {
    // 2400m, late race at 1600. G's defaults: target 7% before (168m), accel 3% either side
    // (72m), current 7% before to 10% after (168m, 240m).
    assert.deepEqual(ruleWindow('target', timing), { start: 1432, end: 1600, endExclusive: true });
    assert.deepEqual(ruleWindow('accel', timing), { start: 1528, end: 1672 });
    assert.deepEqual(ruleWindow('current', timing), { start: 1432, end: 1840 });
    assert.deepEqual(ruleWindow('accel', timing, { accelBefore: 0, accelAfter: 0.05 }), { start: 1600, end: 1720 });
  });

  test('random boxes give a partial chance; preconditions are ignored', () => {
    const firing = firingFor([
      { type: 'box', start: 1500, end: 1700, trigger_behavior: 'random' },
      { type: 'box', start: 0, end: 2400, trigger_behavior: 'precondition' },
    ], 1);
    assert.deepEqual(firing, { mode: 'random', ranges: [{ start: 1500, end: 1700 }] });
    // accel window 1480–1840 covers all of it.
    assert.equal(chanceInWindow(firing, ruleWindow('accel', timing, WIDE)), 100);
    // target window 1360–1600 covers 100 of 200m.
    assert.equal(chanceInWindow(firing, ruleWindow('target', timing, WIDE)), 50);
  });

  test('acceleration is worth less the later it fires after the late-race start', () => {
    const window = { start: 1528, end: 1672 };
    const at = (point) => accelScore({ mode: 'point', at: point }, window, 1600);
    assert.equal(at(1540), 100);
    assert.equal(at(1600), 100);
    assert.equal(at(1636), 50);
    assert.equal(at(1672), 0);
    assert.equal(at(1700), 0);
    // Random over the part after the late-race start averages half.
    assert.equal(accelScore({ mode: 'random', ranges: [{ start: 1600, end: 1672 }] }, window, 1600), 50);
    // Half full value, half the falling part (average 0.5): 75%.
    assert.equal(accelScore({ mode: 'random', ranges: [{ start: 1528, end: 1672 }] }, window, 1600), 75);
  });

  test('target speed only counts if the boost is still running at the late-race start', () => {
    const window = { start: 1432, end: 1600, endExclusive: true };
    // A 100m boost has to fire from 1500 on.
    assert.deepEqual(carryWindow(window, 1600, 100), { start: 1500, end: 1600, endExclusive: true });
    // A long boost is capped by the window.
    assert.deepEqual(carryWindow(window, 1600, 400), window);
  });

  test('other effects of a multi-effect skill are left out', () => {
    assert.equal(firingFor([{ type: 'box', start: 0, end: 100, trigger_behavior: 'asap', effects: [2] }], 1), null);
  });
});

describe('recommendSkills', () => {
  const late = { type: 'box', target: 'layout', phase: 'late_and_beyond', trigger_behavior: 'asap' };
  const finalCorner = { type: 'box', target: 'layout', match: 'corner', select: 'last', trigger_behavior: 'asap' };
  const midRace = { type: 'box', target: 'layout', phase: 'mid', trigger_behavior: 'asap' };
  const earlyStraight = { type: 'box', target: 'layout', match: 'straight', select: 'first', trigger_behavior: 'random' };
  const skills = [
    skill('Late Accel', 'Increases acceleration by 0.4 for 3.0s.', late),
    skill('Corner Accel', 'Increases acceleration by 0.4 for 3.0s.', finalCorner),
    skill('Corner Velocity', 'Increases target speed by 0.35 for 5.0s.', finalCorner),
    skill('Late Current', 'Increases current speed by 0.35 for 3.0s.', late),
    skill('Late Velocity', 'Increases target speed by 0.35 for 3.0s.', late),
    skill('Mid Accel', 'Increases acceleration by 0.4 for 3.0s.', midRace),
    skill('Early Velocity', 'Increases target speed by 0.35 for 3.0s.', earlyStraight),
    skill('Distance Gated', 'Increases acceleration by 0.4 for 3.0s.', { ...late, distance_types: ['sprint'] }),
    skill('Stat Skill', 'Speed stat +40.', late),
    { ...skill('Base Form Unique', 'Increases acceleration by 0.3 for 4.0s.', late), rarity: 'unique', upgrade: 'Strong Unique' },
    {
      ...skill('Strong Unique', 'Increases acceleration by 0.4 for 4.0s.', late),
      rarity: 'unique',
      effect: [{ description: 'Increases acceleration by 0.4 for 4.0s.', inherited: 'Increases acceleration by 0.2 for 2.4s.', conditions: [] }],
    },
  ];
  const cm = { track: { distance_type: 'Medium', distance_meters: '2400m', terrain: 'Turf' } };

  test('applies the acceleration, current speed and target speed rules', () => {
    const result = recommendSkills(skills, cm, map, { windows: WIDE });
    const names = (rule) => result.recommendations.filter((r) => r.rule === rule).map((r) => r.skill);
    // Final corner starts at 1500, inside the accel window (1480–1840).
    // Uniques come first; the base form with no inherited version is left out.
    assert.deepEqual(names('accel'), ['Strong Unique', 'Corner Accel', 'Late Accel', 'Mid Accel']);
    // Current speed has its own tab, with the acceleration window.
    assert.deepEqual(names('current'), ['Late Current']);
    assert.deepEqual(result.ruleWindows.current, result.ruleWindows.accel);
    // Mid race fires at its start, but if it waits (position, say) it can reach the window.
    const mid = result.recommendations.find((r) => r.skill === 'Mid Accel');
    assert.equal(mid.chance, 0);
    assert.equal(mid.possible, true);
    assert.equal(result.recommendations.find((r) => r.skill === 'Corner Accel').possible, false);
    // Target speed at 1500 is inside 1360–1600; firing right at 1600 is too late.
    assert.deepEqual(names('target'), ['Corner Velocity']);
    assert.deepEqual(result.ruleWindows.target, { start: 1360, end: 1600, endExclusive: true });
    assert.equal(result.notOnCourse, 1);
    assert.equal(result.considered, 9);
  });

  test("G's defaults: late acceleration scores lower, target speed must carry over, inherited spans", () => {
    const result = recommendSkills([
      ...skills,
      skill('Little Late Accel', 'Increases acceleration by 0.4 for 3.0s.', { type: 'line', distance: 1636, trigger_behavior: 'asap' }),
      {
        ...skill('Short Velocity', 'Increases target speed by 0.35 for 5.0s.', { type: 'line', distance: 1440, trigger_behavior: 'asap' }),
        rarity: 'unique',
        effect: [{ description: 'Increases target speed by 0.35 for 5.0s.', inherited: 'Increases target speed by 0.15 for 1.0s.', conditions: [] }],
      },
    ], cm, map);
    const find = (name, rule) => result.recommendations.find((r) => r.skill === name && r.rule === rule);
    // Accel window is 1528–1672: 36m past the late race is half as useful.
    assert.equal(find('Little Late Accel', 'accel').chance, 50);
    assert.equal(find('Late Accel', 'accel').chance, 100);
    // 4s base = 4 × 2.4 × 19.6 ≈ 188m, inherited 2.4s ≈ 113m.
    const unique = find('Strong Unique', 'accel');
    assert.equal(unique.span, 188);
    assert.equal(unique.inheritedSpan, 113);
    assert.equal(unique.inheritedChance, null);
    // 5s target speed at 1440 runs ~235m, so it carries over; the 1s inherited one (~47m) doesn't.
    const velocity = find('Short Velocity', 'target');
    assert.equal(velocity.chance, 100);
    assert.equal(velocity.inheritedChance, 0);
    // Corner Velocity at 1500 runs ~235m, so it carries over too.
    assert.equal(find('Corner Velocity', 'target').chance, 100);
  });

  test('a skill with two versions lists both, the best one drives the %', () => {
    const twoWay = {
      skill_name: 'Two Way',
      rarity: 'rare',
      category: 'goldenvelocity',
      effect: [
        { description: 'Increases target speed by 0.35 for 6.0s.', conditions: ['Corner', 'Mid race'] },
        { description: 'Increases target speed by 0.35 for 5.0s.', conditions: ['Mid race'] },
      ],
      activation_map: { show_chart: true, triggers: [
        { type: 'box', target: 'layout', match: 'corner', select: 'last', trigger_behavior: 'asap', effect: 1 },
        { type: 'box', target: 'layout', match: 'straight', select: 'first', trigger_behavior: 'asap', effect: 2 },
      ] },
    };
    const pick = recommendSkills([twoWay], cm, map).recommendations.find((r) => r.rule === 'target');
    assert.equal(pick.effect, 1);
    assert.equal(pick.chance, 100);
    assert.deepEqual(pick.variants.map((v) => [v.effect, v.only, v.chance]), [[1, ['Corner'], 100], [2, [], 0]]);
  });
});

describe('GET /api/admin/public/tools/skill-recommendations', () => {
  let t;
  before(async () => { t = await startTestServer(); });
  after(async () => { await t.close(); });

  test('returns ranked picks for a course', async () => {
    const res = await t.request('/api/admin/public/tools/skill-recommendations?map=Kyoto%202200m&target=10&accelBefore=5&accelAfter=10');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.label, /Kyoto 2200m/);
    assert.equal(body.timing.length, 2200);
    // Current speed wasn't sent, so it keeps G's defaults.
    assert.deepEqual(body.windows, { targetBefore: 0.1, accelBefore: 0.05, accelAfter: 0.1, currentBefore: 0.07, currentAfter: 0.1 });
    assert.ok(body.recommendations.length > 0);
    assert.ok(body.recommendations.some((r) => r.rule === 'accel'));
    assert.ok(body.recommendations.some((r) => r.rule === 'target'));
    assert.ok(body.layout.some((row) => row.label.startsWith('Corner')));
    assert.ok(body.elevation.some((row) => row.type === 'uphill' && typeof row.change === 'number'));
    assert.ok(body.positionKeepEnds.length > 0);
    // Every other accel/speed skill is still listed, as a miss or as not working here.
    assert.ok(body.others.some((r) => r.status === 'miss' && r.rule === 'accel'));
    assert.ok(body.others.some((r) => r.status === 'off' && r.reasons.length > 0));
    const hits = new Set(body.recommendations.map((r) => `${r.skill}|${r.rule}`));
    assert.ok(body.others.every((r) => !hits.has(`${r.skill}|${r.rule}`)), 'a skill is a hit or an other for a rule, not both');
    const chances = body.recommendations.map((r) => r.chance);
    assert.deepEqual(chances, [...chances].sort((a, b) => b - a));
  });

  test('markers for one skill, saved or a draft', async () => {
    const post = (body) => t.request('/api/admin/public/tools/skill-markers', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tazuna-admin': '1' },
      body: JSON.stringify({ mapQuery: 'Kyoto 2200m', ...body }),
    });
    const saved = await (await post({ skillName: 'Shooting Star' })).json();
    assert.equal(saved.skill.name, 'Shooting Star');
    // Late race and beyond, split at corners by the resolver, comes back as one box.
    assert.deepEqual(saved.markers, [{ type: 'box', behavior: 'asap', effects: [1], start: 1467, end: 2200 }]);
    const draft = await (await post({ skill: skill('Draft', 'Increases acceleration by 0.4 for 3.0s.', { type: 'box', target: 'layout', match: 'corner', select: 'last', trigger_behavior: 'random' }) })).json();
    assert.equal(draft.markers.length, 1);
    assert.equal(draft.markers[0].behavior, 'random');
    assert.equal((await post({ skillName: 'No Such Skill' })).status, 404);
  });

  test('unknown course is a 404', async () => {
    const res = await t.request('/api/admin/public/tools/skill-recommendations?map=nowhere-9999');
    assert.equal(res.status, 404);
    assert.equal((await t.request('/api/admin/public/tools/skill-recommendations?loh=999')).status, 404);
    assert.equal((await t.request('/api/admin/public/tools/skill-recommendations?race=no-such-race')).status, 404);
  });

  test('lists every skill that works here for the All and Recovery tabs', async () => {
    const body = await (await t.request('/api/admin/public/tools/skill-recommendations?map=Kyoto%202200m')).json();
    assert.ok(body.browse.length > body.recommendations.length / 3);
    assert.ok(body.browse.some((item) => item.types.includes('recovery')));
    assert.ok(body.browse.some((item) => item.types.includes('debuff')));
    assert.ok(body.browse.every((item) => !/negative/.test(item.category)), 'own negative skills are left out');
    const at = (item) => (item.firing.mode === 'point' ? item.firing.at : item.firing.ranges[0].start);
    const working = body.browse.filter((item) => !item.off);
    const off = body.browse.filter((item) => item.off);
    assert.ok(off.length > 0 && off.every((item) => item.firing === null && Array.isArray(item.reasons)));
    assert.deepEqual(body.browse.slice(working.length), off, "skills that don't work here come last");
    const spots = working.map(at);
    assert.deepEqual(spots, [...spots].sort((a, b) => a - b), 'sorted by where they fire');
  });

  test('League of Heroes and tourney races resolve to their course and conditions', async () => {
    const loh = await (await t.request('/api/admin/public/tools/skill-recommendations?loh=1')).json();
    assert.equal(loh.label, 'League of Heroes 1');
    assert.equal(loh.mapId, 'Tokyo 2400m (counterclockwise)');
    assert.equal(loh.timing.length, 2400);
    assert.equal(loh.track.season, 'Spring');
    const race = await (await t.request('/api/admin/public/tools/skill-recommendations?race=buns2long')).json();
    assert.match(race.label, /Long/);
    assert.equal(race.mapId, 'Nakayama 2500m (inner) (clockwise)');
    assert.equal(race.track.season, 'Winter');
    const custom = await (await t.request('/api/admin/public/tools/skill-recommendations?map=Kyoto%202200m')).json();
    assert.match(custom.mapId, /^Kyoto 2200m/);
  });

  test('catalog lists LoHs and tourneys with their races', async () => {
    const body = await (await t.request('/api/admin/public/catalog/maps')).json();
    assert.equal(body.lohs[0].number, '1');
    assert.equal(body.lohs[0].map_id, 'Tokyo 2400m (counterclockwise)');
    const bunny = body.tourneys.find((tourney) => /Bunny/.test(tourney.name));
    assert.ok(bunny, 'old customraces rows are grouped into a tourney');
    assert.deepEqual(bunny.races.map((race) => race.label), ['Sprint', 'Mile', 'Medium', 'Long', 'Dirt']);
    assert.equal(bunny.races[0].racetrack, 'Hanshin');
    assert.equal(bunny.races[0].distance, '1200m');
    assert.ok(body.maps.every((map) => 'terrain' in map));
  });
});

describe('skill types', () => {
  test('reads accel, speed and recovery from the effect, debuffs from the category', async () => {
    const { skillTypes } = await import('../scripts/skillRecommendations.js');
    assert.deepEqual(skillTypes({ category: 'recovery', effect: [{ description: 'Recover HP by 5.5%.' }] }), ['recovery']);
    assert.deepEqual(skillTypes({ category: 'velocity', effect: [{ description: 'Recover HP by 3.5% and increases target speed by 0.15.' }] }), ['target', 'recovery']);
    assert.deepEqual(skillTypes({ category: 'recoverydebuff', effect: [{ description: 'Reduces HP of all umas ahead by 1%.' }] }), ['debuff']);
    assert.deepEqual(skillTypes({ category: 'vision', effect: [{ description: 'Increases FOV by 3m.' }] }), ['other']);
  });
});

describe('visualizer tourney list', () => {
  test('dashboard tourneys come first and hide old rows of the same name', async () => {
    const { visualizerTourneys, findEventRace } = await import('../scripts/visualizerCourses.js');
    const maps = [
      { name: 'Tokyo 1600m (counterclockwise)', racetrack: 'Tokyo', distance_meters: '1600m' },
      { name: 'Hanshin 1200m (inner) (clockwise)', racetrack: 'Hanshin', distance_meters: '1200m' },
    ];
    const tourneys = [{ id: 'cup', name: 'Cup', races: [
      { id: 'mile', label: 'Mile', rounds: 'Grand Finals', course: 'Tokyo 1600m (counterclockwise)', season: 'Winter', weather: 'Snowy', ground: 'Heavy' },
      { id: 'gone', label: 'Gone', course: 'Nowhere 1000m' },
    ] }];
    const legacy = [
      { id: 'old1', name: 'Cup - Sprint', map_id: 'Hanshin 1200m (inner) (clockwise)', track: {} },
      { id: 'old2', name: 'Other Cup - Sprint', map_id: 'Hanshin 1200m (inner) (clockwise)', track: { season: 'Fall' } },
      { id: 'old3', name: 'Re-entered - Mile', map_id: 'Tokyo 1600m (counterclockwise)', track: {} },
    ];
    const list = visualizerTourneys(maps, tourneys, legacy);
    assert.deepEqual(list.map((x) => x.name), ['Cup', 'Other Cup']);
    assert.deepEqual(list[0].races, [{ key: 't-cup-mile', label: 'Mile (Grand Finals)', category: 'Mile', rounds: 'Grand Finals', course: 'Tokyo 1600m (counterclockwise)', racetrack: 'Tokyo', distance: '1600m', conditions: 'Winter · Snowy · Heavy' }]);
    assert.equal(list[1].races[0].conditions, 'Fall');
    assert.equal(list[1].races[0].category, 'Sprint', 'old rows use the part after the dash as the category');
    const race = findEventRace('t-cup-mile', maps, tourneys, legacy);
    assert.equal(race.map_id, 'Tokyo 1600m (counterclockwise)');
    assert.equal(race.track.weather, 'Snowy');
    assert.equal(findEventRace('old2', maps, tourneys, legacy).id, 'old2');
  });
});

describe('cmPositions', () => {
  test('reads Champions Meet places from position conditions', () => {
    assert.deepEqual(cmPositions(['6th (CM), 8th (TT)', 'Any corner']), [6]);
    assert.deepEqual(cmPositions(['4th to 7th (CM), 5th to 10th (TT)']), [4, 5, 6, 7]);
    assert.deepEqual(cmPositions(['1st']), [1]);
    assert.deepEqual(cmPositions(['1st to 5th', 'Final corner and beyond']), [1, 2, 3, 4, 5]);
    assert.deepEqual(cmPositions(['Position >= 2']), [2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(cmPositions(['2nd or worse']), [2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(cmPositions(['Last 25% of the pack (by distance)']), [7, 8, 9]);
    assert.deepEqual(cmPositions(['Has been 1st to 2nd (CM), 1st to 2nd (TT) the entire race']), [1, 2]);
    // Two position lines narrow each other.
    assert.deepEqual(cmPositions(['1st to 5th (CM), 1st to 6th (TT)', '4th to 9th (CM), 5th to 12th (TT)']), [4, 5]);
  });

  test('gaps, favorites and other umas are not positions', () => {
    assert.equal(cmPositions(['≤5m behind 1st place']), null);
    assert.equal(cmPositions(['≥1 length ahead of 2nd place']), null);
    assert.equal(cmPositions(['When ≤3rd favorite']), null);
    assert.equal(cmPositions(['≥1 enemy Front Runner excluding you']), null);
    assert.equal(cmPositions(['Late race and beyond', 'Any corner']), null);
  });
});
