import fs from 'fs';
import path from 'path';
import express from 'express';
import { fileURLToPath } from 'url';
import { DiscordRequest } from './utils.js';
import {
  applicationToDashboard,
  createApplication,
  deleteApplication,
  findGuildApplicationByUmaId,
  getApplicationChannel,
  listGuildApplications,
  newApplicationId,
  patchApplication,
} from './applicationStorage.js';
import { isCurrentMemberOf, withoutCurrentMembers } from './applicantMembership.js';
import {
  getAllLeaderboardChannels,
  getGuildClubSettings,
  getGuildClubs,
  isGuildClubRegistered,
  isPremiumGuild,
  listRegisteredGuildIds,
  normalizeReportChannel,
  REPORT_CHANNEL_OFF,
  updateGuildClubSettings,
} from './clubDatabase.js';
import { postLeaderboardToChannel, refreshAutoLeaderboard } from './leaderboardPosting.js';
import { normalizeNameTag } from './leaderboardImage.js';
import {
  addBlacklist,
  addStaffExtra,
  confirmPlanning,
  deleteBlacklist,
  findBlacklistMatch,
  getMembersCache,
  replaceCachedApplicants,
  getPlanning,
  getClubSettingsMap,
  getSite,
  listBlacklist,
  listMemberDirectory,
  listMemberLinks,
  listPublicTenants,
  listStaffExtra,
  removeStaffExtra,
  resolveGuildRef,
  savePlanning,
  saveSite,
  RESERVED_SLUGS,
  seedClubSettings,
  setClubOrder,
  setMembersCache,
  upsertClubSettings,
  upsertMemberLink,
} from './dashboardStore.js';
import {
  applyDynamicDailyTargets,
  attachPromotionTargets,
  cacheTtlMs,
  buildPublicClub,
  hydrateClubTargets,
  listGuildDashboardClubs,
  resolveUmaProfile,
  tierForRankGrade,
  withPlannedMemberCounts,
} from './dashboardUma.js';
import {
  clearSessionCookie,
  jsonError,
  readSession,
  requirePremiumGuild,
  resolveDashboardAccess,
  resolveFeatures,
  safeReturnTo,
  setSessionCookie,
  signSession,
  siteUrl,
} from './dashboardAuth.js';
import { mountAdmin } from './adminRoutes.js';
import cache from './githubCache.js';
import { deleteTourney, listGuildTourneys, saveTourney, tourneyPhase, TOURNEY_LIMITS, SEASONS, WEATHERS, GROUNDS } from './tourneys.js';
import { sendAsPersona, sendChannelMessage } from './quizDiscord.js';
import {
  FIX_WINDOW_MS,
  FULL_DATE_COINS,
  MONTH_ONLY_COINS,
  postBirthdayWish,
  getBirthday,
  getGuildBirthdaySettings,
  listGuildBirthdays,
  loadBirthdayStore,
  requestBoardRefresh,
  staffClearBirthday,
  staffSetBirthday,
  updateGuildBirthdaySettings,
} from './birthdays.js';
import { mountGamba } from './gambaRoutes.js';
import { buildHelpCatalog } from './commandDocs.js';
import { mountBrackets } from './bracketRoutes.js';
import { buildMemberProfile, warmNetworkTenure } from './clubTenure.js';
import { warmClubMedals } from './clubMedals.js';
import { isDiscordWebhookUrl, notifyApplicationWebhook } from './applyNotify.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function tenantFromReq(req) {
  return resolveGuildRef(req.query.guild || req.headers['x-tazuna-guild'] || req.body?.guild);
}

function publicSite(site) {
  if (!site || typeof site !== 'object') return site;
  const next = { ...site };
  delete next.applyWebhookUrl;
  return next;
}

function withLeaderboardChannels(guildId, clubs) {
  const channels = getAllLeaderboardChannels().filter((entry) => String(entry.guildId) === String(guildId));
  return clubs.map((club) => ({
    ...club,
    leaderboardChannelId: channels.find((entry) => String(entry.circleId) === String(club.circleId))?.channelId || null,
  }));
}

// Text and announcement channels, for the Settings channel pickers.
const POSTABLE_CHANNEL_TYPES = new Set([0, 5]);
const CHANNEL_LIST_TTL_MS = 60 * 1000;
const channelListCache = new Map();

async function listPostableChannels(guildId) {
  const cached = channelListCache.get(guildId);
  if (cached && Date.now() - cached.at < CHANNEL_LIST_TTL_MS) return cached.channels;
  const res = await DiscordRequest(`guilds/${guildId}/channels`, { method: 'GET' });
  const all = await res.json();
  const categories = new Map(
    all.filter((ch) => ch.type === 4).map((ch) => [String(ch.id), { name: ch.name, position: ch.position ?? 0 }]),
  );
  const channels = all
    .filter((ch) => POSTABLE_CHANNEL_TYPES.has(ch.type))
    .map((ch) => {
      const category = ch.parent_id ? categories.get(String(ch.parent_id)) : null;
      return {
        id: String(ch.id),
        name: String(ch.name || ch.id),
        category: category?.name || null,
        sort: [category ? category.position + 1 : 0, ch.position ?? 0],
      };
    })
    .sort((a, b) => a.sort[0] - b.sort[0] || a.sort[1] - b.sort[1])
    .map(({ sort, ...rest }) => rest);
  channelListCache.set(guildId, { at: Date.now(), channels });
  return channels;
}

function tenantPath(guildId) {
  const site = getSite(guildId);
  return `/g/${site.slug || guildId}`;
}

const DEFAULT_SITE_NAME = 'Tazuna Clubs';
const GENERIC_SITE_NAMES = new Set([
  'Tazuna Clubs',
  'Tazuna Club',
  'Bunny clubs',
  'Bunny Clubs',
  'Club network',
]);

function genericSiteName(name) {
  const value = String(name || '').trim();
  return !value || GENERIC_SITE_NAMES.has(value);
}

function tenantLabel(siteName, guildName, slug) {
  const name = String(siteName || '').trim();
  if (name && !GENERIC_SITE_NAMES.has(name)) return name;
  if (guildName) return guildName;
  return slug || name || 'Club network';
}

// Discord server names, so the public page title doesn't cost a Discord call per visit.
const GUILD_NAME_TTL_MS = 6 * 60 * 60 * 1000;
const GUILD_NAME_MISS_TTL_MS = 10 * 60 * 1000;
const guildNameCache = new Map();

async function lookupGuildName(guildId) {
  const stored = getApplicationChannel(guildId)?.guildName;
  if (stored && stored !== 'this server') return stored;
  const cached = guildNameCache.get(String(guildId));
  if (cached && Date.now() < cached.until) return cached.name;
  let name = null;
  try {
    const res = await DiscordRequest(`guilds/${guildId}`, { method: 'GET' });
    const guild = await res.json();
    name = guild?.name || null;
  } catch {
    name = null;
  }
  guildNameCache.set(String(guildId), {
    name,
    until: Date.now() + (name ? GUILD_NAME_TTL_MS : GUILD_NAME_MISS_TTL_MS),
  });
  return name;
}

/**
 * The public site, plus `title`: the name staff gave the site, or else the Discord server's
 * name. Null when neither is known, and the page falls back to its own default.
 */
async function publicSiteWithTitle(guildId) {
  const site = publicSite(getSite(guildId));
  const named = String(site.siteName || '').trim();
  const title = !genericSiteName(named) ? named : await lookupGuildName(guildId);
  return { ...site, title: title || null };
}

async function requirePremiumTenant(req) {
  const guildId = tenantFromReq(req);
  if (!guildId) {
    const err = new Error('Missing guild.');
    err.statusCode = 400;
    throw err;
  }
  requirePremiumGuild(guildId);
  return guildId;
}

/** Any known network — used for the always-available public overview. */
async function requireTenant(req) {
  const guildId = tenantFromReq(req);
  if (!guildId) {
    const err = new Error('Missing guild.');
    err.statusCode = 400;
    throw err;
  }
  return guildId;
}

async function buildSessionUser(guildId, base) {
  const access = await resolveDashboardAccess(guildId, base.discordId);
  const clubs = listGuildDashboardClubs(guildId);
  const visible = access.clubIds == null
    ? clubs
    : clubs.filter((club) => access.clubIds.includes(String(club.circleId)));
  return {
    discordId: base.discordId,
    username: base.username,
    globalName: base.globalName ?? null,
    avatar: base.avatar ?? null,
    clubIds: visible.map((club) => club.circleId),
    label: access.label || base.username,
    isManager: access.isManager,
    isOwner: access.isOwner,
    scope: access.source,
    features: resolveFeatures(guildId),
  };
}

async function requireUser(req, res) {
  const guildId = await requirePremiumTenant(req);
  const session = readSession(req);
  if (!session?.discordId) {
    res.status(401).json({ error: 'Discord login required.' });
    return null;
  }
  const user = await buildSessionUser(guildId, session);
  return { guildId, user };
}

/** Who may change a network's URL name from its own Settings page. */
function canRenameSite(user) {
  return Boolean(user?.isOwner || user?.scope === 'role');
}

async function requireManager(req, res) {
  const ctx = await requireUser(req, res);
  if (!ctx) return null;
  if (!ctx.user.isManager) {
    res.status(401).json({ error: 'Discord manager login required.' });
    return null;
  }
  return ctx;
}

const PARTIAL_PAYLOAD_TTL_MS = 60 * 1000;

/**
 * Looks the trainer up on uma.moe for stats. A trainer uma.moe doesn't know (404) is a real
 * input error, but any other failure (refused, rate-limited, down) must not stop someone from
 * applying: save the application with whatever is already known and fill the stats in later.
 */
async function resolveProfileOrFallback(umaId, existing = null) {
  try {
    return await resolveUmaProfile(umaId);
  } catch (error) {
    if (error.status === 404 || /was not found on uma\.moe/i.test(error.message)) throw error;
    console.warn(`[apply] uma.moe profile lookup failed for ${umaId}; saving without stats: ${error.message}`);
    return {
      ign: existing?.ign || `Trainer ${umaId}`,
      currentClubId: existing?.currentClubId ?? null,
      currentClubName: existing?.currentClubName ?? null,
      lastUpdatedAt: existing?.lastUpdatedAt ?? null,
      totalFans: existing?.totalFans ?? 0,
      monthlyGain: existing?.monthlyGain ?? 0,
      dailyAverage: existing?.dailyAverage ?? 0,
      todayGain: existing?.todayGain ?? 0,
      dailyGains: existing?.dailyGains ?? [],
    };
  }
}

function publicApplicants(guildId) {
  if (!resolveFeatures(guildId).applicants) return [];
  const open = listGuildApplications(guildId)
    .filter((app) => app.publishPublicly !== false && ['pending', 'approved', 'waitlisted'].includes(app.status));
  return withoutCurrentMembers(guildId, open).map(applicationToDashboard);
}

/** After a staff applicant change, update the cached overview in place (no uma.moe rebuild). */
async function syncCachedApplicants(guildId) {
  try {
    await replaceCachedApplicants(guildId, publicApplicants(guildId));
  } catch (error) {
    console.warn(`[dashboard] could not update cached applicants for ${guildId}: ${error.message}`);
  }
}

async function publicDashboardPayload(guildId) {
  const cached = getMembersCache(guildId);
  // A payload where some club failed with nothing to fall back on is retried soon, not after the
  // full TTL; clubs that did load come from the in-memory circle cache, so only failures refetch.
  const ttl = cached?.payload?.partial ? Math.min(PARTIAL_PAYLOAD_TTL_MS, cacheTtlMs()) : cacheTtlMs();
  if (cached?.payload && Date.now() - Number(cached.savedAt || 0) < ttl) {
    const site = await publicSiteWithTitle(guildId);
    return { ...cached.payload, site, theme: site.theme || 'slate', slug: site.slug };
  }
  const clubs = await attachPromotionTargets(await applyDynamicDailyTargets(
    await hydrateClubTargets(guildId, listGuildDashboardClubs(guildId)),
  ));
  // Last good data per club, whatever its age, so one failed uma.moe fetch doesn't blank a club.
  const previousClubs = new Map(
    (cached?.payload?.clubs || []).map((row) => [String(row.circleId), row]),
  );
  const built = [];
  let partial = false;
  for (const club of clubs) {
    try {
      built.push(await buildPublicClub(guildId, club));
    } catch (error) {
      console.error(`Failed to load club ${club.circleId}: ${error.message}`);
      const previous = previousClubs.get(String(club.circleId));
      if (previous?.members?.length) {
        built.push({
          ...club,
          name: previous.name || club.name,
          members: previous.members,
          rank: previous.rank ?? null,
          yesterdayRank: previous.yesterdayRank ?? null,
          rankDelta: previous.rankDelta ?? null,
          lastMonthRank: previous.lastMonthRank ?? null,
          monthlyFans: previous.monthlyFans ?? null,
          fansSinceYesterday: previous.fansSinceYesterday ?? null,
          rankGrade: club.rankGrade || previous.rankGrade || null,
          sourceUpdatedAt: previous.sourceUpdatedAt ?? null,
          stale: true,
        });
        continue;
      }
      partial = true;
      built.push({
        ...club,
        members: [],
        rank: null,
        yesterdayRank: null,
        rankDelta: null,
        lastMonthRank: null,
        monthlyFans: null,
        fansSinceYesterday: null,
        rankGrade: club.rankGrade || null,
        sourceUpdatedAt: null,
      });
    }
  }
  const plannedClubs = withPlannedMemberCounts(built, getPlanning(guildId).assignments);
  const features = resolveFeatures(guildId);
  const applicants = publicApplicants(guildId);
  const site = await publicSiteWithTitle(guildId);
  const payload = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: 'uma.moe',
    guildId,
    slug: site.slug,
    site,
    theme: site.theme || 'slate',
    premium: features.overview && (Boolean(site.premium) || isPremiumGuild(guildId)),
    features,
    clubs: plannedClubs,
    applicants,
    partial,
  };
  await setMembersCache(guildId, payload);
  return payload;
}

export function mountDashboard(app) {
  mountAdmin(app);
  mountGamba(app);
  mountBrackets(app);
  const seedGuild = String(process.env.DASHBOARD_SEED_GUILD_ID || '').trim();
  if (seedGuild) {
    try {
      const configured = String(process.env.DASHBOARD_SEED_FILE || '').trim();
      const clubsPath = configured
        ? path.resolve(configured)
        : path.resolve(__dirname, '../../UmaClubDashboard/config/clubs.json');
      const payload = JSON.parse(fs.readFileSync(clubsPath, 'utf8'));
      seedClubSettings(seedGuild, payload.clubs || [], {
        branding: payload.branding || payload.network || {},
        premium: payload.premium === true || isPremiumGuild(seedGuild),
        features: payload.features,
        managers: payload.managers,
      });
      console.log(`Dashboard seeded club settings for guild ${seedGuild}`);
    } catch (err) {
      console.warn('Dashboard seed skipped:', err.message);
    }
  }

  const api = express.Router();
  api.use(express.json({ limit: '256kb' }));

  api.get('/health', (_req, res) => res.json({ ok: true, dashboard: true }));

  // Player and staff guide for the dashboard's /help page. Built from the live
  // command list + scripts/commandDocs.js, the same data /help uses in Discord.
  api.get('/public/commands', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(buildHelpCatalog());
  });

  api.get('/public/tenants', async (_req, res) => {
    try {
      const known = new Map();
      for (const row of listPublicTenants()) {
        if (row.slug) known.set(String(row.guildId), row);
      }
      for (const guildId of listRegisteredGuildIds()) {
        if (known.has(String(guildId))) continue;
        const site = getSite(guildId);
        known.set(String(guildId), {
          guildId: String(guildId),
          slug: site.slug || String(guildId),
          siteName: site.siteName,
        });
      }
      const tenants = [];
      for (const row of known.values()) {
        const guildName = genericSiteName(row.siteName) ? await lookupGuildName(row.guildId) : null;
        tenants.push({
          guildId: row.guildId,
          slug: row.slug,
          siteName: tenantLabel(row.siteName, guildName, row.slug),
        });
      }
      res.json({ tenants });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/public/dashboard', async (req, res) => {
    try {
      const guildId = await requireTenant(req);
      res.json(await publicDashboardPayload(guildId));
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/apply', async (req, res) => {
    try {
      const guildId = await requirePremiumTenant(req);
      const clubs = listGuildDashboardClubs(guildId);
      res.json({ clubs: clubs.map((club) => ({ circleId: club.circleId, name: club.name })) });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.post('/apply', async (req, res) => {
    try {
      const guildId = await requirePremiumTenant(req);
      const umaId = String(req.body?.umaId || '').trim();
      const discordUsername = String(req.body?.discordUsername || '').trim();
      const targetClubId = String(req.body?.targetClubId || '').trim();
      const notes = String(req.body?.notes || '').trim();
      if (!/^\d+$/.test(umaId)) return res.status(400).json({ error: 'Uma ID must contain only digits.' });
      if (discordUsername.length < 2) return res.status(400).json({ error: 'Discord username is required.' });
      const clubs = listGuildDashboardClubs(guildId);
      const requested = Array.isArray(req.body?.targetClubIds) && req.body.targetClubIds.length
        ? req.body.targetClubIds.map((id) => String(id))
        : [targetClubId];
      const selected = requested
        .map((id) => clubs.find((item) => item.circleId === id))
        .filter(Boolean);
      const club = selected[0];
      if (!club) return res.status(400).json({ error: 'Selected club is not accepting applications.' });
      if (findBlacklistMatch(guildId, umaId, discordUsername)) {
        return res.status(403).json({ error: getSite(guildId).applyBlocked });
      }
      const existing = findGuildApplicationByUmaId(guildId, umaId);
      const profile = await resolveProfileOrFallback(umaId, existing);
      const id = existing?.id || newApplicationId();
      const record = existing
        ? patchApplication(id, {
          ign: profile.ign,
          club: selected.map((item) => item.name).join(', '),
          targetClubId: club.circleId,
          discordUsername,
          privateNotes: notes,
          reason: notes || existing.reason,
          status: 'pending',
          publishPublicly: true,
          ...profile,
          performanceSyncedAt: new Date().toISOString(),
        })
        : createApplication({
          id,
          guildId,
          channelId: null,
          messageId: null,
          applicantId: null,
          ign: profile.ign,
          gameId: umaId,
          club: selected.map((item) => item.name).join(', '),
          reason: notes || null,
          discordUsername,
          privateNotes: notes,
          targetClubId: club.circleId,
          ...profile,
          performanceSyncedAt: new Date().toISOString(),
        });
      await syncCachedApplicants(guildId);
      const webhook = getSite(guildId).applyWebhookUrl;
      if (webhook) {
        await notifyApplicationWebhook(webhook, {
          ign: record.ign,
          umaId: record.gameId,
          discordUsername,
          clubNames: selected.map((item) => item.name),
          dailyAverage: record.dailyAverage,
          monthlyGain: record.monthlyGain,
          dailyGains: record.dailyGains,
          currentClubName: record.currentClubName,
          notes,
        });
      }
      res.status(201).json({
        ok: true,
        applicant: {
          umaId: record.gameId,
          ign: record.ign,
          targetClubId: record.targetClubId,
          status: record.status,
        },
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/auth/login', (req, res) => {
    try {
      const clientId = String(process.env.DISCORD_CLIENT_ID || process.env.APP_ID || '').trim();
      if (!clientId) throw new Error('DISCORD_CLIENT_ID is not configured.');
      const returnTo = safeReturnTo(req.query.returnTo, '/');
      const redirectUri = `${siteUrl(req)}/api/auth/callback`;
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'identify',
        state: returnTo,
      });
      if (req.query.force === '1') params.set('prompt', 'consent');
      res.redirect(`https://discord.com/api/oauth2/authorize?${params}`);
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/auth/callback', async (req, res) => {
    const returnTo = safeReturnTo(req.query.state, '/');
    const failStaff = returnTo.includes('/staff') ? `${returnTo.split('?')[0]}?error=login_failed` : `${returnTo}?error=login_failed`;
    try {
      const code = String(req.query.code || '');
      if (!code) throw new Error('Missing Discord OAuth code.');
      const clientId = String(process.env.DISCORD_CLIENT_ID || process.env.APP_ID || '').trim();
      const clientSecret = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
      if (!clientId || !clientSecret) throw new Error('Discord OAuth is not configured.');
      const redirectUri = `${siteUrl(req)}/api/auth/callback`;
      const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
      if (!tokenResponse.ok) throw new Error('Discord token exchange failed.');
      const token = await tokenResponse.json();
      const meResponse = await fetch('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      if (!meResponse.ok) throw new Error('Could not load Discord profile.');
      const me = await meResponse.json();
      const guildMatch = String(returnTo).match(/^\/g\/([^/]+)/);
      const guildId = guildMatch ? resolveGuildRef(guildMatch[1]) : tenantFromReq(req);
      const user = {
        discordId: me.id,
        username: me.username,
        globalName: me.global_name ?? null,
        avatar: me.avatar ?? null,
        exp: Date.now() + 14 * 24 * 60 * 60 * 1000,
      };
      if (returnTo.includes('/staff') && guildId) {
        requirePremiumGuild(guildId);
        const access = await resolveDashboardAccess(guildId, me.id);
        if (!access.isManager) {
          res.redirect(`${tenantPath(guildId)}/staff?error=unauthorized`);
          return;
        }
      }
      setSessionCookie(res, signSession(user));
      res.redirect(returnTo);
    } catch (error) {
      console.error(error);
      res.redirect(failStaff);
    }
  });

  api.get('/auth/me', async (req, res) => {
    try {
      const session = readSession(req);
      if (!session) return res.json({ authenticated: false });
      let guildId = null;
      try {
        guildId = tenantFromReq(req);
      } catch {
        guildId = null;
      }
      if (!guildId) {
        return res.json({ authenticated: true, user: session });
      }
      const user = await buildSessionUser(guildId, session);
      const site = getSite(guildId);
      res.json({
        authenticated: true,
        user,
        theme: site.theme,
        slug: site.slug,
        premium: Boolean(site.premium) || isPremiumGuild(guildId),
        features: resolveFeatures(guildId),
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.post('/auth/me', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  api.get('/applicants', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const clubs = listGuildDashboardClubs(ctx.guildId);
      const byName = new Map(clubs.map((club) => [club.name.toLowerCase(), club.circleId]));
      const applicants = withoutCurrentMembers(ctx.guildId, listGuildApplications(ctx.guildId)).map((app) => {
        const row = applicationToDashboard(app);
        if (!row.targetClubId || !clubs.some((club) => club.circleId === row.targetClubId)) {
          row.targetClubId = byName.get(String(app.club || '').toLowerCase()) || row.targetClubId;
        }
        return row;
      });
      res.json({ applicants, user: ctx.user });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.post('/applicants', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const umaId = String(req.body?.umaId || '').trim();
      const targetClubId = String(req.body?.targetClubId || '').trim();
      const clubs = listGuildDashboardClubs(ctx.guildId);
      const club = clubs.find((item) => item.circleId === targetClubId);
      if (!club) return res.status(400).json({ error: 'Target club does not exist.' });
      if (isCurrentMemberOf(ctx.guildId, umaId, targetClubId)) {
        return res.status(409).json({ error: `${umaId} is already a member of ${club.name}.` });
      }
      const existing = findGuildApplicationByUmaId(ctx.guildId, umaId);
      const profile = await resolveProfileOrFallback(umaId, existing);
      const id = existing?.id || newApplicationId();
      const record = existing
        ? patchApplication(id, {
          ign: req.body.ign || profile.ign,
          club: club.name,
          targetClubId,
          status: req.body.status || existing.status,
          privateNotes: req.body.privateNotes ?? existing.privateNotes,
          publishPublicly: req.body.publishPublicly !== false,
          discordUsername: req.body.discordUsername ?? existing.discordUsername,
          ...profile,
          performanceSyncedAt: new Date().toISOString(),
        })
        : createApplication({
          id,
          guildId: ctx.guildId,
          ign: req.body.ign || profile.ign,
          gameId: umaId,
          club: club.name,
          targetClubId,
          privateNotes: req.body.privateNotes || '',
          discordUsername: req.body.discordUsername || '',
          publishPublicly: req.body.publishPublicly !== false,
          ...profile,
          performanceSyncedAt: new Date().toISOString(),
        });
      await syncCachedApplicants(ctx.guildId);
      res.status(201).json(applicationToDashboard(record));
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.patch('/applicants', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const umaId = String(req.query.umaId || '').trim();
      const existing = findGuildApplicationByUmaId(ctx.guildId, umaId);
      if (!existing) return res.status(404).json({ error: 'Applicant not found.' });
      const patched = patchApplication(existing.id, {
        status: req.body.status ?? existing.status,
        privateNotes: req.body.privateNotes ?? existing.privateNotes,
        publishPublicly: req.body.publishPublicly ?? existing.publishPublicly,
        targetClubId: req.body.targetClubId ?? existing.targetClubId,
        ign: req.body.ign ?? existing.ign,
        discordUsername: req.body.discordUsername ?? existing.discordUsername,
      });
      await syncCachedApplicants(ctx.guildId);
      res.json(applicationToDashboard(patched));
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.delete('/applicants', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const existing = findGuildApplicationByUmaId(ctx.guildId, req.query.umaId);
      if (!existing) return res.status(404).end();
      deleteApplication(existing.id);
      await syncCachedApplicants(ctx.guildId);
      res.status(204).end();
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/clubs', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      if (req.query.profile) {
        const profile = await buildMemberProfile(ctx.guildId, String(req.query.profile));
        return res.json(profile);
      }
      const clubs = withLeaderboardChannels(ctx.guildId, await attachPromotionTargets(await applyDynamicDailyTargets(
        await hydrateClubTargets(ctx.guildId, listGuildDashboardClubs(ctx.guildId)),
      )));
      const directoryIds = listMemberDirectory(ctx.guildId).map((row) => row.umaId);
      // Tenure first, then past club months for medals: both are background fills at low priority.
      void warmNetworkTenure(ctx.guildId, directoryIds)
        .then(() => warmClubMedals(ctx.guildId, getGuildClubs(ctx.guildId).map((club) => ({ id: String(club.circleId) }))));
      const site = getSite(ctx.guildId);
      res.json({
        clubs,
        memberLinks: listMemberLinks(ctx.guildId),
        directory: listMemberDirectory(ctx.guildId),
        user: ctx.user,
        theme: site.theme,
        siteName: genericSiteName(site.siteName) ? '' : site.siteName,
        serverName: await lookupGuildName(ctx.guildId),
        applyWebhookUrl: site.applyWebhookUrl || '',
        canRenameSite: canRenameSite(ctx.user),
        premium: isPremiumGuild(ctx.guildId),
        staff: [
          ...(ctx.user.isOwner ? [{ discordId: ctx.user.discordId, label: ctx.user.label, source: 'owner', clubIds: ctx.user.clubIds }] : []),
          ...listStaffExtra(ctx.guildId).map((row) => ({ ...row, source: 'staff', clubIds: ctx.user.clubIds })),
        ],
        site,
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/clubs/channels', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      try {
        res.json({ channels: await listPostableChannels(ctx.guildId) });
      } catch (error) {
        console.warn(`[dashboard] could not list channels for ${ctx.guildId}: ${error.message}`);
        res.json({ channels: [], error: 'Could not load this server’s channels from Discord. Is the bot still in the server?' });
      }
    } catch (error) {
      jsonError(res, error);
    }
  });

  // Tourneys this server hosts: race tracks and conditions, stage dates, teams and placings.
  const tourneyPayload = (guildId) => ({
    tourneys: listGuildTourneys(guildId).map((t) => ({ ...t, phase: tourneyPhase(t) })),
    courses: (cache.maps || []).filter((m) => m?.name).map((m) => ({
      name: m.name,
      racetrack: m.racetrack || '',
      distance: m.distance_meters || '',
      terrain: m.terrain || '',
    })),
    options: { seasons: SEASONS, weathers: WEATHERS, grounds: GROUNDS, limits: TOURNEY_LIMITS },
  });

  api.get('/tourneys', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      res.json(tourneyPayload(ctx.guildId));
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.put('/tourneys', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const saved = saveTourney(ctx.guildId, req.body?.tourney, { maps: cache.maps, editorId: ctx.user.discordId });
      res.json({ ...tourneyPayload(ctx.guildId), savedId: saved.id });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.delete('/tourneys', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const removed = deleteTourney(ctx.guildId, req.query.id);
      if (!removed) return res.status(404).json({ error: 'Tourney not found.' });
      res.json(tourneyPayload(ctx.guildId));
    } catch (error) {
      jsonError(res, error);
    }
  });

  // Birthday wishes: where and when they're posted, and the members' saved birthdays.
  const birthdayPayload = (guildId) => {
    const year = String(new Date().getUTCFullYear());
    const paid = loadBirthdayStore().paid[year] || {};
    return {
      settings: getGuildBirthdaySettings(guildId),
      members: listGuildBirthdays(guildId).map((m) => ({
        discordId: m.discordUserId,
        displayName: m.displayName,
        month: m.month,
        day: m.day,
        oshi: m.oshi,
        showInList: m.showInList,
        setAt: m.setAt,
        editedAt: m.editedAt,
        giftThisYear: Boolean(paid[m.discordUserId]),
      })),
      coins: { fullDate: FULL_DATE_COINS, monthOnly: MONTH_ONLY_COINS },
      fixWindowHours: Math.round(FIX_WINDOW_MS / 3600000),
    };
  };

  api.get('/birthdays', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      res.json(birthdayPayload(ctx.guildId));
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.put('/birthdays', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const body = req.body || {};
      if (body.settings && typeof body.settings === 'object') {
        const patch = {};
        if (typeof body.settings.enabled === 'boolean') patch.enabled = body.settings.enabled;
        if (body.settings.channelId !== undefined) {
          const channel = body.settings.channelId ? String(body.settings.channelId) : '';
          if (channel) {
            if (!/^\d{5,25}$/.test(channel)) return res.status(400).json({ error: 'Pick a channel for birthday wishes.' });
            let known = null;
            try {
              known = new Set((await listPostableChannels(ctx.guildId)).map((ch) => ch.id));
            } catch {
              known = null;
            }
            if (known && !known.has(channel)) return res.status(400).json({ error: 'That channel is not a text channel in this server.' });
          }
          patch.channelId = channel || null;
        }
        updateGuildBirthdaySettings(ctx.guildId, patch);
        await requestBoardRefresh(ctx.guildId);
        return res.json(birthdayPayload(ctx.guildId));
      }
      if (body.member && typeof body.member === 'object') {
        const discordUserId = String(body.member.discordId || '');
        const result = body.member.clear
          ? staffClearBirthday({ guildId: ctx.guildId, discordUserId, editorId: ctx.user.discordId })
          : staffSetBirthday({
            guildId: ctx.guildId,
            discordUserId,
            month: body.member.month,
            day: body.member.day || null,
            editorId: ctx.user.discordId,
          });
        if (!result.ok) return res.status(400).json({ error: result.error });
        void requestBoardRefresh(result.record.guildIds);
        return res.json(birthdayPayload(ctx.guildId));
      }
      if (body.test === true) {
        const settings = getGuildBirthdaySettings(ctx.guildId);
        if (!settings.channelId) return res.status(400).json({ error: 'Pick a birthday channel first.' });
        const oshi = getBirthday(ctx.user.discordId)?.oshi || null;
        let sent;
        try {
          sent = await postBirthdayWish(settings.channelId, {
            discordUserId: ctx.user.discordId,
            oshi,
            coins: FULL_DATE_COINS,
            year: new Date().getUTCFullYear(),
            characters: cache.characters,
            test: true,
          }, { send: sendChannelMessage, sendAs: sendAsPersona });
        } catch (error) {
          console.warn(`[dashboard] birthday test post failed in ${ctx.guildId}: ${error.message}`);
          return res.status(400).json({ error: 'Tazuna couldn’t post there. Check that the bot can see the channel and send messages in it.' });
        }
        // asPersona false with an oshi set: Tazuna lacks Manage Webhooks, so the uma couldn't post as itself.
        return res.json({ ok: true, asPersona: sent.asPersona, hasOshi: Boolean(oshi) });
      }
      res.status(400).json({ error: 'Nothing to change.' });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.put('/clubs', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      if (req.body?.site === true) {
        const patch = {};
        if (req.body.theme !== undefined) patch.theme = req.body.theme;
        if (req.body.siteName !== undefined) {
          // The public page's title. Empty goes back to the Discord server's name.
          const name = String(req.body.siteName || '').replace(/\s+/g, ' ').trim();
          if (name.length > 60) return res.status(400).json({ error: 'Keep the site name to 60 characters.' });
          patch.siteName = name || DEFAULT_SITE_NAME;
        }
        if (req.body.applyWebhookUrl !== undefined) {
          const url = String(req.body.applyWebhookUrl || '').trim();
          if (url && !isDiscordWebhookUrl(url)) {
            return res.status(400).json({ error: 'Paste a Discord webhook URL from the applications channel.' });
          }
          patch.applyWebhookUrl = url;
        }
        if (req.body.slug !== undefined) {
          // Renaming the network's URL: site owners and Discord admins (tazuna-admin-role) only.
          if (!canRenameSite(ctx.user)) {
            return res.status(403).json({ error: 'Only site owners and server admins can change the URL name.' });
          }
          patch.slug = req.body.slug;
        }
        const before = getSite(ctx.guildId);
        if (req.body.nameTag !== undefined) patch.nameTag = normalizeNameTag(req.body.nameTag);
        if (req.body.nameTagColor !== undefined) {
          const color = String(req.body.nameTagColor || '').trim().toLowerCase();
          if (color && !/^#[0-9a-f]{6}$/.test(color)) return res.status(400).json({ error: 'Pick a tag color.' });
          patch.nameTagColor = color;
        }
        const site = await saveSite(ctx.guildId, patch);
        const tagChanged = (site.nameTag || '') !== (before.nameTag || '')
          || (site.nameTag && (site.nameTagColor || '') !== (before.nameTagColor || ''));
        if (tagChanged && isPremiumGuild(ctx.guildId)) {
          // The tag is drawn on every club's image board: redraw them all.
          for (const club of listGuildDashboardClubs(ctx.guildId)) void refreshAutoLeaderboard(ctx.guildId, club.circleId, { priority: 'cron' });
        }
        return res.json({
          theme: site.theme,
          siteName: genericSiteName(site.siteName) ? '' : site.siteName,
          applyWebhookUrl: site.applyWebhookUrl || '',
          nameTag: site.nameTag || '',
          nameTagColor: site.nameTagColor || '',
          slug: site.slug || null,
          path: `/g/${site.slug || ctx.guildId}`,
        });
      }
      if (req.body?.leaderboard === true) {
        const circleId = String(req.body.circleId || '');
        if (!isGuildClubRegistered(ctx.guildId, circleId)) return res.status(404).json({ error: 'Club not found.' });
        const before = getGuildClubSettings(ctx.guildId, circleId);
        const patch = {};
        for (const key of ['showTotal', 'showAvg', 'showToday']) {
          if (req.body[key] !== undefined) patch[key] = req.body[key] !== false;
        }
        if (req.body.leaderboardFormat !== undefined) {
          const format = req.body.leaderboardFormat === 'embed' ? 'embed' : 'image';
          if (format === 'image' && !isPremiumGuild(ctx.guildId)) {
            return res.status(403).json({ error: 'Image leaderboards are a Premium feature.' });
          }
          patch.leaderboardFormat = format;
        }
        const channelIds = new Set();
        if (req.body.reportChannelId !== undefined) {
          const raw = req.body.reportChannelId;
          const channel = normalizeReportChannel(raw);
          if (raw && !channel) return res.status(400).json({ error: 'Pick a channel for the monthly report.' });
          if (channel && channel !== REPORT_CHANNEL_OFF) channelIds.add(channel);
          patch.reportChannelId = channel;
        }
        const boardChannel = req.body.leaderboardChannelId ? String(req.body.leaderboardChannelId) : null;
        if (boardChannel) {
          if (!/^\d{5,25}$/.test(boardChannel)) return res.status(400).json({ error: 'Pick a channel for the leaderboard.' });
          channelIds.add(boardChannel);
        }
        if (channelIds.size) {
          // Only post into channels that belong to this server.
          let known = null;
          try {
            known = new Set((await listPostableChannels(ctx.guildId)).map((ch) => ch.id));
          } catch {
            known = null;
          }
          if (known && [...channelIds].some((id) => !known.has(id))) {
            return res.status(400).json({ error: 'That channel is not a text channel in this server.' });
          }
        }
        updateGuildClubSettings(ctx.guildId, circleId, patch);
        let board = null;
        if (boardChannel) {
          try {
            board = await postLeaderboardToChannel(ctx.guildId, circleId, boardChannel);
          } catch (error) {
            return res.status(502).json({ error: `Settings saved, but the leaderboard could not be posted: ${error.message}` });
          }
        } else {
          const after = getGuildClubSettings(ctx.guildId, circleId);
          const redraw = ['showTotal', 'showAvg', 'showToday', 'leaderboardFormat'].some((key) => before[key] !== after[key]);
          if (redraw) void refreshAutoLeaderboard(ctx.guildId, circleId, { priority: 'cron' });
        }
        const saved = getGuildClubSettings(ctx.guildId, circleId);
        return res.json({
          circleId,
          showTotal: saved.showTotal,
          showAvg: saved.showAvg,
          showToday: saved.showToday,
          leaderboardFormat: saved.leaderboardFormat,
          reportChannelId: saved.reportChannelId,
          leaderboardChannelId: board?.channelId
            ?? getAllLeaderboardChannels().find((e) => String(e.guildId) === String(ctx.guildId) && String(e.circleId) === circleId)?.channelId
            ?? null,
        });
      }
      if (req.body?.order === true && Array.isArray(req.body.circleIds)) {
        await setClubOrder(ctx.guildId, req.body.circleIds);
        const clubs = await applyDynamicDailyTargets(
          await hydrateClubTargets(ctx.guildId, listGuildDashboardClubs(ctx.guildId)),
        );
        return res.json({ clubs });
      }
      if (req.body?.staff === true) {
        if (req.body.remove) {
          await removeStaffExtra(ctx.guildId, req.body.discordId);
          return res.json({ ok: true, discordId: req.body.discordId });
        }
        const staff = await addStaffExtra(ctx.guildId, req.body);
        return res.json({ staff: { ...staff, source: 'staff', clubIds: ctx.user.clubIds } });
      }
      if (req.body?.link === true || req.query.link === '1') {
        const saved = await upsertMemberLink(ctx.guildId, req.body.umaId, req.body.discordId);
        return res.json({ umaId: req.body.umaId, discordId: saved?.discordId || null });
      }
      const circleId = String(req.query.circleId || req.body.circleId || '');
      const colorBefore = getClubSettingsMap(ctx.guildId)[circleId]?.cardColor || null;
      const previous = getGuildClubs(ctx.guildId).find((club) => String(club.circleId) === circleId);
      const dynamic = req.body.dynamicRequirement === true;
      // Follow the club rank picked above; a club with no rank badge keeps the tier it follows.
      const followTier = dynamic ? (tierForRankGrade(req.body.rankGrade) || previous?.targetTier || null) : null;
      if (dynamic && !followTier) {
        return res.status(400).json({ error: 'Pick a club rank to follow its uma.moe threshold.' });
      }
      const settings = await upsertClubSettings(ctx.guildId, circleId, {
        dailyTarget: req.body.dailyTarget,
        severeRatio: req.body.severeRatio,
        inactiveDays: req.body.inactiveDays,
        promotionEnabled: req.body.promotionEnabled,
        dynamicRequirement: req.body.dynamicRequirement === true,
        rankGrade: req.body.rankGrade ?? null,
        cardColor: req.body.cardColor || null,
        cardColor2: req.body.cardColor2 || null,
        name: req.body.name,
      });
      // The requirement is the bot's own club target too (what /leaderboard and the posted board
      // use), so the dashboard and Discord can never show two different numbers.
      const daily = Math.trunc(Number(req.body.dailyTarget));
      const targetPatch = dynamic
        ? { targetTier: followTier, manualTarget: null }
        : { targetTier: null, manualTarget: Number.isFinite(daily) && daily > 0 ? daily : null };
      const targetChanged = previous
        && (previous.targetTier !== targetPatch.targetTier || previous.manualTarget !== targetPatch.manualTarget);
      if (targetChanged) updateGuildClubSettings(ctx.guildId, circleId, targetPatch);
      const tagSite = getSite(ctx.guildId);
      const tagRecolored = (settings.cardColor || null) !== colorBefore && tagSite.nameTag && !tagSite.nameTagColor && isPremiumGuild(ctx.guildId);
      if (targetChanged || tagRecolored) {
        // The image board shows the target; without a network tag color, it draws the club tag
        // in the card color.
        void refreshAutoLeaderboard(ctx.guildId, circleId, { priority: 'cron' });
      }
      res.json({ circleId, ...settings, name: req.body.name });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/planning', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const plan = getPlanning(ctx.guildId);
      res.json({
        ...plan,
        clubs: listGuildDashboardClubs(ctx.guildId),
        user: ctx.user,
      });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.put('/planning', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const plan = await savePlanning(ctx.guildId, req.body.assignments || []);
      res.json(plan);
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.post('/planning', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      if (req.query.action === 'confirm') {
        return res.json(await confirmPlanning(ctx.guildId));
      }
      res.status(400).json({ error: 'Unknown planning action.' });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.get('/blacklist', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      res.json({ entries: listBlacklist(ctx.guildId), user: ctx.user });
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.post('/blacklist', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const entry = await addBlacklist(ctx.guildId, {
        ...req.body,
        createdBy: ctx.user.discordId,
      });
      res.status(201).json(entry);
    } catch (error) {
      jsonError(res, error);
    }
  });

  api.delete('/blacklist', async (req, res) => {
    try {
      const ctx = await requireManager(req, res);
      if (!ctx) return;
      const ok = await deleteBlacklist(ctx.guildId, req.query.id);
      res.status(ok ? 204 : 404).end();
    } catch (error) {
      jsonError(res, error);
    }
  });

  app.use('/api', api);

  const distCandidates = [
    path.resolve(__dirname, '../web/dashboard'),
    path.resolve(__dirname, '../../UmaClubDashboard/dist'),
  ];
  const RESERVED_ROOT_SEGMENTS = RESERVED_SLUGS;
  const dist = distCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
  if (dist) {
    // /gamba and /admin get their own copy of index.html (gamba.html,
    // admin.html) so link previews describe that section, not the clubs.
    // Older dashboard builds lack them, so fall back to index.html.
    const pageFor = (reqPath) => {
      const section = ['gamba', 'admin', 'help'].find((name) => reqPath === `/${name}` || reqPath.startsWith(`/${name}/`));
      const file = section ? path.join(dist, `${section}.html`) : null;
      return file && fs.existsSync(file) ? file : path.join(dist, 'index.html');
    };
    app.use(express.static(dist));
    app.get(['/g/:tenant', '/staff', '/tourney', '/apply', '/admin', '/admin/*', '/gamba', '/gamba/*', '/help'], (req, res) => {
      res.sendFile(pageFor(req.path));
    });
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      if (req.path.startsWith('/api') || req.path.startsWith('/assets') || req.path === '/interactions') return next();
      if (req.path.startsWith('/g/') || req.path === '/admin' || req.path.startsWith('/admin/') || req.path === '/gamba' || req.path.startsWith('/gamba/')) {
        return res.sendFile(pageFor(req.path));
      }
      // Root-level network slug, e.g. /bunny. Reserved words always win, so
      // /staff, /apply and /tourney can never be claimed as a slug.
      const segments = req.path.split('/').filter(Boolean);
      if (segments.length === 1 && !RESERVED_ROOT_SEGMENTS.has(segments[0])) {
        return res.sendFile(path.join(dist, 'index.html'));
      }
      return next();
    });
    console.log(`Dashboard UI serving from ${dist}`);
  } else {
    app.get(['/g/:tenant', '/g/:tenant/*', '/:slug'], (req, res, next) => {
      const ref = req.params.tenant || req.params.slug;
      if (ref === 'admin' || ref === 'gamba') {
        return res.type('html').send(`<p>Build the dashboard frontend into <code>web/dashboard</code> to use /${ref}.</p>`);
      }
      if (req.params.slug && RESERVED_ROOT_SEGMENTS.has(req.params.slug)) return next();
      const guildId = resolveGuildRef(ref);
      if (!guildId) return res.status(404).send('Unknown dashboard.');
      res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Tazuna dashboard</title>
        <p>Premium dashboard API is running for this bot. Build the UmaClubDashboard frontend into <code>web/dashboard</code> (or <code>UmaClubDashboard/dist</code>) and restart.</p>
        <p>API: <a href="/api/public/dashboard?guild=${encodeURIComponent(guildId || '')}">/api/public/dashboard</a></p>`);
    });
  }
}

export function dashboardPublicUrl(guildId) {
  const base = String(process.env.DASHBOARD_PUBLIC_URL || process.env.SITE_URL || '').replace(/\/$/, '');
  if (!base || !guildId) return null;
  const site = getSite(guildId);
  return `${base}/g/${site.slug || guildId}`;
}
