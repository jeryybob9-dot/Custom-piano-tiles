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

These levels are for Arcade.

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

| Mode | How it works | Choices | Score |
| --- | --- | --- | --- |
| Classic | The board moves only when you tap | 25, 50 or 100 tiles, Pro (50, never the same lane twice), 5×5, 6×6 | Fastest time |
| Arcade | The board flows with the song, and gets a tenth faster each time round | Normal, Faster, Reverse, each at eight levels | Tiles tapped |
| Zen | Like Classic, against the clock | 8, 15, 25, 30 or 60 seconds, Pro | Tiles tapped |
| Rush | Starts at about 3.6 tiles a second and never stops speeding up. Recordings rise in pitch with it | Normal, Reverse, Pro | Speed reached, in tiles a second |
| Relay | Tap 50 tiles in time to win the same time again. Less time brings more runs in one lane | 8, 10 or 12 seconds | Tiles tapped |
| Arcade+ | A steady stream that slowly speeds up, with a twist | Bomb, Lightning, Mist, Cloudy, Unstable, Rotation, Shaky, Change, Shift, 5×5, 6×6, Shuffle | Tiles tapped |

Only Arcade has the level slider. Classic, Zen and Relay go as fast as you do, and Rush and Arcade+ start everyone at the same pace, with a tile in every row. In a recording those rows are the division of its own beat nearest to that pace.

- Early and late taps both count, as long as the tile is on the screen. In the modes that flow, a tile is missed only when it slides off the bottom.
- Bests are kept for each song and level in Arcade, and for each choice in the other modes, whatever the song.
- Songs you add play straight through. Built-in recordings also run without a break, but you only hear them while you keep tapping. On piano pieces every tap plays its own notes.
- Tile colours, and how smoothly the board follows your taps, are under More.

## Tests

`npm test` renders songs with exactly known beat times (swing, waltz, drifting tempo, quiet intro and more) and checks the scanner finds them within a few milliseconds, then checks that tiles sit on an even grid, that every note belongs to exactly one tap, that each level is harder than the last, that songs loop on whole bars, that streams have one tile in every row, and that Pro boards never repeat a lane.

## Files

- `js/main.js` screens, `js/game.js` board and scoring, `js/audio.js` sound and timing, `js/store.js` saved songs and scores, `js/library.js` built-in songs, `js/modes.js` game modes
- `tools/build_scores.py` converts the piano MIDI files to `assets/pieces`
- `CREDITS.md` where the music and sounds come from

Songs you add are stored only in the browser on your device.
