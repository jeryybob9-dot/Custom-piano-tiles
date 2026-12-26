'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { scan } = require('../js/scanner.js');
const { render, match } = require('./synth.js');

const songs = {
  'steady pop': { bpm: 98.4, seed: 2 },
  'dance': { bpm: 128, seed: 3 },
  'fast, 172 BPM': { bpm: 172, seed: 4 },
  'swing': { bpm: 112, swing: 1 / 6, seed: 6 },
  'waltz': { bpm: 140, meter: 3, seed: 8 },
  'live playing with loose timing': { bpm: 100, humanize: 0.012, seed: 9 },
  'quiet intro': { bpm: 124, quietIntro: true, seed: 10 },
  'no drums': { bpm: 90, drums: false, seed: 11 },
  'silence before the song starts': { bpm: 120, start: 6.1, seed: 12 },
};

for (const [name, options] of Object.entries(songs)) {
  test(`${name}: beats and notes line up`, () => {
    const song = render(options);
    const map = scan(song.samples, song.sampleRate);
    const ratio = map.bpm / options.bpm; // half or double time is still in time
    assert.ok([0.5, 1, 2].some((r) => Math.abs(ratio / r - 1) < 0.005), `tempo ${map.bpm}, expected ${options.bpm}`);

    const beats = map.beats.filter((t) => t > song.beats[0] - 0.1 && t < song.beats.at(-1) + 0.1);
    const onBeat = match(song.beats, beats, 0.05); // every found beat is a true one, or halfway in double time
    const wanted = ratio > 1.5 ? 0.45 : 0.97;
    assert.ok(onBeat.recall > wanted, `only ${(onBeat.recall * 100).toFixed(0)}% of found beats are real`);
    assert.ok(onBeat.p50 < 4, `beats are off by ${onBeat.p50.toFixed(1)} ms`);

    const notes = match(map.events.map((e) => e.t), song.truth.map((e) => e.t), 0.05);
    assert.ok(notes.recall > 0.8, `heard ${(notes.recall * 100).toFixed(0)}% of notes`);
    assert.ok(notes.p50 < 5 && notes.p95 < 15, `notes are off by ${notes.p50.toFixed(1)} ms, worst ${notes.p95.toFixed(1)}`);
  });
}

test('a drifting tempo is followed', () => {
  const song = render({ bpm: 110, drift: 0.06, seed: 7 });
  const map = scan(song.samples, song.sampleRate);
  const r = match(map.beats, song.beats, 0.05);
  assert.ok(r.recall > 0.97 && r.p95 < 12, `recall ${r.recall}, p95 ${r.p95}`);
});

test('a 48 kHz recording gives the same beats', () => {
  const song = render({ bpm: 120, seed: 5, seconds: 24 });
  const n = Math.floor((song.samples.length * 48) / 44.1);
  const up = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = (i * 44.1) / 48; const k = p | 0; up[i] = song.samples[k] + ((song.samples[k + 1] ?? 0) - song.samples[k]) * (p - k); }
  const r = match(scan(up, 48000).beats, song.beats, 0.05);
  assert.ok(r.recall > 0.97 && r.p50 < 4, `p50 ${r.p50}`);
});

test('silence and very short files are reported, not guessed at', () => {
  assert.equal(scan(new Float32Array(44100 * 5), 44100).empty, true);
  assert.equal(scan(new Float32Array(500), 44100).empty, true);
});
