// Posting and refreshing a club's auto-updating leaderboard message outside the cron
// (after a settings change, or when the dashboard moves the board to another channel).
import {
  getAllLeaderboardChannels,
  updateLeaderboardChannelState,
  upsertLeaderboardChannel,
} from './clubDatabase.js';
import { buildLeaderboardPackage, leaderboardMessagePayload } from './clubService.js';
import { hashLeaderboardContent } from './clubLeaderboardCron.js';
import { deleteChannelMessage, editChannelMessage, sendChannelMessage } from './quizDiscord.js';

export function findLeaderboardBoard(guildId, circleId) {
  return getAllLeaderboardChannels().find(
    (item) => String(item.guildId) === String(guildId) && String(item.circleId) === String(circleId),
  ) ?? null;
}

/**
 * Redraw the club's board now so a settings change shows without waiting for the cron.
 * Pass `priority: 'cron'` when nobody is waiting on the result (dashboard saves), so the redraw
 * queues behind slash commands instead of next to them.
 */
export async function refreshAutoLeaderboard(guildId, circleId, { priority } = {}) {
  const entry = findLeaderboardBoard(guildId, circleId);
  if (!entry) return;

  try {
    const pkg = await buildLeaderboardPackage(circleId, { guildId, priority });
    await editChannelMessage(entry.channelId, entry.messageId, leaderboardMessagePayload(pkg));
    updateLeaderboardChannelState(guildId, circleId, {
      lastUpdatedAt: Date.now(),
      lastEmbedHash: hashLeaderboardContent(pkg.embed, { image: Boolean(pkg.image) }),
      lastCircleUpdatedAt: pkg.data?.circle?.last_updated ?? null,
    });
  } catch (err) {
    console.warn(
      `Could not refresh leaderboard after settings change for ${guildId}/${circleId}:`,
      err.message,
    );
  }
}

/**
 * Post the club's auto-updating board in `channelId`. If the board was in another channel,
 * the old message is deleted so only one copy keeps updating.
 */
export async function postLeaderboardToChannel(guildId, circleId, channelId) {
  const previous = findLeaderboardBoard(guildId, circleId);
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
  if (previous && previous.messageId && String(previous.messageId) !== String(message.id)) {
    await deleteChannelMessage(previous.channelId, previous.messageId);
  }
  return { channelId: String(channelId), messageId: String(message.id), clubName: pkg.data?.circle?.name ?? null };
}
