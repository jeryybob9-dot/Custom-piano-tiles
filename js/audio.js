// Sound: the piano, song playback, and one clock that both the tiles and the
// taps are measured against.

const AHEAD = 0.18; // schedule piano notes this far in front, in seconds

export class Audio {
  constructor() {
    this.ctx = null;
    this.samples = new Map();
    this.voices = new Set();
    this.play = null;
    this.offset = 0; // extra delay set by the player, seconds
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
      this.master = ctx.createGain();
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -8;
      this.limiter.ratio.value = 6;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.12;
      this.master.connect(this.limiter).connect(ctx.destination);
      this.music = ctx.createGain();
      this.music.connect(this.master);
      this.keys = ctx.createGain();
      this.keys.gain.value = 0.9;
      this.keys.connect(this.master);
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

  piano(note, velocity, when = 0, length = 1.5) {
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
    const end = at + Math.max(0.12, length);
    g.gain.setValueAtTime(loud, at);
    g.gain.setValueAtTime(loud, end);
    g.gain.setTargetAtTime(0, end, 0.09);
    src.connect(g).connect(this.keys);
    src.start(at, s.head);
    src.stop(end + 0.6);
    const voice = { src, g };
    this.voices.add(voice);
    src.onended = () => { this.voices.delete(voice); g.disconnect(); };
    if (this.voices.size > 56) {
      const old = this.voices.values().next().value;
      this.voices.delete(old);
      old.g.gain.cancelScheduledValues(ctx.currentTime);
      old.g.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
    }
  }

  tick() {
    const { ctx } = this;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(1900, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(700, ctx.currentTime + 0.03);
    g.gain.setValueAtTime(0.16, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
    o.connect(g).connect(this.master);
    o.start();
    o.stop(ctx.currentTime + 0.06);
  }

  /**
   * Start a song at a position (which may be negative, for a lead-in).
   * song: { buffer } for a recording, or { score, tapped } for a piano score,
   * where tapped is the set of note numbers the player is responsible for.
   */
  start(song, from) {
    this.stop();
    const { ctx } = this;
    const now = ctx.currentTime + 0.06;
    const play = { song, zero: now - from, stopped: false, next: 0 };
    this.music.gain.cancelScheduledValues(0);
    this.music.gain.setValueAtTime(1, ctx.currentTime);
    this.keys.gain.cancelScheduledValues(0);
    this.keys.gain.setValueAtTime(0.9, ctx.currentTime);
    if (song.buffer) {
      const src = ctx.createBufferSource();
      src.buffer = song.buffer;
      src.connect(this.music);
      if (from < 0) src.start(play.zero, 0);
      else src.start(now, from);
      play.src = src;
    } else {
      const { notes } = song.score;
      while (play.next < notes.length && notes[play.next][0] / 1000 < from) play.next++;
      const pump = () => {
        const until = ctx.currentTime - play.zero + AHEAD;
        for (; play.next < notes.length && notes[play.next][0] / 1000 < until; play.next++) {
          const [t, len, note, vel] = notes[play.next];
          if (!song.tapped.has(play.next)) this.piano(note, vel * 0.92, play.zero + t / 1000, len / 1000);
        }
      };
      pump();
      play.timer = setInterval(pump, 40);
    }
    this.play = play;
    this.drift = null;
  }

  /** Where the listener's ears are in the song right now (or at a past performance.now()). */
  position(at = performance.now()) {
    if (!this.play) return 0;
    const { ctx } = this;
    // The audio clock moves in steps; ride a smooth clock and lean on it gently.
    const raw = ctx.currentTime - performance.now() / 1000;
    if (this.drift === null || Math.abs(raw - this.drift) > 0.05) this.drift = raw;
    else this.drift += (raw - this.drift) * 0.04;
    return at / 1000 + this.drift - this.play.zero - this.latency();
  }

  latency() {
    const out = this.ctx.outputLatency;
    const device = Number.isFinite(out) && out > 0 && out < 0.6 ? out : this.ctx.baseLatency || 0;
    return device + this.offset;
  }

  /** A missed tile leaves a small hole in the music. */
  duck() {
    const g = this.music.gain;
    const t = this.ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(0.3, t, 0.015);
    g.setTargetAtTime(1, t + 0.16, 0.09);
  }

  /** The song winds down like a turntable losing power. */
  windDown() {
    const p = this.play;
    if (!p) return;
    p.stopped = true;
    clearInterval(p.timer);
    const t = this.ctx.currentTime;
    if (p.src) {
      p.src.playbackRate.setValueAtTime(1, t);
      p.src.playbackRate.linearRampToValueAtTime(0.25, t + 0.9);
      p.src.stop(t + 1);
    }
    this.fade(0.9);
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
    p.stopped = true;
    clearInterval(p.timer);
    try { p.src?.stop(); } catch { /* already ended */ }
    for (const v of this.voices) { try { v.src.stop(this.ctx.currentTime + 0.05); } catch { /* ended */ } }
    this.voices.clear();
    this.play = null;
  }
}
