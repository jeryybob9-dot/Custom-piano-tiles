// The ways to play. In the "flow" modes the board moves with the song; in the
// rest it stands still and moves down a row with each tap. In all of them one
// mistake ends the run.

const plus = (id, label, note) => ({ id, label, note, says: label });

export const MODES = [
  {
    id: 'classic', name: 'Classic', color: '#1b1b1b', note: 'Clear the tiles as fast as you can.',
    options: [
      { id: '25', label: '25', tiles: 25, lanes: 4 },
      { id: '50', label: '50', tiles: 50, lanes: 4 },
      { id: '100', label: '100', tiles: 100, lanes: 4 },
      { id: '200', label: '200', tiles: 200, lanes: 4 },
      { id: '5x5', label: '5×5', tiles: 50, lanes: 5 },
      { id: '6x6', label: '6×6', tiles: 50, lanes: 6 },
    ],
  },
  { id: 'arcade', name: 'Arcade', color: '#1f6fe0', flow: true, note: 'Tap as many as you can. Each time round, the song gets faster.' },
  {
    id: 'zen', name: 'Zen', color: '#6b3fd4', note: 'Tap as many as you can before time runs out.',
    options: [8, 15, 25, 30].map((s) => ({ id: `${s}`, label: `${s}″`, seconds: s, lanes: 4 })),
  },
  { id: 'rush', name: 'Rush', color: '#c8410b', flow: true, note: 'It never stops speeding up. How many tiles a second can you reach?' },
  {
    id: 'relay', name: 'Relay', color: '#0c7d72', note: 'Every 50 tiles buys 8 more seconds.',
    options: [{ id: '50', label: 'Start', leg: 50, seconds: 8, lanes: 4 }],
  },
  {
    id: 'plus', name: 'Arcade+', color: '#b3246b', flow: true, note: 'Arcade with a twist.',
    options: [
      plus('bomb', 'Bomb', 'Let the bombs go by. Tap one and it’s over.'),
      plus('mist', 'Mist', 'Tiles stay hidden until they are close.'),
      plus('shift', 'Shift', 'Tiles with an arrow jump to another lane.'),
    ],
  },
];

export const modeOf = (id) => MODES.find((m) => m.id === id) || MODES[1];
export const optionOf = (mode, id) => mode.options?.find((o) => o.id === id) || mode.options?.[0];

/** Rush: how the song's speed rises, per second of play, and where it stops. */
export const RUSH = { climb: 1 / 90, top: 3 };
/** Arcade: how much faster each time round is than the last. */
export const LAP_GAIN = 1.1;

/** One tap for each note or chord of a piano piece, in order. */
export const stepsOf = (map) => (map.kind === 'score' ? map.events.map((e) => ({ notes: e.notes.map((n) => [n, 0]) })) : []);

/**
 * The stretch of a chart that can repeat without a stumble: whole bars, from
 * the first tile to as near the last as the song allows.
 */
export function lapOf(chart, duration) {
  const { rows, tiles, unit, perBar } = chart;
  const at = (r) => (r < rows.length ? rows[r] : rows[rows.length - 1] + (r - rows.length + 1) * unit);
  const start = tiles[0].row;
  const size = tiles[tiles.length - 1].row + 1 - start;
  let bars = Math.ceil(size / perBar);
  while (bars > 1 && at(start + bars * perBar) > duration) bars--;
  const count = bars * perBar;
  return { start, count, from: at(start), length: at(start + count) - at(start), at };
}

/**
 * Bomb: rows that would be empty may hold a bomb instead. Where a level leaves
 * too few empty rows, a tile now and then becomes the bomb. Never two in a row,
 * and never more than one thing in a row.
 */
export function addBombs(tiles, start, count, rand = Math.random) {
  const used = new Set(tiles.map((t) => t.row));
  const empty = [];
  for (let r = start + 4; r < start + count; r++) if (!used.has(r)) empty.push(r);
  const out = tiles.map((t) => ({ ...t }));
  let last = start;
  if (empty.length >= count * 0.08) {
    for (const row of empty) {
      if (row - last < 3 || rand() > 0.4) continue;
      out.push({ row, lane: Math.floor(rand() * 4), bomb: true });
      last = row;
    }
  } else {
    out.forEach((t, i) => {
      if (i < 4 || t.row - last < 9 || rand() > 0.3) return;
      t.bomb = true;
      last = t.row;
    });
  }
  return out.sort((a, b) => a.row - b.row);
}

/** Shift: about a third of the tiles hop to another lane on the way down. */
export function addShifts(tiles, rand = Math.random) {
  return tiles.map((t, i) => {
    if (i < 3 || rand() > 0.35) return { ...t };
    const to = t.lane;
    let lane = Math.floor(rand() * 3);
    if (lane >= to) lane++;
    return { ...t, lane, to };
  });
}
