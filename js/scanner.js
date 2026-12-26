/* Song scanner.
 *
 * Turns raw audio samples into a musical map: tempo, beat grid, bar lines and
 * every audible note/drum onset with its strength, pitch and length. The chart
 * builder (chart.js) then picks tiles from that map.
 *
 * Plain script with no imports, so the same file runs as a Web Worker in the
 * app and through require() in the tests.
 */
(function (root) {
  'use strict';

  const VERSION = 1;

  // ---------------------------------------------------------------- helpers

  function makeFFT(n) {
    const bits = Math.log2(n) | 0;
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      rev[i] = r;
    }
    const cos = new Float64Array(n / 2);
    const sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / n);
      sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    return function fft(re, im) {
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1;
        const step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = 0, k = 0; j < half; j++, k += step) {
            const a = i + j;
            const b = a + half;
            const tr = re[b] * cos[k] + im[b] * sin[k];
            const ti = im[b] * cos[k] - re[b] * sin[k];
            re[b] = re[a] - tr; im[b] = im[a] - ti;
            re[a] += tr; im[a] += ti;
          }
        }
      }
    };
  }

  function hann(n) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    return w;
  }

  function quantile(arr, q) {
    if (!arr.length) return 0;
    const a = Float64Array.from(arr).sort();
    return a[Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))))];
  }

  /** Centred moving average, O(n). */
  function movingMean(x, radius) {
    const n = x.length;
    const out = new Float32Array(n);
    let sum = 0;
    let lo = 0;
    let hi = -1;
    for (let i = 0; i < n; i++) {
      while (hi < Math.min(n - 1, i + radius)) sum += x[++hi];
      while (lo < i - radius) sum -= x[lo++];
      out[i] = sum / (hi - lo + 1);
    }
    return out;
  }

  /** Low-pass then drop every other sample until the rate is close to 22 kHz. */
  function decimate(x, sr) {
    const taps = [-0.0126, 0, 0.0484, 0, -0.1507, 0, 0.6149, 1, 0.6149, 0, -0.1507, 0, 0.0484, 0, -0.0126];
    const gain = taps.reduce((a, b) => a + b, 0);
    while (sr >= 40000) {
      const n = x.length >> 1;
      const y = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const c = i * 2;
        let s = 0;
        for (let k = 0; k < 15; k++) {
          const j = c + k - 7;
          if (taps[k] !== 0 && j >= 0 && j < x.length) s += taps[k] * x[j];
        }
        y[i] = s / gain;
      }
      x = y;
      sr /= 2;
    }
    return { x, sr };
  }

  // --------------------------------------------------- spectral novelty

  const FFT_SIZE = 1024;
  const HOP = 128;
  // A Hann window reports the steepest rise a little before the attack reaches
  // its centre. Measured against synthetic audio with known note times.
  const ONSET_BIAS = 0.0035;

  function novelty(x, sr, progress) {
    const fft = makeFFT(FFT_SIZE);
    const win = hann(FFT_SIZE);
    const frames = Math.max(1, Math.floor((x.length + FFT_SIZE) / HOP) - 1);
    const fps = sr / HOP;

    // Overlapping triangular bands, evenly spaced on the mel scale.
    const BANDS = 72;
    const mel = (f) => 2595 * Math.log10(1 + f / 700);
    const inv = (m) => 700 * (10 ** (m / 2595) - 1);
    const mLo = mel(35);
    const mHi = mel(Math.min(10000, sr * 0.47));
    const edges = [];
    for (let b = 0; b < BANDS + 2; b++) {
      edges.push((inv(mLo + ((mHi - mLo) * b) / (BANDS + 1)) * FFT_SIZE) / sr);
    }
    const bands = [];
    for (let b = 0; b < BANDS; b++) {
      const l = edges[b];
      const c = edges[b + 1];
      const r = edges[b + 2];
      const idx = [];
      const wt = [];
      for (let k = Math.floor(l); k <= Math.ceil(r); k++) {
        const w = k <= c ? 1 - (c - k) / Math.max(1, c - l) : 1 - (k - c) / Math.max(1, r - c);
        if (w > 0 && k > 0 && k < FFT_SIZE / 2) { idx.push(k); wt.push(w); }
      }
      const total = wt.reduce((a, v) => a + v, 0) || 1;
      bands.push({ idx, wt: wt.map((w) => w / total), hz: (c * sr) / FFT_SIZE });
    }
    const lowEnd = bands.findIndex((b) => b.hz > 180);
    const highStart = bands.findIndex((b) => b.hz > 3200);

    let peak = 1e-6;
    for (let i = 0; i < x.length; i++) {
      const a = x[i] < 0 ? -x[i] : x[i];
      if (a > peak) peak = a;
    }
    const scale = 1 / peak;

    const LAG = 3;
    const hist = [];
    for (let i = 0; i <= LAG; i++) hist.push(new Float32Array(BANDS));
    const all = new Float32Array(frames);
    const low = new Float32Array(frames);
    const high = new Float32Array(frames);
    const level = new Float32Array(frames);
    const re = new Float64Array(FFT_SIZE);
    const im = new Float64Array(FFT_SIZE);
    const half = FFT_SIZE / 2;

    // Two real frames share one complex FFT.
    const mags = [new Float32Array(half), new Float32Array(half)];
    for (let f = 0; f < frames; f += 2) {
      for (let i = 0; i < FFT_SIZE; i++) {
        const a = f * HOP - half + i;
        const b = a + HOP;
        re[i] = a >= 0 && a < x.length ? x[a] * win[i] * scale : 0;
        im[i] = b >= 0 && b < x.length ? x[b] * win[i] * scale : 0;
      }
      fft(re, im);
      for (let k = 1; k < half; k++) {
        const j = FFT_SIZE - k;
        const ar = (re[k] + re[j]) / 2;
        const ai = (im[k] - im[j]) / 2;
        const br = (im[k] + im[j]) / 2;
        const bi = (re[j] - re[k]) / 2;
        mags[0][k] = Math.sqrt(ar * ar + ai * ai);
        mags[1][k] = Math.sqrt(br * br + bi * bi);
      }
      for (let z = 0; z < 2 && f + z < frames; z++) {
        const t = f + z;
        const cur = hist[t % (LAG + 1)];
        const prev = hist[(t + 1) % (LAG + 1)]; // LAG frames ago
        const mag = mags[z];
        let lv = 0;
        let sAll = 0;
        let sLow = 0;
        let sHigh = 0;
        for (let b = 0; b < BANDS; b++) {
          const { idx, wt } = bands[b];
          let e = 0;
          for (let q = 0; q < idx.length; q++) e += mag[idx[q]] * wt[q];
          lv += e;
          const v = Math.log(1 + 12 * e);
          cur[b] = v;
          // Comparing with the loudest neighbouring band ignores vibrato.
          let ref = prev[b];
          if (b > 0 && prev[b - 1] > ref) ref = prev[b - 1];
          if (b < BANDS - 1 && prev[b + 1] > ref) ref = prev[b + 1];
          const d = v - ref;
          if (d > 0 && t >= LAG) {
            sAll += d;
            if (b < lowEnd) sLow += d;
            if (b >= highStart) sHigh += d;
          }
        }
        all[t] = sAll / BANDS;
        low[t] = sLow / Math.max(1, lowEnd);
        high[t] = sHigh / Math.max(1, BANDS - highStart);
        level[t] = lv / BANDS;
      }
      if ((f & 2047) === 0) progress(f / frames);
    }
    return { all, low, high, level, fps, frames };
  }

  // -------------------------------------------------------------- onsets

  function pickOnsets(nov, x, sr) {
    const { all, low, high, level, fps, frames } = nov;
    // Even out loud and quiet passages so a soft verse still gets its notes.
    const local = movingMean(all, Math.round(fps * 3));
    let mean = 0;
    for (let i = 0; i < frames; i++) mean += all[i];
    mean = mean / frames || 1e-6;
    const odf = new Float32Array(frames);
    for (let i = 0; i < frames; i++) odf[i] = all[i] / (0.65 * local[i] + 0.35 * mean + 1e-6);

    const levelRef = quantile(level.filter((_, i) => i % 8 === 0), 0.9) || 1e-6;
    const near = movingMean(odf, Math.round(fps * 0.09));
    const reach = Math.max(2, Math.round(fps * 0.028));
    const onsets = [];
    for (let i = 1; i < frames - 1; i++) {
      const v = odf[i];
      if (v < 0.9 || v < near[i] * 1.22 + 0.22) continue;
      let top = true;
      for (let k = Math.max(0, i - reach); k <= Math.min(frames - 1, i + reach); k++) {
        if (odf[k] > v || (odf[k] === v && k < i)) { top = false; break; }
      }
      if (!top) continue;
      const ahead = Math.min(frames - 1, i + 4);
      if (level[ahead] < levelRef * 0.012) continue; // silence or noise floor
      const a = odf[i - 1];
      const c = odf[i + 1];
      const den = a - 2 * v + c;
      const shift = den < 0 ? (0.5 * (a - c)) / den : 0;
      const t = (i + shift) / fps + ONSET_BIAS;
      let lo = 0;
      let hi = 0;
      for (let k = Math.max(0, i - 2); k <= Math.min(frames - 1, i + 2); k++) {
        if (low[k] > lo) lo = low[k];
        if (high[k] > hi) hi = high[k];
      }
      onsets.push({ t: Math.max(0, t), raw: v, abs: all[i], low: lo, high: hi, frame: i });
    }

    // Strength 0..1 by rank-like scaling, so one huge crash can't flatten the rest.
    const ref = quantile(onsets.map((o) => o.raw), 0.85) || 1;
    const lref = quantile(onsets.map((o) => o.low), 0.85) || 1;
    const href = quantile(onsets.map((o) => o.high), 0.85) || 1;
    for (const o of onsets) {
      o.s = Math.min(1, 0.85 * Math.pow(o.raw / ref, 0.8));
      o.low = Math.min(1, o.low / lref);
      o.high = Math.min(1, o.high / href);
    }

    return { onsets, odf };
  }

  /** Strongest melodic pitch just after each onset, as a MIDI note number. */
  function addPitch(onsets, x, sr) {
    const N = 4096;
    const fft = makeFFT(N);
    const win = hann(N);
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    const before = new Float32Array(N / 2);
    const after = new Float32Array(N / 2);
    const load = (start, out) => {
      for (let i = 0; i < N; i++) {
        const j = start + i;
        re[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0;
        im[i] = 0;
      }
      fft(re, im);
      for (let k = 0; k < N / 2; k++) out[k] = Math.sqrt(Math.hypot(re[k], im[k]));
    };
    const at = (m, bin) => {
      const k = bin | 0;
      return k + 1 < m.length ? m[k] + (m[k + 1] - m[k]) * (bin - k) : 0;
    };
    let last = 69;
    for (const o of onsets) {
      const s = Math.round(o.t * sr);
      load(s - N + 200, before);
      load(s + 60, after);
      // Favour what is new at this onset over notes still ringing.
      for (let k = 0; k < N / 2; k++) after[k] = Math.max(0, after[k] - 0.6 * before[k]);
      let best = -1;
      let note = last;
      for (let m = 48; m <= 91; m += 0.5) {
        const bin = (440 * 2 ** ((m - 69) / 12) * N) / sr;
        const v = at(after, bin) + 0.6 * at(after, bin * 2) + 0.4 * at(after, bin * 3) + 0.25 * at(after, bin * 4)
          - 0.45 * at(after, bin / 2) - 0.3 * at(after, bin * 1.5);
        const w = v * (1 - Math.min(0.25, Math.abs(m - last) * 0.008));
        if (w > best) { best = w; note = m; }
      }
      o.p = note;
      last = last * 0.6 + note * 0.4;
    }
  }

  /** How long each sound rings before it fades or something as strong replaces it. */
  function addLength(onsets, nov) {
    const { level, fps, frames } = nov;
    for (let n = 0; n < onsets.length; n++) {
      const o = onsets[n];
      let peak = 0;
      for (let k = o.frame; k < Math.min(frames, o.frame + 10); k++) peak = Math.max(peak, level[k]);
      let stop = Math.min(frames - 1, o.frame + Math.round(fps * 4));
      for (let m = n + 1; m < onsets.length && onsets[m].frame < stop; m++) {
        if (onsets[m].s > o.s * 0.9 && (Math.abs(onsets[m].p - o.p) > 0.6 || onsets[m].s > 0.6)) { stop = onsets[m].frame; break; }
      }
      let k = o.frame + 6;
      while (k < stop && level[k] > peak * 0.36) k++;
      o.len = (k - o.frame) / fps;
    }
  }

  // --------------------------------------------------------- tempo & beats

  /** Autocorrelation of the novelty curve inside one window, per lag. */
  function autocorr(env, from, to, maxLag) {
    const out = new Float32Array(maxLag + 1);
    const n = to - from;
    let mean = 0;
    for (let i = from; i < to; i++) mean += env[i];
    mean /= n || 1;
    for (let lag = 0; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = from; i < to - lag; i++) s += (env[i] - mean) * (env[i + lag] - mean);
      out[lag] = s / Math.max(1, n - lag);
    }
    const z = out[0] || 1;
    for (let lag = 0; lag <= maxLag; lag++) out[lag] /= z;
    return out;
  }

  function trackBeats(odf, fps, duration) {
    // Work at about 86 frames per second, lightly smoothed.
    const step = Math.max(1, Math.round(fps / 86));
    const rate = fps / step;
    const n = Math.floor(odf.length / step);
    const env = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let m = 0;
      for (let k = 0; k < step; k++) m = Math.max(m, odf[i * step + k]);
      env[i] = Math.min(6, m);
    }
    const base = movingMean(env, Math.round(rate * 0.5));
    for (let i = 0; i < n; i++) env[i] = Math.max(0, env[i] - base[i] * 0.9);
    const smooth = movingMean(env, 1);

    // Candidate tempi, 54 to 216 BPM on a log scale.
    const T = 97;
    const bpms = Array.from({ length: T }, (_, i) => 54 * 2 ** (i / 48));
    const lagOf = bpms.map((b) => (60 * rate) / b);
    const maxLag = Math.ceil(lagOf[0] * 4) + 2;
    const winLen = Math.round(rate * 10);
    const winHop = Math.round(rate * 2);
    const spots = [];
    for (let c = 0; c < Math.max(1, n - winLen / 2); c += winHop) {
      spots.push([Math.max(0, c - (winLen >> 1)), Math.min(n, c + (winLen >> 1))]);
    }
    const lerp = (a, p) => { const k = p | 0; return k + 1 < a.length ? a[k] + (a[k + 1] - a[k]) * (p - k) : 0; };
    const near = (a, p) => Math.max(lerp(a, p - 0.6), lerp(a, p), lerp(a, p + 0.6));
    const score = spots.map(([a, b]) => {
      const ac = autocorr(smooth, a, b, Math.min(maxLag, b - a - 1));
      return bpms.map((bpm, i) => {
        const L = lagOf[i];
        const comb = near(ac, L) + 0.7 * near(ac, L * 2) + 0.35 * near(ac, L * 3) + 0.45 * near(ac, L * 4) + 0.35 * near(ac, L / 2);
        const prior = Math.exp(-0.5 * (Math.log2(bpm / 116) / 0.75) ** 2);
        return Math.max(0, comb) * prior;
      });
    });

    // Best tempo path through the song: jumps are allowed but expensive.
    const total = new Float64Array(T);
    for (const row of score) for (let i = 0; i < T; i++) total[i] += row[i] / score.length;
    const cost = [];
    let prev = score[0].map((v, i) => v + total[i] * 1.5);
    for (let s = 1; s < score.length; s++) {
      const cur = new Array(T);
      const from = new Int16Array(T);
      for (let i = 0; i < T; i++) {
        let best = -1e9;
        let arg = i;
        for (let j = 0; j < T; j++) {
          const v = prev[j] - Math.min(2.2, Math.abs(i - j) * 0.14);
          if (v > best) { best = v; arg = j; }
        }
        cur[i] = best + score[s][i] + total[i] * 1.5;
        from[i] = arg;
      }
      cost.push(from);
      prev = cur;
    }
    let k = prev.indexOf(Math.max(...prev));
    const path = new Array(score.length);
    for (let s = score.length - 1; s >= 0; s--) {
      path[s] = k;
      if (s > 0) k = cost[s - 1][k];
    }
    const periodAt = (i) => {
      const s = Math.min(path.length - 1, Math.max(0, i / winHop));
      const a = Math.floor(s);
      const b = Math.min(path.length - 1, a + 1);
      return lagOf[path[a]] + (lagOf[path[b]] - lagOf[path[a]]) * (s - a);
    };

    // Dynamic programming beat tracker (after Ellis, 2007) with a local period.
    const sd = Math.sqrt(smooth.reduce((a, v) => a + v * v, 0) / n) || 1;
    const dp = new Float64Array(n);
    const back = new Int32Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      const P = periodAt(i);
      let best = 0;
      let arg = -1;
      for (let j = Math.max(0, Math.round(i - P * 1.9)); j <= i - P * 0.55; j++) {
        const d = Math.log((i - j) / P);
        const v = dp[j] - 90 * d * d;
        if (arg < 0 || v > best) { best = v; arg = j; }
      }
      dp[i] = smooth[i] / sd + (arg >= 0 && best > 0 ? best : 0);
      back[i] = arg >= 0 && best > 0 ? arg : -1;
    }
    let end = n - 1;
    const tail = Math.max(0, Math.round(n - periodAt(n - 1) * 1.6));
    for (let i = tail; i < n; i++) if (dp[i] > dp[end]) end = i;
    const raw = [];
    for (let i = end; i >= 0; i = back[i]) raw.push(i / rate);
    raw.reverse();
    let peak = 0;
    for (const s of path) peak += total[s] / path.length;
    return { beats: raw, confidence: Math.max(0, Math.min(1, peak / 1.6)), duration };
  }

  /**
   * Pull the tracked beats onto the actual attacks, then smooth them. Studio
   * tracks have a steady click, so a line fitted through the neighbours beats
   * any single detection; live playing keeps its natural push and pull.
   */
  function refineBeats(beats, onsets, duration) {
    if (beats.length < 4) return { beats, jitter: 1 };
    const times = onsets.map((o) => o.t);
    const nearest = (t) => {
      let a = 0;
      let b = times.length;
      while (a < b) { const m = (a + b) >> 1; if (times[m] < t) a = m + 1; else b = m; }
      let best = null;
      for (let i = Math.max(0, a - 2); i < Math.min(times.length, a + 2); i++) {
        const d = Math.abs(times[i] - t);
        if (d < 0.06 && (!best || onsets[i].s - d * 6 > best.s - Math.abs(best.t - t) * 6)) best = onsets[i];
      }
      return best;
    };
    let cur = beats.slice();
    let jitter = 1;
    let R = 10;
    for (let pass = 0; pass < 4; pass++) {
      const obs = cur.map((t) => { const o = nearest(t); return o ? { t: o.t, w: 0.15 + o.s } : { t, w: 0.03 }; });
      const errs = [];
      const next = cur.map((_, i) => {
        let sw = 0; let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
        for (let j = Math.max(0, i - R); j <= Math.min(cur.length - 1, i + R); j++) {
          const u = (j - i) / (R + 1);
          const w = obs[j].w * (1 - u * u);
          sw += w; sx += w * (j - i); sy += w * obs[j].t; sxx += w * (j - i) ** 2; sxy += w * (j - i) * obs[j].t;
        }
        const den = sw * sxx - sx * sx;
        const fit = den > 1e-9 ? (sxx * sy - sx * sxy) / den : cur[i];
        if (obs[i].w > 0.1) errs.push(Math.abs(fit - obs[i].t));
        return fit;
      });
      jitter = quantile(errs, 0.5);
      // Tempo that bends needs a shorter ruler.
      if (jitter > 0.005) R = Math.max(3, R >> 1);
      // Expressive timing: trust the individual attacks more.
      const trust = Math.min(0.85, Math.max(0, (jitter - 0.008) / 0.02));
      cur = next.map((f, i) => (obs[i].w > 0.1 ? f + (obs[i].t - f) * trust : f));
    }

    // Extend the grid to both ends of the song.
    const gap = (a) => quantile(a.slice(1).map((t, i) => t - a[i]), 0.5);
    const head = gap(cur.slice(0, 9));
    while (cur[0] - head > -0.02) cur.unshift(Math.max(0, cur[0] - head));
    const foot = gap(cur.slice(-9));
    while (cur[cur.length - 1] + foot < duration) cur.push(cur[cur.length - 1] + foot);
    return { beats: cur, jitter };
  }

  /** Which beats start a bar, and whether bars hold three or four beats. */
  function findBars(beats, onsets) {
    const f = beats.map(() => 0);
    let i = 0;
    for (const o of onsets) {
      while (i + 1 < beats.length && Math.abs(beats[i + 1] - o.t) <= Math.abs(beats[i] - o.t)) i++;
      if (Math.abs(beats[i] - o.t) < 0.05) f[i] = Math.max(f[i], o.low * 0.7 + o.s * 0.3 + Math.min(1, o.len) * 0.25);
    }
    const run = (meter) => {
      const sums = new Array(meter).fill(0);
      f.forEach((v, j) => { sums[j % meter] += v; });
      const avg = sums.map((s) => (s * meter) / Math.max(1, f.length));
      const best = avg.indexOf(Math.max(...avg));
      const others = avg.filter((_, j) => j !== best).reduce((a, v) => a + v, 0) / (meter - 1);
      return { meter, phase: best, lift: avg[best] / (others + 0.05) };
    };
    const four = run(4);
    const three = run(3);
    return three.lift > four.lift * 1.12 ? three : four;
  }

  /** Label every onset with its place in the beat, choosing straight or triplet feel locally. */
  function placeOnGrid(onsets, beats, bars) {
    if (beats.length < 2) return;
    let b = 0;
    for (const o of onsets) {
      while (b + 2 < beats.length && beats[b + 1] <= o.t) b++;
      o.beat = b;
      o.phase = (o.t - beats[b]) / (beats[b + 1] - beats[b]);
    }
    const error = (phase, div) => { const v = phase * div; return Math.abs(v - Math.round(v)) * 4; }; // 1 = random
    const nBeats = beats.length;
    const straight = new Float64Array(nBeats + 1);
    const triplet = new Float64Array(nBeats + 1);
    const weight = new Float64Array(nBeats + 1);
    for (const o of onsets) {
      if (o.phase < 0 || o.phase > 1) continue;
      straight[o.beat] += error(o.phase, 4) * o.s;
      triplet[o.beat] += error(o.phase, 3) * o.s;
      weight[o.beat] += o.s;
    }
    const sum = (a, i) => { let s = 0; for (let j = Math.max(0, i - 6); j <= Math.min(nBeats - 1, i + 6); j++) s += a[j]; return s; };
    const isTriplet = beats.map((_, i) => {
      const w = sum(weight, i) || 1;
      return sum(triplet, i) / w < (sum(straight, i) / w) * 0.72;
    });
    for (const o of onsets) {
      const div = isTriplet[o.beat] ? 3 : 4;
      const period = beats[Math.min(nBeats - 1, o.beat + 1)] - beats[o.beat] || 0.5;
      const slot = Math.round(o.phase * div);
      const grid = beats[o.beat] + (slot / div) * period;
      const off = Math.abs(grid - o.t);
      const whole = slot % div === 0;
      const beatNo = o.beat + (slot === div ? 1 : 0);
      const first = whole && (((beatNo - bars.phase) % bars.meter) + bars.meter) % bars.meter === 0;
      const depth = first ? 1 : whole ? 0.85 : div === 4 && slot === 2 ? 0.55 : div === 3 ? 0.42 : 0.25;
      const tight = Math.max(0, 1 - off / Math.min(0.055, (period / div) * 0.45));
      o.m = depth * tight;
      // A hair off the grid is detection noise; further off is how it was played.
      if (off < 0.016) o.t = grid;
      else if (off < 0.028) o.t += (grid - o.t) * 0.5;
    }
  }

  // ---------------------------------------------------------------- main

  function scan(samples, sampleRate, onProgress) {
    const say = onProgress || (() => {});
    say('listen', 0);
    const duration = samples.length / sampleRate;
    const { x, sr } = decimate(samples, sampleRate);
    const nov = novelty(x, sr, (p) => say('listen', p));
    say('onsets', 0);
    const { onsets, odf } = pickOnsets(nov, x, sr);
    if (onsets.length < 8) return { version: VERSION, duration, empty: true, events: [], beats: [] };
    addPitch(onsets, x, sr);
    addLength(onsets, nov);
    say('beats', 0);
    const tracked = trackBeats(odf, nov.fps, duration);
    const { beats, jitter } = refineBeats(tracked.beats, onsets, duration);
    const bars = findBars(beats, onsets);
    placeOnGrid(onsets, beats, bars);

    const gaps = beats.slice(1).map((t, i) => t - beats[i]);
    const bpm = 60 / (quantile(gaps, 0.5) || 0.5);

    // Loudness of each beat, 0..1, so the chart can swell with the song.
    const lref = quantile(nov.level.filter((_, i) => i % 8 === 0), 0.95) || 1e-6;
    const energy = beats.map((t, i) => {
      const a = Math.max(0, Math.round(t * nov.fps));
      const b = Math.min(nov.frames, Math.round((beats[i + 1] ?? t + 0.5) * nov.fps));
      let s = 0;
      for (let k = a; k < b; k++) s += nov.level[k];
      return round(Math.min(1, Math.sqrt(s / Math.max(1, b - a) / lref)), 3);
    });

    // Small waveform for the song sheet.
    const W = 240;
    const wave = [];
    for (let i = 0; i < W; i++) {
      let p = 0;
      const a = Math.floor((i * nov.frames) / W);
      const b = Math.floor(((i + 1) * nov.frames) / W);
      for (let k = a; k < b; k++) p = Math.max(p, nov.level[k]);
      wave.push(round(Math.min(1, Math.sqrt(p / (lref * 1.6))), 2));
    }
    say('done', 1);
    return {
      version: VERSION,
      duration,
      bpm: round(bpm, 1),
      confidence: round(tracked.confidence, 2),
      jitter: round(jitter, 4),
      meter: bars.meter,
      barPhase: bars.phase,
      beats: beats.map((t) => round(t, 4)),
      energy,
      wave,
      events: onsets.map((o) => ({
        t: round(o.t, 4), s: round(o.s, 3), m: round(o.m || 0, 3), p: o.p, len: round(o.len, 3), low: round(o.low, 2), high: round(o.high, 2),
      })),
    };
  }

  function round(v, d) { const k = 10 ** d; return Math.round(v * k) / k; }

  const api = { scan, VERSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    root.onmessage = (e) => {
      const { samples, sampleRate } = e.data;
      try {
        const result = scan(samples, sampleRate, (stage, p) => root.postMessage({ stage, p }));
        root.postMessage({ result });
      } catch (err) {
        root.postMessage({ error: String((err && err.message) || err) });
      }
    };
  } else root.SongScanner = api;
})(typeof self !== 'undefined' ? self : globalThis);
