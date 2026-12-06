import {
  InteractionResponseFlags,
  InteractionResponseType,
} from 'discord-interactions';
import {
  buildFestProfileData,
  getGuildClubs,
  getUserLink,
  getUserLinkByViewerId,
  isUmaLinked,
  isPremiumGuild,
  registerGuildClub,
  setGuildPremium,
  unregisterGuildClub,
  upsertLeaderboardChannel,
  upsertUserLink,
} from './clubDatabase.js';
import {
  handleClubSettingsCommand,
} from './clubSettingsUi.js';
import {
  buildAllLeaderboardPackage,
  buildAllLeaderboardPageButtons,
  buildAllLeaderboardPageResponse,
  buildClubDatasets,
  commandCircleMaxAgeMs,
  buildLeaderboardSelectRow,
  buildProfileEmbed,
  buildProfileEmbedForViewerId,
  buildUnlinkedProfileEmbed,
  buildProfileSelectRow,
  buildTrainerRanks,
  fetchCircleData,
  fetchUserProfile,
  findClubsByName,
  findTrainerCandidates,
  buildLeaderboardPackage,
  leaderboardMessagePayload,
  isAllClubsLeaderboardQuery,
  isTop100Circle,
  pickBestProfileMatch,
  resolveLeaderboardFromCircleId,
  resolveProfileFromPick,
} from './clubService.js';
import { hashLeaderboardContent, hourlyRefreshMinute } from './clubLeaderboardCron.js';
import { sendChannelMessage } from './quizDiscord.js';
import { isBotOwner, isTazunaAdmin, tazunaAdminDenied } from './adminRole.js';
import { dashboardPublicUrl } from './dashboardRoutes.js';
import { saveSite } from './dashboardStore.js';
import { premiumUpsell } from './premium.js';
import { buildProfileBadges } from './clubTenure.js';
import { buildBadgeEmbed } from './badgeImage.js';

const ALL_CLUBS_AUTOCOMPLETE = { name: 'All Clubs', value: 'all' };
const LB_ALL_PAGE_RE = /^lb_all_(prev|next):([^:]+):([^:]+):(\d+)$/;

function resolveInteractionOptions(req) {
  const data = req.body.data;
  if (data.name === 'club') {
    const subcommand = data.options?.find((opt) => opt.type === 1);
    return subcommand?.options ?? [];
  }
  return data.options ?? [];
}

function getOptionValue(req, name) {
  const value = resolveInteractionOptions(req).find((opt) => opt.name === name)?.value;
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value : String(value);
}

function getBooleanOption(req, name) {
  const value = resolveInteractionOptions(req).find((opt) => opt.name === name)?.value;
  return typeof value === 'boolean' ? value : undefined;
}

function getOptionUserId(req, name) {
  const opt = resolveInteractionOptions(req).find((o) => o.name === name);
  return opt?.value ?? null;
}

export async function isGuildAdmin(member, guildId) {
  return isTazunaAdmin(guildId, member);
}

function ephemeral(content) {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: InteractionResponseFlags.EPHEMERAL, content },
  };
}

function defer(ephemeralReply = false) {
  return {
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: ephemeralReply ? { flags: InteractionResponseFlags.EPHEMERAL } : undefined,
  };
}

function guildRequiredResponse() {
  return ephemeral('❌ This command can only be used in a server.');
}

export function resolveAutocompleteFocus(data) {
  const topOptions = data.options ?? [];

  const group = topOptions.find((opt) => opt.type === 2);
  if (group) {
    const subcommand = group.options?.find((opt) => opt.type === 1);
    const focused = subcommand?.options?.find((opt) => opt.focused);
    return {
      subcommandGroup: group.name,
      subcommand: subcommand?.name ?? null,
      optionName: focused?.name ?? null,
      value: typeof focused?.value === 'string' ? focused.value : '',
    };
  }

  const subcommand = topOptions.find((opt) => opt.type === 1);
  if (subcommand) {
    const focused = subcommand.options?.find((opt) => opt.focused);
    return {
      subcommandGroup: null,
      subcommand: subcommand.name,
      optionName: focused?.name ?? null,
      value: typeof focused?.value === 'string' ? focused.value : '',
    };
  }

  const focused = topOptions.find((opt) => opt.focused);
  return {
    subcommandGroup: null,
    subcommand: null,
    optionName: focused?.name ?? null,
    value: typeof focused?.value === 'string' ? focused.value : '',
  };
}

export function buildRegisteredClubAutocompleteChoices(guildId, rawQuery) {
  if (!guildId) return [];

  const query = rawQuery.trim().toLowerCase();
  const clubs = getGuildClubs(guildId);

  return clubs
    .map((club) => {
      const name = String(club.circleName || club.circleId || '').trim();
      if (!name) return null;
      return { name: name.slice(0, 100), value: name.slice(0, 100) };
    })
    .filter(Boolean)
    .filter((choice) => !query || choice.name.toLowerCase().includes(query))
    .sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(query) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(query) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.name.localeCompare(b.name);
    })
    .slice(0, 25);
}

export function buildLeaderboardAutocompleteChoices(guildId, rawQuery) {
  if (!guildId) return [];

  const query = rawQuery.trim().toLowerCase();
  const choices = [];

  if (
    !query
    || query === 'all'
    || 'all clubs'.includes(query)
    || 'all clubs'.startsWith(query)
  ) {
    choices.push(ALL_CLUBS_AUTOCOMPLETE);
  }

  const clubChoices = buildRegisteredClubAutocompleteChoices(guildId, rawQuery);
  const seen = new Set(choices.map((choice) => choice.value.toLowerCase()));
  for (const choice of clubChoices) {
    const key = choice.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push(choice);
    if (choices.length >= 25) break;
  }

  return choices.slice(0, 25);
}

function resolveGuildClubFromName(guildId, clubNameArg) {
  const guildClubs = getGuildClubs(guildId);
  if (!guildClubs.length) {
    return {
      error: '❌ No clubs are registered on this server. Run `/club registerclub` first.',
    };
  }

  const matches = findClubsByName(guildClubs, clubNameArg);
  if (!matches.length) {
    return {
      error: `❌ No registered club matching \`${clubNameArg}\` on this server.`,
    };
  }
  if (matches.length > 1) {
    const names = matches.map((club) => club.circleName || club.circleId).join(', ');
    return {
      error:
        `❌ Multiple clubs match \`${clubNameArg}\` (${names}). ` +
        'Pick a more specific name from autocomplete.',
    };
  }

  return { club: matches[0], circleId: String(matches[0].circleId) };
}

export function handleClubComponent(customId, values) {
  if (customId.startsWith('profile_pick:')) {
    const ownerUserId = customId.slice('profile_pick:'.length);
    return { kind: 'profile_pick', value: values?.[0], ownerUserId };
  }
  if (customId.startsWith('leaderboard_pick:')) {
    const ownerUserId = customId.slice('leaderboard_pick:'.length);
    return { kind: 'leaderboard_pick', value: values?.[0], ownerUserId };
  }

  const pageMatch = customId.match(LB_ALL_PAGE_RE);
  if (pageMatch) {
    const [, direction, ownerUserId, guildId, pageStr] = pageMatch;
    const currentPage = Number.parseInt(pageStr, 10) || 0;
    const pageIdx = direction === 'prev' ? currentPage - 1 : currentPage + 1;
    return { kind: 'leaderboard_all_page', ownerUserId, guildId, pageIdx };
  }

  return null;
}

export async function runClubComponentAction(action, context = {}) {
  if (action.kind === 'profile_pick') {
    const guildId = context.guildId ?? null;
    const result = await resolveProfileFromPick(action.value, { guildId });
    // A select menu answers with a plain message update, which can't carry an image: caption only.
    const { payload, later } = withProfileBadges({ embeds: [result.embed], components: [] }, guildId, {
      image: false,
      viewerId: result.viewerId,
      monthly: result.monthly,
      currentCircleId: result.currentCircleId ?? result.resolvedCircle?.circleId ?? null,
    });
    setTimeout(later, 0).unref?.();
    return payload;
  }
  if (action.kind === 'leaderboard_pick') {
    const embed = await resolveLeaderboardFromCircleId(action.value, {
      guildId: context.guildId ?? null,
      maxAgeMs: commandCircleMaxAgeMs(context.guildId ?? null),
    });
    return { embeds: [embed], components: [] };
  }
  if (action.kind === 'leaderboard_all_page') {
    const guildClubs = getGuildClubs(action.guildId);
    return buildAllLeaderboardPageResponse(
      guildClubs,
      action.pageIdx,
      action.ownerUserId,
      action.guildId,
    );
  }
  throw new Error('Unknown club component action.');
}

export async function handleRegisterClub(req) {
  const guildId = req.body.guild_id;
  if (!guildId) return guildRequiredResponse();
  const userId = req.body.member?.user?.id || req.body.user?.id;
  if (!(await isTazunaAdmin(guildId, req.body.member, { allowBotOwner: true, userId }))) {
    return ephemeral(tazunaAdminDenied('use `/club registerclub`'));
  }

  const circleId = String(getOptionValue(req, 'id') ?? '').trim();
  if (!circleId) return ephemeral('❌ Please provide a club ID.');

  return {
    deferred: true,
    ephemeral: true,
    run: async (sendFollowup) => {
      try {
        const data = await fetchCircleData(circleId);
        const circleName = data?.circle?.name;
        if (!circleName) {
          await sendFollowup({
            flags: InteractionResponseFlags.EPHEMERAL,
            content: `❌ Could not find a club with ID \`${circleId}\` on uma.moe.`,
          });
          return;
        }

        registerGuildClub(guildId, circleId, circleName);
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content: `✅ Registered **${circleName}** (\`${circleId}\`) for this server.`,
        });
      } catch (err) {
        console.error('registerclub failed:', err);
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content: `❌ Failed to register club: ${err.message}`,
        });
      }
    },
  };
}

export async function handleUnregisterClub(req) {
  const guildId = req.body.guild_id;
  if (!guildId) return guildRequiredResponse();
  if (!(await isTazunaAdmin(guildId, req.body.member))) {
    return ephemeral(tazunaAdminDenied('use `/club unregisterclub`'));
  }

  const circleId = String(getOptionValue(req, 'id') ?? '').trim();
  if (!circleId) return ephemeral('❌ Please provide a club ID.');

  const removed = unregisterGuildClub(guildId, circleId);
  if (!removed) {
    return ephemeral(`❌ Club \`${circleId}\` is not registered on this server.`);
  }
  return ephemeral(`✅ Unregistered club \`${circleId}\` from this server.`);
}

export async function handleRegister(req) {
  const accountId = String(getOptionValue(req, 'id') ?? '').trim();
  if (!accountId) return ephemeral('❌ Please provide your trainer account ID.');

  const userId = req.body.member?.user?.id || req.body.user?.id;
  if (!userId) return ephemeral('❌ Could not determine your Discord user ID.');

  return {
    deferred: true,
    ephemeral: true,
    run: async (sendFollowup) => {
      try {
        const profile = await fetchUserProfile(accountId);
        const { isNewUser } = upsertUserLink({
          discordUserId: userId,
          viewerId: profile.viewerId,
          trainerName: profile.trainerName,
          circleId: profile.circleId ?? '',
          circleName: profile.circleName,
          registeredGuildId: req.body.guild_id,
        });
        const clubLine = profile.circleName
          ? ` in **${profile.circleName}**`
          : profile.circleId
            ? ` (club ID \`${profile.circleId}\`)`
            : '';
        const gambaLine = isNewUser ? '\n🎰 You received **1,000** starting GambaCoins.' : '';
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content:
            `✅ Linked your Discord account to **${profile.trainerName}**` +
            `${clubLine} (ID \`${profile.viewerId}\`).${gambaLine}`,
        });
      } catch (err) {
        console.error('register failed:', err);
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content: `❌ ${err.message}`,
        });
      }
    },
  };
}

export async function handleRegisterForced(req) {
  const guildId = req.body.guild_id;
  if (!guildId) return guildRequiredResponse();
  if (!(await isTazunaAdmin(guildId, req.body.member))) {
    return ephemeral(tazunaAdminDenied('use `/club registerforced`'));
  }

  const targetUserId = getOptionUserId(req, 'user');
  const viewerId = String(getOptionValue(req, 'id') ?? '').trim();
  if (!targetUserId) return ephemeral('❌ Please mention a user to register.');
  if (!viewerId) return ephemeral('❌ Please provide a trainer ID.');

  return {
    deferred: true,
    ephemeral: true,
    run: async (sendFollowup) => {
      try {
        const profile = await fetchUserProfile(viewerId);
        const { isNewUser } = upsertUserLink({
          discordUserId: targetUserId,
          viewerId: profile.viewerId,
          trainerName: profile.trainerName,
          circleId: profile.circleId ?? '',
          circleName: profile.circleName,
          registeredGuildId: guildId,
        });
        const clubLine = profile.circleName
          ? ` in **${profile.circleName}**`
          : profile.circleId
            ? ` (club ID \`${profile.circleId}\`)`
            : '';
        const gambaLine = isNewUser ? '\n🎰 They received **1,000** starting GambaCoins.' : '';
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content:
            `✅ Force-linked <@${targetUserId}> to **${profile.trainerName}**` +
            `${clubLine} (ID \`${profile.viewerId}\`).${gambaLine}`,
        });
      } catch (err) {
        console.error('registerforced failed:', err);
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content: `❌ ${err.message}`,
        });
      }
    },
  };
}

/**
 * Adds the trainer's badges (a patch image and a short caption) to a /profile reply. Badges count
 * this server's registered clubs; outside a server, or with nothing earned, the reply is unchanged.
 * `later` fills the trainer's club's missing medal months in the background; call it after replying.
 */
export function withProfileBadges(payload, guildId, { viewerId, monthly = null, currentCircleId = null, image = true }) {
  try {
    const built = buildProfileBadges(guildId, viewerId, { monthly, currentCircleId });
    if (!built) return { payload, later: () => {} };
    const badge = buildBadgeEmbed(built.badges, { color: payload.embeds?.[0]?.color, image });
    if (!badge) return { payload, later: built.later };
    return {
      payload: {
        ...payload,
        embeds: [...(payload.embeds || []), badge.embed],
        ...(badge.file ? { files: [badge.file] } : {}),
      },
      later: built.later,
    };
  } catch (err) {
    console.warn('[badges] profile badges failed:', err.message);
    return { payload, later: () => {} };
  }
}

async function sendLinkedProfileFollowup(sendFollowup, {
  targetUserId,
  guildId,
  selfLookup,
}) {
  const link = getUserLink(targetUserId);
  if (!link) {
    await sendFollowup({
      content: selfLookup
        ? 'You do not have a trainer profile yet. Use `/register` with your umamusume id.'
        : `❌ <@${targetUserId}> does not have a linked trainer profile.`,
    });
    return;
  }

  if (!isUmaLinked(link)) {
    await sendFollowup({ embeds: [buildUnlinkedProfileEmbed(link)] });
    return;
  }

  const { embed, resolvedCircle, monthly, currentCircleId } = await buildProfileEmbedForViewerId(link.viewerId, {
    circleIdHint: link.circleId || undefined,
    maxAgeMs: commandCircleMaxAgeMs(guildId),
    festa: {
      gambaCoins: link.gambaCoins,
      gambaWr: link.gambaWr,
      quizAccuracy: link.quizAccuracy,
      openTickets: link.openTickets,
      openParlays: link.openParlays,
      betHistory: link.betHistory,
    },
  });

  if (
    selfLookup &&
    resolvedCircle?.circleId &&
    (String(link.circleId) !== String(resolvedCircle.circleId) ||
      link.circleName !== resolvedCircle.circleName)
  ) {
    upsertUserLink({
      discordUserId: targetUserId,
      viewerId: link.viewerId,
      trainerName: link.trainerName,
      circleId: resolvedCircle.circleId,
      circleName: resolvedCircle.circleName,
      registeredGuildId: guildId,
    });
  }

  const { payload, later } = withProfileBadges({ embeds: [embed] }, guildId, {
    viewerId: link.viewerId,
    monthly,
    currentCircleId: currentCircleId ?? resolvedCircle?.circleId ?? null,
  });
  await sendFollowup(payload);
  later();
}

export async function handleProfile(req) {
  const userId = req.body.member?.user?.id || req.body.user?.id;
  const guildId = req.body.guild_id ?? null;
  const targetUserId = getOptionUserId(req, 'user');
  const nameArg = getOptionValue(req, 'name');

  if (targetUserId && nameArg) {
    return ephemeral('❌ Use either `user` or `name`, not both.');
  }

  return {
    deferred: true,
    ephemeral: false,
    run: async (sendFollowup) => {
      try {
        if (targetUserId) {
          await sendLinkedProfileFollowup(sendFollowup, {
            targetUserId: String(targetUserId),
            guildId,
            selfLookup: String(targetUserId) === String(userId),
          });
          return;
        }

        if (nameArg) {
          if (!guildId) {
            await sendFollowup({
              content: '❌ Name lookups only work in a server with registered clubs.',
            });
            return;
          }

          const guildClubs = getGuildClubs(guildId);
          if (!guildClubs.length) {
            await sendFollowup({
              content: '❌ No clubs are registered on this server. An admin must run `/club registerclub` first.',
            });
            return;
          }

          const datasets = await buildClubDatasets(guildClubs.map((c) => c.circleId), { maxAgeMs: commandCircleMaxAgeMs(guildId) });
          const candidates = findTrainerCandidates(nameArg, datasets);
          if (!candidates.length) {
            await sendFollowup({
              content: `❌ Could not find trainer \`${nameArg}\` in this server's registered clubs.`,
            });
            return;
          }

          if (candidates.length === 1) {
            const selected = pickBestProfileMatch(candidates) ?? candidates[0];
            const ranks = buildTrainerRanks(
              selected.circle,
              selected.members,
              selected.member.viewer_id,
            );
            const festa = buildFestProfileData(
              getUserLinkByViewerId(selected.member.viewer_id),
            );
            const { payload, later } = withProfileBadges({
              embeds: [buildProfileEmbed({
                member: selected.member,
                circle: selected.circle,
                ranks,
                festa,
              })],
            }, guildId, {
              viewerId: String(selected.member.viewer_id),
              currentCircleId: selected.circle?.circle_id ?? selected.circleId ?? null,
            });
            await sendFollowup(payload);
            later();
            return;
          }

          await sendFollowup({
            content: `Found multiple matches for \`${nameArg}\`. Choose one:`,
            components: [buildProfileSelectRow(candidates, userId)],
          });
          return;
        }

        await sendLinkedProfileFollowup(sendFollowup, {
          targetUserId: userId,
          guildId,
          selfLookup: true,
        });
      } catch (err) {
        console.error('profile failed:', err);
        await sendFollowup({ content: `❌ Failed: ${err.message}` });
      }
    },
  };
}

export async function handleLeaderboard(req) {
  const userId = req.body.member?.user?.id || req.body.user?.id;
  const guildId = req.body.guild_id ?? null;
  const clubNameArg = getOptionValue(req, 'clubname');

  return {
    deferred: true,
    ephemeral: false,
    run: async (sendFollowup) => {
      try {
        if (clubNameArg) {
          if (!guildId) {
            await sendFollowup({
              content: '❌ Club name lookups only work in a server with registered clubs.',
            });
            return;
          }

          const guildClubs = getGuildClubs(guildId);
          if (!guildClubs.length) {
            await sendFollowup({
              content: '❌ No clubs are registered on this server. An admin must run `/club registerclub` first.',
            });
            return;
          }

          if (isAllClubsLeaderboardQuery(clubNameArg)) {
            const { embeds } = await buildAllLeaderboardPackage(guildClubs, { maxAgeMs: commandCircleMaxAgeMs(guildId) });
            const totalPages = embeds.length;
            await sendFollowup({
              embeds: [embeds[0]],
              components:
                totalPages > 1
                  ? [buildAllLeaderboardPageButtons(0, totalPages, userId, guildId)]
                  : [],
            });
            return;
          }

          const matches = findClubsByName(guildClubs, clubNameArg);
          if (!matches.length) {
            await sendFollowup({
              content: `❌ No registered club matching \`${clubNameArg}\` on this server.`,
            });
            return;
          }

          if (matches.length === 1) {
            const pkg = await buildLeaderboardPackage(matches[0].circleId, { guildId, maxAgeMs: commandCircleMaxAgeMs(guildId) });
            const { content: _unused, ...payload } = leaderboardMessagePayload(pkg);
            await sendFollowup({ ...payload, textFallback: pkg.embed });
            return;
          }

          const datasets = await buildClubDatasets(matches.map((c) => c.circleId), { maxAgeMs: commandCircleMaxAgeMs(guildId) });
          const circleDataById = new Map(datasets.map((d) => [String(d.circleId), d]));
          await sendFollowup({
            content: `Multiple clubs match \`${clubNameArg}\`. Choose one:`,
            components: [buildLeaderboardSelectRow(matches, circleDataById, userId)],
          });
          return;
        }

        const link = getUserLink(userId);
        if (!link?.circleId) {
          await sendFollowup({
            content:
              'You have not linked a trainer yet. Use `/register`, or specify a club with `/club leaderboard clubname:...`.',
          });
          return;
        }

        const pkg = await buildLeaderboardPackage(link.circleId, { guildId, maxAgeMs: commandCircleMaxAgeMs(guildId) });
        const { content: _unused, ...payload } = leaderboardMessagePayload(pkg);
        await sendFollowup({ ...payload, textFallback: pkg.embed });
      } catch (err) {
        console.error('leaderboard failed:', err);
        await sendFollowup({ content: `❌ Failed: ${err.message}` });
      }
    },
  };
}

function describeRefreshSchedule(guildId, circleId, circleData) {
  const top100 = isTop100Circle(circleData?.circle);
  if (!top100) {
    const rank = circleData?.circle?.live_rank ?? circleData?.circle?.monthly_rank;
    if (typeof rank === 'number' && rank >= 101 && rank <= 10000) {
      const minute = String(hourlyRefreshMinute(String(circleId))).padStart(2, '0');
      return `every hour at **:${minute} UTC** (for ranks #101-#10000)`;
    }
    return 'hourly when **uma.moe** publishes new fan data';
  }
  return isPremiumGuild(guildId)
    ? 'every **5 minutes** (premium server)'
    : 'every **30 minutes** (premium servers get 5 minutes, see `/premium`)';
}

export async function handleSetLeaderboardChannel(req) {
  const guildId = req.body.guild_id;
  const channelId = req.body.channel_id;
  if (!guildId) return guildRequiredResponse();
  if (!(await isTazunaAdmin(guildId, req.body.member))) {
    return ephemeral(tazunaAdminDenied('use `/club setleaderboardchannel`'));
  }

  const clubNameArg = String(getOptionValue(req, 'clubname') ?? '').trim();
  if (!clubNameArg) return ephemeral('❌ Please provide a club name.');

  const resolved = resolveGuildClubFromName(guildId, clubNameArg);
  if (resolved.error) return ephemeral(resolved.error);

  const { circleId } = resolved;

  return {
    deferred: true,
    ephemeral: true,
    run: async (sendFollowup) => {
      try {
        const pkg = await buildLeaderboardPackage(circleId, { guildId });
        const message = await sendChannelMessage(channelId, leaderboardMessagePayload(pkg));

        upsertLeaderboardChannel({
          guildId,
          circleId,
          channelId,
          messageId: message.id,
          circleLastUpdated: pkg.data?.circle?.last_updated ?? null,
          embedHash: hashLeaderboardContent(pkg.embed, { image: Boolean(pkg.image) }),
        });

        const schedule = describeRefreshSchedule(guildId, circleId, pkg.data);
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content:
            `✅ Leaderboard posted in <#${channelId}> for **${pkg.data.circle?.name ?? circleId}**. ` +
            `It will auto-update ${schedule}.`,
        });
      } catch (err) {
        console.error('setleaderboardchannel failed:', err);
        await sendFollowup({
          flags: InteractionResponseFlags.EPHEMERAL,
          content: `❌ Failed to set leaderboard channel: ${err.message}`,
        });
      }
    },
  };
}

export async function handleClubSettings(req) {
  return handleClubSettingsCommand(req);
}

export async function handleSetPremium(req) {
  const guildId = req.body.guild_id;
  const userId = req.body.member?.user?.id || req.body.user?.id;
  if (!guildId) return guildRequiredResponse();
  if (!isBotOwner(userId)) {
    return ephemeral('❌ Only the bot owner can use `/club setpremium`.');
  }

  const enabled = getBooleanOption(req, 'enabled');
  if (typeof enabled !== 'boolean') {
    return ephemeral('❌ Please choose whether premium is enabled or disabled.');
  }

  setGuildPremium(guildId, enabled);
  if (enabled) {
    try {
      await saveSite(guildId, {});
    } catch (err) {
      console.warn('Failed to create dashboard site record:', err.message);
    }
  }
  const dash = dashboardPublicUrl(guildId);
  const dashLine = dash ? `\nClub dashboard: ${dash}` : '';
  return ephemeral(
    enabled
      ? `✅ This server now has **premium**: image leaderboards (5-minute refresh for top-100), the monthly club report, mine alarms, signups and the club dashboard.${dashLine}`
      : '✅ Premium removed. Top-100 clubs on this server will update every 30 minutes. The web dashboard is disabled.',
  );
}

export async function handleClubDashboard(req) {
  const guildId = req.body.guild_id;
  if (!guildId) return guildRequiredResponse();
  if (!(await isTazunaAdmin(guildId, req.body.member, { allowBotOwner: true, userId: req.body.member?.user?.id }))) {
    return ephemeral(tazunaAdminDenied('view the club dashboard link'));
  }
  if (!isPremiumGuild(guildId)) {
    return premiumUpsell('The club dashboard');
  }
  const url = dashboardPublicUrl(guildId);
  if (!url) {
    return ephemeral('Set `DASHBOARD_PUBLIC_URL` on the bot host (e.g. https://dash.example.com), then restart.');
  }
  return ephemeral(`Premium club dashboard for this server:\n${url}\nStaff: ${url}/staff`);
}

function resolveClubSubcommand(req) {
  if (req.body.data.name !== 'club') return req.body.data.name;
  return req.body.data.options?.find((opt) => opt.type === 1)?.name ?? null;
}

export function dispatchClubCommand(name, req) {
  const subcommand = name === 'club' ? resolveClubSubcommand(req) : name;

  switch (subcommand) {
    case 'registerclub':
      return handleRegisterClub(req);
    case 'unregisterclub':
      return handleUnregisterClub(req);
    case 'register':
      return handleRegister(req);
    case 'registerforced':
      return handleRegisterForced(req);
    case 'profile':
      return handleProfile(req);
    case 'leaderboard':
      return handleLeaderboard(req);
    case 'setleaderboardchannel':
      return handleSetLeaderboardChannel(req);
    case 'settings':
      return handleClubSettings(req);
    case 'setpremium':
      return handleSetPremium(req);
    case 'dashboard':
      return handleClubDashboard(req);
    default:
      return null;
  }
}

export function isClubCommand(name) {
  return name === 'club' || name === 'register' || name === 'profile';
}
