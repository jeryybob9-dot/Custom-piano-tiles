// Screens: menu, mode setup, songs, tile colours, board and results.
import { Audio } from './audio.js';
import { buildChart, buildStream, mapFromScore, LEVELS } from './chart.js';
import { Game } from './game.js';
import { SHELVES, readTags, tintFor } from './library.js';
import { MODES, modeOf, optionOf } from './modes.js';
import { mapFor } from './scan.js';
import * as store from './store.js';

const $ = (id) => document.getElementById(id);
const audio = new Audio();
const MAX_MB = 60;
const MAX_MINUTES = 15;
const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5.5 5.5L20 6.5"/></svg>';
const BIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/></svg>';
const COLORS = [
  ['Black', '#1b1b1b'], ['Red', '#e02b2b'], ['Orange', '#f07008'], ['Pink', '#ee4a96'], ['Magenta', '#b51f86'],
  ['Purple', '#6a35d9'], ['Navy', '#22369c'], ['Teal', '#0b8a8a'], ['Green', '#1f9c4a'], ['Brown', '#80502c'],
];

let mine = []; // songs the player added
let song = null; // the one picked in the song list
let ready = null; // { id, map, source } once it has been opened
let ticket = 0; // cancels stale loads when the player moves on
let mode = modeOf(store.settings().mode);
let chart = null;

const allSongs = () => [...mine, ...SHELVES.flatMap((s) => s.songs)];
const isReady = () => ready && ready.id === song.id;

// -------------------------------------------------------------- screens

let here = 'home';
let from = 'home'; // where the song list goes back to
function show(name) {
  if (name === 'songs' && here !== 'songs') from = here === 'result' ? 'setup' : here;
  if (here === 'stage' && name !== 'stage' && name !== 'result') game.quit();
  if (name !== 'stage' && name !== 'result') game.place = null;
  here = name;
  for (const s of ['home', 'setup', 'songs', 'more', 'stage', 'result']) $(s).hidden = s !== name;
  window.scrollTo(0, 0);
  if (name === 'setup') { drawSetup(); prepare().catch(() => {}); }
  if (name === 'songs') drawShelves();
  if (name === 'more') drawMore();
  drawSong();
}

// ----------------------------------------------------------------- song

/** The coloured strip that says what is playing, on the menu and in each mode. */
function drawSong(part, text) {
  for (const el of document.querySelectorAll('.song')) {
    el.style.setProperty('--tint', song.tint);
    el.style.setProperty('--part', part ?? 0);
    el.querySelector('b').textContent = song.title;
    el.querySelector('span').textContent = text || song.by || 'Your song';
    el.setAttribute('aria-label', `Song: ${song.title}. Change song`);
  }
  const row = document.querySelector(`#shelves li[data-id="${CSS.escape(song.id)}"]`);
  if (row) {
    row.style.setProperty('--part', part ?? 0);
    row.querySelector('span').textContent = text || song.by || 'Your song';
  }
}

const STAGES = {
  open: ['Opening', 0, 0.12], listen: ['Listening for notes', 0.12, 0.8], onsets: ['Listening for notes', 0.8, 0.9],
  beats: ['Finding the beat', 0.9, 0.98], done: ['Laying the tiles', 1, 1],
};
function stage(name, p = 0) {
  const [text, a, b] = STAGES[name];
  drawSong(a + (b - a) * p, text);
}

async function load(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('This song could not be downloaded. Check your connection, then try again.');
  return res;
}

/** Open and scan the picked song, once. Resolves when it can be played. */
let opening = null;
function prepare() {
  if (isReady()) return Promise.resolve();
  if (opening?.id === song.id) return opening.job;
  const mineNow = ++ticket;
  const picked = song;
  const live = () => mineNow === ticket;
  audio.unlock();
  $('notice').textContent = '';
  stage('open');
  const job = (async () => {
    let map;
    let source;
    audio.loadPiano().catch(() => {}); // a mistake is played on the piano in every song
    if (picked.kind === 'score') {
      const [score] = await Promise.all([load(picked.url).then((r) => r.json()), audio.loadPiano()]);
      map = mapFromScore(score);
      source = { score };
    } else {
      const data = picked.kind === 'mine' ? await store.songData(picked.id) : await (await load(picked.url)).arrayBuffer();
      if (!data) throw new Error('This song is no longer saved on this device. Add the file again.');
      let buffer;
      try { buffer = await audio.decode(data.slice(0)); } catch { throw new Error('This file could not be opened as music. If it came from a streaming service it may be copy-protected. Try a plain MP3.'); }
      if (!live()) return;
      if (buffer.duration > MAX_MINUTES * 60) throw new Error(`This song is ${Math.round(buffer.duration / 60)} minutes long. Songs can be up to ${MAX_MINUTES} minutes.`);
      stage('listen');
      map = await mapFor(picked.id, buffer, (name, p) => live() && stage(name, p));
      if (map.empty) throw new Error('No beats or notes were found. The recording may be silent or very quiet.');
      // The player's own songs play straight through. Built-in ones answer to taps.
      source = { buffer, follow: picked.kind === 'mine' ? 'aloud' : 'tapped' };
    }
    if (!live()) return;
    ready = { id: picked.id, map, source };
    drawSong();
    if (here === 'setup') drawSetup();
  })().catch((e) => {
    if (!live()) return;
    opening = null;
    const text = e instanceof TypeError ? 'Check your connection, then pick the song again.' : e.message;
    if (here !== 'songs') show('songs');
    drawSong(0, 'Did not open');
    $('notice').textContent = text;
    throw e;
  });
  opening = { id: picked.id, job };
  return job;
}

async function pickSong(next) {
  song = next;
  store.saveSettings({ song: song.id });
  drawShelves();
  drawSong();
  try { await prepare(); } catch { return; }
  // Move on only if this is still the song they want and they have not left the list.
  if (here === 'songs' && song === next && isReady()) show(from);
}

async function addFiles(files) {
  const picked = [...files];
  if (!picked.length) return;
  audio.unlock();
  const problems = [];
  let last = null;
  if (here !== 'songs') show('songs');
  for (const file of picked) {
    if (!/^(audio|video\/mp4)/.test(file.type) && !/\.(mp3|m4a|wav|aac|flac|ogg)$/i.test(file.name)) { problems.push(`${file.name} is not a sound file.`); continue; }
    if (file.size > MAX_MB * 1048576) { problems.push(`${file.name} is over ${MAX_MB} MB. Try a shorter song or a smaller MP3.`); continue; }
    $('notice').textContent = `Adding ${file.name}`;
    const data = await file.arrayBuffer();
    const id = `mine-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const added = { id, ...readTags(data, file.name), kind: 'mine', tint: tintFor(id), added: Date.now() };
    const kept = await store.saveSong({ ...added, data }).catch(() => false);
    if (!kept) problems.push(`There is no room to save ${added.title} on this device. You can play it until you close the app.`);
    mine.unshift(added);
    last = added;
  }
  $('notice').textContent = '';
  drawShelves();
  if (last) {
    const go = pickSong(last);
    if (problems.length) $('notice').textContent = problems.join(' ');
    await go;
  } else $('notice').textContent = problems.join(' ');
}

function drawShelves() {
  const shelves = mine.length ? [{ name: 'Your songs', songs: mine }, ...SHELVES] : SHELVES;
  $('shelves').replaceChildren(...shelves.map((shelf) => {
    const box = document.createElement('section');
    const h = document.createElement('h3');
    h.textContent = shelf.name;
    const list = document.createElement('ul');
    for (const s of shelf.songs) {
      const li = document.createElement('li');
      li.dataset.id = s.id;
      li.style.setProperty('--tint', s.tint);
      const pick = document.createElement('button');
      pick.className = 'pick';
      pick.innerHTML = '<i></i><div><b></b><span></span></div>';
      pick.querySelector('b').textContent = s.title;
      pick.querySelector('span').textContent = s.by || 'Your song';
      if (s.id === song.id) { pick.insertAdjacentHTML('beforeend', TICK); pick.setAttribute('aria-current', 'true'); }
      pick.onclick = () => pickSong(s);
      li.append(pick);
      if (s.kind === 'mine') {
        const drop = document.createElement('button');
        drop.className = 'drop';
        drop.innerHTML = BIN;
        drop.setAttribute('aria-label', `Delete ${s.title}`);
        drop.onclick = () => askDelete(s);
        li.append(drop);
      }
      list.append(li);
    }
    box.append(h, list);
    return box;
  }));
}

let doomed = null;
function askDelete(s) {
  doomed = s;
  $('confirm-text').textContent = `Delete ${s.title} and its best scores?`;
  $('confirm').returnValue = 'no';
  $('confirm').showModal();
}
$('confirm').onclose = async () => {
  if ($('confirm').returnValue !== 'yes') return;
  await store.deleteSong(doomed.id).catch(() => {});
  mine = mine.filter((s) => s.id !== doomed.id);
  if (song.id === doomed.id) { ticket++; opening = null; [song] = SHELVES[0].songs; store.saveSettings({ song: song.id }); }
  drawShelves();
  drawSong();
};

// ---------------------------------------------------------------- setup

/** Where a best is kept: per song and level in Arcade, one for each choice in the rest. */
const bestKey = (m, o, level) => (m.slider ? [song.id, `${o.id === 'normal' ? 'tiles' : o.id}-${level}`] : ['any', `${m.id}-${o.id}`]);
const bestOf = (m, o, level) => store.best(...bestKey(m, o, level))?.score;
const showScore = (m, score) => (m.id === 'classic' ? `${(score / 1000).toFixed(3)}″` : m.id === 'rush' ? `${score.toFixed(3)}/s` : score.toLocaleString());

function drawSetup() {
  const ok = isReady();
  $('mode-name').textContent = mode.name;
  $('mode-note').textContent = mode.note;
  $('levels').hidden = !mode.slider;
  $('options').hidden = !!mode.slider;
  if (mode.slider) {
    const now = optionOf(mode, store.settings()[mode.id]);
    $('twists').innerHTML = mode.options.map((o) => `<label><input type="radio" name="twist" value="${o.id}"${o === now ? ' checked' : ''}><span>${o.label}</span></label>`).join('');
    $('twist-note').textContent = now.note;
    $('play').disabled = $('watch').disabled = !ok;
    $('level').value = store.settings().level;
    pickLevel();
    return;
  }
  $('options').classList.toggle('tall', mode.options.length < 4);
  const boxes = mode.options.map((o) => {
    const b = document.createElement('button');
    const best = bestOf(mode, o);
    const what = document.createElement('span');
    what.className = mode.options.some((x) => x.label.length > 4) ? 'big word' : 'big';
    what.textContent = o.label;
    b.append(what);
    for (const text of [o.note, best !== undefined ? `Best ${showScore(mode, best)}` : o.note ? '' : 'No best yet']) {
      if (!text) continue;
      const small = document.createElement('small');
      small.textContent = text;
      b.append(small);
    }
    b.disabled = !ok;
    b.onclick = () => startGame(o);
    return b;
  });
  if (mode.shuffle) {
    const b = document.createElement('button');
    b.innerHTML = '<span class="big word">Shuffle</span><small>Any one of these</small>';
    b.disabled = !ok;
    b.onclick = () => startGame(mode.options[Math.floor(Math.random() * mode.options.length)]);
    boxes.push(b);
  }
  $('options').replaceChildren(...boxes);
}

function pickLevel() {
  const level = Number($('level').value);
  store.saveSettings({ level });
  const L = LEVELS[level];
  $('level-name').textContent = L.name;
  $('level-note').textContent = L.note;
  $('level').setAttribute('aria-valuetext', L.name);
  [...$('steps').children].forEach((el, i) => { el.className = i === level ? 'now' : i < level ? 'on' : ''; });
  chart = isReady() ? buildChart(ready.map, level) : null;
  $('s-rate').textContent = chart ? (chart.rate * (optionOf(mode, store.settings().arcade).speed || 1)).toFixed(1) : '–';
  $('s-bpm').textContent = chart ? Math.round(ready.map.bpm) : '–';
  const best = bestOf(mode, optionOf(mode, store.settings().arcade), level);
  $('s-best').textContent = best === undefined ? 'None' : showScore(mode, best);
}

// ------------------------------------------------------------------ more

function drawMore() {
  drawColors();
  const { games, tiles } = store.totals();
  $('t-games').textContent = games.toLocaleString();
  $('t-tiles').textContent = tiles.toLocaleString();
  $('glide').value = store.settings().glide;
}
$('glide').oninput = () => store.saveSettings({ glide: Number($('glide').value) });

function drawColors() {
  const on = store.settings().colors;
  $('colors').innerHTML = COLORS.map(([name, c], i) => `<button style="--c:${c}" data-i="${i}" aria-label="${name}" aria-pressed="${on.includes(i)}">${TICK}</button>`).join('');
  const lanes = [2, 0, 3];
  $('sample').innerHTML = lanes.flatMap((lane, row) => [0, 1, 2, 3].map((n) => `<i${n === lane ? ` style="background:${COLORS[on[row % on.length]][1]}"` : ''}></i>`)).join('');
}
$('colors').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const i = Number(b.dataset.i);
  let on = store.settings().colors;
  on = on.includes(i) ? on.filter((x) => x !== i) : [...on, i];
  store.saveSettings({ colors: on.length ? on : [0] });
  drawColors();
  document.querySelector(`#colors [data-i="${i}"]`).focus({ preventScroll: true });
};

// ----------------------------------------------------------------- play

const game = new Game($('game'), audio, {
  top: () => parseFloat(getComputedStyle($('stage')).paddingTop) || 0,
  onPause() { $('paused').hidden = false; $('resume').focus({ preventScroll: true }); },
  onCount(n) { $('count').hidden = !n; $('count').textContent = n || ''; },
  onEnd: finish,
});
audio.onInterrupt = () => game.pause();

function startGame(option, watch = false) {
  if (!isReady()) return;
  audio.unlock();
  const s = store.settings();
  const picked = option || optionOf(mode, s[mode.id]);
  chart = mode.slider ? buildChart(ready.map, s.level) : buildStream(ready.map);
  $('stage').classList.toggle('flip', !!picked.flip);
  $('paused').hidden = true;
  $('count').hidden = true;
  show('stage');
  game.load({ song: ready.source, chart, map: ready.map, watch, mode, option: picked, best: bestOf(mode, picked, chart.level) || 0, glide: s.glide, colors: s.colors.map((i) => COLORS[i][1]) });
}

function finish(r) {
  if (r.watch) { show('setup'); return; }
  const { option } = game;
  const { level } = chart;
  store.countGame(r.tapped);
  const timed = mode.id === 'classic';
  const score = timed ? Math.round(r.elapsed * 1000) : mode.id === 'rush' ? r.pace : r.tapped;
  const counts = timed ? r.how === 'cleared' : score > 0;
  const old = bestOf(mode, option, level);
  const record = counts && store.recordResult(...bestKey(mode, option, level), score, timed);

  $('result').style.setProperty('--fill', record ? '#14843c' : timed && r.how === 'lost' ? '#cf2a20' : mode.color);
  $('r-mode').textContent = option.id === 'normal' ? mode.name : `${mode.name} ${option.label}`;
  $('r-song').textContent = mode.slider ? `${song.title}, ${LEVELS[level].name}` : song.title;
  $('r-score').textContent = timed && r.how === 'lost' ? 'Failed' : showScore(mode, score);
  $('r-best').textContent = record ? (old === undefined ? 'New best' : `New best, was ${showScore(mode, old)}`)
    : old !== undefined ? `Best ${showScore(mode, old)}` : timed ? `${r.tapped} of ${option.tiles} tiles` : '';
  const pace = r.elapsed > 0.3 ? `${(r.tapped / r.elapsed).toFixed(2)} tiles a second` : '';
  $('r-why').textContent = [
    r.how === 'lost' ? r.why : r.how === 'time' ? 'Time’s up' : '',
    mode.id === 'rush' ? `${r.tapped} tiles` : mode.slider ? (r.laps > 1 ? `round ${r.laps}` : '') : mode.flow ? '' : pace,
  ].filter(Boolean).join(', ');
  show('result');
}

// --------------------------------------------------------------- wiring

$('menu').replaceChildren(...[...MODES, { id: 'songs', name: 'Songs' }, { id: 'more', name: 'More' }].map((m) => {
  const b = document.createElement('button');
  b.textContent = m.name;
  b.onclick = () => {
    if (!m.note) { show(m.id); return; }
    mode = m;
    store.saveSettings({ mode: m.id });
    show('setup');
  };
  return b;
}));
$('steps').innerHTML = LEVELS.map((_, i) => `<i style="--h:${16 + i * 12}%"></i>`).join('');
for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => show(b.dataset.go);
for (const f of document.querySelectorAll('.file')) f.onchange = () => { const files = [...f.files]; f.value = ''; addFiles(files); };
$('songs-back').onclick = () => show(from);
$('shuffle').onclick = () => { const others = allSongs().filter((s) => s.id !== song.id); pickSong(others[Math.floor(Math.random() * others.length)]); };
$('level').oninput = pickLevel;
$('twists').onchange = (e) => { store.saveSettings({ arcade: e.target.value }); drawSetup(); document.querySelector('[name=twist]:checked').focus({ preventScroll: true }); };
$('play').onclick = () => startGame();
$('watch').onclick = () => startGame(undefined, true);
$('pause').onclick = () => { if (game.state === 'ready') show('setup'); else game.pause(); };
$('resume').onclick = async () => { await audio.unlock(); $('paused').hidden = true; game.resume(); };
$('restart').onclick = () => startGame(game.option, game.watch);
$('leave').onclick = () => show('setup');
$('leave-home').onclick = () => show('home');
$('again').onclick = () => startGame(game.option);
$('r-change').onclick = () => show('setup');
$('r-songs').onclick = () => show('songs');
$('r-home').onclick = () => show('home');

document.addEventListener('visibilitychange', () => { if (document.hidden) game.pause(); });
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); if (here !== 'stage') addFiles(e.dataTransfer.files); });

const wanted = store.settings().song;
song = allSongs().find((s) => s.id === wanted) || SHELVES[0].songs[0];
drawSong();
store.listSongs().then((songs) => {
  mine = songs;
  const last = mine.find((s) => s.id === wanted);
  if (last && !opening) { song = last; drawSong(); }
});
document.fonts?.load('900 46px Figtree').catch(() => {});

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// For the browser tests.
window.tiles = { game, audio, get song() { return song; }, get ready() { return isReady(); } };
