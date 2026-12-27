// Sound: the piano, song playback, and one clock that both the tiles and the
// taps are measured against.

const AHEAD = 0.18; // when only watching, schedule notes this far in front, in seconds
const KEYS = 0.85; // piano volume
const DELAY = 0.07; // from a tap to the start of the song, in seconds

export class Audio {
  constructor() {
    this.ctx = null;
    this.samples = new Map();
    this.voices = new Set();
    this.play = null;
    this.pending = [];
    this.onInterrupt = () => {};
  }

  /** Must first be called from a tap: iPhones keep audio off until then. */
  unlock() {
    if (!this.ctx) {
      // Keep playing when the ring switch is on silent, like a music app.
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ }
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx({ latencyHint: 'interactive' });
      this.ctx = ctx;
      // Recordings go straight out. The piano passes a soft ceiling so big
      // chords never crackle; unlike a compressor it adds no delay to a tap.
      this.music = ctx.createGain();
      this.music.connect(ctx.destination);
      this.keys = ctx.createGain();
      this.keys.gain.value = KEYS;
      const curve = new Float32Array(4097);
      for (let i = 0; i < curve.length; i++) {
        const x = (i / 2048 - 1) * 4;
        const v = Math.abs(x);
        curve[i] = Math.sign(x) * (v < 0.6 ? v : 0.6 + 0.38 * Math.tanh((v - 0.6) / 0.38));
      }
      const ceiling = ctx.createWaveShaper();
      ceiling.curve = curve;
      const scale = ctx.createGain();
      scale.gain.value = 0.25; // the curve covers four times full volume
      this.keys.connect(scale).connect(ceiling).connect(ctx.destination);
      ctx.onstatechange = () => { if (ctx.state !== 'running' && this.play && !this.play.stopped) this.onInterrupt(); };
      if (!navigator.audioSession) this.keepAwake();
    }
    if (this.ctx.state !== 'running') return this.ctx.resume().catch(() => {});
    return Promise.resolve();
  }

  /** Before iOS 17 only a playing media element lifts the silent switch. */
  keepAwake() {
    const n = 800;
    const wav = new Uint8Array(44 + n).fill(128);
    const v = new DataView(wav.buffer);
    const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    s(0, 'RIFF'); v.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); s(36, 'data'); v.setUint32(40, n, true);
    const el = document.createElement('audio');
    el.setAttribute('playsinline', '');
    el.loop = true;
    el.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    el.play().catch(() => {});
    this.silent = el;
  }

  decode(data) {
    return new Promise((resolve, reject) => { this.ctx.decodeAudioData(data, resolve, reject)?.catch?.(reject); });
  }

  loadPiano() {
    this.pianoReady ??= Promise.all(Array.from({ length: 26 }, (_, i) => 27 + i * 3).map(async (note) => {
      const res = await fetch(`assets/piano/${note}.mp3`);
      if (!res.ok) throw new Error('The piano sounds did not load');
      const buffer = await this.decode(await res.arrayBuffer());
      // Decoders pad the start by different amounts, so find the hammer itself.
      const d = buffer.getChannelData(0);
      let top = 0;
      for (let i = 0; i < Math.min(d.length, 20000); i++) top = Math.max(top, Math.abs(d[i]));
      let head = 0;
      while (head < d.length && Math.abs(d[head]) < top * 0.06) head++;
      this.samples.set(note, { buffer, head: Math.max(0, head / buffer.sampleRate - 0.002) });
    })).catch((e) => { this.pianoReady = null; throw e; });
    return this.pianoReady;
  }

  piano(note, velocity, when = 0, length = 1.5, out = this.keys) {
    const base = Math.min(102, Math.max(27, 27 + Math.round((note - 27) / 3) * 3));
    const s = this.samples.get(base);
    if (!s) return;
    const { ctx } = this;
    const at = Math.max(ctx.currentTime, when);
    const src = ctx.createBufferSource();
    src.buffer = s.buffer;
    src.playbackRate.value = 2 ** ((note - base) / 12);
    const g = ctx.createGain();
    const loud = (velocity / 100) ** 1.7 * 0.95;
    // Let notes ring on a little, as if the pedal were half down.
    const end = at + Math.max(0.3, length);
    g.gain.setValueAtTime(loud, at);
    g.gain.setValueAtTime(loud, end);
    g.gain.setTargetAtTime(0, end, 0.16);
    src.connect(g).connect(out);
    src.start(at, s.head);
    src.stop(end + 1);
    const voice = { src, g, at };
    this.voices.add(voice);
    src.onended = () => { this.voices.delete(voice); g.disconnect(); };
    if (this.voices.size > 56) {
      const old = this.voices.values().next().value;
      this.voices.delete(old);
      old.g.gain.cancelScheduledValues(ctx.currentTime);
      old.g.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    }
    return voice;
  }

  /** One tap on a piano piece: its notes now, and any small notes that follow before the next tile. */
  strike(notes, tile, speed = 1) {
    const now = this.ctx.currentTime;
    // The new tile takes over from whatever the last one had left to play.
    for (const v of this.pending) if (v.at > now + 0.01) { try { v.src.stop(); } catch { /* not started */ } }
    this.pending = [];
    for (const [i, wait] of tile.notes) {
      const [, len, note, vel] = notes[i];
      const v = this.piano(note, vel, wait ? now + wait / speed : 0, len / 1000);
      if (v && wait) this.pending.push(v);
    }
  }

  /** A tap keeps a built-in recording sounding for this long. The song itself never stops or jumps. */
  open(seconds) {
    const gate = this.play?.gate;
    if (!gate) return;
    const t = this.ctx.currentTime;
    gate.gain.cancelScheduledValues(t);
    gate.gain.setTargetAtTime(1, t, 0.006);
    gate.gain.setTargetAtTime(0, t + seconds, 0.09);
  }

  /**
   * Start the clock at a position, which may be negative for a lead-in.
   *
   * how    'aloud'  the song plays straight through, whatever the player does
   *        'tapped' the recording runs on in silence and taps open it up
   *        'silent' nothing plays by itself; piano taps bring their own notes
   * rate, climb, top   speed now, gain in speed per second, and highest speed
   * loop   [from, to] in seconds, to go round for ever
   */
  start(song, from, { how = 'silent', rate = 1, climb = 0, top = rate, loop } = {}) {
    this.stop();
    const { ctx } = this;
    const play = { at: ctx.currentTime + DELAY, from, rate, climb, top, how, heard: how !== 'silent', stopped: false, next: 0 };
    play.lag = play.heard ? this.latency() : 0;
    play.ease = DELAY + play.lag;
    for (const [bus, v] of [[this.music.gain, 1], [this.keys.gain, KEYS]]) {
      bus.cancelScheduledValues(0);
      bus.setValueAtTime(v, ctx.currentTime);
    }
    this.drift = null;
    this.play = play;
    if (how === 'silent') return;
    if (song.buffer) {
      const src = ctx.createBufferSource();
      const gate = ctx.createGain();
      src.buffer = song.buffer;
      src.connect(gate).connect(this.music);
      gate.gain.value = 0;
      if (how === 'tapped') play.gate = gate;
      const when = from < 0 ? play.at + this.waitFor(-from) : play.at;
      if (how === 'aloud') { gate.gain.setValueAtTime(0, when); gate.gain.linearRampToValueAtTime(1, when + (from > 0 ? 0.04 : 0.002)); }
      if (climb) {
        src.playbackRate.setValueAtTime(rate, play.at);
        src.playbackRate.linearRampToValueAtTime(top, play.at + (top - rate) / climb);
      } else src.playbackRate.value = rate;
      let offset = Math.max(0, from);
      if (loop) {
        [src.loopStart, src.loopEnd] = loop;
        src.loop = true;
        if (offset >= loop[1]) offset = loop[0] + ((offset - loop[0]) % (loop[1] - loop[0]));
      }
      src.start(when, offset);
      play.src = src;
    } else {
      const { notes } = song.score;
      while (play.next < notes.length && notes[play.next][0] / 1000 < from) play.next++;
      const pump = () => {
        const until = from + ctx.currentTime - play.at + AHEAD;
        for (; play.next < notes.length && notes[play.next][0] / 1000 < until; play.next++) {
          const [t, len, note, vel] = notes[play.next];
          this.piano(note, vel, play.at + t / 1000 - from, len / 1000);
        }
      };
      pump();
      play.timer = setInterval(pump, 40);
    }
  }

  /** How long after starting until the song has moved on by this much. */
  waitFor(distance) {
    const { rate, climb } = this.play;
    return climb ? (Math.sqrt(rate * rate + 2 * climb * distance) - rate) / climb : distance / rate;
  }

  /**
   * Seconds since start as heard now, or at a past performance.now(). Sound
   * takes a moment to begin and to reach the ear. The board spends that moment
   * gathering speed from a standstill, so it neither waits nor steps back.
   */
  since(at) {
    const p = this.play;
    if (this.drift === null) this.drift = this.ctx.currentTime - performance.now() / 1000;
    const t = at / 1000 + this.drift - p.at - p.lag;
    if (p.ease < 0 || t >= p.ease) return t;
    const since = Math.max(0, t + p.ease);
    return (since * since) / (4 * p.ease);
  }

  /**
   * Called once a frame. The audio clock moves in uneven steps, so the board
   * rides the screen's smooth clock and is only nudged, never jerked, towards
   * the sound. With nothing playing by itself there is nothing to follow.
   * Even a big gap, such as a phone slow to wake its speaker, is closed by
   * running a little fast or slow, never by moving the tiles in one go.
   */
  settle() {
    if (!this.play?.heard || this.drift === null) return;
    const error = this.ctx.currentTime - performance.now() / 1000 - this.drift;
    const size = Math.abs(error);
    const most = size < 0.03 ? 0.0002 : 0.0025;
    this.drift += size > 0.5 ? error : Math.max(-most, Math.min(most, error * 0.03 + (size < 0.03 ? 0 : error)));
    this.play.lag += Math.max(-0.0005, Math.min(0.0005, this.latency() - this.play.lag));
  }

  /** Where the board is in the song right now, or at a past performance.now(). */
  position(at = performance.now()) {
    const p = this.play;
    if (!p) return 0;
    const t = this.since(at);
    if (t <= 0 || !p.climb) return p.from + t * p.rate;
    const peak = (p.top - p.rate) / p.climb;
    const rising = Math.min(t, peak);
    return p.from + p.rate * rising + (p.climb * rising * rising) / 2 + (t - rising) * p.top;
  }

  /** Change speed on the spot, without a gap in the sound. */
  setRate(rate) {
    const p = this.play;
    if (!p) return;
    const t = this.ctx.currentTime;
    p.from += Math.max(0, t - p.at) * p.rate;
    p.at = Math.max(t, p.at);
    Object.assign(p, { rate, top: rate, climb: 0, ease: -1 });
    p.src?.playbackRate.setValueAtTime(rate, t);
  }

  /** The off-key clang of a mistake: a low cluster, if the piano has loaded. */
  sour() {
    if (!this.ctx) return;
    // It has its own way out, since the song is being faded away.
    const out = this.ctx.createGain();
    out.gain.value = 0.7;
    out.connect(this.ctx.destination);
    for (const n of [40, 41, 46]) this.piano(n, 78, 0, 0.5, out);
    setTimeout(() => out.disconnect(), 2500);
  }

  /** Speed the song is running at. */
  rate() {
    const p = this.play;
    return p ? Math.min(p.top, p.rate + p.climb * Math.max(0, this.since(performance.now()))) : 1;
  }

  /** How long sound takes to reach the speaker, for keeping the picture with it. */
  latency() {
    const out = this.ctx.outputLatency;
    return Number.isFinite(out) && out > 0 && out < 0.6 ? out : this.ctx.baseLatency || 0;
  }

  fade(seconds) {
    const t = this.ctx.currentTime;
    for (const bus of [this.music.gain, this.keys.gain]) {
      bus.cancelScheduledValues(t);
      bus.setValueAtTime(bus.value, t);
      bus.linearRampToValueAtTime(0, t + seconds);
    }
    if (this.play) { this.play.stopped = true; clearInterval(this.play.timer); }
  }

  stop() {
    const p = this.play;
    if (!p) return;
    this.pending = [];
    p.stopped = true;
    clearInterval(p.timer);
    if (p.src) {
      // Ease out rather than cutting the wave off, which clicks.
      const t = this.ctx.currentTime;
      this.music.gain.cancelScheduledValues(t);
      const { src } = p;
      const out = this.music;
      this.music = this.ctx.createGain();
      this.music.connect(this.ctx.destination);
      out.gain.setTargetAtTime(0, t, 0.012);
      try { src.stop(t + 0.08); } catch { /* already ended */ }
      src.onended = () => out.disconnect();
    }
    for (const v of this.voices) { try { v.src.stop(this.ctx.currentTime + 0.05); } catch { /* ended */ } }
    this.voices.clear();
    this.play = null;
  }
}
