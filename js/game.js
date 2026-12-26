// The board: scrolling, drawing, touch judging and scoring.
import { LEVELS, LANES } from './chart.js';

const WAIT = 0; const DONE = 1; const MISSED = 2;
const ABOVE = 4; // rows between the top of the board and the line
const POINTS = { perfect: 100, great: 80, good: 65, off: 50 };
const LIVES = { three: 3, one: 1, none: Infinity };
const GRACE = 0.7; // seconds after losing a life before another can go
const HEAL = 50; // combo that wins a life back

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function mix(hex, amount) {
  // Tint laid over white: 0 is white, 1 is the full colour.
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.round(255 + (c - 255) * amount);
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

export class Game {
  /**
   * hooks: onHud(state), onPause(), onEnd(result), onCount(n)
   */
  constructor(canvas, audio, hooks) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d', { alpha: false });
    this.audio = audio;
    this.hooks = hooks;
    this.state = 'idle';
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    this.frame = this.frame.bind(this);
    this.bind();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  load({ song, chart, map, tint, settings, watch }) {
    Object.assign(this, { song, chart, map, tint, settings, watch });
    this.level = LEVELS[chart.level];
    this.rows = chart.rows;
    this.unit = chart.unit;
    this.tiles = chart.tiles.map((t) => ({ ...t, state: WAIT, lit: 0 }));
    this.first = this.tiles[0].t;
    this.last = this.tiles[this.tiles.length - 1].t;
    this.endAt = Math.min(map.duration, this.last + 2.2);
    // Leave a moment to get ready, a whole number of rows below the first tile.
    this.startRow = this.tiles[0].row - Math.max(2, Math.ceil(0.9 / this.unit));
    this.time = this.lead = this.timeOf(this.startRow);
    this.cursor = 0;
    this.head = 0;
    this.score = 0; this.combo = 0; this.bestCombo = 0; this.stars = 0; this.part = 0;
    this.counts = { perfect: 0, great: 0, good: 0, off: 0, missed: 0 };
    this.lives = watch ? Infinity : LIVES[settings.lives];
    this.graceUntil = -9;
    this.wrong = []; this.shade = 0; this.word = '';
    this.revived = false; this.slipped = false; this.fading = false;
    this.startLane = this.tiles[0].lane;
    this.lastTap = { lane: -1, at: -9 };
    this.resize();
    this.state = 'ready';
    this.hud();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------- geometry

  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.lane = this.w / LANES;
    // Every tile on every song and level is exactly one cell of this grid.
    this.cell = this.h / (ABOVE + 1.3);
    // The score block ends here (its height follows the iPhone's notch).
    this.veil = this.hooks.hudHeight() + 22;
    this.line = this.cell * ABOVE;
    if (this.state && this.state !== 'idle') this.draw();
  }

  /** Time of a row, carrying the grid on past both ends of the song. */
  timeOf(row) {
    const { rows, unit } = this;
    if (row < 0) return rows[0] + row * unit;
    const end = rows.length - 1;
    return row > end ? rows[end] + (row - end) * unit : rows[row];
  }

  /** Which row is on the line now, as a fraction. */
  rowNow() {
    const { rows, unit, time } = this;
    if (time <= rows[0]) return (time - rows[0]) / unit;
    const end = rows.length - 1;
    if (time >= rows[end]) return end + (time - rows[end]) / unit;
    let c = this.cursor < end && rows[this.cursor] <= time ? this.cursor : 0;
    while (rows[c + 1] <= time) c++;
    this.cursor = c;
    return c + (time - rows[c]) / (rows[c + 1] - rows[c]);
  }

  /** Middle of a row on the screen. At its moment a tile sits squarely on the line. */
  yOf(row) { return this.line - (row - this.rowNow()) * this.cell; }

  // ----------------------------------------------------------------- flow

  begin() {
    if (this.state !== 'ready') return;
    this.audio.start(this.song, this.lead, this.watch);
    this.state = 'playing';
    this.hud();
  }

  pause() {
    if (this.state === 'counting') { clearTimeout(this.counter); this.hooks.onCount(0); } else if (this.state === 'playing') {
      this.time = this.audio.position();
      this.audio.stop();
    } else return;
    this.state = 'paused';
    this.hooks.onPause();
  }

  /** Count back in, then rejoin the song a little before where it stopped. */
  resume() {
    if (this.state !== 'paused' && this.state !== 'over') return;
    this.state = 'counting';
    let n = 3;
    const step = () => {
      this.hooks.onCount(n);
      if (n === 0) {
        const from = Math.max(this.lead, this.time - Math.max(0.9, this.unit * 2));
        this.graceUntil = this.time + 1;
        this.time = from;
        this.audio.start(this.song, from, this.watch);
        this.state = 'playing';
        cancelAnimationFrame(this.raf);
        this.raf = requestAnimationFrame(this.frame);
        return;
      }
      n -= 1;
      this.counter = setTimeout(step, 550);
    };
    step();
    this.draw();
  }

  /** One second chance per run. */
  revive() {
    this.revived = true;
    this.lives = LIVES[this.settings.lives];
    this.combo = 0;
    this.shade = 0;
    this.hud();
    this.resume();
  }

  quit() {
    clearTimeout(this.counter);
    cancelAnimationFrame(this.raf);
    this.audio.stop();
    this.state = 'idle';
  }

  frame() {
    if (this.state === 'playing') this.step(this.audio.position());
    this.draw();
    if (this.state !== 'idle' && this.state !== 'paused') this.raf = requestAnimationFrame(this.frame);
  }

  step(now) {
    this.time = now;
    const { tiles } = this;
    for (let i = this.head; i < tiles.length; i++) {
      const t = tiles[i];
      if (this.watch) {
        if (t.t > now) break;
        if (t.state === WAIT) this.hit(t, now);
      } else {
        // A tile is only missed once it has slid right off the bottom.
        if (this.yOf(t.row) - this.cell / 2 < this.h) break;
        if (t.state === WAIT) this.miss(t);
        if (this.state !== 'playing') return;
      }
    }
    while (this.head < tiles.length && tiles[this.head].state !== WAIT && this.yOf(tiles[this.head].row) - this.cell > this.h) this.head++;
    const part = clamp((now - this.first) / (this.last - this.first), 0, 1);
    const stars = part >= 1 ? 3 : part >= 2 / 3 ? 2 : part >= 1 / 3 ? 1 : 0;
    if (stars > this.stars) { this.stars = stars; this.dirty = true; }
    this.part = part;
    if (this.dirty) this.hud();
    this.hooks.onProgress(part);
    if (now >= this.endAt && tiles[tiles.length - 1].state !== WAIT) this.finish(true);
    else if (now > this.endAt - 1.2 && !this.fading && tiles[tiles.length - 1].state !== WAIT) { this.fading = true; this.audio.fade(1.1); }
  }

  finish(cleared) {
    this.state = 'over';
    this.fading = false;
    const c = this.counts;
    const total = this.tiles.length;
    const result = {
      cleared, score: this.score, stars: cleared ? 3 : this.stars, counts: c, total,
      bestCombo: this.bestCombo, part: cleared ? 1 : this.part || 0,
      crown: cleared && c.missed === 0 && !this.slipped && !this.revived,
      canRevive: !cleared && !this.revived && this.settings.lives === 'three', watch: this.watch,
      practice: this.settings.lives === 'none',
    };
    if (cleared) this.audio.stop();
    setTimeout(() => { if (this.state === 'over') this.hooks.onEnd(result); }, cleared ? 250 : 1000);
  }

  // -------------------------------------------------------------- judging

  bind() {
    const c = this.canvas;
    const down = (x, y, stamp) => {
      const r = c.getBoundingClientRect();
      this.press(x - r.left, y - r.top, stamp);
    };
    // Touch events rather than pointer events: iOS delivers them soonest.
    c.addEventListener('touchstart', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) down(t.clientX, t.clientY, e.timeStamp);
    }, { passive: false });
    for (const kind of ['touchend', 'touchcancel', 'touchmove']) c.addEventListener(kind, (e) => e.preventDefault(), { passive: false });
    c.addEventListener('mousedown', (e) => down(e.clientX, e.clientY, e.timeStamp));
    const keys = { d: 0, f: 1, j: 2, k: 3 };
    window.addEventListener('keydown', (e) => {
      if (this.state === 'idle' || e.repeat || e.metaKey || e.ctrlKey) return;
      const lane = keys[e.key.toLowerCase()];
      if (this.state === 'ready' && (lane !== undefined || e.key === ' ')) { e.preventDefault(); this.audio.unlock(); this.begin(); } else if (e.key === 'Escape') this.pause();
      else if (lane !== undefined) this.press((lane + 0.5) * this.lane, this.line, e.timeStamp);
    });
  }

  press(x, y, stamp) {
    const lane = clamp(Math.floor(x / this.lane), 0, LANES - 1);
    if (this.state === 'ready') {
      if (lane === this.startLane && Math.abs(y - this.line) < this.cell) { this.audio.unlock(); this.begin(); }
      return;
    }
    if (this.state !== 'playing' || this.watch) return;
    // Judge from when the finger landed, not from when this code got to run.
    const clock = performance.now();
    const now = this.audio.position(stamp > 0 && stamp <= clock && clock - stamp < 80 ? stamp : clock);

    // Any tile on the screen can be played, early or late, so long as it is up next.
    const waiting = [];
    let found = null;
    for (let i = this.head; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      const mid = this.yOf(t.row);
      if (mid + this.cell / 2 <= 0) break;
      if (t.state !== WAIT) continue;
      waiting.push(t);
      if (t.lane !== lane) continue;
      // Fingers cross over in fast runs, so the tile after next is fine too, or one touched directly.
      if (waiting.length <= 2 || Math.abs(y - mid) <= this.cell * 0.6) found = t;
      break;
    }
    if (found) { this.lastTap = { lane, at: clock }; this.hit(found, now); return; }
    if (!waiting.length) return;
    if (lane === this.lastTap.lane && clock - this.lastTap.at < 260) return; // second bounce of the same tap
    this.wrong.push({ lane, row: Math.round(this.rowNow() + (this.line - y) / this.cell), at: clock });
    this.slipped = true;
    this.word = 'Wrong tile';
    this.hurt();
  }

  hit(t, now) {
    const off = this.watch ? 0 : Math.abs(now - t.t);
    const [p, g, ok] = this.level.hit;
    const kind = off <= p ? 'perfect' : off <= g ? 'great' : off <= ok ? 'good' : 'off';
    this.counts[kind]++;
    this.combo++;
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.score += POINTS[kind] * this.multiplier();
    if (this.combo % HEAL === 0 && this.lives < LIVES[this.settings.lives]) this.lives++;
    t.lit = performance.now();
    t.state = DONE;
    this.word = kind === 'off' ? (now < t.t ? 'Early' : 'Late') : { perfect: 'Perfect', great: 'Great', good: 'Good' }[kind];
    if (!this.watch) {
      if (this.song.buffer) this.audio.cut(this.song.buffer, t.from, t.to);
      else this.audio.strike(this.song.score.notes, t);
    }
    this.dirty = true;
  }

  miss(t) {
    t.state = MISSED;
    this.counts.missed++;
    this.word = 'Missed';
    this.hurt();
  }

  hurt() {
    this.combo = 0;
    this.dirty = true;
    if (this.time < this.graceUntil) return;
    this.graceUntil = this.time + GRACE;
    this.lives -= 1;
    if (this.lives > 0) return;
    this.hud();
    this.audio.fade(0.5);
    this.finish(false);
  }

  multiplier() { return 1 + Math.min(3, Math.floor(this.combo / 25)); }

  hud() {
    this.dirty = false;
    this.hooks.onHud({
      score: this.score, combo: this.combo, word: this.word, lives: this.lives, maxLives: this.watch ? Infinity : LIVES[this.settings.lives],
      stars: this.stars, multiplier: this.multiplier(), state: this.state,
    });
  }

  // -------------------------------------------------------------- drawing

  draw() {
    const { g, w, h, lane, line, cell } = this;
    if (!w) return;
    const clock = performance.now();
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // White keys that warm up with colour at each star.
    this.shade += (this.stars - this.shade) * (this.still.matches ? 1 : 0.04);
    const s = this.shade;
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, mix(this.tint, Math.min(0.85, s * 0.36)));
    sky.addColorStop(1, mix(this.tint, Math.min(0.4, s * 0.13)));
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);

    // The felt sits under the tiles, across the middle of the row being played.
    g.fillStyle = 'rgba(142,18,48,.09)';
    g.fillRect(0, line - cell / 2, w, cell);
    g.fillStyle = '#8e1230';
    g.fillRect(0, line - 2, w, 4);

    const now = this.rowNow();
    g.fillStyle = `rgba(0,0,0,${0.17 + s * 0.03})`;
    for (let i = 1; i < LANES; i++) g.fillRect(Math.round(i * lane) - 0.5, 0, 1, h);
    for (let row = Math.floor(now - 2); ; row++) {
      const y = line - (row + 0.5 - now) * cell;
      if (y < 0) break;
      g.fillRect(0, y - 0.5, w, 1);
    }

    const place = (row) => line - (row - now) * cell - cell / 2;
    this.wrong = this.wrong.filter((f) => clock - f.at < 700);
    for (const f of this.wrong) {
      g.globalAlpha = 1 - ((clock - f.at) / 700) ** 2;
      this.paint(f.lane, place(f.row), '#e3122d');
      g.globalAlpha = 1;
    }
    for (let i = this.head; i < (this.tiles?.length || 0); i++) {
      const t = this.tiles[i];
      const y = place(t.row);
      if (y + cell < 0) break;
      if (y > h) continue;
      if (t.state === WAIT) this.drawTile(t.lane, y);
      else if (t.state === MISSED) this.paint(t.lane, y, '#e3122d');
      else {
        // A played tile just drains to a pale trace.
        const k = clamp((clock - t.lit) / 160, 0, 1);
        g.globalAlpha = 0.85 - k * 0.67;
        this.paint(t.lane, y, k < 0.5 ? '#55555c' : '#8b8890');
        g.globalAlpha = 1;
      }
    }
    if (this.state === 'ready') this.drawStart(clock, place(this.startRow));

    // Clear sky behind the score.
    const top = g.createLinearGradient(0, 0, 0, this.veil);
    const [r, gr, b] = mix(this.tint, Math.min(0.85, s * 0.36)).match(/\d+/g);
    top.addColorStop(0, `rgba(${r},${gr},${b},.96)`);
    top.addColorStop(0.68, `rgba(${r},${gr},${b},.9)`);
    top.addColorStop(1, `rgba(${r},${gr},${b},0)`);
    g.fillStyle = top;
    g.fillRect(0, 0, w, this.veil);
  }

  paint(lane, y, fill) {
    const { g } = this;
    g.fillStyle = fill;
    g.beginPath();
    if (g.roundRect) g.roundRect(lane * this.lane + 1.5, y + 1.5, this.lane - 3, this.cell - 3, 6);
    else g.rect(lane * this.lane + 1.5, y + 1.5, this.lane - 3, this.cell - 3);
    g.fill();
  }

  drawTile(lane, y) {
    const { g, cell } = this;
    const face = g.createLinearGradient(0, y, 0, y + cell);
    face.addColorStop(0, '#38383d');
    face.addColorStop(0.14, '#151517');
    face.addColorStop(1, '#000');
    this.paint(lane, y, face);
    g.fillStyle = 'rgba(255,255,255,.2)';
    g.fillRect(lane * this.lane + 8, y + 5, this.lane - 16, 1.5);
  }

  drawStart(clock, y) {
    const { g, lane, cell } = this;
    this.paint(this.startLane, y, '#8e1230');
    const pulse = this.still.matches ? 0 : (Math.sin(clock / 300) + 1) / 2;
    g.fillStyle = '#fff';
    g.globalAlpha = 1 - pulse * 0.25;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `700 ${Math.round(clamp(lane * 0.24, 18, 30))}px Gabarito, system-ui, sans-serif`;
    g.fillText(this.watch ? 'Watch' : 'Start', (this.startLane + 0.5) * lane, y + cell / 2);
    g.globalAlpha = 1;
  }
}
