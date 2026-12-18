import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import express from 'express';
import { isBotOwner } from './adminRole.js';
import { httpError, requireOwner } from './adminAuth.js';
import {
  deleteEntry,
  getCachedEntry,
  listAudit,
  listCachedEntries,
  listDatasets,
  publicDataset,
  readDatasetHead,
  readEntryFromGitHub,
  readRawFromGitHub,
  saveEntry,
  saveRawFile,
} from './assetStore.js';
import { convertConditions, parseEvents, suggestActivationMap } from './adminTools.js';
import { jsonError, readSession } from './dashboardAuth.js';
import { ensureSite, getSite, hasSiteRecord, listMemberDirectory, listPublicTenants, saveSite, setSiteManagers } from './dashboardStore.js';
import { guildNames } from './guildNames.js';
import {
  isPremiumGuild,
  listAllGuildClubs,
  listRegisteredTrainers,
  premiumGuildStatus,
  setGuildPremium,
  updatePremiumGuild,
} from './clubDatabase.js';
import cache, { updateCache } from './githubCache.js';
import { reloadEventsFromDisk } from './eventService.js';
import { deleteGambaEvent, listGambaEvents, readGambaEvent, saveGambaEvent } from './gambaEventAdmin.js';
import { deleteChain, listChains, saveChain } from './gambaChains.js';
import { deleteTournament, listTournaments, saveTournament } from './gambaTournaments.js';
import { deleteGuildLabel, listGuildLabels, saveGuildLabels } from './gambaGuilds.js';
import { renderCourseMapPng } from './courseMapRenderer.js';
import {
  getCourseMapDataFromCm,
  getCourseMapDataFromMap,
  getUpcomingChampionsMeet,
  resolveSkillActivationOverlay,
} from './skillCourseMap.js';
import { applyScheduleCmDate, listScheduleEvents } from './scheduleService.js';
import { mountQuizAdmin, quizAccessFor } from './quizAdmin.js';
import { buildWheelCatalog } from './wheelCatalog.js';
import { browseSkills, cmContextFromMap, courseRows, recommendSkills, skillMarkersOnCourse } from './skillRecommendations.js';
import { findLoh } from './leagueOfHeroes.js';
import {
  deleteTourney,
  GROUNDS,
  importLegacyTourneys,
  listTourneys,
  saveTourney,
  SEASONS,
  TOURNEY_LIMITS,
  tourneyPhase,
  WEATHERS,
} from './tourneys.js';
import { findEventRace, visualizerLohs, visualizerTourneys } from './visualizerCourses.js';
import { STAT_CAP, estimateStamina, healPercent, healShare } from './staminaEstimate.js';

const previewHits = new Map();

function previewAllowed(ip) {
  const now = Date.now();
  const recent = (previewHits.get(ip) || []).filter((ts) => now - ts < 60_000);
  if (recent.length >= 20) return false;
  recent.push(now);
  previewHits.set(ip, recent);
  return true;
}

function entryKey(req) {
  const fromQuery = req.query.key != null ? String(req.query.key) : '';
  const fromParam = req.params.key != null ? String(req.params.key) : '';
  return (fromQuery || fromParam || '').trim();
}

async function findCm(cmNumber) {
  let meets = cache.champsmeets || [];
  try {
    const events = await listScheduleEvents();
    meets = meets.map((cm) => applyScheduleCmDate(cm, events));
  } catch (err) {
    console.warn('[CM] Could not load schedule dates:', err.message);
  }
  if (cmNumber == null || cmNumber === '') return getUpcomingChampionsMeet(meets);
  return meets.find((cm) => String(cm.number) === String(cmNumber)) || null;
}

function findMap(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  return (cache.maps || []).find((map) => {
    const name = String(map.name || '').toLowerCase();
    return name === q || name.includes(q) || String(map.cid || '') === q;
  }) || null;
}

function readTourneys() {
  try {
    return listTourneys();
  } catch (err) {
    console.warn('[tourney] could not read tourneys for the visualizer:', err.message);
    return [];
  }
}

async function resolveCourse({ cmNumber, mapQuery, lohNumber, raceKey }) {
  let mapData = null;
  let label = '';
  let cm = null;
  if (raceKey) {
    // A tourney race: its course plus season, weather and ground, so those skill gates apply too.
    cm = findEventRace(raceKey, cache.maps || [], readTourneys(), cache.customraces || []);
    if (!cm) throw httpError(404, 'No tourney race found.');
    mapData = getCourseMapDataFromCm(cm, cache.maps);
    label = cm.name || 'Tourney race';
  } else if (lohNumber) {
    cm = findLoh(cache.leagueofheroes || [], lohNumber);
    if (!cm) throw httpError(404, 'No League of Heroes found.');
    mapData = getCourseMapDataFromCm(cm, cache.maps);
    label = cm.name || `League of Heroes ${cm.number}`;
  } else if (mapQuery) {
    const raw = findMap(mapQuery);
    if (!raw) throw httpError(404, `No map matching "${mapQuery}".`);
    mapData = getCourseMapDataFromMap(raw, null);
    label = raw.name || mapQuery;
    // A bare course still has a distance, terrain and direction, so skill gates apply.
    cm = cmContextFromMap(raw);
  } else {
    cm = await findCm(cmNumber);
    if (!cm) throw httpError(404, 'No Champions Meet found.');
    mapData = getCourseMapDataFromCm(cm, cache.maps);
    label = cm.name ? `${cm.name} (${cm.number})` : `CM ${cm.number}`;
  }
  if (!mapData) throw httpError(404, 'That course has no map data.');
  const mapId = mapQuery ? (findMap(mapQuery)?.name || null) : (cm?.map_id || null);
  return { mapData, label, cm, mapId };
}

async function renderPreview(skill, course) {
  const { mapData, label, cm } = await resolveCourse(course);
  const overlay = resolveSkillActivationOverlay(skill, cm, mapData);
  if (!overlay.shouldShowChart) {
    return { label, shouldShowChart: false, doesNotWork: overlay.doesNotWork, reasons: overlay.reasons || [], pngBase64: null };
  }
  const tmp = path.join(os.tmpdir(), `tazuna-map-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
  try {
    await renderCourseMapPng(mapData, tmp, {
      width: 1500,
      height: 360,
      skillMarkers: overlay.markers,
      warningText: overlay.doesNotWork ? 'DOES NOT WORK' : undefined,
    });
    const png = await fs.readFile(tmp);
    return {
      label,
      shouldShowChart: true,
      doesNotWork: Boolean(overlay.doesNotWork),
      reasons: overlay.reasons || [],
      pngBase64: png.toString('base64'),
    };
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}

export function mountAdmin(app) {
  const router = express.Router();
  router.use(express.json({ limit: '2mb' }));

  router.get('/me', async (req, res) => {
    const session = readSession(req);
    if (!session?.discordId) return res.json({ authenticated: false, isOwner: false, quiz: null });
    res.json({
      authenticated: true,
      isOwner: isBotOwner(session.discordId),
      quiz: await quizAccessFor(session.discordId).catch(() => null),
      user: {
        discordId: session.discordId,
        username: session.username,
        globalName: session.globalName ?? null,
        avatar: session.avatar ?? null,
      },
    });
  });

  router.get('/public/datasets', (_req, res) => {
    res.json({
      datasets: listDatasets().filter((item) => item.public),
    });
  });

  router.get('/public/:dataset', (req, res) => {
    try {
      const spec = publicDataset(req.params.dataset);
      if (!spec) return res.status(404).json({ error: 'Unknown dataset.' });
      const entries = listCachedEntries(req.params.dataset, req.query.q);
      const limit = Math.max(1, Math.min(5000, Number(req.query.limit) || 80));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      res.json({ total: entries.length, entries: entries.slice(offset, offset + limit) });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/public/:dataset/entry', (req, res) => {
    try {
      const spec = publicDataset(req.params.dataset);
      if (!spec) return res.status(404).json({ error: 'Unknown dataset.' });
      const key = entryKey(req);
      if (!key) return res.status(400).json({ error: 'Missing key.' });
      res.json({ entry: getCachedEntry(req.params.dataset, key) });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/public/catalog/maps', (_req, res) => {
    const maps = (cache.maps || []).map((map) => ({
      name: map.name,
      cid: map.cid || null,
      racetrack: map.racetrack || '',
      distance_meters: map.distance_meters || '',
      terrain: map.terrain || '',
    }));
    const meets = (cache.champsmeets || []).map((cm) => ({
      number: cm.number,
      name: cm.name,
      map_id: cm.map_id || null,
    }));
    res.json({
      maps,
      meets,
      lohs: visualizerLohs(cache.leagueofheroes),
      tourneys: visualizerTourneys(cache.maps || [], readTourneys(), cache.customraces || []),
    });
  });

  router.get('/public/catalog/races', (_req, res) => {
    const races = (cache.races || []).map((race) => ({
      id: race.id,
      name: race.race_name || race.id,
      grade: race.grade || '',
      date: race.date || '',
    }));
    res.json({ races });
  });

  router.get('/public/catalog/wheel', (_req, res) => {
    res.json(buildWheelCatalog(cache));
  });

  router.post('/public/skill-preview', async (req, res) => {
    try {
      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
      if (!previewAllowed(ip)) return res.status(429).json({ error: 'Too many previews. Wait a minute.' });
      const body = req.body || {};
      let skill = body.skill;
      if (!skill && body.skillName) skill = getCachedEntry('skills', body.skillName);
      if (!skill || typeof skill !== 'object') return res.status(400).json({ error: 'Missing skill.' });
      res.json(await renderPreview(skill, { cmNumber: body.cmNumber, mapQuery: body.mapQuery }));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/public/tools/skill-recommendations', async (req, res) => {
    try {
      const mapQuery = String(req.query.map || '').trim();
      const raceKey = String(req.query.race || '').trim();
      const lohNumber = String(req.query.loh || '').trim();
      const { mapData, label, cm, mapId } = await resolveCourse({
        cmNumber: mapQuery || raceKey || lohNumber ? undefined : String(req.query.cm || ''),
        mapQuery: mapQuery || undefined,
        raceKey: raceKey || undefined,
        lohNumber: lohNumber || undefined,
      });
      // Window sizes come in as percent of course length
      // (target=7, accelBefore=3, accelAfter=3, currentBefore=7, currentAfter=10).
      const percent = (key) => (req.query[key] == null || req.query[key] === '' ? undefined : Number(req.query[key]) / 100);
      const result = recommendSkills(cache.skills || [], cm, mapData, {
        windows: {
          targetBefore: percent('target'),
          accelBefore: percent('accelBefore'),
          accelAfter: percent('accelAfter'),
          currentBefore: percent('currentBefore'),
          currentAfter: percent('currentAfter'),
        },
      });
      res.json({
        label,
        mapId,
        track: cm?.track || null,
        ...courseRows(mapData),
        ...result,
        // Every skill that works here, for the All and Recovery tabs (no %).
        browse: browseSkills(cache.skills || [], cm, mapData),
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  // Rough stamina needed per running style on one course (G, 2026-12-18), for the visualizer.
  // Stats come as query params; heal is the total heal % (5.5 = one gold). heals (a comma
  // list of gold/white/unique or shares like 0.055) still works too.
  router.get('/public/tools/stamina-estimate', async (req, res) => {
    try {
      const mapQuery = String(req.query.map || '').trim();
      const raceKey = String(req.query.race || '').trim();
      const lohNumber = String(req.query.loh || '').trim();
      const { mapData, label, cm } = await resolveCourse({
        cmNumber: mapQuery || raceKey || lohNumber ? undefined : String(req.query.cm || ''),
        mapQuery: mapQuery || undefined,
        raceKey: raceKey || undefined,
        lohNumber: lohNumber || undefined,
      });
      const heals = String(req.query.heals || '').split(',').map((h) => h.trim()).filter(Boolean)
        .map((h) => (Number.isFinite(Number(h)) ? Number(h) : h));
      const result = estimateStamina(
        { ...mapData, terrain: cm?.track?.terrain || '' },
        {
          speed: req.query.speed,
          power: req.query.power,
          guts: req.query.guts,
          wit: req.query.wit,
          mood: req.query.mood,
          // The race's own ground unless one was picked.
          ground: req.query.ground || cm?.track?.ground,
          distanceAptitude: req.query.apt,
          heal: req.query.heal,
          heals,
        },
      );
      if (!result) throw httpError(404, 'That course has no distance.');
      res.json({ label, ...result, heal: healShare(heals) + healPercent(req.query.heal) / 100, cap: STAT_CAP });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.post('/public/tools/skill-markers', async (req, res) => {
    try {
      const body = req.body || {};
      let skill = body.skill;
      if (!skill && body.skillName) skill = getCachedEntry('skills', body.skillName);
      if (!skill || typeof skill !== 'object') return res.status(404).json({ error: 'No skill with that name.' });
      const { mapData, label, cm } = await resolveCourse({
        cmNumber: body.cmNumber,
        mapQuery: body.mapQuery,
        lohNumber: body.lohNumber,
        raceKey: body.raceKey,
      });
      res.json({
        label,
        skill: {
          name: skill.skill_name || 'Draft skill',
          rarity: skill.rarity || '',
          category: skill.category || '',
          description: skill.description || '',
          effects: (Array.isArray(skill.effect) ? skill.effect : []).map((effect) => ({
            description: effect?.description || '',
            inherited: effect?.inherited || '',
            conditions: (effect?.conditions || []).map(String),
          })),
        },
        ...skillMarkersOnCourse(skill, cm, mapData),
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.post('/tools/conditions', (req, res) => {
    res.json(convertConditions(req.body?.input || ''));
  });
  router.post('/tools/events', (req, res) => {
    res.json({ events: parseEvents(req.body?.input || '') });
  });
  router.post('/tools/activation-map', (req, res) => {
    res.json({ activation_map: suggestActivationMap(req.body?.input || '') });
  });

  // Quiz editing has its own roles (owner, reviewer, editor), so it mounts before the owner gate.
  mountQuizAdmin(router);

  router.use(requireOwner);

  router.get('/datasets', (_req, res) => {
    res.json({ datasets: listDatasets() });
  });

  router.get('/data/:dataset/meta', async (req, res) => {
    try {
      res.json(await readDatasetHead(req.params.dataset));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/data/:dataset/entry', async (req, res) => {
    try {
      const key = entryKey(req);
      if (!key) return res.status(400).json({ error: 'Missing key.' });
      if (publicDataset(req.params.dataset) || ['skills', 'supporters', 'characters'].includes(req.params.dataset)) {
        return res.json(await readEntryFromGitHub(req.params.dataset, key));
      }
      return res.status(404).json({ error: 'Unknown dataset.' });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.post('/data/:dataset/entry', async (req, res) => {
    try {
      const saved = await saveEntry(req.params.dataset, {
        creating: true,
        entry: req.body?.entry,
        afterKey: req.body?.afterKey || null,
        message: req.body?.message,
        baseBlobSha: req.body?.baseBlobSha,
        actor: req.adminUser,
      });
      res.status(201).json(saved);
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.put('/data/:dataset/entry', async (req, res) => {
    try {
      const key = entryKey(req) || req.body?.key;
      if (!key) return res.status(400).json({ error: 'Missing key.' });
      const saved = await saveEntry(req.params.dataset, {
        creating: false,
        key,
        entry: req.body?.entry,
        message: req.body?.message,
        baseBlobSha: req.body?.baseBlobSha,
        actor: req.adminUser,
      });
      res.json(saved);
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.delete('/data/:dataset/entry', async (req, res) => {
    try {
      const key = entryKey(req);
      const saved = await deleteEntry(req.params.dataset, {
        key,
        message: req.body?.message || req.query.message,
        baseBlobSha: req.body?.baseBlobSha || req.query.baseBlobSha,
        actor: req.adminUser,
      });
      res.json(saved);
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/data/:dataset/raw', async (req, res) => {
    try {
      res.json(await readRawFromGitHub(req.params.dataset));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.put('/data/:dataset/raw', async (req, res) => {
    try {
      const saved = await saveRawFile(req.params.dataset, {
        text: req.body?.text,
        message: req.body?.message,
        baseBlobSha: req.body?.baseBlobSha,
        actor: req.adminUser,
      });
      res.json(saved);
    } catch (error) {
      jsonError(res, error);
    }
  });

  // Tourneys (Admin → Tourneys): the owner enters them; /tourney shows them everywhere.
  const tourneyPlayers = () => {
    // Everyone a tourney team can pick: /registered trainers plus every club network's members.
    const byId = new Map();
    for (const row of listRegisteredTrainers()) byId.set(row.umaId, row);
    for (const { guildId, clubs } of listAllGuildClubs()) {
      const clubNames = new Map(clubs.map((club) => [String(club.circleId), club.circleName || String(club.circleId)]));
      for (const row of listMemberDirectory(guildId)) {
        const known = byId.get(row.umaId);
        byId.set(row.umaId, {
          umaId: row.umaId,
          ign: known?.ign || row.ign,
          discordId: known?.discordId || row.discordId || null,
          clubName: known?.clubName || clubNames.get(String(row.currentCircleId || '')) || null,
        });
      }
    }
    return [...byId.values()].sort((a, b) => a.ign.localeCompare(b.ign));
  };
  const tourneyPayload = () => ({
    tourneys: readTourneys().map((t) => ({ ...t, phase: tourneyPhase(t) })),
    courses: (cache.maps || []).filter((m) => m?.name).map((m) => ({
      name: m.name,
      racetrack: m.racetrack || '',
      distance: m.distance_meters || '',
      terrain: m.terrain || '',
    })),
    players: tourneyPlayers(),
    options: { seasons: SEASONS, weathers: WEATHERS, grounds: GROUNDS, limits: TOURNEY_LIMITS },
  });

  router.get('/tourneys', (_req, res) => {
    try {
      // Old customraces.json tourneys (Bunny Invitational 2) show up here once, ready for teams.
      if ((cache.customraces || []).length && (cache.maps || []).length) {
        const added = importLegacyTourneys(cache.customraces, cache.maps);
        if (added.length) console.log(`[tourney] imported ${added.map((t) => t.name).join(', ')} from customraces.json`);
      }
      res.json(tourneyPayload());
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.put('/tourneys', (req, res) => {
    try {
      const saved = saveTourney(req.body?.tourney, { maps: cache.maps, editorId: req.adminUser?.discordId || null });
      res.json({ ...tourneyPayload(), savedId: saved.id });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.delete('/tourneys/:id', (req, res) => {
    try {
      if (!deleteTourney(req.params.id)) return res.status(404).json({ error: 'Tourney not found.' });
      res.json(tourneyPayload());
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/premium', async (_req, res) => {
    try {
      const status = premiumGuildStatus();
      const ids = [...new Set([...status.envIds, ...status.storedIds, ...Object.keys(status.records || {})])].sort();
      const tenants = new Map(listPublicTenants().map((row) => [String(row.guildId), row]));
      const clubCounts = new Map(listAllGuildClubs().map((row) => [String(row.guildId), row.clubs.length]));
      const names = await guildNames(ids);
      res.json({
        ...status,
        guilds: ids.map((guildId) => ({
          guildId,
          name: names.get(guildId) || null,
          premium: isPremiumGuild(guildId),
          fromEnv: status.envIds.includes(guildId),
          stored: status.storedIds.includes(guildId),
          note: status.records?.[guildId]?.note || '',
          endsAt: status.records?.[guildId]?.endsAt || null,
          slug: tenants.get(guildId)?.slug || null,
          hasSite: hasSiteRecord(guildId),
          clubCount: clubCounts.get(guildId) || 0,
        })),
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.put('/premium/:guildId', async (req, res) => {
    try {
      const guildId = String(req.params.guildId || '').trim();
      if (!/^\d+$/.test(guildId)) return res.status(400).json({ error: 'Guild ID must be digits.' });
      const enabled = req.body?.enabled;
      const status = premiumGuildStatus();
      if (enabled === false && status.envIds.includes(guildId)) {
        return res.status(400).json({ error: 'This guild is pinned by PREMIUM_GUILD_IDS. Remove it from the environment to turn premium off.' });
      }
      if (req.body && (req.body.note != null || req.body.endsAt !== undefined || req.body.extendMonth === true)) {
        updatePremiumGuild(guildId, {
          note: req.body.note,
          endsAt: req.body.endsAt,
          extendMonth: req.body.extendMonth === true,
          enabled,
        });
      } else if (typeof enabled === 'boolean') {
        setGuildPremium(guildId, enabled);
      }
      // Same as /club setpremium: a premium server always gets a site record.
      if (isPremiumGuild(guildId)) await ensureSite(guildId);
      const next = premiumGuildStatus();
      res.json({
        guildId,
        premium: isPremiumGuild(guildId),
        stored: next.storedIds.includes(guildId),
        note: next.records?.[guildId]?.note || '',
        endsAt: next.records?.[guildId]?.endsAt || null,
        hasSite: hasSiteRecord(guildId),
        slug: hasSiteRecord(guildId) ? (getSite(guildId).slug || guildId) : null,
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  const siteView = (guildId) => {
    const exists = hasSiteRecord(guildId);
    const site = getSite(guildId);
    return {
      guildId,
      exists,
      slug: exists ? site.slug || null : null,
      path: `/g/${(exists && site.slug) || guildId}`,
      siteName: site.siteName,
      managers: exists ? site.managers : [],
    };
  };

  // A premium server's club site: its URL name and who manages it.
  router.get('/premium/:guildId/site', (req, res) => {
    const guildId = String(req.params.guildId || '').trim();
    if (!/^\d+$/.test(guildId)) return res.status(400).json({ error: 'Guild ID must be digits.' });
    res.json(siteView(guildId));
  });

  router.put('/premium/:guildId/site', async (req, res) => {
    try {
      const guildId = String(req.params.guildId || '').trim();
      if (!/^\d+$/.test(guildId)) return res.status(400).json({ error: 'Guild ID must be digits.' });
      await ensureSite(guildId);
      if (req.body?.slug !== undefined) await saveSite(guildId, { slug: req.body.slug });
      if (Array.isArray(req.body?.managers)) {
        for (const row of req.body.managers) {
          if (!/^\d{5,32}$/.test(String(row?.discordId || '').trim())) {
            return res.status(400).json({ error: `"${row?.discordId ?? ''}" isn't a Discord user ID.` });
          }
        }
        await setSiteManagers(guildId, req.body.managers);
      }
      res.json(siteView(guildId));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/clubs', async (_req, res) => {
    try {
      const tenants = new Map(listPublicTenants().map((row) => [String(row.guildId), row]));
      const premium = premiumGuildStatus();
      const rows = listAllGuildClubs();
      const names = await guildNames(rows.map((row) => row.guildId));
      const guilds = rows.map((row) => {
        const site = tenants.get(row.guildId);
        return {
          guildId: row.guildId,
          name: names.get(String(row.guildId)) || null,
          slug: site?.slug || null,
          siteName: site?.siteName || null,
          premium: isPremiumGuild(row.guildId),
          fromEnv: premium.envIds.includes(row.guildId),
          clubs: row.clubs,
        };
      });
      res.json({ guilds });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/gamba-events', (_req, res) => {
    res.json({ events: listGambaEvents() });
  });

  router.get('/gamba-guilds', (_req, res) => {
    res.json({ guilds: listGuildLabels() });
  });

  router.put('/gamba-guilds', (req, res) => {
    try {
      res.json({ guilds: saveGuildLabels(req.body?.guilds) });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.delete('/gamba-guilds/:id', (req, res) => {
    try {
      res.json(deleteGuildLabel(req.params.id));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/gamba-chains', (_req, res) => {
    res.json({ chains: listChains() });
  });

  router.put('/gamba-chains', (req, res) => {
    try {
      res.json({ chain: saveChain(req.body?.chain) });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.delete('/gamba-chains/:id', (req, res) => {
    try {
      res.json(deleteChain(req.params.id));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/gamba-tournaments', (_req, res) => {
    res.json({ tournaments: listTournaments() });
  });

  router.put('/gamba-tournaments', (req, res) => {
    try {
      res.json({ tournament: saveTournament(req.body?.tournament) });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.delete('/gamba-tournaments/:id', (req, res) => {
    try {
      res.json(deleteTournament(req.params.id));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/gamba-events/entry', async (req, res) => {
    try {
      const key = entryKey(req);
      if (!key) return res.status(400).json({ error: 'Missing key.' });
      res.json(await readGambaEvent(key));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.put('/gamba-events/entry', async (req, res) => {
    try {
      res.json(await saveGambaEvent({
        event: req.body?.event,
        file: req.body?.file,
        creating: req.body?.creating === true,
        message: req.body?.message,
        baseBlobSha: req.body?.baseBlobSha,
        actor: req.adminUser,
      }));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.delete('/gamba-events/entry', async (req, res) => {
    try {
      res.json(await deleteGambaEvent({
        key: entryKey(req),
        message: req.body?.message || req.query.message,
        baseBlobSha: req.body?.baseBlobSha || req.query.baseBlobSha,
        actor: req.adminUser,
      }));
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.post('/cache/refresh', async (_req, res) => {
    try {
      const events = reloadEventsFromDisk();
      await updateCache();
      res.json({ ok: true, events: events.length });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.get('/audit', async (req, res) => {
    try {
      res.json({ entries: await listAudit(req.query.limit) });
    } catch (error) {
      jsonError(res, error);
    }
  });

  router.use((error, _req, res, _next) => {
    jsonError(res, error);
  });

  app.use('/api/admin', router);
}
