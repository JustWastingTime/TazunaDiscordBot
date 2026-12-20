// /api/brackets: bracket pick'em for the Paddock's Brackets tab. Kept apart from
// /api/gamba so it never mixes with race betting. Nothing here talks to Discord.
import express from 'express';
import { assertWriteOrigin, httpError } from './adminAuth.js';
import { jsonError, readSession } from './dashboardAuth.js';
import { isBotOwner } from './adminRole.js';
import {
  ensureQuizUser,
  loadAllUsersForSettlement,
  saveAllUsersFromSettlement,
  withWalletLock,
} from './clubDatabase.js';
import {
  bracketStatus,
  carrotsWon,
  champion,
  deleteBracket,
  getBracket,
  isLobbyBracket,
  isLocked,
  listBrackets,
  reconcileCarrots,
  saveBracket,
  saveBracketEntries,
  savePicks,
  scorePicks,
  setBracketLock,
  setLobbyResult,
  setMatchResult,
  setRoundLock,
  standings,
  syncBracketHistory,
} from './gambaBrackets.js';
import { lobbyPickPublic, lobbyStates, slotLabel } from './lobbyBrackets.js';
import { getTourney, listTourneys } from './tourneys.js';

const writes = new Map();
const WRITE_LIMIT = 30;
const WRITE_WINDOW_MS = 60_000;

function limitWrites(discordId) {
  const now = Date.now();
  const recent = (writes.get(discordId) || []).filter((ts) => now - ts < WRITE_WINDOW_MS);
  if (recent.length >= WRITE_LIMIT) throw httpError(429, 'Too many saves. Wait a minute and try again.');
  recent.push(now);
  writes.set(discordId, recent);
}

function requireSession(req) {
  const session = readSession(req);
  if (!session?.discordId) throw httpError(401, 'Log in with Discord to make picks.');
  return session;
}

function requireOwner(req) {
  const session = requireSession(req);
  if (!isBotOwner(session.discordId)) throw httpError(403, 'Only the owner can run brackets.');
  return session;
}

function teamName(bracket, teamId) {
  return (bracket.teams || []).find((team) => team.id === teamId)?.name || null;
}

/** Lobby brackets: the soonest lock time of a round that still has open lobbies. */
function nextLobbyLock(bracket, states) {
  const openRounds = new Set((bracket.matches || []).filter((match) => states[match.id] === 'open').map((match) => match.roundId));
  const times = (bracket.rounds || [])
    .filter((round) => openRounds.has(round.id) && round.locksAt)
    .map((round) => round.locksAt)
    .sort();
  return times[0] || null;
}

function publicSummary(bracket) {
  const winner = champion(bracket);
  const lobby = isLobbyBracket(bracket);
  const states = lobby ? lobbyStates(bracket) : null;
  return {
    id: bracket.id,
    name: bracket.name,
    format: lobby ? 'lobby' : 'double',
    tourneyId: bracket.tourneyId || null,
    status: bracketStatus(bracket),
    locksAt: lobby ? nextLobbyLock(bracket, states) : bracket.locksAt || null,
    openLobbies: lobby ? Object.values(states).filter((state) => state === 'open').length : 0,
    teamCount: (bracket.teams || []).length,
    matchCount: (bracket.matches || []).length,
    entryCount: Object.keys(bracket.entries || {}).length,
    resultCount: Object.keys(bracket.results || {}).length,
    carrotsPerfect: (bracket.matches || []).reduce((sum, match) => sum + (Number(match.carrots) || 0) * (lobby ? match.advance || 1 : 1), 0),
    pointsPerfect: (bracket.matches || []).reduce((sum, match) => sum + (Number(match.points) || 0) * (lobby ? match.advance || 1 : 1), 0),
    champion: winner ? { id: winner, name: teamName(bracket, winner) } : null,
    createdAt: bracket.createdAt || null,
  };
}

function publicDetail(bracket) {
  const lobby = isLobbyBracket(bracket);
  const states = lobby ? lobbyStates(bracket) : null;
  const tourney = bracket.tourneyId ? getTourney(bracket.tourneyId) : null;
  return {
    ...publicSummary(bracket),
    tourney: tourney ? { id: tourney.id, name: tourney.name } : null,
    teams: bracket.teams || [],
    matches: (bracket.matches || []).map((match) => ({
      id: match.id,
      number: match.number,
      side: match.side,
      round: match.round,
      label: match.label,
      slots: match.slots,
      points: Number(match.points) || 0,
      carrots: Number(match.carrots) || 0,
      ...(lobby ? {
        roundId: match.roundId,
        index: match.index,
        advance: match.advance || 1,
        state: states[match.id],
        slotLabels: match.slots.map((slot) => slotLabel(bracket, slot)),
      } : {}),
    })),
    rounds: lobby ? (bracket.rounds || []).map((round) => ({ ...round })) : undefined,
    results: bracket.results || {},
  };
}

/** Someone else's lobby picks: only lobbies that can no longer change. */
function publicLobbyPicks(bracket, picks) {
  const states = lobbyStates(bracket);
  return Object.fromEntries(Object.entries(picks || {}).filter(([lobbyId]) => lobbyPickPublic(states[lobbyId])));
}

function entryView(bracket, discordId, { hideOpen = false } = {}) {
  const entry = bracket.entries?.[discordId];
  if (!entry) return null;
  const score = scorePicks(bracket, entry.picks || {});
  const picks = hideOpen && isLobbyBracket(bracket) ? publicLobbyPicks(bracket, entry.picks) : entry.picks || {};
  if (hideOpen) {
    for (const lobbyId of Object.keys(score.status)) {
      if (!picks[lobbyId] && score.status[lobbyId] === 'open') score.status[lobbyId] = 'none';
    }
  }
  return {
    discordId,
    name: entry.name || 'Trainer',
    picks,
    updatedAt: entry.updatedAt || null,
    carrots: carrotsWon(entry),
    ...score,
  };
}

function detailFor(bracket, session) {
  const discordId = session?.discordId ? String(session.discordId) : null;
  return {
    bracket: publicDetail(bracket),
    viewer: {
      loggedIn: Boolean(discordId),
      discordId,
      name: session ? session.globalName || session.username || null : null,
      owner: Boolean(discordId && isBotOwner(discordId)),
    },
    mine: discordId ? entryView(bracket, discordId) : null,
    standings: publicStandings(bracket, discordId),
  };
}

/** Lobby brackets: nobody sees someone else's champion pick until the grand final locks. */
function publicStandings(bracket, viewerId) {
  const rows = standings(bracket);
  if (!isLobbyBracket(bracket)) return rows;
  const final = (bracket.matches || []).find((match) => match.side === 'final');
  const states = lobbyStates(bracket);
  if (!final || lobbyPickPublic(states[final.id]) || isBotOwner(viewerId)) return rows;
  return rows.map((row) => (row.discordId === viewerId ? row : { ...row, champion: null }));
}

function checkTourney(input) {
  const id = input?.tourneyId;
  if (id && !getTourney(id)) throw httpError(400, 'That tourney is gone.');
}

/**
 * Pay or take back carrots so every entry matches the current results, and
 * keep each player's wallet history row for this bracket in step.
 */
async function settle(bracket) {
  return withWalletLock(() => {
    const users = loadAllUsersForSettlement();
    const { bracket: next, moves } = reconcileCarrots(bracket, users);
    const synced = syncBracketHistory(next, users);
    if (!moves.length && !synced) return bracket;
    saveAllUsersFromSettlement(users);
    return moves.length ? saveBracketEntries(next) : bracket;
  });
}

/**
 * Brackets paid before wallet history rows existed get them on startup. This
 * only writes history: carrots already paid are not paid again.
 */
export async function syncAllBracketHistory() {
  for (const bracket of listBrackets()) await settle(bracket);
}

export function mountBrackets(app) {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));

  router.get('/', (req, res) => {
    try {
      const session = readSession(req);
      const discordId = session?.discordId ? String(session.discordId) : null;
      const brackets = listBrackets()
        .map((bracket) => ({
          ...publicSummary(bracket),
          joined: Boolean(discordId && bracket.entries?.[discordId]),
        }))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      res.json({
        brackets,
        viewer: {
          loggedIn: Boolean(discordId),
          discordId,
          name: session ? session.globalName || session.username || null : null,
          owner: Boolean(discordId && isBotOwner(discordId)),
        },
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  // Owner's bracket editor: tourneys to link, with their players and stage dates.
  router.get('/_tourneys', (req, res) => {
    try {
      requireOwner(req);
      const tourneys = listTourneys().map((tourney) => ({
        id: tourney.id,
        name: tourney.name,
        finished: Boolean(tourney.finished),
        stages: (tourney.stages || []).map((stage) => ({ label: stage.label, start: stage.start })),
        players: (tourney.teams || []).flatMap((team) => (team.players || []).map((player) => player.name).filter(Boolean)),
        teams: (tourney.teams || []).map((team) => team.name),
      }));
      res.json({ tourneys });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/:id', (req, res) => {
    try {
      const bracket = getBracket(req.params.id);
      if (!bracket) return res.status(404).json({ error: 'That bracket is gone.' });
      res.json(detailFor(bracket, readSession(req)));
    } catch (error) {
      jsonError(res, error);
    }
  });

  // Someone else's picks: hidden until picks lock so nobody can copy them.
  router.get('/:id/entries/:discordId', (req, res) => {
    try {
      const bracket = getBracket(req.params.id);
      if (!bracket) return res.status(404).json({ error: 'That bracket is gone.' });
      const session = readSession(req);
      const target = String(req.params.discordId);
      const self = session?.discordId && String(session.discordId) === target;
      const lobby = isLobbyBracket(bracket);
      if (!lobby && !self && !isLocked(bracket) && !isBotOwner(session?.discordId)) {
        return res.status(403).json({ error: 'Picks stay hidden until the bracket locks.' });
      }
      // Lobby brackets: each lobby's picks show once that lobby locks.
      const entry = entryView(bracket, target, { hideOpen: lobby && !self && !isBotOwner(session?.discordId) });
      if (!entry) return res.status(404).json({ error: 'That trainer has no picks here.' });
      res.json({ entry });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.put('/:id/picks', (req, res) => {
    try {
      assertWriteOrigin(req);
      const session = requireSession(req);
      limitWrites(session.discordId);
      // Make sure the player has a wallet, so carrots can land when results come in.
      ensureQuizUser(session.discordId, session.globalName || session.username || 'Trainer');
      const bracket = savePicks(req.params.id, session, req.body?.picks);
      res.json(detailFor(bracket, session));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.post('/', async (req, res) => {
    try {
      assertWriteOrigin(req);
      const session = requireOwner(req);
      const { id: _ignored, ...input } = req.body || {};
      checkTourney(input);
      const bracket = saveBracket(input);
      res.json(detailFor(bracket, session));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.put('/:id', async (req, res) => {
    try {
      assertWriteOrigin(req);
      const session = requireOwner(req);
      checkTourney(req.body);
      const saved = saveBracket({ ...(req.body || {}), id: req.params.id });
      const bracket = await settle(saved);
      res.json(detailFor(bracket, session));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.delete('/:id', (req, res) => {
    try {
      assertWriteOrigin(req);
      requireOwner(req);
      res.json(deleteBracket(req.params.id));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.post('/:id/lock', (req, res) => {
    try {
      assertWriteOrigin(req);
      const session = requireOwner(req);
      const locked = req.body?.locked !== false;
      const bracket = req.body?.roundId
        ? setRoundLock(req.params.id, req.body.roundId, locked)
        : setBracketLock(req.params.id, locked);
      res.json(detailFor(bracket, session));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.post('/:id/results', async (req, res) => {
    try {
      assertWriteOrigin(req);
      const session = requireOwner(req);
      const current = getBracket(req.params.id);
      const { bracket: saved, changed } = isLobbyBracket(current)
        ? setLobbyResult(req.params.id, req.body?.matchId, req.body?.order ?? null)
        : setMatchResult(req.params.id, req.body?.matchId, req.body?.teamId ?? null);
      const bracket = await settle(saved);
      res.json({ ...detailFor(bracket, session), changed });
    } catch (error) {
      jsonError(res, error);
    }
  });

  app.use('/api/brackets', router);
  syncAllBracketHistory().catch((error) => console.error('Bracket history sync failed:', error));
}
