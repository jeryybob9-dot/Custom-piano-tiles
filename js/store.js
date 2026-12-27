// Songs and scans live in IndexedDB on this phone; settings and best scores in
// localStorage. Both fall back to memory when the browser refuses storage.

const memory = { songs: new Map(), maps: new Map() };
let opening;
export let durable = true;

function open() {
  opening ??= new Promise((resolve) => {
    const fail = () => { durable = false; resolve(null); };
    try {
      const req = indexedDB.open('custom-piano-tiles', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('songs', { keyPath: 'id' });
        req.result.createObjectStore('maps', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = fail;
      req.onblocked = fail;
    } catch { fail(); }
  });
  return opening;
}

async function run(store, mode, act) {
  const db = await open();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = act(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function put(store, value) {
  memory[store].set(value.id, value);
  const db = await open();
  if (!db) return false;
  await run(store, 'readwrite', (s) => s.put(value));
  memory[store].delete(value.id);
  return true;
}
const get = async (store, id) => memory[store].get(id) ?? run(store, 'readonly', (s) => s.get(id)).catch(() => undefined);
async function remove(store, id) {
  memory[store].delete(id);
  await run(store, 'readwrite', (s) => s.delete(id));
}

/** Uploaded songs, newest first, without their audio. */
export async function listSongs() {
  const saved = (await run('songs', 'readonly', (s) => s.getAll()).catch(() => [])) || [];
  return [...saved, ...memory.songs.values()]
    .map(({ data, ...info }) => info)
    .sort((a, b) => b.added - a.added);
}
export async function saveSong(song) {
  navigator.storage?.persist?.().catch(() => {});
  return put('songs', song);
}
export const songData = async (id) => (await get('songs', id))?.data;
export async function deleteSong(id) {
  await remove('songs', id);
  await remove('maps', id);
  const all = bests();
  delete all[id];
  write('bests', all);
}
export const saveMap = (id, map) => put('maps', { id, map });
export const loadMap = async (id) => (await get('maps', id))?.map;

const cache = {};
function read(key, fallback) {
  if (key in cache) return cache[key];
  try { cache[key] = JSON.parse(localStorage.getItem(`cpt.${key}`)) ?? fallback; } catch { cache[key] = fallback; }
  return cache[key];
}
function write(key, value) {
  cache[key] = value;
  try { localStorage.setItem(`cpt.${key}`, JSON.stringify(value)); } catch { /* memory only */ }
}

const DEFAULTS = { level: 0, mode: 'arcade', colors: [0], glide: 1, song: 'fur-elise' };
export const settings = () => ({ ...DEFAULTS, ...read('settings', {}) });
export const saveSettings = (patch) => write('settings', { ...settings(), ...patch });

const bests = () => read('bests', {});
/** key names the mode and level or length, such as "tiles-3", "speed-3" or "zen-15". */
export const best = (id, key) => bests()[id]?.[key];
/** Keep a result if it beats the last one. Says whether it did. */
export function recordResult(id, key, score, lowest = false) {
  const all = bests();
  const old = all[id]?.[key]?.score;
  if (old !== undefined && (lowest ? score >= old : score <= old)) return false;
  all[id] = { ...all[id], [key]: { score } };
  write('bests', all);
  return true;
}

/** How much has been played on this device, over every mode. */
export const totals = () => ({ games: 0, tiles: 0, ...read('totals', {}) });
export function countGame(tiles) {
  const t = totals();
  write('totals', { games: t.games + 1, tiles: t.tiles + tiles });
}
