'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const folder = path.join(__dirname, '../assets/pieces');

test('the modes and their choices', async () => {
  const { MODES } = await import('../js/modes.js');
  assert.deepEqual(MODES.map((m) => m.name), ['Arcade', 'Rush', 'Classic', 'Zen', 'Relay']);
  const of = (id) => MODES.find((m) => m.id === id).options;
  assert.deepEqual(of('zen').map((o) => o.seconds), [8, 15, 25, 30]);
  assert.deepEqual(of('classic').slice(0, 2).map((o) => o.tiles), [25, 50]);
  assert.equal(of('classic').find((o) => o.id === '5x5').lanes, 5);
  assert.deepEqual([of('relay')[0].leg, of('relay')[0].seconds], [50, 8]);
});

test('Rush loops whole bars, inside the song, with every tile still in order', async () => {
  const { buildChart, mapFromScore, LEVELS } = await import('../js/chart.js');
  const { lapOf } = await import('../js/modes.js');
  for (const f of fs.readdirSync(folder)) {
    const map = mapFromScore(JSON.parse(fs.readFileSync(path.join(folder, f))));
    LEVELS.forEach((L, i) => {
      const chart = buildChart(map, i);
      const lap = lapOf(chart, map.duration);
      assert.equal(lap.count % chart.perBar, 0);
      assert.ok(lap.from + lap.length <= map.duration + 1e-6, `${f}, ${L.name} loops past the end`);
      assert.ok(lap.length > map.duration * 0.85, `${f}, ${L.name} loops only ${(lap.length / map.duration).toFixed(2)} of the piece`);
      const kept = chart.tiles.filter((t) => t.row < lap.start + lap.count);
      assert.ok(kept[0].t + lap.length > kept[kept.length - 1].t);
    });
  }
});

test('Classic, Zen and Relay play every note of a piece in order', async () => {
  const { mapFromScore } = await import('../js/chart.js');
  const { stepsOf } = await import('../js/modes.js');
  for (const f of fs.readdirSync(folder)) {
    const score = JSON.parse(fs.readFileSync(path.join(folder, f)));
    const notes = stepsOf(mapFromScore(score)).flatMap((s) => s.notes.map(([n]) => n));
    assert.deepEqual(notes, score.notes.map((_, i) => i));
  }
});
