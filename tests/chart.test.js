'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { scan } = require('../js/scanner.js');
const { render } = require('./synth.js');

const scores = path.join(__dirname, '../assets/scores');

async function maps() {
  const { mapFromScore } = await import('../js/chart.js');
  const song = render({ bpm: 126, seconds: 60, seed: 31 });
  const out = { 'scanned song': scan(song.samples, song.sampleRate) };
  for (const f of fs.readdirSync(scores)) out[f] = mapFromScore(JSON.parse(fs.readFileSync(path.join(scores, f))));
  return out;
}

test('there are eight levels, in the right order', async () => {
  const { LEVELS } = await import('../js/chart.js');
  assert.deepEqual(LEVELS.map((l) => l.name), ['Easy', 'Moderate', 'Medium', 'Hard', 'Extra Hard', 'Ultimate', 'Extreme', 'Demon']);
});

test('every level is harder than the one before, and Easy is neither empty nor frantic', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    let last = 0;
    LEVELS.forEach((L, i) => {
      const { tiles, rate } = buildChart(map, i);
      assert.ok(tiles.length > last, `${name}: ${L.name} has ${tiles.length} tiles, the level below has ${last}`);
      last = tiles.length;
      if (i === 0) assert.ok(rate > 1.4 && rate < 2.6, `${name}: Easy runs at ${rate.toFixed(2)} a second`);
    });
  }
});

test('charts are playable: no overlaps, no impossible repeats, holds end in time', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    LEVELS.forEach((L, i) => {
      const { tiles } = buildChart(map, i);
      const free = [-9, -9, -9, -9];
      let row = null;
      for (const t of tiles) {
        assert.ok(t.t >= free[t.lane] - 1e-6, `${name}, ${L.name}: lane ${t.lane} is still busy at ${t.t}`);
        free[t.lane] = t.t + Math.max(t.hold, 0.05);
        if (row !== null && t.t !== row) assert.ok(t.t - row >= L.gap - 1e-6, `${name}, ${L.name}: ${t.t - row}s between rows`);
        row = t.t;
      }
      const used = new Set(tiles.map((t) => t.lane));
      assert.equal(used.size, 4, `${name}, ${L.name} leaves a lane empty`);
    });
  }
});

test('the same song always gives the same tiles', async () => {
  const { buildChart } = await import('../js/chart.js');
  const map = Object.values(await maps())[0];
  assert.deepEqual(buildChart(map, 5), buildChart(map, 5));
});
