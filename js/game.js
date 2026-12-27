// The board: scrolling, drawing, touch judging and scoring.
import { LEVELS } from './chart.js';
import { RUSH, lapOf, stepsOf } from './modes.js';

const WAIT = 0; const DONE = 1; const MISSED = 2;
const POINTS = { perfect: 100, great: 80, good: 65, off: 50 };
const LIVES = { three: 3, one: 1, none: Infinity };
const GRACE = 0.7; // seconds after losing a life before another can go
const HEAL = 50; // combo that wins a life back
const FLASH = 420; // how long a tapped tile stays lit, in milliseconds
const SPAN = 20; // Rush measures speed over this many tiles tapped in a row
const SLIDE = 0.028; // how quickly the board catches up with a tap, in seconds

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function mix(hex, amount) {
  // Tint laid over white: 0 is white, 1 is the full colour.
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.round(255 + (c - 255) * amount);
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

export class Game {
  /**
   * hooks: onHud(state), onProgress(part), onPause(), onEnd(result), onCount(n), hudHeight()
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

  /**
   * song.follow says how a recording behaves: 'aloud' plays on whatever the
   * player does, 'tapped' sounds only while they keep tapping.
   */
  load({ song, chart, map, tint, settings, watch, mode, option, best = 0 }) {
    Object.assign(this, { song, chart, map, tint, settings, watch, mode, option, best });
    this.flow = !!mode.flow;
    this.lanes = option?.lanes || 4;
    this.above = this.lanes === 6 ? 5 : 4; // rows over the one to tap
    this.score = 0; this.combo = 0; this.bestCombo = 0; this.stars = 0; this.part = 0;
    this.counts = { perfect: 0, great: 0, good: 0, off: 0, missed: 0 };
    this.wrong = []; this.shade = 0; this.word = '';
    this.revived = false; this.slipped = false; this.fading = false;
    this.lastTap = { lane: -1, at: -9 };
    this.head = 0; this.cursor = 0;
    this.speed = 1; this.topSpeed = 1; this.elapsed = 0; this.shown = '';
    this.streak = []; this.pace = 0; this.topPace = 0; this.tapped = 0;
    if (this.flow) this.loadFlow(); else this.loadSteps();
    this.startLane = this.tiles[0].lane;
    this.resize();
    this.state = 'ready';
    this.hud();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.frame);
  }

  loadFlow() {
    const { chart, map } = this;
    this.level = LEVELS[chart.level];
    this.unit = chart.unit;
    this.rows = chart.rows;
    let { tiles } = chart;
    this.lap = null;
    if (this.mode.id === 'rush') {
      this.lap = lapOf(chart, map.duration);
      const { start, count, at } = this.lap;
      tiles = tiles.filter((t) => t.row < start + count);
      this.rows = Array.from({ length: start + count }, (_, i) => at(i));
      this.lap.tiles = tiles;
      this.lap.done = 1;
    }
    this.tiles = tiles.map((t) => ({ ...t, state: WAIT, lit: 0 }));
    if (this.lap) this.addLap();
    this.first = this.tiles[0].t;
    this.last = this.tiles[this.tiles.length - 1].t;
    this.endAt = this.lap ? Infinity : Math.min(map.duration, this.last + 2.2);
    // Leave a moment to get ready, a whole number of rows below the first tile.
    this.startRow = this.tiles[0].row - Math.max(2, Math.ceil(0.9 / this.unit));
    this.time = this.lead = this.timeOf(this.startRow);
    this.lives = this.watch ? Infinity : LIVES[this.settings.lives];
    this.graceUntil = -9;
  }

  /** Rush: lay the whole loop again after itself. */
  addLap() {
    const { start, count, length, tiles, done, at } = this.lap;
    for (let i = 0; i < count; i++) this.rows.push(at(start + i) + length * done);
    const by = length * done;
    for (const t of tiles) this.tiles.push({ ...t, row: t.row + count * done, t: t.t + by, from: t.from + by, to: t.to + by, state: WAIT, lit: 0 });
    this.lap.done++;
  }

  loadSteps() {
    this.steps = stepsOf(this.map);
    this.tiles = [];
    this.view = 0; // row on show, sliding after the row to tap
    this.next = 0; // lowest tile not yet tapped
    this.leg = 1;
    this.lives = 1;
    this.musicAt = Math.max(0, this.chart.tiles[0].from - 0.02);
    this.fill();
  }

  /** Keep rows ready above the screen: one tile in each, no lane three times running. */
  fill() {
    const { tiles } = this;
    const end = this.option.tiles || Infinity;
    while (tiles.length < Math.min(end, this.next + 14)) {
      const n = tiles.length;
      let lane = Math.floor(Math.random() * this.lanes);
      if (n > 1 && tiles[n - 1].lane === lane && tiles[n - 2].lane === lane) lane = (lane + 1 + Math.floor(Math.random() * (this.lanes - 1))) % this.lanes;
      tiles.push({ row: n, lane, notes: this.steps.length ? this.steps[n % this.steps.length].notes : [], state: WAIT, lit: 0 });
    }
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
    this.box = r;
    this.lane = this.w / (this.lanes || 4);
    this.above ??= 4;
    // Every tile on every song and level is exactly one cell of this grid.
    // Rows are a whole number of screen pixels, so tiles and lines share their edges.
    this.rowPx = Math.round((this.h * this.dpr) / (this.above + 1.3));
    this.cell = this.rowPx / this.dpr;
    this.edges = Array.from({ length: (this.lanes || 4) + 1 }, (_, i) => Math.round((i * this.canvas.width) / (this.lanes || 4)));
    // The score block ends here (its height follows the iPhone's notch).
    this.veil = this.hooks.hudHeight() + 26;
    this.line = this.cell * this.above;
    this.black = this.sprite((g, w, h) => {
      const face = g.createLinearGradient(0, 0, 0, h);
      face.addColorStop(0, '#38383d');
      face.addColorStop(0.14, '#151517');
      face.addColorStop(1, '#000');
      return face;
    });
    this.red = this.sprite(() => '#e3122d');
    this.lit = this.sprite(() => '#ffc21a', '#a35a00');
    this.wash = null;
    this.felt = null;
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
    if (!this.flow) return this.view;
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
    this.startMusic(this.flow ? this.lead : this.musicAt);
    this.startedAt = performance.now();
    this.state = 'playing';
    this.hud();
  }

  startMusic(from) {
    const { song, audio } = this;
    const how = this.watch ? 'aloud' : song.buffer ? song.follow : 'silent';
    if (this.lap) {
      const { from: a, length } = this.lap;
      audio.start(song, from, { how, rate: this.speed, climb: this.speed < RUSH.top ? RUSH.climb : 0, top: RUSH.top, loop: [a, a + length] });
    } else audio.start(song, from, { how, loop: this.flow ? undefined : [0, this.map.duration] });
  }

  pause() {
    if (this.state === 'counting') { clearTimeout(this.counter); this.hooks.onCount(0); } else if (this.state === 'playing') {
      if (this.flow) this.time = this.audio.position();
      else { this.musicAt = this.audio.position(); this.elapsed = this.clockNow(); }
      if (this.lap) this.speed = this.audio.rate();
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
        if (this.flow) {
          const from = Math.max(this.lead, this.time - Math.max(0.9, this.unit * 2) * this.speed);
          this.graceUntil = this.time + 1;
          this.streak = [];
          this.time = from;
          this.startMusic(from);
        } else {
          this.startMusic(this.musicAt % this.map.duration);
          this.startedAt = performance.now() - this.elapsed * 1000;
        }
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

  frame(stamp) {
    const gap = Math.min(0.1, (stamp - (this.stamp || stamp)) / 1000);
    this.stamp = stamp;
    if (this.state === 'playing') {
      this.audio.settle();
      if (this.flow) this.step(this.audio.position(stamp)); else this.tickSteps(stamp);
    }
    if (!this.flow && this.state !== 'idle') {
      const to = Math.min(this.next, this.tiles.length - 1);
      this.view = this.still.matches ? to : to + (this.view - to) * Math.exp(-gap / SLIDE);
    }
    this.draw(stamp);
    if (this.state !== 'idle' && this.state !== 'paused') this.raf = requestAnimationFrame(this.frame);
  }

  step(now) {
    this.time = now;
    const { tiles } = this;
    if (this.lap) {
      this.speed = this.audio.rate();
      this.topSpeed = Math.max(this.topSpeed, this.speed);
      if (tiles[tiles.length - 1].t - now < this.lap.length * 0.5) this.addLap();
    }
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
    // Arcade fills the bar through the song; in Rush the board warms up on the way to double speed.
    const part = clamp(this.lap ? this.speed - 1 : (now - this.first) / (this.last - this.first), 0, 1);
    const stars = part >= 1 ? 3 : part >= 2 / 3 ? 2 : part >= 1 / 3 ? 1 : 0;
    if (stars > this.stars) { this.stars = stars; this.dirty = true; }
    this.part = part;
    if (this.dirty) this.hud();
    // Rush: how close the run is to the high score.
    this.hooks.onProgress(this.lap ? (this.best ? clamp(this.topPace / this.best, 0, 1) : 0) : part);
    if (now >= this.endAt && tiles[tiles.length - 1].state !== WAIT) this.finish(true);
    else if (now > this.endAt - 1.2 && !this.fading && tiles[tiles.length - 1].state !== WAIT) { this.fading = true; this.audio.fade(1.1); }
  }

  /** Seconds on the player's own clock in the modes that wait for taps. */
  clockNow(at = performance.now()) { return Math.max(0, (at - this.startedAt) / 1000); }

  /** Seconds allowed so far, for the modes that count down. */
  allowed() { return this.mode.id === 'relay' ? this.leg * this.option.seconds : this.option.seconds; }

  tickSteps(stamp) {
    const t = this.clockNow(stamp);
    this.elapsed = t;
    const { tiles, seconds, leg } = this.option;
    if (seconds && t >= this.allowed()) {
      this.elapsed = this.allowed();
      this.word = 'Time’s up';
      this.audio.fade(0.4);
      this.finish(true);
      return;
    }
    this.hooks.onProgress(tiles ? this.tapped / tiles : leg ? (this.tapped % leg) / leg : 1 - t / seconds);
    const big = this.big();
    if (this.dirty || big !== this.shown) { this.shown = big; this.hud(); }
  }

  finish(cleared) {
    this.state = 'over';
    this.fading = false;
    this.hud();
    const c = this.counts;
    const result = {
      cleared, elapsed: this.elapsed, tapped: this.tapped, topSpeed: this.topSpeed, pace: Math.round(this.topPace * 100) / 100, score: this.score, stars: cleared ? 3 : this.stars, counts: c,
      bestCombo: this.bestCombo, part: cleared ? 1 : this.part || 0,
      crown: cleared && c.missed === 0 && !this.slipped && !this.revived,
      canRevive: this.flow && !cleared && !this.revived && this.settings.lives === 'three', watch: this.watch,
      practice: this.flow && this.settings.lives === 'none',
    };
    if (cleared && this.flow) this.audio.stop();
    else if (cleared) this.audio.fade(0.6);
    setTimeout(() => { if (this.state === 'over') this.hooks.onEnd(result); }, cleared ? (this.flow ? 250 : 650) : 1000);
  }

  // -------------------------------------------------------------- judging

  bind() {
    const c = this.canvas;
    const down = (x, y, stamp) => {
      // The board's place is measured once: asking again here would make the
      // browser lay the page out in the middle of a tap.
      this.press(x - this.box.left, y - this.box.top, stamp);
    };
    // Touch events rather than pointer events: iOS delivers them soonest.
    c.addEventListener('touchstart', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) down(t.clientX, t.clientY, e.timeStamp);
    }, { passive: false });
    for (const kind of ['touchend', 'touchcancel', 'touchmove']) c.addEventListener(kind, (e) => e.preventDefault(), { passive: false });
    c.addEventListener('mousedown', (e) => down(e.clientX, e.clientY, e.timeStamp));
    const rowsOfKeys = { 4: 'dfjk', 5: 'df jk', 6: 'sdfjkl' };
    window.addEventListener('keydown', (e) => {
      if (this.state === 'idle' || e.repeat || e.metaKey || e.ctrlKey) return;
      const at = rowsOfKeys[this.lanes].indexOf(e.key.toLowerCase());
      const lane = at < 0 ? undefined : at;
      if (this.flow && this.state === 'ready' && (lane !== undefined || e.key === ' ')) { e.preventDefault(); this.audio.unlock(); this.begin(); } else if (e.key === 'Escape') this.pause();
      else if (lane !== undefined) this.press((lane + 0.5) * this.lane, this.line, e.timeStamp);
    });
  }

  press(x, y, stamp) {
    const lane = clamp(Math.floor(x / this.lane), 0, this.lanes - 1);
    if (!this.flow) { this.pressStep(lane, y, stamp); return; }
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

  /** Modes that wait: the lowest tile is the one to tap, wherever in its lane the finger lands. */
  pressStep(lane, y, stamp) {
    if (this.state === 'ready') {
      if (lane !== this.tiles[0].lane) return;
      this.audio.unlock();
      this.begin();
    }
    if (this.state !== 'playing') return;
    const clock = performance.now();
    const at = stamp > 0 && stamp <= clock && clock - stamp < 80 ? stamp : clock;
    if (this.option.seconds && this.clockNow(at) >= this.allowed()) return;
    let t = this.tiles[this.next];
    if (!t) return;
    if (t.lane !== lane) {
      // Two thumbs can land in the wrong order, so the row above also counts if touched directly.
      const above = this.tiles[this.next + 1];
      const direct = above && above.state === WAIT && above.lane === lane && Math.abs(y - this.yOf(above.row)) <= this.cell * 0.6;
      if (!direct) {
        if (lane === this.lastTap.lane && clock - this.lastTap.at < 90) return; // the same finger bouncing
        this.wrong.push({ lane, row: this.next, at: clock });
        this.elapsed = this.clockNow(at);
        this.word = 'Wrong tile';
        this.audio.fade(0.4);
        this.finish(false);
        return;
      }
      t = above;
    }
    this.lastTap = { lane, at: clock };
    t.state = DONE;
    t.lit = clock;
    if (this.song.buffer) this.audio.open(0.7); else this.audio.strike(this.song.score.notes, t);
    this.tapped++;
    while (this.tiles[this.next]?.state === DONE) this.next++;
    this.head = Math.max(0, this.next - 3);
    this.dirty = true;
    const { leg, tiles } = this.option;
    if (leg && this.tapped === leg * this.leg) this.leg++;
    if (tiles && this.tapped === tiles) {
      this.elapsed = this.clockNow(at);
      this.finish(true);
    } else this.fill();
  }

  /**
   * Rush score: tiles a second over the last unbroken run of taps. The clock
   * used is the slower of the player's and the song's, so tapping a few tiles
   * early cannot pass for speed.
   */
  measure(t) {
    const { streak } = this;
    streak.push({ at: performance.now() / 1000, t: t.t, speed: this.speed });
    if (streak.length > SPAN) streak.shift();
    const a = streak[0];
    const b = streak[streak.length - 1];
    if (streak.length < 5) return;
    const played = Math.abs(b.at - a.at);
    const written = (b.t - a.t) / ((a.speed + b.speed) / 2);
    this.pace = (streak.length - 1) / Math.max(played, written);
    if (streak.length === SPAN) this.topPace = Math.max(this.topPace, this.pace);
  }

  hit(t, now) {
    // Measured in real time, so Rush is no stricter at speed.
    const off = this.watch ? 0 : Math.abs(now - t.t) / this.speed;
    const [p, g, ok] = this.level.hit;
    const kind = off <= p ? 'perfect' : off <= g ? 'great' : off <= ok ? 'good' : 'off';
    this.counts[kind]++;
    this.combo++;
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.score += POINTS[kind] * this.multiplier();
    if (this.combo % HEAL === 0 && this.lives < LIVES[this.settings.lives]) this.lives++;
    t.lit = performance.now();
    t.state = DONE;
    this.tapped++;
    if (this.lap) this.measure(t);
    this.word = kind === 'off' ? (now < t.t ? 'Early' : 'Late') : { perfect: 'Perfect', great: 'Great', good: 'Good' }[kind];
    if (!this.watch) {
      if (this.song.buffer) this.audio.open(Math.max(0.35, (t.to - now) / this.speed + 0.3));
      else this.audio.strike(this.song.score.notes, t, this.speed);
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
    this.streak = [];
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

  /** The large figure at the top: points, speed in Rush, or the clock. */
  big() {
    if (this.lap) return this.pace.toFixed(2);
    if (this.flow) return this.score.toLocaleString();
    const { seconds } = this.option;
    return seconds ? Math.max(0, this.allowed() - this.elapsed).toFixed(1) : this.elapsed.toFixed(1);
  }

  notes() {
    if (this.lap) {
      if (this.best && this.topPace > this.best) return ['Tiles a second', `New high, ${this.topPace.toFixed(2)}`];
      return ['Tiles a second', this.best ? `High score ${this.best.toFixed(2)}` : ''];
    }
    if (this.flow) {
      const times = this.multiplier() > 1 ? `, ×${this.multiplier()}` : '';
      return [this.word, this.combo > 4 ? `${this.combo} in a row${times}` : ''];
    }
    const { tiles, leg } = this.option;
    if (tiles) return [`${this.tapped} of ${tiles}`, ''];
    if (leg) return [`${this.tapped % leg} of ${leg}`, `${this.tapped} in all`];
    return [`${this.tapped} ${this.tapped === 1 ? 'tile' : 'tiles'}`, ''];
  }

  hud() {
    this.dirty = false;
    this.hooks.onHud({
      big: this.big(), notes: this.notes(), lives: this.lives, maxLives: this.watch || !this.flow ? 0 : LIVES[this.settings.lives],
      stars: this.stars, state: this.state,
    });
  }

  // -------------------------------------------------------------- drawing

  /** Draw one tile once, then stamp it: far cheaper than shaping it every frame. */
  sprite(fill, rim) {
    const c = document.createElement('canvas');
    c.width = Math.round((this.lane - 3) * this.dpr);
    c.height = Math.round((this.cell - 3) * this.dpr);
    const g = c.getContext('2d');
    g.fillStyle = fill(g, c.width, c.height);
    g.beginPath();
    if (g.roundRect) g.roundRect(0, 0, c.width, c.height, 5 * this.dpr); else g.rect(0, 0, c.width, c.height);
    g.fill();
    if (rim) { g.clip(); g.strokeStyle = rim; g.lineWidth = 6 * this.dpr; g.stroke(); return c; }
    if (typeof g.fillStyle !== 'string') {
      g.fillStyle = 'rgba(255,255,255,.2)';
      g.fillRect(6.5 * this.dpr, 3.5 * this.dpr, c.width - 13 * this.dpr, 1.5 * this.dpr);
    }
    return c;
  }

  /** Fill one cell. y is the cell's top in screen pixels; size 1 is the full cell, never more. */
  tileAt(image, lane, y, size = 1) {
    const gap = Math.max(1, Math.round(this.dpr));
    const x = this.edges[lane] + gap;
    const w = this.edges[lane + 1] - this.edges[lane] - gap * 2;
    const h = this.rowPx - gap * 2;
    const dx = Math.round((w * (1 - size)) / 2);
    const dy = Math.round((h * (1 - size)) / 2);
    this.g.drawImage(image, x + dx, y + gap + dy, w - dx * 2, h - dy * 2);
  }

  /** Background colours only change as stars are won. */
  washes(s) {
    if (this.wash?.s === s && this.wash.tint === this.tint) return this.wash;
    const { g, h, veil } = this;
    const upper = mix(this.tint, Math.min(0.85, s * 0.36));
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, upper);
    sky.addColorStop(1, mix(this.tint, Math.min(0.4, s * 0.13)));
    const top = g.createLinearGradient(0, 0, 0, veil);
    const rgb = upper.slice(4, -1);
    top.addColorStop(0, `rgba(${rgb},.97)`);
    top.addColorStop(0.8, `rgba(${rgb},.95)`);
    top.addColorStop(1, `rgba(${rgb},0)`);
    this.wash = { s, tint: this.tint, sky, top };
    return this.wash;
  }

  draw(clock = performance.now()) {
    const { g, w, h, line, cell } = this;
    if (!w || !this.tiles) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // White keys that warm up with colour at each star.
    this.shade += (this.stars - this.shade) * (this.still.matches ? 1 : 0.04);
    if (Math.abs(this.stars - this.shade) < 0.01) this.shade = this.stars;
    const s = this.shade;
    const wash = this.washes(s);
    g.fillStyle = wash.sky;
    g.fillRect(0, 0, w, h);

    // The grid and the tiles are placed from one number, in whole screen
    // pixels, so a tile always sits exactly inside its square.
    const { rowPx, dpr } = this;
    const pw = this.canvas.width;
    const ph = this.canvas.height;
    const base = Math.round((line + this.rowNow() * cell) * dpr - rowPx / 2);
    const place = (row) => base - row * rowPx;
    g.setTransform(1, 0, 0, 1, 0, 0);

    // Where nothing flows, mark the row to tap. It is a row of the grid and moves with it.
    if (!this.flow && this.state !== 'over') { g.fillStyle = 'rgba(142,18,48,.09)'; g.fillRect(0, place(Math.min(this.next, this.tiles.length - 1)), pw, rowPx); }

    const thick = Math.max(1, Math.round(dpr));
    const half = Math.floor(thick / 2);
    g.fillStyle = `rgba(0,0,0,${0.3 + s * 0.04})`;
    for (let i = 1; i < this.lanes; i++) g.fillRect(this.edges[i] - half, 0, thick, ph);
    for (let y = base % rowPx; y < ph; y += rowPx) g.fillRect(0, y - half, pw, thick);

    // The line is for keeping time, so it is only there when the board flows.
    if (this.flow) { g.fillStyle = '#8e1230'; g.fillRect(0, Math.round((line - 2) * dpr), pw, Math.round(4 * dpr)); }

    this.wrong = this.wrong.filter((f) => clock - f.at < 700);
    for (const f of this.wrong) {
      g.globalAlpha = clamp(1 - ((clock - f.at) / 700) ** 2, 0, 1);
      this.tileAt(this.red, f.lane, place(f.row));
      g.globalAlpha = 1;
    }
    for (let i = this.head; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      const y = place(t.row);
      if (y + rowPx < 0) break;
      if (y > ph) continue;
      if (t.state === MISSED) this.tileAt(this.red, t.lane, y);
      else if (t.state === WAIT) this.tileAt(this.black, t.lane, y);
      else this.drawTapped(t, y, clock);
    }
    if (this.state === 'ready') this.drawStart(clock, place(this.flow ? this.startRow : 0));

    // Clear sky behind the score.
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = wash.top;
    g.fillRect(0, 0, w, this.veil);
  }

  /**
   * A tapped tile lights up gold and gives, like a key going down, then settles
   * to a pale gold square. It all stays inside the tile's own cell.
   */
  drawTapped(t, y, clock) {
    const { g } = this;
    const k = clamp((clock - t.lit) / FLASH, 0, 1);
    const give = this.still.matches ? 0 : Math.sin(Math.min(1, k * 2.4) * Math.PI) * 0.12;
    const fade = clamp((k - 0.3) / 0.7, 0, 1);
    g.globalAlpha = 0.3 + 0.7 * (1 - fade) ** 1.5;
    this.tileAt(this.lit, t.lane, y, 1 - give);
    g.globalAlpha = 1;
  }

  drawStart(clock, y) {
    const { g, lane, dpr } = this;
    this.felt ??= this.sprite(() => '#8e1230');
    this.tileAt(this.felt, this.startLane, y);
    const pulse = this.still.matches ? 0 : (Math.sin(clock / 300) + 1) / 2;
    g.fillStyle = '#fff';
    g.globalAlpha = 1 - pulse * 0.25;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `700 ${Math.round(clamp(lane * 0.24, 18, 30) * dpr)}px Gabarito, system-ui, sans-serif`;
    g.fillText(this.watch ? 'Watch' : 'Start', (this.edges[this.startLane] + this.edges[this.startLane + 1]) / 2, y + this.rowPx / 2);
    g.globalAlpha = 1;
  }
}
