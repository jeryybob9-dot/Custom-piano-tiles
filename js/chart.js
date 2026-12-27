// Lays a song out on a grid of four lanes. Every row is one step of the beat and
// holds one tile or none. The same song at the same level always gives the same
// tiles.

/**
 * step    shortest row, in seconds; the beat is split as finely as this allows
 * rate    tiles per second to aim for in an average passage
 * beat    how much a strong place in the bar outweighs a loud sound
 * jack    a lane may repeat only after this long, in seconds
 */
export const LEVELS = [
  { name: 'Easy', step: 0.29, rate: 2.0, beat: 0.9, jack: 0.42, note: 'Slow rows, mostly on the main beat' },
  { name: 'Moderate', step: 0.225, rate: 2.7, beat: 0.75, jack: 0.38, note: 'Beats and half beats, with gaps to breathe' },
  { name: 'Medium', step: 0.18, rate: 3.5, beat: 0.6, jack: 0.34, note: 'Follows the tune as well as the beat' },
  { name: 'Hard', step: 0.135, rate: 4.5, beat: 0.45, jack: 0.29, note: 'Few empty rows' },
  { name: 'Extra Hard', step: 0.115, rate: 5.6, beat: 0.36, jack: 0.25, note: 'Fast rows and long runs' },
  { name: 'Ultimate', step: 0.095, rate: 6.8, beat: 0.28, jack: 0.215, note: 'Nearly every row has a tile' },
  { name: 'Extreme', step: 0.083, rate: 8.0, beat: 0.22, jack: 0.185, note: 'Barely a gap from start to finish' },
  { name: 'Demon', step: 0.068, rate: 14, beat: 0.18, jack: 0.155, note: 'Every row the song can hold, at full speed' },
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
  score.notes.forEach(([ms, , note, vel, hand, metre], i) => {
    const t = ms / 1000;
    let e = events[events.length - 1];
    if (!e || t - e.t >= 0.028) { e = { t, p: note, hand, m: 0, vel: 0, notes: [] }; events.push(e); }
    e.notes.push(i);
    e.vel = Math.max(e.vel, vel);
    e.m = Math.max(e.m, metre / 100);
    if (hand < e.hand || (hand === e.hand && note > e.p)) { e.p = note; e.hand = hand; }
  });
  const wave = new Array(240).fill(0);
  for (const e of events) {
    e.s = Math.min(1, (e.hand === 0 ? 0.5 : 0.18) + 0.07 * Math.min(4, e.notes.length) + (e.vel - 60) / 160);
    // Notes between the tune and the bass, which can be broken off onto tiles of their own.
    const down = [...e.notes].sort((a, b) => score.notes[b][2] - score.notes[a][2]);
    e.inner = down.slice(1, down.length > 2 ? -1 : undefined);
    const k = Math.min(239, Math.floor((e.t / score.duration) * 240));
    wave[k] = Math.min(1, Math.max(wave[k], 0.25 + e.notes.length * 0.1 + (e.vel - 50) / 160));
  }
  const beats = score.beats.map((ms) => ms / 1000);
  return {
    kind: 'score', score, bpm: score.bpm, duration: score.duration, beats, energy: beats.map(() => 0.75),
    events, wave, meter: score.meter, barPhase: score.barPhase, confidence: 1,
  };
}

/** Does the song split its beats in twos or threes? */
function feel(map) {
  const { beats, events } = map;
  let two = 0;
  let three = 0;
  let b = 0;
  for (const e of events) {
    while (b + 2 < beats.length && beats[b + 1] <= e.t) b++;
    const phase = (e.t - beats[b]) / (beats[b + 1] - beats[b]);
    if (!(phase > 0.06 && phase < 0.94)) continue;
    const off = (div) => Math.abs(phase * div - Math.round(phase * div)) * 4;
    two += off(4) * e.s;
    three += off(6) * e.s;
  }
  return three < two * 0.8 ? 3 : 2;
}

/** The usual length of a beat, and whether it splits in twos or threes. */
function pulse(map) {
  const gaps = map.beats.slice(1).map((t, i) => t - map.beats[i]).sort((a, b) => a - b);
  return { beat: gaps[gaps.length >> 1] || 0.5, split: feel(map) };
}

/** How finely a level divides the beat. */
function makeRows(map, level) {
  const { step } = LEVELS[level];
  const { beat, split } = pulse(map);
  // Threes leave a wide hole between one and three rows a beat; Medium reaches across it.
  const least = step * (split === 3 && level === 2 ? 0.76 : 0.99);
  const div = [split * 4, split * 2, split].find((d) => beat / d >= least) || 1;
  // Very quick beats are grouped instead, keeping the first beat of the bar.
  let every = 1;
  if (div === 1 && beat < step * 0.99) every = map.meter === 3 ? 3 : beat * 2 >= step * 0.99 ? 2 : 4;
  return divide(map, beat, div, every);
}

/** The rows of the board: one time for each, evenly dividing the beat. */
function divide(map, beat, div, every) {
  const { beats } = map;
  const rows = [];
  for (let i = every > 1 ? map.barPhase % every : 0; i < beats.length; i += every) {
    const next = beats[i + every] ?? beats[i] + beat * every;
    const inBar = (((i - map.barPhase) % map.meter) + map.meter) % map.meter;
    for (let d = 0; d < div; d++) {
      const m = d === 0 ? (inBar === 0 ? 1 : 0.85) : d * 2 === div ? 0.55 : (d * 4) % div === 0 || (d * 3) % div === 0 ? 0.3 : 0.1;
      rows.push({ t: beats[i] + ((next - beats[i]) * d) / div, m, energy: map.energy[i] ?? 0.6 });
    }
  }
  // Notes before the first beat still need rows to land on.
  const unit = rows.length > 1 ? rows[1].t - rows[0].t : beat;
  while (rows[0].t - unit > -0.02) rows.unshift({ t: rows[0].t - unit, m: 0.3, energy: rows[0].energy });
  return { rows, unit: (beat * every) / div, perBar: Math.max(1, Math.round((div * map.meter) / every)) };
}

/** Put the best-fitting sound on each row, or a candidate to fill the row with. */
function placeSounds(map, rows, unit, level) {
  const near = Math.min(0.075, unit * 0.45);
  let k = 0;
  for (const e of map.events) {
    while (k + 1 < rows.length && Math.abs(rows[k + 1].t - e.t) <= Math.abs(rows[k].t - e.t)) k++;
    const r = rows[k];
    if (Math.abs(r.t - e.t) > near) continue; // heard as part of the tile before
    if (!r.event || e.s > r.event.s) r.event = e;
  }
  const L = LEVELS[level];
  for (const r of rows) if (r.event) r.w = r.event.s * (1 - L.beat * 0.35) + r.m * L.beat;

  if (map.kind === 'score') {
    // Open on the first note whatever its place in the bar.
    const first = map.events[0];
    const at = rows.reduce((a, r) => (Math.abs(r.t - first.t) < Math.abs(a.t - first.t) ? r : a));
    at.event = first;
    at.w = 9;
    if (level < 3) return;
    // Break chords across the empty rows that follow them.
    const most = level - 2;
    rows.forEach((r, i) => {
      if (!r.event || r.from) return;
      for (let n = 0; n < Math.min(most, r.event.inner.length) && rows[i + n + 1] && !rows[i + n + 1].event; n++) {
        const next = rows[i + n + 1];
        const held = map.events.some((e) => e.t > r.event.t && e.t < next.t + near);
        if (held) break;
        Object.assign(next, { from: r, note: r.event.inner[n], w: 0.05 + next.m * 0.1 });
      }
    });
    return;
  }

  // A recording can be picked up from any row, so empty ones may be filled.
  const enough = level === 7 ? 0.3 : level >= 5 ? 0.45 : 0.3;
  const reach = Math.ceil(0.8 / unit);
  rows.forEach((r, i) => {
    if (r.event || r.energy < enough) return;
    if (level < 5) {
      if (r.m < 0.8) return;
      for (let j = Math.max(0, i - reach); j <= Math.min(rows.length - 1, i + reach); j++) if (rows[j].event) return;
    }
    r.w = r.m * L.beat - 0.35;
  });
}

function chooseRows(map, rows, perBar, level) {
  const L = LEVELS[level];
  const sorted = rows.map((r) => r.energy).sort((a, b) => a - b);
  const mid = sorted[sorted.length >> 1] || 0.6;
  let carry = 0;
  for (let i = 0; i < rows.length; i += perBar) {
    const bar = rows.slice(i, i + perBar);
    const span = (rows[i + perBar]?.t ?? map.duration) - bar[0].t;
    const energy = bar.reduce((a, r) => a + r.energy, 0) / bar.length;
    // Quiet bars thin out and loud bars fill up, around the song's own middle.
    const swell = Math.min(1.35, Math.max(0.55, 1 + (energy - mid) * 1.3));
    let quota = L.rate * Math.max(0, span) * swell + carry;
    const pool = bar.filter((r) => r.w !== undefined).sort((a, b) => b.w - a.w || a.t - b.t);
    for (const r of pool) {
      if (quota < 0.5) break;
      if (r.from && !r.from.on) continue;
      r.on = true;
      quota -= 1;
    }
    carry = Math.max(-1, Math.min(1.5, quota)) * 0.5;
  }
}

/** Choose lanes: higher notes lean right, quick runs swap hands, neighbours never share a lane. */
function lay(rows, map, level) {
  const L = LEVELS[level];
  const picked = rows.map((r, row) => ({ r, row })).filter(({ r }) => r.on);
  const rand = random(Math.round(map.duration * 1000) + level * 7919 + picked.length);
  const pitch = [];
  picked.forEach(({ r }) => {
    pitch.push(r.event ? r.event.p : r.from ? map.score.notes[r.note][2] : pitch[pitch.length - 1] ?? 60);
  });
  const recent = [];
  let prev = -1;
  let prev2 = -1;
  let trill = 0;
  return picked.map(({ r, row }, i) => {
    const gap = i ? r.t - picked[i - 1].r.t : 9;
    const touching = i && row - picked[i - 1].row === 1;
    let lo = Infinity;
    let hi = -Infinity;
    for (let j = Math.max(0, i - 10); j <= Math.min(picked.length - 1, i + 10); j++) { lo = Math.min(lo, pitch[j]); hi = Math.max(hi, pitch[j]); }
    const want = hi - lo < 3 ? 1.5 + (pitch[i] - (hi + lo) / 2) : ((pitch[i] - lo) / (hi - lo)) * 3;
    const same = i && Math.abs(pitch[i] - pitch[i - 1]) < 0.6;
    let lane = 0;
    let low = Infinity;
    for (let n = 0; n < LANES; n++) {
      let c = Math.abs(n - want) * 0.7 + rand() * 0.35;
      if (n === prev) c += touching || gap < L.jack ? 20 : same ? 0.25 : 1.7;
      if (n === prev2 && trill >= 2) c += 1.1;
      if (gap < 0.17 && (n < 2) === (prev < 2)) c += 0.55;
      const share = recent.length ? recent.filter((x) => x === n).length / recent.length : 0.25;
      c += (share - 0.25) * 4;
      if (c < low) { low = c; lane = n; }
    }
    recent.push(lane);
    if (recent.length > 14) recent.shift();
    trill = lane === prev2 ? trill + 1 : 0;
    prev2 = prev;
    prev = lane;
    // t is the row's moment; from is where this tile's piece of the song begins.
    return { i, row, lane, t: r.t, from: r.event ? r.event.t : r.t, note: r.from ? r.note : undefined };
  });
}

/** Hand every sound to exactly one tile: the last one at or before it. */
function shareSound(tiles, map) {
  tiles.forEach((t, i) => { t.until = tiles[i + 1]?.from ?? Math.min(map.duration, t.from + 3); });
  if (map.kind !== 'score') return;
  const { notes } = map.score;
  const moved = new Set(tiles.map((t) => t.note).filter((n) => n !== undefined));
  let k = 0;
  tiles.forEach((t, i) => {
    t.notes = t.note === undefined ? [] : [[t.note, 0]];
    const end = i + 1 < tiles.length ? t.until - 0.004 : Infinity;
    for (; k < notes.length && notes[k][0] / 1000 < end; k++) {
      if (!moved.has(k)) t.notes.push([k, Math.max(0, notes[k][0] / 1000 - t.from)]);
    }
  });
}

export function buildChart(map, level) {
  const { rows, unit, perBar } = makeRows(map, level);
  placeSounds(map, rows, unit, level);
  chooseRows(map, rows, perBar, level);
  const tiles = lay(rows, map, level);
  shareSound(tiles, map);
  const span = tiles.length ? tiles[tiles.length - 1].t - tiles[0].t : 1;
  return { level, tiles, rows: rows.map((r) => r.t), unit, perBar, rate: tiles.length / Math.max(1, span), duration: map.duration };
}

/** Tiles a second to start from where the player does not choose a level. */
export const PACE = 3.6;

/**
 * A steady stream with a tile in every row, for the modes that have no levels.
 * A recording gets the division of its own beat closest to PACE. A piano piece
 * gives each tile its next note or chord, so it runs at exactly PACE.
 */
export function buildStream(map) {
  if (map.kind === 'score') {
    const unit = 1 / PACE;
    const tiles = map.events.map((e, i) => ({ i, row: i, t: i * unit, from: i * unit, until: (i + 1) * unit, notes: e.notes.map((n) => [n, 0]) }));
    return { tiles, rows: tiles.map((t) => t.t), unit, perBar: 1, rate: PACE, duration: tiles.length * unit };
  }
  const { beat, split } = pulse(map);
  const off = ([div, every]) => Math.abs(Math.log((beat * every) / div * PACE));
  const [div, every] = [[split * 4, 1], [split * 2, 1], [split, 1], [1, 1], [1, map.meter === 3 ? 3 : 2]].sort((a, b) => off(a) - off(b))[0];
  const { rows, unit, perBar } = divide(map, beat, div, every);
  const first = rows.findIndex((r) => r.t >= map.events[0].t - unit * 0.5);
  const tiles = rows.slice(first).filter((r) => r.t < map.duration - 0.2)
    .map((r, i) => ({ i, row: first + i, t: r.t, from: r.t, until: r.t + unit }));
  return { tiles, rows: rows.map((r) => r.t), unit, perBar, rate: 1 / unit, duration: map.duration };
}
