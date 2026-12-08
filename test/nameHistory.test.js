// Old in-game names are kept on the member directory and shown on the staff trainer profile.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const GUILD = '700000000000000011';
const CLUB = '333444555';

let t;
let store;
before(async () => {
  t = await startTestServer();
  store = await import('../scripts/dashboardStore.js');
});
after(async () => { await t.close(); });

describe('withNameHistory', () => {
  test('a first sighting has no past names', () => {
    assert.deepEqual(store.withNameHistory(null, 'Alpha', '2026-12-01'), {
      ign: 'Alpha', nameSince: '2026-12-01', pastNames: [],
    });
  });

  test('a rename keeps the old name with the days it was seen', () => {
    const row = { ign: 'Alpha', firstSeenOn: '2026-11-01', lastSeenOn: '2026-12-03' };
    assert.deepEqual(store.withNameHistory(row, 'Bravo', '2026-12-04'), {
      ign: 'Bravo',
      nameSince: '2026-12-04',
      pastNames: [{ ign: 'Alpha', from: '2026-11-01', until: '2026-12-03' }],
    });
  });

  test('newest past name comes first', () => {
    const row = {
      ign: 'Bravo', nameSince: '2026-12-04', firstSeenOn: '2026-11-01', lastSeenOn: '2026-12-10',
      pastNames: [{ ign: 'Alpha', from: '2026-11-01', until: '2026-12-03' }],
    };
    const next = store.withNameHistory(row, 'Charlie', '2026-12-11');
    assert.deepEqual(next.pastNames.map((p) => p.ign), ['Bravo', 'Alpha']);
    assert.equal(next.pastNames[0].from, '2026-12-04');
  });

  test('an unknown or blank name never replaces a real one', () => {
    const row = { ign: 'Alpha', firstSeenOn: '2026-11-01', lastSeenOn: '2026-12-03' };
    for (const blank of ['Unknown', '', '   ', null]) {
      const next = store.withNameHistory(row, blank, '2026-12-04');
      assert.equal(next.ign, 'Alpha');
      assert.deepEqual(next.pastNames, []);
    }
  });

  test('a same-day flip back (one source lagging) is undone, not recorded', () => {
    const renamed = store.withNameHistory(
      { ign: 'Alpha', firstSeenOn: '2026-11-01', lastSeenOn: '2026-12-03' }, 'Bravo', '2026-12-04');
    const back = store.withNameHistory({ ...renamed, firstSeenOn: '2026-11-01' }, 'Alpha', '2026-12-04');
    assert.deepEqual(back, { ign: 'Alpha', nameSince: '2026-11-01', pastNames: [] });
  });
});

describe('member directory', () => {
  test('roster loads record a rename and the directory lists it', async () => {
    await store.recordManagedRoster(GUILD, CLUB, [{ umaId: '900001', ign: 'OldName' }]);
    await store.recordManagedRoster(GUILD, CLUB, [{ umaId: '900001', ign: 'NewName' }]);
    const row = store.listMemberDirectory(GUILD).find((r) => r.umaId === '900001');
    assert.equal(row.ign, 'NewName');
    assert.deepEqual(row.pastNames.map((p) => p.ign), ['OldName']);
  });

  test('a former member renamed on uma.moe is caught from their profile', async () => {
    await store.recordManagedRoster(GUILD, CLUB, [{ umaId: '900002', ign: 'Leaver' }]);
    await store.recordManagedRoster(GUILD, CLUB, [{ umaId: '900001', ign: 'NewName' }]);
    const past = await store.recordTrainerName(GUILD, '900002', 'Leaver Renamed');
    assert.deepEqual(past.map((p) => p.ign), ['Leaver']);
    const row = store.listMemberDirectory(GUILD).find((r) => r.umaId === '900002');
    assert.equal(row.ign, 'Leaver Renamed');
    assert.equal(row.status, 'former');
  });

  test('a current member is only renamed by roster loads, not from a profile', async () => {
    await store.recordTrainerName(GUILD, '900001', 'Profile Name');
    const row = store.listMemberDirectory(GUILD).find((r) => r.umaId === '900001');
    assert.equal(row.ign, 'NewName');
    assert.deepEqual(row.pastNames.map((p) => p.ign), ['OldName']);
  });

  test('a trainer the directory never saw is not added from a profile', async () => {
    assert.deepEqual(await store.recordTrainerName(GUILD, '900099', 'Stranger'), []);
    assert.equal(store.listMemberDirectory(GUILD).some((r) => r.umaId === '900099'), false);
  });
});
