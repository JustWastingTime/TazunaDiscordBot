// /profile as two pages with buttons:
//   📈 Fans       total, monthly and daily average fans (with club ranks) and the fan chart
//   🎉 Fun stuff  oshi, GambaCoins, gamba win rate, quiz accuracy, open tickets, last results, badges
//
// Both pages are built when the profile is first shown and kept for a while, so flipping between
// them asks uma.moe for nothing. The badge patches are a PNG sent with the Fun stuff page only.
import crypto from 'crypto';
import cache from './githubCache.js';
import { buildProfileEmbedForViewerId, buildProfileFunEmbed, commandCircleMaxAgeMs } from './clubService.js';
import { getUserLinkByViewerId } from './clubDatabase.js';
import { buildProfileBadgesFull } from './clubTenure.js';
import { withTourneyBadges } from './tourneys.js';
import { BADGE_IMAGE_NAME, badgeCaption, renderBadgeImage } from './badgeImage.js';
import { getOshi, oshiThumbnail } from './oshi.js';

export const PROFILE_PAGES = ['fans', 'fun'];
const PAGE_LABELS = { fans: '📈 Fans', fun: '🎉 Fun stuff' };

const KEEP_MS = 30 * 60 * 1000;
const MAX_KEPT = 300;
const kept = new Map();

function keep(entry) {
  const key = crypto.randomBytes(5).toString('hex');
  kept.set(key, { ...entry, at: Date.now() });
  const cutoff = Date.now() - KEEP_MS;
  for (const [k, v] of kept) {
    if (kept.size <= MAX_KEPT && v.at >= cutoff) break;
    kept.delete(k);
  }
  return key;
}

/** Page buttons. custom_id: profile_page:<page>:<owner>:<viewerId>:<key> (well under 100 chars). */
export function profilePageButtons(active, { ownerUserId, viewerId, key }) {
  return {
    type: 1,
    components: PROFILE_PAGES.map((page) => ({
      type: 2,
      style: page === active ? 1 : 2,
      label: PAGE_LABELS[page],
      custom_id: `profile_page:${page}:${ownerUserId || ''}:${viewerId}:${key}`,
      disabled: page === active,
    })),
  };
}

export function parseProfilePageButton(customId) {
  const match = /^profile_page:(fans|fun):(\d*):(\d+):([0-9a-f]+)$/.exec(String(customId || ''));
  if (!match) return null;
  const [, page, ownerUserId, viewerId, key] = match;
  return { page, ownerUserId: ownerUserId || null, viewerId, key };
}

/** What both pages need. Page 1 (`fans`) is ready; Fun stuff is built when first opened. */
function profileEntry({ fans, member, festa, viewerId, guildId, monthly = null, currentCircleId = null }) {
  return { fans, member, festa, viewerId: String(viewerId), guildId, monthly, currentCircleId, fun: null };
}

/**
 * The Fun stuff page. Badge medals need the trainer's club months, which are fetched here if
 * missing (a few seconds at most); the page is kept only once nothing is still being checked.
 */
export async function buildFunPage(entry, options = {}) {
  const link = getUserLinkByViewerId(entry.viewerId);
  const oshi = link?.discordUserId ? getOshi(link.discordUserId) : null;
  let badges = null;
  let file = null;
  try {
    badges = await buildProfileBadgesFull(entry.guildId, entry.viewerId, {
      monthly: entry.monthly,
      currentCircleId: entry.currentCircleId,
      ...options,
    }).catch((err) => {
      console.warn('[badges] profile badges failed:', err.message);
      return null;
    });
    // Tourney badges count everywhere, also outside a server with registered clubs.
    badges = withTourneyBadges(badges, { umaId: entry.viewerId, discordId: link?.discordUserId || null });
    const png = badges ? renderBadgeImage(badges) : null;
    if (png) file = { filename: BADGE_IMAGE_NAME, buffer: png, mime: 'image/png' };
  } catch (err) {
    console.warn('[badges] profile badges failed:', err.message);
  }
  const pendingNote = badges?.medalsPending ? '\n-# Still checking older months for medals. Open this page again in a minute.' : '';
  // With the patch image the medal counts are on the patches; the text version lists them.
  const embed = (withImage) => buildProfileFunEmbed({
    member: entry.member,
    festa: entry.festa,
    oshi,
    oshiThumbnail: oshi ? oshiThumbnail(oshi, cache.characters || []) : null,
    badges: file
      ? {
          caption: badgeCaption(badges, { medals: !withImage }) + pendingNote,
          imageUrl: withImage ? `attachment://${BADGE_IMAGE_NAME}` : null,
        }
      : null,
  });
  return { embed: embed(true), text: file ? embed(false) : null, file, pending: Boolean(badges?.medalsPending) };
}

/** The message for one page. The Fun stuff page carries the badge image when there is one. */
export function profilePagePayload(entry, page, { ownerUserId, viewerId, key }) {
  const components = [profilePageButtons(page, { ownerUserId, viewerId, key })];
  if (page === 'fun' && entry.fun) {
    const { embed, text, file } = entry.fun;
    if (file) {
      return {
        embeds: [embed],
        components,
        files: [file],
        attachments: [{ id: 0, filename: file.filename }],
        // If images can't be posted here, the text version still lists the badges.
        textFallback: text,
      };
    }
    return { embeds: [embed], components, attachments: [] };
  }
  return { embeds: [entry.fans], components, attachments: [] };
}

/**
 * A /profile reply: the Fans page with the page buttons. Keeps what the Fun stuff page needs.
 * @param {object} result buildProfileEmbedForViewerId's result (or the same fields)
 */
export function profileReply(result, { guildId, ownerUserId }) {
  const entry = profileEntry({
    fans: result.embed,
    member: result.member,
    festa: result.festa,
    viewerId: result.viewerId,
    guildId,
    monthly: result.monthly,
    currentCircleId: result.currentCircleId ?? result.resolvedCircle?.circleId ?? null,
  });
  const key = keep(entry);
  return { payload: profilePagePayload(entry, 'fans', { ownerUserId, viewerId: entry.viewerId, key }) };
}

/**
 * A page button press. Uses the kept profile, or rebuilds it from uma.moe if the bot restarted or
 * it expired, and builds the Fun stuff page the first time it is opened.
 */
export async function profilePageResponse(action, { guildId }, options = {}) {
  let entry = kept.get(action.key);
  if (!entry || Date.now() - entry.at > KEEP_MS) {
    const result = await buildProfileEmbedForViewerId(action.viewerId, {
      maxAgeMs: commandCircleMaxAgeMs(guildId),
    });
    entry = {
      ...profileEntry({
        fans: result.embed,
        member: result.member,
        festa: result.festa,
        viewerId: action.viewerId,
        guildId,
        monthly: result.monthly,
        currentCircleId: result.currentCircleId ?? result.resolvedCircle?.circleId ?? null,
      }),
      at: Date.now(),
    };
    kept.set(action.key, entry);
  }
  if (action.page === 'fun' && (!entry.fun || entry.fun.pending)) {
    entry.fun = await buildFunPage(entry, options);
  }
  return profilePagePayload(entry, action.page, action);
}
