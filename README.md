# Custom Piano Tiles

A piano tiles game for iPhone that runs in the browser. Pick one of 22 built-in songs, or add your own MP3 and the app scans it and turns it into a level that follows the real beat.

## Put it on your iPhone

The app is plain files with no build step, so any static host with HTTPS works. With GitHub Pages: **Settings > Pages > Deploy from a branch**, choose the branch and `/ (root)`. Open the address in Safari, tap **Share**, then **Add to Home Screen**. It then opens full screen and works offline.

To run it on a computer: `npm start`, then open http://localhost:8080. Keys D, F, J and K play the four lanes.

## How a song becomes a level

`js/scanner.js` runs in a worker, entirely on the device:

1. It measures how the sound changes every 6 ms across 72 frequency bands, and marks each note and drum hit.
2. It finds the tempo along the whole song, follows it if it drifts, and fits a beat grid to the actual attacks.
3. It works out the bar lines and whether the feel is straight or triplet, then settles each hit on the grid, or leaves it where it was played.
4. It estimates each sound's pitch, length and loudness.

`js/chart.js` then lays the song on a four-lane grid. Every row is an even step of the beat and holds one tile or none, and every tile is the same size. Low levels use slow rows and favour strong beats; high levels split the beat finer and fill nearly every row. Higher notes lean right, and louder sections get busier. On fast levels, empty rows in loud passages are filled too, and piano chords are played one note after another.

| Level | Tiles a second (typical) |
| --- | --- |
| Easy | 2 |
| Moderate | 2.6 |
| Medium | 3.3 |
| Hard | 4 |
| Extra Hard | 5 |
| Ultimate | 6 to 7 |
| Extreme | 7 to 8 |
| Demon | 8 to 14 |

Slow or sparse piano pieces top out lower.

## Playing

Tap the black tiles from the bottom up and never touch a white one. One mistake ends the run in every mode.

| Mode | How it works | Score |
| --- | --- | --- |
| Classic | The board moves only when you tap. Clear 25, 50, 100 or 200 tiles, or 50 on a 5×5 or 6×6 board | Fastest time |
| Arcade | The board flows with the song, and gets a tenth faster each time the song comes round | Tiles tapped |
| Zen | Like Classic, with 8, 15, 25 or 30 seconds on the clock | Tiles tapped |
| Rush | Like Arcade, but always speeding up, to three times normal speed. Recordings rise in pitch as they speed up | Fastest 20 tiles in a row, in tiles a second |
| Relay | 8 seconds to tap 50 tiles. Each 50 adds 8 more seconds | Tiles tapped |
| Arcade+ | Arcade with a twist. Bomb: let the bombs go by. Mist: tiles stay hidden until they are close. Shift: tiles with an arrow jump lanes | Tiles tapped |

- Early and late taps both count, as long as the tile is on the screen. In the modes that flow, a tile is missed only when it slides off the bottom.
- Bests are kept for each song and level in Arcade, Rush and Arcade+, and shared by all songs in Classic, Zen and Relay.
- Songs you add play straight through. Built-in recordings also run without a break, but you only hear them while you keep tapping. On piano pieces every tap plays its own notes.
- Tile colours can be changed, one or several at once.

## Tests

`npm test` renders songs with exactly known beat times (swing, waltz, drifting tempo, quiet intro and more) and checks the scanner finds them within a few milliseconds, then checks that tiles sit on an even grid, that every note belongs to exactly one tap, that each level is harder than the last, that songs loop on whole bars, and that Arcade+ never puts two things in one row.

## Files

- `js/main.js` screens, `js/game.js` board and scoring, `js/audio.js` sound and timing, `js/store.js` saved songs and scores, `js/library.js` built-in songs, `js/modes.js` game modes
- `tools/build_scores.py` converts the piano MIDI files to `assets/pieces`
- `CREDITS.md` where the music and sounds come from

Songs you add are stored only in the browser on your device.
