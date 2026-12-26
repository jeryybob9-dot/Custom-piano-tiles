// Picks tiles out of a song map. Everything here is deterministic: the same
// song at the same level always gives the same tiles.

/**
 * rate    tiles per second to aim for in an average passage
 * gap     shortest time between two rows, in seconds
 * beat    how much a strong place in the bar outweighs a loud sound
 * chord   share of rows that become doubles; triple likewise
 * jack    a lane may repeat only after this long
 * travel  seconds a tile takes from the top of the board to the line
 * hit     timing windows in seconds: perfect, great, good
 */
export const LEVELS = [
  { name: 'Easy', rate: 2.0, gap: 0.29, beat: 0.9, chord: 0, triple: 0, jack: 0.42, travel: 1.5, hit: [0.075, 0.13, 0.19], note: 'Tiles on the main beat, with the odd half beat' },
  { name: 'Moderate', rate: 2.8, gap: 0.225, beat: 0.75, chord: 0.02, triple: 0, jack: 0.38, travel: 1.35, hit: [0.07, 0.122, 0.18], note: 'Beats and half beats, now and then a double' },
  { name: 'Medium', rate: 3.7, gap: 0.18, beat: 0.6, chord: 0.05, triple: 0, jack: 0.34, travel: 1.22, hit: [0.065, 0.115, 0.168], note: 'Follows the tune as well as the beat' },
  { name: 'Hard', rate: 4.8, gap: 0.145, beat: 0.45, chord: 0.09, triple: 0, jack: 0.29, travel: 1.08, hit: [0.06, 0.106, 0.156], note: 'Quick runs and regular doubles' },
  { name: 'Extra Hard', rate: 6.0, gap: 0.118, beat: 0.36, chord: 0.14, triple: 0, jack: 0.25, travel: 0.96, hit: [0.056, 0.098, 0.145], note: 'Long runs with few places to rest' },
  { name: 'Ultimate', rate: 7.3, gap: 0.099, beat: 0.28, chord: 0.19, triple: 0, jack: 0.215, travel: 0.85, hit: [0.052, 0.09, 0.134], note: 'Nearly every note in the song' },
  { name: 'Extreme', rate: 8.8, gap: 0.084, beat: 0.22, chord: 0.25, triple: 0.02, jack: 0.185, travel: 0.75, hit: [0.047, 0.082, 0.124], note: 'Every note, stacked doubles, fast repeats' },
  { name: 'Demon', rate: 10.6, gap: 0.069, beat: 0.18, chord: 0.29, triple: 0.05, jack: 0.155, travel: 0.65, hit: [0.042, 0.074, 0.112], note: 'More than the song asks for. Bring four fingers' },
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
  const div = level >= 5 ? 4 : 1;
  const out = [];
  let k = 0;
  for (let i = 0; i + 1 < beats.length; i++) {
    if (energy[i] < (div === 4 ? 0.5 : 0.3)) continue;
    const span = beats[i + 1] - beats[i];
    for (let d = 0; d < div; d++) {
      const t = beats[i] + (span * d) / div;
      while (k < events.length && events[k].t < t) k++;
      const before = k > 0 ? t - events[k - 1].t : 9;
      const after = k < events.length ? events[k].t - t : 9;
      if (Math.min(before, after) < 0.05) continue;
      if (div === 1 && before + after < 1.6) continue;
      const near = events[after < before ? k : Math.max(0, k - 1)];
      out.push({ t, s: 0.08, m: d === 0 ? 0.6 : d === 2 ? 0.35 : 0.15, p: near ? near.p : 60, len: 0, low: 0, fill: true });
    }
  }
  return out;
}

function chooseRows(map, level) {
  const L = LEVELS[level];
  const pool = map.events.concat(gridFill(map, level));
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
  return chosen.sort((a, b) => a.t - b.t);
}

function lay(rows, map, level) {
  const L = LEVELS[level];
  const rand = random(Math.round(map.duration * 1000) + level * 7919 + rows.length);

  // The most accented rows, if they have room around them, become doubles.
  // Songs too slow to fill the level get more doubles instead.
  const room = Math.max(L.gap * 1.25, 0.165 - level * 0.009);
  const span = rows.length ? rows[rows.length - 1].t - rows[0].t : 1;
  const thin = Math.min(2.2, Math.max(1, (L.rate * 0.95) / (rows.length / Math.max(1, span))));
  const accents = rows
    .map((r, i) => ({ i, a: 0.5 * r.s + 0.3 * r.m + 0.3 * (r.low || 0) + rand() * 0.05 }))
    .filter(({ i }) => !rows[i].fill
      && (i === 0 || rows[i].t - rows[i - 1].t >= room)
      && (i === rows.length - 1 || rows[i + 1].t - rows[i].t >= room))
    .sort((a, b) => b.a - a.a);
  const size = new Map();
  accents.slice(0, Math.round(rows.length * Math.min(0.7, L.chord * thin))).forEach(({ i }) => size.set(i, 2));
  accents.slice(0, Math.round(rows.length * L.triple * thin)).forEach(({ i }) => size.set(i, 3));

  const tiles = [];
  const recent = [];
  let prev = [];
  let prev2 = -1;
  let trill = 0;
  let heldLast = false;
  let busy = { lane: -1, until: -1 }; // a hold that carries on under other taps
  rows.forEach((r, i) => {
    const gap = i ? r.t - rows[i - 1].t : 9;
    const next = i + 1 < rows.length ? rows[i + 1].t - r.t : 2;
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = Math.max(0, i - 10); j <= Math.min(rows.length - 1, i + 10); j++) { lo = Math.min(lo, rows[j].p); hi = Math.max(hi, rows[j].p); }
    const want = hi - lo < 3 ? 1.5 + (r.p - (hi + lo) / 2) : ((r.p - lo) / (hi - lo)) * 3;
    const same = i && Math.abs(r.p - rows[i - 1].p) < 0.6;
    const cost = (lane, taken) => {
      let c = Math.abs(lane - want) * 0.7 + rand() * 0.35;
      if (lane === busy.lane && r.t < busy.until) c += 40;
      if (prev.includes(lane)) c += gap < L.jack ? 20 : same ? 0.25 : 1.7;
      if (lane === prev2 && trill >= 2) c += 1.1;
      if (gap < 0.17 && prev.length === 1 && (lane < 2) === (prev[0] < 2)) c += 0.55;
      const share = recent.length ? recent.filter((x) => x === lane).length / recent.length : 0.25;
      c += (share - 0.25) * 4;
      if (taken.length && (lane < 2) === (taken[0] < 2)) c += 0.6; // one finger per hand
      return c;
    };
    const lanes = [];
    const under = r.t < busy.until;
    for (let n = 0; n < (under ? 1 : size.get(i) || 1); n++) {
      let best = -1;
      let low = Infinity;
      for (let lane = 0; lane < LANES; lane++) {
        if (lanes.includes(lane)) continue;
        const c = cost(lane, lanes);
        if (c < low) { low = c; best = lane; }
      }
      if (best < 0 || (n > 0 && low > 15)) break;
      lanes.push(best);
    }
    // Long notes become holds: over the whole gap when the finger is free, or
    // from Medium up sometimes held by one hand while the other keeps tapping.
    let long = 0;
    if (lanes.length === 1 && !under) {
      const free = Math.min(next - 0.12, r.len, 3);
      if (next >= 0.47 && free >= 0.32 && (!heldLast || next > 1)) long = free;
      else if (level >= 2 && r.len >= 0.55 && r.m >= 0.55 && r.t - busy.until > 1.5 && rand() < 0.45) {
        long = Math.min(r.len, 1.6);
        busy = { lane: lanes[0], until: r.t + long + L.jack };
      }
    }
    heldLast = long > 0;
    lanes.forEach((lane, n) => {
      const tile = { t: r.t, lane, hold: long, row: i };
      if (n === 0 && r.play) tile.play = r.play;
      tiles.push(tile);
      recent.push(lane);
      if (recent.length > 14) recent.shift();
    });
    trill = lanes[0] === prev2 ? trill + 1 : 0;
    prev2 = prev[0] ?? -1;
    prev = lanes;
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
    level, tiles, rows: rows.length, rate: tiles.length / Math.max(1, last - first), peak, holds: tiles.filter((t) => t.hold).length,
  };
}
