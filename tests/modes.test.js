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
  assert.deepEqual(of('zen').slice(0, 4).map((o) => o.seconds), [8, 15, 25, 30]);
  assert.deepEqual(of('classic').slice(0, 3).map((o) => o.tiles), [25, 50, 100]);
  assert.deepEqual(MODES.filter((m) => m.slider).map((m) => m.name), ['Arcade']);
  assert.deepEqual(of('arcade').map((o) => o.label), ['Normal', 'Faster', 'Reverse']);
  assert.equal(of('classic').find((o) => o.id === '5x5').lanes, 5);
  assert.deepEqual(of('relay').map((o) => [o.leg, o.seconds]), [[50, 8], [50, 10], [50, 12]]);
});

test('Arcade loops whole bars, inside the song, with every tile still in order', async () => {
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

const seeded = (n) => () => { n = (n * 16807) % 2147483647; return n / 2147483647; };

test('streams have a tile in every row, at an even pace, and loop cleanly', async () => {
  const { buildStream, mapFromScore, PACE } = await import('../js/chart.js');
  const { lapOf } = await import('../js/modes.js');
  const check = (name, stream) => {
    stream.tiles.forEach((t, i) => { if (i) assert.equal(t.row, stream.tiles[i - 1].row + 1, `${name}: gap in the stream`); });
    const lap = lapOf(stream);
    assert.ok(lap.from + lap.length <= stream.duration + 1e-6, `${name} loops past the end`);
    assert.ok(lap.count > stream.tiles.length * 0.9, `${name} drops too much`);
  };
  for (const f of fs.readdirSync(folder)) {
    const score = JSON.parse(fs.readFileSync(path.join(folder, f)));
    const stream = buildStream(mapFromScore(score));
    check(f, stream);
    assert.equal(stream.rate, PACE);
    assert.deepEqual(stream.tiles.flatMap((t) => t.notes.map(([n]) => n)), score.notes.map((_, i) => i));
  }
  // Recordings, across slow and quick beats, in twos and threes.
  for (const bpm of [60, 84, 100, 128, 150, 180]) for (const split of [2, 3]) for (const meter of [3, 4]) {
    const beat = 60 / bpm;
    const beats = Array.from({ length: 200 }, (_, i) => 0.4 + i * beat);
    const events = beats.flatMap((t) => Array.from({ length: split }, (_, d) => ({ t: t + (beat * d) / split, s: 0.7, p: 60, m: 0 })));
    const stream = buildStream({ kind: 'song', bpm, beats, events, energy: beats.map(() => 0.7), meter, barPhase: 0, duration: beats[199] + beat });
    check(`${bpm} in ${split}s, ${meter} a bar`, stream);
    assert.ok(stream.rate > 2 && stream.rate < 5.3, `${bpm} in ${split}s runs at ${stream.rate.toFixed(2)}`);
  }
});

test('lanes: runs of up to four, and none at all on Pro boards', async () => {
  const { dealer } = await import('../js/modes.js');
  for (const o of [{}, { lanes: 5 }, { lanes: 6 }, { run: 0.45 }, { pro: true }]) {
    const deal = dealer(o, seeded(11));
    const lanes = Array.from({ length: 6000 }, deal);
    let run = 1;
    let most = 1;
    lanes.forEach((l, i) => { run = i && l === lanes[i - 1] ? run + 1 : 1; most = Math.max(most, run); });
    assert.equal(most, o.pro ? 1 : 4);
    for (let l = 0; l < (o.lanes || 4); l++) assert.ok(Math.abs(lanes.filter((x) => x === l).length / 6000 - 1 / (o.lanes || 4)) < 0.03);
  }
});

test('Arcade+ twists keep one tile in each row, inside the grid', async () => {
  const { addBombs, addFog, addMoves } = await import('../js/modes.js');
  const tiles = Array.from({ length: 3000 }, (_, i) => ({ row: i, lane: (i * 7) % 4 }));
  const bombs = addBombs(tiles, seeded(3));
  const at = bombs.map((t, i) => (t.bomb ? i : -1)).filter((i) => i >= 0);
  assert.ok(at[0] >= 4 && at.length > 200 && at.every((r, i) => !i || r - at[i - 1] >= 5));
  const fog = addFog(tiles, seeded(4));
  assert.ok(!fog[0].fog && fog.every((t, i) => !i || !(t.fog && fog[i - 1].fog)));
  for (const key of ['jump', 'swing']) {
    const moves = addMoves(tiles, key, seeded(5)).filter((t) => t[key] !== undefined);
    assert.ok(moves.length > 700);
    for (const t of moves) {
      assert.ok(t[key] !== t.lane && t[key] >= 0 && t[key] < 4);
      if (key === 'swing') assert.equal(Math.abs(t.lane - t.swing), 1);
    }
  }
  for (const list of [bombs, fog]) assert.equal(new Set(list.map((t) => t.row)).size, tiles.length);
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
