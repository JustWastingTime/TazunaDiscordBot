// Premium: what it includes, how to buy it, and the one-time free trial.
//
// Premium is still granted per server (premium-guilds.json, see clubDatabase.js). This module is
// the customer-facing side: the /premium page, the upsell shown when a free server hits a premium
// feature, and a 14-day trial that is hard to farm (one per club, ever; real clubs only; the
// person starting it must be in the club).
import fs from 'node:fs';
import path from 'node:path';
import {
  InteractionResponseFlags,
  InteractionResponseType,
} from 'discord-interactions';
import { DATA_DIR } from './dataDir.js';
import {
  getGuildClubs,
  getUserLink,
  isPremiumGuild,
  premiumEndsAt,
  premiumGuildStatus,
  updatePremiumGuild,
} from './clubDatabase.js';
import { isTazunaAdmin, tazunaAdminDenied } from './adminRole.js';

export const KOFI_URL = process.env.KOFI_URL || 'https://ko-fi.com/justwastingtime';
export const PREMIUM_PRICE_LABEL = process.env.PREMIUM_PRICE_LABEL || '$5/month';

export const TRIAL_DAYS = 14;
/** A club needs at least this many active members to unlock a trial. */
export const TRIAL_MIN_ACTIVE_MEMBERS = 10;
/** Servers younger than this can't start a trial (stops throwaway servers). */
export const TRIAL_MIN_SERVER_AGE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const DISCORD_EPOCH_MS = 1420070400000n;
const TRIALS_PATH = path.join(DATA_DIR, 'premium-trials.json');

export const PREMIUM_COLOR = 0xF5B400;

export const PREMIUM_PERKS = [
  '🖼️ **Image leaderboards** with pace and rank changes, refreshed every **5 minutes** for top-100 clubs (free: text table, 30 minutes)',
  '📊 **Monthly club report** on the 1st: top contributors, strongest last week, full club leaderboard',
  '🪙 **Monthly GambaCoin payout** for linked club members: more for a higher club rank tier, for beating the target, and for the club top 10',
  '🎂 **Birthday wishes**: members save a birthday (or just the month) and get a GambaCoin gift and a message from their oshi uma',
  '⛏️ **Mine alarms**: shared mines board and personal mine timers',
  '📝 **Timed signups** for events and tournaments',
  '📊 **Club dashboard**: planner, applications, applicants and tournament picks',
];

export const PREMIUM_INFO_ID = 'premium:info';
export const PREMIUM_TRIAL_ID = 'premium:trial';

function ephemeralEmbed(embed, components = []) {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: InteractionResponseFlags.EPHEMERAL, embeds: [embed], components },
  };
}

function ephemeralText(content) {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: InteractionResponseFlags.EPHEMERAL, content },
  };
}

function kofiButton(label = `Get premium (${PREMIUM_PRICE_LABEL})`) {
  return { type: 2, style: 5, label, url: KOFI_URL, emoji: { name: '☕' } };
}

function discordTimestamp(iso, style = 'D') {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? `<t:${Math.floor(ms / 1000)}:${style}>` : null;
}

// ── Trial ledger ──────────────────────────────────────────────────────────────

function loadTrials() {
  try {
    if (!fs.existsSync(TRIALS_PATH)) return { guilds: {}, clubs: {} };
    const data = JSON.parse(fs.readFileSync(TRIALS_PATH, 'utf8'));
    return {
      guilds: data?.guilds && typeof data.guilds === 'object' ? data.guilds : {},
      clubs: data?.clubs && typeof data.clubs === 'object' ? data.clubs : {},
    };
  } catch (err) {
    console.error('Failed to read premium trials:', err.message);
    return { guilds: {}, clubs: {} };
  }
}

function saveTrials(store) {
  fs.mkdirSync(path.dirname(TRIALS_PATH), { recursive: true });
  fs.writeFileSync(TRIALS_PATH, JSON.stringify(store, null, 2));
}

export function getGuildTrial(guildId) {
  return loadTrials().guilds[String(guildId)] ?? null;
}

/** Registered clubs on this server that already used a trial (here or on another server). */
export function clubsWithUsedTrial(guildId) {
  const store = loadTrials();
  return getGuildClubs(guildId).filter((club) => store.clubs[String(club.circleId)]);
}

function recordTrial(guildId, userId, clubIds, endsAt) {
  const store = loadTrials();
  const startedAt = new Date().toISOString();
  const gid = String(guildId);
  store.guilds[gid] = { startedAt, endsAt, startedBy: String(userId), clubIds: clubIds.map(String) };
  for (const id of clubIds) store.clubs[String(id)] = { guildId: gid, startedAt };
  saveTrials(store);
}

/** Milliseconds since the server was created, read from its snowflake id. */
export function serverAgeMs(guildId, now = Date.now()) {
  try {
    const created = Number((BigInt(String(guildId)) >> 22n) + DISCORD_EPOCH_MS);
    return now - created;
  } catch {
    return 0;
  }
}

/** Premium state for display: free, paid (with optional end) or an active trial. */
export function getPremiumState(guildId) {
  if (!guildId || !isPremiumGuild(guildId)) return { kind: 'free' };
  const status = premiumGuildStatus();
  const id = String(guildId);
  if (status.envIds.includes(id)) return { kind: 'paid', endsAt: null };
  const endsAt = status.records[id]?.endsAt ?? null;
  const trial = getGuildTrial(id);
  if (trial && endsAt && premiumEndsAt(trial.endsAt) === endsAt) return { kind: 'trial', endsAt };
  return { kind: 'paid', endsAt };
}

// ── /premium page ─────────────────────────────────────────────────────────────

function statusLine(state) {
  if (state.kind === 'trial') {
    return `🎁 This server is on a **free trial** until ${discordTimestamp(state.endsAt)}.`;
  }
  if (state.kind === 'paid') {
    const until = state.endsAt ? discordTimestamp(state.endsAt) : null;
    return until
      ? `✅ This server has **premium** until ${until}. Thank you!`
      : '✅ This server has **premium**. Thank you!';
  }
  return 'This server is on the **free** plan.';
}

function trialAvailable(guildId) {
  if (!guildId || isPremiumGuild(guildId)) return false;
  if (getGuildTrial(guildId)) return false;
  return clubsWithUsedTrial(guildId).length === 0;
}

export function buildPremiumInfoResponse(guildId) {
  const state = getPremiumState(guildId);
  const lines = [
    statusLine(state),
    '',
    `**Premium is ${PREMIUM_PRICE_LABEL} per server**, and covers every club registered here.`,
    '',
    ...PREMIUM_PERKS,
  ];

  if (guildId) {
    lines.push(
      '',
      '**How to get it**',
      `1. Donate on Ko-fi and tick **Make this monthly** to keep it running.`,
      '2. Paste this server ID in the Ko-fi message so we know which server to upgrade:',
      `\`\`\`${guildId}\`\`\``,
      'Premium is usually switched on within a day.',
    );
  } else {
    lines.push('', 'Run `/premium` inside your server to see its ID and status.');
  }

  const offerTrial = trialAvailable(guildId);
  if (offerTrial) {
    lines.push(
      '',
      `🎁 **Not sure yet?** Clubs get one **${TRIAL_DAYS}-day free trial**. A server admin can start it below.`,
    );
  }

  const buttons = [kofiButton()];
  if (offerTrial) {
    buttons.push({
      type: 2,
      style: 3,
      label: `Start ${TRIAL_DAYS}-day free trial`,
      custom_id: PREMIUM_TRIAL_ID,
      emoji: { name: '🎁' },
    });
  }

  return ephemeralEmbed(
    {
      title: '⭐ Tazuna Premium',
      description: lines.join('\n'),
      color: PREMIUM_COLOR,
      footer: { text: 'Premium pays for the server that keeps Tazuna online. Game lookups always stay free.' },
    },
    [{ type: 1, components: buttons }],
  );
}

/**
 * Shown when a free server uses a premium feature, instead of a dead-end "premium only".
 * @param {string} feature e.g. "Mine alarms"
 */
export function premiumUpsell(feature) {
  return ephemeralEmbed(
    {
      title: `⭐ ${feature} ${/s$/i.test(feature) ? 'are' : 'is'} a premium feature`,
      description: [
        `Premium is **${PREMIUM_PRICE_LABEL} per server** and includes:`,
        '',
        ...PREMIUM_PERKS,
        '',
        'Tap **See premium** for how to upgrade, or to start a free trial.',
      ].join('\n'),
      color: PREMIUM_COLOR,
    },
    [
      {
        type: 1,
        components: [
          { type: 2, style: 1, label: 'See premium', custom_id: PREMIUM_INFO_ID, emoji: { name: '⭐' } },
          kofiButton('Ko-fi'),
        ],
      },
    ],
  );
}

// ── Trial ─────────────────────────────────────────────────────────────────────

/**
 * Decide whether this server can start a trial. Fetches each registered club from uma.moe.
 * @returns {Promise<{ ok: true, clubIds: string[] } | { ok: false, reason: string }>}
 */
export async function checkTrialEligibility(guildId, userId, { fetchCircle, countActive, now = Date.now() }) {
  if (isPremiumGuild(guildId)) return { ok: false, reason: 'This server already has premium.' };
  if (getGuildTrial(guildId)) {
    return { ok: false, reason: 'This server has already used its free trial.' };
  }
  if (serverAgeMs(guildId, now) < TRIAL_MIN_SERVER_AGE_DAYS * DAY_MS) {
    return {
      ok: false,
      reason: `Free trials need a server that is at least ${TRIAL_MIN_SERVER_AGE_DAYS} days old.`,
    };
  }

  const clubs = getGuildClubs(guildId);
  if (!clubs.length) {
    return { ok: false, reason: 'Register your club first with `/club registerclub`, then start the trial.' };
  }
  const used = clubsWithUsedTrial(guildId);
  if (used.length) {
    const names = used.map((club) => `**${club.circleName || club.circleId}**`).join(', ');
    return { ok: false, reason: `${names} already used a free trial, so this server can't start another.` };
  }

  const link = getUserLink(userId);
  if (!link?.viewerId) {
    return {
      ok: false,
      reason: 'Link your trainer with `/register` first. The trial needs someone who is in one of this server’s clubs.',
    };
  }

  let memberOfQualifyingClub = false;
  let memberOfAnyClub = false;
  for (const club of clubs) {
    let data;
    try {
      data = await fetchCircle(club.circleId);
    } catch (err) {
      console.warn(`Trial check: could not load club ${club.circleId}:`, err.message);
      continue;
    }
    const members = Array.isArray(data?.members) ? data.members : [];
    const inClub = members.some((m) => String(m.viewer_id) === String(link.viewerId));
    if (!inClub) continue;
    memberOfAnyClub = true;
    const activeCount = countActive(members);
    if (activeCount >= TRIAL_MIN_ACTIVE_MEMBERS) memberOfQualifyingClub = true;
  }

  if (!memberOfAnyClub) {
    return {
      ok: false,
      reason: 'Your linked trainer isn’t in any club registered on this server. Someone from the club needs to start the trial.',
    };
  }
  if (!memberOfQualifyingClub) {
    return {
      ok: false,
      reason: `Free trials are for active clubs with at least ${TRIAL_MIN_ACTIVE_MEMBERS} active members.`,
    };
  }
  return { ok: true, clubIds: clubs.map((club) => String(club.circleId)) };
}

/** Grant the trial and record every registered club so none of them can trial again. */
export function grantTrial(guildId, userId, clubIds, now = Date.now()) {
  const endsAt = new Date(now + TRIAL_DAYS * DAY_MS).toISOString();
  updatePremiumGuild(guildId, { enabled: true, endsAt, note: `Free trial (started by ${userId})` });
  // updatePremiumGuild normalises the timestamp; store exactly what it saved.
  const saved = premiumGuildStatus().records[String(guildId)]?.endsAt ?? endsAt;
  recordTrial(guildId, userId, clubIds, saved);
  return saved;
}

/**
 * Button handler for "Start free trial". Returns either an immediate response or
 * `{ deferred: true, run(sendFollowup) }` because the club check calls uma.moe.
 */
export async function handleStartTrial(req, { fetchCircle, countActive, onGranted } = {}) {
  const guildId = req.body.guild_id;
  const userId = req.body.member?.user?.id || req.body.user?.id;
  if (!guildId) return ephemeralText('❌ Start the trial from inside your server.');
  if (!(await isTazunaAdmin(guildId, req.body.member, { allowBotOwner: true, userId }))) {
    return ephemeralText(tazunaAdminDenied('start the free trial'));
  }

  return {
    deferred: true,
    ephemeral: true,
    run: async (sendFollowup) => {
      const result = await checkTrialEligibility(guildId, userId, { fetchCircle, countActive });
      if (!result.ok) {
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content: `❌ ${result.reason}`,
          components: [{ type: 1, components: [kofiButton()] }],
        });
        return;
      }
      const endsAt = grantTrial(guildId, userId, result.clubIds);
      if (onGranted) {
        try {
          await onGranted(guildId);
        } catch (err) {
          console.warn('Trial post-grant step failed:', err.message);
        }
      }
      await sendFollowup({
        flags: InteractionResponseFlags.EPHEMERAL,
        content: [
          `🎉 **Free trial started!** This server has premium until ${discordTimestamp(endsAt, 'F')}.`,
          '',
          ...PREMIUM_PERKS,
          '',
          `To keep it after the trial, run \`/premium\` for how to upgrade (${PREMIUM_PRICE_LABEL}).`,
        ].join('\n'),
      });
    },
  };
}
