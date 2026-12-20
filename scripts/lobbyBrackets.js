// Lobby brackets for the Paddock pick'em: double elimination where every match
// is a lobby of 4 players, the top of each lobby moves on and the rest drop
// down (or go out). Built for Uma Legends Cup 2 (32 players, 30 lobbies).
//
// Unlike the 1v1 brackets, picks are made round by round: a lobby opens for
// picks once its players are known from the real results, and closes when its
// round locks or its result goes in. A pick is the players you think finish in
// the top spots (top 2, or the winner of the grand final).
//
// Shapes kept on the bracket (format 'lobby'):
//   rounds:  [{ id, label, short, side, col, sets, note, advance, locksAt, locked }]
//   matches: [{ id, number, side, roundId, round (= col), label, index, slots, advance, points, carrots }]
//   slots:   { type: 'team', teamId } | { type: 'place', matchId, place }
//   results: { [lobbyId]: [first, second, ...] }  (finishing order, at least what later lobbies need)
//   picks:   { [lobbyId]: [playerId, ...] }        (up to `advance` players, any order)

export const LOBBY_SIZE = 4;
export const ULC_PLAYERS = 32;
const PLACE_WORDS = ['1st', '2nd', '3rd', '4th'];

// The ULC2 layout, in play order (sources always come earlier).
// [place, roundId, lobby] = that place of that lobby; a number = that seed.
const ULC_ROUNDS = [
  { id: 'r1', label: 'Round 1', short: 'R1', side: 'upper', col: 1, sets: 1, note: 'Top 2 to UB1, bottom 2 to LB1', points: 1,
    lobbies: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => [i, 17 - i, 16 + i, 33 - i]) },
  { id: 'lb1', label: 'LB1', short: 'LB1', side: 'lower', col: 1, sets: 1, note: 'Top 2 to LB2, bottom 2 out', points: 1,
    lobbies: [1, 2, 3, 4].map((i) => [[3, 'r1', i], [3, 'r1', 9 - i], [4, 'r1', 5 - i], [4, 'r1', 4 + i]]) },
  { id: 'ub1', label: 'UB1', short: 'UB1', side: 'upper', col: 2, sets: 1, note: 'Top 2 to UB2, bottom 2 to LB2', points: 1,
    lobbies: [1, 2, 3, 4].map((i) => [[1, 'r1', i], [1, 'r1', 9 - i], [2, 'r1', 5 - i], [2, 'r1', 4 + i]]) },
  { id: 'lb2', label: 'LB2', short: 'LB2', side: 'lower', col: 2, sets: 1, note: 'Top 2 to LB3, bottom 2 out', points: 1,
    lobbies: [[1, 2], [2, 1], [3, 4], [4, 3]].map(([a, b]) => [[3, 'ub1', a], [4, 'ub1', b], [1, 'lb1', a], [2, 'lb1', b]]) },
  { id: 'lb3', label: 'LB3', short: 'LB3', side: 'lower', col: 3, sets: 1, note: 'Top 2 to LB4, bottom 2 out', points: 1,
    lobbies: [[[1, 'lb2', 1], [1, 'lb2', 3], [2, 'lb2', 2], [2, 'lb2', 4]], [[1, 'lb2', 2], [1, 'lb2', 4], [2, 'lb2', 1], [2, 'lb2', 3]]] },
  { id: 'ub2', label: 'UB2', short: 'UB2', side: 'upper', col: 3, sets: 2, note: 'Top 2 to UBF, bottom 2 to LB4', points: 2,
    lobbies: [[[1, 'ub1', 1], [1, 'ub1', 4], [2, 'ub1', 2], [2, 'ub1', 3]], [[1, 'ub1', 2], [1, 'ub1', 3], [2, 'ub1', 1], [2, 'ub1', 4]]] },
  { id: 'lb4', label: 'LB4', short: 'LB4', side: 'lower', col: 4, sets: 2, note: 'Top 2 to LB5, bottom 2 out', points: 2,
    lobbies: [[[3, 'ub2', 1], [3, 'ub2', 2], [2, 'lb3', 1], [2, 'lb3', 2]], [[4, 'ub2', 1], [4, 'ub2', 2], [1, 'lb3', 1], [1, 'lb3', 2]]] },
  { id: 'lb5', label: 'LB5', short: 'LB5', side: 'lower', col: 5, sets: 2, note: 'Top 2 to LBF, bottom 2 out', points: 2, single: 'Lower bracket 5',
    lobbies: [[[1, 'lb4', 1], [1, 'lb4', 2], [2, 'lb4', 1], [2, 'lb4', 2]]] },
  { id: 'ubf', label: 'UBF', short: 'UBF', side: 'upper', col: 4, sets: 2, note: 'Top 2 to GF, bottom 2 to LBF', points: 2, single: 'Upper bracket final',
    lobbies: [[[1, 'ub2', 1], [1, 'ub2', 2], [2, 'ub2', 1], [2, 'ub2', 2]]] },
  { id: 'lbf', label: 'LBF', short: 'LBF', side: 'lower', col: 6, sets: 2, note: 'Top 2 to GF, bottom 2 out', points: 2, single: 'Lower bracket final',
    lobbies: [[[3, 'ubf', 1], [4, 'ubf', 1], [1, 'lb5', 1], [2, 'lb5', 1]]] },
  { id: 'gf', label: 'GF', short: 'GF', side: 'final', col: 7, sets: 3, note: 'Most points wins the tournament', points: 5, advance: 1, single: 'Grand final',
    lobbies: [[[1, 'ubf', 1], [2, 'ubf', 1], [1, 'lbf', 1], [2, 'lbf', 1]]] },
];

/** Build the ULC2 layout for 32 player ids, given in seed order. */
export function buildUlcLayout(playerIds) {
  if (playerIds.length !== ULC_PLAYERS) throw new Error(`A lobby bracket needs ${ULC_PLAYERS} players.`);
  const rounds = [];
  const matches = [];
  for (const round of ULC_ROUNDS) {
    const advance = round.advance || 2;
    rounds.push({
      id: round.id,
      label: round.label,
      short: round.short,
      side: round.side,
      col: round.col,
      sets: round.sets,
      note: round.note,
      advance,
      locksAt: null,
      locked: false,
    });
    round.lobbies.forEach((spec, i) => {
      matches.push({
        id: `${round.id}-${i + 1}`,
        number: matches.length + 1,
        side: round.side,
        roundId: round.id,
        round: round.col,
        index: i + 1,
        label: round.single || `Lobby ${i + 1}`,
        slots: spec.map((source) => (typeof source === 'number'
          ? { type: 'team', teamId: playerIds[source - 1] }
          : { type: 'place', matchId: `${source[1]}-${source[2]}`, place: source[0] })),
        advance,
        points: round.points,
        carrots: 0,
      });
    });
  }
  return { rounds, matches };
}

// ---------------------------------------------------------------------------
// Resolving players

function byIdOf(bracket) {
  return new Map((bracket.matches || []).map((match) => [match.id, match]));
}

function ordered(bracket) {
  return [...(bracket.matches || [])].sort((a, b) => a.number - b.number);
}

/** The players in each slot of a lobby, from the real results. Unknown ones are null. */
export function lobbyPlayers(bracket, results, lobbyId, byId = byIdOf(bracket)) {
  const lobby = byId.get(lobbyId);
  if (!lobby) return [];
  return lobby.slots.map((slot) => {
    if (!slot) return null;
    if (slot.type === 'team') return slot.teamId || null;
    if (slot.type === 'place') return results?.[slot.matchId]?.[slot.place - 1] || null;
    return null;
  });
}

/** How many places a lobby's result must list: its movers, and every place a later lobby takes. */
export function placesNeeded(bracket, lobbyId) {
  const lobby = byIdOf(bracket).get(lobbyId);
  let needed = lobby?.advance || 1;
  for (const match of bracket.matches || []) {
    for (const slot of match.slots) {
      if (slot.type === 'place' && slot.matchId === lobbyId) needed = Math.max(needed, slot.place);
    }
  }
  return needed;
}

/**
 * Drop any result that no longer fits the players in its lobby (in play
 * order), so a corrected early result clears the later ones that depended on it.
 */
export function cleanLobbyResults(bracket, results) {
  const byId = byIdOf(bracket);
  const clean = {};
  for (const lobby of ordered(bracket)) {
    const order = results?.[lobby.id];
    if (!Array.isArray(order) || !order.length) continue;
    const players = lobbyPlayers(bracket, clean, lobby.id, byId);
    if (players.some((player) => !player)) continue;
    const fits = order.length >= placesNeeded(bracket, lobby.id)
      && order.length <= players.length
      && new Set(order).size === order.length
      && order.every((player) => players.includes(player));
    if (fits) clean[lobby.id] = [...order];
  }
  return clean;
}

/** The players a lobby sends on (its top `advance`), or null before the result. */
export function lobbyMovers(bracket, lobbyId) {
  const lobby = byIdOf(bracket).get(lobbyId);
  const order = bracket.results?.[lobbyId];
  if (!lobby || !Array.isArray(order)) return null;
  return order.slice(0, lobby.advance || 1);
}

// ---------------------------------------------------------------------------
// Locks

export function roundLocked(bracket, roundId, now = Date.now()) {
  if (bracket.locked) return true;
  const round = (bracket.rounds || []).find((item) => item.id === roundId);
  if (!round) return true;
  if (round.locked) return true;
  const at = Date.parse(round.locksAt || '');
  return Number.isFinite(at) && now >= at;
}

/**
 * waiting: players not known yet; open: picks can be made; locked: round
 * started, result not in; done: result is in.
 */
export function lobbyState(bracket, lobbyId, now = Date.now(), byId = byIdOf(bracket)) {
  const lobby = byId.get(lobbyId);
  if (!lobby) return 'waiting';
  if (Array.isArray(bracket.results?.[lobbyId])) return 'done';
  if (roundLocked(bracket, lobby.roundId, now)) return 'locked';
  const players = lobbyPlayers(bracket, bracket.results || {}, lobbyId, byId);
  return players.every(Boolean) ? 'open' : 'waiting';
}

export function lobbyStates(bracket, now = Date.now()) {
  const byId = byIdOf(bracket);
  return Object.fromEntries((bracket.matches || []).map((lobby) => [lobby.id, lobbyState(bracket, lobby.id, now, byId)]));
}

/** Can people still see each other's pick for this lobby? Only once it can't change. */
export function lobbyPickPublic(state) {
  return state === 'locked' || state === 'done';
}

export function lobbyChampion(bracket) {
  const final = (bracket.matches || []).find((match) => match.side === 'final');
  return final ? bracket.results?.[final.id]?.[0] || null : null;
}

export function lobbyBracketStatus(bracket, now = Date.now()) {
  if (lobbyChampion(bracket)) return 'finished';
  const states = Object.values(lobbyStates(bracket, now));
  return states.includes('open') ? 'open' : 'locked';
}

// ---------------------------------------------------------------------------
// Picks and scoring

function cleanPick(list, players, advance) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const id = String(raw || '');
    if (id && players.includes(id) && !out.includes(id)) out.push(id);
  }
  return out.slice(0, advance);
}

/**
 * A player's new picks: open lobbies take what was asked, every other lobby
 * keeps the saved pick (still checked against who is really in the lobby).
 */
export function mergeLobbyPicks(bracket, saved, asked, now = Date.now()) {
  const byId = byIdOf(bracket);
  const results = bracket.results || {};
  const out = {};
  for (const lobby of bracket.matches || []) {
    const state = lobbyState(bracket, lobby.id, now, byId);
    const players = lobbyPlayers(bracket, results, lobby.id, byId);
    if (players.some((player) => !player)) {
      // Players not known (an earlier result was cleared): keep the old pick for when they are.
      if (Array.isArray(saved?.[lobby.id]) && saved[lobby.id].length) out[lobby.id] = saved[lobby.id].map(String).slice(0, lobby.advance || 1);
      continue;
    }
    const source = state === 'open' && asked && Object.hasOwn(asked, lobby.id) ? asked[lobby.id] : saved?.[lobby.id];
    const pick = cleanPick(source, players, lobby.advance || 1);
    if (pick.length) out[lobby.id] = pick;
  }
  return out;
}

/** Saved picks with anything that no longer fits its lobby dropped (after a result or layout fix). */
export function tidyLobbyPicks(bracket, picks) {
  const byId = byIdOf(bracket);
  const out = {};
  for (const [lobbyId, list] of Object.entries(picks || {})) {
    const lobby = byId.get(lobbyId);
    if (!lobby) continue;
    const players = lobbyPlayers(bracket, bracket.results || {}, lobbyId, byId);
    if (players.some((player) => !player)) {
      // Not known right now (an earlier result was cleared): keep it until they are.
      if (Array.isArray(list) && list.length) out[lobbyId] = list;
      continue;
    }
    const pick = cleanPick(list, players, lobby.advance || 1);
    if (pick.length === (Array.isArray(list) ? list.length : 0) && pick.length) out[lobbyId] = pick;
  }
  return out;
}

/** How many of this pick's players really moved on. */
export function lobbyHits(bracket, lobbyId, pick) {
  const movers = lobbyMovers(bracket, lobbyId);
  if (!movers || !Array.isArray(pick)) return 0;
  return pick.filter((player) => movers.includes(player)).length;
}

/**
 * Score picks against the real results. Each picked player who moves on is
 * worth the lobby's points. status per lobby: correct (every pick moved on),
 * partial, wrong, open (no result yet), none (no pick).
 * maxPoints is what is still reachable: points so far plus every lobby still to play.
 */
export function scoreLobbyPicks(bracket, picks) {
  let points = 0;
  let correct = 0;
  let wrong = 0;
  let maxPoints = 0;
  const status = {};
  for (const lobby of bracket.matches || []) {
    const pick = Array.isArray(picks?.[lobby.id]) ? picks[lobby.id] : [];
    const worth = Number(lobby.points) || 0;
    const movers = lobbyMovers(bracket, lobby.id);
    if (!movers) {
      status[lobby.id] = pick.length ? 'open' : 'none';
      maxPoints += worth * (lobby.advance || 1);
      continue;
    }
    if (!pick.length) {
      status[lobby.id] = 'none';
      continue;
    }
    const hits = pick.filter((player) => movers.includes(player)).length;
    points += hits * worth;
    maxPoints += hits * worth;
    correct += hits;
    wrong += pick.length - hits;
    status[lobby.id] = hits === pick.length && hits === (lobby.advance || 1) ? 'correct' : hits ? 'partial' : 'wrong';
  }
  return { points, correct, wrong, maxPoints, status };
}

// ---------------------------------------------------------------------------
// Owner edits

/** "Seed 5", "1st R1 L3", "3rd UBF": how a slot reads before its player is known. */
export function slotLabel(bracket, slot) {
  if (!slot) return 'TBD';
  if (slot.type === 'team') {
    const team = (bracket.teams || []).find((item) => item.id === slot.teamId);
    return team ? `Seed ${team.seed}` : 'TBD';
  }
  const source = byIdOf(bracket).get(slot.matchId);
  if (!source) return 'TBD';
  const round = (bracket.rounds || []).find((item) => item.id === source.roundId);
  const many = (bracket.matches || []).filter((match) => match.roundId === source.roundId).length > 1;
  return `${PLACE_WORDS[slot.place - 1] || `${slot.place}th`} ${round?.short || source.roundId}${many ? ` L${source.index}` : ''}`;
}

/**
 * Check a changed layout: every slot comes from a seed or an earlier lobby,
 * and no seed or lobby place feeds two slots. Returns an error message or null.
 */
export function layoutProblem(bracket) {
  const byId = byIdOf(bracket);
  const used = new Set();
  const teamIds = new Set((bracket.teams || []).map((team) => team.id));
  for (const lobby of ordered(bracket)) {
    if (!Array.isArray(lobby.slots) || lobby.slots.length !== LOBBY_SIZE) return `${lobby.label} needs ${LOBBY_SIZE} players.`;
    for (const slot of lobby.slots) {
      let key;
      if (slot?.type === 'team') {
        if (!teamIds.has(slot.teamId)) return `${lobby.label} has a seed that isn't in the player list.`;
        key = `team:${slot.teamId}`;
      } else if (slot?.type === 'place') {
        const source = byId.get(slot.matchId);
        if (!source || source.number >= lobby.number) return `${roundName(bracket, lobby)} ${lobby.label} takes a player from a lobby that plays later.`;
        if (!(slot.place >= 1 && slot.place <= LOBBY_SIZE)) return `${roundName(bracket, lobby)} ${lobby.label} has a place that doesn't exist.`;
        key = `place:${slot.matchId}:${slot.place}`;
      } else {
        return `${lobby.label} has an empty slot.`;
      }
      if (used.has(key)) return `${slotLabel(bracket, slot)} is used twice.`;
      used.add(key);
    }
  }
  return null;
}

function roundName(bracket, lobby) {
  return (bracket.rounds || []).find((round) => round.id === lobby.roundId)?.label || '';
}

/** Parse a slot the editor sent: "team:p5" or "place:r1-3:2". */
export function parseSlot(value) {
  const raw = String(value || '');
  let match = /^team:([a-z0-9-]{1,20})$/i.exec(raw);
  if (match) return { type: 'team', teamId: match[1] };
  match = /^place:([a-z0-9-]{1,20}):([1-4])$/i.exec(raw);
  if (match) return { type: 'place', matchId: match[1], place: Number(match[2]) };
  return null;
}
