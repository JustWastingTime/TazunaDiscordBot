// Stamina estimate for /map and the admin skill visualizer (G, 2026-12-18).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStaminaField,
  courseFromRawMap,
  estimateStamina,
  estimateStyle,
  formatStamina,
  formatStaminaRange,
  healPercent,
  healShare,
  overcap,
  thresholdSpeedBonus,
} from '../scripts/staminaEstimate.js';
import { slashCommand, startTestServer } from './helpers.js';

const flat = (length, terrain = 'Turf') => ({ length, terrain, elevation: [{ start: 0, end: length, type: 'flat' }] });

describe('estimateStyle', () => {
  test('matches the race formulas on a flat course', () => {
    // 2400m Late Surger, Speed 1200, Guts 440, Wit 1200, Power 1200, normal mood, S distance, 1 gold.
    // daftuyda's spreadsheet port says 803 for the same setup; we stay within ~5-10% of it.
    const row = estimateStyle(flat(2400), 'late', { speed: 1200, power: 1200, guts: 440, wit: 1200, mood: 'normal', distanceAptitude: 'S', heals: ['gold'] });
    assert.ok(row.stamina > 720 && row.stamina < 840, `got ${row.stamina}`);
    // Max HP = 0.8 × 1.0 × Stamina + 2400, after the 5.5% heal, covers everything used.
    assert.equal(row.maxHp, Math.round((row.hpBeforeLate + row.hpForSpurt) / 1.055));
    // Full spurt check: the rest of the race less 60 m.
    assert.equal(row.lateStart, 1600);
  });

  test('longer races, lower Guts and soft ground need more', () => {
    const base = estimateStyle(flat(2400), 'late').stamina;
    assert.ok(estimateStyle(flat(3000), 'late').stamina > base);
    assert.ok(estimateStyle(flat(2400), 'late', { guts: 300 }).stamina > base);
    assert.ok(estimateStyle(flat(2400), 'late', { ground: 'soft' }).stamina > base);
    assert.ok(estimateStyle(flat(2400), 'late', { heals: ['gold'] }).stamina < base);
    // A heal % is the same as the skills it adds up to.
    assert.equal(estimateStyle(flat(2400), 'late', { heal: 5.5 }).stamina, estimateStyle(flat(2400), 'late', { heals: ['gold'] }).stamina);
  });

  test('downhills save HP, uphills slow her down', () => {
    const down = { length: 2400, elevation: [{ start: 400, end: 1200, type: 'downhill', change: -2 }] };
    assert.ok(estimateStyle(down, 'late').hpBeforeLate < estimateStyle(flat(2400), 'late').hpBeforeLate);
    const up = { length: 2400, elevation: [{ start: 400, end: 1200, type: 'uphill', change: 2 }] };
    assert.ok(estimateStyle(up, 'late').hpBeforeLate < estimateStyle(flat(2400), 'late').hpBeforeLate);
  });

  test('Front Runners pay for the spot struggle', () => {
    const withStruggle = estimateStyle(flat(2400), 'front');
    const without = estimateStyle(flat(2400), 'front', { spotStruggle: false });
    assert.ok(withStruggle.hpBeforeLate > without.hpBeforeLate);
  });

  test('rushing is an extra, and short races need nothing', () => {
    const row = estimateStyle(flat(2400), 'late');
    assert.ok(row.rushExtra > 30 && row.rushExtra < 150, `got ${row.rushExtra}`);
    assert.ok(row.rushChance > 0 && row.rushChance < 0.2);
    assert.ok(estimateStyle(flat(1000), 'late').stamina < estimateStyle(flat(1600), 'late').stamina);
  });
});

describe('helpers', () => {
  test('stats over 1200 count half', () => {
    assert.equal(overcap(1000), 1000);
    assert.equal(overcap(1400), 1300);
  });

  test('stat thresholds raise Speed up to 20%', () => {
    assert.equal(thresholdSpeedBonus([], { speed: 1200 }), 1);
    assert.equal(thresholdSpeedBonus(['Speed'], { speed: 1200 }), 1.2);
    assert.ok(Math.abs(thresholdSpeedBonus(['Speed', 'Guts'], { speed: 1200, guts: 400 }) - 1.15) < 1e-9);
  });

  test('heal sizes', () => {
    assert.ok(Math.abs(healShare(['gold', 'white', 'unique', 0.075]) - 0.18) < 1e-9);
    assert.equal(healShare(['nonsense']), 0);
    assert.equal(healPercent('5.5'), 5.5);
    assert.equal(healPercent('7%'), 7);
    assert.equal(healPercent('abc'), 0);
  });

  test('formatting', () => {
    assert.equal(formatStamina(0), 'Any');
    assert.equal(formatStamina(713), '720');
    assert.equal(formatStamina(1201), '1210');
    assert.equal(formatStamina(2001), '2000+');
    assert.equal(formatStaminaRange(793, 846), '800~850');
    assert.equal(formatStaminaRange(801, 806), '810');
    assert.equal(formatStaminaRange(0, 0), 'Any');
    assert.equal(formatStaminaRange(1900, 2100), '1900~2000+');
    assert.equal(formatStaminaRange(2100, 2300), '2000+');
  });

  test('estimateStamina gives every style and their range', () => {
    const result = estimateStamina(flat(2400));
    assert.deepEqual(result.styles.map((s) => s.style), ['front', 'pace', 'late', 'end']);
    const values = result.styles.map((s) => s.stamina);
    assert.deepEqual(result.range, { min: Math.min(...values), max: Math.max(...values) });
    assert.ok(estimateStamina(flat(2400), { heal: 11 }).range.max < result.range.min);
    assert.equal(result.settings.speed, 1500);
    assert.equal(result.settings.distanceAptitude, 'S');
    assert.equal(result.settings.ground, 'firm');
  });

  test('builds the /map field from a maps.json row', () => {
    const course = courseFromRawMap({ distance_meters: '2400m', terrain: 'Turf', stat_treshold: 'Speed & Guts', elevation: [] });
    assert.deepEqual(course.statThresholds, ['Speed', 'Guts']);
    const field = buildStaminaField(course, { guts: 800, ground: 'soft' });
    assert.equal(field.name, 'Stamina estimate');
    assert.match(field.value, /^\*\*\d+~\d+\*\*\n/);
    assert.match(field.value, /Guts 800/);
    assert.match(field.value, /Soft/);
    assert.ok(field.value.length <= 1024);
  });
});

describe('/map and the visualizer endpoint', () => {
  let t;
  before(async () => { t = await startTestServer(); });
  after(async () => { await t.close(); });

  test('/map shows the stamina estimate with the picked stats', async () => {
    const stamina = (body) => body.data.embeds[0].fields.find((f) => f.name === 'Stamina estimate');
    const one = await (await t.interact(slashCommand('map', [
      { name: 'name', value: 'map:tokyo-2400m-counterclockwise', type: 3 },
      { name: 'guts', value: 800, type: 4 },
    ]))).json();
    assert.match(stamina(one).value, /Guts 800/);
    assert.match(stamina(one).value, /Speed 1500/);
    assert.match(stamina(one).value, /^\*\*\d+~\d+\*\*/);

    // Several matches: the dropdown keeps the stats for the pick.
    const many = await (await t.interact(slashCommand('map', [
      { name: 'name', value: 'Tokyo 2400m', type: 3 },
      { name: 'guts', value: 800, type: 4 },
      { name: 'ground', value: 'heavy', type: 3 },
      { name: 'heal', value: 5.5, type: 10 },
    ]))).json();
    const select = many.data.components[0].components[0];
    assert.equal(select.custom_id, 'map_select::800::heavy:5.5');
    const picked = await (await t.interact({
      ...slashCommand('map'),
      type: 3,
      data: { custom_id: select.custom_id, component_type: 3, values: [select.options[0].value] },
    })).json();
    assert.match(stamina(picked).value, /Guts 800/);
    assert.match(stamina(picked).value, /Heavy/);
    assert.match(stamina(picked).value, /5\.5% heals/);
  });

  test('GET stamina-estimate', async () => {
    const res = await t.request('/api/admin/public/tools/stamina-estimate?map=Kyoto%202200m&guts=500&heal=7');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.label, /Kyoto 2200m/);
    assert.equal(body.length, 2200);
    assert.equal(body.settings.guts, 500);
    assert.ok(Math.abs(body.heal - 0.07) < 1e-9);
    assert.equal(body.styles.length, 4);
    assert.ok(body.range.min <= body.range.max);
    assert.equal(body.cap, 2000);
    assert.equal((await t.request('/api/admin/public/tools/stamina-estimate?map=nowhere-9999')).status, 404);
  });
});
