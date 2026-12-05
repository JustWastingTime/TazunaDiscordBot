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
  test('better club ranks pay a bigger base', () => {
    assert.equal(payouts.payoutBaseForRank(1), 600);
    assert.equal(payouts.payoutBaseForRank(10), 600);
    assert.equal(payouts.payoutBaseForRank(11), 450);
    assert.equal(payouts.payoutBaseForRank(100), 350);
    assert.equal(payouts.payoutBaseForRank(420), 250);
    assert.equal(payouts.payoutBaseForRank(1000), 175);
    assert.equal(payouts.payoutBaseForRank(5000), 100);
    assert.equal(payouts.payoutBaseForRank(null), 100);
  });

  test('members are paid by how they did against the club target, capped at 1.5x', () => {
    const r = payouts.computeClubPayout({
      ...club([m('1', 'Hit', 30e6), m('2', 'Half', 15e6), m('3', 'Double', 60e6), m('4', 'Idle', 0)], { rank: 42 }),
      now: DEC_1,
    });
    assert.equal(r.base, 450);
    assert.equal(r.basis, 'target');
    assert.equal(r.yardstick, 30e6);
    assert.deepEqual(r.rows.map((x) => [x.name, x.coins]), [['Double', 675], ['Hit', 450], ['Half', 225]]);
  });

  test('a club with no target is measured against its median member', () => {
    const r = payouts.computeClubPayout({
      ...club([m('1', 'A', 10e6), m('2', 'B', 20e6), m('3', 'C', 40e6)], { rank: 2000, dailyTarget: null }),
      now: DEC_1,
    });
    assert.equal(r.basis, 'median');
    assert.deepEqual(r.rows.map((x) => [x.name, x.coins]), [['C', 150], ['B', 100], ['A', 50]]);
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
      c1: club([m('v-a', 'A', 30e6), m('v-b', 'B', 60e6), m('v-hop', 'Hopper', 30e6), m('v-nolink', 'NoLink', 30e6)], { rank: 5 }),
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
    };

    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2026-12-01T10:00:00Z'), deps), { paid: 0 });
    assert.equal(coins('u-a'), start.a);

    assert.deepEqual(await payouts.runClubPayoutTick(DEC_1, deps), { paid: 2 });
    assert.deepEqual(loads, ['c1', 'c3']);
    assert.equal(coins('u-a') - start.a, 600);
    assert.equal(coins('u-b') - start.b, 900);
    assert.equal(coins('u-hop') - start.hopper, 600);
    assert.equal(coins('u-free'), start.free);

    const c1 = payouts.getClubPayout('c1', '2026-11');
    assert.equal(c1.total, 2100);
    assert.equal(c1.unlinked, 1);
    const c3 = payouts.getClubPayout('c3', '2026-11');
    assert.equal(c3.paid.length, 0);
    assert.equal(c3.alreadyPaidElsewhere, 1);

    // Later ticks in the window change nothing.
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2026-12-01T12:00:00Z'), deps), { paid: 0 });
    assert.equal(coins('u-b') - start.b, 900);

    const line = payouts.payoutLineFor('c1', '2026-11');
    assert.match(line, /2,100 GambaCoins to 3 members/);
    assert.match(line, /rank #5/);
    assert.match(line, /B \+900/);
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
    };
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2027-01-01T11:00:00Z'), deps), { paid: 0 });
    fail = false;
    assert.deepEqual(await payouts.runClubPayoutTick(new Date('2027-01-01T11:05:00Z'), deps), { paid: 1 });
    assert.equal(coins('u-late') - start, 250);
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
        await payouts.payClub('c-rep', '2027-01', club([m('v-rep', 'Rep', 31e6)], { rank: 1 }), new Date('2027-02-01T11:00:00Z'));
      },
      payoutLine: payouts.payoutLineFor,
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /January 2027 report/);
    assert.match(sent[0].content, /Club payout:\*\* 600 GambaCoins to 1 member /);
  });
});
