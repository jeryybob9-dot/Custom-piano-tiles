// Runs the scanner off the main thread and reports progress.
import { loadMap, saveMap } from './store.js';

const VERSION = 1; // keep in step with scanner.js

async function makeWorker() {
  try {
    return new Worker('js/scanner.js');
  } catch {
    // Some embedded pages only allow workers made from a blob.
    const code = await (await fetch('js/scanner.js')).text();
    return new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  }
}

function mono(buffer) {
  const out = new Float32Array(buffer.length);
  const n = buffer.numberOfChannels;
  for (let c = 0; c < n; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / n;
  }
  return out;
}

async function scanBuffer(buffer, onProgress) {
  const samples = mono(buffer);
  const worker = await makeWorker();
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.result) resolve(data.result);
        else if (data.error) reject(new Error(data.error));
        else onProgress(data.stage, data.p);
      };
      worker.onerror = () => reject(new Error('The scan stopped unexpectedly.'));
      worker.postMessage({ samples, sampleRate: buffer.sampleRate }, [samples.buffer]);
    });
  } finally {
    worker.terminate();
  }
}

/** The map for a decoded song: saved from last time, or scanned now. */
export async function mapFor(id, buffer, onProgress) {
  const saved = await loadMap(id);
  // A different device rate can shift the audio by a few milliseconds.
  if (saved && saved.version === VERSION && saved.rate === buffer.sampleRate) return saved;
  const map = await scanBuffer(buffer, onProgress);
  map.rate = buffer.sampleRate;
  if (!map.empty) await saveMap(id, map).catch(() => {});
  return map;
}
