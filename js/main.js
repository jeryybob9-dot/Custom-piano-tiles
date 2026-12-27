// Screens: song list, song sheet (scan and difficulty), board, results, settings.
import { Audio } from './audio.js';
import { buildChart, mapFromScore, LEVELS } from './chart.js';
import { Game } from './game.js';
import { SHELVES, readTags, tintFor } from './library.js';
import { MODES, modeOf, optionOf } from './modes.js';
import { mapFor } from './scan.js';
import * as store from './store.js';

const $ = (id) => document.getElementById(id);
const audio = new Audio();
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.6l3.1 7 7.6.8-5.7 5.1 1.6 7.5L12 18.2 5.4 22 7 14.5 1.3 9.4l7.6-.8z"/></svg>';
const MAX_MB = 60;
const MAX_MINUTES = 15;

let mine = []; // songs the player added
let current = null; // { song, map, source, chart }
let ticket = 0; // cancels stale loads when the player moves on

// -------------------------------------------------------------- screens

function show(name) {
  for (const s of ['home', 'sheet', 'stage', 'result']) $(s).hidden = s !== name;
  document.documentElement.style.overflow = name === 'stage' ? 'hidden' : '';
  if (name !== 'home') window.scrollTo(0, 0);
}

let homeScroll = 0;
function goHome() {
  ticket++;
  audio.stop();
  game.quit();
  current = null;
  drawShelves();
  show('home');
  window.scrollTo(0, homeScroll);
}

// ----------------------------------------------------------------- home

const SHARPS = new Set([0, 1, 3, 4, 5]); // black keys after C, D, F, G and A

function drawShelves() {
  const shelves = mine.length ? [{ name: 'Your songs', hint: '', songs: mine }, ...SHELVES] : SHELVES;
  $('shelves').replaceChildren(...shelves.map((shelf) => {
    const box = document.createElement('section');
    box.className = 'shelf';
    const head = document.createElement('div');
    const h = document.createElement('h2');
    h.textContent = shelf.name;
    const p = document.createElement('p');
    p.textContent = shelf.hint;
    head.append(h, p);
    const list = document.createElement('ul');
    list.className = 'keys';
    shelf.songs.forEach((song, i) => {
      const li = document.createElement('li');
      if (SHARPS.has(i % 7) && i < shelf.songs.length - 1) li.className = 'sharp';
      const key = document.createElement('button');
      key.className = 'key';
      const title = document.createElement('b');
      title.textContent = song.title;
      const by = document.createElement('span');
      by.textContent = song.by || 'Your upload';
      key.append(title, by);
      const top = store.topResult(song.id);
      if (top) {
        const em = document.createElement('em');
        em.innerHTML = STAR.repeat(top.stars);
        em.append(LEVELS[top.level].name + (top.crown ? ', every tile' : ''));
        em.setAttribute('aria-label', `${top.stars} stars on ${LEVELS[top.level].name}`);
        key.append(em);
      }
      key.onclick = () => { homeScroll = window.scrollY; openSong(song); };
      li.append(key);
      list.append(li);
    });
    box.append(head, list);
    return box;
  }));
}

async function addFiles(files) {
  const picked = [...files];
  if (!picked.length) return;
  audio.unlock();
  const problems = [];
  let last = null;
  for (const file of picked) {
    if (!/^(audio|video\/mp4)/.test(file.type) && !/\.(mp3|m4a|wav|aac|flac|ogg)$/i.test(file.name)) { problems.push(`${file.name} is not a sound file.`); continue; }
    if (file.size > MAX_MB * 1048576) { problems.push(`${file.name} is over ${MAX_MB} MB. Try a shorter song or a smaller MP3.`); continue; }
    $('notice').textContent = `Adding ${file.name}`;
    const data = await file.arrayBuffer();
    const id = `mine-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const song = { id, ...readTags(data, file.name), kind: 'mine', tint: tintFor(id), added: Date.now() };
    const kept = await store.saveSong({ ...song, data }).catch(() => false);
    if (!kept) problems.push(`There is no room to save ${song.title} on this device. You can play it until you close the app.`);
    mine.unshift(song);
    last = song;
  }
  $('notice').textContent = problems.join(' ');
  drawShelves();
  if (last && picked.length === 1) openSong(last);
}

// ---------------------------------------------------------------- sheet

const STAGES = {
  open: ['Opening the song', 0, 0.12],
  listen: ['Listening to the whole song', 0.12, 0.8],
  onsets: ['Finding every note and drum hit', 0.8, 0.9],
  beats: ['Locking on to the beat', 0.9, 0.98],
  done: ['Laying out the tiles', 1, 1],
};
function stage(name, p = 0) {
  const [text, a, b] = STAGES[name];
  if ($('scan-stage').textContent !== text) $('scan-stage').textContent = text;
  $('scan-bar').style.transform = `scaleX(${a + (b - a) * p})`;
}

async function openSong(song) {
  const mineNow = ++ticket;
  const live = () => mineNow === ticket;
  audio.unlock();
  current = { song };
  $('sheet-title').textContent = song.title;
  $('sheet-by').textContent = song.by || '';
  $('sheet-delete').hidden = song.kind !== 'mine';
  $('scan').hidden = false;
  $('setup').hidden = true;
  $('scan-note').textContent = '';
  stage('open');
  drawWave();
  show('sheet');
  try {
    let map;
    let source;
    if (song.kind === 'score') {
      const [score] = await Promise.all([load(song.url).then((r) => r.json()), audio.loadPiano()]);
      map = mapFromScore(score);
      source = { score };
    } else {
      const data = song.kind === 'mine' ? await store.songData(song.id) : await (await load(song.url)).arrayBuffer();
      if (!data) throw new Error('This song is no longer saved on this device. Add the file again.');
      let buffer;
      try { buffer = await audio.decode(data.slice(0)); } catch { throw new Error('This file could not be opened as music. If it came from a streaming service it may be copy-protected; try a plain MP3.'); }
      if (!live()) return;
      if (buffer.duration > MAX_MINUTES * 60) throw new Error(`This is ${Math.round(buffer.duration / 60)} minutes long. Songs can be up to ${MAX_MINUTES} minutes.`);
      stage('listen');
      map = await mapFor(song.id, buffer, (name, p) => live() && stage(name, p));
      if (map.empty) throw new Error('No beats or notes were found. The recording may be silent or very quiet.');
      // The player's own songs play straight through. Built-in ones answer to taps.
      source = { buffer, follow: song.kind === 'mine' ? 'aloud' : 'tapped' };
    }
    if (!live()) return;
    stage('done');
    Object.assign(current, { map, source });
    $('scan').hidden = true;
    $('setup').hidden = false;
    $('level').value = store.settings().level;
    pickMode();
  } catch (e) {
    if (!live()) return;
    $('scan-stage').textContent = 'This song did not load';
    $('scan-bar').style.transform = 'scaleX(0)';
    $('scan-note').textContent = e instanceof TypeError ? 'Check your connection, then open the song again.' : e.message;
  }
}

async function load(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('This song could not be downloaded. Check your connection, then open it again.');
  return res;
}

const chosen = () => {
  const s = store.settings();
  const mode = modeOf(s.mode);
  return { mode, option: optionOf(mode, s[mode.id]) };
};

/** Where a best score is kept: per song in the flowing modes, shared in the rest. */
function bestKey({ mode, option }, song, level) {
  if (mode.id === 'arcade') return [song.id, level];
  if (mode.id === 'rush') return [song.id, `speed-${level}`];
  return ['any', `${mode.id}-${option.id}`];
}
const showBest = (mode, score) => (mode.id === 'classic' ? `${(score / 1000).toFixed(3)} s` : mode.id === 'rush' ? score.toFixed(2) : score.toLocaleString());

const radios = (name, list, on) => list.map((o) => `<label><input type="radio" name="${name}" value="${o.id}"${o.id === on ? ' checked' : ''}><span>${o.label || o.name}</span></label>`).join('');

function pickMode() {
  const { mode, option } = chosen();
  $('modes').innerHTML = radios('mode', MODES, mode.id);
  $('mode-note').textContent = mode.flow ? `${mode.note}.` : `${mode.note}. One wrong tile ends it.`;
  $('options').hidden = !(mode.options?.length > 1);
  $('options').innerHTML = mode.options ? radios('option', mode.options, option.id) : '';
  for (const el of document.querySelectorAll('.level, .steps')) el.hidden = !mode.flow;
  $('watch').hidden = mode.id !== 'arcade';
  pickLevel();
}

function pickLevel() {
  const level = Number($('level').value);
  store.saveSettings({ level });
  const L = LEVELS[level];
  const pick = chosen();
  current.chart = buildChart(current.map, level);
  $('level-name').textContent = L.name;
  $('level-note').textContent = L.note;
  $('level').setAttribute('aria-valuetext', L.name);
  [...$('steps').children].forEach((el, i) => { el.className = i === level ? 'now' : i < level ? 'on' : ''; });
  $('s-tiles').textContent = current.chart.tiles.length.toLocaleString();
  $('s-rate').textContent = current.chart.rate.toFixed(1);
  $('s-bpm').textContent = Math.round(current.map.bpm);
  const top = store.best(...bestKey(pick, current.song, level));
  $('s-best').textContent = top ? showBest(pick.mode, top.score) : 'None';
  $('s-best-name').textContent = pick.mode.id === 'rush' ? 'High score' : pick.mode.flow ? 'Your best' : `Your best, ${pick.option.says}`;
  $('facts').classList.toggle('one', !pick.mode.flow);
  [...$('facts').children].forEach((el, i) => { el.hidden = i < 3 && !pick.mode.flow; });
  drawWave();
}

/** Loudness as bars, with one tick for each tile underneath. */
function drawWave() {
  const c = $('wave');
  const r = c.getBoundingClientRect();
  if (!r.width) { if (!$('sheet').hidden) requestAnimationFrame(drawWave); return; }
  const dpr = window.devicePixelRatio || 1;
  c.width = r.width * dpr;
  c.height = r.height * dpr;
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  const map = current?.map;
  if (!map) return;
  const floor = r.height;
  const n = Math.floor(r.width / 5);
  for (let i = 0; i < n; i++) {
    const v = map.wave[Math.floor((i / n) * map.wave.length)];
    const h = Math.max(3, v * (floor - 6));
    g.fillStyle = 'rgba(255,255,255,.22)';
    g.fillRect(i * 5, floor - h, 4, h);
  }
  const bins = new Array(n).fill(0);
  for (const t of current.chart?.tiles || []) bins[Math.min(n - 1, Math.floor((t.t / map.duration) * n))]++;
  // Full height is the busiest Demon passage, so the levels can be compared.
  const top = (12 * map.duration) / n;
  g.fillStyle = '#fff';
  bins.forEach((v, i) => { const h = Math.min(1, v / top) * (floor - 6); if (h) g.fillRect(i * 5, floor - h, 4, h); });
}

// ----------------------------------------------------------------- play

/** Touch the page only where something has changed; this runs on every tap. */
const shown = {};
function put(id, text) { if (shown[id] !== text) { shown[id] = text; $(id).textContent = text; } }

const game = new Game($('game'), audio, {
  hudHeight: () => document.querySelector('.hud').offsetHeight,
  onHud(s) {
    put('score', s.big);
    put('word', s.notes[0]);
    put('combo', s.notes[1]);
    const n = Number.isFinite(s.maxLives) ? s.maxLives : 0;
    const now = `${s.lives}/${n}/${s.stars}`;
    if (shown.now !== now) {
      shown.now = now;
      $('lives').innerHTML = Array.from({ length: n }, (_, i) => `<i class="${i < s.lives ? '' : 'lost'}"></i>`).join('');
      $('lives').setAttribute('aria-label', n ? `${s.lives} of ${n} lives left` : '');
      document.querySelectorAll('.track i').forEach((el, i) => el.classList.toggle('won', i < s.stars));
    }
    if (s.state !== 'ready' && !$('hint').hidden) $('hint').hidden = true;
  },
  onProgress(p) { $('bar').style.transform = `scaleX(${p})`; },
  onPause() { $('paused').hidden = false; $('resume').focus({ preventScroll: true }); },
  onCount(n) { $('count').hidden = !n; $('count').textContent = n || ''; },
  onEnd: finish,
});
audio.onInterrupt = () => game.pause();

const HINTS = {
  arcade: 'Tap tiles any time they are on screen. The closer to the red line, the more points',
  rush: 'Keep up as it speeds up. Your fastest 20 tiles in a row set your score',
  classic: 'Tap the lowest tile each time. The clock starts with your first tap',
  zen: 'Tap the lowest tile each time. The clock starts with your first tap',
  relay: 'Reach 50 tiles before the clock runs out to win 8 more seconds',
};

function startGame(watch = false) {
  audio.unlock();
  const { song, map, source, chart } = current;
  const settings = store.settings();
  $('paused').hidden = true;
  $('count').hidden = true;
  $('bar').style.transform = 'scaleX(0)';
  const { mode, option } = watch ? { mode: MODES[0] } : chosen();
  $('hint').textContent = HINTS[mode.id];
  $('hint').hidden = watch;
  $('stage').classList.toggle('stage-steps', mode.id !== 'arcade');
  show('stage');
  game.load({ song: source, chart, map, tint: song.tint, settings, watch, mode, option, best: store.best(...bestKey({ mode, option }, song, chart.level))?.score });
}

const seconds = (s) => `${s.toFixed(3)} s`;

function finish(r) {
  const { song, chart } = current;
  if (r.watch) { game.quit(); show('sheet'); pickLevel(); return; }
  const pick = { mode: game.mode, option: game.option };
  const { mode, option } = pick;
  const timed = mode.id === 'classic';
  const rush = mode.id === 'rush';
  if (rush) r.score = r.pace;
  if (!mode.flow) r.score = timed ? Math.round(r.elapsed * 1000) : r.tapped;
  const counts = timed ? r.cleared : !r.practice && r.score > 0;
  const [id, key] = bestKey(pick, song, chart.level);
  const old = store.best(id, key)?.score || 0;
  const record = counts && store.recordResult(id, key, r, timed);
  const was = old && showBest(mode, old);

  $('r-stars').hidden = mode.id !== 'arcade';
  $('r-stars').innerHTML = [0, 1, 2].map((i) => STAR.replace('<svg', `<svg class="${i < r.stars ? 'won' : ''}"`)).join('');
  if (mode.id === 'arcade') $('r-head').textContent = r.crown ? 'Every tile hit' : r.cleared ? 'Song complete' : `Stopped at ${Math.floor(r.part * 100)}%`;
  else if (rush) $('r-head').textContent = record && old ? 'New high score' : 'Your speed';
  else $('r-head').textContent = !r.cleared ? 'Wrong tile' : timed ? 'All clear' : 'Time’s up';
  $('r-song').textContent = mode.flow ? `${song.title}, ${mode.name} on ${LEVELS[chart.level].name}` : `${mode.name}, ${option.says}`;
  $('r-score').textContent = timed && !r.cleared ? `${r.tapped}/${option.tiles}` : timed ? r.elapsed.toFixed(3) : showBest(mode, r.score);
  $('r-unit').textContent = rush ? 'tiles a second' : mode.flow ? '' : timed && r.cleared ? 'seconds' : 'tiles';
  $('r-record').textContent = r.practice ? 'No fail is on, so this score is not saved'
    : timed && !r.cleared ? `Clear all ${option.tiles} to set a time`
      : rush && !r.score ? 'Tap 20 tiles in a row to set a speed'
      : rush && record ? (old ? `Up from ${was}` : 'Your first high score on this level')
      : rush ? `High score ${was}, ${(old - r.score).toFixed(2)} to beat`
      : record && old ? `New best, ${timed ? 'down' : 'up'} from ${was}` : record ? (mode.id === 'arcade' ? 'First score on this level' : 'Your first result here') : old ? `Your best is ${was}` : '';
  const rows = rush ? { Tiles: r.tapped, Missed: r.counts.missed, 'In a row': r.bestCombo, 'Song speed': `${r.topSpeed.toFixed(2)}×` } : mode.flow
    ? { Perfect: r.counts.perfect, Great: r.counts.great, Good: r.counts.good, 'Off beat': r.counts.off, Missed: r.counts.missed, 'In a row': r.bestCombo }
    : { Tiles: r.tapped, 'A second': (r.tapped / Math.max(0.1, r.elapsed)).toFixed(2), Time: seconds(r.elapsed) };
  $('r-counts').innerHTML = Object.entries(rows).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  $('revive').hidden = !r.canRevive;
  show('result');
}

// ------------------------------------------------------------- settings

const LIFE_NOTES = {
  three: 'For Arcade and Rush. Win a life back for every 50 tiles in a row.',
  one: 'A single wrong tile, or one that gets past you, ends the run.',
  none: 'You can never lose in Arcade or Rush. Scores are not saved.',
};
function fillSettings() {
  const s = store.settings();
  document.querySelector(`[name=lives][value=${s.lives}]`).checked = true;
  $('lives-note').textContent = LIFE_NOTES[s.lives];
}

// --------------------------------------------------------------- wiring

$('steps').innerHTML = LEVELS.map((_, i) => `<i style="height:${26 + i * 10.5}%"></i>`).join('');
$('file').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
$('level').oninput = pickLevel;
$('modes').onchange = (e) => { store.saveSettings({ mode: e.target.value }); pickMode(); document.querySelector('[name=mode]:checked').focus({ preventScroll: true }); };
$('options').onchange = (e) => { store.saveSettings({ [chosen().mode.id]: e.target.value }); pickLevel(); };
$('play').onclick = () => startGame();
$('watch').onclick = () => startGame(true);
$('sheet-back').onclick = goHome;
$('pause').onclick = () => { if (game.state === 'ready') { game.quit(); show('sheet'); pickLevel(); } else game.pause(); };
$('resume').onclick = async () => { await audio.unlock(); $('paused').hidden = true; game.resume(); };
$('restart').onclick = () => startGame(game.watch);
$('leave').onclick = () => { game.quit(); show('sheet'); pickLevel(); };
$('again').onclick = () => startGame();
$('revive').onclick = async () => { await audio.unlock(); show('stage'); game.revive(); };
$('r-level').onclick = () => { game.quit(); show('sheet'); pickLevel(); };
$('r-home').onclick = goHome;
$('sheet-delete').onclick = () => {
  $('confirm-text').textContent = `Delete ${current.song.title} and its scores?`;
  $('confirm').returnValue = 'no';
  $('confirm').showModal();
};
$('confirm').onclose = async () => {
  if ($('confirm').returnValue !== 'yes') return;
  const { id } = current.song;
  await store.deleteSong(id).catch(() => {});
  mine = mine.filter((s) => s.id !== id);
  goHome();
};
$('open-settings').onclick = () => { fillSettings(); $('settings').showModal(); };
$('settings').oninput = (e) => {
  if (e.target.name === 'lives') store.saveSettings({ lives: e.target.value });
  fillSettings();
};

document.addEventListener('visibilitychange', () => { if (document.hidden) game.pause(); });
document.addEventListener('gesturestart', (e) => e.preventDefault());
window.addEventListener('resize', () => { if (!$('sheet').hidden) drawWave(); });
const board = document.querySelector('.board');
document.addEventListener('dragover', (e) => { e.preventDefault(); board.classList.add('over'); });
document.addEventListener('dragleave', () => board.classList.remove('over'));
document.addEventListener('drop', (e) => { e.preventDefault(); board.classList.remove('over'); if (!$('home').hidden) addFiles(e.dataTransfer.files); });

drawShelves();
store.listSongs().then((songs) => { mine = songs; if (!$('home').hidden) drawShelves(); });
document.fonts?.load('800 30px Gabarito').catch(() => {});

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// For the browser tests.
window.tiles = { game, audio, get current() { return current; } };
