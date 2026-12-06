// /birthday (set, list, privacy), /oshi and /setbirthdaychannel.
import { InteractionResponseFlags, InteractionResponseType } from 'discord-interactions';
import cache from './githubCache.js';
import { isTazunaAdmin, tazunaAdminDenied } from './adminRole.js';
import { ensureQuizUser, getGuildClubs, getUserLink, isPremiumGuild, isUmaLinked } from './clubDatabase.js';
import { premiumUpsell } from './premium.js';
import {
  BIRTHDAY_COLOR,
  FULL_DATE_COINS,
  MONTH_NAMES,
  MONTH_ONLY_COINS,
  formatBirthday,
  getBirthday,
  getGuildBirthdaySettings,
  listGuildBirthdays,
  localDate,
  registerBirthday,
  requestBoardRefresh,
  setBirthdayHidden,
  updateGuildBirthdaySettings,
} from './birthdays.js';
import { getOshi, oshiAutocompleteChoices, resolveOshi, setOshi } from './oshi.js';

function ephemeral(content, embeds) {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
      flags: InteractionResponseFlags.EPHEMERAL,
      ...(content ? { content } : {}),
      ...(embeds ? { embeds } : {}),
      allowed_mentions: { parse: [] },
    },
  };
}

function subcommandOf(req) {
  const sub = req.body.data?.options?.find((opt) => opt.type === 1);
  const values = {};
  for (const opt of sub?.options || []) values[opt.name] = opt.value;
  return { name: sub?.name || null, values };
}

function topOptions(req) {
  const values = {};
  for (const opt of req.body.data?.options || []) values[opt.name] = opt.value;
  return values;
}

function userIdOf(req) {
  return req.body.member?.user?.id || req.body.user?.id;
}

function displayNameOf(req) {
  const member = req.body.member;
  const user = member?.user || req.body.user;
  return member?.nick || user?.global_name || user?.username || 'Trainer';
}

function channelNote(guildId) {
  const settings = getGuildBirthdaySettings(guildId);
  if (!settings.enabled) return '-# Birthday wishes are turned off in this server right now.';
  if (!settings.channelId) return '-# This server has no birthday channel yet. A Tazuna admin can set one with `/setbirthdaychannel`.';
  return `-# Wishes go out in <#${settings.channelId}> at midnight Japan time (UTC+9).`;
}

function whenNote(record) {
  if (!record?.month) return '';
  if (record.day) {
    return `Tazuna will wish you on **${formatBirthday(record)}** with a gift of **${FULL_DATE_COINS} GambaCoins**.`;
  }
  return `Everyone who shares only the month is wished together on **${MONTH_NAMES[record.month - 1]} 1**, with a gift of **${MONTH_ONLY_COINS} GambaCoins**.`;
}

export const BIRTHDAY_COMMANDS = new Set(['birthday', 'oshi', 'setbirthdaychannel']);

export function isBirthdayCommand(name) {
  return BIRTHDAY_COMMANDS.has(name);
}

/** Autocomplete for /oshi uma. */
export function birthdayAutocomplete(data) {
  if (data?.name !== 'oshi') return [];
  const focused = (data.options || []).find((opt) => opt.focused);
  if (!focused || focused.name !== 'uma') return [];
  return oshiAutocompleteChoices(focused.value, cache.characters);
}

/**
 * Only members /registered to one of this server's clubs may save a birthday here, so nobody
 * joins a server just to collect the birthday coins. Returns a refusal message, or null.
 */
export function clubMembershipRefusal(guildId, discordUserId) {
  const clubs = getGuildClubs(guildId);
  const link = getUserLink(discordUserId);
  if (!clubs.length) return '❌ This server has no clubs registered yet, so birthdays can’t be saved here.';
  if (!link || !isUmaLinked(link) || !link.circleId) {
    return '❌ Birthdays are for members of this server’s clubs. Link your trainer with `/register` first, then try again.';
  }
  if (!clubs.some((club) => String(club.circleId) === String(link.circleId))) {
    const club = link.circleName ? `**${link.circleName}**` : 'your club';
    return `❌ Birthdays here are for members of ${clubs.map((c) => `**${c.circleName || c.circleId}**`).join(', ')}. Your trainer is registered to ${club}.\n-# Moved clubs recently? Run \`/profile\` to refresh it, then try again.`;
  }
  return null;
}

function handleSet(req, values) {
  const guildId = req.body.guild_id;
  const userId = userIdOf(req);
  if (!isPremiumGuild(guildId)) return premiumUpsell('Birthday wishes');
  const refusal = clubMembershipRefusal(guildId, userId);
  if (refusal) return ephemeral(refusal);
  const displayName = displayNameOf(req);

  const result = registerBirthday({
    discordUserId: userId,
    guildId,
    month: values.month,
    day: values.day ?? null,
    displayName,
  });
  if (result.status === 'invalid') return ephemeral(`❌ ${result.error}`);

  // Make sure there's a wallet for the gift.
  ensureQuizUser(userId, displayName, guildId);
  if (['created', 'fixed'].includes(result.status)) void requestBoardRefresh(result.record.guildIds);
  else if (result.status === 'joined' || result.joined) void requestBoardRefresh(guildId);

  const record = result.record;
  const saved = formatBirthday(record);
  const lines = [];
  if (result.status === 'created') {
    lines.push(`🎂 Saved! Your birthday is **${saved}**.`, whenNote(record));
    lines.push('-# Made a mistake? You can fix it once with `/birthday set` in the next 24 hours. After that only staff can change it.');
  } else if (result.status === 'fixed') {
    lines.push(`✏️ Fixed. Your birthday is now **${saved}**.`, whenNote(record));
    lines.push('-# That was your one fix. To change it again, ask a staff member.');
  } else if (result.status === 'joined') {
    lines.push(`🎂 Your birthday is already saved as **${saved}**. Tazuna will wish you in this server too.`);
  } else if (result.status === 'unchanged') {
    lines.push(`Your birthday is already saved as **${saved}**.`);
  } else {
    lines.push(`🔒 Your birthday is saved as **${saved}** and is locked. Ask a staff member to change it from the dashboard.`);
    if (result.joined) lines.push('Tazuna will wish you in this server too.');
  }
  if (!record.oshi) lines.push('-# Tip: pick your oshi uma with `/oshi` and they’ll wish you instead of Tazuna.');
  else lines.push(`-# 💕 ${record.oshi} will say your birthday message.`);
  lines.push(channelNote(guildId));
  return ephemeral(lines.filter(Boolean).join('\n'));
}

function handleList(req, values) {
  const guildId = req.body.guild_id;
  if (!isPremiumGuild(guildId)) return premiumUpsell('Birthday wishes');
  const month = Number(values.month) || localDate(new Date()).month;
  const short = MONTH_NAMES[month - 1].slice(0, 3);
  const members = listGuildBirthdays(guildId).filter((m) => m.month === month && m.showInList);
  const dated = members.filter((m) => m.day).map((m) => `**${short} ${m.day}** · <@${m.discordUserId}>${m.oshi ? ` · ${m.oshi}` : ''}`);
  const monthOnly = members.filter((m) => !m.day).map((m) => `<@${m.discordUserId}>${m.oshi ? ` · ${m.oshi}` : ''}`);
  const parts = [];
  if (dated.length) parts.push(dated.join('\n'));
  if (monthOnly.length) parts.push(`**Sometime in ${MONTH_NAMES[month - 1]}**\n${monthOnly.join('\n')}`);
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: {
      embeds: [{
        title: `🎂 ${MONTH_NAMES[month - 1]} birthdays`,
        description: (parts.join('\n\n') || 'No birthdays this month yet. Add yours with `/birthday set`!').slice(0, 4000),
        color: BIRTHDAY_COLOR,
        footer: { text: 'Hide yourself from this list with /birthday privacy' },
      }],
      allowed_mentions: { parse: [] },
    },
  };
}

function handlePrivacy(req, values) {
  const userId = userIdOf(req);
  if (typeof values.hide !== 'boolean') return ephemeral('Pick `hide`: True to hide, False to show again.');
  const record = setBirthdayHidden(userId, values.hide);
  void requestBoardRefresh(record.guildIds);
  return ephemeral(values.hide
    ? '🙈 Hidden. You won’t show in `/birthday list` or the birthday channel’s list. Tazuna still wishes you on your birthday.'
    : '👀 You show in `/birthday list` and the birthday channel’s list again.');
}

function handleOshi(req) {
  const userId = userIdOf(req);
  const input = String(topOptions(req).uma ?? '').trim();
  if (!input) {
    const current = getOshi(userId);
    return ephemeral(current
      ? `💕 Your oshi is **${current}**. Change it with \`/oshi uma:\`, or type **none** to clear it.`
      : 'You haven’t picked an oshi yet. Use `/oshi uma:` and pick from the list.');
  }
  const record = getBirthday(userId);
  if (/^(none|clear|remove|tazuna)$/i.test(input)) {
    setOshi(userId, null);
    if (record?.guildIds?.length) void requestBoardRefresh(record.guildIds);
    return ephemeral('Oshi cleared. Tazuna will say your birthday message herself.');
  }
  const oshi = resolveOshi(input, cache.characters);
  if (!oshi) return ephemeral(`❌ I couldn’t find an uma called “${input}”. Pick one from the list.`);
  setOshi(userId, oshi);
  if (record?.guildIds?.length) void requestBoardRefresh(record.guildIds);
  return ephemeral(`💕 **${oshi}** is your oshi! On your birthday, ${oshi} will say your birthday message.`);
}

const MANAGE_WEBHOOKS = 1n << 29n;

/** From the interaction's app_permissions: true/false, or null when Discord didn't send them. */
export function canManageWebhooks(appPermissions) {
  if (appPermissions === undefined || appPermissions === null || appPermissions === '') return null;
  try {
    return (BigInt(appPermissions) & MANAGE_WEBHOOKS) === MANAGE_WEBHOOKS;
  } catch {
    return null;
  }
}

async function handleSetChannel(req) {
  const guildId = req.body.guild_id;
  if (!(await isTazunaAdmin(guildId, req.body.member, { allowBotOwner: true }))) {
    return ephemeral(tazunaAdminDenied('use `/setbirthdaychannel`'));
  }
  if (!isPremiumGuild(guildId)) return premiumUpsell('Birthday wishes');
  const channelId = String(req.body.channel_id || '');
  if (!channelId) return ephemeral('❌ Run this in the channel you want to use.');
  updateGuildBirthdaySettings(guildId, { channelId, enabled: true });
  void requestBoardRefresh(guildId);
  return ephemeral([
    `🎂 <#${channelId}> is now the birthday channel.`,
    'Tazuna keeps a list of this month’s birthdays here and posts the wishes at midnight Japan time (UTC+9). On the 1st, last month’s list and wishes are cleared and a new list is posted.',
    '-# Best in a channel only Tazuna posts in, so the list stays at the top. Staff can also change this in the dashboard (Settings → Birthdays).',
    canManageWebhooks(req.body.app_permissions) === false
      ? '⚠️ Give Tazuna the **Manage Webhooks** permission in this channel so each member’s oshi uma can post their wish under its own name and portrait. Without it, Tazuna posts the wishes.'
      : null,
  ].filter(Boolean).join('\n'));
}

/** Returns an interaction response for /birthday, /oshi and /setbirthdaychannel. */
export async function dispatchBirthdayCommand(req) {
  const name = req.body.data?.name;
  if (name === 'oshi') return handleOshi(req);
  if (!req.body.guild_id) return ephemeral('❌ Use this in a server.');
  if (name === 'setbirthdaychannel') return handleSetChannel(req);
  const sub = subcommandOf(req);
  if (sub.name === 'set') return handleSet(req, sub.values);
  if (sub.name === 'list') return handleList(req, sub.values);
  if (sub.name === 'privacy') return handlePrivacy(req, sub.values);
  return ephemeral('Unknown birthday command.');
}
