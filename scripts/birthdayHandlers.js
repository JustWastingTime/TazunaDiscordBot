// /birthday: members register a birthday (month only, or month and day) and pick an oshi uma.
import { InteractionResponseFlags, InteractionResponseType } from 'discord-interactions';
import cache from './githubCache.js';
import { ensureQuizUser, isPremiumGuild } from './clubDatabase.js';
import { premiumUpsell } from './premium.js';
import {
  BIRTHDAY_COLOR,
  FIX_WINDOW_MS,
  FULL_DATE_COINS,
  MONTH_NAMES,
  MONTH_ONLY_COINS,
  canSelfFix,
  formatBirthday,
  formatUtcOffset,
  getBirthday,
  getGuildBirthdaySettings,
  listGuildBirthdays,
  loadBirthdayStore,
  oshiAutocompleteChoices,
  registerBirthday,
  resolveOshi,
  setBirthdayPrivacy,
  setOshi,
} from './birthdays.js';

function ephemeral(content, embeds) {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: InteractionResponseFlags.EPHEMERAL, ...(content ? { content } : {}), ...(embeds ? { embeds } : {}), allowed_mentions: { parse: [] } },
  };
}

function subcommandOf(req) {
  const sub = req.body.data?.options?.find((opt) => opt.type === 1);
  const values = {};
  for (const opt of sub?.options || []) values[opt.name] = opt.value;
  return { name: sub?.name || null, values };
}

function displayNameOf(req) {
  const member = req.body.member;
  const user = member?.user || req.body.user;
  return member?.nick || user?.global_name || user?.username || 'Trainer';
}

function channelNote(guildId) {
  const settings = getGuildBirthdaySettings(guildId);
  if (!settings.enabled) return '-# Birthday wishes are turned off in this server right now.';
  if (!settings.channelId) return '-# Staff haven’t picked a birthday channel yet (dashboard Settings → Birthdays).';
  return `-# Wishes go out in <#${settings.channelId}> at midnight ${formatUtcOffset(settings.utcOffset)}.`;
}

function whenNote(record) {
  if (!record?.month) return '';
  if (record.day) {
    return `Tazuna will wish you on **${formatBirthday(record)}** with a gift of **${FULL_DATE_COINS} GambaCoins**.`;
  }
  return `Everyone who shares only the month is wished together on **${MONTH_NAMES[record.month - 1]} 1**, with a gift of **${MONTH_ONLY_COINS} GambaCoins**.`;
}

function oshiNote(oshiInput, record) {
  if (oshiInput === undefined) return null;
  if (!record?.oshi) return `-# I couldn’t find an uma called “${oshiInput}”. Pick one from the list with \`/birthday oshi\`.`;
  return `💕 Your oshi is **${record.oshi}**. ${record.oshi} will say your birthday message.`;
}

export function isBirthdayCommand(name) {
  return name === 'birthday';
}

export function birthdayAutocomplete(data) {
  const sub = data?.options?.find((opt) => opt.type === 1);
  const focused = sub?.options?.find((opt) => opt.focused);
  if (!focused || !['oshi', 'uma'].includes(focused.name)) return [];
  return oshiAutocompleteChoices(focused.value, cache.characters);
}

function handleSet(req, values) {
  const guildId = req.body.guild_id;
  const userId = req.body.member?.user?.id || req.body.user?.id;
  if (!isPremiumGuild(guildId)) return premiumUpsell('Birthday wishes');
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

  let record = result.record;
  if (values.oshi !== undefined) {
    const oshi = resolveOshi(values.oshi, cache.characters);
    if (oshi) record = setOshi(userId, oshi);
    else record = { ...record, oshi: null };
  }

  const saved = formatBirthday(record);
  const lines = [];
  if (result.status === 'created') {
    lines.push(`🎂 Saved! Your birthday is **${saved}**.`, whenNote(record));
    lines.push(`-# Made a mistake? You can fix it once with \`/birthday set\` in the next 24 hours. After that only staff can change it.`);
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
  const oshiLine = oshiNote(values.oshi, record);
  if (oshiLine) lines.push(oshiLine);
  if (!record.oshi && values.oshi === undefined) lines.push('-# Tip: pick an oshi uma with `/birthday oshi` and they’ll wish you instead of Tazuna.');
  lines.push(channelNote(guildId));
  return ephemeral(lines.filter(Boolean).join('\n'));
}

function handleOshi(req, values) {
  const userId = req.body.member?.user?.id || req.body.user?.id;
  const input = String(values.uma || '').trim();
  if (/^(none|clear|remove|tazuna)$/i.test(input)) {
    setOshi(userId, null, { displayName: displayNameOf(req) });
    return ephemeral('Oshi cleared. Tazuna will wish you herself.');
  }
  const oshi = resolveOshi(input, cache.characters);
  if (!oshi) return ephemeral(`❌ I couldn’t find an uma called “${input}”. Pick one from the list.`);
  const record = setOshi(userId, oshi, { displayName: displayNameOf(req) });
  const extra = record.month ? '' : '\n-# You haven’t saved a birthday yet. Use `/birthday set`.';
  return ephemeral(`💕 **${oshi}** is your oshi! ${oshi} will say your birthday message.${extra}`);
}

function handleView(req) {
  const guildId = req.body.guild_id;
  const userId = req.body.member?.user?.id || req.body.user?.id;
  const record = getBirthday(userId);
  if (!record?.month && !record?.oshi) {
    return ephemeral('You haven’t saved a birthday yet. Use `/birthday set` (month only is fine, and the year is never asked).');
  }
  const store = loadBirthdayStore();
  const year = String(new Date().getUTCFullYear());
  const gift = store.paid[year]?.[String(userId)];
  const fields = [
    { name: 'Birthday', value: record.month ? formatBirthday(record) : 'Not set', inline: true },
    { name: 'Oshi', value: record.oshi || 'None (Tazuna)', inline: true },
    { name: 'In /birthday list', value: record.showInList ? 'Shown' : 'Hidden', inline: true },
    { name: 'Wished in this server', value: record.guildIds.includes(String(guildId)) ? 'Yes' : 'No', inline: true },
    { name: `${year} gift`, value: gift ? `🪙 ${gift.coins} received` : 'Not yet', inline: true },
  ];
  let lock = '🔒 Locked. Staff can change it from the dashboard.';
  if (!record.month) lock = 'Not set yet.';
  else if (canSelfFix(record)) {
    const until = Math.floor((new Date(record.setAt).getTime() + FIX_WINDOW_MS) / 1000);
    lock = `You can fix it once with \`/birthday set\` until <t:${until}:f>.`;
  }
  return ephemeral(null, [{
    title: '🎂 Your birthday',
    color: BIRTHDAY_COLOR,
    fields,
    description: lock,
  }]);
}

function handleList(req, values) {
  const guildId = req.body.guild_id;
  if (!isPremiumGuild(guildId)) return premiumUpsell('Birthday wishes');
  const month = Number(values.month) || (new Date().getUTCMonth() + 1);
  const members = listGuildBirthdays(guildId).filter((m) => m.month === month && m.showInList);
  const dated = members.filter((m) => m.day).map((m) => `**${MONTH_NAMES[month - 1].slice(0, 3)} ${m.day}** · <@${m.discordUserId}>${m.oshi ? ` · ${m.oshi}` : ''}`);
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
        footer: { text: 'Members can hide themselves with /birthday privacy' },
      }],
      allowed_mentions: { parse: [] },
    },
  };
}

function handlePrivacy(req, values) {
  const guildId = req.body.guild_id;
  const userId = req.body.member?.user?.id || req.body.user?.id;
  const showInList = typeof values.show_in_list === 'boolean' ? values.show_in_list : undefined;
  const wishHere = typeof values.wish_me_here === 'boolean' ? values.wish_me_here : undefined;
  if (showInList === undefined && wishHere === undefined) {
    return ephemeral('Pick at least one option: `show_in_list` or `wish_me_here`.');
  }
  if (wishHere === true && !isPremiumGuild(guildId)) return premiumUpsell('Birthday wishes');
  const record = setBirthdayPrivacy(userId, guildId, { showInList, wishHere });
  return ephemeral([
    `Shown in \`/birthday list\`: **${record.showInList ? 'yes' : 'no'}**`,
    `Wished in this server: **${record.guildIds.includes(String(guildId)) ? 'yes' : 'no'}**`,
  ].join('\n'));
}

/** Returns an interaction response for /birthday. */
export function dispatchBirthdayCommand(req) {
  if (!req.body.guild_id) return ephemeral('❌ Use this in a server.');
  const { name, values } = subcommandOf(req);
  if (name === 'set') return handleSet(req, values);
  if (name === 'oshi') return handleOshi(req, values);
  if (name === 'view') return handleView(req);
  if (name === 'list') return handleList(req, values);
  if (name === 'privacy') return handlePrivacy(req, values);
  return ephemeral('Unknown birthday command.');
}
