'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { scan } = require('../js/scanner.js');
const { render } = require('./synth.js');

const scores = path.join(__dirname, '../assets/pieces');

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

test('levels climb, and Easy is reasonable', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    const charts = LEVELS.map((_, i) => buildChart(map, i));
    charts.forEach((c, i) => {
      if (i) {
        assert.ok(c.tiles.length >= charts[i - 1].tiles.length, `${name}: ${LEVELS[i].name} has fewer tiles than the level below`);
        assert.ok(c.unit <= charts[i - 1].unit + 1e-9, `${name}: ${LEVELS[i].name} moves slower than the level below`);
      }
    });
    assert.ok(charts[0].rate > 1.2 && charts[0].rate < 2.6, `${name}: Easy runs at ${charts[0].rate.toFixed(2)} a second`);
    assert.ok(charts[7].tiles.length > charts[3].tiles.length * 1.25, `${name}: Demon is barely fuller than Hard`);
  }
});

test('tiles sit on an even grid, one to a row, and neighbours change lane', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    LEVELS.forEach((L, i) => {
      const { tiles, rows, unit } = buildChart(map, i);
      const steps = rows.slice(1).map((t, k) => t - rows[k]);
      assert.ok(Math.min(...steps) > 0, `${name}, ${L.name}: rows out of order`);
      const even = steps.filter((d) => Math.abs(d / unit - 1) < 0.12).length / steps.length;
      if (!name.startsWith('fantaisie')) assert.ok(even > 0.95, `${name}, ${L.name}: only ${(even * 100).toFixed(0)}% of rows are even`); // that piece changes tempo
      tiles.forEach((t, k) => {
        assert.equal(t.t, rows[t.row]);
        assert.ok(Math.abs(t.from - t.t) <= 0.0751 || k === 0, `${name}, ${L.name}: sound is ${t.from - t.t}s from its row`);
        if (!k) return;
        assert.ok(t.row > tiles[k - 1].row, `${name}, ${L.name}: two tiles in row ${t.row}`);
        if (t.row === tiles[k - 1].row + 1) assert.notEqual(t.lane, tiles[k - 1].lane);
      });
      assert.equal(new Set(tiles.map((t) => t.lane)).size, 4, `${name}, ${L.name} leaves a lane empty`);
    });
  }
});

test('every piano note is played by exactly one tap', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  for (const [name, map] of Object.entries(await maps())) {
    if (map.kind !== 'score') continue;
    LEVELS.forEach((L, i) => {
      const played = buildChart(map, i).tiles.flatMap((t) => t.notes.map(([n]) => n));
      assert.equal(played.length, map.score.notes.length, `${name}, ${L.name}`);
      assert.equal(new Set(played).size, played.length, `${name}, ${L.name} plays a note twice`);
    });
  }
});

test('taps on a recording cover the song end to end without overlap', async () => {
  const { buildChart, LEVELS } = await import('../js/chart.js');
  const map = Object.values(await maps())[0];
  LEVELS.forEach((_, i) => {
    const { tiles } = buildChart(map, i);
    for (let k = 1; k < tiles.length; k++) {
      assert.equal(tiles[k - 1].until, tiles[k].from);
      assert.ok(tiles[k].from > tiles[k - 1].from);
    }
  });
});

test('the same song always gives the same tiles', async () => {
  const { buildChart } = await import('../js/chart.js');
  const map = Object.values(await maps())[0];
  assert.deepEqual(buildChart(map, 5), buildChart(map, 5));
});
