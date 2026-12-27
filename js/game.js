// The board: moving, drawing, touch and scoring.
import { LAP_GAIN, RUSH, addBombs, addShifts, lapOf, stepsOf } from './modes.js';

const WAIT = 0; const DONE = 1; const PASSED = 2;
const SPAN = 20; // Rush measures speed over this many tiles
const SLIDE = 0.028; // how quickly a waiting board catches up with a tap, in seconds
const FLASH = 300; // how long a tapped tile stays lit, in milliseconds
const HOP = 2.6; // rows above the line where a shifting tile jumps

const C = { white: '#fdfdfd', grid: '#85858a', done: '#c3c3c8', lit: '#19a5ff', wrong: '#f0372c', start: '#ffd23f', finish: '#2fbf5b', score: '#f0372c', small: '#4a4a50' };
const FONT = 'Figtree, system-ui, sans-serif';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class Game {
  /** hooks: onPause(), onEnd(result), onCount(n), top() */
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
   * player does, 'tapped' sounds only while they keep tapping. best is the
   * score to beat and colors the tile colours to deal out.
   */
  load({ song, chart, map, watch, mode, option, best = 0, colors = ['#1b1b1b'] }) {
    Object.assign(this, { song, chart, map, watch, mode, option, best, colors });
    this.flow = !!mode.flow;
    this.lanes = option?.lanes || 4;
    this.tapped = 0;
    this.head = 0; this.cursor = 0;
    this.speed = 1; this.topSpeed = 1; this.laps = 1; this.elapsed = 0;
    this.streak = []; this.pace = 0; this.topPace = 0;
    this.fail = null; this.message = null;
    this.lastTap = { lane: -1, at: -9 };
    if (this.flow) this.loadFlow(); else this.loadSteps();
    this.firstRow = this.tiles[0].row;
    this.resize();
    this.state = 'ready';
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.frame);
  }

  color() { return this.colors[Math.floor(Math.random() * this.colors.length)]; }

  loadFlow() {
    const { chart, map, option } = this;
    this.unit = chart.unit;
    this.lap = lapOf(chart, map.duration);
    const { start, count, at } = this.lap;
    this.rows = Array.from({ length: start + count }, (_, i) => at(i));
    let tiles = chart.tiles.filter((t) => t.row < start + count);
    if (option?.id === 'bomb') tiles = addBombs(tiles, start, count);
    if (option?.id === 'shift') tiles = addShifts(tiles);
    this.lap.tiles = tiles.map((t) => ({ ...t, t: at(t.row), from: t.from ?? at(t.row), until: t.until ?? at(t.row) }));
    this.lap.done = 0;
    this.tiles = [];
    this.addLap();
    this.addLap();
    this.time = this.lead = this.tiles[0].t;
  }

  /** Lay the whole loop again after itself. */
  addLap() {
    const { start, count, length, tiles, done, at } = this.lap;
    if (done) for (let i = 0; i < count; i++) this.rows.push(at(start + i) + length * done);
    const by = length * done;
    for (const t of tiles) this.tiles.push({ ...t, row: t.row + count * done, t: t.t + by, from: t.from + by, until: t.until + by, state: WAIT, lit: 0, color: this.color() });
    this.lap.done++;
  }

  loadSteps() {
    this.steps = stepsOf(this.map);
    this.tiles = [];
    this.view = 0; // row on show, sliding after the row to tap
    this.next = 0; // lowest tile not yet tapped
    this.leg = 1;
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
      tiles.push({ row: n, lane, notes: this.steps.length ? this.steps[n % this.steps.length].notes : [], state: WAIT, lit: 0, color: this.color() });
    }
  }

  // ------------------------------------------------------------- geometry

  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.box = r;
    this.w = r.width;
    this.h = r.height;
    const pw = this.canvas.width = Math.round(r.width * this.dpr);
    const ph = this.canvas.height = Math.round(r.height * this.dpr);
    const lanes = this.lanes || 4;
    this.lane = this.w / lanes;
    // Whole rows fill the screen from top to bottom, in whole screen pixels,
    // so every tile is one square of one grid.
    this.shown = lanes > 4 ? lanes : Math.max(5, Math.round(this.h / (this.lane * 1.45)));
    this.rowPx = Math.ceil(ph / this.shown);
    this.cell = this.rowPx / this.dpr;
    this.edges = Array.from({ length: lanes + 1 }, (_, i) => Math.round((i * pw) / lanes));
    // The row to tap is second from the bottom.
    this.line = this.cell * (this.shown - 1.5);
    this.top = this.hooks.top();
    if (this.tiles && this.state !== 'idle') this.draw();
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

  /** Middle of a row on the screen. At its moment a tile sits squarely in the row to tap. */
  yOf(row) { return this.line - (row - this.rowNow()) * this.cell; }

  /** Shift tiles start in one lane and end in another. */
  laneOf(t) { return t.to === undefined || this.option?.id !== 'shift' || t.row - this.rowNow() > HOP ? t.lane : t.to; }

  // ----------------------------------------------------------------- flow

  begin() {
    if (this.state !== 'ready') return;
    this.startMusic(this.flow ? this.lead : this.musicAt);
    this.startedAt = performance.now();
    this.state = 'playing';
  }

  startMusic(from) {
    const { song, audio } = this;
    const how = this.watch ? 'aloud' : song.buffer ? song.follow : 'silent';
    if (this.flow) {
      const { from: a, length } = this.lap;
      const climb = this.mode.id === 'rush' && this.speed < RUSH.top ? RUSH.climb : 0;
      audio.start(song, from, { how, rate: this.speed, climb, top: climb ? RUSH.top : this.speed, loop: [a, a + length] });
    } else audio.start(song, from, { how, loop: [0, this.map.duration] });
  }

  pause() {
    if (this.state === 'counting') { clearTimeout(this.counter); this.hooks.onCount(0); } else if (this.state === 'playing') {
      if (this.flow) { this.time = this.audio.position(); this.speed = this.audio.rate(); } else { this.musicAt = this.audio.position(); this.elapsed = this.clockNow(); }
      this.audio.stop();
    } else return;
    this.state = 'paused';
    this.hooks.onPause();
  }

  /** Count back in, then rejoin the song a little before where it stopped. */
  resume() {
    if (this.state !== 'paused') return;
    this.state = 'counting';
    let n = 3;
    const step = () => {
      this.hooks.onCount(n);
      if (n === 0) {
        if (this.flow) {
          const from = Math.max(this.lead, this.time - Math.max(0.9, this.unit * 2) * this.speed);
          this.time = from;
          this.startMusic(from);
          this.streak = [];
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

  quit() {
    clearTimeout(this.counter);
    clearTimeout(this.ending);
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
      const to = this.next;
      this.view = this.still.matches ? to : to + (this.view - to) * Math.exp(-gap / SLIDE);
    }
    this.draw(performance.now());
    if (this.state !== 'idle' && this.state !== 'paused') this.raf = requestAnimationFrame(this.frame);
  }

  step(now) {
    this.time = now;
    const { tiles, lap } = this;
    if (this.mode.id === 'rush') this.speed = this.audio.rate();
    else if (now >= lap.from + lap.length * this.laps) {
      // Once round. The clock stops here for a watcher and speeds up for a player.
      if (this.watch) { this.finish('watched'); return; }
      this.laps++;
      this.speed = Math.min(3, this.speed * LAP_GAIN);
      this.audio.setRate(this.speed);
      this.message = { text: `Round ${this.laps}`, at: performance.now() };
    }
    this.topSpeed = Math.max(this.topSpeed, this.speed);
    if (tiles[tiles.length - 1].t - now < lap.length * 0.5) this.addLap();
    for (let i = this.head; i < tiles.length; i++) {
      const t = tiles[i];
      if (this.watch) {
        if (t.t > now) break;
        if (t.state === WAIT) this.hit(t);
        continue;
      }
      // A tile is only missed once it has slid right off the bottom.
      if (this.yOf(t.row) - this.cell / 2 < this.h) break;
      if (t.state !== WAIT) continue;
      if (t.bomb) { t.state = PASSED; continue; }
      this.lose({ lane: this.laneOf(t), row: t.row, back: 1.4, tile: t }, 'Missed a tile');
      return;
    }
    while (this.head < tiles.length && tiles[this.head].state !== WAIT && this.yOf(tiles[this.head].row) - this.cell > this.h) this.head++;
  }

  /** Seconds on the player's own clock in the modes that wait for taps. */
  clockNow(at = performance.now()) { return Math.max(0, (at - this.startedAt) / 1000); }

  /** Seconds allowed so far, for the modes that count down. */
  allowed() { return this.option.leg ? this.leg * this.option.seconds : this.option.seconds; }

  tickSteps(stamp) {
    this.elapsed = this.clockNow(stamp);
    if (this.option.seconds && this.elapsed >= this.allowed()) {
      this.elapsed = this.allowed();
      this.audio.fade(0.4);
      this.finish('time');
    }
  }

  lose(fail, why) {
    this.fail = { ...fail, at: performance.now() };
    this.why = why;
    this.audio.fade(0.12);
    this.audio.sour();
    this.finish('lost');
  }

  /** how: 'lost', 'time' for a countdown that ran out, 'cleared' for Classic, or 'watched'. */
  finish(how) {
    this.state = 'over';
    const result = {
      how, why: this.why, tapped: this.tapped, elapsed: this.elapsed, laps: this.laps, watch: this.watch,
      topSpeed: this.topSpeed, pace: Math.round(this.topPace * 1000) / 1000,
    };
    if (how !== 'lost') this.audio.fade(0.5);
    this.ending = setTimeout(() => { if (this.state === 'over') this.hooks.onEnd(result); }, how === 'lost' ? 1150 : how === 'watched' ? 300 : 700);
  }

  // ---------------------------------------------------------------- touch

  bind() {
    const c = this.canvas;
    // The board's place is measured once: asking again here would make the
    // browser lay the page out in the middle of a tap.
    const down = (x, y, stamp) => this.press(x - this.box.left, y - this.box.top, stamp);
    // Touch events rather than pointer events: iOS delivers them soonest.
    c.addEventListener('touchstart', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) down(t.clientX, t.clientY, e.timeStamp);
    }, { passive: false });
    for (const kind of ['touchend', 'touchcancel', 'touchmove']) c.addEventListener(kind, (e) => e.preventDefault(), { passive: false });
    c.addEventListener('mousedown', (e) => down(e.clientX, e.clientY, e.timeStamp));
    const keys = { 4: 'dfjk', 5: 'df jk', 6: 'sdfjkl' };
    window.addEventListener('keydown', (e) => {
      if (this.state === 'idle' || e.repeat || e.metaKey || e.ctrlKey) return;
      if (e.key === 'Escape') { this.pause(); return; }
      const lane = keys[this.lanes].indexOf(e.key.toLowerCase());
      if (lane < 0 || e.target.closest?.('button')) return;
      e.preventDefault();
      this.press((lane + 0.5) * this.lane, this.line, e.timeStamp);
    });
  }

  press(x, y, stamp) {
    const lane = clamp(Math.floor(x / this.lane), 0, this.lanes - 1);
    if (this.state === 'ready') {
      if (lane !== this.tiles[0].lane) return;
      this.audio.unlock();
      this.begin();
      if (this.watch) return;
    }
    if (this.state !== 'playing' || this.watch) return;
    // Judge from when the finger landed, not from when this code got to run.
    const clock = performance.now();
    const at = stamp > 0 && stamp <= clock && clock - stamp < 80 ? stamp : clock;
    if (this.flow) this.pressFlow(lane, y, clock, at); else this.pressStep(lane, y, clock, at);
  }

  pressFlow(lane, y, clock, at) {
    const now = this.audio.position(at);
    // Any tile on the screen can be played, early or late, so long as it is up next.
    let waiting = 0;
    let found = null;
    for (let i = this.head; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      const mid = this.yOf(t.row);
      if (mid + this.cell / 2 <= 0) break;
      if (t.state !== WAIT) continue;
      const on = this.laneOf(t) === lane;
      const direct = Math.abs(y - mid) <= this.cell / 2;
      if (t.bomb) {
        if (on && direct) { this.lose({ lane, row: t.row, back: 0, tile: t }, 'Tapped a bomb'); return; }
        continue;
      }
      waiting++;
      // Fingers cross over in fast runs, so the tile after next is fine too, or one touched directly.
      if (on && !found && (waiting <= 2 || direct)) found = t;
    }
    if (found) { this.lastTap = { lane, at: clock }; this.hit(found, now); return; }
    if (!waiting) return;
    if (lane === this.lastTap.lane && clock - this.lastTap.at < 220) return; // second bounce of the same tap
    this.lose({ lane, row: Math.round(this.rowNow() + (this.line - y) / this.cell), back: 0 }, 'Tapped a white tile');
  }

  /** Modes that wait: the lowest tile is the one to tap, wherever in its lane the finger lands. */
  pressStep(lane, y, clock, at) {
    if (this.option.seconds && this.clockNow(at) >= this.allowed()) return;
    let t = this.tiles[this.next];
    if (!t) return;
    if (t.lane !== lane) {
      // Two thumbs can land in the wrong order, so the row above also counts if touched directly.
      const above = this.tiles[this.next + 1];
      const direct = above && above.state === WAIT && above.lane === lane && Math.abs(y - this.yOf(above.row)) <= this.cell * 0.6;
      if (!direct) {
        if (lane === this.lastTap.lane && clock - this.lastTap.at < 90) return; // the same finger bouncing
        this.elapsed = this.clockNow(at);
        this.lose({ lane, row: this.next, back: 0 }, 'Tapped a white tile');
        return;
      }
      t = above;
    }
    this.lastTap = { lane, at: clock };
    this.mark(t);
    if (this.song.buffer) this.audio.open(0.7); else this.audio.strike(this.song.score.notes, t);
    while (this.tiles[this.next]?.state === DONE) this.next++;
    this.head = Math.max(0, this.next - 3);
    const { leg, tiles } = this.option;
    if (leg && this.tapped === leg * this.leg) { this.leg++; this.message = { text: `+${this.option.seconds}″`, at: clock }; }
    if (tiles && this.tapped === tiles) {
      this.elapsed = this.clockNow(at);
      this.finish('cleared');
    } else this.fill();
  }

  mark(t) {
    t.state = DONE;
    t.lit = performance.now();
    this.tapped++;
  }

  hit(t, now) {
    this.mark(t);
    if (this.mode.id === 'rush') this.measure(t);
    if (this.watch) return;
    if (this.song.buffer) this.audio.open(Math.max(0.35, (t.until - now) / this.speed + 0.3));
    else this.audio.strike(this.song.score.notes, t, this.speed);
  }

  /**
   * Rush score: tiles a second over the latest tiles. The clock used is the
   * slower of the player's and the song's, so tapping a few tiles early cannot
   * pass for speed.
   */
  measure(t) {
    const { streak } = this;
    streak.push({ at: performance.now() / 1000, t: t.t, speed: this.speed });
    if (streak.length > SPAN) streak.shift();
    const a = streak[0];
    const b = streak[streak.length - 1];
    if (streak.length < 5) return;
    const written = (b.t - a.t) / ((a.speed + b.speed) / 2);
    this.pace = (streak.length - 1) / Math.max(Math.abs(b.at - a.at), written);
    if (streak.length === SPAN) this.topPace = Math.max(this.topPace, this.pace);
  }

  // -------------------------------------------------------------- drawing

  /** The red figure at the top, and the small line under it. */
  figures() {
    const { mode, option } = this;
    if (mode.id === 'rush') return [`${this.pace.toFixed(3)}/s`, this.best ? (this.topPace > this.best ? 'New best' : `Best ${this.best.toFixed(3)}/s`) : ''];
    if (this.flow) return [`${this.tapped}`, this.best && !this.watch ? (this.tapped > this.best ? 'New best' : `Best ${this.best}`) : ''];
    if (option.tiles) return [`${this.elapsed.toFixed(3)}″`, ''];
    const left = Math.max(0, this.allowed() - this.elapsed).toFixed(1);
    return option.leg ? [`${this.tapped}`, `${left}″ left, ${this.tapped % option.leg} of ${option.leg}`] : [`${left}″`, `${this.tapped}`];
  }

  /** The thin bar along the very top. */
  part() {
    const { mode, option, lap } = this;
    if (mode.id === 'rush') return this.best ? this.topPace / this.best : 0;
    if (this.flow) return (this.time - lap.from - lap.length * (this.laps - 1)) / lap.length;
    if (option.tiles) return this.tapped / option.tiles;
    return option.leg ? (this.tapped % option.leg) / option.leg : 1 - this.elapsed / option.seconds;
  }

  draw(clock = performance.now()) {
    const { g, rowPx, dpr, edges, fail } = this;
    if (!this.w || !this.tiles) return;
    const pw = this.canvas.width;
    const ph = this.canvas.height;
    g.setTransform(1, 0, 0, 1, 0, 0);
    // A tile that got away is brought back into view.
    const back = fail?.back ? fail.back * (this.still.matches ? 1 : 1 - Math.exp(-(clock - fail.at) / 90)) : 0;
    // The grid and the tiles are placed from one number, in whole screen pixels.
    const base = Math.round((this.line + (this.rowNow() - back) * this.cell) * dpr - rowPx / 2);
    const place = (row) => base - row * rowPx;
    const square = (lane, y, fill) => { g.fillStyle = fill; g.fillRect(edges[lane], y, edges[lane + 1] - edges[lane], rowPx); };

    g.fillStyle = C.white;
    g.fillRect(0, 0, pw, ph);
    const under = place(this.firstRow - 1);
    if (under < ph) { g.fillStyle = C.start; g.fillRect(0, under, pw, ph - under); }
    if (this.option?.tiles) {
      const over = place(this.option.tiles - 1);
      if (over > 0) { g.fillStyle = C.finish; g.fillRect(0, 0, pw, over); }
    }

    for (let i = this.head; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      const y = place(t.row);
      if (y + rowPx < 0) break;
      if (y > ph) continue;
      const lane = this.laneOf(t);
      if (t.state === DONE) this.drawTapped(lane, y, clock - t.lit);
      else {
        square(lane, y, t.bomb ? '#1b1b1b' : t.color);
        if (t.bomb) this.drawBomb((edges[lane] + edges[lane + 1]) / 2, y + rowPx / 2, (edges[1] - edges[0]) * 0.27);
        else if (t.to !== undefined && this.option?.id === 'shift' && lane !== t.to) this.drawArrow((edges[lane] + edges[lane + 1]) / 2, y + rowPx / 2, (edges[1] - edges[0]) * 0.2, t.to > lane ? 1 : -1);
      }
    }
    // Three slow blinks show where it went wrong.
    if (fail) {
      const k = Math.floor((clock - fail.at) / 170);
      if (k % 2 === 0 || k > 5) square(fail.lane, place(fail.row), C.wrong);
    }

    const thin = Math.max(1, Math.round(dpr * 0.75));
    g.fillStyle = C.grid;
    for (let i = 1; i < this.lanes; i++) g.fillRect(edges[i], 0, thin, ph);
    for (let y = ((base % rowPx) + rowPx) % rowPx; y < ph; y += rowPx) g.fillRect(0, y, pw, thin);

    if (this.option?.id === 'mist' && !fail) {
      const mist = g.createLinearGradient(0, 0, 0, ph * 0.52);
      mist.addColorStop(0.72, '#e9edf2');
      mist.addColorStop(1, 'rgba(233,237,242,0)');
      g.fillStyle = mist;
      g.fillRect(0, 0, pw, ph * 0.52);
    }

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (this.state === 'ready') {
      const t = this.tiles[0];
      g.fillStyle = '#fff';
      g.font = `800 ${Math.round(clamp(this.lane * 0.25, 17, 30) * dpr)}px ${FONT}`;
      g.fillText(this.watch ? 'Watch' : 'Start', (edges[t.lane] + edges[t.lane + 1]) / 2, place(t.row) + rowPx / 2);
    }

    g.fillStyle = C.score;
    g.fillRect(0, 0, pw * clamp(this.part(), 0, 1), Math.round((this.top + 5) * dpr));
    const [big, small] = this.figures();
    this.write(big, pw / 2, (this.top + 38) * dpr, 46 * dpr, 900, C.score);
    const note = this.message && clock - this.message.at < 1400 ? this.message.text : small;
    if (note) this.write(note, pw / 2, (this.top + 72) * dpr, 17 * dpr, 700, C.small);
  }

  /** Text that reads over black and white alike. */
  write(text, x, y, size, weight, fill) {
    const { g } = this;
    g.font = `${weight} ${Math.round(size)}px ${FONT}`;
    g.lineJoin = 'round';
    g.lineWidth = Math.round(size * 0.2);
    g.strokeStyle = '#fff';
    g.strokeText(text, x, y);
    g.fillStyle = fill;
    g.fillText(text, x, y);
  }

  /** Lights up blue with a small spark, then settles to grey. It stays inside the tile's own square. */
  drawTapped(lane, y, age) {
    const { g, edges, rowPx } = this;
    const x = edges[lane];
    const w = edges[lane + 1] - x;
    g.fillStyle = C.done;
    g.fillRect(x, y, w, rowPx);
    const k = age / FLASH;
    if (k >= 1 || k < 0) return;
    g.globalAlpha = k < 0.35 ? 1 : 1 - (k - 0.35) / 0.65;
    g.fillStyle = C.lit;
    g.fillRect(x, y, w, rowPx);
    if (!this.still.matches) {
      const cx = x + w / 2;
      const cy = y + rowPx * 0.6;
      const near = w * (0.14 + 0.16 * k);
      const far = near + w * 0.17 * (1 - k * 0.6);
      g.strokeStyle = '#fff';
      g.lineCap = 'round';
      g.lineWidth = w * 0.07;
      g.beginPath();
      for (const a of [-2.3, -1.57, -0.84]) { g.moveTo(cx + Math.cos(a) * near, cy + Math.sin(a) * near); g.lineTo(cx + Math.cos(a) * far, cy + Math.sin(a) * far); }
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  drawBomb(x, y, r) {
    const { g } = this;
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(x, y + r * 0.2, r, 0, 7);
    g.fill();
    g.fillRect(x - r * 0.28, y - r * 1.12, r * 0.56, r * 0.5);
    g.strokeStyle = '#fff';
    g.lineWidth = r * 0.18;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(x, y - r * 1.1);
    g.quadraticCurveTo(x + r * 0.2, y - r * 1.6, x + r * 0.75, y - r * 1.4);
    g.stroke();
    g.fillStyle = C.wrong;
    g.beginPath();
    g.arc(x + r * 0.85, y - r * 1.38, r * 0.2, 0, 7);
    g.fill();
  }

  drawArrow(x, y, r, way) {
    const { g } = this;
    g.strokeStyle = '#fff';
    g.lineWidth = r * 0.36;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(x - r * way, y);
    g.lineTo(x + r * way, y);
    g.moveTo(x + r * 0.25 * way, y - r * 0.75);
    g.lineTo(x + r * way, y);
    g.lineTo(x + r * 0.25 * way, y + r * 0.75);
    g.stroke();
  }
}
