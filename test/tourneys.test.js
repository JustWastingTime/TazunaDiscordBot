// Tourneys: the stored shape, /tourney, tourney races in /map, the admin API and the badges.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { autocomplete, OWNER_ID, sessionCookie, slashCommand, startTestServer } from './helpers.js';

const GUILD = '860000000000000001';
const NOW = 1_800_000_000; // seconds
const DAY = 86400;

let t;
let tz;
let cache;

before(async () => {
  t = await startTestServer();
  tz = await import('../scripts/tourneys.js');
  cache = (await import('../scripts/githubCache.js')).default;
});
after(async () => { await t.close(); });

const course = (pattern) => cache.maps.find((m) => pattern.test(m.name)).name;

function legendsCup() {
  const tokyo = course(/^Tokyo 1600m/);
  return {
    name: 'Uma Legends Cup 2',
    description: 'Five categories, three maps each.',
    races: [
      { label: 'Mile', rounds: 'Round 1, UB1, LB1, LB2, LB3', course: tokyo, season: 'spring', weather: 'Sunny', ground: 'Firm' },
      { label: 'Mile', rounds: 'UB2, UBF, LB4, LB5, LBF', course: tokyo, season: 'Summer', weather: 'Rainy', ground: 'Soft' },
      { label: 'Mile', rounds: 'Grand Finals', course: tokyo, season: 'Winter', weather: 'Snowy', ground: 'Heavy', notes: 'No unique skills.' },
    ],
    stages: [
      { label: 'Finals', start: NOW + 10 * DAY },
      { label: 'Sign-ups', start: NOW - 2 * DAY, end: NOW + 3 * DAY },
    ],
    teams: [
      { name: 'Carrots', players: [{ umaId: '111222333', name: 'Alpha' }, { discordId: '810000000000000009', name: 'Beta' }] },
      { name: 'Turnips', players: [{ umaId: '444555666', name: 'Gamma' }, { umaId: '444555666', name: 'Gamma again' }] },
    ],
  };
}

describe('stored shape', () => {
  test('tidies a tourney and keeps several maps per category', () => {
    const clean = tz.cleanTourney(legendsCup(), cache.maps);
    assert.equal(clean.short, 'ULC2');
    assert.equal(clean.races.length, 3);
    assert.deepEqual(clean.races.map((r) => r.id), ['mile-round-1-ub1-lb1-lb2-lb3', 'mile-ub2-ubf-lb4-lb5-lbf', 'mile-grand-finals']);
    assert.equal(clean.races[0].season, 'Spring', 'conditions are matched case-insensitively');
    assert.deepEqual(clean.stages.map((s) => s.label), ['Sign-ups', 'Finals'], 'stages sorted by start');
    assert.equal(clean.teams[1].players.length, 1, 'the same trainer is only listed once');
    assert.equal(clean.teams[0].players[1].discordId, '810000000000000009');
  });

  test('a team can be bigger than 12 players', () => {
    const players = Array.from({ length: 30 }, (_, i) => ({ umaId: String(100000000 + i), name: `P${i}` }));
    const clean = tz.cleanTourney({ name: 'Big', teams: [{ name: 'Whole club', players }] }, cache.maps);
    assert.equal(clean.teams[0].players.length, 30);
    const tooMany = Array.from({ length: tz.TOURNEY_LIMITS.players + 1 }, (_, i) => ({ umaId: String(200000000 + i), name: `Q${i}` }));
    assert.throws(() => tz.cleanTourney({ name: 'Huge', teams: [{ name: 'Huge', players: tooMany }] }, cache.maps), /more than 100 players/);
  });

  test('refuses races without a known course and stages that end before they start', () => {
    assert.throws(() => tz.cleanTourney({ name: 'X', races: [{ label: 'Sprint', course: 'Nowhere 1000m' }] }, cache.maps), /Pick a course for Sprint/);
    assert.throws(() => tz.cleanTourney({ name: 'X', stages: [{ label: 'Finals', start: NOW, end: NOW - 10 }] }, cache.maps), /ends before it starts/);
    assert.throws(() => tz.cleanTourney({ name: ' ' }, cache.maps), /needs a name/);
  });

  test('phase follows the stages, and a placed team finishes it', () => {
    const tourney = tz.cleanTourney(legendsCup(), cache.maps);
    assert.equal(tz.tourneyPhase(tourney, NOW - 5 * DAY), 'upcoming');
    assert.equal(tz.tourneyPhase(tourney, NOW), 'live');
    assert.equal(tz.tourneyPhase(tourney, NOW + 12 * DAY), 'finished', 'a stage without an end lasts a day');
    tourney.teams[0].place = 1;
    assert.equal(tz.tourneyPhase(tourney, NOW), 'finished');
  });
});

describe('Discord', () => {
  test('the message keeps to dates and counts, with every map in the dropdown', () => {
    const tourney = { id: 'uma-legends-cup-2', ...tz.cleanTourney({ ...legendsCup(), invite: 'discord.gg/bunnies', link: 'https://example.com/rules', hostedBy: 'Bunny HQ' }, cache.maps) };
    const { embeds, components } = tz.buildTourneyMessage(tourney, cache.maps, { nowSec: NOW });
    const embed = embeds[0];
    assert.equal(embed.title, '🏆 Uma Legends Cup 2');
    assert.match(embed.description, /Hosted by Bunny HQ · Live/);
    const schedule = embed.fields.find((f) => f.name === '📅 Schedule').value;
    assert.match(schedule, /▶️ \*\*Sign-ups\*\* · <t:\d+:D> – <t:\d+:D> · now/);
    assert.match(schedule, /🔜 \*\*Finals\*\* · <t:\d+:f> \(<t:\d+:R>\)/);
    assert.deepEqual(embed.fields.slice(1).map((f) => [f.name, f.value]), [['👥 Teams', '2'], ['🏇 Players', '3'], ['🗺️ Maps', '3 in 1 category']]);
    assert.ok(!JSON.stringify(embed).includes('Tokyo'), 'no maps in the embed');
    const select = components[0].components[0];
    assert.equal(select.custom_id, 'tourney_map:uma-legends-cup-2');
    assert.deepEqual(select.options.map((o) => o.label), ['Mile · Round 1, UB1, LB1, LB2, LB3', 'Mile · UB2, UBF, LB4, LB5, LBF', 'Mile · Grand Finals']);
    assert.match(select.options[0].description, /^Tokyo 1600m Turf .* · Spring · Sunny · Firm$/);
    assert.deepEqual(components[1].components.map((b) => [b.label, b.url]), [['Join the server', 'https://discord.gg/bunnies'], ['Rules and info', 'https://example.com/rules']]);
  });

  test('a finished tourney shows its podium by team name', () => {
    const input = legendsCup();
    input.teams[1].place = 1;
    input.teams[0].place = 2;
    const tourney = { id: 'x', ...tz.cleanTourney(input, cache.maps) };
    const results = tz.buildTourneyMessage(tourney, cache.maps, { nowSec: NOW }).embeds[0].fields.find((f) => f.name === '🏆 Results');
    assert.equal(results.value, '🥇 **Turnips**\n🥈 **Carrots**');
  });

  test('the server link must be a Discord invite', () => {
    assert.equal(tz.cleanTourney({ name: 'X', invite: 'https://discord.com/invite/Abc-12' }, cache.maps).invite, 'https://discord.gg/Abc-12');
    assert.equal(tz.cleanTourney({ name: 'X', invite: '' }, cache.maps).invite, '');
    assert.throws(() => tz.cleanTourney({ name: 'X', invite: 'https://evil.example/x' }, cache.maps), /Discord invite/);
  });
});

describe('admin panel and /tourney', () => {
  const ownerHeaders = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }), 'content-type': 'application/json', 'x-tazuna-admin': '1' };
  const call = async (method, body, { path = '', headers = ownerHeaders } = {}) => {
    const res = await t.request(`/api/admin/tourneys${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  let savedId;

  test('only the owner can open or save tourneys', async () => {
    const someone = { cookie: sessionCookie({ discordId: '222000000000000002', username: 'someone' }), 'content-type': 'application/json', 'x-tazuna-admin': '1' };
    assert.equal((await call('GET', null, { headers: someone })).status, 403);
    assert.equal((await call('PUT', { tourney: legendsCup() }, { headers: someone })).status, 403);
    assert.equal((await t.request('/api/tourneys', { headers: { ...ownerHeaders, 'x-tazuna-guild': GUILD } })).status, 404, 'no staff route any more');
  });

  test('Bunny Invitational 2 from customraces.json shows up once, over and ready for teams', async () => {
    assert.ok(cache.customraces.some((row) => row.id === 'buns2sprint'), 'test data has the old rows');
    let mapChoices = (await (await t.interact(autocomplete('map', 'name', 'bunny sprint'))).json()).data.choices;
    assert.deepEqual(mapChoices.map((c) => c.value), ['custom:buns2sprint'], 'old row before the import');

    let res = await call('GET');
    const bunny = res.body.tourneys.find((x) => x.legacyGroup === 'Bunny Invitiational 2');
    assert.equal(bunny.id, 'bunny-invitational-2');
    assert.equal(bunny.name, 'Bunny Invitational 2', 'spelling fixed');
    assert.equal(bunny.short, 'BI2');
    assert.equal(bunny.phase, 'finished');
    assert.deepEqual(bunny.races.map((r) => r.label), ['Sprint', 'Mile', 'Medium', 'Long', 'Dirt']);
    const long = bunny.races.find((r) => r.label === 'Long');
    assert.deepEqual([long.course, long.season, long.weather, long.ground], ['Nakayama 2500m (inner) (clockwise)', 'Winter', 'Snowy', 'Good']);

    res = await call('GET');
    assert.equal(res.body.tourneys.filter((x) => x.legacyGroup).length, 1, 'imported once');
    mapChoices = (await (await t.interact(autocomplete('map', 'name', 'bunny sprint'))).json()).data.choices;
    assert.deepEqual(mapChoices.map((c) => c.value), ['custom:t-bunny-invitational-2-buns2sprint'], 'no double in /map');
    const { visualizerTourneys } = await import('../scripts/visualizerCourses.js');
    const picker = visualizerTourneys(cache.maps, tz.listTourneys(), cache.customraces);
    assert.deepEqual(picker.filter((x) => /bunny/i.test(x.name)).map((x) => x.id), ['t-bunny-invitational-2'], 'no double in the visualizer');

    // Teams added later earn badges right away, since it is over.
    const withTeam = { ...bunny, teams: [{ name: 'Dust Bunnies', place: 1, players: [{ umaId: '444555666', name: 'Tachy' }] }] };
    res = await call('PUT', { tourney: withTeam });
    assert.equal(res.status, 200);
    const badges = tz.tourneyBadgesFor({ umaId: '444555666' });
    assert.deepEqual(badges.map((b) => [b.name, b.place]), [['Bunny Invitational 2', 1]]);
  });

  test('the owner saves a tourney with a host and gets courses and players to pick', async () => {
    let res = await call('GET');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.tourneys.map((x) => x.id), ['bunny-invitational-2'], 'only the imported old tourney');
    assert.ok(res.body.courses.length > 50);
    assert.ok(Array.isArray(res.body.players));
    res = await call('PUT', { tourney: { name: 'Bad', races: [{ label: 'Sprint', course: 'Nowhere' }] } });
    assert.equal(res.status, 400);
    res = await call('PUT', { tourney: { ...legendsCup(), hostedBy: 'Dust Bunny and Bunny Hop' } });
    assert.equal(res.status, 200);
    savedId = res.body.savedId;
    assert.equal(savedId, 'uma-legends-cup-2');
    const saved = res.body.tourneys.find((x) => x.id === savedId);
    assert.equal(saved.hostedBy, 'Dust Bunny and Bunny Hop');
    assert.equal(saved.guildId, undefined, 'tourneys belong to no server');
  });

  test('/tourney autocompletes and shows the tourney', async () => {
    let res = await t.interact(autocomplete('tourney', 'name', 'legends'));
    const choices = (await res.json()).data.choices;
    assert.equal(choices[0].value, savedId);
    res = await t.interact(slashCommand('tourney', [{ name: 'name', type: 3, value: savedId }]));
    const body = await res.json();
    assert.equal(body.data.embeds[0].title, '🏆 Uma Legends Cup 2');
    assert.match(body.data.embeds[0].description, /Hosted by Dust Bunny and Bunny Hop/);
    res = await t.interact(slashCommand('tourney', [{ name: 'name', type: 3, value: 'nope' }]));
    assert.match((await res.json()).data.content, /No tourney matches "nope"[\s\S]*Uma Legends Cup 2/);
  });

  test('tourney races show up in /map', async () => {
    const res = await t.interact(autocomplete('map', 'name', 'legends grand'));
    const choices = (await res.json()).data.choices;
    assert.deepEqual(choices.map((c) => c.value), [`custom:t-${savedId}-mile-grand-finals`]);
    assert.equal(choices[0].name, '[Custom] Uma Legends Cup 2 - Mile (Grand Finals)');
  });

  test('the race dropdown answers with that course map, just for the picker', async () => {
    const body = { ...slashCommand('tourney'), type: 3, data: { custom_id: `tourney_map:${savedId}`, component_type: 3, values: ['mile-grand-finals'] } };
    const res = await t.interact(body);
    const reply = await res.json();
    assert.equal(reply.type, 4);
    assert.equal(reply.data.flags, 64);
    assert.equal(reply.data.embeds[0].title, 'Uma Legends Cup 2 - Mile (Grand Finals)');
    assert.ok(reply.data.embeds[0].fields.some((f) => f.name === 'Conditions' && /Winter/.test(f.value)));
    // Stamina estimate on the race's own ground (Heavy for the Grand Finals).
    assert.ok(reply.data.embeds[0].fields.some((f) => f.name === 'Stamina estimate' && /· Heavy ·/.test(f.value)));
  });

  test('the owner deletes it', async () => {
    const res = await call('DELETE', null, { path: `/${savedId}` });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.tourneys.map((x) => x.id), ['bunny-invitational-2']);
  });
});

describe('badges', () => {
  test('players on a team get a rosette or a pin once the tourney is over', () => {
    const won = { id: 'a', ...tz.cleanTourney({ ...legendsCup(), name: 'Cup A' }, cache.maps) };
    won.teams[0].place = 1;
    const played = { id: 'b', ...tz.cleanTourney({ ...legendsCup(), name: 'Cup B', short: 'cupb' }, cache.maps), finished: true };
    const running = { id: 'c', ...tz.cleanTourney({ ...legendsCup(), name: 'Cup C' }, cache.maps) };
    const list = [won, played, running];
    const alpha = tz.tourneyBadgesFor({ umaId: '111222333' }, { list, nowSec: NOW });
    assert.deepEqual(alpha.map((b) => [b.tourneyId, b.place, b.short]).sort(), [['a', 1, 'CA'], ['b', null, 'CUPB']]);
    const beta = tz.tourneyBadgesFor({ umaId: '999', discordId: '810000000000000009' }, { list, nowSec: NOW });
    assert.equal(beta.length, 2, 'matched by Discord account');
    assert.deepEqual(tz.tourneyBadgesFor({ umaId: '123' }, { list, nowSec: NOW }), []);
  });

  test('badge strip and caption include tourneys, also without club badges', async () => {
    const { badgePatches, badgeCaption, renderBadgeImage } = await import('../scripts/badgeImage.js');
    const badges = tz.withTourneyBadges(null, { umaId: '1' }, { list: [] });
    assert.equal(badges, null);
    const only = { tenure: [], medals: [], nextTenure: null, tourneys: [{ name: 'Cup A', short: 'CA', place: 1 }, { name: 'Cup B', short: 'CUPB', place: null }] };
    const patches = badgePatches(only);
    assert.deepEqual(patches.map((p) => [p.shape, p.band]), [['rosette', 'CA'], ['rosette', 'CUPB']]);
    assert.match(badgeCaption(only), /🥇 Cup A · 🏁 Cup B/);
    assert.ok(renderBadgeImage(only).length > 1000);
  });
});
