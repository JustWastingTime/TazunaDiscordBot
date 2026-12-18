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

function mapSelect(body, customId = 'skill_cm_select') {
  const rows = body.data.components || [];
  return rows.flatMap((row) => row.components || []).find((c) => c.custom_id === customId);
}
const tourneySelect = (body) => mapSelect(body, 'skill_cm_select:tourney');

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

  test('no tourney menu while no tourney is open', async () => {
    const body = await send(slashCommand('skill', [opt('name', 'Groundwork')]));
    assert.equal(tourneySelect(body), undefined);
  });

  test('picking the LoH with no tourney open', async () => {
    cache.leagueofheroes = [{
      name: 'League of Heroes 1',
      number: '1',
      global_estimate: new Date((now + 20 * DAY) * 1000).toISOString().slice(0, 10),
      track: { racetrack: 'Tokyo', terrain: 'Turf', distance_type: 'Medium', distance_meters: '2400m', direction: 'Left-Handed', season: 'Spring' },
      map_id: course(/^Tokyo 2400m/),
    }];
    const body = await send(slashCommand('skill', [opt('name', 'Groundwork')]));
    assert.ok(mapSelect(body).options.some((o) => o.value === 'loh:1::201601'));
    assert.equal(tourneySelect(body), undefined);
  });

  test('open tourneys get their own menu, finished ones are left out', async () => {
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

    const body = await send(slashCommand('skill', [opt('name', 'Groundwork')]));
    const cmValues = mapSelect(body).options.map((o) => o.value);
    assert.ok(cmValues.includes('loh:1::201601'), cmValues.join(', '));
    assert.ok(!cmValues.some((v) => v.startsWith('custom:')), 'no tourney maps in the CM/LoH menu');

    const select = tourneySelect(body);
    assert.ok(select, 'tourney menu shown');
    assert.deepEqual(select.options.map((o) => o.value), [
      `custom:t-${open.id}-mile::201601`,
      `custom:t-${open.id}-long-finals::201601`,
    ]);
    assert.ok(select.options.every((o) => !o.default), 'nothing picked yet');
    assert.equal(select.options[0].label, 'OPEN: Mile');
    assert.match(select.options[0].description, /Tokyo 1600m Turf.*Spring · Firm/);
  });

  test('picking a tourney race redraws on it, keeps both menus, CM/LoH menu shows nothing picked', async () => {
    const body = await send({
      ...slashCommand('skill'),
      type: 3,
      data: { custom_id: 'skill_cm_select:tourney', component_type: 3, values: [`custom:t-${open.id}-mile::201601`] },
    });
    assert.equal(body.type, 7, 'updates the message');
    assert.equal(tourneySelect(body).options.find((o) => o.default)?.label, 'OPEN: Mile');
    assert.ok(mapSelect(body).options.every((o) => !o.default));
    assert.match(body.data.embeds[0].footer.text, /Map overlay: Open Cup - Mile/);
  });

  test('picking the LoH redraws on it and keeps both menus', async () => {
    const body = await send({
      ...slashCommand('skill'),
      type: 3,
      data: { custom_id: 'skill_cm_select', component_type: 3, values: ['loh:1::201601'] },
    });
    assert.equal(body.type, 7);
    assert.equal(mapSelect(body).options.find((o) => o.default)?.label, 'LoH 1 - Tokyo 2400m Turf');
    assert.ok(tourneySelect(body).options.every((o) => !o.default));
    assert.match(body.data.embeds[0].footer.text, /Map overlay: League of Heroes 1/);
  });

  test('an old CM value still works', async () => {
    const body = await send({
      ...slashCommand('skill'),
      type: 3,
      data: { custom_id: 'skill_cm_select', component_type: 3, values: ['18::201601'] },
    });
    assert.equal(body.type, 7);
    assert.ok(body.data.embeds[0]);
    assert.ok(body.data.components.length <= 5, 'Discord allows 5 rows');
  });
});
