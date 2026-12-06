import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let t;
let medals;
before(async () => {
  t = await startTestServer();
  medals = await import('../scripts/clubMedals.js');
});
after(async () => { await t.close(); });

// December 6th: November is the newest finished club month.
const DEC_6 = new Date('2026-12-06T12:00:00Z');

// uma.moe month view of a club: daily_fans are cumulative totals per day.
const member = (id, name, start, gain, extra = {}) => ({
  viewer_id: Number(id), trainer_name: name, year: 2026, month: 11,
  daily_fans: [start, start + Math.round(gain / 2), start + gain, 0], ...extra,
});

describe('tenure badges', () => {
  test('3, 6 and 9 months, then every year', () => {
    assert.deepEqual(medals.tenureBadges(0).earned, []);
    assert.equal(medals.tenureBadges(0).next.short, '3M');
    assert.equal(medals.tenureBadges(2).next.monthsToGo, 1);
    assert.deepEqual(medals.tenureBadges(7).earned.map((b) => b.short), ['3M', '6M']);
    assert.deepEqual(medals.tenureBadges(13).earned.map((b) => b.short), ['3M', '6M', '9M', '1Y']);
    assert.equal(medals.tenureBadges(13).next.label, '2 years');
    assert.equal(medals.tenureBadges(13).next.monthsToGo, 11);
    assert.deepEqual(medals.tenureBadges(37).earned.map((b) => b.short), ['3M', '6M', '9M', '1Y', '2Y', '3Y']);
    assert.equal(medals.tenureBadges(37).next.short, '4Y');
    assert.equal(medals.tenureBadges(12).earned.at(-1).label, '1 year');
  });
});

describe('club medals', () => {
  test('top three by fans gained that month, no medal without a gain', () => {
    const top = medals.topThreeForMonth({
      members: [
        member('1', 'Ann', 1000, 50),
        member('2', 'Bea', 5000, 300),
        member('3', 'Cy', 2000, 0),
        member('4', 'Dee', 3000, 120),
        member('5', 'Eve', 100, 90),
        member('6', 'Old', 100, 9999, { month: 10 }),
      ],
    }, 2026, 11);
    assert.deepEqual(top.map((row) => [row.viewerId, row.place, row.fans]), [['2', 1, 300], ['4', 2, 120], ['5', 3, 90]]);
  });

  test('a profile fetches the months its stints need once, and reports medals newest first', async () => {
    const calls = [];
    const fetchJson = async (url) => {
      calls.push(url);
      const month = Number(new URL(url).searchParams.get('month'));
      const me = month === 10 ? 500 : 50; // gold in October, bronze in November
      return {
        circle: { name: 'Dirt Bunny' },
        members: [member('9', 'Me', 0, me, { month }), member('2', 'B', 0, 300, { month }), member('3', 'C', 0, 100, { month })],
      };
    };
    const summary = {
      networkMonths: 3,
      stints: [{ circleId: '777', circleName: 'Dirt Bunny', startYear: 2026, startMonth: 10, endYear: 2026, endMonth: 12, monthCount: 3 }],
    };
    const badges = await medals.buildTrainerBadges('9', summary, { now: DEC_6, fetchJson });
    // December is still running, so only October and November are asked for.
    assert.equal(calls.length, 2);
    assert.ok(calls.every((url) => url.includes('circle_id=777') && url.includes('year=2026')));
    assert.deepEqual(badges.medals.map((m) => [m.month, m.medal]), [[11, 'Bronze'], [10, 'Gold']]);
    assert.equal(badges.medalsPending, false);
    assert.deepEqual(badges.tenure.map((b) => b.short), ['3M']);

    // Stored: a second profile load asks uma.moe for nothing.
    const again = await medals.buildTrainerBadges('9', summary, { now: DEC_6, fetchJson });
    assert.equal(calls.length, 2);
    assert.equal(again.medals.length, 2);
  });

  test('the background fill stops at the month a club had no members', async () => {
    const calls = [];
    const fetchJson = async (url) => {
      calls.push(url);
      const month = Number(new URL(url).searchParams.get('month'));
      const year = Number(new URL(url).searchParams.get('year'));
      if (year < 2026 || month < 9) return { circle: { name: 'New Club' }, members: [] };
      return { circle: { name: 'New Club' }, members: [member('1', 'A', 0, 10, { year, month })] };
    };
    await medals.warmClubMedals('g1', [{ id: '888' }], { now: DEC_6, fetchJson, spacingMs: 0 });
    // November, October, September have members; August is empty, and nothing older is asked for.
    assert.deepEqual(calls.map((url) => new URL(url).searchParams.get('month')), ['11', '10', '9', '8']);
    assert.equal(medals.getClubMonth('888', 2026, 9)[0].place, 1);
    calls.length = 0;
    await medals.warmClubMedals('g1', [{ id: '888' }], { now: DEC_6, fetchJson, spacingMs: 0 });
    assert.equal(calls.length, 0);
  });

  test('a rate limit stops the fill without saving the month', async () => {
    let n = 0;
    const fetchJson = async () => {
      n += 1;
      const error = new Error('rate limited');
      error.rateLimited = true;
      throw error;
    };
    await medals.warmClubMedals('g2', [{ id: '999' }], { now: DEC_6, fetchJson, spacingMs: 0 });
    assert.equal(n, 1);
    assert.equal(medals.getClubMonth('999', 2026, 11), undefined);
  });

  test('uma.moe being down stops the fill after three failures in a row', async () => {
    let n = 0;
    const fetchJson = async () => { n += 1; throw new Error('uma.moe returned 503'); };
    await medals.warmClubMedals('g3', [{ id: '555' }], { now: DEC_6, fetchJson, spacingMs: 0 });
    assert.equal(n, 3);
  });
});
