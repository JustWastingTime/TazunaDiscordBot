// Lobby brackets (ULC2: 32 players, 4-player lobbies, double elimination):
// layout, results, round-by-round picks, scoring, carrots and the API.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, USER_ID, outboundRequests, sessionCookie, startTestServer } from './helpers.js';

let t;
let lobby;
before(async () => {
  t = await startTestServer();
  lobby = await import('../scripts/lobbyBrackets.js');
});
after(async () => { await t.close(); });

const owner = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }) };
const member = { cookie: sessionCookie({ discordId: USER_ID, username: 'member', globalName: 'Member' }) };
const other = { cookie: sessionCookie({ discordId: '400000000000000004', username: 'other' }) };
const PLAYERS = Array.from({ length: 32 }, (_, i) => `Player ${i + 1}`);
const IDS = PLAYERS.map((_, i) => `t${i + 1}`);

async function call(method, pathname, who, body) {
  const res = await t.request(pathname, {
    method,
    headers: { ...(who || {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

function layout() {
  const { rounds, matches } = lobby.buildUlcLayout(IDS);
  return { format: 'lobby', teams: IDS.map((id, i) => ({ id, name: PLAYERS[i], seed: i + 1 })), rounds, matches, results: {} };
}

/** Play every lobby with the players finishing in slot order. */
function playAll(bracket) {
  for (const match of [...bracket.matches].sort((a, b) => a.number - b.number)) {
    bracket.results[match.id] = lobby.lobbyPlayers(bracket, bracket.results, match.id);
  }
  return bracket;
}

describe('ULC2 layout', () => {
  test('30 lobbies matching the posted bracket, every place used once', () => {
    const b = layout();
    assert.equal(b.matches.length, 30);
    assert.equal(lobby.layoutProblem(b), null);
    const label = (id) => b.matches.find((m) => m.id === id).slots.map((slot) => lobby.slotLabel(b, slot)).join(', ');
    assert.equal(label('r1-1'), 'Seed 1, Seed 16, Seed 17, Seed 32');
    assert.equal(label('r1-8'), 'Seed 8, Seed 9, Seed 24, Seed 25');
    assert.equal(label('ub1-1'), '1st R1 L1, 1st R1 L8, 2nd R1 L4, 2nd R1 L5');
    assert.equal(label('ub2-2'), '1st UB1 L2, 1st UB1 L3, 2nd UB1 L1, 2nd UB1 L4');
    assert.equal(label('lb1-2'), '3rd R1 L2, 3rd R1 L7, 4th R1 L3, 4th R1 L6');
    assert.equal(label('lb2-1'), '3rd UB1 L1, 4th UB1 L2, 1st LB1 L1, 2nd LB1 L2');
    assert.equal(label('lb3-1'), '1st LB2 L1, 1st LB2 L3, 2nd LB2 L2, 2nd LB2 L4');
    assert.equal(label('lb4-1'), '3rd UB2 L1, 3rd UB2 L2, 2nd LB3 L1, 2nd LB3 L2');
    assert.equal(label('lbf-1'), '3rd UBF, 4th UBF, 1st LB5, 2nd LB5');
    assert.equal(label('gf-1'), '1st UBF, 2nd UBF, 1st LBF, 2nd LBF');
    // Each R1 place feeds exactly one slot; lower lobbies' 3rd/4th go nowhere.
    const used = b.matches.flatMap((m) => m.slots.filter((s) => s.type === 'place').map((s) => `${s.matchId}:${s.place}`));
    assert.equal(new Set(used).size, used.length);
    assert.equal(lobby.placesNeeded(b, 'r1-1'), 4);
    assert.equal(lobby.placesNeeded(b, 'lb1-1'), 2);
    assert.equal(lobby.placesNeeded(b, 'gf-1'), 1);
  });

  test('a full run crowns one champion and every player ends somewhere', () => {
    const b = playAll(layout());
    assert.equal(lobby.lobbyChampion(b), b.results['gf-1'][0]);
    assert.equal(lobby.lobbyBracketStatus(b), 'finished');
    // 32 players lose twice except the four in the grand final.
    const inFinal = b.results['gf-1'];
    assert.equal(new Set(inFinal).size, 4);
  });

  test('a corrected early result clears later results that relied on it', () => {
    const b = playAll(layout());
    const swapped = { ...b.results, 'r1-1': [...b.results['r1-1']].reverse() };
    const clean = lobby.cleanLobbyResults(b, swapped);
    assert.ok(clean['r1-2'], 'other round 1 lobbies stay');
    assert.equal(clean['ub1-1'], undefined, 'UB1 lobby 1 had 1st R1 L1');
    assert.equal(clean['lb1-1'], undefined);
    assert.equal(clean['gf-1'], undefined);
  });
});

describe('round by round picks', () => {
  test('a lobby opens once its players are known and closes when its round locks', () => {
    const b = layout();
    const states = lobby.lobbyStates(b);
    assert.equal(states['r1-1'], 'open');
    assert.equal(states['ub1-1'], 'waiting');
    b.results['r1-1'] = lobby.lobbyPlayers(b, b.results, 'r1-1');
    assert.equal(lobby.lobbyState(b, 'r1-1'), 'done');
    b.rounds.find((r) => r.id === 'r1').locksAt = new Date(Date.now() - 1000).toISOString();
    assert.equal(lobby.lobbyState(b, 'r1-2'), 'locked');
  });

  test('only open lobbies take new picks; picks keep at most the movers', () => {
    const b = layout();
    b.rounds.find((r) => r.id === 'lb1').locked = true;
    const merged = lobby.mergeLobbyPicks(b, { 'r1-2': ['t2'] }, {
      'r1-1': ['t1', 't16', 't17'], // three: trimmed to two
      'r1-3': ['t1'], // not in that lobby
      'ub1-1': ['t1', 't8'], // players not known yet
    });
    assert.deepEqual(merged['r1-1'], ['t1', 't16']);
    assert.deepEqual(merged['r1-2'], ['t2'], 'saved pick kept');
    assert.equal(merged['r1-3'], undefined);
    assert.equal(merged['ub1-1'], undefined);
  });

  test('scores each picked player who moves on', () => {
    const b = layout();
    b.results['r1-1'] = ['t1', 't17', 't16', 't32'];
    b.results['r1-2'] = ['t2', 't15', 't18', 't31'];
    const score = lobby.scoreLobbyPicks(b, { 'r1-1': ['t1', 't16'], 'r1-2': ['t2', 't15'], 'r1-3': ['t3'] });
    assert.equal(score.points, 3);
    assert.equal(score.correct, 3);
    assert.equal(score.wrong, 1);
    assert.equal(score.status['r1-1'], 'partial');
    assert.equal(score.status['r1-2'], 'correct');
    assert.equal(score.status['r1-3'], 'open');
  });
});

describe('/api/brackets with lobbies', () => {
  let id;

  test('the owner makes a 32-player lobby bracket', async () => {
    const short = await call('POST', '/api/brackets', owner, { name: 'ULC2', format: 'lobby', teams: PLAYERS.slice(0, 8) });
    assert.equal(short.status, 400);
    const made = await call('POST', '/api/brackets', owner, {
      name: 'Uma Legends Cup 2',
      format: 'lobby',
      teams: PLAYERS,
      carrots: { 'r1-1': 20 },
      rounds: [{ id: 'ub1', locksAt: '2027-01-12T12:00:00Z' }],
    });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    id = made.body.bracket.id;
    const b = made.body.bracket;
    assert.equal(b.format, 'lobby');
    assert.equal(b.matches.length, 30);
    assert.equal(b.rounds.length, 11);
    assert.equal(b.rounds.find((r) => r.id === 'ub1').locksAt, '2027-01-12T12:00:00.000Z');
    assert.equal(b.matches.find((m) => m.id === 'r1-1').state, 'open');
    assert.deepEqual(b.matches.find((m) => m.id === 'ub1-1').slotLabels, ['1st R1 L1', '1st R1 L8', '2nd R1 L4', '2nd R1 L5']);
    assert.equal(b.openLobbies, 8);
    assert.equal(b.status, 'open');
  });

  test('picks save per lobby and stay hidden from others until that lobby locks', async () => {
    const saved = await call('PUT', `/api/brackets/${id}/picks`, member, { picks: { 'r1-1': ['t1', 't16'], 'r1-2': ['t2'] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.mine.picks['r1-1'], ['t1', 't16']);
    const peek = await call('GET', `/api/brackets/${id}/entries/${USER_ID}`, other);
    assert.equal(peek.status, 200);
    assert.deepEqual(peek.body.entry.picks, {});

    const locked = await call('POST', `/api/brackets/${id}/lock`, owner, { roundId: 'r1', locked: true });
    assert.equal(locked.status, 200);
    assert.equal(locked.body.bracket.matches.find((m) => m.id === 'r1-1').state, 'locked');
    const after = await call('GET', `/api/brackets/${id}/entries/${USER_ID}`, other);
    assert.deepEqual(after.body.entry.picks['r1-1'], ['t1', 't16']);

    const late = await call('PUT', `/api/brackets/${id}/picks`, member, { picks: { 'r1-1': ['t17', 't32'] } });
    assert.equal(late.status, 400, 'nothing is open');
  });

  test('results take the finishing order, pay carrots per mover and open the next lobbies', async () => {
    const before = (await call('GET', '/api/gamba/me', member)).body.carrots;
    const tooShort = await call('POST', `/api/brackets/${id}/results`, owner, { matchId: 'r1-1', order: ['t1', 't16'] });
    assert.equal(tooShort.status, 400, 'round 1 needs all four places');
    const early = await call('POST', `/api/brackets/${id}/results`, owner, { matchId: 'ub1-1', order: ['t1'] });
    assert.equal(early.status, 400);

    const res = await call('POST', `/api/brackets/${id}/results`, owner, { matchId: 'r1-1', order: ['t1', 't17', 't16', 't32'] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const me = res.body.standings.find((row) => row.discordId === USER_ID);
    assert.equal(me.points, 1);
    assert.equal(me.carrots, 20);
    assert.equal((await call('GET', '/api/gamba/me', member)).body.carrots, before + 20);

    for (const lobbyId of ['r1-2', 'r1-3', 'r1-4', 'r1-5', 'r1-6', 'r1-7', 'r1-8']) {
      const n = Number(lobbyId.slice(3));
      const r = await call('POST', `/api/brackets/${id}/results`, owner, { matchId: lobbyId, order: [`t${n}`, `t${17 - n}`, `t${16 + n}`, `t${33 - n}`] });
      assert.equal(r.status, 200);
    }
    const now = await call('GET', `/api/brackets/${id}`, member);
    const ub1 = now.body.bracket.matches.find((m) => m.id === 'ub1-1');
    assert.equal(ub1.state, 'open');
    assert.equal(now.body.bracket.matches.find((m) => m.id === 'lb1-1').state, 'open');

    const pick = await call('PUT', `/api/brackets/${id}/picks`, member, { picks: { 'ub1-1': ['t1', 't8'], 'r1-1': ['t17', 't32'] } });
    assert.equal(pick.status, 200);
    assert.deepEqual(pick.body.mine.picks['ub1-1'], ['t1', 't8']);
    assert.deepEqual(pick.body.mine.picks['r1-1'], ['t1', 't16'], 'a played lobby keeps its pick');
  });

  test('fixing a lobby slot keeps the layout valid and nothing goes to Discord', async () => {
    const bad = await call('PUT', `/api/brackets/${id}`, owner, {
      name: 'Uma Legends Cup 2',
      slots: { 'lb1-3': ['place:r1-3:3', 'place:r1-6:3', 'place:r1-2:4', 'place:r1-1:4'] },
    });
    assert.equal(bad.status, 400, '4th R1 L1 already feeds LB1 lobby 4');
    const linked = await call('PUT', `/api/brackets/${id}`, owner, { name: 'Uma Legends Cup 2', tourneyId: 'nope' });
    assert.equal(linked.status, 400);
    assert.equal(outboundRequests.filter((req) => req.url.includes('discord')).length, 0);
  });
});

describe('/tourney bracket button', () => {
  test('shows a Bracket link when one is given', async () => {
    const { buildTourneyMessage } = await import('../scripts/tourneys.js');
    const tourney = { id: 'ulc2', name: 'ULC2', races: [], stages: [], teams: [] };
    const plain = buildTourneyMessage(tourney, []);
    assert.equal(plain.components.length, 0);
    const linked = buildTourneyMessage(tourney, [], { bracketUrl: 'https://example.com/gamba/brackets/ulc2/live' });
    assert.equal(linked.components[0].components[0].label, 'Bracket');
  });
});
