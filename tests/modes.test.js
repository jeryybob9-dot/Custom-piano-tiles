'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const folder = path.join(__dirname, '../assets/pieces');

test('the modes and their choices', async () => {
  const { MODES } = await import('../js/modes.js');
  assert.deepEqual(MODES.map((m) => m.name), ['Classic', 'Arcade', 'Zen', 'Rush', 'Relay', 'Arcade+']);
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

test('Arcade+ keeps every row to one thing, inside the grid', async () => {
  const { buildChart, mapFromScore, LEVELS } = await import('../js/chart.js');
  const { addBombs, addShifts, lapOf } = await import('../js/modes.js');
  let n = 7;
  const rand = () => { n = (n * 16807) % 2147483647; return n / 2147483647; };
  for (const f of fs.readdirSync(folder)) {
    const map = mapFromScore(JSON.parse(fs.readFileSync(path.join(folder, f))));
    LEVELS.forEach((L, i) => {
      const chart = buildChart(map, i);
      const { start, count } = lapOf(chart, map.duration);
      const tiles = chart.tiles.filter((t) => t.row < start + count);
      const bombs = addBombs(tiles, start, count, rand);
      assert.equal(new Set(bombs.map((t) => t.row)).size, bombs.length, `${f}, ${L.name}: two things in a row`);
      const share = bombs.filter((t) => t.bomb).length / bombs.length;
      assert.ok(share > 0.02 && share < 0.4, `${f}, ${L.name}: ${(share * 100).toFixed(0)}% bombs`);
      assert.ok(!bombs[0].bomb);
      const shifts = addShifts(tiles, rand);
      const moving = shifts.filter((t) => t.to !== undefined);
      assert.ok(moving.length > tiles.length * 0.15);
      for (const t of moving) assert.ok(t.lane !== t.to && t.lane >= 0 && t.lane < 4 && t.to >= 0 && t.to < 4);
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
