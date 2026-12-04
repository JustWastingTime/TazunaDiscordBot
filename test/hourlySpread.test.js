import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hourlyRefreshMinute } from '../scripts/clubLeaderboardCron.js';

test('hourly boards are spread over the whole hour, one fixed minute per club', () => {
  const perMinute = new Array(60).fill(0);
  for (let i = 0; i < 600; i += 1) perMinute[hourlyRefreshMinute(String(100000000 + i * 7919))] += 1;
  // 600 clubs over 60 minutes: about 10 each, never a pile-up on one minute.
  assert.ok(Math.max(...perMinute) <= 25, `busiest minute had ${Math.max(...perMinute)}`);
  assert.ok(perMinute.filter((n) => n > 0).length >= 55, 'nearly every minute is used');
  assert.equal(hourlyRefreshMinute('682897602'), hourlyRefreshMinute('682897602'), 'same club, same minute');
});
