// The board: scrolling, drawing, touch judging and scoring.
import { LEVELS, LANES } from './chart.js';

const WAIT = 0; const HOLDING = 1; const DONE = 2; const MISSED = 3;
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
    this.touches = new Map();
    this.fx = [];
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    this.frame = this.frame.bind(this);
    this.bind();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  load({ song, chart, map, tint, settings, watch }) {
    Object.assign(this, { song, chart, map, tint, settings, watch });
    this.level = LEVELS[chart.level];
    this.duration = map.duration;
    this.tiles = chart.tiles.map((t) => ({ ...t, state: WAIT, lit: 0 }));
    this.first = this.tiles[0].t;
    this.last = this.tiles.reduce((m, t) => Math.max(m, t.t + t.hold), 0);
    this.endAt = Math.min(this.duration, this.last + 2.2);
    // Leave a beat to get ready, with the first tiles already in sight.
    this.time = this.lead = Math.min(0, this.first - Math.max(1, (this.level.travel / settings.speed) * 0.55));
    this.head = 0;
    this.score = 0; this.combo = 0; this.bestCombo = 0; this.stars = 0;
    this.counts = { perfect: 0, great: 0, good: 0, missed: 0 };
    this.lives = watch ? Infinity : LIVES[settings.lives];
    this.graceUntil = -9; this.healed = 0;
    this.fx = []; this.word = null; this.shade = 0;
    this.revived = false; this.slipped = false; this.fading = false; this.part = 0;
    this.touches.clear();
    this.startLane = this.tiles[0].lane;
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
    this.line = Math.round(this.h * 0.77);
    this.tall = Math.min(this.lane * 1.75, this.h * 0.2);
    this.short = Math.min(this.lane * 0.62, this.tall);
    if (this.level) {
      this.speed = (this.line / this.level.travel) * this.settings.speed;
      this.sizeTiles();
    }
    if (this.state && this.state !== 'idle') this.draw();
  }

  /** Each tile reaches up to where the next one begins, so runs climb like a staircase. */
  sizeTiles() {
    const { tiles } = this;
    let next = Infinity;
    for (let i = tiles.length - 1; i >= 0; i--) {
      const t = tiles[i];
      if (i + 1 < tiles.length && tiles[i + 1].t > t.t + 0.001) next = tiles[i + 1].t;
      const room = clamp((next - t.t) * this.speed, this.short, this.tall);
      t.h = t.hold ? Math.max(this.tall, t.hold * this.speed + this.short) : room;
    }
    // Two tiles in one lane never overlap.
    const above = new Array(LANES).fill(Infinity);
    for (let i = tiles.length - 1; i >= 0; i--) {
      const t = tiles[i];
      t.h = Math.min(t.h, Math.max(18, (above[t.lane] - t.t) * this.speed - 3));
      above[t.lane] = t.t;
    }
  }

  /** Bottom edge of a tile. At its moment, the tile sits across the line. */
  bottom(t) { return this.line + (this.time - t.t) * this.speed + this.short * 0.5; }

  // ----------------------------------------------------------------- flow

  begin() {
    if (this.state !== 'ready') return;
    this.audio.start(this.song, this.lead);
    this.state = 'playing';
    this.hud();
  }

  pause() {
    if (this.state === 'counting') { clearTimeout(this.counter); this.hooks.onCount(0); } else if (this.state === 'playing') {
      this.time = this.audio.position();
      this.audio.stop();
    } else return;
    this.touches.clear();
    this.state = 'paused';
    this.hooks.onPause();
  }

  /** Count back in, then rejoin the song a little before where it stopped. */
  resume() {
    if (this.state !== 'paused' && this.state !== 'over') return;
    this.state = 'counting';
    for (const t of this.tiles) if (t.state === HOLDING) t.state = DONE;
    let n = 3;
    const step = () => {
      this.hooks.onCount(n);
      if (n === 0) {
        const from = Math.max(this.lead, this.time - 0.9);
        this.audio.start(this.song, from);
        this.graceUntil = this.time + 1;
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
    this.time = Math.max(now, this.time - 1);
    const { tiles } = this;
    const good = this.level.hit[2];
    while (this.head < tiles.length && tiles[this.head].state >= DONE && tiles[this.head].t + tiles[this.head].hold < now - 3) this.head++;
    for (let i = this.head; i < tiles.length; i++) {
      const t = tiles[i];
      if (t.t > now + 0.02) break;
      if (t.state === WAIT) {
        if (this.watch && t.t <= now) this.hit(t, now, null);
        else if (now > t.t + good) this.miss(t);
      }
      if (t.state === HOLDING) {
        const upTo = Math.min(now, t.t + t.hold);
        const gained = Math.floor((upTo - t.t) * 100);
        if (gained > t.paid) { this.score += gained - t.paid; t.paid = gained; this.dirty = true; }
        if (now >= t.t + t.hold - 0.04) { t.state = DONE; t.full = true; t.lit = performance.now(); this.score += 50; }
      }
      if (this.state !== 'playing') return;
    }
    const part = clamp((now - this.first) / (this.last - this.first), 0, 1);
    const stars = part >= 1 ? 3 : part >= 2 / 3 ? 2 : part >= 1 / 3 ? 1 : 0;
    if (stars > this.stars) { this.stars = stars; this.dirty = true; }
    this.part = part;
    if (this.dirty) this.hud();
    this.hooks.onProgress(part);
    if (now >= this.endAt) this.finish(true);
    else if (now > this.endAt - 1.4 && !this.fading && this.endAt < this.duration - 0.5) { this.fading = true; this.audio.fade(1.3); }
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
    setTimeout(() => { if (this.state === 'over') this.hooks.onEnd(result); }, cleared ? 250 : 1150);
  }

  // -------------------------------------------------------------- judging

  bind() {
    const c = this.canvas;
    const down = (id, x, y, stamp) => {
      const r = c.getBoundingClientRect();
      this.press(id, x - r.left, y - r.top, stamp);
    };
    // Touch events rather than pointer events: iOS delivers them soonest.
    c.addEventListener('touchstart', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) down(t.identifier, t.clientX, t.clientY, e.timeStamp);
    }, { passive: false });
    const up = (e) => { e.preventDefault(); for (const t of e.changedTouches) this.release(t.identifier); };
    c.addEventListener('touchend', up, { passive: false });
    c.addEventListener('touchcancel', up, { passive: false });
    c.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    c.addEventListener('mousedown', (e) => down('mouse', e.clientX, e.clientY, e.timeStamp));
    window.addEventListener('mouseup', () => this.release('mouse'));
    const keys = { d: 0, f: 1, j: 2, k: 3 };
    window.addEventListener('keydown', (e) => {
      if (this.state === 'idle' || e.repeat || e.metaKey || e.ctrlKey) return;
      const lane = keys[e.key.toLowerCase()];
      if (this.state === 'ready' && (lane !== undefined || e.key === ' ')) { e.preventDefault(); this.audio.unlock(); this.begin(); } else if (e.key === 'Escape') this.pause();
      else if (lane !== undefined) this.press(e.key.toLowerCase(), (lane + 0.5) * this.lane, this.line, e.timeStamp);
    });
    window.addEventListener('keyup', (e) => this.release(e.key.toLowerCase()));
  }

  press(id, x, y, stamp) {
    const lane = clamp(Math.floor(x / this.lane), 0, LANES - 1);
    if (this.state === 'ready') {
      if (lane === this.startLane && Math.abs(y - this.line) < this.tall) { this.audio.unlock(); this.begin(); }
      return;
    }
    if (this.state !== 'playing' || this.watch) return;
    // Judge from when the finger landed, not from when this code got to run.
    const clock = performance.now();
    const age = stamp > 0 && stamp <= clock && clock - stamp < 80 ? stamp : clock;
    const now = this.audio.position(age);
    const good = this.level.hit[2];
    let near = null;
    for (let i = this.head; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      if (t.t > now + good * 1.1) break;
      if (t.lane === lane && t.state === WAIT && now - t.t <= good) { near = t; break; }
    }
    if (near) { this.hit(near, now, id); return; }
    if (now < this.first - 1) return;
    // A finger on a tile that isn't due yet costs nothing; the tile still has to be played.
    for (let i = this.head; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      const b = this.bottom(t);
      if (b < 0) break;
      if (t.lane === lane && t.state === WAIT && y < b + 14 && y > b - t.h - 14) { this.say('Too early', '#000'); return; }
      if (t.lane === lane && t.state !== WAIT && now < t.t + t.hold + 0.28) return; // double tap on a tile already played
    }
    this.fx.push({ kind: 'wrong', lane, y, at: clock });
    this.slipped = true;
    this.hurt();
  }

  release(id) {
    const t = this.touches.get(id);
    this.touches.delete(id);
    if (t && t.state === HOLDING) { t.state = DONE; t.lit = performance.now(); this.dirty = true; }
  }

  hit(t, now, id) {
    const off = this.watch ? 0 : Math.abs(now - t.t);
    const [p, g] = this.level.hit;
    const kind = off <= p ? 'perfect' : off <= g ? 'great' : 'good';
    this.counts[kind]++;
    this.combo++;
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.score += { perfect: 100, great: 70, good: 40 }[kind] * this.multiplier();
    if (this.combo % HEAL === 0 && this.lives < LIVES[this.settings.lives]) this.lives++;
    t.lit = performance.now();
    t.kind = kind;
    if (t.hold) { t.state = HOLDING; t.paid = 0; if (id !== null) this.touches.set(id, t); } else t.state = DONE;
    if (t.play && !this.watch) for (const i of t.play) { const [, len, note, vel] = this.song.score.notes[i]; this.audio.piano(note, vel, 0, len / 1000); }
    if (this.settings.tick) this.audio.tick();
    this.say({ perfect: 'Perfect', great: 'Great', good: 'Good' }[kind], '#000');
    this.fx.push({ kind: 'ring', lane: t.lane, y: clamp(this.bottom(t) - t.h / 2, this.line - this.tall, this.line + this.tall / 2), at: t.lit });
    this.dirty = true;
  }

  miss(t) {
    t.state = MISSED;
    this.counts.missed++;
    if (this.song.buffer) this.audio.duck();
    this.say('Missed', '#e3122d');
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
    this.audio.windDown();
    this.finish(false);
  }

  multiplier() { return 1 + Math.min(3, Math.floor(this.combo / 25)); }

  say(text, color) { this.word = { text, color, at: performance.now() }; }

  hud() {
    this.dirty = false;
    this.hooks.onHud({
      score: this.score, combo: this.combo, lives: this.lives, maxLives: this.watch ? Infinity : LIVES[this.settings.lives],
      stars: this.stars, multiplier: this.multiplier(), state: this.state,
    });
  }

  // -------------------------------------------------------------- drawing

  draw() {
    const { g, w, h, lane, line } = this;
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
    g.fillStyle = `rgba(0,0,0,${0.13 + s * 0.03})`;
    for (let i = 1; i < LANES; i++) g.fillRect(Math.round(i * lane) - 0.5, 0, 1, h);

    // A strip of felt marks the moment to tap.
    g.fillStyle = '#8e1230';
    g.fillRect(0, line - 2.5, w, 5);
    g.fillStyle = 'rgba(142,18,48,.1)';
    g.fillRect(0, line - this.short * 0.5, w, this.short);

    this.fx = this.fx.filter((f) => clock - f.at < (f.kind === 'wrong' ? 700 : 380));
    for (const f of this.fx) if (f.kind === 'wrong') this.drawWrong(f, clock);

    for (let i = this.head; i < (this.tiles?.length || 0); i++) {
      const t = this.tiles[i];
      const b = this.bottom(t);
      if (b < -2) break;
      if (b - t.h < h) this.drawTile(t, b, clock);
    }
    if (this.state === 'ready') this.drawStart(clock);
    if (!this.still.matches) for (const f of this.fx) if (f.kind === 'ring') this.drawRing(f, clock);
    if (this.word) this.drawWord(clock);
  }

  block(x, y, width, height, r) {
    const { g } = this;
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, width, height, r);
    else g.rect(x, y, width, height);
  }

  drawTile(t, b, clock) {
    const { g, lane } = this;
    const x = t.lane * lane + 1.5;
    const y = b - t.h;
    const width = lane - 3;
    if (t.state === DONE && !t.hold) {
      // Played tiles sink away like a pressed key.
      const k = clamp((clock - t.lit) / 220, 0, 1);
      if (k >= 1) return;
      const inset = this.still.matches ? 0 : k * width * 0.12;
      g.globalAlpha = (1 - k) * 0.55;
      g.fillStyle = this.tint;
      this.block(x + inset, y + inset, width - inset * 2, Math.max(2, t.h - inset * 2), 6);
      g.fill();
      g.globalAlpha = 1;
      return;
    }
    if (t.state === MISSED) {
      g.fillStyle = Math.floor(clock / 110) % 2 && this.state === 'over' ? '#ff8b98' : '#e3122d';
      this.block(x, y, width, t.h, 6);
      g.fill();
      return;
    }
    const spent = t.state === DONE;
    const face = g.createLinearGradient(0, y, 0, b);
    if (t.hold) { face.addColorStop(0, mix(this.tint, 1)); face.addColorStop(Math.min(0.9, 1 - this.short / t.h * 0.4), '#1c1c1f'); face.addColorStop(1, '#000'); } else { face.addColorStop(0, '#38383d'); face.addColorStop(0.16, '#151517'); face.addColorStop(1, '#000'); }
    g.globalAlpha = spent ? 0.25 : 1;
    g.fillStyle = face;
    this.block(x, y, width, t.h, 6);
    g.fill();
    if (t.hold) this.drawHold(t, x, y, b, width);
    else {
      g.fillStyle = 'rgba(255,255,255,.2)';
      this.block(x + 6, y + 4, width - 12, 2, 1);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  drawHold(t, x, y, b, width) {
    const { g } = this;
    const mid = x + width / 2;
    const foot = b - this.short * 0.5;
    const top = y + this.short * 0.5;
    if (t.state === HOLDING || t.state === DONE) {
      const reach = t.state === HOLDING ? clamp((this.time - t.t) / t.hold, 0, 1) : clamp((t.paid || 0) / 100 / t.hold, 0, 1);
      const upTo = foot - (foot - top) * reach;
      g.fillStyle = 'rgba(255,255,255,.34)';
      this.block(x, upTo, width, b - upTo, 6);
      g.fill();
    }
    g.fillStyle = 'rgba(255,255,255,.75)';
    g.fillRect(mid - 1.5, top, 3, Math.max(0, foot - top - 9));
    g.lineWidth = 3;
    g.strokeStyle = '#fff';
    g.beginPath();
    g.arc(mid, foot, 9, 0, 6.2832);
    g.stroke();
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(mid, top, 4, 0, 6.2832);
    g.fill();
  }

  drawStart(clock) {
    const { g, lane, line } = this;
    const height = this.tall;
    const x = this.startLane * lane + 1.5;
    const y = line - height / 2;
    const pulse = this.still.matches ? 0 : (Math.sin(clock / 260) + 1) / 2;
    g.fillStyle = '#8e1230';
    this.block(x, y, lane - 3, height, 6);
    g.fill();
    g.strokeStyle = `rgba(142,18,48,${0.5 - pulse * 0.4})`;
    g.lineWidth = 2;
    this.block(x - 3 - pulse * 5, y - 3 - pulse * 5, lane + 3 + pulse * 10, height + 6 + pulse * 10, 10);
    g.stroke();
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `700 ${Math.round(clamp(lane * 0.24, 18, 30))}px Gabarito, system-ui, sans-serif`;
    g.fillText(this.watch ? 'Watch' : 'Start', x + (lane - 3) / 2, line);
  }

  drawRing(f, clock) {
    const { g, lane } = this;
    const k = (clock - f.at) / 380;
    g.globalAlpha = (1 - k) * 0.6;
    g.strokeStyle = this.tint;
    g.lineWidth = 4 * (1 - k) + 0.5;
    g.beginPath();
    g.arc((f.lane + 0.5) * lane, f.y, lane * (0.3 + k * 0.5), 0, 6.2832);
    g.stroke();
    g.globalAlpha = 1;
  }

  drawWrong(f, clock) {
    const { g, lane } = this;
    const k = (clock - f.at) / 700;
    g.globalAlpha = Math.floor(k * 6) % 2 ? 0.35 : 1 - k * 0.5;
    g.fillStyle = '#e3122d';
    this.block(f.lane * lane + 1.5, f.y - this.tall / 2, lane - 3, this.tall, 6);
    g.fill();
    g.globalAlpha = 1;
  }

  drawWord(clock) {
    const { g, w, h } = this;
    const age = clock - this.word.at;
    if (age > 520) { this.word = null; return; }
    const pop = this.still.matches ? 1 : 1 + 0.16 * Math.max(0, 1 - age / 110);
    g.save();
    g.globalAlpha = age < 300 ? 1 : 1 - (age - 300) / 220;
    g.translate(w / 2, h * 0.29);
    g.scale(pop, pop);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.font = `800 ${Math.round(clamp(w * 0.085, 26, 42))}px Gabarito, system-ui, sans-serif`;
    g.lineWidth = 7;
    g.strokeStyle = '#fff';
    g.strokeText(this.word.text, 0, 0);
    g.fillStyle = this.word.color;
    g.fillText(this.word.text, 0, 0);
    g.restore();
  }
}
