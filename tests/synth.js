// Renders small songs with exactly known note times, for testing the scanner.
'use strict';
const SR = 44100;

function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function render({ bpm = 120, seconds = 40, meter = 4, swing = 0, drift = 0, humanize = 0, start = 0.35, quietIntro = false, drums = true, seed = 1 }) {
  const rand = rng(seed);
  const out = new Float32Array(Math.ceil(seconds * SR));
  const truth = [];
  const beats = [];
  const add = (t, dur, fn, gain) => {
    const a = Math.round(t * SR);
    for (let i = 0; i < dur * SR && a + i < out.length; i++) if (a + i >= 0) out[a + i] += fn(i / SR) * gain;
  };
  const tone = (f, decay, attack = 0.004) => (t) => Math.min(1, t / attack) * Math.exp(-t / decay)
    * (Math.sin(6.2832 * f * t) + 0.5 * Math.sin(12.566 * f * t) + 0.25 * Math.sin(18.85 * f * t));
  const kick = (t) => Math.sin(6.2832 * (50 * t + 5 * (1 - Math.exp(-t * 40)))) * Math.exp(-t / 0.12);
  const noise = (decay) => () => 0;
  let t = start;
  let n = 0;
  const scale = [60, 62, 64, 67, 69, 72, 74, 76];
  while (t < seconds - 1) {
    const period = (60 / bpm) * (1 + drift * Math.sin((t / seconds) * 6.2832));
    beats.push(t);
    const loud = quietIntro && t < seconds * 0.35 ? 0.12 : 1;
    const jitter = () => (rand() - 0.5) * 2 * humanize;
    const inBar = n % meter;
    const hit = (time, s) => truth.push({ t: time, s });
    if (drums) {
      if (inBar === 0 || (meter === 4 && inBar === 2)) add(t, 0.4, kick, 0.8 * loud);
      if (meter === 4 ? inBar % 2 === 1 : inBar > 0) { let y = 0; add(t, 0.2, (u) => { y = rand() * 2 - 1; return y * Math.exp(-u / 0.05); }, 0.4 * loud); }
      const off = t + period * (0.5 + swing);
      for (const h of [t, off]) { let l = 0; add(h, 0.06, (u) => { const w = rand() * 2 - 1; const v = w - l; l = w; return v * Math.exp(-u / 0.015); }, 0.18 * loud); }
      hit(off, 0.5);
    }
    if (inBar === 0) for (const p of [48, 55, 60]) add(t, period * meter, tone(440 * 2 ** ((p - 69) / 12), 1.2, 0.01), 0.12 * loud);
    // Melody on the beat and sometimes in between.
    const lead = [0, ...(rand() < 0.5 ? [0.5 + swing] : []), ...(!swing && rand() < 0.2 ? [0.25, 0.75] : [])];
    lead.forEach((o) => {
      const at = t + period * o + jitter();
      add(at, 0.5, tone(440 * 2 ** ((scale[(rand() * 8) | 0] - 69) / 12), 0.25), 0.22 * loud);
      hit(at, o ? 0.7 : 1);
    });
    t += period;
    n++;
  }
  truth.sort((a, b) => a.t - b.t);
  const merged = truth.filter((e, i) => !i || e.t - truth[i - 1].t > 0.03);
  return { samples: out, sampleRate: SR, truth: merged, beats };
}

function match(found, truth, tol) {
  let j = 0; let hits = 0; const errs = [];
  for (const t of truth) {
    while (j < found.length && found[j] < t - tol) j++;
    if (j < found.length && Math.abs(found[j] - t) <= tol) { hits++; errs.push(found[j] - t); j++; }
  }
  errs.sort((a, b) => a - b);
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  return {
    recall: hits / truth.length, precision: hits / found.length,
    bias: errs[errs.length >> 1] * 1000, p50: abs[abs.length >> 1] * 1000, p95: abs[Math.floor(abs.length * 0.95)] * 1000,
  };
}
module.exports = { render, match, SR };
