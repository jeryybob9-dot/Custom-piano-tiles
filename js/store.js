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

const DEFAULTS = { level: 0, lives: 'three', mode: 'arcade', classic: '25', zen: '15' };
export const settings = () => ({ ...DEFAULTS, ...read('settings', {}) });
export const saveSettings = (patch) => write('settings', { ...settings(), ...patch });

const bests = () => read('bests', {});
/**
 * key is the level number for Arcade, or a name such as "rush-3" or "zen-15".
 * Boards that do not flow with the song share one best across all songs.
 */
export const best = (id, key) => bests()[id]?.[key];
/** Highest level that has earned at least one star. */
export function topResult(id) {
  const all = bests()[id] || {};
  const levels = Object.keys(all).filter((k) => /^\d$/.test(k) && all[k].stars > 0).map(Number).sort((a, b) => b - a);
  return levels.length ? { level: levels[0], ...all[levels[0]] } : null;
}
export function recordResult(id, key, r, lowest = false) {
  const all = bests();
  const old = all[id]?.[key];
  const record = !old || (lowest ? r.score < old.score : r.score > old.score);
  all[id] = {
    ...all[id],
    [key]: { score: record ? r.score : old.score, stars: Math.max(r.stars, old?.stars || 0), crown: r.crown || !!old?.crown },
  };
  write('bests', all);
  return record;
}
