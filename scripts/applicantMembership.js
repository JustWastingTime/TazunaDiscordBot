// Applicants who are already in the club they applied to drop out of every applicant list
// (public overview, staff Applicants tab, the Discord application roster). Membership comes from
// the member directory, which every uma.moe roster load updates (recordManagedRoster). This is a
// read-time filter: the stored application is kept, so a roster that briefly misses someone
// never deletes staff notes, and the application shows again if they leave before joining for good.
import { getGuildClubs } from './clubDatabase.js';
import { listMemberDirectory } from './dashboardStore.js';

/**
 * Circle ids an application is for: its targetClubId plus every club named in `club`
 * ("A, B" from the web form, one name from Discord). "Any" means every club in the guild.
 */
export function applicationTargetClubIds(app, clubs) {
  const ids = new Set();
  if (app?.targetClubId) ids.add(String(app.targetClubId));
  const names = String(app?.club || '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
  for (const name of names) {
    if (name === 'any') {
      for (const club of clubs) ids.add(String(club.circleId));
      continue;
    }
    for (const club of clubs) {
      if (String(club.name || '').trim().toLowerCase() === name) {
        ids.add(String(club.circleId));
      }
    }
  }
  return ids;
}

/**
 * The club each trainer is in right now. The member directory wins; a trainer it has never seen
 * falls back to the club their uma.moe profile showed when they applied.
 */
export function currentClubOf(app, directoryByUmaId) {
  const umaId = String(app?.gameId ?? '');
  if (directoryByUmaId.has(umaId)) return directoryByUmaId.get(umaId);
  return app?.currentClubId != null ? String(app.currentClubId) : null;
}

export function isInTargetClub(app, clubs, directoryByUmaId) {
  const current = currentClubOf(app, directoryByUmaId);
  return Boolean(current) && applicationTargetClubIds(app, clubs).has(current);
}

function guildContext(guildId) {
  const clubs = getGuildClubs(guildId).map((club) => ({
    circleId: String(club.circleId),
    name: String(club.circleName || club.circleId),
  }));
  const directoryByUmaId = new Map(
    listMemberDirectory(guildId).map((row) => [String(row.umaId), row.currentCircleId ? String(row.currentCircleId) : null]),
  );
  return { clubs, directoryByUmaId };
}

/** Drops applications whose trainer is already in a club they applied to. */
export function withoutCurrentMembers(guildId, apps) {
  if (!apps.length) return apps;
  const { clubs, directoryByUmaId } = guildContext(guildId);
  return apps.filter((app) => !isInTargetClub(app, clubs, directoryByUmaId));
}

/** True when the member directory has this trainer in that club right now. */
export function isCurrentMemberOf(guildId, umaId, circleId) {
  const row = listMemberDirectory(guildId).find((item) => String(item.umaId) === String(umaId));
  return Boolean(row?.currentCircleId) && String(row.currentCircleId) === String(circleId);
}
