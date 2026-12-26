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

test('every level is faster, stricter and at least as full as the one before, and Easy is reasonable', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    let last = 0;
    let hard = 0;
    LEVELS.forEach((L, i) => {
      const { tiles, rate } = buildChart(map, i);
      assert.ok(tiles.length >= last * 0.99, `${name}: ${L.name} has ${tiles.length} tiles, the level below has ${last}`);
      if (i) assert.ok(L.travel < LEVELS[i - 1].travel && L.hit[2] < LEVELS[i - 1].hit[2]);
      if (i === 3) hard = tiles.length;
      if (i === 7) assert.ok(tiles.length > hard * 1.1, `${name}: Demon has ${tiles.length} tiles, Hard has ${hard}`);
      last = tiles.length;
      if (i === 0) assert.ok(rate > 1.4 && rate < 2.6, `${name}: Easy runs at ${rate.toFixed(2)} a second`);
    });
  }
});

test('one tile per row: never two at once, and nothing beside a hold', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    LEVELS.forEach((L, i) => {
      const { tiles } = buildChart(map, i);
      for (let k = 1; k < tiles.length; k++) {
        const a = tiles[k - 1];
        const b = tiles[k];
        assert.ok(b.t - a.t >= L.gap - 1e-6, `${name}, ${L.name}: ${b.t - a.t}s between tiles at ${b.t}`);
        assert.ok(a.t + a.hold < b.t, `${name}, ${L.name}: a hold runs into the tile at ${b.t}`);
        if (a.lane === b.lane) assert.ok(b.t - a.t >= L.jack - 1e-6, `${name}, ${L.name}: lane repeats too fast at ${b.t}`);
      }
      assert.equal(new Set(tiles.map((t) => t.lane)).size, 4, `${name}, ${L.name} leaves a lane empty`);
    });
  }
});

test('the same song always gives the same tiles', async () => {
  const { buildChart } = await import('../js/chart.js');
  const map = Object.values(await maps())[0];
  assert.deepEqual(buildChart(map, 5), buildChart(map, 5));
});

test('each piano note belongs to one tile at most', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    LEVELS.forEach((L, i) => {
      const notes = buildChart(map, i).tiles.flatMap((t) => t.play || []);
      assert.equal(new Set(notes).size, notes.length, `${name}, ${L.name} plays a note twice`);
    });
  }
});
