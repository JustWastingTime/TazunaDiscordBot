import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let t;
let payouts;
let db;
let report;
before(async () => {
  t = await startTestServer();
  payouts = await import('../scripts/clubPayouts.js');
  db = await import('../scripts/clubDatabase.js');
  report = await import('../scripts/monthlyReport.js');
});
after(async () => { await t.close(); });

// Inside the December 1st tally window; November has 30 days.
const DEC_1 = new Date('2026-12-01T11:05:00Z');
const m = (id, name, fans) => ({ viewer_id: id, trainer_name: name, fans });
// uma.moe rank thresholds, normalized (made-up ranges).
const TIERS = [
  ['SS', 1, 10], ['S+', 11, 50], ['S', 51, 100], ['A+', 101, 300], ['A', 301, 500], ['B+', 501, 1000],
  ['B', 1001, 2000], ['C+', 2001, 3000], ['C', 3001, 4000], ['D+', 4001, 5000], ['D', 5001, 8000],
].map(([tier, rankingFrom, rankingTo]) => ({ tier, rankingFrom, rankingTo }));
const club = (members, { rank = 42, dailyTarget = 1_000_000, name = 'Liberation' } = {}) => ({
  circle: { name, live_rank: rank },
  members,
  stats: (x) => ({ monthlyGain: x.fans, dailyFans: [] }),
  dailyTarget, // 30M for November
});

function wallet(discordUserId, viewerId) {
  db.upsertUserLink({ discordUserId, viewerId, trainerName: `T${viewerId}`, circleId: 'x', circleName: 'x' });
  return db.getUserLink(discordUserId).gambaCoins;
}
const coins = (discordUserId) => db.getUserLink(discordUserId).gambaCoins;

describe('club payout formula', () => {
  test('the base follows the club rank tier, S = 1000', () => {
    assert.equal(payouts.tierForClubRank(5, TIERS), 'SS');
    assert.equal(payouts.tierForClubRank(75, TIERS), 'S');
    assert.equal(payouts.tierForClubRank(9000, TIERS), null);
    assert.equal(payouts.tierForClubRank(null, TIERS), null);
    assert.equal(payouts.payoutBaseForTier('SS'), 1500);
    assert.equal(payouts.payoutBaseForTier('S'), 1000);
    assert.equal(payouts.payoutBaseForTier('A+'), 850);
    assert.equal(payouts.payoutBaseForTier('D'), 150);
    assert.equal(payouts.payoutBaseForTier(null), payouts.UNRANKED_BASE);
    const bases = Object.values(payouts.PAYOUT_TIER_BASES);
    assert.deepEqual([...bases].sort((x, y) => y - x), bases);
  });

  test('target performance (capped at 1.5x) plus +20% for the top 10 and +50% for the top 3', () => {
    // 12 members from 40M down to 29M against a 30M target.
    const members = Array.from({ length: 12 }, (_, i) => m(String(i + 1), `P${i + 1}`, (40 - i) * 1e6));
    members.push(m('99', 'Idle', 0));
    const r = payouts.computeClubPayout({ ...club(members, { rank: 75 }), tiers: TIERS, now: DEC_1 });
    assert.equal(r.tier, 'S');
    assert.equal(r.base, 1000);
    assert.equal(r.basis, 'target');
    const byName = Object.fromEntries(r.rows.map((x) => [x.name, x]));
    assert.equal(byName.P1.coins, 2000); // 40/30 x 1000 x 1.5
    assert.equal(byName.P3.coins, 1900); // 38/30 x 1000 x 1.5
    assert.equal(byName.P4.coins, 1480); // 37/30 x 1000 x 1.2
    assert.equal(byName.P10.coins, 1240); // 31/30 x 1000 x 1.2
    assert.equal(byName.P11.coins, 1000); // on target, no bonus
    assert.equal(byName.P12.coins, 967); // 29/30
    assert.equal(byName.Idle, undefined);
  });

  test('beating the target caps at 1.5x before the placement bonus', () => {
    const r = payouts.computeClubPayout({ ...club([m('1', 'Huge', 300e6)], { rank: 75 }), tiers: TIERS, now: DEC_1 });
    assert.equal(r.rows[0].coins, 2250);
  });

  test('a club with no target is measured against its median member', () => {
    const r = payouts.computeClubPayout({
      ...club([m('1', 'A', 10e6), m('2', 'B', 20e6), m('3', 'C', 40e6)], { rank: 1500, dailyTarget: null }),
      tiers: TIERS,
      now: DEC_1,
    });
    assert.equal(r.tier, 'B');
    assert.equal(r.basis, 'median');
    assert.deepEqual(r.rows.map((x) => [x.name, x.coins]), [['C', 1013], ['B', 675], ['A', 338]]);
  });
});

describe('monthly payout run', () => {
  test('pays premium clubs once, each member once, and never free-only clubs', async () => {
    const start = {
      a: wallet('u-a', 'v-a'),
      b: wallet('u-b', 'v-b'),
      free: wallet('u-free', 'v-free'),
      hopper: wallet('u-hop', 'v-hop'),
    };
    const loads = [];
    const rosters = {
      c1: club([m('v-a', 'A', 45e6), m('v-b', 'B', 60e6), m('v-hop', 'Hopper', 30e6), m('v-nolink', 'NoLink', 20e6)], { rank: 5 }),
      c2: club([m('v-free', 'Free', 30e6)], { rank: 5 }),
      // Hopper shows up in a second premium club's roster too; they must not be paid twice.
      c3: club([m('v-hop', 'Hopper', 30e6)], { rank: 5 }),
    };
    const deps = {
      listGuildClubs: () => [
        { guildId: 'g-p1', clubs: [{ circleId: 'c1' }] },
        { guildId: 'g-p2', clubs: [{ circleId: 'c1' }, { circleId: 'c3' }] },
        { guildId: 'g-free', clubs: [{ circleId: 'c2' }] },
      ],
      isPremium: (id) => id !== 'g-free',
      loadClub: async (guildId, circleId) => { loads.push(circleId); return rosters[circleId]; },
      getTiers: async () => TIERS,
    };

    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2026-12-01T10:00:00Z'), deps), { paid: 0 });
    assert.equal(coins('u-a'), start.a);

    assert.deepEqual(await payouts.runClubPayoutTick(DEC_1, deps), { paid: 2 });
    assert.deepEqual(loads, ['c1', 'c3']);
    // SS base 1500, everyone is in the top 3.
    assert.equal(coins('u-a') - start.a, 3375);
    assert.equal(coins('u-b') - start.b, 3375);
    assert.equal(coins('u-hop') - start.hopper, 2250);
    assert.equal(coins('u-free'), start.free);

    const c1 = payouts.getClubPayout('c1', '2026-11');
    assert.equal(c1.total, 9000);
    assert.equal(c1.tier, 'SS');
    assert.equal(c1.unlinked, 1);
    const c3 = payouts.getClubPayout('c3', '2026-11');
    assert.equal(c3.paid.length, 0);
    assert.equal(c3.alreadyPaidElsewhere, 1);

    // Later ticks in the window change nothing.
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2026-12-01T12:00:00Z'), deps), { paid: 0 });
    assert.equal(coins('u-b') - start.b, 3375);

    const line = payouts.payoutLineFor('c1', '2026-11');
    assert.match(line, /9,000 GambaCoins to 3 members/);
    assert.match(line, /SS rank: 1,500 each/);
    assert.match(line, /Top: B \+3,375, A \+3,375, Hopper \+2,250/);
    assert.match(line, /1 member isn't linked yet/);
    assert.equal(payouts.payoutLineFor('c2', '2026-11'), '');
  });

  test('a club whose data fails to load is paid on a later tick', async () => {
    const start = wallet('u-late', 'v-late');
    let fail = true;
    const deps = {
      listGuildClubs: () => [{ guildId: 'g-late', clubs: [{ circleId: 'c-late' }] }],
      isPremium: () => true,
      loadClub: async () => {
        if (fail) throw new Error('uma.moe down');
        return club([m('v-late', 'Late', 31e6)], { rank: 300 }) // December: 31M target;
      },
      getTiers: async () => TIERS,
    };
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2027-01-01T11:00:00Z'), deps), { paid: 0 });
    fail = false;
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2027-01-01T11:05:00Z'), deps), { paid: 1 });
    assert.equal(coins('u-late') - start, 1275); // A+ 850, top 3
  });

  test('without uma.moe rank thresholds nobody is paid until a later tick', async () => {
    const start = wallet('u-tier', 'v-tier');
    let tiersUp = false;
    const deps = {
      listGuildClubs: () => [{ guildId: 'g-tier', clubs: [{ circleId: 'c-tier' }] }],
      isPremium: () => true,
      loadClub: async () => club([m('v-tier', 'Tier', 28e6)], { rank: 60 }),
      getTiers: async () => { if (!tiersUp) throw new Error('uma.moe down'); return TIERS; },
    };
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2027-03-01T11:00:00Z'), deps), { paid: 0 });
    assert.equal(coins('u-tier'), start);
    tiersUp = true;
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2027-03-01T11:05:00Z'), deps), { paid: 1 });
    assert.equal(coins('u-tier') - start, 1500); // February: 28M target, S base 1000, top 3
  });

  test('the premium monthly report post says what the club was paid', async () => {
    const sent = [];
    await report.runMonthlyReportTick(new Date('2027-02-01T11:00:00Z'), {
      listBoards: () => [{ guildId: 'g-rep', circleId: 'c-rep', channelId: 'ch-rep' }],
      isPremium: () => true,
      loadClub: async () => club([m('v-rep', 'Rep', 31e6)], { rank: 1 }),
      sendMessage: async (channelId, payload) => { sent.push(payload); },
      sleep: async () => {},
      runPayouts: async () => {
        wallet('u-rep', 'v-rep');
        await payouts.payClub('c-rep', '2027-01', { ...club([m('v-rep', 'Rep', 31e6)], { rank: 1 }), tiers: TIERS }, new Date('2027-02-01T11:00:00Z'));
      },
      payoutLine: payouts.payoutLineFor,
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /January 2027 report/);
    assert.match(sent[0].content, /Club payout:\*\* 2,250 GambaCoins to 1 member\. SS rank/);
  });
});
