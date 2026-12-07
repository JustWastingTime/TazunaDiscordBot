import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const epithets = JSON.parse(fs.readFileSync(new URL('../assets/epithets.json', import.meta.url), 'utf8'));
const characters = JSON.parse(fs.readFileSync(new URL('../assets/character.json', import.meta.url), 'utf8'));

test('epithets.json entries are well formed and unique', () => {
  const seen = new Set();
  for (const e of epithets) {
    assert.equal(typeof e.id, 'string');
    assert.ok(e.id.trim(), 'epithet needs a name');
    assert.ok(['gold', 'silver', 'bronze'].includes(e.rank), `${e.id}: bad rank ${e.rank}`);
    assert.equal(typeof e.conditions, 'string');
    assert.ok(e.conditions.trim(), `${e.id}: missing conditions`);
    assert.equal(typeof e.reward, 'string');
    assert.ok(Array.isArray(e.aliases) && e.aliases.length > 0, `${e.id}: needs aliases`);
    const key = e.id.toLowerCase();
    assert.ok(!seen.has(key), `duplicate epithet ${e.id}`);
    seen.add(key);
  }
});

test('every uma epithet in character.json is listed in /epithet', () => {
  const names = new Set(epithets.map(e => e.id.toLowerCase()));
  const missing = characters
    .map(c => (typeof c.epithet === 'string' ? c.epithet : c.epithet?.name))
    .filter(Boolean)
    .filter(n => !names.has(n.toLowerCase()));
  assert.deepEqual([...new Set(missing)], []);
});
