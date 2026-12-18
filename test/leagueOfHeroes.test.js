import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { autocomplete, slashCommand, startTestServer } from './helpers.js';
import { findLoh, lohAutocompleteChoices } from '../scripts/leagueOfHeroes.js';

const CHANNEL_MESSAGE = 4;
const AUTOCOMPLETE_RESULT = 8;

const lohs = JSON.parse(fs.readFileSync(new URL('../assets/leagueofheroes.json', import.meta.url), 'utf8'));
const maps = JSON.parse(fs.readFileSync(new URL('../assets/maps.json', import.meta.url), 'utf8'));

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

async function send(body) {
  const res = await t.interact(body);
  assert.equal(res.status, 200);
  return res.json();
}

describe('leagueofheroes.json', () => {
  test('numbers run 1..N with no gaps', () => {
    assert.deepEqual(lohs.map((l) => Number(l.number)), lohs.map((_, i) => i + 1));
  });

  test('every LoH points at a course map that exists, with the same distance and terrain', () => {
    for (const loh of lohs) {
      const map = maps.find((m) => m.name === loh.map_id);
      assert.ok(map, `LoH ${loh.number}: no map named "${loh.map_id}"`);
      assert.equal(map.distance_meters, loh.track.distance_meters, `LoH ${loh.number} distance`);
      assert.equal(map.terrain, loh.track.terrain, `LoH ${loh.number} terrain`);
      assert.equal(map.racetrack, loh.track.racetrack, `LoH ${loh.number} racetrack`);
    }
  });
});

describe('findLoh / autocomplete', () => {
  test('finds by number, not by digit prefix', () => {
    assert.equal(findLoh(lohs, 1).number, '1');
    assert.equal(findLoh(lohs, '12').number, '12');
    assert.equal(findLoh(lohs, 999), null);
  });

  test('autocomplete with a number shows those that start with it, as integers', () => {
    const choices = lohAutocompleteChoices(lohs, '1');
    assert.ok(choices.length >= 2);
    assert.ok(choices.every((c) => Number.isInteger(c.value) && String(c.value).startsWith('1')));
    assert.match(choices[0].name, /^1 - Tokyo 2400m Turf/);
  });

  test('autocomplete by track name', () => {
    const choices = lohAutocompleteChoices(lohs, 'kawasaki');
    assert.deepEqual(choices.map((c) => c.value), [5]);
  });
});

describe('/loh', () => {
  test('shows the course, conditions, green skills and a rendered map', async () => {
    const body = await send(slashCommand('loh', [{ name: 'number', type: 4, value: 1 }]));
    assert.equal(body.type, CHANNEL_MESSAGE);
    const embed = body.data.embeds[0];
    assert.match(embed.title, /League of Heroes 1 · Tokyo 2400m Turf/);
    assert.ok(embed.fields.some((f) => f.name === 'Conditions' && /Spring/.test(f.value) && /Left-Handed/.test(f.value)));
    assert.ok(embed.fields.some((f) => f.name.startsWith('Green skills') && f.value.includes('Tokyo Racecourse')));
    assert.match(embed.image?.url ?? '', /\/assets\/generated\/skill-maps\/loh1-[0-9a-f]+\.png$/);
  });

  test('shows a stamina estimate across every ground, since LoH ground is random', async () => {
    const body = await send(slashCommand('loh', [{ name: 'number', type: 4, value: 1 }]));
    const field = body.data.embeds[0].fields.find((f) => f.name === 'Stamina estimate');
    assert.ok(field, 'stamina field');
    const [, lo, hi] = field.value.match(/^\*\*(\d+)~(\d+)\*\*/);
    assert.ok(Number(lo) > 500 && Number(hi) < 1100 && Number(lo) < Number(hi), field.value);
    assert.match(field.value, /Firm\/Good \d+~\d+ · Soft\/Heavy \d+~\d+/);
    assert.doesNotMatch(field.value, /· Firm ·/, 'no single ground assumed');
  });

  test('dirt LoH with a map that used to lack a course id still renders', async () => {
    const body = await send(slashCommand('loh', [{ name: 'number', type: 4, value: 13 }]));
    const embed = body.data.embeds[0];
    assert.match(embed.title, /Morioka 1600m Dirt/);
    assert.ok(embed.image?.url);
    assert.ok(embed.fields.some((f) => f.name === 'Stat thresholds'));
  });

  test('unknown number says which numbers exist', async () => {
    const body = await send(slashCommand('loh', [{ name: 'number', type: 4, value: 99 }]));
    assert.match(body.data.content, /not found/);
    assert.match(body.data.content, /from 1 to \d+/);
  });

  test('autocomplete answers for the number option', async () => {
    const body = await send(autocomplete('loh', 'number', '5'));
    assert.equal(body.type, AUTOCOMPLETE_RESULT);
    assert.deepEqual(body.data.choices.map((c) => c.value), [5]);
  });
});

describe('/cm future Champions Meets', () => {
  const cms = JSON.parse(fs.readFileSync(new URL('../assets/champsmeet.json', import.meta.url), 'utf8'));

  test('every CM points at a course map with the same track, distance and terrain', () => {
    for (const cm of cms) {
      const map = maps.find((m) => m.name === cm.map_id);
      assert.ok(map, `CM ${cm.number}: no map named "${cm.map_id}"`);
      assert.equal(map.distance_meters, cm.track.distance_meters, `CM ${cm.number} distance`);
      assert.equal(map.terrain, cm.track.terrain, `CM ${cm.number} terrain`);
      assert.equal(map.racetrack, cm.track.racetrack, `CM ${cm.number} racetrack`);
    }
  });

  test('CM numbers are unique and consecutive', () => {
    const nums = cms.map((c) => Number(c.number));
    assert.deepEqual(nums, nums.map((_, i) => nums[0] + i));
  });

  test('a plain number picks that CM only', async () => {
    const body = await send(slashCommand('cm', [{ name: 'name', type: 3, value: '30' }]));
    assert.equal(body.type, CHANNEL_MESSAGE);
    assert.equal(body.data.embeds?.length, 1, 'no dropdown for an exact number');
  });

  test('a future CM shows its estimated date and a rendered map', async () => {
    const body = await send(slashCommand('cm', [{ name: 'name', type: 3, value: '44' }]));
    const embed = body.data.embeds[0];
    assert.equal(embed.title, 'CM 44: Classic');
    assert.match(embed.description, /Around <t:\d+:D> \(estimate/);
    assert.match(embed.image?.url ?? '', /\/assets\/generated\/skill-maps\/cm44-[0-9a-f]+\.png$/);
  });

  test('a CM shows a stamina estimate on its own ground', async () => {
    const soft = cms.find((c) => c.track.ground === 'Soft');
    const body = await send(slashCommand('cm', [{ name: 'name', type: 3, value: soft.number }]));
    const field = body.data.embeds[0].fields.find((f) => f.name === 'Stamina estimate');
    assert.ok(field, 'stamina field');
    assert.match(field.value, /^\*\*\d+(~\d+)?\*\*/);
    assert.match(field.value, /· Soft ·/);
  });
});
