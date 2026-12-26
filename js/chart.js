// Picks tiles out of a song map. Everything here is deterministic: the same
// song at the same level always gives the same tiles.

/**
 * rate    tiles per second to aim for in an average passage
 * gap     shortest time between two rows, in seconds
 * beat    how much a strong place in the bar outweighs a loud sound
 * jack    a lane may repeat only after this long
 * travel  seconds a tile takes from the top of the board to the line
 * hit     timing windows in seconds: perfect, great, good
 */
export const LEVELS = [
  { name: 'Easy', rate: 2.0, gap: 0.29, beat: 0.9, jack: 0.42, travel: 1.5, hit: [0.075, 0.13, 0.19], note: 'Tiles on the main beat, with the odd half beat' },
  { name: 'Moderate', rate: 2.8, gap: 0.225, beat: 0.75, jack: 0.38, travel: 1.35, hit: [0.07, 0.122, 0.18], note: 'Beats and half beats' },
  { name: 'Medium', rate: 3.7, gap: 0.18, beat: 0.6, jack: 0.34, travel: 1.22, hit: [0.065, 0.115, 0.168], note: 'Follows the tune as well as the beat' },
  { name: 'Hard', rate: 4.8, gap: 0.145, beat: 0.45, jack: 0.29, travel: 1.08, hit: [0.06, 0.106, 0.156], note: 'Quick runs, with less time to see them coming' },
  { name: 'Extra Hard', rate: 6.0, gap: 0.118, beat: 0.36, jack: 0.25, travel: 0.96, hit: [0.056, 0.098, 0.145], note: 'Long runs with few places to rest' },
  { name: 'Ultimate', rate: 7.3, gap: 0.099, beat: 0.28, jack: 0.215, travel: 0.85, hit: [0.052, 0.09, 0.134], note: 'Nearly every note in the song' },
  { name: 'Extreme', rate: 8.8, gap: 0.084, beat: 0.22, jack: 0.185, travel: 0.75, hit: [0.047, 0.082, 0.124], note: 'Every note at high speed, with fast repeats' },
  { name: 'Demon', rate: 11, gap: 0.06, beat: 0.18, jack: 0.155, travel: 0.62, hit: [0.042, 0.074, 0.112], note: 'As many tiles as the song can hold, at full speed' },
];

export const LANES = 4;

function random(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Piano scores carry exact notes, so group them into the same shape a scan gives. */
export function mapFromScore(score) {
  const events = [];
  score.notes.forEach(([t, len, note, vel, hand, metre], i) => {
    const last = events[events.length - 1];
    const ev = last && t / 1000 - last.t < 0.028 ? last : null;
    const held = Math.max(0.05, (len - score.ring) / 1000);
    if (ev) {
      ev.notes.push(i);
      ev.vel = Math.max(ev.vel, vel);
      if (hand < ev.hand || (hand === ev.hand && note > ev.p)) { ev.p = note; ev.len = held; ev.hand = hand; }
      ev.m = Math.max(ev.m, metre / 100);
    } else events.push({ t: t / 1000, p: note, len: held, hand, m: metre / 100, vel, notes: [i] });
  });
  for (const e of events) {
    e.s = Math.min(1, (e.hand === 0 ? 0.5 : 0.18) + 0.07 * Math.min(4, e.notes.length) + (e.vel - 60) / 160);
    e.low = Math.min(1, e.notes.length / 4);
    // A tap plays the right hand; the left hand keeps itself going underneath.
    e.play = e.hand === 0 ? e.notes.filter((i) => score.notes[i][4] === 0) : e.notes;
    const byPitch = e.notes.map((i) => [i, score.notes[i][2]]).sort((a, b) => b[1] - a[1]);
    e.inner = byPitch.slice(1, byPitch.length > 2 ? -1 : undefined);
  }
  const beat = 60 / score.bpm;
  const beats = [];
  for (let t = 0; t < score.duration; t += beat) beats.push(t);
  const energy = beats.map(() => 0.75);
  const wave = new Array(240).fill(0);
  for (const e of events) {
    const k = Math.min(239, Math.floor((e.t / score.duration) * 240));
    wave[k] = Math.min(1, Math.max(wave[k], 0.25 + e.notes.length * 0.1 + (e.vel - 50) / 160));
  }
  return { kind: 'score', bpm: score.bpm, duration: score.duration, beats, energy, events, wave, meter: 4, barPhase: 0, confidence: 1 };
}

/** Quiet candidates on the beat grid, used only where the song leaves a hole or a level needs more. */
function gridFill(map, level) {
  const { beats, energy, events } = map;
  if (map.kind === 'score' || map.confidence < 0.35) return [];
  const out = [];
  let k = 0;
  for (let i = 0; i + 1 < beats.length; i++) {
    const span = beats[i + 1] - beats[i];
    // Demon may squeeze in the finest split its fingers allow.
    const div = level < 5 ? 1 : level === 7 && span / 8 >= LEVELS[7].gap ? 8 : 4;
    if (energy[i] < (div > 1 ? 0.5 : 0.3)) continue;
    for (let d = 0; d < div; d++) {
      const t = beats[i] + (span * d) / div;
      while (k < events.length && events[k].t < t) k++;
      const before = k > 0 ? t - events[k - 1].t : 9;
      const after = k < events.length ? events[k].t - t : 9;
      if (Math.min(before, after) < (level === 7 ? LEVELS[7].gap * 0.9 : 0.05)) continue;
      if (div === 1 && before + after < 1.6) continue;
      const near = events[after < before ? k : Math.max(0, k - 1)];
      out.push({ t, s: 0.08, m: d === 0 ? 0.6 : d * 2 === div ? 0.35 : (d * 4) % div === 0 ? 0.15 : 0.05, p: near ? near.p : 60, len: 0, low: 0, fill: true });
    }
  }
  return out;
}

/**
 * From Hard up, a piano chord can be played broken: the top note stays on its
 * moment and the inner notes follow in even steps before the next event, each
 * on a tile of its own. The bass note always stays put.
 */
function brokenChords(map, level) {
  if (map.kind !== 'score' || level < 3) return [];
  const { gap } = LEVELS[level];
  const most = level - 2;
  const out = [];
  map.events.forEach((e, i) => {
    const inner = e.inner.slice(0, most);
    const span = (map.events[i + 1]?.t ?? e.t) - e.t;
    if (!inner.length || span > 1.2) return;
    let parts = 2;
    while (parts <= inner.length && span / (parts * 2) >= gap) parts *= 2;
    if (span / parts < gap) return;
    inner.slice(0, parts - 1).forEach(([note, p], n) => {
      out.push({ t: e.t + (span * (n + 1)) / parts, s: 0.2, m: 0.1, p, len: 0, fill: true, from: e, play: [note] });
    });
  });
  return out;
}

function chooseRows(map, level) {
  const L = LEVELS[level];
  const pool = map.events.concat(gridFill(map, level), brokenChords(map, level));
  pool.sort((a, b) => a.t - b.t);
  const { beats, energy } = map;
  const sorted = [...energy].sort((a, b) => a - b);
  const mid = sorted[sorted.length >> 1] || 0.6;
  const chosen = [];
  const times = []; // kept sorted
  const bar = Math.max(2, map.meter || 4);
  const fits = (t) => {
    let a = 0;
    let b = times.length;
    while (a < b) { const m = (a + b) >> 1; if (times[m] < t) a = m + 1; else b = m; }
    if (a < times.length && times[a] - t < L.gap) return -1;
    if (a > 0 && t - times[a - 1] < L.gap) return -1;
    return a;
  };
  let k = 0;
  let carry = 0;
  const first = -(((bar - map.barPhase) % bar) + bar) % bar;
  for (let i = first; i < beats.length; i += bar) {
    const from = i <= 0 ? -1 : beats[i];
    const to = i + bar < beats.length ? beats[i + bar] : map.duration + 1;
    const group = [];
    while (k < pool.length && pool[k].t < to) { if (pool[k].t >= from) group.push(pool[k]); k++; }
    let e = 0;
    let c = 0;
    for (let j = Math.max(0, i); j < Math.min(beats.length, i + bar); j++) { e += energy[j]; c++; }
    e = c ? e / c : mid;
    // Quiet bars thin out and loud bars fill up, around the song's own middle.
    const swell = Math.min(1.35, Math.max(0.55, 1 + (e - mid) * 1.3));
    const span = Math.min(to, map.duration) - Math.max(0, from);
    let quota = L.rate * span * swell + carry;
    for (const ev of group) ev.w = ev.s * (1 - L.beat * 0.35) + ev.m * L.beat - (ev.fill ? 0.35 : 0);
    group.sort((a, b) => b.w - a.w || a.t - b.t);
    for (const ev of group) {
      if (quota < 0.5) break;
      const at = fits(ev.t);
      if (at < 0) continue;
      times.splice(at, 0, ev.t);
      chosen.push(ev);
      quota -= 1;
    }
    carry = Math.max(-1, Math.min(1.5, quota)) * 0.5;
  }
  // A broken note only makes sense after its chord, and leaves the chord's own tile.
  const kept = new Set(chosen);
  const moved = new Set();
  const rows = chosen.filter((r) => !r.from || kept.has(r.from));
  for (const r of rows) if (r.from) moved.add(r.play[0]);
  return rows
    .map((r) => (r.play && !r.from && moved.size ? { ...r, play: r.play.filter((n) => !moved.has(n)) } : r))
    .sort((a, b) => a.t - b.t);
}

function lay(rows, map, level) {
  const L = LEVELS[level];
  const rand = random(Math.round(map.duration * 1000) + level * 7919 + rows.length);

  // One tile per row, always: a row never asks for two fingers, and nothing
  // falls beside a hold.
  const tiles = [];
  const recent = [];
  let prev = -1;
  let prev2 = -1;
  let trill = 0;
  let heldLast = false;
  rows.forEach((r, i) => {
    const gap = i ? r.t - rows[i - 1].t : 9;
    const next = i + 1 < rows.length ? rows[i + 1].t - r.t : 2;
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = Math.max(0, i - 10); j <= Math.min(rows.length - 1, i + 10); j++) { lo = Math.min(lo, rows[j].p); hi = Math.max(hi, rows[j].p); }
    const want = hi - lo < 3 ? 1.5 + (r.p - (hi + lo) / 2) : ((r.p - lo) / (hi - lo)) * 3;
    const same = i && Math.abs(r.p - rows[i - 1].p) < 0.6;
    let lane = 0;
    let low = Infinity;
    for (let n = 0; n < LANES; n++) {
      let c = Math.abs(n - want) * 0.7 + rand() * 0.35;
      if (n === prev) c += gap < L.jack ? 20 : same ? 0.25 : 1.7;
      if (n === prev2 && trill >= 2) c += 1.1;
      if (gap < 0.17 && (n < 2) === (prev < 2)) c += 0.55; // swap hands in fast runs
      const share = recent.length ? recent.filter((x) => x === n).length / recent.length : 0.25;
      c += (share - 0.25) * 4;
      if (c < low) { low = c; lane = n; }
    }
    // Long notes become holds that let go before the next tile.
    const free = Math.min(next - 0.12, r.len, 3);
    const hold = next >= 0.47 && free >= 0.32 && (!heldLast || next > 1) ? free : 0;
    heldLast = hold > 0;
    const tile = { t: r.t, lane, hold };
    if (r.play) tile.play = r.play;
    tiles.push(tile);
    recent.push(lane);
    if (recent.length > 14) recent.shift();
    trill = lane === prev2 ? trill + 1 : 0;
    prev2 = prev;
    prev = lane;
  });
  return tiles;
}

export function buildChart(map, level) {
  const rows = chooseRows(map, level);
  const tiles = lay(rows, map, level);
  tiles.forEach((t, i) => { t.i = i; });
  const first = tiles.length ? tiles[0].t : 0;
  const last = tiles.length ? tiles[tiles.length - 1].t : 0;
  let peak = 0;
  for (let a = 0, b = 0; b < tiles.length; b++) {
    while (tiles[b].t - tiles[a].t > 4) a++;
    peak = Math.max(peak, (b - a + 1) / 4);
  }
  return {
    level, tiles, rate: tiles.length / Math.max(1, last - first), peak, holds: tiles.filter((t) => t.hold).length,
  };
}
