// /skill map dropdown: Champions Meets plus the upcoming League of Heroes and open tourney races.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { slashCommand, startTestServer } from './helpers.js';

const DAY = 86400;

let t;
let cache;
let choices;
let tz;

before(async () => {
  t = await startTestServer();
  cache = (await import('../scripts/githubCache.js')).default;
  choices = await import('../scripts/skillMapChoices.js');
  tz = await import('../scripts/tourneys.js');
});
after(async () => { await t.close(); });

const course = (pattern) => cache.maps.find((m) => pattern.test(m.name)).name;
const opt = (name, value) => ({ name, type: 3, value });

async function send(body) {
  const res = await t.interact(body);
  assert.equal(res.status, 200, `expected 200, got ${res.status}`);
  return res.json();
}

function mapSelect(body) {
  const rows = body.data.components || [];
  return rows.flatMap((row) => row.components || []).find((c) => c.custom_id === 'skill_cm_select');
}

describe('upcoming League of Heroes', () => {
  const lohs = [
    { number: '1', global_estimate: '2027-01-26', jp_start: 1000, jp_end: 1000 + 9 * DAY, track: { racetrack: 'Tokyo', distance_meters: '2400m', terrain: 'Turf', season: 'Spring' } },
    { number: '2', global_estimate: '2027-03-01', track: { racetrack: 'Kyoto', distance_meters: '3000m', terrain: 'Turf' } },
    { number: '3', global_estimate: '', track: {} },
  ];

  test('is the next one that has not ended', () => {
    assert.equal(choices.upcomingLoh(lohs, Date.UTC(2026, 11, 18)).number, '1');
    assert.equal(choices.upcomingLoh(lohs, Date.UTC(2027, 0, 30)).number, '1', 'still running');
    assert.equal(choices.upcomingLoh(lohs, Date.UTC(2027, 1, 10)).number, '2');
    assert.equal(choices.upcomingLoh(lohs, Date.UTC(2027, 5, 1)), null, 'an undated LoH is never upcoming');
  });

  test('a real YYYY-MM-DD date wins over the estimate', () => {
    const dated = [{ ...lohs[0], date: '2027-02-10' }];
    assert.equal(choices.upcomingLoh(dated, Date.UTC(2027, 1, 12)).number, '1');
  });

  test('dropdown entry says when it runs', () => {
    const entry = choices.lohMapChoice(lohs[0], Date.UTC(2026, 11, 18));
    assert.equal(entry.key, 'loh:1');
    assert.equal(entry.label, 'LoH 1 - Tokyo 2400m Turf');
    assert.equal(entry.description, 'League of Heroes · Spring · around Jan 26, 2027');
  });
});

describe('dropdown options', () => {
  const cms = [{ number: 18, name: 'Leo Cup 2026', track: { racetrack: 'Tokyo', distance_meters: '2400m', distance_type: 'Medium' } }];

  test('CMs first (old value format), then the extras', () => {
    const extras = [{ key: 'loh:1', label: 'LoH 1', description: 'League of Heroes' }, { key: 'custom:t-cup-mile', label: 'CUP: Mile', description: 'Tokyo' }];
    const options = choices.buildSkillMapOptions(cms, extras, 'loh:1', '201601');
    assert.deepEqual(options.map((o) => o.value), ['18::201601', 'loh:1::201601', 'custom:t-cup-mile::201601']);
    assert.deepEqual(options.map((o) => o.default), [false, true, false]);
    assert.equal(options[0].label, 'CM18 - Leo Cup');
  });

  test('caps at 25 but keeps the selected one', () => {
    const extras = Array.from({ length: 30 }, (_, i) => ({ key: `custom:t-x-${i}`, label: `Race ${i}` }));
    const options = choices.buildSkillMapOptions(cms, extras, 'custom:t-x-29', '1');
    assert.equal(options.length, 25);
    assert.equal(options.at(-1).value, 'custom:t-x-29::1');
    assert.ok(options.at(-1).default);
  });

  test('parses old CM values and new map keys', () => {
    assert.deepEqual(choices.parseSkillMapSelectValue('18::201601'), { cmNumber: 18, mapKey: null, identifier: '201601' });
    assert.deepEqual(choices.parseSkillMapSelectValue('loh:3::Groundwork'), { cmNumber: null, mapKey: 'loh:3', identifier: 'Groundwork' });
    assert.deepEqual(choices.parseSkillMapSelectValue('custom:t-cup-mile::201601'), { cmNumber: null, mapKey: 'custom:t-cup-mile', identifier: '201601' });
    assert.equal(choices.parseSkillMapSelectValue('nothing'), null);
  });
});

describe('/skill with tourneys and LoH', () => {
  const now = Math.floor(Date.now() / 1000);
  let open;

  before(() => {
    open = tz.saveTourney({
      name: 'Open Cup',
      short: 'OPEN',
      races: [
        { label: 'Mile', course: course(/^Tokyo 1600m/), season: 'Spring', ground: 'Firm' },
        { label: 'Long', rounds: 'Finals', course: course(/^Kyoto 3000m/) },
      ],
      stages: [{ label: 'Race day', start: now + 5 * DAY }],
    }, { maps: cache.maps });
    tz.saveTourney({
      name: 'Old Cup',
      finished: true,
      races: [{ label: 'Sprint', course: course(/^Tokyo 1600m/) }],
    }, { maps: cache.maps });
    cache.leagueofheroes = [{
      name: 'League of Heroes 1',
      number: '1',
      global_estimate: new Date((now + 20 * DAY) * 1000).toISOString().slice(0, 10),
      track: { racetrack: 'Tokyo', terrain: 'Turf', distance_type: 'Medium', distance_meters: '2400m', direction: 'Left-Handed', season: 'Spring' },
      map_id: course(/^Tokyo 2400m/),
    }];
  });

  test('the map dropdown lists the upcoming LoH and open tourney races, not finished ones', async () => {
    const body = await send(slashCommand('skill', [opt('name', 'Groundwork')]));
    const select = mapSelect(body);
    assert.ok(select, 'map dropdown shown');
    const values = select.options.map((o) => o.value);
    assert.ok(values.includes('loh:1::201601'), values.join(', '));
    assert.ok(values.includes(`custom:t-${open.id}-mile::201601`), values.join(', '));
    assert.ok(values.includes(`custom:t-${open.id}-long-finals::201601`), values.join(', '));
    assert.ok(!values.some((v) => v.includes('old-cup')), 'finished tourney left out');
    const mile = select.options.find((o) => o.value.startsWith(`custom:t-${open.id}-mile`));
    assert.equal(mile.label, 'OPEN: Mile');
    assert.match(mile.description, /Tokyo 1600m Turf.*Spring · Firm/);
  });

  for (const [what, key, label] of [
    ['a tourney race', () => `custom:t-${open.id}-mile`, 'OPEN: Mile'],
    ['the LoH', () => 'loh:1', 'LoH 1 - Tokyo 2400m Turf'],
  ]) {
    test(`picking ${what} redraws on that course and keeps the dropdown`, async () => {
      const body = await send({
        ...slashCommand('skill'),
        type: 3,
        data: { custom_id: 'skill_cm_select', component_type: 3, values: [`${key()}::201601`] },
      });
      assert.equal(body.type, 7, 'updates the message');
      const select = mapSelect(body);
      assert.ok(select, 'dropdown still there');
      assert.equal(select.options.find((o) => o.default)?.label, label);
      assert.match(body.data.embeds[0].footer.text, /Map overlay: /);
    });
  }

  test('an old CM value still works', async () => {
    const body = await send({
      ...slashCommand('skill'),
      type: 3,
      data: { custom_id: 'skill_cm_select', component_type: 3, values: ['18::201601'] },
    });
    assert.equal(body.type, 7);
    assert.ok(body.data.embeds[0]);
  });
});
