// Applicants who are already in the club they applied to drop out of the applicant lists.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, sessionCookie, startTestServer } from './helpers.js';

const GUILD = '700000000000000007';
const CLUB_A = '111111111';
const CLUB_B = '222222222';
const owner = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }) };

let t;
let membership;
before(async () => {
  t = await startTestServer();
  membership = await import('../scripts/applicantMembership.js');
});
after(async () => { await t.close(); });

describe('isInTargetClub', () => {
  const clubs = [{ circleId: CLUB_A, name: 'Alpha' }, { circleId: CLUB_B, name: 'Bravo' }];
  const dir = (entries) => new Map(entries);

  test('is true once the trainer is in the club they applied to', () => {
    const app = { gameId: '1', targetClubId: CLUB_A, club: 'Alpha' };
    assert.equal(membership.isInTargetClub(app, clubs, dir([['1', CLUB_A]])), true);
  });

  test('is false for a member of another club applying to transfer', () => {
    const app = { gameId: '1', targetClubId: CLUB_A, club: 'Alpha' };
    assert.equal(membership.isInTargetClub(app, clubs, dir([['1', CLUB_B]])), false);
  });

  test('counts every club named on a multi-club application', () => {
    const app = { gameId: '1', targetClubId: CLUB_A, club: 'Alpha, Bravo' };
    assert.equal(membership.isInTargetClub(app, clubs, dir([['1', CLUB_B]])), true);
  });

  test('"Any" matches every club in the guild (Discord applications)', () => {
    const app = { gameId: '1', club: 'Any' };
    assert.equal(membership.isInTargetClub(app, clubs, dir([['1', CLUB_B]])), true);
  });

  test('a trainer who left the club is an applicant again', () => {
    const app = { gameId: '1', targetClubId: CLUB_A, club: 'Alpha', currentClubId: CLUB_A };
    assert.equal(membership.isInTargetClub(app, clubs, dir([['1', null]])), false);
  });

  test('falls back to the club on their profile when the directory has never seen them', () => {
    const app = { gameId: '1', targetClubId: CLUB_A, club: 'Alpha', currentClubId: CLUB_A };
    assert.equal(membership.isInTargetClub(app, clubs, dir([])), true);
    assert.equal(membership.isInTargetClub({ ...app, currentClubId: null }, clubs, dir([])), false);
  });
});

describe('applicant lists', () => {
  before(async () => {
    const res = await t.request(`/api/admin/premium/${GUILD}`, {
      method: 'PUT',
      headers: { ...owner, 'content-type': 'application/json', 'x-tazuna-admin': '1' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(res.status, 200);
    const { registerGuildClub } = await import('../scripts/clubDatabase.js');
    const { recordManagedRoster } = await import('../scripts/dashboardStore.js');
    const { createApplication } = await import('../scripts/applicationStorage.js');
    registerGuildClub(GUILD, CLUB_A, 'Alpha');
    registerGuildClub(GUILD, CLUB_B, 'Bravo');
    // 900000001 joined Alpha; 900000002 is in Bravo and wants Alpha; 900000003 is outside.
    await recordManagedRoster(GUILD, CLUB_A, [{ umaId: '900000001', ign: 'Joined' }]);
    await recordManagedRoster(GUILD, CLUB_B, [{ umaId: '900000002', ign: 'Transfer' }]);
    const base = { guildId: GUILD, club: 'Alpha', targetClubId: CLUB_A };
    createApplication({ ...base, id: 'app_joined', ign: 'Joined', gameId: '900000001' });
    createApplication({ ...base, id: 'app_transfer', ign: 'Transfer', gameId: '900000002' });
    createApplication({ ...base, id: 'app_outside', ign: 'Outside', gameId: '900000003' });
  });

  test('staff Applicants tab leaves out trainers already in the club', async () => {
    const res = await t.request(`/api/applicants?guild=${GUILD}`, { headers: owner });
    assert.equal(res.status, 200);
    const ids = (await res.json()).applicants.map((row) => row.umaId).sort();
    assert.deepEqual(ids, ['900000002', '900000003']);
  });

  test('public overview leaves them out too', async () => {
    const res = await t.request(`/api/public/dashboard?guild=${GUILD}`);
    assert.equal(res.status, 200);
    const ids = (await res.json()).applicants.map((row) => row.umaId).sort();
    assert.deepEqual(ids, ['900000002', '900000003']);
  });

  test('staff cannot add a current member as an applicant to their own club', async () => {
    const res = await t.request(`/api/applicants?guild=${GUILD}`, {
      method: 'POST',
      headers: { ...owner, 'content-type': 'application/json' },
      body: JSON.stringify({ umaId: '900000001', targetClubId: CLUB_A }),
    });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /already a member of Alpha/);
  });
});
