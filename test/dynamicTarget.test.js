import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let t;
let service;
let perf;
let img;
before(async () => {
  t = await startTestServer();
  service = await import('../scripts/clubService.js');
  perf = await import('../scripts/dashboardPerformance.js');
  img = await import('../scripts/leaderboardImage.js');
});
after(async () => { await t.close(); });

// December club month starts 2026-12-02 00:00 JST = 2026-12-01T15:00Z.
const START = Date.parse('2026-12-01T15:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days) => new Date(START + days * DAY);

// A tier whose minimum club earns a steady 300M fans/day, as uma.moe would report it `days` in.
function thresholdAt(days, { lastMonth = 309_000_000 } = {}) {
  const minFans = 300_000_000 * days;
  return service.normalizeRankThresholds({
    thresholds: [{
      name: 'S',
      ranking_from: 31,
      ranking_to: 100,
      current_min_fans: minFans,
      // uma.moe divides by the day number with today counted whole.
      current_fans_per_day: minFans / Math.ceil(days),
      last_month_fans_per_day: lastMonth,
    }],
  })[0];
}

describe('period clock', () => {
  test('counts fractional days from day 2 00:00 JST', () => {
    assert.equal(perf.getPeriodElapsedDays(at(0)), 0);
    assert.equal(perf.getPeriodElapsedDays(at(1.5)), 1.5);
    // The 1st JST still belongs to the previous month (November has 30 days -> 29 days in).
    assert.equal(perf.getPeriodElapsedDays(new Date('2026-12-01T03:00:00Z')), 29.5);
  });
});

describe('dynamic tier target', () => {
  test('uma.moe per-day halves right after the day 2 reset (the reported swing)', () => {
    assert.equal(thresholdAt(0.99).clubFansPerDay / 30, 9_900_000);
    assert.equal(thresholdAt(1.01).clubFansPerDay / 30, 5_050_000);
  });

  test('steady target holds across resets', () => {
    const targets = [0.25, 0.99, 1.01, 1.5, 1.99, 2.01, 5.5].map((d) => service.computeMemberDailyTarget(thresholdAt(d), at(d)));
    for (const target of targets) {
      assert.ok(target > 9_900_000 && target < 10_400_000, `target ${target} should stay near 10M`);
    }
    const [, beforeReset, afterReset] = targets;
    assert.ok(Math.abs(beforeReset - afterReset) < 10_000, 'no jump at the reset');
  });

  test('uses when the thresholds were fetched, not a later clock', () => {
    const threshold = { ...thresholdAt(1.5), asOf: at(1.5).getTime() };
    const fresh = service.computeMemberDailyTarget(threshold, at(1.5));
    const later = service.computeMemberDailyTarget(threshold, at(1.5 + 1 / 24));
    assert.equal(fresh, later);
  });

  test('without last month it falls back to whole days early on', () => {
    const early = service.computeMemberDailyTarget(thresholdAt(0.5, { lastMonth: null }), at(0.5));
    assert.equal(early, 5_000_000);
    const later = service.computeMemberDailyTarget(thresholdAt(3.5, { lastMonth: null }), at(3.5));
    assert.equal(later, 10_000_000);
  });

  // S tier as uma.moe served it on 2027-01-01T16:32Z, an hour and a half into the January club month.
  const afterReset = (over = {}) => service.normalizeRankThresholds({
    thresholds: [{
      name: 'S',
      ranking_from: 31,
      ranking_to: 100,
      current_min_fans: 10_493_199_109,
      current_fans_per_day: 338_490_294,
      last_month_min_fans: 10_493_199_109,
      last_month_fans_per_day: 338_490_294,
      ...over,
    }],
  })[0];
  const JAN_START = Date.parse('2027-01-01T15:00:00Z');
  const january = (days) => new Date(JAN_START + days * DAY);

  test("last month's total still served after the month reset keeps last month's pace", () => {
    for (const days of [0, 0.0124, 0.5, 1, 3, 15]) {
      assert.equal(Math.round(service.computeMemberDailyTarget(afterReset(), january(days))), 11_283_010, `${days} days in`);
    }
  });

  test('an old total is caught even when it no longer matches last month exactly', () => {
    const nearly = afterReset({ current_min_fans: 10_400_000_000 });
    assert.equal(Math.round(service.computeMemberDailyTarget(nearly, january(0.02))), 11_283_010);
    assert.equal(Math.round(service.computeMemberDailyTarget(nearly, january(3))), 11_283_010);
  });

  test('a month running at twice the pace still raises the target', () => {
    const busy = afterReset({ current_min_fans: 2 * 338_490_294 * 5 });
    const target = service.computeMemberDailyTarget(busy, january(5));
    assert.ok(target > 20_000_000, `target ${target} should follow the faster month`);
  });

  test('a raw number still works', () => {
    assert.equal(service.computeMemberDailyTarget(300_000_000), 10_000_000);
    assert.equal(service.computeMemberDailyTarget(null), null);
  });
});

describe('pace against the target', () => {
  const stats = (m) => ({ monthlyGain: m.fans, averageDays: 1, todayGain: 0 });

  test('a member on exactly the target rate stays on pace all day', () => {
    // Fans captured at the day 3 reset: exactly one full day at 10M/day.
    const dataAsOf = at(1).getTime();
    for (const hours of [0.1, 6, 12, 23.9]) {
      const now = at(1 + hours / 24);
      const [row] = img.buildLeaderboardRows([{ viewer_id: 1, trainer_name: 'A', fans: 10_000_000 }], {
        stats, dailyTarget: 10_000_000, now, dataAsOf,
      });
      assert.equal(row.onPace, true, `${hours}h after reset`);
    }
  });

  test('expected by today holds still from one reset to the next', () => {
    const expectedAt = (days) => 10_000_000 * img.paceDays(new Date(at(days + 0.01)), at(days).getTime());
    // The reported board: 632K, then 1.00M a few hours later on day 1.
    for (const days of [0, 0.112, 0.251, 0.99]) assert.equal(expectedAt(days), 10_000_000, `${days} days in`);
    for (const days of [1.1, 1.5, 1.99]) assert.equal(expectedAt(days), 20_000_000, `${days} days in`);
  });

  test("uma.moe's tally just after a reset still counts as the day that ended", () => {
    const tally = at(1).getTime() + 2 * 60 * 1000;
    assert.equal(img.paceDays(at(1.5), tally), 1);
  });

  test('a member behind today\'s full target is short by the rest of it', () => {
    const [row] = img.buildLeaderboardRows([{ viewer_id: 1, trainer_name: 'A', fans: 15_000_000 }], {
      stats, dailyTarget: 10_000_000, now: at(1.5),
    });
    assert.equal(row.onPace, false);
    assert.equal(row.behindBy, 5_000_000);
  });
});
