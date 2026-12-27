// The five ways to play. In the first two the board flows with the song; in
// the rest it stands still and moves up a row with each tap.

export const MODES = [
  { id: 'arcade', name: 'Arcade', flow: true, note: 'Tap along as the song plays' },
  { id: 'rush', name: 'Rush', flow: true, note: 'The song loops and keeps speeding up. Your score is the most tiles a second you reach' },
  {
    id: 'classic', name: 'Classic', note: 'Clear the tiles as fast as you can',
    options: [
      { id: '25', label: '25', tiles: 25, lanes: 4, says: '25 tiles' },
      { id: '50', label: '50', tiles: 50, lanes: 4, says: '50 tiles' },
      { id: '100', label: '100', tiles: 100, lanes: 4, says: '100 tiles' },
      { id: '5x5', label: '5×5', tiles: 50, lanes: 5, says: '50 tiles on a board five wide' },
      { id: '6x6', label: '6×6', tiles: 50, lanes: 6, says: '50 tiles on a board six wide' },
    ],
  },
  {
    id: 'zen', name: 'Zen', note: 'Tap as many tiles as you can before time runs out',
    options: [8, 15, 25, 30].map((s) => ({ id: `${s}`, label: `${s} s`, seconds: s, lanes: 4, says: `${s} seconds` })),
  },
  {
    id: 'relay', name: 'Relay', note: 'Every 50 tiles adds 8 seconds. Keep going until time runs out',
    options: [{ id: '50', label: '50', leg: 50, seconds: 8, lanes: 4, says: '50 tiles in each 8 seconds' }],
  },
];

export const modeOf = (id) => MODES.find((m) => m.id === id) || MODES[0];
export const optionOf = (mode, id) => mode.options?.find((o) => o.id === id) || mode.options?.[0];

/** Rush: how the song's speed rises, per second of play, and where it stops. */
export const RUSH = { climb: 1 / 90, top: 3 };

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
