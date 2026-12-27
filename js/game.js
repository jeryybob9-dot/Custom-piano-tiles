// The board: moving, drawing, touch and scoring.
import { LAP_GAIN, addBombs, addFog, addMoves, dealer, lapOf, stepsOf } from './modes.js';

const WAIT = 0; const DONE = 1; const PASSED = 2;
const FLASH = 300; // how long a tapped tile stays lit, in milliseconds
const LONG = 1.65; // how tall a tile is for its width
const HOP = 1.5; // rows above the line by which a moving or hidden tile has settled
const TURN = 20; // Rotation: rows between one turn of the board and the next
const JOLT = 14; // Shaky: rows between jolts
const STORM = 8; // Lightning: seconds from one blackout to the next

const C = { white: '#fdfdfd', grid: '#85858a', done: '#c3c3c8', lit: '#19a5ff', wrong: '#f0372c', start: '#ffd23f', around: '#d9dbe0', fog: '#c9d0d8', finish: '#2fbf5b', score: '#f0372c', small: '#4a4a50' };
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
  load({ song, chart, map, watch, mode, option, best = 0, glide = 1, colors = ['#1b1b1b'] }) {
    Object.assign(this, { song, chart, map, watch, mode, option, best, colors });
    this.spring = 22 + glide * 12; // how eagerly a waiting board follows a tap
    this.flow = !!mode.flow;
    this.lanes = option?.lanes || 4;
    this.tapped = 0;
    this.head = 0; this.cursor = 0;
    this.speed = option.speed || 1; this.laps = 1; this.elapsed = 0; this.pace = 0;
    this.jolt = -9999; this.jolts = 0;
    this.deal = dealer(option);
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
    const { chart } = this;
    this.unit = chart.unit;
    this.lap = lapOf(chart);
    const { start, count, at } = this.lap;
    this.rows = Array.from({ length: start + count }, (_, i) => at(i));
    this.lap.tiles = chart.tiles.filter((t) => t.row < start + count).map((t) => ({ ...t, t: at(t.row) }));
    this.lap.done = 0;
    this.tiles = [];
    this.addLap();
    this.addLap();
    this.time = this.lead = this.tiles[0].t;
  }

  /** Lay the whole loop again after itself. A stream is dealt afresh each time; a chart keeps its lanes. */
  addLap() {
    const { start, count, length, done, at } = this.lap;
    let { tiles } = this.lap;
    if (!this.mode.slider) {
      tiles = tiles.map((t) => ({ ...t, lane: this.deal() }));
      const { id } = this.option;
      if (id === 'bomb') tiles = addBombs(tiles);
      else if (id === 'change') tiles = addMoves(tiles, 'jump');
      else if (id === 'shift') tiles = addMoves(tiles, 'swing');
      else if (id === 'mist') tiles = addFog(tiles);
    }
    if (done) for (let i = 0; i < count; i++) this.rows.push(at(start + i) + length * done);
    const by = length * done;
    for (const t of tiles) this.tiles.push({ ...t, row: t.row + count * done, t: t.t + by, from: t.from + by, until: t.until + by, state: WAIT, lit: 0, color: this.color() });
    this.lap.done++;
  }

  loadSteps() {
    this.steps = stepsOf(this.map);
    this.tiles = [];
    this.view = 0; // row on show, gliding after the row to tap
    this.drift = 0; // how fast it is gliding
    this.next = 0; // lowest tile not yet tapped
    this.leg = 1;
    // Going again picks the song up where it left off.
    const kept = this.place?.song === this.song ? this.place : { step: 0, at: Math.max(0, this.chart.tiles[0].from - 0.02) };
    this.firstStep = kept.step;
    this.musicAt = kept.at;
    this.fill();
  }

  /** Keep rows ready above the screen: one tile in each. */
  fill() {
    const { tiles, steps } = this;
    const end = this.option.tiles || Infinity;
    while (tiles.length < Math.min(end, this.next + 14)) {
      const n = tiles.length;
      tiles.push({ row: n, lane: this.deal(), notes: steps.length ? steps[(this.firstStep + n) % steps.length].notes : [], state: WAIT, lit: 0, color: this.color() });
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
    this.shown = lanes > 4 ? lanes : Math.max(4, Math.round(this.h / (this.lane * LONG)));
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

  /** Where a tile is now. Moving ones go from lane to lane, never between, and settle in time to be tapped. */
  laneOf(t) {
    if (t.jump === undefined && t.swing === undefined) return t.lane;
    const above = t.row - this.rowNow() - HOP;
    if (above <= 0) return t.lane;
    return t.jump ?? (Math.floor(above / 0.6) % 2 ? t.lane : t.swing);
  }

  /** Rotation: how far round the board is, in radians. It ends each turn exactly upright or upside down. */
  angle() {
    if (this.option.id !== 'rotation' || !this.flow) return 0;
    const row = Math.max(0, this.rowNow() - this.firstRow);
    const part = clamp((row % TURN - (TURN - 2)) / 2, 0, 1);
    const eased = this.still.matches ? Math.round(part) : part * part * (3 - 2 * part);
    return ((Math.floor(row / TURN) % 2) + eased) * Math.PI;
  }

  /** Halfway round, a tall board has to shrink to stay in view. */
  scaleAt(a) {
    const c = Math.abs(Math.cos(a));
    const n = Math.abs(Math.sin(a));
    return Math.min(this.w / (this.w * c + this.h * n), this.h / (this.w * n + this.h * c));
  }

  /** A point on the screen, as a point on the board before it was flipped or turned. */
  onBoard(x, y) {
    if (this.option.flip) return [x, this.h - y];
    const a = this.angle();
    if (!a) return [x, y];
    const size = this.scaleAt(a);
    const dx = (x - this.w / 2) / size;
    const dy = (y - this.h / 2) / size;
    return [this.w / 2 + dx * Math.cos(a) + dy * Math.sin(a), this.h / 2 - dx * Math.sin(a) + dy * Math.cos(a)];
  }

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
      const { mode, unit, speed } = this;
      // Gains are in tiles a second, so every song speeds up alike.
      const top = this.option.id === 'unstable' || !mode.climb ? speed : mode.top * unit;
      audio.start(song, from, { how, rate: speed, climb: top > speed ? mode.climb * unit : 0, top, loop: [a, a + length] });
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

  /** Count back in while the board winds back a little, then rejoin the song from there. */
  resume() {
    if (this.state !== 'paused') return;
    this.state = 'counting';
    if (this.flow) {
      this.rewind = { from: this.time, to: Math.max(this.lead, this.time - Math.max(0.9, this.unit * 2) * this.speed), at: performance.now() };
      this.head = Math.max(0, this.head - 8);
    }
    let n = 3;
    const step = () => {
      this.hooks.onCount(n);
      if (n === 0) {
        if (this.flow) {
          this.time = this.rewind.to;
          this.startMusic(this.time);
        } else {
          this.startMusic(this.musicAt % this.map.duration);
          this.startedAt = performance.now() - this.elapsed * 1000;
        }
        this.state = 'playing';
        return;
      }
      n -= 1;
      this.counter = setTimeout(step, 550);
    };
    step();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.frame);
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
    if (this.state === 'counting' && this.flow) {
      const { from, to, at } = this.rewind;
      const k = clamp((stamp - at) / 900, 0, 1);
      this.time = from + (to - from) * k * k * (3 - 2 * k);
    }
    if (!this.flow && this.state !== 'idle') this.glide(gap);
    this.draw(performance.now());
    if (this.state !== 'idle' && this.state !== 'paused') this.raf = requestAnimationFrame(this.frame);
  }

  /** The board sets off gently after a tap and settles without a bump, as if on a spring. */
  glide(gap) {
    const k = this.spring;
    const away = this.view - this.next;
    if (this.still.matches) { this.view = this.next; return; }
    const c = this.drift + k * away;
    const fade = Math.exp(-k * gap);
    this.view = this.next + (away + c * gap) * fade;
    this.drift = (this.drift - k * c * gap) * fade;
  }

  /** Twists that follow the board rather than sit on a tile. */
  twist(now) {
    const { option, tiles } = this;
    const row = this.rowNow() - this.firstRow;
    if (option.id === 'unstable') {
      // Eight rows quick, eight slow, eight even, and all of it slowly rising.
      const part = Math.floor(row / 8) % 4;
      const want = [1, 1.4, 0.85, 1.25][part] * Math.min(3, 1 + (now - this.lead) * 0.004);
      if (Math.abs(want - this.speed) > 0.004) {
        this.speed += clamp(want - this.speed, -0.02, 0.02);
        this.audio.setRate(this.speed);
      }
    }
    if (option.id === 'shaky' && row > (this.jolts + 1) * JOLT) {
      this.jolts++;
      this.jolt = performance.now();
      for (let i = this.head; i < tiles.length && tiles[i].row - this.firstRow - row < 8; i++) {
        const t = tiles[i];
        if (t.row - this.firstRow - row > HOP) t.lane = (t.lane + 1 + Math.floor(Math.random() * 3)) % 4;
      }
    }
  }

  step(now) {
    this.time = now;
    const { tiles, lap } = this;
    if (!this.mode.slider) { this.speed = this.audio.rate(); this.twist(now); } else if (now >= lap.from + lap.length * this.laps) {
      // Once round. The clock stops here for a watcher and speeds up for a player.
      if (this.watch) { this.finish('watched'); return; }
      this.laps++;
      this.speed = Math.min(3, this.speed * LAP_GAIN);
      this.audio.setRate(this.speed);
      this.message = { text: `Round ${this.laps}`, at: performance.now() };
    }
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
    if (!this.flow) this.place = { song: this.song, step: this.firstStep + this.next, at: this.audio.position() % this.map.duration };
    const result = {
      how, why: this.why, tapped: this.tapped, elapsed: this.elapsed, laps: this.laps, watch: this.watch,
      pace: Math.round(this.pace * 1000) / 1000,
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
      this.press((lane + 0.5) * this.lane, this.option.flip ? this.h - this.line : this.line, e.timeStamp);
    });
  }

  press(px, py, stamp) {
    const [x, y] = this.onBoard(px, py);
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
    this.pace = this.speed / this.unit;
    if (this.watch) return;
    if (this.song.buffer) this.audio.open(Math.max(0.35, (t.until - now) / this.speed + 0.3));
    else this.audio.strike(this.song.score.notes, t, this.speed);
  }

  // -------------------------------------------------------------- drawing

  /** The red figure at the top, and the small line under it. */
  figures() {
    const { mode, option } = this;
    if (mode.id === 'rush') return [`${this.pace.toFixed(3)}/s`, this.best ? (this.pace > this.best ? 'New best' : `Best ${this.best.toFixed(3)}/s`) : ''];
    if (this.flow) return [`${this.tapped}`, this.best && !this.watch ? (this.tapped > this.best ? 'New best' : `Best ${this.best}`) : ''];
    if (option.tiles) return [`${this.elapsed.toFixed(3)}″`, ''];
    const left = Math.max(0, this.allowed() - this.elapsed).toFixed(1);
    return option.leg ? [`${this.tapped}`, `${left}″ left, ${this.tapped % option.leg} of ${option.leg}`] : [`${left}″`, `${this.tapped}`];
  }

  /** The thin bar along the very top. */
  part() {
    const { mode, option, lap } = this;
    if (mode.id === 'rush') return this.best ? this.pace / this.best : 0;
    if (this.flow) return (this.time - lap.from - lap.length * Math.floor((this.time - lap.from) / lap.length + 1e-9)) / lap.length;
    if (option.tiles) return this.tapped / option.tiles;
    return option.leg ? (this.tapped % option.leg) / option.leg : 1 - this.elapsed / option.seconds;
  }

  draw(clock = performance.now()) {
    const { g, rowPx, dpr, edges, fail } = this;
    if (!this.w || !this.tiles) return;
    const pw = this.canvas.width;
    const ph = this.canvas.height;
    const turned = this.angle();
    if (turned % Math.PI) { g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = C.around; g.fillRect(0, 0, pw, ph); }
    this.lie(turned, clock);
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
    if (this.option.tiles) {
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
        const size = edges[1] - edges[0];
        const x = (edges[lane] + edges[lane + 1]) / 2;
        if (t.bomb) this.upright(x, y + rowPx / 2, turned, () => this.drawSkull(size * 0.27));
        else if (t.jump !== undefined && lane !== t.lane) this.drawArrow(x, y + rowPx / 2, size * 0.2, t.lane > lane ? 1 : -1);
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

    if (!fail && this.flow) this.drawWeather(place, clock);

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (this.state === 'ready') {
      const t = this.tiles[0];
      g.fillStyle = '#fff';
      g.font = `800 ${Math.round(clamp(this.lane * 0.25, 17, 30) * dpr)}px ${FONT}`;
      this.upright((edges[t.lane] + edges[t.lane + 1]) / 2, place(t.row) + rowPx / 2, turned, () => g.fillText(this.watch ? 'Watch' : 'Start', 0, 0));
    }

    g.setTransform(1, 0, 0, 1, 0, 0);
    if (!fail && this.option.id === 'lightning') this.drawStorm(pw, ph);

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

  /** Set the canvas so that the board can be drawn as if it always ran downwards. */
  lie(turned, clock) {
    const { g } = this;
    const pw = this.canvas.width;
    const ph = this.canvas.height;
    const age = clock - this.jolt;
    const nudge = age < 380 && !this.still.matches ? Math.round(Math.sin(age / 22) * (1 - age / 380) * this.lane * 0.09 * this.dpr) : 0;
    if (this.option.flip) g.setTransform(1, 0, 0, -1, 0, ph);
    else if (turned === Math.PI) g.setTransform(-1, 0, 0, -1, pw, ph);
    else if (turned) {
      const size = this.scaleAt(turned);
      const c = Math.cos(turned) * size;
      const n = Math.sin(turned) * size;
      g.setTransform(c, n, -n, c, pw / 2 - (c * pw) / 2 + (n * ph) / 2, ph / 2 - (n * pw) / 2 - (c * ph) / 2);
    } else g.setTransform(1, 0, 0, 1, nudge, 0);
  }

  /** Words and pictures stay the right way up on a board that is not. */
  upright(x, y, turned, paint) {
    const { g } = this;
    g.save();
    g.translate(x, y);
    if (this.option.flip) g.scale(1, -1); else if (turned) g.rotate(-turned);
    paint();
    g.restore();
  }

  /** Mist lies over whole rows and lifts as they come near. Clouds drift over the upper board. */
  drawWeather(place, clock) {
    const { g, option, rowPx } = this;
    const pw = this.canvas.width;
    const ph = this.canvas.height;
    if (option.id === 'mist') {
      const now = this.rowNow();
      g.fillStyle = C.fog;
      for (let i = this.head; i < this.tiles.length; i++) {
        const t = this.tiles[i];
        const y = place(t.row);
        if (y + rowPx < 0) break;
        if (!t.fog || t.state !== WAIT) continue;
        g.globalAlpha = clamp((t.row - now - HOP + 0.35) / 0.35, 0, 1);
        g.fillRect(0, y, pw, rowPx);
      }
      g.globalAlpha = 1;
    }
    if (option.id === 'cloudy') {
      const size = pw / 4;
      for (const [high, slow, late] of [[0.1, 3100, 0], [0.31, 4300, 1700]]) {
        const k = Math.abs((((clock + late) / slow) % 2) - 1);
        const x = size * 0.9 + (pw - size * 1.8) * k * k * (3 - 2 * k);
        const y = ph * high;
        g.fillStyle = C.fog;
        g.beginPath();
        for (const [dx, dy, r] of [[-0.62, 0.12, 0.42], [-0.1, -0.12, 0.56], [0.5, 0.08, 0.46]]) { g.moveTo(x + (dx + r) * size, y + dy * size); g.arc(x + dx * size, y + dy * size, r * size, 0, 7); }
        g.fill();
      }
    }
  }

  /** The light fails, stays out for a second, then comes back in four slow flickers. */
  drawStorm(pw, ph) {
    const { g } = this;
    if (this.state !== 'playing') return;
    const t = this.stormAt(performance.now());
    if (!t) return;
    g.fillStyle = `rgba(12,12,16,${t})`;
    g.fillRect(0, 0, pw, ph);
  }

  stormAt(clock) {
    const t = ((clock - this.startedAt) / 1000) % STORM;
    if (t < 4) return 0;
    if (t < 5) return t - 4;
    if (t < 6) return 1;
    if (this.still.matches) return 1 - (t - 6) / 2;
    return (0.5 + 0.5 * Math.cos((t - 6) * Math.PI * 4)) * (1 - ((t - 6) / 2) * 0.6);
  }

  drawSkull(r) {
    const { g } = this;
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(0, -r * 0.2, r, 0, 7);
    g.fill();
    g.fillRect(-r * 0.55, r * 0.4, r * 1.1, r * 0.75);
    g.fillStyle = '#1b1b1b';
    g.beginPath();
    g.arc(-r * 0.4, -r * 0.1, r * 0.27, 0, 7);
    g.arc(r * 0.4, -r * 0.1, r * 0.27, 0, 7);
    g.fill();
    for (const x of [-0.24, 0.12]) g.fillRect(r * x, r * 0.72, r * 0.12, r * 0.43);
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
