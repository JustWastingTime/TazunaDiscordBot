import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

let t;
let img;
let report;
let service;
before(async () => {
  t = await startTestServer();
  img = await import('../scripts/leaderboardImage.js');
  report = await import('../scripts/monthlyReport.js');
  service = await import('../scripts/clubService.js');
});
after(async () => { await t.close(); });

const member = (id, name, fans, today = 0, days = 6) => ({ viewer_id: id, trainer_name: name, fans, today, days });
const stats = (m) => ({ monthlyGain: m.fans, averageDays: m.days, todayGain: m.today });
// 2026-06-07 14:00 JST: day slot 6 of the June club month.
const JUNE_7 = new Date('2026-06-07T05:00:00Z');

describe('image leaderboard rows', () => {
  test('sorts by monthly fans and marks pace against the target so far', () => {
    const rows = img.buildLeaderboardRows(
      [member('1', 'Slow', 1_000_000), member('2', 'Fast', 9_000_000, 500_000), member('3', 'Mid', 5_000_000)],
      { stats, dailyTarget: 833_333, now: JUNE_7, dataAsOf: Date.parse('2026-06-06T15:00:00Z') },
    );
    assert.deepEqual(rows.map((r) => r.name), ['Fast', 'Mid', 'Slow']);
    assert.deepEqual(rows.map((r) => r.rank), [1, 2, 3]);
    // Fans captured at 00:00 JST on the 7th, 5 days into the month: expected 4,166,665.
    assert.equal(rows[0].onPace, true);
    assert.equal(rows[1].onPace, true);
    assert.equal(rows[2].onPace, false);
    assert.equal(rows[2].behindBy, 3_166_665);
    assert.equal(rows[0].avg, 1_500_000);
  });

  test('without a target there is no pace column data', () => {
    const rows = img.buildLeaderboardRows([member('1', 'A', 10)], { stats, now: JUNE_7 });
    assert.equal(rows[0].onPace, null);
    const svg = img.buildLeaderboardSvg({ circle: { name: 'Club' }, rows, now: JUNE_7 });
    assert.ok(!svg.includes('>Pace<'));
    assert.match(svg, /No fan target set/);
  });

  test('escapes names and renders a PNG', () => {
    const rows = img.buildLeaderboardRows([member('1', '<b>&evil', 10), member('2', 'ウマガキ', 5)], { stats, dailyTarget: 1, now: JUNE_7 });
    const svg = img.buildLeaderboardSvg({ circle: { name: 'A & B' }, rows, dailyTarget: 1, now: JUNE_7 });
    assert.ok(svg.includes('&lt;b&gt;&amp;evil'));
    assert.ok(svg.includes('A &amp; B'));
    const png = img.renderLeaderboardPng({ circle: { name: 'Club' }, rows, dailyTarget: 1, now: JUNE_7 }, { scale: 1 });
    assert.ok(png.subarray(0, 4).equals(PNG_MAGIC));
  });
});

describe('image leaderboard layout', () => {
  test('a full club is a wide two-column board so Discord\'s preview keeps it readable', () => {
    const members = Array.from({ length: 30 }, (_, i) => member(String(i + 1), `Trainer ${i + 1}`, 1_000_000 * (30 - i)));
    const rows = img.buildLeaderboardRows(members, { stats, dailyTarget: 1, now: JUNE_7 });
    const svg = img.buildLeaderboardSvg({ circle: { name: 'Club' }, rows, dailyTarget: 1, now: JUNE_7 });
    const [, w, h] = svg.match(/width="(\d+)" height="(\d+)"/).map(Number);
    assert.ok(w / h > 1.4, `expected landscape, got ${w}x${h}`);
    assert.equal((svg.match(/>Trainer</g) || []).length, 2);
    assert.ok(svg.includes('>30.0M<'));
  });

  test('full-width symbols in names are drawn as normal ASCII, Japanese kept', () => {
    assert.equal(img.halfwidthSymbols('ゴルシ＠ウマ！！　Ｔｅｓｔ１２３〜'), 'ゴルシ@ウマ!! Test123~');
    const rows = img.buildLeaderboardRows([member('1', 'ＫｉｔａＳａｎ！', 10)], { stats, now: JUNE_7 });
    const svg = img.buildLeaderboardSvg({ circle: { name: 'ＦＡＬＥＮＡ＠' }, rows, now: JUNE_7 });
    assert.ok(svg.includes('>KitaSan!<'));
    assert.ok(svg.includes('>FALENA@<'));
  });

  test('the club tag is colored inside names and counted in the header', () => {
    const rows = img.buildLeaderboardRows(
      [member('1', 'Player＠ＢＵＮＳ', 30), member('2', 'Other@buns', 20), member('3', 'NoTag', 10)],
      { stats, now: JUNE_7 },
    );
    const svg = img.buildLeaderboardSvg({ circle: { name: 'Club' }, rows, now: JUNE_7, nameTag: '@BUNS', tagColor: '#ff7eb6' });
    assert.ok(svg.includes('Player<tspan fill="#ff7eb6" font-weight="700">@BUNS</tspan>'));
    assert.ok(svg.includes('Other<tspan fill="#ff7eb6" font-weight="700">@buns</tspan>'));
    assert.match(svg, />@BUNS<\/tspan> 2\/3</);
    // Without a tag nothing changes.
    const plain = img.buildLeaderboardSvg({ circle: { name: 'Club' }, rows, now: JUNE_7 });
    assert.ok(!plain.includes('<tspan'));
  });

  test('the header shows the target figures, the club rank big with its change, and last month', () => {
    const rows = img.buildLeaderboardRows([member('1', 'A', 10)], { stats, dailyTarget: 1_000_000, now: JUNE_7 });
    const circle = { name: 'Club', live_rank: 47, yesterday_rank: 52, yesterday_points: 5, last_month_rank: 61 };
    const svg = img.buildLeaderboardSvg({ circle, rows, dailyTarget: 1_000_000, now: JUNE_7 });
    const text = svg.replace(/<[^>]+>/g, '');
    assert.match(text, /Target 1\.00M\/day\.Expected by today \d+\.\d\dM/);
    assert.ok(!/per member|active/.test(text));
    assert.match(svg, /font-size="92" font-weight="700" text-anchor="end">#47</);
    assert.match(svg, /fill="#4ade80" font-size="34" font-weight="700">5</);
    assert.match(text, /Last month #61/);
  });

  test('club rank change needs a real tally from yesterday', () => {
    assert.equal(img.clubRankChange({ live_rank: 47, yesterday_rank: 52, yesterday_points: 5 }), 5);
    assert.equal(img.clubRankChange({ live_rank: 60, yesterday_rank: 52, yesterday_points: 5 }), -8);
    // Early in a month uma.moe's yesterday snapshot is empty and its rank is junk.
    assert.equal(img.clubRankChange({ live_rank: 19, yesterday_rank: 1047, yesterday_points: 0 }), null);
    assert.equal(img.clubRankChange({ live_rank: 19 }), null);
    const svg = img.buildLeaderboardSvg({ circle: { name: 'Club', live_rank: 19 }, rows: [], now: JUNE_7 });
    assert.ok(svg.includes('>#19<'));
    assert.ok(!svg.includes('Last month'));
  });

  // Dirt Bunny as uma.moe served it on 2027-01-01T16:32Z, an hour and a half into the new month.
  const AFTER_RESET = {
    name: 'Dirt Bunny',
    live_rank: null,
    live_points: null,
    monthly_rank: 82,
    monthly_point: 10_525_272_732,
    yesterday_rank: 82,
    yesterday_points: 10_525_272_732,
    last_month_rank: 82,
    last_month_point: 10_525_272_732,
  };

  test("last month's rank is not shown as this month's right after the reset", () => {
    const svg = img.buildLeaderboardSvg({ circle: AFTER_RESET, rows: [], now: new Date('2027-01-01T16:32:00Z') });
    const text = svg.replace(/<[^>]+>/g, ' ');
    assert.match(text, /Not ranked yet/);
    assert.match(text, /Last month\s+#82/);
    assert.ok(!svg.includes('font-size="92"'), 'no big current rank');
    assert.equal(img.clubRankChange(AFTER_RESET), null);
  });

  test('the rank comes back as soon as uma.moe has one for the new month', () => {
    const live = { ...AFTER_RESET, live_rank: 95, live_points: 40_000_000 };
    assert.match(img.buildLeaderboardSvg({ circle: live, rows: [] }), /font-size="92"[^>]*>#95</);
    // Only the daily tally, no live numbers: this month's points differ from last month's final.
    const tallied = { ...AFTER_RESET, monthly_rank: 90, monthly_point: 300_000_000 };
    assert.match(img.buildLeaderboardSvg({ circle: tallied, rows: [] }), /font-size="92"[^>]*>#90</);
  });

  test('a long name keeps its tag and shortens the rest', () => {
    const segs = img.nameSegments('Matikanefukukitaru@BUNS', '@BUNS', 250);
    assert.ok(segs.reduce((w, seg) => w + img.textWidth(seg.text, 28, seg.tag), 0) <= 250);
    assert.deepEqual(segs.map((s) => s.tag), [false, true]);
    assert.equal(segs[1].text, '@BUNS');
    assert.ok(segs[0].text.endsWith('…'));
  });

  test('dark club colors are lightened to stay readable', () => {
    assert.notEqual(img.readableTagColor('#1a0f33'), '#1a0f33');
    assert.equal(img.readableTagColor('#ff7eb6'), '#ff7eb6');
  });

  test('short() keeps table numbers narrow', () => {
    assert.equal(img.short(52_000_000), '52.0M');
    assert.equal(img.short(975_000), '975K');
    assert.equal(img.short(9_640), '9.6K');
    assert.equal(img.short(-1_080_000), '-1.1M');
  });
});

describe('rank movement', () => {
  const rowsFor = (order) => order.map((viewerId, i) => ({ viewerId, rank: i + 1 }));

  test('compares with the last order seen on the previous day', () => {
    const circle = 'move-1';
    assert.equal(img.trackRankMovement(circle, rowsFor(['a', 'b', 'c']), '2026-06|5').size, 0);
    // Later the same day: still no baseline from a previous day.
    assert.equal(img.trackRankMovement(circle, rowsFor(['b', 'a', 'c']), '2026-06|5').size, 0);
    // Next day: compared with the day's final order (b, a, c).
    const moved = img.trackRankMovement(circle, rowsFor(['c', 'b', 'a']), '2026-06|6');
    assert.equal(moved.get('c'), 2);
    assert.equal(moved.get('b'), -1);
    assert.equal(moved.get('a'), -1);
  });

  test('starts clean in a new club month', () => {
    const circle = 'move-2';
    img.trackRankMovement(circle, rowsFor(['a', 'b']), '2026-06|29');
    assert.equal(img.trackRankMovement(circle, rowsFor(['b', 'a']), '2026-07|1').size, 0);
  });

  test('the 1st JST still belongs to the month that is ending', () => {
    assert.equal(img.clubDayKey(new Date('2026-12-01T05:00:00Z')), '2026-11|30');
    assert.equal(img.clubDayKey(new Date('2026-12-02T05:00:00Z')), '2026-12|1');
  });
});

describe('leaderboard message payload', () => {
  test('premium boards send the image and drop the embed', () => {
    const pkg = { embed: { title: 'x' }, image: { buffer: Buffer.from('png'), filename: 'leaderboard.png', mime: 'image/png' } };
    const payload = service.leaderboardMessagePayload(pkg);
    assert.deepEqual(payload.embeds, []);
    assert.deepEqual(payload.attachments, [{ id: 0, filename: 'leaderboard.png' }]);
    assert.equal(payload.files.length, 1);
    assert.match(payload.content, /^-# Last updated <t:\d+:R>$/);
  });

  test('free boards send the embed and clear any old image', () => {
    const payload = service.leaderboardMessagePayload({ embed: { title: 'x' }, image: null });
    assert.deepEqual(payload.embeds, [{ title: 'x' }]);
    assert.deepEqual(payload.attachments, []);
    assert.equal(payload.files, undefined);
  });
});

describe('monthly report', () => {
  test('posting window is the 1st, 18:00-22:00 UTC+7', () => {
    assert.equal(report.isReportWindow(new Date('2026-12-01T11:00:00Z')), true);
    assert.equal(report.isReportWindow(new Date('2026-12-01T14:59:00Z')), true);
    assert.equal(report.isReportWindow(new Date('2026-12-01T10:59:00Z')), false);
    assert.equal(report.isReportWindow(new Date('2026-12-01T15:00:00Z')), false);
    assert.equal(report.isReportWindow(new Date('2026-12-02T11:00:00Z')), false);
    assert.deepEqual(report.reportPeriod(new Date('2026-12-01T11:00:00Z')), { key: '2026-11', label: 'November 2026' });
  });

  const DEC_1 = new Date('2026-12-01T11:05:00Z');
  const club = (members) => ({
    circle: { name: 'Liberation', live_rank: 1243, last_month_rank: 1310 },
    members,
    // dailyFans are running totals; the last 8 slots cover the final 7 days.
    stats: (m) => ({ monthlyGain: m.fans, averageDays: 30, dailyFans: [...Array(8).fill(1e8 + m.fans - m.week), 1e8 + m.fans] }),
    dailyTarget: 1_000_000, // 30 days in November -> 30M target
  });
  const m = (id, name, fans, week = 0) => ({ viewer_id: id, trainer_name: name, fans, week });

  test('summarises the club and lists everyone against the target', () => {
    const r = report.buildMonthlyReport({
      ...club([m('1', 'A', 40e6, 1e6), m('2', 'B', 20e6, 5e6), m('3', 'C', 30e6)]),
      now: DEC_1,
    });
    assert.equal(r.quota, 30e6);
    assert.deepEqual(r.top.map((x) => x.name), ['A', 'C', 'B']);
    assert.equal(r.hitQuota, 2);
    assert.deepEqual(r.strongestWeek.map((x) => x.name), ['B', 'A']);
    assert.deepEqual(
      r.rows.map((x) => [x.rank, x.name, x.fans, x.average, x.delta]),
      [[1, 'A', 40e6, 1333333, 10e6], [2, 'C', 30e6, 1e6, 0], [3, 'B', 20e6, 666667, -10e6]],
    );
    const svg = report.buildMonthlyReportSvg(r, 'November 2026');
    for (const label of ['Leaderboard at tally', '#', 'Trainer', 'Fans', 'Average', 'Delta', '+10.0M', '+0', '-10.0M']) {
      assert.ok(svg.includes(`>${label}</text>`), label);
    }
    assert.doesNotMatch(svg, /Roster changes|Missed the target/);
    const png = report.renderMonthlyReportPng(r, 'November 2026', { scale: 1 });
    assert.ok(png.subarray(0, 4).equals(PNG_MAGIC));
  });

  test('a club with no target has no Delta column, and a full club stays wide', () => {
    const members = Array.from({ length: 30 }, (_, i) => m(String(i), `T${i}`, (30 - i) * 1e6));
    const r = report.buildMonthlyReport({ ...club(members), dailyTarget: null, now: DEC_1 });
    const svg = report.buildMonthlyReportSvg(r, 'November 2026');
    assert.ok(svg.includes('>Average</text>'));
    assert.ok(!svg.includes('>Delta</text>'));
    const [, w, h] = svg.match(/width="(\d+)" height="(\d+)"/).map(Number);
    assert.ok(w / h > 1.1, `${w}x${h}`);
  });

  test('premium boards get the image once, free boards a teaser, and failures retry', async () => {
    const sent = [];
    let failLoad = true;
    const deps = {
      listBoards: () => [
        { guildId: 'g-premium', circleId: 'c1', channelId: 'ch1' },
        { guildId: 'g-free', circleId: 'c2', channelId: 'ch2' },
        { guildId: 'g-flaky', circleId: 'c3', channelId: 'ch3' },
      ],
      isPremium: (guildId) => guildId !== 'g-free',
      loadClub: async (_guildId, circleId) => {
        if (circleId === 'c3' && failLoad) throw new Error('uma.moe down');
        return club([m('1', 'A', 40e6)]);
      },
      sendMessage: async (channelId, payload) => { sent.push({ channelId, payload }); },
      sleep: async () => {},
    };

    assert.deepEqual(await report.runMonthlyReportTick(new Date('2026-12-01T10:00:00Z'), deps), { sent: 0 });

    assert.deepEqual(await report.runMonthlyReportTick(DEC_1, deps), { sent: 2 });
    const premiumPost = sent.find((s) => s.channelId === 'ch1').payload;
    assert.equal(premiumPost.files[0].filename, report.REPORT_FILENAME);
    assert.match(premiumPost.content, /November 2026 report/);
    const teaser = sent.find((s) => s.channelId === 'ch2').payload;
    assert.equal(teaser.files, undefined);
    assert.match(teaser.content, /\/premium/);

    failLoad = false;
    assert.deepEqual(await report.runMonthlyReportTick(new Date('2026-12-01T11:10:00Z'), deps), { sent: 1 });
    assert.ok(sent.some((s) => s.channelId === 'ch3'));
    assert.deepEqual(await report.runMonthlyReportTick(new Date('2026-12-01T11:15:00Z'), deps), { sent: 0 });
  });

  test('teasers can be switched off', async () => {
    const sent = [];
    await report.runMonthlyReportTick(new Date('2027-01-01T11:00:00Z'), {
      listBoards: () => [{ guildId: 'g-free-2', circleId: 'c9', channelId: 'ch9' }],
      isPremium: () => false,
      loadClub: async () => club([m('1', 'A', 1)]),
      sendMessage: async (channelId, payload) => { sent.push(payload); },
      teaserEnabled: false,
      sleep: async () => {},
    });
    assert.equal(sent.length, 0);
  });
});
