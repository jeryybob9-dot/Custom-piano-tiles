// The ways to play, following the original game. In the "flow" modes the board
// moves with the song; in the rest it stands still and moves down a row with
// each tap. In all of them one mistake ends the run.
//
// Only Arcade has a difficulty slider. Classic, Zen and Relay go as fast as the
// player does, and Rush and Arcade+ start everyone at the same pace and speed up.

export const MODES = [
  {
    id: 'classic', name: 'Classic', color: '#1b1b1b', note: 'Clear the tiles as fast as you can.',
    options: [
      { id: '25', label: '25', tiles: 25 },
      { id: '50', label: '50', tiles: 50 },
      { id: '100', label: '100', tiles: 100 },
      { id: 'pro', label: 'Pro', tiles: 50, pro: true, note: '50, never the same lane twice' },
      { id: '5x5', label: '5×5', tiles: 50, lanes: 5 },
      { id: '6x6', label: '6×6', tiles: 50, lanes: 6 },
    ],
  },
  {
    id: 'arcade', name: 'Arcade', color: '#1f6fe0', flow: true, slider: true, note: 'Tap as many as you can. There is no end.',
    options: [
      { id: 'normal', label: 'Normal', note: 'The song at its own speed, a little faster each time round.' },
      { id: 'faster', label: 'Faster', speed: 1.25, note: 'The song runs a quarter faster from the start.' },
      { id: 'reverse', label: 'Reverse', flip: true, note: 'Tiles rise from the bottom.' },
    ],
  },
  {
    id: 'zen', name: 'Zen', color: '#6b3fd4', note: 'Tap as many as you can before time runs out.',
    options: [
      ...[8, 15, 25, 30, 60].map((s) => ({ id: `${s}`, label: `${s}″`, seconds: s })),
      { id: 'pro', label: 'Pro', seconds: 30, pro: true, note: '30″, never the same lane twice' },
    ],
  },
  {
    id: 'rush', name: 'Rush', color: '#c8410b', flow: true, climb: 0.06, top: 20, note: 'Starts slow and never stops speeding up. How many tiles a second can you reach?',
    options: [
      { id: 'normal', label: 'Normal' },
      { id: 'reverse', label: 'Reverse', flip: true, note: 'Tiles rise from the bottom' },
      { id: 'pro', label: 'Pro', pro: true, note: 'Never the same lane twice' },
    ],
  },
  {
    // The less time there is, the more often tiles stack up in one lane.
    id: 'relay', name: 'Relay', color: '#0c7d72', note: 'Tap 50 tiles in time to win more time for the next 50.',
    options: [
      { id: '50', label: '8″', leg: 50, seconds: 8, run: 0.45 },
      { id: '10', label: '10″', leg: 50, seconds: 10, run: 0.35 },
      { id: '12', label: '12″', leg: 50, seconds: 12, run: 0.25 },
    ],
  },
  {
    id: 'plus', name: 'Arcade+', color: '#b3246b', flow: true, climb: 0.02, top: 12, shuffle: true, note: 'Arcade with a twist.',
    options: [
      { id: 'bomb', label: 'Bomb', note: 'Never tap a skull' },
      { id: 'lightning', label: 'Lightning', note: 'The lights go out' },
      { id: 'mist', label: 'Mist', note: 'Fog hides some rows' },
      { id: 'cloudy', label: 'Cloudy', note: 'Clouds drift across' },
      { id: 'unstable', label: 'Unstable', note: 'Fast, slow, fast' },
      { id: 'rotation', label: 'Rotation', note: 'The board turns over' },
      { id: 'shaky', label: 'Shaky', note: 'A jolt moves the tiles' },
      { id: 'change', label: 'Change', note: 'Tiles jump once' },
      { id: 'shift', label: 'Shift', note: 'Tiles hop side to side' },
      { id: '5x5', label: '5×5', lanes: 5 },
      { id: '6x6', label: '6×6', lanes: 6 },
    ],
  },
];

export const modeOf = (id) => MODES.find((m) => m.id === id) || MODES[1];
export const optionOf = (mode, id) => mode.options.find((o) => o.id === id) || mode.options[0];

/** Arcade: how much faster each time round is than the last. */
export const LAP_GAIN = 1.1;

/** One tap for each note or chord of a piano piece, in order. */
export const stepsOf = (map) => (map.kind === 'score' ? map.events.map((e) => ({ notes: e.notes.map((n) => [n, 0]) })) : []);

/**
 * The stretch of a chart that can repeat without a stumble: whole bars, from
 * the first tile to as near the last as the song allows.
 */
export function lapOf(chart, duration = chart.duration) {
  const { rows, tiles, unit, perBar } = chart;
  const at = (r) => (r < rows.length ? rows[r] : rows[rows.length - 1] + (r - rows.length + 1) * unit);
  const start = tiles[0].row;
  const size = tiles[tiles.length - 1].row + 1 - start;
  let bars = Math.ceil(size / perBar);
  while (bars > 1 && at(start + bars * perBar) > duration + 1e-6) bars--;
  const count = bars * perBar;
  return { start, count, from: at(start), length: at(start + count) - at(start), at };
}

/**
 * Deals lanes one at a time. Now and then the same lane comes again, up to four
 * in a row; run is how often. Pro boards never repeat a lane.
 */
export function dealer({ lanes = 4, pro = false, run = 0.28 } = {}, rand = Math.random) {
  let last = -1;
  let count = 0;
  return () => {
    if (last >= 0 && !pro && count < 4 && rand() < run) { count++; return last; }
    let lane = Math.floor(rand() * (last < 0 ? lanes : lanes - 1));
    if (last >= 0 && lane >= last) lane++;
    last = lane;
    count = 1;
    return lane;
  };
}

/** Bomb: every so often the tile in a row is one to leave alone. */
export function addBombs(tiles, rand = Math.random) {
  let last = 3;
  return tiles.map((t, i) => {
    if (i - last < 5 || rand() > 0.22) return t;
    last = i;
    return { ...t, bomb: true };
  });
}

/** Change: about a third of the tiles jump once to another lane. Shift: they hop between two all the way down. */
export function addMoves(tiles, key, rand = Math.random) {
  return tiles.map((t, i) => {
    if (i < 3 || rand() > 0.35) return t;
    let other = Math.floor(rand() * 3);
    if (key === 'swing') other = t.lane === 0 ? 1 : t.lane === 3 ? 2 : t.lane + (rand() < 0.5 ? 1 : -1);
    else if (other >= t.lane) other++;
    return { ...t, [key]: other };
  });
}

/** Mist: some rows are covered until they come close, never two together. */
export function addFog(tiles, rand = Math.random) {
  let last = 2;
  return tiles.map((t, i) => {
    if (i - last < 2 || rand() > 0.4) return t;
    last = i;
    return { ...t, fog: true };
  });
}
