// corner_random==N fires only on the last pass of corner N (G, 2026-12-20).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getCourseMapDataFromMap, resolveSkillActivationOverlay } from '../scripts/skillCourseMap.js';

const skills = JSON.parse(fs.readFileSync(new URL('../assets/skill.json', import.meta.url)));
const maps = JSON.parse(fs.readFileSync(new URL('../assets/maps.json', import.meta.url)));
const kyotoMap = maps.find((m) => m.name === 'Kyoto 3200m (outer) (clockwise)');
const cm = { track: { racetrack: 'Kyoto', terrain: 'Turf', distance_type: 'Long', distance_meters: '3200m', direction: 'Right-Handed' } };

function boxes(name) {
  const mapData = getCourseMapDataFromMap(kyotoMap, cm);
  const skill = skills.find((s) => s.skill_name === name);
  const overlay = resolveSkillActivationOverlay(skill, cm, mapData);
  const corners = mapData.layout.filter((s) => /corner/i.test(s.label));
  return { corners, spans: overlay.markers.filter((m) => m.type === 'box').map((m) => [m.start, m.end]) };
}

test('Kyoto 3200m runs corners 3, 4, 1, 2, 3, 4', () => {
  const { corners } = boxes('Break the Mold');
  assert.deepEqual(corners.map((s) => s.label), ['Corner 3', 'Corner 4', 'Corner 1', 'Corner 2', 'Corner 3', 'Corner 4']);
});

test('random point on corner 3 only paints the last corner 3', () => {
  for (const name of ['Break the Mold', 'Beautiful Form', 'Soaring Steps']) {
    const { corners, spans } = boxes(name);
    assert.deepEqual(spans, [[corners[4].start, corners[4].end]], name);
  }
});

test('random point on corner 1/2/3/4 skips the first corner 3 and 4', () => {
  for (const name of ['Swinging Maestro', 'Corner Recovery', 'Corner Recovery x']) {
    const { corners, spans } = boxes(name);
    const covered = (seg) => spans.some(([a, b]) => a <= seg.start && b >= seg.end);
    assert.deepEqual(corners.map(covered), [false, false, true, true, true, true], name);
  }
});
