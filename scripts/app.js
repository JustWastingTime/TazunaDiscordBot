import 'dotenv/config';
import express from 'express';

// Validate required env vars at startup (fail fast with clear message)
const PUBLIC_KEY = process.env.PUBLIC_KEY || process.env.DISCORD_PUBLIC_KEY;
if (!PUBLIC_KEY) {
  console.error("Missing required env var: PUBLIC_KEY (Discord Application Public Key)");
  console.error("Add it in Railway: Project → Service → Variables → PUBLIC_KEY = <your public key>");
  process.exit(1);
}
import fs from 'fs';
import {
  ButtonStyleTypes,
  InteractionResponseFlags,
  InteractionResponseType,
  InteractionType,
  verifyKeyMiddleware,
} from 'discord-interactions';
import { buildLohEmbed, findLoh, lohAutocompleteChoices, lohNotFoundMessage } from './leagueOfHeroes.js';
import { buildSkillMapOptions, lohMapChoice, lohNumberFromKey, openTourneyMapChoices, parseSkillMapSelectValue, upcomingLoh } from './skillMapChoices.js';
import {
  buildTourneyMessage,
  findTourney,
  getTourney,
  legacyRacesNotImported,
  listTourneys,
  tourneyAutocompleteChoices,
  tourneyCustomRaces,
  tourneyNotFoundMessage,
  tourneyRaceMapKey,
} from './tourneys.js';
import { scheduleColors, truncate, buildSupporterEmbed, buildSupporterComponents, buildSupporterEventEmbed, buildSkillEmbed, buildSkillComponents, parseSkillNavCustomId, getColor, getCustomEmoji, parseEmojiForDropdown, buildEventEmbed, buildUmaEmbed, buildUmaComponents, buildRaceEmbed, buildCMEmbed, buildMapEmbed, capitalize, buildResourceEmbed, buildEpithetEmbed, buildEpithetListPayload, EPITHET_PAGINATION_ID_PREFIX, DiscordRequest } from './utils.js';
import cache, { updateCache } from './githubCache.js';
import { handleHelpCommand, handleHelpComponent, helpAutocompleteChoices, isHelpCommand, isHelpComponent } from './helpHandlers.js';
import { buildTextFallback, shouldRetryAsText } from './discordFollowup.js';
import { renderCourseMapPng } from './courseMapRenderer.js';
import {
  getUpcomingChampionsMeet,
  getSelectableChampionsMeets,
  getCourseMapDataFromCm,
  getCourseMapDataFromMap,
  resolveMapOverride,
  resolveMapOverrideSelection,
  resolveMapCatalogMatches,
  buildMapCatalogAutocompleteChoices,
  resolveMapSource,
  buildMapOverrideAutocompleteChoices,
  resolveSkillActivationOverlay,
  buildSkillMapCacheKey,
  ensureDirectory,
  resolveSkillMapOutputPath,
} from './skillCourseMap.js';
import {
  getAvailableCmNumbers,
  getSkillCmRange,
  setSkillCmRange,
} from './skillCmRange.js';
import {
  buildLeaderboardAutocompleteChoices,
  buildRegisteredClubAutocompleteChoices,
  dispatchClubCommand,
  handleClubComponent,
  isClubCommand,
  resolveAutocompleteFocus,
  runClubComponentAction,
  runProfilePick,
} from './clubHandlers.js';
import { parseProfilePageButton, profilePageResponse } from './profilePages.js';
import {
  parseClubSettingsComponent,
  parseClubSettingsModal,
  runClubSettingsComponentAction,
  runClubSettingsModalSubmit,
} from './clubSettingsUi.js';
import { fetchCircleData, getActiveCutoffMs, getRankThresholds, getUmaApiKey, getUmaQueueBreakdown, getUmaQueueStats, isMemberActive, loadClubReportInput } from './clubService.js';

const CLUB_SLOW_REPLY_MS = Math.max(1000, Number(process.env.CLUB_SLOW_REPLY_MS || 45_000));
// A club command that still has no answer after this gets an error instead of "Still waiting"
// forever. If the answer arrives later it still replaces the error.
const CLUB_GIVE_UP_MS = Math.max(CLUB_SLOW_REPLY_MS + 1000, Number(process.env.CLUB_GIVE_UP_MS || 4 * 60_000));
import { startMonthlyReportCron } from './monthlyReport.js';
import { addGambaCoins, ensureQuizUser, isPremiumGuild, listAllGuildClubs, listMonthlyReportTargets, withWalletLock } from './clubDatabase.js';
import { payoutLineFor, runClubPayoutTick } from './clubPayouts.js';
import { crosspostMessage, deleteChannelMessage, deletePersonaMessage, editChannelMessage, fetchGuildMember, sendAsPersona, sendChannelMessage } from './quizDiscord.js';
import {
  KOFI_URL,
  PREMIUM_INFO_ID,
  PREMIUM_TRIAL_ID,
  buildPremiumInfoResponse,
  handleStartTrial,
} from './premium.js';
import { saveSite } from './dashboardStore.js';
import { startLeaderboardCron } from './clubLeaderboardCron.js';
import { mountDashboard } from './dashboardRoutes.js';
import {
  dispatchQuizCommand,
  handleQuizAnswer,
  handleQuizAnswerComponent,
  isQuizCommand,
} from './quizHandlers.js';
import {
  dispatchGambacoinCommand,
  handleGambaDonateClick,
  handleGambaDonateComponent,
  isGambacoinCommand,
} from './gambacoinHandlers.js';
import {
  buildEventAutocomplete,
  dispatchEventCommand,
  dispatchGambaCommand,
  handleGambaBetClick,
  handleGambaBetComponent,
  handleGambaWagerClick,
  handleGambaWagerComponent,
  isEventGamblingCommand,
  isGambaCommand,
} from './eventHandlers.js';
import { startEventCron } from './eventCron.js';
import { reloadEventsFromDisk } from './eventService.js';
import { resumeActiveQuizzes } from './quizRunner.js';
import { startQuizRemoteSync } from './quizStorage.js';
import {
  applyScheduleCmDate,
  buildScheduleAutocompleteChoices,
  getCurrentMonthEventById,
  getCurrentMonthSchedule,
  listScheduleEvents,
} from './scheduleService.js';
import {
  buildGuideAutocompleteChoices,
  findGuideByIdOrQuery,
  findGuides,
} from './guideService.js';
import {
  dispatchSignupCommand,
  handleSignupComponent,
  handleSignupToggleClick,
  isSignupCommand,
} from './signupHandlers.js';
import { startSignupCron } from './signupCron.js';
import { listBrackets } from './gambaBrackets.js';
import { birthdayAutocomplete, dispatchBirthdayCommand, isBirthdayCommand } from './birthdayHandlers.js';
import {
  buildPostedMessage,
  buildPreviewMessage,
  currentDraft,
  handleAnnounceCommand,
  handleAnnounceComponent,
  handleAnnounceModal,
  isAnnounceCommand,
  isAnnounceComponent,
  isAnnounceModal,
  postAnnouncement,
  postStartupPreview,
} from './announcements.js';
import { startBirthdayCron } from './birthdays.js';
import {
  dispatchMineAlarmCommand,
  handleMineAlarmClick,
  handleMineAlarmComponent,
  isMineAlarmCommand,
} from './mineAlarmHandlers.js';
import {
  handleApplicationCancel,
  handleApplicationDecision,
  handleApplicationModalSubmit,
  handleClearApplicationList,
  handleOpenApplicationModal,
  handleSetApplicationChannelCommand,
  isApplicationChannelCommand,
  isApplicationModalSubmit,
  parseApplicationComponent,
} from './applicationHandlers.js';
import { startMineAlarmCron } from './mineAlarmCron.js';
import { resumeMineAlarmsOnBoot } from './mineAlarmService.js';

import path from 'path';
import { DATA_DIR } from './dataDir.js';
import { MEDIA_DIR as QUIZ_MEDIA_DIR, MEDIA_ROUTE as QUIZ_MEDIA_ROUTE } from './quizMedia.js';
import { fileURLToPath } from "url";

/** The Paddock bracket page linked to a tourney, when there is one and the site URL is set. */
function tourneyBracketUrl(tourney) {
  const base = String(process.env.DASHBOARD_PUBLIC_URL || process.env.SITE_URL || '').trim().replace(/\/$/, '');
  if (!/^https:\/\//.test(base)) return null;
  const bracket = listBrackets().find((item) => item.tourneyId && item.tourneyId === tourney.id);
  return bracket ? `${base}/gamba/brackets/${encodeURIComponent(bracket.id)}/live` : null;
}

// ESM-friendly __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const MAP_RENDERER_CACHE_VERSION = 'v3';

const characters = cache.characters;
const supporters = cache.supporters;
const events = cache.events;
const skills = cache.skills;
const races = cache.races;
const champsmeets = cache.champsmeets;
const legendraces = cache.legendraces;
const misc = cache.misc;
const resources = cache.resources;
const epithets = cache.epithets;
const guides = cache.guides;

function getRequestBaseUrl(req) {
  const protocol = req.get('x-forwarded-proto') || req.protocol || 'http';
  const host = req.get('host');
  return host ? `${protocol}://${host}` : null;
}

function getSupporterMatchesForSkill(skillName) {
  const matches = supporters.filter(s => {
    if (s.rarity == "r") return false;
    return (
      s.support_skills?.some(sk => sk.toLowerCase() === skillName.toLowerCase()) ||
      s.event_skills?.some(sk => sk.toLowerCase() === skillName.toLowerCase())
    );
  });

  // Sort supporters by rarity (ssr first)
  matches.sort((a, b) => {
    const order = { ssr: 0, sr: 1 };
    return order[a.rarity.toLowerCase()] - order[b.rarity.toLowerCase()];
  });
  return matches;
}

// Map menus under a skill chart: one for Champions Meets + the upcoming League
// of Heroes, and a second for open tourney races (only when a tourney is open).
// Both use custom_id prefix skill_cm_select so one handler serves them.
function buildSkillMapDropdownRows(skill, selectableCms, extraMaps, selectedKey) {
  const identifier = skill.gametora_id ?? skill.skill_name;
  const extras = Array.isArray(extraMaps) ? extraMaps : [];
  const rows = [];

  const cmOptions = buildSkillMapOptions(selectableCms, extras.filter((e) => e.kind !== 'tourney'), selectedKey, identifier);
  // One option is still worth showing when a tourney map is picked: it's the way back.
  const cmSelected = cmOptions.some((o) => o.default);
  if (cmOptions.length >= 2 || (cmOptions.length === 1 && !cmSelected)) {
    rows.push({
      type: 1,
      components: [{
        type: 3,
        custom_id: 'skill_cm_select',
        placeholder: 'Select a Champions Meet or LoH map',
        options: cmOptions,
      }],
    });
  }

  const tourneyOptions = buildSkillMapOptions([], extras.filter((e) => e.kind === 'tourney'), selectedKey, identifier);
  if (tourneyOptions.length) {
    rows.push({
      type: 1,
      components: [{
        type: 3,
        custom_id: 'skill_cm_select:tourney',
        placeholder: 'Select a tourney map',
        options: tourneyOptions,
      }],
    });
  }
  return rows;
}

function buildSkillMapOverrideDropdownRow(skill, mapMatches, selectedKey, mapOverrideQuery) {
  if (!Array.isArray(mapMatches) || mapMatches.length < 2 || !selectedKey) return null;

  const identifier = skill.gametora_id ?? skill.skill_name;
  const querySuffix = mapOverrideQuery ? `|${mapOverrideQuery}` : '';
  const options = mapMatches.slice(0, 25).map((entry) => {
    const track = entry.context?.track ?? {};
    const subtitle = [track.racetrack, track.distance_meters, track.terrain, track.distance_type]
      .filter(Boolean)
      .join(' - ');
    return {
      label: entry.label.slice(0, 100),
      value: `${entry.key}|${identifier}${querySuffix}`.slice(0, 100),
      description: subtitle ? subtitle.slice(0, 100) : undefined,
      default: entry.key === selectedKey,
    };
  });

  return {
    type: 1,
    components: [
      {
        type: 3,
        custom_id: 'skill_map_override_select',
        placeholder: 'Select a course map',
        options,
      },
    ],
  };
}

function parseSkillMapOverrideSelectValue(rawValue) {
  const parts = String(rawValue ?? '').split('|');
  if (parts.length < 2) return null;
  return {
    mapKey: parts[0],
    identifier: parts[1],
    mapOverrideQuery: parts.slice(2).join('|') || null,
  };
}

function attachSkillMapDropdowns(result, skill, {
  override,
  mapOverrideCandidates,
  mapOverrideQuery,
  chartCapable = true,
}) {
  if (mapOverrideCandidates.length >= 2 && override) {
    const dropdownRow = buildSkillMapOverrideDropdownRow(
      skill,
      mapOverrideCandidates,
      override.key,
      mapOverrideQuery
    );
    if (dropdownRow) result.mapComponents.push(dropdownRow);
    return;
  }

  if (!override && chartCapable && result._selectedMapKey) {
    result.mapComponents.push(...buildSkillMapDropdownRows(skill, result._selectableCms, result._extraMaps, result._selectedMapKey));
  }
}

// Inserts map selector rows before the skill button row (upgrade/downgrade/
// visualizer links), while keeping other dropdown rows above them.
function composeSkillComponents(baseComponents, mapComponents) {
  const base = Array.isArray(baseComponents) ? baseComponents : [];
  const mapRows = Array.isArray(mapComponents) ? mapComponents : [];
  if (mapRows.length === 0) return base;

  const firstButtonRowIndex = base.findIndex((row) =>
    Array.isArray(row?.components) && row.components.some((component) => component?.type === 2)
  );

  if (firstButtonRowIndex === -1) {
    return [...base, ...mapRows];
  }

  return [
    ...base.slice(0, firstButtonRowIndex),
    ...mapRows,
    ...base.slice(firstButtonRowIndex),
  ];
}

const SCHEDULE_TYPE_META = {
  character_banner: { label: 'Character Banner', color: scheduleColors.Banner },
  support_card_banner: { label: 'Support Banner', color: scheduleColors.Banner },
  story_event: { label: 'Story Event', color: scheduleColors['Story Event'] },
  champions_meeting: { label: 'Champions Meeting', color: scheduleColors['Champions Meeting'] },
  campaign: { label: 'Campaign', color: scheduleColors.Scenario },
  paid_banner: { label: 'Paid Banner', color: scheduleColors.Banner },
  anniversary: { label: 'Anniversary', color: scheduleColors.Anniversary },
};

function getScheduleTypeMeta(type) {
  return SCHEDULE_TYPE_META[type] || { label: 'Event', color: scheduleColors.Default };
}

function toDiscordTimestamp(isoString) {
  const ms = Date.parse(String(isoString || ''));
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

function formatScheduleDateLine(event) {
  const startTs = toDiscordTimestamp(event.startAt);
  const endTs = toDiscordTimestamp(event.endAt);
  if (!startTs) return 'Date unavailable';
  if (endTs && endTs !== startTs) {
    return `<t:${startTs}:F> - <t:${endTs}:F>`;
  }
  return `<t:${startTs}:F>`;
}

function formatScheduleOptionRange(event) {
  const startMs = Date.parse(String(event.startAt || ''));
  if (!Number.isFinite(startMs)) return 'Date TBD';
  const start = new Date(startMs);
  const startLabel = start.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const endMs = Date.parse(String(event.endAt || ''));
  if (!Number.isFinite(endMs) || endMs === startMs) return startLabel;
  const end = new Date(endMs);
  const endLabel = end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${startLabel} - ${endLabel}`;
}

function buildScheduleSelectRow(events, selectedId) {
  if (!events.length) return [];
  return [
    {
      type: 1,
      components: [
        {
          type: 3,
          custom_id: 'schedule_select',
          placeholder: 'Check other events',
          options: events.slice(0, 25).map((event) => ({
            label: event.title.length > 100 ? `${event.title.slice(0, 97)}...` : event.title,
            value: event.id,
            description: `${getScheduleTypeMeta(event.type).label} • ${formatScheduleOptionRange(event)}`.slice(0, 100),
            default: event.id === selectedId,
          })),
        },
      ],
    },
  ];
}

function findSupporterByPickupId(pickupId) {
  return supporters.find((card) => card.id.startsWith(`${pickupId} `)) || null;
}

function findCharacterByPickupId(pickupId) {
  return characters.find((card) =>
    card.id.startsWith(`${pickupId} -`) || card.id.startsWith(`${pickupId} `)
  ) || null;
}

function buildSchedulePickupRow(event) {
  if (event.source === 'support' && event.pickupCardIds?.length) {
    const options = event.pickupCardIds.map((pickupId) => {
      const card = findSupporterByPickupId(pickupId);
      const label = card
        ? `${card.character_name} - ${card.card_name}`
        : `Support #${pickupId}`;
      return {
        label: label.length > 100 ? `${label.slice(0, 97)}...` : label,
        value: `${event.id}::support::${pickupId}`,
        description: card?.rarity ? card.rarity.toUpperCase() : undefined,
      };
    });
    if (!options.length) return null;
    return {
      type: 1,
      components: [
        {
          type: 3,
          custom_id: 'schedule_pickup_select',
          placeholder: 'View pickup support cards',
          options: options.slice(0, 25),
        },
      ],
    };
  }

  if (event.source === 'character' && event.pickupCardIds?.length) {
    const options = event.pickupCardIds.map((pickupId) => {
      const card = findCharacterByPickupId(pickupId);
      const label = card
        ? `${card.character_name} (${card.type})`
        : `Uma #${pickupId}`;
      return {
        label: label.length > 100 ? `${label.slice(0, 97)}...` : label,
        value: `${event.id}::character::${pickupId}`,
        description: card?.costume ? card.costume.slice(0, 100) : undefined,
      };
    });
    if (!options.length) return null;
    return {
      type: 1,
      components: [
        {
          type: 3,
          custom_id: 'schedule_pickup_select',
          placeholder: 'View pickup characters',
          options: options.slice(0, 25),
        },
      ],
    };
  }

  return null;
}

function buildScheduleComponents(event, activeEvents) {
  const rows = buildScheduleSelectRow(activeEvents, event.id);
  const pickupRow = buildSchedulePickupRow(event);
  if (pickupRow) rows.push(pickupRow);
  return rows;
}

function formatChampionsDescription(description) {
  return String(description || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .trim();
}

function buildScheduleEmbed(event) {
  const typeMeta = getScheduleTypeMeta(event.type);
  const startRelative = toDiscordTimestamp(event.startAt);
  const descriptionLines = [
    `**Type:** ${typeMeta.label}`,
    `**Window:** ${formatScheduleDateLine(event)}`,
    startRelative ? `**Starts:** <t:${startRelative}:R>` : '',
  ];

  if (event.source === 'champions' && event.description) {
    descriptionLines.push('', formatChampionsDescription(event.description));
  }

  const embed = {
    title: event.title,
    color: typeMeta.color,
    description: descriptionLines.filter(Boolean).join('\n'),
    footer: { text: '⚠️ Timeline dates are predictions and can change.' },
  };

  if (event.gametoraUrl) {
    embed.url = event.gametoraUrl;
  }

  if (event.imageUrl) {
    embed.image = { url: event.imageUrl };
  }

  return embed;
}

function buildScheduleMessageData(view, options = {}) {
  const selected = options.selected || view.selected;
  const extraEmbeds = options.extraEmbeds || [];
  return {
    content: options.content ?? `📅 ${view.monthLabel} schedule`,
    embeds: [buildScheduleEmbed(selected), ...extraEmbeds],
    components: buildScheduleComponents(selected, view.activeMonthEvents),
  };
}

function parseSchedulePickupValue(rawValue) {
  const [eventId, kind, pickupIdRaw] = String(rawValue || '').split('::');
  const pickupId = Number(pickupIdRaw);
  if (!eventId || !kind || !Number.isFinite(pickupId)) return null;
  return { eventId, kind, pickupId };
}

async function datedChampionsMeets() {
  try {
    const events = await listScheduleEvents();
    return champsmeets.map((cm) => applyScheduleCmDate(cm, events));
  } catch (err) {
    console.warn('[CM] Could not load schedule dates:', err.message);
    return champsmeets;
  }
}

function normalizeSkillMapOptions(options) {
  if (options == null) return {};
  if (typeof options === 'number') return { selectedCmNumber: options };
  return options;
}

function skillMapFilePrefix(mapContextKey) {
  return String(mapContextKey ?? 'map').replace(/[^a-zA-Z0-9._-]+/g, '-');
}

// Returns { embed, mapComponents } where mapComponents holds the optional
// Champions Meet selector row. selectedCmNumber forces a specific CM map.
// mapOverride resolves a catalog/custom-race map instead of the CM default.
async function buildSkillEmbedWithMap(skill, supporterList, req, options = {}) {
  const {
    selectedCmNumber = null,
    mapOverride = null,
    mapOverrideQuery = null,
  } = normalizeSkillMapOptions(options);
  const embed = buildSkillEmbed(skill, supporterList);
  const result = { embed, mapComponents: [], mapOverrideKey: null, mapCid: null };

  let override = null;
  let mapOverrideCandidates = [];
  let activeMapOverrideQuery = mapOverrideQuery;

  // A LoH or open tourney race picked from the map dropdown (or carried over by
  // the upgrade/evolution buttons) stays in the dropdown mode.
  const extraMaps = skillExtraMaps();
  let extraPick = null;
  if (mapOverride && !mapOverrideQuery) {
    extraPick = extraMaps.find((extra) => extra.key === mapOverride) ?? null;
    const lohNumber = lohNumberFromKey(mapOverride);
    if (!extraPick && lohNumber != null) {
      const loh = findLoh(cache.leagueofheroes, lohNumber);
      if (loh) {
        extraPick = lohMapChoice(loh);
        extraMaps.push(extraPick);
      }
    }
  }

  if (mapOverride && !extraPick) {
    if (mapOverrideQuery) {
      override = resolveMapOverride(mapOverride, cache.maps, mapCustomRaces());
      mapOverrideCandidates = resolveMapCatalogMatches(mapOverrideQuery, cache.maps, mapCustomRaces());
      if (mapOverrideCandidates.length < 2) mapOverrideCandidates = [];
    } else {
      const selection = resolveMapOverrideSelection(mapOverride, cache.maps, mapCustomRaces());
      override = selection.entry;
      mapOverrideCandidates = selection.candidates;
      activeMapOverrideQuery = selection.query;
    }
  }
  if (override) result.mapOverrideKey = override.key;
  let mapData = null;
  let overlayCm = null;
  let mapLabel = null;
  let mapContextKey = null;

  if (override) {
    mapData = getCourseMapDataFromMap(override.rawMap, override.context);
    overlayCm = override.context;
    mapLabel = override.label;
    mapContextKey = override.key;
    result.mapCid = override.rawMap?.cid ?? null;
  } else {
    const datedCms = await datedChampionsMeets();
    const upcomingCm = getUpcomingChampionsMeet(datedCms);
    const { min: skillCmMin, max: skillCmMax } = getSkillCmRange();

    const selectableCms = getSelectableChampionsMeets(datedCms, {
      fromCmNumber: skillCmMin,
      maxCmNumber: skillCmMax,
      mapsCatalog: cache.maps,
    });
    if (selectableCms.length === 0 && !extraPick) return result;
    result._selectableCms = selectableCms;
    result._extraMaps = extraMaps;

    if (extraPick?.kind === 'loh') {
      const loh = extraPick.loh;
      mapData = getCourseMapDataFromCm(loh, cache.maps);
      overlayCm = loh;
      mapLabel = loh.name || `League of Heroes ${loh.number}`;
      mapContextKey = extraPick.key;
      result.mapCid = resolveMapSource(loh, cache.maps)?.cid ?? null;
    } else if (extraPick) {
      const entry = resolveMapOverride(extraPick.key, cache.maps, mapCustomRaces());
      if (!entry) return result;
      mapData = getCourseMapDataFromMap(entry.rawMap, entry.context);
      overlayCm = entry.context;
      mapLabel = entry.label;
      mapContextKey = entry.key;
      result.mapCid = entry.rawMap?.cid ?? null;
    } else {
      let activeCm = null;
      if (selectedCmNumber != null) {
        activeCm = selectableCms.find((cm) => Number(cm.number) === Number(selectedCmNumber)) ?? null;
      }
      if (!activeCm) {
        activeCm =
          (upcomingCm && selectableCms.find((cm) => Number(cm.number) === Number(upcomingCm.number))) ||
          selectableCms[0];
      }

      mapData = getCourseMapDataFromCm(activeCm, cache.maps);
      overlayCm = activeCm;
      mapLabel = activeCm.name;
      mapContextKey = `cm:${activeCm.number}`;
      result.mapCid = resolveMapSource(activeCm, cache.maps)?.cid ?? null;
    }
    result._selectedMapKey = extraPick ? extraPick.key : mapContextKey;
    // Upgrade/downgrade/evolution buttons keep showing the picked LoH or tourney course.
    if (extraPick) result.mapOverrideKey = extraPick.key;
  }

  if (!mapData) return result;

  const overlay = resolveSkillActivationOverlay(skill, overlayCm, mapData);

  const chartCapable =
    skill.activation_map?.show_chart === true ||
    (Array.isArray(skill.activation_map?.triggers) && skill.activation_map.triggers.length > 0);

  if (!overlay.shouldShowChart) {
    attachSkillMapDropdowns(result, skill, {
      override,
      mapOverrideCandidates,
      mapOverrideQuery: activeMapOverrideQuery,
      chartCapable,
    });
    return result;
  }

  const cacheKey = buildSkillMapCacheKey({
    cmNumber: overlayCm?.number,
    mapContextKey,
    skillId: skill.gametora_id ?? skill.skill_name,
    mapData,
    markers: overlay.markers,
    doesNotWork: overlay.doesNotWork,
    rendererVersion: MAP_RENDERER_CACHE_VERSION,
  });
  const fileName = `${skillMapFilePrefix(mapContextKey)}-${cacheKey}.png`;
  const outputPath = resolveSkillMapOutputPath(PROJECT_ROOT, fileName);
  if (!fs.existsSync(outputPath)) {
    await ensureDirectory(path.dirname(outputPath));
    await renderCourseMapPng(mapData, outputPath, {
      width: 1500,
      height: 360,
      skillMarkers: overlay.markers,
      warningText: overlay.doesNotWork ? 'DOES NOT WORK' : undefined,
    });
  }

  const baseUrl = getRequestBaseUrl(req);
  if (baseUrl) {
    embed.image = { url: `${baseUrl}/assets/generated/skill-maps/${fileName}` };
  }

  const suffix = `Map overlay: ${mapLabel} • Report any errors using /bugreport`;
  embed.footer = embed.footer?.text
    ? { text: `${embed.footer.text} • ${suffix}` }
    : { text: suffix };

  attachSkillMapDropdowns(result, skill, {
    override,
    mapOverrideCandidates,
    mapOverrideQuery: activeMapOverrideQuery,
    chartCapable: true,
  });

  return result;
}

// Course map PNG for a Champions Meet, or a League of Heroes with prefix 'loh'.
async function resolveCmMapImageUrl(cm, req, { prefix = 'cm' } = {}) {
  const mapData = getCourseMapDataFromCm(cm, cache.maps);
  if (!mapData) return null;

  const cacheKey = buildSkillMapCacheKey({
    cmNumber: cm.number,
    mapContextKey: prefix === 'cm' ? undefined : `${prefix}:${cm.number}`,
    skillId: `${prefix}-map`,
    mapData,
    markers: [],
    rendererVersion: MAP_RENDERER_CACHE_VERSION,
  });
  const fileName = `${prefix}${cm.number}-${cacheKey}.png`;
  const outputPath = resolveSkillMapOutputPath(PROJECT_ROOT, fileName);
  if (!fs.existsSync(outputPath)) {
    await ensureDirectory(path.dirname(outputPath));
    await renderCourseMapPng(mapData, outputPath, {
      width: 1500,
      height: 360,
      skillMarkers: [],
    });
  }

  const baseUrl = getRequestBaseUrl(req);
  if (!baseUrl) return null;
  return `${baseUrl}/assets/generated/skill-maps/${fileName}`;
}

async function resolveCatalogMapImageUrl(resolved, req) {
  const mapData = getCourseMapDataFromMap(resolved.rawMap, resolved.context);
  if (!mapData) return null;

  const cacheKey = buildSkillMapCacheKey({
    mapContextKey: resolved.key,
    skillId: "catalog-map",
    mapData,
    markers: [],
    rendererVersion: MAP_RENDERER_CACHE_VERSION,
  });
  const fileName = `${skillMapFilePrefix(resolved.key)}-${cacheKey}.png`;
  const outputPath = resolveSkillMapOutputPath(PROJECT_ROOT, fileName);
  if (!fs.existsSync(outputPath)) {
    await ensureDirectory(path.dirname(outputPath));
    await renderCourseMapPng(mapData, outputPath, {
      width: 1500,
      height: 360,
      skillMarkers: [],
    });
  }

  const baseUrl = getRequestBaseUrl(req);
  if (!baseUrl) return null;
  return `${baseUrl}/assets/generated/skill-maps/${fileName}`;
}

async function buildMapLookupPayload(resolved, req, staminaOptions = {}) {
  const imageUrl = await resolveCatalogMapImageUrl(resolved, req);
  return buildMapEmbed(resolved, imageUrl, staminaOptions);
}

// /map's optional stamina estimate stats. Only what was given, so a race's own ground still wins.
function mapStaminaOptions(options = []) {
  const out = {};
  for (const key of ['speed', 'guts', 'wit', 'ground', 'heal']) {
    const value = options.find((opt) => opt.name === key)?.value;
    if (value != null && value !== '') out[key] = value;
  }
  return out;
}

// The picked stats ride along in the map dropdown's id: map_select:speed:guts:wit:ground:heal.
function mapSelectCustomId(staminaOptions) {
  const parts = ['speed', 'guts', 'wit', 'ground', 'heal'].map((key) => staminaOptions[key] ?? '');
  return parts.some(Boolean) ? `map_select:${parts.join(':')}` : 'map_select';
}

function staminaOptionsFromCustomId(customId) {
  const [, speed, guts, wit, ground, heal] = String(customId).split(':');
  return mapStaminaOptions(Object.entries({ speed, guts, wit, ground, heal }).map(([name, value]) => ({ name, value })));
}

// customraces.json plus every tourney race, so /map and /skill map_override find tourney tracks.
function mapCustomRaces() {
  let tourneyRaces = [];
  let legacy = cache.customraces || [];
  try {
    tourneyRaces = tourneyCustomRaces(cache.maps);
    legacy = legacyRacesNotImported(legacy, listTourneys());
  } catch (err) {
    console.warn('[tourney] could not read tourneys for /map:', err.message);
  }
  return [...legacy, ...tourneyRaces];
}

// The upcoming League of Heroes and every race of an open tourney, for the /skill map dropdown.
function skillExtraMaps() {
  const extras = [];
  const loh = upcomingLoh(cache.leagueofheroes);
  if (loh && getCourseMapDataFromCm(loh, cache.maps)) extras.push(lohMapChoice(loh));
  try {
    extras.push(...openTourneyMapChoices(listTourneys(), cache.maps));
  } catch (err) {
    console.warn('[tourney] could not read tourneys for /skill:', err.message);
  }
  return extras;
}

// Bug report destination (overridable via env)
const BUG_REPORT_GUILD_ID = process.env.BUG_REPORT_GUILD_ID || '1416320822846689333';
const BUG_REPORT_CHANNEL_ID = process.env.BUG_REPORT_CHANNEL_ID || '1495734291253035028';
const SUPPORT_INVITE_URL = process.env.SUPPORT_INVITE_URL || 'https://discord.gg/5BW4gSUVSz';
const BOT_OWNER_IDS = new Set(
  String(process.env.BOT_OWNER_IDS || process.env.BOT_OWNER_ID || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
);

function formatErrorForEmbed(errorLike) {
  if (!errorLike) return 'No error payload provided.';
  if (errorLike instanceof Error) {
    return `${errorLike.name}: ${errorLike.message}\n${errorLike.stack || ''}`.trim();
  }
  if (typeof errorLike === 'object') {
    try {
      return JSON.stringify(errorLike, null, 2);
    } catch (_) {
      return String(errorLike);
    }
  }
  return String(errorLike);
}

const OPS_STATUS_PATH = path.join(DATA_DIR, 'ops-status.json');
const OPS_COLOR_ERROR = 0xE74C3C;
const OPS_COLOR_STARTED = 0x2ECC71;
const BUG_REPORT_COLOR = 0xF1C40F;

function readOpsStatusMessageId() {
  try {
    const parsed = JSON.parse(fs.readFileSync(OPS_STATUS_PATH, 'utf8'));
    const id = String(parsed.statusMessageId || '').trim();
    return id || null;
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      console.warn('[ops] Failed to read status message id:', err.message);
    }
    return null;
  }
}

function writeOpsStatusMessageId(messageId) {
  fs.mkdirSync(path.dirname(OPS_STATUS_PATH), { recursive: true });
  fs.writeFileSync(
    OPS_STATUS_PATH,
    `${JSON.stringify({ statusMessageId: String(messageId) }, null, 2)}\n`,
    'utf8',
  );
}

function buildOpsEmbed(title, description, color) {
  const text = String(description || 'No details').slice(0, 3900);
  return {
    title,
    description: `\`\`\`\n${text}\n\`\`\``,
    color,
    fields: [
      { name: 'Host', value: process.env.HOSTNAME || 'unknown', inline: true },
      { name: 'Node', value: process.version, inline: true },
      { name: 'Time', value: new Date().toISOString(), inline: true },
    ],
  };
}

async function postOpsNotice(title, description, color = OPS_COLOR_ERROR) {
  try {
    await DiscordRequest(`channels/${BUG_REPORT_CHANNEL_ID}/messages`, {
      method: 'POST',
      body: { embeds: [buildOpsEmbed(title, description, color)] },
    });
  } catch (notifyErr) {
    console.error('Failed to post ops notice:', notifyErr);
  }
}

async function upsertStartupNotice() {
  const embed = buildOpsEmbed('✅ Tazuna bot started', `Listening on port ${PORT}`, OPS_COLOR_STARTED);
  const existingId = readOpsStatusMessageId();

  if (existingId) {
    try {
      await DiscordRequest(`channels/${BUG_REPORT_CHANNEL_ID}/messages/${existingId}`, {
        method: 'PATCH',
        body: { embeds: [embed] },
      });
      return;
    } catch (err) {
      console.warn('[ops] Could not edit startup message, posting a new one:', err.message);
    }
  }

  try {
    const res = await DiscordRequest(`channels/${BUG_REPORT_CHANNEL_ID}/messages`, {
      method: 'POST',
      body: { embeds: [embed] },
    });
    const message = await res.json();
    if (message?.id) writeOpsStatusMessageId(message.id);
  } catch (notifyErr) {
    console.error('Failed to post startup notice:', notifyErr);
  }
}

// Create an express app
const app = express();
// Get port, or default to 3000
const PORT = process.env.PORT || 3000;

// Quiz pictures uploaded from the dashboard (data/quiz-media, not in git). Names carry a hash of the bytes, so cache them for good.
app.use(QUIZ_MEDIA_ROUTE, express.static(QUIZ_MEDIA_DIR, { maxAge: '365d', immutable: true, index: false }));
// Serve static assets (including guide images)
app.use('/assets', express.static(path.join(__dirname, '../assets')));
mountDashboard(app);


/**
 * Interactions endpoint URL where Discord will send HTTP requests
 * Parse request body and verifies incoming requests using discord-interactions package
 */
app.post('/interactions', verifyKeyMiddleware(PUBLIC_KEY), catchInteractionErrors(async function (req, res) {
  // Interaction id, type and data
  const { id, type, data, message, token } = req.body;

  /**
   * Handle verification requests
   */
  if (type === InteractionType.PING) {
    return res.send({ type: InteractionResponseType.PONG });
  }

  /**
   * Handle slash command autocomplete requests
   * See https://discord.com/developers/docs/interactions/application-commands#autocomplete
   */
  if (type === InteractionType.APPLICATION_COMMAND_AUTOCOMPLETE) {
    const focus = resolveAutocompleteFocus(data);

    if (data.name === 'club' && focus.optionName === 'clubname') {
      const choices =
        focus.subcommand === 'leaderboard'
          ? buildLeaderboardAutocompleteChoices(req.body.guild_id, focus.value)
          : focus.subcommand === 'setleaderboardchannel'
            ? buildRegisteredClubAutocompleteChoices(req.body.guild_id, focus.value)
            : [];

      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices },
      });
    }

    if (data.name === 'gamba' && focus.optionName === 'name') {
      const choices = buildEventAutocomplete(focus.value);
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices },
      });
    }

    if (data.name === 'help' && focus.optionName === 'command') {
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices: helpAutocompleteChoices(focus.value) },
      });
    }

    if (data.name === 'loh' && focus.optionName === 'number') {
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices: lohAutocompleteChoices(cache.leagueofheroes, focus.value) },
      });
    }

    if (data.name === 'tourney' && focus.optionName === 'name') {
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices: tourneyAutocompleteChoices(listTourneys(), focus.value) },
      });
    }

    if (data.name === 'map' && focus.optionName === 'name') {
      const choices = buildMapCatalogAutocompleteChoices(focus.value, cache.maps, mapCustomRaces());
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices },
      });
    }

    if (data.name === 'skill' && focus.optionName === 'map_override') {
      const choices = buildMapOverrideAutocompleteChoices(focus.value, cache.maps, mapCustomRaces());
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices },
      });
    }

    if (data.name === 'skill' && focus.optionName === 'name') {
      const query = focus.value.trim().toLowerCase();

      // Only start suggesting once the user has typed at least 3 characters.
      if (query.length < 3) {
        return res.send({
          type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
          data: { choices: [] },
        });
      }

      const terms = query.split(/\s+/);
      const matches = skills.filter(s => {
        return terms.every(q =>
          s.skill_name.toLowerCase().includes(q) ||
          s.aliases?.some(a => a.toLowerCase().includes(q))
        );
      });

      // Surface skills whose name starts with the query first, then alphabetical.
      matches.sort((a, b) => {
        const aStarts = a.skill_name.toLowerCase().startsWith(query) ? 0 : 1;
        const bStarts = b.skill_name.toLowerCase().startsWith(query) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return a.skill_name.localeCompare(b.skill_name);
      });

      const choices = matches.slice(0, 25).map(s => ({
        name: s.skill_name.length > 100 ? s.skill_name.slice(0, 100) : s.skill_name,
        value: s.skill_name.length > 100 ? s.skill_name.slice(0, 100) : s.skill_name,
      }));

      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices },
      });
    }

    if (data.name === 'schedule' && focus.optionName === 'name') {
      try {
        const choices = await buildScheduleAutocompleteChoices(focus.value);
        return res.send({
          type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
          data: { choices },
        });
      } catch (err) {
        console.error('Schedule autocomplete failed:', err.message);
        return res.send({
          type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
          data: { choices: [] },
        });
      }
    }

    if (data.name === 'oshi') {
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices: birthdayAutocomplete(data) },
      });
    }

    if (data.name === 'guide' && focus.optionName === 'name') {
      const choices = buildGuideAutocompleteChoices(focus.value, guides);
      return res.send({
        type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices },
      });
    }

    return res.send({
      type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
      data: { choices: [] },
    });
  }

  /**
   * Handle slash command requests
   * See https://discord.com/developers/docs/interactions/application-commands#slash-commands
   */
  if (type === InteractionType.APPLICATION_COMMAND) {
    const { name, options } = data;
    const invokingUserId = req.body.member?.user?.id || req.body.user?.id;

    if (name === 'setcm') {
      if (!invokingUserId || !BOT_OWNER_IDS.has(invokingUserId)) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ You are not allowed to use this command.',
          },
        });
      }

      const start = options?.find((opt) => opt.name === 'start')?.value;
      const end = options?.find((opt) => opt.name === 'end')?.value;
      const available = getAvailableCmNumbers(champsmeets);

      try {
        const range = setSkillCmRange(start, end, available);
        const labels = champsmeets
          .filter((cm) => {
            const n = Number(cm.number);
            return n >= range.min && n <= range.max;
          })
          .sort((a, b) => Number(a.number) - Number(b.number))
          .map((cm) => `CM ${cm.number}: ${cm.name}`)
          .join('\n');

        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content:
              `✅ Default \`/skill\` CM range set to **${range.min}–${range.max}**.\n` +
              (labels || '_No named CMs in that range._'),
          },
        });
      } catch (err) {
        const availHint = available.length
          ? `Available: ${available.join(', ')}`
          : 'No CMs loaded in cache.';
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: `❌ ${err.message}\n${availHint}`,
          },
        });
      }
    }

    if (name === 'refreshcache') {
      if (!invokingUserId || !BOT_OWNER_IDS.has(invokingUserId)) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ You are not allowed to use this command.'
          }
        });
      }

      res.send({
        type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
        data: { flags: InteractionResponseFlags.EPHEMERAL }
      });

      (async () => {
        let eventNote = '';
        try {
          const loaded = reloadEventsFromDisk();
          eventNote = `${loaded.length} gamba events loaded.`;
        } catch (err) {
          console.error('Gamba event reload failed:', err);
          eventNote = `Gamba events failed to reload: ${String(err?.message || err).slice(0, 120)}`;
        }
        try {
          await updateCache();
          await sendFollowup(token, {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: `✅ Cache refreshed. ${eventNote} Use \`/gamba event refresh\` to push odds changes.`,
          });
        } catch (err) {
          console.error('Manual cache refresh failed:', err);
          const detail = String(err?.message || err).slice(0, 180);
          await sendFollowup(token, {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: `❌ Asset cache refresh failed.\n\`${detail}\`\n${eventNote}`
          });
        }
      })();

      return;
    }

    // "supporter" command
    if (name === 'supporter') {
      const supporterQuery = data.options?.find(opt => opt.name === 'name')?.value?.toLowerCase();
      const levelOpt = data.options?.find(opt => opt.name === 'limitbreak')?.value; // may be undefined
      const query = supporterQuery.toLowerCase().split(/\s+/); 

      const level = levelOpt !== undefined ? Number(levelOpt) : undefined;
      const matches = supporters.filter(s => {
        return query.every(q =>
          s.card_name.toLowerCase().includes(q) ||
          s.character_name.toLowerCase().includes(q) ||
          s.rarity.toLowerCase().includes(q) ||
          s.category.toLowerCase().includes(q) ||
          s.aliases?.some(a => a.toLowerCase().includes(q))
        );
      });

      if (matches.length === 0) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Supporter: ${supporterQuery} not found` }
        });
      }
      // If only 1 result
      else if (matches.length === 1)
      {
        return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { 
          embeds: [buildSupporterEmbed(matches[0], skills, level)],
          components: buildSupporterComponents(matches[0], level)
          }
        });
      }

      // If multiple matches → return a dropdown menu
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: `🔎 Found ${matches.length} matches. Pick one:`,
          components: [
            {
              type: 1, // Action row
              components: [
                {
                  type: 3, // String Select
                  custom_id: "supporter_select",
                  placeholder: "Choose a supporter",
                  options: matches.slice(0, 25).map(s => ({
                    label:  s.card_name + ' (' + s.rarity.toUpperCase() +')' , // must be <=100 chars
                    value: `${s.id}|${level ?? ""}`, // send supporter id and LB on select
                    description: s.character_name,
                    emoji: getCustomEmoji(s.category)
                  }))
                }
              ]
            }
          ]
        }
      });
    }

    // "skill" command
    if (name === 'skill') {
      const skillQuery = data.options?.find(opt => opt.name === 'name')?.value?.toLowerCase();
      const mapOverride = data.options?.find(opt => opt.name === 'map_override')?.value ?? null;
      const query = skillQuery.toLowerCase().split(/\s+/); 

      // Find the skills that match
      const matches = skills.filter(s => {
        return query.every(q =>
          s.skill_name.toLowerCase().includes(q) ||
          s.aliases?.some(a => a.toLowerCase().includes(q))
        );
      });

      if (matches.length === 0) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Skill ${skillQuery} not found` }
        });
      }

      // If only 1 result
      if (matches.length === 1)
      {

        // Lookup supporters with this skill, hide r cards
        const supporterMatches = getSupporterMatchesForSkill(matches[0].skill_name);

        // Format supporter names into a list
        let supporterList = supporterMatches.length
          ? supporterMatches.map(s => `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`).join('\n')
          : 'None';

        // Creating components if the skill has cards or upgraded version
        let components = [];

        const { embed: skillEmbed, mapComponents, mapOverrideKey, mapCid } = await buildSkillEmbedWithMap(
          matches[0],
          supporterList,
          req,
          { mapOverride }
        );

        return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { 
          embeds: [skillEmbed],
          components: composeSkillComponents(
            buildSkillComponents(matches[0], supporterMatches.length, supporterMatches, mapOverrideKey, mapCid),
            mapComponents
          )
        }
        });
      }
      

      // If multiple matches → return a dropdown menu
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: `🔎 Found ${matches.length} matches. Pick one:`,
          components: [
            {
              type: 1, // Action row
              components: [
                {
                  type: 3, // String Select
                  custom_id: "skill_select",
                  placeholder: "Choose a Skill",
                  options: matches.slice(0, 25).map(s => ({
                    label:  s.skill_name , // must be <=100 chars
                    value: mapOverride ? `${s.skill_name}::${mapOverride}` : s.skill_name,
                    description: s.description.length > 80 
                      ? s.description.slice(0, 77) + "..." 
                      : s.description,
                  }))
                }
              ]
            }
          ]
        }
      });
    }

    if (name === 'uma') {
      const umaQuery = data.options?.find(opt => opt.name === 'name')?.value?.toLowerCase();
      const query = umaQuery.toLowerCase().split(/\s+/); 

      // Find matches
      const matches = characters.filter(c => {
        return query.every(q =>
          c.character_name.toLowerCase().includes(q) ||
          c.aliases?.some(a => a.toLowerCase().includes(q))
        );
      });

      // No matches
      if (matches.length === 0) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Uma "${umaQuery}" not found.` }
        });
      }

      // One match → embed
      if (matches.length === 1) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { 
            embeds: [buildUmaEmbed(matches[0], skills)],
            components: buildUmaComponents(matches[0], true, characters, skills)
          }
        });
      }

      // Multiple matches → dropdown
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: `🔎 Found ${matches.length} matches. Pick one:`,
          components: [
            {
              type: 1, // Action row
              components: [
                {
                  type: 3, // String Select
                  custom_id: "uma_select",
                  placeholder: "Choose a Character",
                  options: matches.slice(0, 25).map(c => ({
                    label: c.character_name.length > 100 
                      ? c.character_name.slice(0, 97) + "..." 
                      : c.character_name,
                    value: c.id,
                    description: c.type + " " + c.rarity
                  }))
                }
              ]
            }
          ]
        }
      });
    }

    if (name === "race") {
    const raceQuery = data.options?.find(opt => opt.name === "name")?.value?.toLowerCase();
    const gradeFilter = data.options?.find(opt => opt.name === "grade")?.value;
    const yearFilter = data.options?.find(opt => opt.name === "year")?.value;
    const query = raceQuery ? raceQuery.split(/\s+/) : [];

    // Find matches
    const matches = races.filter(r => {
      let ok = true;

      // Text query
      if (query.length > 0) {
        ok = ok && query.every(q =>
          r.race_name.toLowerCase().includes(q) ||
          r.aliases?.some(a => a.toLowerCase().includes(q))
        );
      }

      // Grade filter
      if (gradeFilter) {
        ok = ok && r.grade === gradeFilter;
      }

      // Year filter
      if (yearFilter) {
        ok = ok && r.date?.toLowerCase().includes(yearFilter.toLowerCase());
      }

      return ok;
    });

    // No matches
    if (matches.length === 0) {
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { content: `❌ Race not found.` }
      });
    }

    // One match → embed
    if (matches.length === 1) {
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { embeds: [buildRaceEmbed(matches[0], characters)] }
      });
    }

      // Multiple matches → dropdown
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: `🔎 Found ${matches.length} matches. Pick one:`,
          components: [
            {
              type: 1, // Action row
              components: [
                {
                  type: 3, // String Select
                  custom_id: "race_select",
                  placeholder: "Choose a Race",
                  options: matches.slice(0, 25).map(r => ({
                    label: r.race_name.length > 100
                      ? r.race_name.slice(0, 97) + "..."
                      : r.race_name,
                    value: r.id,
                    description: `${r.grade} • ${r.distance_meters} • ${r.racetrack} • ${r.date}`
                  }))
                }
              ]
            }
          ]
        }
      });
    }

    // "tourney" command: a tourney's schedule, race tracks and conditions, teams and podium
    if (name === 'tourney') {
      const query = data.options?.find((opt) => opt.name === 'name')?.value ?? '';
      const list = listTourneys();
      const tourney = findTourney(list, query);
      if (!tourney) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: InteractionResponseFlags.EPHEMERAL, content: tourneyNotFoundMessage(list, query) },
        });
      }
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: buildTourneyMessage(tourney, cache.maps, { bracketUrl: tourneyBracketUrl(tourney) }),
      });
    }

    // "map" command
    if (name === 'map') {
      const mapQuery = data.options?.find((opt) => opt.name === 'name')?.value ?? '';
      const staminaOptions = mapStaminaOptions(data.options || []);
      const matches = resolveMapCatalogMatches(mapQuery, cache.maps, mapCustomRaces());

      if (matches.length === 0) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Course map "${mapQuery}" not found.` },
        });
      }

      if (matches.length === 1) {
        const mapPayload = await buildMapLookupPayload(matches[0], req, staminaOptions);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: mapPayload,
        });
      }

      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: `🔎 Found ${matches.length} matches. Pick one:`,
          components: [
            {
              type: 1,
              components: [
                {
                  type: 3,
                  custom_id: mapSelectCustomId(staminaOptions),
                  placeholder: 'Choose a course map',
                  options: matches.slice(0, 25).map((entry) => ({
                    label: entry.label.length > 100 ? `${entry.label.slice(0, 97)}...` : entry.label,
                    value: entry.key,
                  })),
                },
              ],
            },
          ],
        },
      });
    }

    // "cm" command
    if (name === 'cm') {
      const cupQuery = data.options?.find(opt => opt.name === "name")?.value?.toLowerCase();
      const datedCms = await datedChampionsMeets();

      // A plain number picks that CM exactly ("2" shouldn't also match 12, 20-29...)
      const numberQuery = /^#?\s*(\d+)$/.exec(String(cupQuery ?? '').trim())?.[1];
      const exactNumber = numberQuery
        ? datedCms.filter((c) => Number(c.number) === Number(numberQuery))
        : [];

      // Find matches
      const matches = exactNumber.length ? exactNumber : datedCms.filter(c => {
        if (!cupQuery) return true;

        return (
          c.name.toLowerCase().includes(cupQuery) ||
          c.number.toLowerCase().includes(cupQuery)
        );
      });


      // No matches
      if (matches.length === 0) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Champion's Meeting "${cupQuery}" not found.` }
        });
      }

      // One match → embed
      if (matches.length === 1) {
        const cm = matches[0];
        const mapImageUrl = await resolveCmMapImageUrl(cm, req);
        const cmWithPreferredImage = mapImageUrl ? { ...cm, image: mapImageUrl } : cm;
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: buildCMEmbed(cmWithPreferredImage, { rawMap: resolveMapSource(cm, cache.maps) }),
        });
      }

      // Multiple matches → dropdown
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          content: `🔎 Found ${matches.length} matches. Pick one:`,
          components: [
            {
              type: 1, // Action row
              components: [
                {
                  type: 3, // String Select
                  custom_id: "cm_select",
                  placeholder: "Choose a CM",
                  options: matches.slice(0, 25).map(c => ({
                    label: c.name.length > 100 
                      ? c.name.slice(0, 97) + "..." 
                      : c.name,
                    value: c.name
                  }))
                }
              ]
            }
          ]
        }
      });
    }

    // "loh" command: League of Heroes course map by number
    if (name === 'loh') {
      const query = data.options?.find((opt) => opt.name === 'number')?.value;
      const loh = findLoh(cache.leagueofheroes, query);
      if (!loh) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: lohNotFoundMessage(cache.leagueofheroes, query) },
        });
      }

      let imageUrl = null;
      try {
        imageUrl = await resolveCmMapImageUrl(loh, req, { prefix: 'loh' });
      } catch (err) {
        console.error('[LoH] Map render failed:', err.message);
      }
      const rawMap = resolveMapSource(loh, cache.maps);
      const statThreshold = rawMap?.stat_treshold || '';
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: buildLohEmbed(loh, { imageUrl, statThreshold, rawMap }),
      });
    }

    if (name === "schedule") {
      res.send({
        type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE
      });

      try {
        const nameQuery = String(data.options?.find((opt) => opt.name === 'name')?.value || '').trim();
        const view = await getCurrentMonthSchedule(nameQuery);

        if (!view.selected || view.monthEvents.length === 0) {
          await sendFollowup(token, {
            content: '❌ No schedule events found for this month.',
          });
          return;
        }

        const hasQuery = nameQuery.length > 0;
        const hasMatches = view.matches.length > 0;
        const header = hasQuery
          ? hasMatches
            ? view.matches.length > 1
              ? `🔎 Found ${view.matches.length} matches for **${nameQuery}**. Pick one from the dropdown.`
              : `✅ Matched **${nameQuery}**.`
            : `❌ No matches for **${nameQuery}**. Showing the full ${view.monthLabel} schedule instead.`
          : `📅 ${view.monthLabel} schedule`;

        await sendFollowup(token, buildScheduleMessageData(view, {
          content: header,
          selected: view.selected,
        }));
      } catch (err) {
        console.error("Schedule command error:", err);
        await sendFollowup(token, { content: "❌ Failed to load schedule." });
      }

      return;
    }

    // "resource" command
    if (name === 'resource') {
      const query = data.options?.find(opt => opt.name === "mode")?.value?.toLowerCase();

      // Find matches
      const matches = resources.filter(c => {
        if (!query) return true;

        return (
          c.name.toLowerCase().includes(query)
        );
      });


      // No matches
      if (matches.length === 0) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Resource "${query}" not found.` }
        });
      }

      // One match → embed
      if (matches.length === 1) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: buildResourceEmbed(matches[0])
          
        });
      }
    }

    // "guide" command (replaces /qp)
    if (name === 'guide') {
      const guideQuery = data.options?.find((opt) => opt.name === 'name')?.value;
      const guide = findGuideByIdOrQuery(guideQuery, guides);

      if (!guide) {
        const matches = findGuides(guideQuery, guides);
        if (matches.length > 1) {
          return res.send({
            type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
            data: {
              content:
                `🔎 Found ${matches.length} guides. Pick one with autocomplete:\n` +
                matches.slice(0, 10).map((entry) => `• ${entry.title}`).join('\n'),
            },
          });
        }
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Guide "${guideQuery}" not found.` },
        });
      }

      const protocol = req.get('x-forwarded-proto') || req.protocol || 'http';
      const host = req.get('host');
      const baseUrl = host ? `${protocol}://${host}` : '';
      const imageUrl = `${baseUrl}/assets/guides/${guide.filename}`;

      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          embeds: [
            {
              title: guide.title,
              image: { url: imageUrl },
            },
          ],
        },
      });
    }

    // "epithet" command
    if (name === 'epithet') {
      const nameOpt = data.options?.find(opt => opt.name === 'name')?.value?.trim?.() || '';
      const queryTerms = nameOpt ? nameOpt.toLowerCase().split(/\s+/) : [];

      const matches = epithets.filter(e => {
        if (queryTerms.length === 0) return true;
        const id = (e.id || '').toLowerCase();
        const conditions = (e.conditions || '').toLowerCase();
        const reward = (e.reward || '').toLowerCase();
        const aliases = (e.aliases || []).map(a => String(a).toLowerCase());
        return queryTerms.every(q =>
          id.includes(q) ||
          conditions.includes(q) ||
          reward.includes(q) ||
          aliases.some(a => a.includes(q))
        );
      });

      if (matches.length === 0) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ No epithet found${nameOpt ? ` for "${nameOpt}"` : ''}.` }
        });
      }

      // Single match → detail view (including when search is exact/specific)
      if (matches.length === 1) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: buildEpithetEmbed(matches[0])
        });
      }

      // Multiple matches → list with pagination
      const listPayload = buildEpithetListPayload(matches, 0, nameOpt || null);
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: listPayload
      });
    }

    // "announce" (owner): review the changelog announcement before it goes out
    if (isAnnounceCommand(name)) {
      return res.send(handleAnnounceCommand(req));
    }

    // "help" command: built from the command list + scripts/commandDocs.js
    if (isHelpCommand(name)) {
      return res.send(handleHelpCommand(req));
    }

    // "premium" command
    if (name === 'premium') {
      return res.send(buildPremiumInfoResponse(req.body.guild_id || null));
    }

    // "donate" command
    if (name === 'donate') {
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          embeds: [
            {
              title: '☕ Support Tazuna',
              description:
                "Tazuna runs on a paid server, and every month it costs real money to keep the bot online, fast, and updated.\n\n" +
                "If the bot has been useful to you and you'd like to help cover hosting costs, any contribution is hugely appreciated — no pressure, the bot will always be free to use!\n\n" +
                "Run a club? **Tazuna Premium** adds 5-minute leaderboards, mine alarms, signups and the club dashboard for your server. See `/premium`.\n\n" +
                "Thank you for your support! 💚",
              color: 0x13A10E,
              footer: { text: 'Game lookups always stay free. Premium is optional club tooling.' }
            }
          ],
          components: [
            {
              type: 1, // Action row
              components: [
                {
                  type: 2,     // Button
                  style: 5,    // Link
                  label: 'Support on Ko-fi',
                  url: KOFI_URL,
                  emoji: { name: '☕' }
                }
              ]
            }
          ]
        }
      });
    }

    // "bugreport" command
    if (name === 'bugreport') {
      const descriptionText = data.options?.find(opt => opt.name === 'description')?.value;
      const imageAttachmentId = data.options?.find(opt => opt.name === 'image')?.value;
      const imageAttachment = imageAttachmentId
        ? data.resolved?.attachments?.[imageAttachmentId]
        : null;

      if (!descriptionText || !descriptionText.trim()) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Please provide a description of the bug.'
          }
        });
      }

      // Acknowledge immediately so we have time to post to the report channel
      res.send({
        type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
        data: { flags: InteractionResponseFlags.EPHEMERAL }
      });

      (async () => {
        try {
          const user = req.body.member?.user || req.body.user;
          const userTag = user?.username
            ? (user.discriminator && user.discriminator !== '0'
                ? `${user.username}#${user.discriminator}`
                : user.username)
            : 'Unknown user';
          const userId = user?.id || 'unknown';
          const guildId = req.body.guild_id || null;
          const channelId = req.body.channel_id || req.body.channel?.id || null;

          const reportEmbed = {
            title: '🐞 New Bug Report',
            description: descriptionText.length > 4000
              ? descriptionText.slice(0, 3997) + '...'
              : descriptionText,
            color: BUG_REPORT_COLOR,
            fields: [
              { name: 'Reporter', value: `${userTag} (<@${userId}>)`, inline: false },
              { name: 'User ID', value: userId, inline: true },
              ...(guildId
                ? [{ name: 'Origin Guild', value: guildId, inline: true }]
                : [{ name: 'Origin', value: 'DM / User-install', inline: true }]),
              ...(channelId
                ? [{ name: 'Origin Channel', value: channelId, inline: true }]
                : [])
            ],
            timestamp: new Date().toISOString()
          };

          if (imageAttachment?.url) {
            reportEmbed.image = { url: imageAttachment.url };
            reportEmbed.fields.push({
              name: 'Attachment',
              value: `[${imageAttachment.filename || 'image'}](${imageAttachment.url})`,
              inline: false
            });
          }

          try {
            await DiscordRequest(`channels/${BUG_REPORT_CHANNEL_ID}/messages`, {
              method: 'POST',
              body: { embeds: [reportEmbed] }
            });
          } catch (postErr) {
            console.error('Failed to post bug report to channel:', postErr);
            await sendFollowup(token, {
              flags: InteractionResponseFlags.EPHEMERAL,
              content: '⚠️ Your report was received but I could not forward it to the developer. Please join the support server and report it directly: ' + SUPPORT_INVITE_URL
            });
            return;
          }

          await sendFollowup(token, {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: `✅ Your bug report has been received. If you have any questions, feel free to join the discord server ${SUPPORT_INVITE_URL}`
          });
        } catch (err) {
          console.error('Bug report handler error:', err);
          await sendFollowup(token, {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong submitting your bug report. Please try again later.'
          });
        }
      })();

      return;
    }

    if (isQuizCommand(name)) {
      const quizResult = await dispatchQuizCommand(req);
      if (quizResult?.deferred) {
        await runDeferredResult(res, token, quizResult, 'quiz');
        return;
      }
      if (quizResult) {
        return res.send(quizResult);
      }
    }

    if (isGambacoinCommand(name)) {
      const gambacoinResult = await dispatchGambacoinCommand(req);
      if (gambacoinResult?.deferred) {
        await runDeferredResult(res, token, gambacoinResult, 'gambacoin');
        return;
      }
      if (gambacoinResult) {
        return res.send(gambacoinResult);
      }
    }

    if (isGambaCommand(name)) {
      const gambaResult = await dispatchGambaCommand(req);
      if (gambaResult) {
        return res.send(gambaResult);
      }
    }

    if (isBirthdayCommand(name)) {
      try {
        return res.send(await dispatchBirthdayCommand(req));
      } catch (err) {
        console.error('birthday command failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: InteractionResponseFlags.EPHEMERAL, content: '❌ Something went wrong saving your birthday.' },
        });
      }
    }

    if (isSignupCommand(name)) {
      try {
        const signupResult = await dispatchSignupCommand(req);
        if (signupResult?.deferred) {
          res.send({
            type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
            data: signupResult.ephemeral ? { flags: InteractionResponseFlags.EPHEMERAL } : undefined,
          });
          (async () => {
            try {
              await signupResult.run((payload) => sendFollowup(token, payload));
            } catch (err) {
              console.error('signup deferred handler failed:', err);
              try {
                await sendFollowup(token, {
                  flags: InteractionResponseFlags.EPHEMERAL,
                  content: '❌ Something went wrong creating the signup.',
                });
              } catch (followupErr) {
                console.error('signup follow-up failed:', followupErr);
              }
            }
          })();
          return;
        }
        if (signupResult) {
          return res.send(signupResult);
        }
      } catch (err) {
        console.error('signup command failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong creating the signup.',
          },
        });
      }
    }

    if (isMineAlarmCommand(name)) {
      try {
        const mineResult = await dispatchMineAlarmCommand(req);
        if (mineResult?.deferred) {
          res.send({
            type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
            data: mineResult.ephemeral ? { flags: InteractionResponseFlags.EPHEMERAL } : undefined,
          });
          (async () => {
            try {
              await mineResult.run((payload) => sendFollowup(token, payload));
            } catch (err) {
              console.error('mine alarm deferred handler failed:', err);
              try {
                await sendFollowup(token, {
                  flags: InteractionResponseFlags.EPHEMERAL,
                  content: '❌ Something went wrong with the mine alarm.',
                });
              } catch (followupErr) {
                console.error('mine alarm follow-up failed:', followupErr);
              }
            }
          })();
          return;
        }
        if (mineResult) {
          return res.send(mineResult);
        }
      } catch (err) {
        console.error('mine alarm command failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong with the mine alarm.',
          },
        });
      }
    }

    if (isEventGamblingCommand(name)) {
      const eventResult = await dispatchEventCommand(req);
      if (eventResult) {
        return res.send(eventResult);
      }
    }

    if (isClubCommand(name)) {
      const clubResult = await dispatchClubCommand(name, req);
      if (clubResult?.deferred) {
        res.send({
          type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
          data: clubResult.ephemeral ? { flags: InteractionResponseFlags.EPHEMERAL } : undefined,
        });
        (async () => {
          // If the reply is slow, say so instead of leaving "thinking..." up, and log where it waits.
          // The note replaces "thinking..." in the command's own reply, and the answer then replaces
          // the note, so the answer stays attached to the command instead of replying to the note.
          let waitingNote = null;
          let answered = false;
          const slowTimer = setTimeout(() => {
            if (answered) return;
            console.warn(
              `[slow] /${name} in guild ${req.body.guild_id ?? 'DM'} still running after ${CLUB_SLOW_REPLY_MS / 1000}s; `
                + `uma.moe queue ${JSON.stringify(getUmaQueueStats())} ${JSON.stringify(getUmaQueueBreakdown())}`,
            );
            waitingNote = editOriginalResponse(token, {
              content: '⏳ Still waiting on uma.moe. The answer will show up here when it arrives.',
            }).catch(() => null);
          }, CLUB_SLOW_REPLY_MS);
          let gaveUp = false;
          const giveUpTimer = setTimeout(async () => {
            if (answered) return;
            gaveUp = true;
            console.warn(
              `[slow] /${name} in guild ${req.body.guild_id ?? 'DM'} gave up after ${CLUB_GIVE_UP_MS / 1000}s; `
                + `uma.moe queue ${JSON.stringify(getUmaQueueStats())} ${JSON.stringify(getUmaQueueBreakdown())}`,
            );
            await waitingNote;
            await editOriginalResponse(token, {
              content: '❌ uma.moe did not answer in time. Please try again in a minute.',
            }).catch(() => null);
          }, CLUB_GIVE_UP_MS);
          const reply = async (payload) => {
            if (gaveUp) {
              // The give-up note is in the command's reply: a late answer replaces it.
              answered = true;
              return editOriginalResponse(token, payload);
            }
            if (!answered && waitingNote) {
              answered = true;
              await waitingNote;
              return editOriginalResponse(token, payload);
            }
            answered = true;
            return sendFollowup(token, payload);
          };
          try {
            await clubResult.run(reply);
          } catch (err) {
            console.error(`${name} deferred handler failed:`, err);
            try {
              await reply({
                flags: InteractionResponseFlags.EPHEMERAL,
                content: '❌ Something went wrong. Please try again later.',
              });
            } catch (followupErr) {
              console.error(`${name} follow-up failed:`, followupErr);
            }
          } finally {
            clearTimeout(slowTimer);
            clearTimeout(giveUpTimer);
          }
        })();
        return;
      }
      if (clubResult) {
        return res.send(clubResult);
      }
    }

    if (isApplicationChannelCommand(name)) {
      const appResult = await handleSetApplicationChannelCommand(req);
      if (appResult?.deferred) {
        res.send({
          type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
          data: appResult.ephemeral ? { flags: InteractionResponseFlags.EPHEMERAL } : undefined,
        });
        (async () => {
          try {
            await appResult.run((payload) => sendFollowup(token, payload));
          } catch (err) {
            console.error('setapplicationchannel deferred handler failed:', err);
            try {
              await sendFollowup(token, {
                flags: InteractionResponseFlags.EPHEMERAL,
                content: '❌ Something went wrong. Please try again later.',
              });
            } catch (followupErr) {
              console.error('setapplicationchannel follow-up failed:', followupErr);
            }
          }
        })();
        return;
      }
      if (appResult) return res.send(appResult);
    }

    console.error(`unknown command: ${name}`);
    return res.status(400).json({ error: 'unknown command' });
  }

  if (type === InteractionType.MESSAGE_COMPONENT) {
    const { custom_id, values } = data;

    // ── Application channel components ──
    const appComponent = parseApplicationComponent(custom_id);
    if (appComponent) {
      try {
        let response;
        if (appComponent.action === 'open_modal') {
          response = await handleOpenApplicationModal(req);
        } else if (appComponent.action === 'clear_list') {
          response = await handleClearApplicationList(req);
        } else if (appComponent.action === 'approve') {
          response = await handleApplicationDecision(req, appComponent.appId, 'approved');
        } else if (appComponent.action === 'reject') {
          response = await handleApplicationDecision(req, appComponent.appId, 'rejected');
        } else if (appComponent.action === 'waitlist') {
          response = await handleApplicationDecision(req, appComponent.appId, 'waitlisted');
        } else if (appComponent.action === 'cancel') {
          response = await handleApplicationCancel(req, appComponent.appId);
        }
        if (response) return res.send(response);
      } catch (err) {
        console.error('Application component handler failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: InteractionResponseFlags.EPHEMERAL, content: '❌ Something went wrong.' },
        });
      }
    }

    const quizAnswer = handleQuizAnswerComponent(custom_id);
    if (quizAnswer) {
      try {
        const response = await handleQuizAnswer(req, quizAnswer);
        return res.send(response);
      } catch (err) {
        console.error('Quiz answer handler failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong processing your answer.',
          },
        });
      }
    }

    const gambaWager = handleGambaWagerComponent(custom_id);
    if (gambaWager) {
      try {
        const response = await handleGambaWagerClick(
          req,
          gambaWager.eventId,
          gambaWager.entryNumber,
          gambaWager.amount,
        );
        return res.send(response);
      } catch (err) {
        console.error('Gamba wager handler failed:', err.message);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong placing your bet.',
          },
        });
      }
    }

    const gambaBet = handleGambaBetComponent(custom_id);
    if (gambaBet) {
      try {
        const response = await handleGambaBetClick(req, gambaBet.eventId, gambaBet.entryNumber);
        return res.send(response);
      } catch (err) {
        console.error('Gamba bet handler failed:', err.message);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong opening the wager menu.',
          },
        });
      }
    }

    if (isAnnounceComponent(custom_id)) {
      const result = handleAnnounceComponent(req);
      if (!result?.deferredPost) return res.send(result);
      res.send(result.ack);
      (async () => {
        let payload;
        try {
          const outcome = await postAnnouncement({ sendMessage: sendChannelMessage, crosspost: crosspostMessage });
          if (outcome.status === 'posted') payload = buildPostedMessage(outcome.messageId);
          else if (outcome.status === 'busy') payload = { content: 'Already posting, give it a second.', embeds: [], components: [] };
          else payload = buildPreviewMessage(null);
        } catch (err) {
          console.error('[announce] Post failed:', err);
          payload = buildPreviewMessage(currentDraft(), {
            intro: `❌ Could not post (${String(err?.message || err).slice(0, 200)}).`,
          });
        }
        await editOriginalResponse(token, payload).catch((err) => console.error('[announce] Edit failed:', err));
      })();
      return;
    }

    if (isHelpComponent(custom_id)) {
      return res.send(handleHelpComponent(custom_id, values));
    }

    if (custom_id === PREMIUM_INFO_ID) {
      return res.send(buildPremiumInfoResponse(req.body.guild_id || null));
    }

    if (custom_id === PREMIUM_TRIAL_ID) {
      try {
        const trial = await handleStartTrial(req, {
          fetchCircle: (circleId) => fetchCircleData(circleId, { maxAgeMs: 10 * 60 * 1000 }),
          countActive: (members) => {
            const cutoff = getActiveCutoffMs(members);
            return members.filter((m) => isMemberActive(m, cutoff)).length;
          },
          // Same as /club setpremium: make sure the dashboard site exists.
          onGranted: (guildId) => saveSite(guildId, {}),
        });
        if (!trial?.deferred) return res.send(trial);
        res.send({
          type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: InteractionResponseFlags.EPHEMERAL },
        });
        (async () => {
          try {
            await trial.run((payload) => sendFollowup(token, payload));
          } catch (err) {
            console.error('premium trial failed:', err);
            try {
              await sendFollowup(token, {
                flags: InteractionResponseFlags.EPHEMERAL,
                content: '❌ Something went wrong starting the trial. Please try again later.',
              });
            } catch (followupErr) {
              console.error('premium trial follow-up failed:', followupErr);
            }
          }
        })();
        return;
      } catch (err) {
        console.error('premium trial handler failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: InteractionResponseFlags.EPHEMERAL, content: '❌ Something went wrong starting the trial.' },
        });
      }
    }

    const gambaDonate = handleGambaDonateComponent(custom_id);
    if (gambaDonate) {
      try {
        const response = await handleGambaDonateClick(req, gambaDonate.beggarId, gambaDonate.amount);
        return res.send(response);
      } catch (err) {
        console.error('Gamba donate handler failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong processing your donation.',
          },
        });
      }
    }

    const signupToggle = handleSignupComponent(custom_id);
    if (signupToggle) {
      try {
        const response = await handleSignupToggleClick(req, signupToggle.signupId);
        return res.send(response);
      } catch (err) {
        console.error('Signup toggle handler failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Something went wrong updating your signup.',
          },
        });
      }
    }

    const mineAlarmAction = handleMineAlarmComponent(custom_id);
    if (mineAlarmAction) {
      // Acknowledge immediately — board edits can exceed Discord's 3s window.
      res.send({
        type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
        data: { flags: InteractionResponseFlags.EPHEMERAL },
      });
      (async () => {
        try {
          const response = await handleMineAlarmClick(req, mineAlarmAction);
          const data = response?.data || { content: '✅ Done.' };
          await sendFollowup(token, {
            flags: data.flags ?? InteractionResponseFlags.EPHEMERAL,
            content: data.content,
            embeds: data.embeds,
            components: data.components,
          });
        } catch (err) {
          console.error('Mine alarm button handler failed:', err);
          try {
            await sendFollowup(token, {
              flags: InteractionResponseFlags.EPHEMERAL,
              content: '❌ Something went wrong with the mine alarm.',
            });
          } catch (followupErr) {
            console.error('Mine alarm follow-up failed:', followupErr);
          }
        }
      })();
      return;
    }

    const clubSettingsAction = parseClubSettingsComponent(custom_id, values);
    if (clubSettingsAction) {
      const componentUserId = req.body.member?.user?.id || req.body.user?.id;
      if (clubSettingsAction.ownerUserId && clubSettingsAction.ownerUserId !== componentUserId) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ That settings panel belongs to someone else.',
          },
        });
      }

      try {
        const result = await runClubSettingsComponentAction(clubSettingsAction, {
          member: req.body.member,
          userId: componentUserId,
        });
        if (result?.type === 'modal') {
          return res.send({
            type: InteractionResponseType.MODAL,
            data: result.modal,
          });
        }
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: result,
        });
      } catch (err) {
        console.error('Club settings component failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: `❌ ${err.message}`,
          },
        });
      }
    }

    // /profile page buttons and the name-match menu: answered with a deferred update and an edit,
    // because the Fun stuff page carries the badge image as a file.
    const profilePage = parseProfilePageButton(custom_id);
    const clubAction = profilePage ? null : handleClubComponent(custom_id, values);
    if (profilePage || clubAction?.kind === 'profile_pick') {
      const componentUserId = req.body.member?.user?.id || req.body.user?.id;
      const owner = profilePage ? profilePage.ownerUserId : clubAction.ownerUserId;
      if (owner && owner !== componentUserId) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: profilePage
              ? '❌ Only the person who ran this /profile can flip its pages. Run `/profile` to get your own.'
              : '❌ That menu belongs to someone else.',
          },
        });
      }
      res.send({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
      (async () => {
        const guildId = req.body.guild_id ?? null;
        try {
          if (profilePage) {
            await editOriginalResponse(token, await profilePageResponse(profilePage, { guildId }));
          } else {
            const { payload } = await runProfilePick(clubAction, { guildId });
            await editOriginalResponse(token, payload);
          }
        } catch (err) {
          console.error('Profile page failed:', err);
          if (!profilePage) {
            await editOriginalResponse(token, { content: `❌ ${err.message}` }).catch(() => {});
          }
        }
      })();
      return;
    }

    if (clubAction) {
      const componentUserId = req.body.member?.user?.id || req.body.user?.id;
      if (clubAction.ownerUserId && clubAction.ownerUserId !== componentUserId) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ That menu belongs to someone else.',
          },
        });
      }

      try {
        const componentData = await runClubComponentAction(clubAction, {
          guildId: req.body.guild_id ?? null,
        });
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: componentData,
        });
      } catch (err) {
        console.error('Club component handler failed:', err);
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: {
            content: `❌ ${err.message}`,
            components: [],
            embeds: [],
          },
        });
      }
    }

    if (custom_id === "supporter_select") {
      const [selectedId, levelStr] = values[0].split("|");
      const supporter = supporters.find(s => s.id === selectedId);
      const level = levelStr !== "" ? Number(levelStr) : undefined;

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${supporter.card_name}**`,
          embeds: [buildSupporterEmbed(supporter, skills, level)],
          components: buildSupporterComponents(supporter, level)
        }
      });
    }

    // Handling selecting a skill from support card skill dropdown
    if (custom_id === "supporter_skill_select") {
      const [meta, selectedTitle] = values[0].split("::");
      const [supporterId, levelStr] = meta.split("|");
      const supporter = supporters.find(s => s.id === supporterId);
      const level = levelStr !== "" ? Number(levelStr) : undefined;

      const skill = skills.find(s =>
        s.skill_name.toLowerCase() === selectedTitle.toLowerCase()
      );

      if (!supporter || !skill) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: {
            content: "❌ Could not find the selected supporter skill.",
            components: supporter ? buildSupporterComponents(supporter, level) : []
          }
        });
      }

      // Lookup supporters with this skill, hide r cards
      const supporterMatches = getSupporterMatchesForSkill(skill.skill_name);

      // Format supporter names into a list
      const supporterList = supporterMatches.length
        ? supporterMatches.map(s => `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`).join('\n')
        : 'None';

      const { embed: skillEmbed, mapCid } = await buildSkillEmbedWithMap(skill, supporterList, req);
      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${skill.skill_name}**`,
          embeds: [buildSupporterEmbed(supporter, skills, level), skillEmbed],
          components: [
            ...buildSupporterComponents(supporter, level),
            ...buildSkillComponents(skill, false, supporterMatches, null, mapCid)
          ]
        }
      });
    }

    // Handling selecting an event from supporter's event dropdown
    if (custom_id === "supporter_event_select") {
      const [meta, selectedEventIndexRaw] = values[0].split("::");
      const [supporterId, levelStr] = meta.split("|");
      const supporter = supporters.find(s => s.id === supporterId);
      const level = levelStr !== "" ? Number(levelStr) : undefined;
      const selectedEventIndex = Number(selectedEventIndexRaw);
      const event = supporter?.events?.[selectedEventIndex];

      if (!supporter || !event) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: {
            content: "❌ Could not find the selected supporter event.",
            components: supporter ? buildSupporterComponents(supporter, level) : []
          }
        });
      }

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${event.name || `Event ${selectedEventIndex + 1}`}**`,
          embeds: [buildSupporterEmbed(supporter, skills, level), buildSupporterEventEmbed(supporter, event, selectedEventIndex)],
          components: buildSupporterComponents(supporter, level)
        }
      });
    }

    // Handling selecting a skill from a dropdown
    if (custom_id === "skill_select") {
      const [selectedTitle, selectedMapOverride] = String(values[0] ?? "").split("::");
      const skill = skills.find(s =>
        s.skill_name.toLowerCase() === selectedTitle.toLowerCase()
      );
      if (!skill) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: "❌ Could not find the selected skill." }
        });
      }

      // Lookup supporters with this skill
      const supporterMatches = getSupporterMatchesForSkill(skill.skill_name);

      // Format supporter names into a list
      let supporterList = supporterMatches.length
        ? supporterMatches.map(s => `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`).join('\n')
        : 'None';

        
      const { embed: skillEmbed, mapComponents, mapOverrideKey, mapCid } = await buildSkillEmbedWithMap(
        skill,
        supporterList,
        req,
        { mapOverride: selectedMapOverride || null }
      );

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${skill.skill_name}**`,
          embeds: [skillEmbed],
          components: composeSkillComponents(
            buildSkillComponents(skill, supporterMatches.length, supporterMatches, mapOverrideKey, mapCid),
            mapComponents
          )
        }
      });
    }

    // Handling switching the course map shown under a skill (ambiguous map_override)
    if (custom_id === "skill_map_override_select") {
      const parsed = parseSkillMapOverrideSelectValue(values[0]);
      if (!parsed) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: "⚠️ Could not parse map selection." }
        });
      }

      const skill = skills.find(s =>
        String(s.gametora_id ?? "") === parsed.identifier ||
        s.skill_name.toLowerCase() === String(parsed.identifier ?? "").toLowerCase()
      );

      if (!skill) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: "❌ Could not find the selected skill." }
        });
      }

      const supporterMatches = getSupporterMatchesForSkill(skill.skill_name);
      const supporterList = supporterMatches.length
        ? supporterMatches.map(s => `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`).join('\n')
        : 'None';

      const { embed: skillEmbed, mapComponents, mapOverrideKey, mapCid } = await buildSkillEmbedWithMap(
        skill,
        supporterList,
        req,
        { mapOverride: parsed.mapKey, mapOverrideQuery: parsed.mapOverrideQuery }
      );

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${skill.skill_name}**`,
          embeds: [skillEmbed],
          components: composeSkillComponents(
            buildSkillComponents(skill, supporterMatches.length, supporterMatches, mapOverrideKey, mapCid),
            mapComponents
          )
        }
      });
    }

    // Handling switching the Champions Meet map shown under a skill
    if (custom_id === "skill_cm_select" || custom_id === "skill_cm_select:tourney") {
      const picked = parseSkillMapSelectValue(values[0]);
      const identifier = picked?.identifier;
      const skill = skills.find(s =>
        String(s.gametora_id ?? "") === identifier ||
        s.skill_name.toLowerCase() === String(identifier ?? "").toLowerCase()
      );

      if (!skill) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: "❌ Could not find the selected skill." }
        });
      }

      const supporterMatches = getSupporterMatchesForSkill(skill.skill_name);
      const supporterList = supporterMatches.length
        ? supporterMatches.map(s => `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`).join('\n')
        : 'None';

      const { embed: skillEmbed, mapComponents, mapOverrideKey, mapCid } = await buildSkillEmbedWithMap(
        skill,
        supporterList,
        req,
        picked.mapKey ? { mapOverride: picked.mapKey } : { selectedCmNumber: picked.cmNumber }
      );

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${skill.skill_name}**`,
          embeds: [skillEmbed],
          components: composeSkillComponents(
            buildSkillComponents(skill, supporterMatches.length, supporterMatches, mapOverrideKey, mapCid),
            mapComponents
          )
        }
      });
    }

    // Handling selecting a supporter card from skills
    if (custom_id === "supporter_lookup_select") {
      const cardID = values[0];
      const supporter = supporters.find(s => s.id === cardID);
      
      return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { 
            embeds: [buildSupporterEmbed(supporter, skills)]
            }
          });
    }

    if (custom_id === "skill_evolution_select" || custom_id.startsWith("skill_evolution_select::")) {
      const mapOverrideKey = custom_id.startsWith("skill_evolution_select::")
        ? custom_id.slice("skill_evolution_select::".length)
        : null;
      const selectedName = String(values?.[0] ?? "");
      const targetSkill = skills.find(s =>
        s.skill_name.toLowerCase() === selectedName.toLowerCase()
      );

      if (!targetSkill) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: `⚠️ Evolved skill not found!` }
        });
      }

      const supporterMatches = getSupporterMatchesForSkill(targetSkill.skill_name);
      const supporterList = supporterMatches.length
        ? supporterMatches.map(s => `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`).join('\n')
        : 'None';

      const { embed: skillEmbed, mapComponents, mapOverrideKey: nextMapOverrideKey, mapCid } = await buildSkillEmbedWithMap(
        targetSkill,
        supporterList,
        req,
        { mapOverride: mapOverrideKey }
      );
      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          embeds: [skillEmbed],
          components: composeSkillComponents(
            buildSkillComponents(targetSkill, supporterMatches.length, supporterMatches, nextMapOverrideKey, mapCid),
            mapComponents
          )
        }
      });
    }

    // Handling looking up the upgraded/downgraded skill
    if (custom_id.startsWith("upgrade_") || custom_id.startsWith("downgrade_")) {
      const parsed = parseSkillNavCustomId(custom_id);
      if (!parsed) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: "⚠️ Could not parse skill navigation button." }
        });
      }

      const targetSkill = skills.find(s =>
        s.skill_name.toLowerCase() === parsed.targetName.toLowerCase()
      );

      if (!targetSkill) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: `⚠️ ${parsed.kind === "upgrade" ? "Upgraded" : "Downgraded"} skill not found!` }
        });
      }

      const supporterMatches = getSupporterMatchesForSkill(targetSkill.skill_name);
      const supporterList = supporterMatches.length
        ? supporterMatches.map(s => `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`).join('\n')
        : 'None';

      const { embed: skillEmbed, mapComponents, mapOverrideKey, mapCid } = await buildSkillEmbedWithMap(
        targetSkill,
        supporterList,
        req,
        { mapOverride: parsed.mapOverrideKey }
      );
      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          embeds: [skillEmbed],
          components: composeSkillComponents(
            buildSkillComponents(targetSkill, supporterMatches.length, supporterMatches, mapOverrideKey, mapCid),
            mapComponents
          )
        }
      });
    }

    if (custom_id === "uma_select") {
      const selectedTitle = values[0];
      const uma = characters.find(c =>
        c.id === selectedTitle
      );

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${uma.character_name} (${uma.type})**`,
          embeds: [buildUmaEmbed(uma, skills)],
          components: buildUmaComponents(uma, true, characters, skills)
        }
      });
    }

    if (custom_id === "uma_variant_select") {
      const selectedVariantId = values[0];
      const variant = characters.find(c => c.id === selectedVariantId);

      if (!variant) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Variant not found.` }
        });
      }

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE, // update the same message
        data: {
          embeds: [buildUmaEmbed(variant, skills)],
          components: buildUmaComponents(variant, true, characters, skills)
        }
      });
    }

    // Handling selecting a skill from Uma's skill dropdown
    if (custom_id === "uma_skill_select") {
      const [umaId, selectedTitle] = values[0].split("::");

      const uma = characters.find(c => c.id === umaId);

      const skill = skills.find(s =>
        s.skill_name.toLowerCase() === selectedTitle.toLowerCase()
      );

      if (!skill) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Skill "${values[0]}" not found.` }
        });
      }

      // Lookup supporters with this skill
      const supporterMatches = getSupporterMatchesForSkill(skill.skill_name);

      let supporterList = supporterMatches.length
        ? supporterMatches.map(s =>
            `• ${s.character_name} - ${s.card_name} (${s.rarity.toUpperCase()})`
          ).join('\n')
        : 'None';

      const { embed: skillEmbed, mapCid } = await buildSkillEmbedWithMap(skill, supporterList, req);
      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${skill.skill_name}**`,
          embeds: [buildUmaEmbed(uma, skills), skillEmbed],
          components: [
            ...buildUmaComponents(uma, true, characters, skills),
            ...buildSkillComponents(skill, supporterMatches.length, supporterMatches, null, mapCid)
          ]
        }
      });
    }

    if (custom_id === "event_select") {
      const selectedId = values[0]; // exact match
      const event = events.find(s => s.id === selectedId);

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${event.event_name}**`,
          embeds: [buildEventEmbed(event, events)] // remove the dropdown after selection
        }
      });
    }

    if (custom_id === 'schedule_select') {
      try {
        const selectedId = String(values?.[0] || '');
        const view = await getCurrentMonthEventById(selectedId);
        if (!view.selected || view.monthEvents.length === 0) {
          return res.send({
            type: InteractionResponseType.UPDATE_MESSAGE,
            data: {
              content: '❌ This schedule entry is no longer available for the current month.',
              embeds: [],
              components: [],
            },
          });
        }

        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: buildScheduleMessageData(view),
        });
      } catch (err) {
        console.error('Schedule select handler failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Could not update the schedule card.',
          },
        });
      }
    }

    if (custom_id === 'schedule_pickup_select') {
      try {
        const parsed = parseSchedulePickupValue(values?.[0]);
        if (!parsed) {
          return res.send({
            type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
            data: {
              flags: InteractionResponseFlags.EPHEMERAL,
              content: '❌ Could not parse the selected pickup card.',
            },
          });
        }

        const view = await getCurrentMonthEventById(parsed.eventId);
        const event = view.monthEvents.find((entry) => entry.id === parsed.eventId) || view.selected;
        if (!event) {
          return res.send({
            type: InteractionResponseType.UPDATE_MESSAGE,
            data: {
              content: '❌ This schedule entry is no longer available for the current month.',
              embeds: [],
              components: [],
            },
          });
        }

        let extraEmbeds = [];
        if (parsed.kind === 'support') {
          const card = findSupporterByPickupId(parsed.pickupId);
          if (!card) {
            return res.send({
              type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
              data: {
                flags: InteractionResponseFlags.EPHEMERAL,
                content: '❌ Support card not found in bot data.',
              },
            });
          }
          extraEmbeds = [buildSupporterEmbed(card, skills)];
        } else if (parsed.kind === 'character') {
          const card = findCharacterByPickupId(parsed.pickupId);
          if (!card) {
            return res.send({
              type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
              data: {
                flags: InteractionResponseFlags.EPHEMERAL,
                content: '❌ Character card not found in bot data.',
              },
            });
          }
          extraEmbeds = [buildUmaEmbed(card, skills)];
        }

        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: buildScheduleMessageData({ ...view, selected: event }, { extraEmbeds }),
        });
      } catch (err) {
        console.error('Schedule pickup handler failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ Could not load the selected pickup card.',
          },
        });
      }
    }

    if (custom_id === "race_select") {
      const selectedId = values[0];
      const race = races.find(r => r.id === selectedId);

      if (!race) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Race not found.` }
        });
      }

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${race.race_name}**`,
          embeds: [buildRaceEmbed(race, characters)],
          components: [] // remove the dropdown after selection
        }
      });
    }

    // /tourney race dropdown: that race's course map, just for the person who picked it
    if (custom_id.startsWith('tourney_map:')) {
      const tourney = getTourney(custom_id.slice('tourney_map:'.length));
      const race = tourney?.races?.find((r) => r.id === values?.[0]);
      const resolved = tourney && race ? resolveMapOverride(tourneyRaceMapKey(tourney, race), cache.maps, mapCustomRaces()) : null;
      if (!resolved) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: InteractionResponseFlags.EPHEMERAL, content: '❌ That race is no longer in the tourney.' },
        });
      }
      const mapPayload = await buildMapLookupPayload(resolved, req);
      return res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: { flags: InteractionResponseFlags.EPHEMERAL, ...mapPayload },
      });
    }

    if (custom_id === "map_select" || custom_id.startsWith("map_select:")) {
      const selectedKey = values[0];
      const resolved = resolveMapOverride(selectedKey, cache.maps, mapCustomRaces());

      if (!resolved) {
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: { content: "❌ Course map not found." },
        });
      }

      const mapPayload = await buildMapLookupPayload(resolved, req, staminaOptionsFromCustomId(custom_id));
      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${resolved.label}**`,
          ...mapPayload,
          components: [],
        },
      });
    }

    if (custom_id === "cm_select") {
      const selectedId = values[0];
      const datedCms = await datedChampionsMeets();
      const cm = datedCms.find(c => c.name === selectedId);

      if (!cm) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { content: `❌ Champion's Meet not found.` }
        });
      }

      const mapImageUrl = await resolveCmMapImageUrl(cm, req);
      const cmPayload = buildCMEmbed(mapImageUrl ? { ...cm, image: mapImageUrl } : cm, { rawMap: resolveMapSource(cm, cache.maps) });

      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: `✅ You selected **${cm.name}**`,
          ...cmPayload
        }
      });
    }

    // Epithet list pagination
    if (custom_id.startsWith(EPITHET_PAGINATION_ID_PREFIX)) {
      const after = custom_id.slice(EPITHET_PAGINATION_ID_PREFIX.length);
      const sep = after.indexOf('_');
      const page = Math.max(0, parseInt(sep >= 0 ? after.slice(0, sep) : after, 10) || 0);
      const queryEnc = sep >= 0 ? after.slice(sep + 1) : '';
      const queryTerms = queryEnc ? queryEnc.toLowerCase().split(/\s+/) : [];

      const matches = epithets.filter(e => {
        if (queryTerms.length === 0) return true;
        const id = (e.id || '').toLowerCase();
        const conditions = (e.conditions || '').toLowerCase();
        const reward = (e.reward || '').toLowerCase();
        const aliases = (e.aliases || []).map(a => String(a).toLowerCase());
        return queryTerms.every(q =>
          id.includes(q) ||
          conditions.includes(q) ||
          reward.includes(q) ||
          aliases.some(a => a.includes(q))
        );
      });

      const listPayload = buildEpithetListPayload(matches, page, queryEnc || null);
      return res.send({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: listPayload
      });
    }
  }

  if (type === InteractionType.MODAL_SUBMIT) {
    const { custom_id, components } = data;

    if (isAnnounceModal(custom_id)) {
      return res.send(handleAnnounceModal(req));
    }

    // ── Application modal ──
    if (isApplicationModalSubmit(custom_id)) {
      try {
        const appResult = await handleApplicationModalSubmit(req);
        if (appResult?.deferred) {
          res.send({
            type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
            data: appResult.ephemeral ? { flags: InteractionResponseFlags.EPHEMERAL } : undefined,
          });
          (async () => {
            try {
              await appResult.run((payload) => sendFollowup(token, payload));
            } catch (err) {
              console.error('application modal deferred handler failed:', err);
              try {
                await sendFollowup(token, {
                  flags: InteractionResponseFlags.EPHEMERAL,
                  content: '❌ Failed to submit your application.',
                });
              } catch {}
            }
          })();
          return;
        }
        if (appResult) return res.send(appResult);
      } catch (err) {
        console.error('Application modal submit failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: InteractionResponseFlags.EPHEMERAL, content: `❌ ${err.message}` },
        });
      }
    }

    const modalAction = parseClubSettingsModal(custom_id, components);
    if (modalAction) {
      const componentUserId = req.body.member?.user?.id || req.body.user?.id;
      if (modalAction.ownerUserId && modalAction.ownerUserId !== componentUserId) {
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: '❌ That settings panel belongs to someone else.',
          },
        });
      }

      try {
        const panel = await runClubSettingsModalSubmit(modalAction, {
          member: req.body.member,
          userId: componentUserId,
        });
        return res.send({
          type: InteractionResponseType.UPDATE_MESSAGE,
          data: panel,
        });
      } catch (err) {
        console.error('Club settings modal failed:', err);
        return res.send({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
          data: {
            flags: InteractionResponseFlags.EPHEMERAL,
            content: `❌ ${err.message}`,
          },
        });
      }
    }
  }

console.error('unknown interaction type', type);
return res.status(400).json({ error: 'unknown interaction type' });
}));

/**
 * One failed command must not take the bot down: an unhandled rejection exits the process.
 * Report the error to the ops channel and tell the member instead.
 */
function catchInteractionErrors(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      const { type, data } = req.body || {};
      const label = data?.name ? `/${data.name}` : data?.custom_id || 'interaction';
      console.error(`${label} failed:`, err);
      postOpsNotice(`⚠️ Tazuna command failed (${label})`.slice(0, 256), formatErrorForEmbed(err));
      if (res.headersSent) return;
      if (type === InteractionType.APPLICATION_COMMAND_AUTOCOMPLETE) {
        res.send({
          type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
          data: { choices: [] },
        });
        return;
      }
      res.send({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
          flags: InteractionResponseFlags.EPHEMERAL,
          content: '❌ Something went wrong. Please try again later.',
        },
      });
    }
  };
}

/** Send "thinking..." now, then run a `{ deferred, ephemeral, run }` result that posts the answer. */
async function runDeferredResult(res, token, result, label) {
  res.send({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: result.ephemeral ? { flags: InteractionResponseFlags.EPHEMERAL } : undefined,
  });
  try {
    await result.run((payload) => sendFollowup(token, payload));
  } catch (err) {
    console.error(`${label} deferred handler failed:`, err);
    try {
      await sendFollowup(token, {
        flags: InteractionResponseFlags.EPHEMERAL,
        content: '❌ Something went wrong. Please try again later.',
      });
    } catch (followupErr) {
      console.error(`${label} follow-up failed:`, followupErr);
    }
  }
}

/**
 * Replace the deferred reply ("thinking..." or a waiting note) with `payload`. Fields the payload
 * leaves out are cleared, so the old text never lingers next to the answer.
 */
async function editOriginalResponse(token, payload) {
  const full = { content: '', embeds: [], components: [], attachments: [], ...payload };
  delete full.flags; // an edit cannot change whether the reply is ephemeral
  const response = await postFollowup(token, full, { method: 'PATCH', path: '/messages/@original' });
  if (response.ok) return response;
  console.error('Reply edit failed:', response.status, await response.text().catch(() => ''));
  if (!shouldRetryAsText(response.status, payload)) return response;
  return postFollowup(token, { ...buildTextFallback(payload), components: [] }, { method: 'PATCH', path: '/messages/@original' });
}

async function sendFollowup(token, payload) {
  const response = await postFollowup(token, payload);
  if (response.ok) return response;

  const errText = await response.text().catch(() => '');
  console.error('Follow-up failed:', response.status, errText);
  // A refused follow-up leaves "Tazuna is thinking..." up forever, so try once more as plain text.
  if (!shouldRetryAsText(response.status, payload)) return response;
  const retry = await postFollowup(token, buildTextFallback(payload));
  if (!retry.ok) {
    console.error('Plain-text follow-up failed too:', retry.status, await retry.text().catch(() => ''));
  }
  return retry;
}

async function postFollowup(token, payload, { method = 'POST', path = '' } = {}) {
  const file = payload.files?.[0];
  const jsonPayload = { ...payload };
  delete jsonPayload.files;
  delete jsonPayload.textFallback;

  let response;
  if (file?.buffer) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify(jsonPayload));
    form.append('files[0]', new Blob([file.buffer], { type: file.mime || 'application/octet-stream' }), file.filename);
    response = await fetch(`https://discord.com/api/v10/webhooks/${process.env.APP_ID}/${token}${path}`, {
      method,
      body: form,
    });
  } else {
    response = await fetch(`https://discord.com/api/v10/webhooks/${process.env.APP_ID}/${token}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(jsonPayload),
    });
  }

  return response;
}

// --- Terms of Service & Privacy Policy (for Discord verification / discovery) ---
const termsHtml = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Terms of Service – Tazuna Bot</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; color: #333; }
    h1 { font-size: 1.5rem; margin-bottom: 0.5rem; }
    .updated { color: #666; font-size: 0.9rem; margin-bottom: 1.5rem; }
  </style>
</head>
<body>
  <h1>Terms of Service</h1>
  <p class="updated">Last updated: March 2025</p>
  <p>By inviting and using <strong>Tazuna</strong> (“the Bot”) in your Discord server, you agree to these terms.</p>
  <ul>
    <li>You must comply with <a href="https://discord.com/terms">Discord’s Terms of Service</a> and <a href="https://discord.com/guidelines">Community Guidelines</a>.</li>
    <li>You may not use the Bot for spam, abuse, or to violate any applicable laws.</li>
    <li>The Bot is provided “as is.” We do not guarantee uptime or specific features.</li>
    <li>We may update or discontinue the Bot with reasonable notice where possible.</li>
  </ul>
  <p>If you do not agree, please remove the Bot from your server.</p>
</body>
</html>
`;

const privacyHtml = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Privacy Policy – Tazuna Bot</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; color: #333; }
    h1 { font-size: 1.5rem; margin-bottom: 0.5rem; }
    .updated { color: #666; font-size: 0.9rem; margin-bottom: 1.5rem; }
    h2 { font-size: 1.1rem; margin-top: 1.25rem; }
  </style>
</head>
<body>
  <h1>Privacy Policy</h1>
  <p class="updated">Last updated: March 2025</p>
  <p>This policy describes what data <strong>Tazuna</strong> (“the Bot”) collects and how it is used.</p>
  <h2>Data we collect</h2>
  <ul>
    <li><strong>Discord data:</strong> User IDs, usernames, server (guild) IDs, and channel IDs when you use commands or when your server uses leaderboard/sheets features.</li>
    <li><strong>Saved data:</strong> If you use the save command, we store the labels and URLs (e.g. Umalator links) you provide, associated with your Discord user ID.</li>
    <li><strong>Server data:</strong> For servers that use leaderboards or Google Sheets sync, we store server configuration (e.g. sheet IDs, channel IDs) and fan/rank data synced from your sheet.</li>
  </ul>
  <h2>How we use it</h2>
  <p>Data is used to provide Bot features (leaderboards, trainer lookups, saved links, sheet sync) and to operate the service.</p>
  <h2>Storage & sharing</h2>
  <p>Data is stored on the Bot’s hosting infrastructure and, where configured, in Google Sheets. We do not sell your data. We may share data only as required by law or to protect the service.</p>
  <h2>Your rights</h2>
  <p>You can stop using the Bot and remove it from your server at any time. Data tied to your user or server may remain in our storage until we purge it; you can request deletion by contacting the Bot developer.</p>
  <h2>Changes</h2>
  <p>We may update this policy; the “Last updated” date will be revised. Continued use of the Bot after changes constitutes acceptance.</p>
</body>
</html>
`;

app.get('/terms', (req, res) => {
  res.type('html').send(termsHtml);
});

app.get('/privacy', (req, res) => {
  res.type('html').send(privacyHtml);
});

/**
 * Start the HTTP server, background crons and crash reporting.
 * Tests import `app` with TAZUNA_SKIP_LISTEN=1 so none of this runs there.
 */
export function startServer() {
  let shuttingDownFromFatal = false;

  process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err);
    if (shuttingDownFromFatal) return;
    shuttingDownFromFatal = true;
    postOpsNotice('🚨 Tazuna fatal crash (uncaughtException)', formatErrorForEmbed(err))
      .finally(() => process.exit(1));
  });

  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled rejection:', reason);
    if (shuttingDownFromFatal) return;
    shuttingDownFromFatal = true;
    postOpsNotice('🚨 Tazuna fatal crash (unhandledRejection)', formatErrorForEmbed(reason))
      .finally(() => process.exit(1));
  });

  app.listen(PORT, () => {
    console.log('Listening on port', PORT);
    if (getUmaApiKey()) {
      console.log('UMA_API_KEY is configured.');
      startLeaderboardCron();
      startMonthlyReportCron({
        // Each club's report channel, or its leaderboard channel when none is set.
        listBoards: listMonthlyReportTargets,
        isPremium: isPremiumGuild,
        loadClub: loadClubReportInput,
        sendMessage: sendChannelMessage,
        // Free servers get a one-line teaser on the 1st. MONTHLY_REPORT_TEASER=off disables it.
        teaserEnabled: process.env.MONTHLY_REPORT_TEASER !== 'off',
        // GambaCoin payout for clubs on premium servers, once per club and member each month.
        runPayouts: (now) => runClubPayoutTick(now, {
          listGuildClubs: listAllGuildClubs,
          isPremium: isPremiumGuild,
          loadClub: loadClubReportInput,
          getTiers: () => getRankThresholds({ priority: 'low' }),
        }),
        payoutLine: payoutLineFor,
      });
    } else {
      console.warn('UMA_API_KEY is missing — /register, /profile, and club leaderboards will fail until it is set.');
    }
    startQuizRemoteSync();
    resumeActiveQuizzes().catch((err) => {
      console.error('Failed to resume active quizzes:', err.message);
    });
    startEventCron();
    startSignupCron();
    // Birthday wishes and gifts on premium servers with a birthday channel.
    startBirthdayCron({
      isPremium: isPremiumGuild,
      send: sendChannelMessage,
      edit: editChannelMessage,
      remove: deleteChannelMessage,
      // The oshi uma posts its own wish through a channel webhook (falls back to Tazuna).
      sendAs: sendAsPersona,
      removeAs: deletePersonaMessage,
      isMember: async (guildId, userId) => {
        try {
          return Boolean(await fetchGuildMember(guildId, userId));
        } catch (err) {
          if (err.status === 404) return false;
          return null;
        }
      },
      credit: (userId, coins, displayName) => withWalletLock(() => {
        ensureQuizUser(userId, displayName || 'Trainer');
        return addGambaCoins(userId, coins);
      }),
      characters: cache.characters,
    });
    startMineAlarmCron();
    resumeMineAlarmsOnBoot().catch((err) => {
      console.error('Failed to resume mine alarms:', err.message);
    });
    upsertStartupNotice();
    // New changelog lines since the last restart: show G a preview card with Post / Edit.
    postStartupPreview({ channelId: BUG_REPORT_CHANNEL_ID, sendMessage: sendChannelMessage })
      .catch((err) => console.error('[announce] Startup preview failed:', err.message));
  });
}

if (process.env.TAZUNA_SKIP_LISTEN !== '1') startServer();

export { app };
