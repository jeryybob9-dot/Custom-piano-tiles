// The songs that come with the app. Sources and licences: CREDITS.md

const score = (id, title, by, tint) => ({ id, title, by, tint, kind: 'score', url: `assets/pieces/${id}.json` });
const track = (id, title, by, tint) => ({ id, title, by, tint, kind: 'track', url: `assets/songs/${id}.mp3` });

export const SHELVES = [
  {
    name: 'Piano',
    hint: 'Every tap plays the note',
    songs: [
      score('fur-elise', 'Für Elise', 'Beethoven', '#5aa9e6'),
      score('turkish-march', 'Turkish March', 'Mozart', '#ff8a5c'),
      score('entertainer', 'The Entertainer', 'Scott Joplin', '#ffc145'),
      score('mountain-king', 'In the Hall of the Mountain King', 'Grieg', '#7bc67e'),
      score('minute-waltz', 'Minute Waltz', 'Chopin', '#f490b1'),
      score('maple-leaf', 'Maple Leaf Rag', 'Scott Joplin', '#ff9d42'),
      score('clair-de-lune', 'Clair de Lune', 'Debussy', '#8fa6f0'),
      score('arabesque-burgmuller', 'Arabesque', 'Burgmüller', '#58c7c0'),
      score('arabesque-debussy', 'Arabesque No. 1', 'Debussy', '#a7c957'),
      score('fantaisie', 'Fantaisie-Impromptu', 'Chopin', '#c58af0'),
    ],
  },
  {
    name: 'Bands and beats',
    hint: 'Scanned the same way as your own songs',
    songs: [
      track('city-sunshine', 'City Sunshine', 'Kevin MacLeod', '#ffc145'),
      track('chronos', 'Chronos', 'Alexander Nakarada', '#5aa9e6'),
      track('hillbilly-swing', 'Hillbilly Swing', 'Kevin MacLeod', '#ff9d42'),
      track('fireworks', 'Fireworks', 'Alexander Nakarada', '#c58af0'),
      track('shenzhen-nightlife', 'Shenzhen Nightlife', 'Kevin MacLeod', '#ff7aa8'),
      track('be-jammin', 'Be Jammin', 'Alexander Nakarada', '#7bc67e'),
      track('favorite', 'Favorite', 'Alexander Nakarada', '#58c7c0'),
      track('hear-what-they-say', 'Hear What They Say', 'Kevin MacLeod', '#8fa6f0'),
      track('village-tarantella', 'Village Tarantella', 'Kevin MacLeod', '#ff8a5c'),
      track('pina-colada', 'Piña Colada', 'Alexander Nakarada', '#f2cf4a'),
      track('energizing', 'Energizing', 'Kevin MacLeod', '#a7c957'),
      track('backbeat', 'Backbeat', 'Kevin MacLeod', '#5aa9e6'),
    ],
  },
];

const TINTS = ['#5aa9e6', '#ff8a5c', '#7bc67e', '#f490b1', '#ffc145', '#8fa6f0', '#58c7c0', '#c58af0'];
export const tintFor = (id) => TINTS[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % TINTS.length];

/** Title and artist from an MP3's ID3v2 tag, falling back to the file name. */
export function readTags(buffer, filename) {
  const out = { title: '', by: '' };
  const b = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512 * 1024));
  const safe = (i) => (b[i] << 21) | (b[i + 1] << 14) | (b[i + 2] << 7) | b[i + 3];
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33 && b[3] >= 3) {
    const v4 = b[3] === 4;
    const end = Math.min(b.length, 10 + safe(6));
    let p = 10;
    if (b[5] & 0x40) p += v4 ? safe(p) : 4 + ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);
    while (p + 10 < end && b[p]) {
      const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      const size = v4 ? safe(p + 4) : ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]) >>> 0;
      if (!size || p + 10 + size > b.length) break;
      if (id === 'TIT2' || id === 'TPE1') {
        const enc = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'][b[p + 10]] || 'utf-8';
        const text = new TextDecoder(enc).decode(b.subarray(p + 11, p + 10 + size)).split('\0')[0].trim();
        out[id === 'TIT2' ? 'title' : 'by'] = text.slice(0, 90);
      }
      p += 10 + size;
    }
  }
  if (!out.title) {
    const base = filename.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/_/g, ' ').trim();
    const cut = base.match(/^(.{2,}?) - (.{2,})$/);
    out.title = cut ? cut[2] : base || 'Untitled song';
    if (cut && !out.by) out.by = cut[1].replace(/^\d+\s+/, '');
  }
  return out;
}
