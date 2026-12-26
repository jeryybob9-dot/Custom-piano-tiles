#!/usr/bin/env python3
"""Turn public-domain piano MIDI files into the compact scores the app plays.

usage: build_scores.py <folder with .mid files> <output folder>     (needs: pip install mido)

Each note becomes [start ms, length ms, midi note, velocity 0-100, hand, metre 0-100].
Hand 0 is the right hand (the part the player taps), 1 is the left.
Metre says how strong the note's place in the bar is: 100 on the downbeat.
"""
import json
import sys
from pathlib import Path

import mido

# speed: tempo correction where the file has no real tempo mark. ring: pedal, seconds.
PIECES = {
    "fur-elise": dict(speed=1.0, ring=0.55),
    "turkish-march": dict(speed=2.05, ring=0.22),
    "entertainer": dict(speed=1.12, ring=0.2),
    "maple-leaf": dict(speed=0.86, ring=0.2),
    "mountain-king": dict(speed=1.0, ring=0.2),
    "clair-de-lune": dict(speed=1.08, ring=1.4),
    "fantaisie": dict(speed=1.0, ring=0.5),
    "minute-waltz": dict(speed=0.94, ring=0.35),
    "arabesque-debussy": dict(speed=1.0, ring=0.9),
    "arabesque-burgmuller": dict(speed=1.0, ring=0.25, repeat=2),
}


def metre(tick, ppq, sig, sig_tick):
    num, den = sig
    beat = ppq * 4 / den * (3 if den == 8 and num % 3 == 0 else 1)
    pos = tick - sig_tick
    if pos % round(ppq * 4 * num / den) < 2:
        return 100
    if pos % beat < 2:
        return 85
    if pos % (beat / 2) < 2 and den != 8:
        return 55
    if pos % (beat / 3) < 2:
        return 45
    if pos % (beat / 4) < 2:
        return 28
    return 15


def convert(path, speed, ring, repeat=1):
    mid = mido.MidiFile(path)
    ppq = mid.ticks_per_beat
    tempi, sigs = [(0, 500000)], [(0, (4, 4))]
    raw = []
    hands = [i for i, t in enumerate(mid.tracks) if any(m.type == "note_on" for m in t)]
    for i, track in enumerate(mid.tracks):
        tick, held = 0, {}
        for m in track:
            tick += m.time
            if m.type == "set_tempo":
                tempi.append((tick, m.tempo))
            elif m.type == "time_signature":
                sigs.append((tick, (m.numerator, m.denominator)))
            elif m.type == "note_on" and m.velocity:
                held.setdefault((m.channel, m.note), []).append((tick, m.velocity))
            elif m.type in ("note_off", "note_on"):
                stack = held.get((m.channel, m.note))
                if stack:
                    start, vel = stack.pop(0)
                    raw.append((start, tick, m.note, vel, min(1, hands.index(i))))
    tempi.sort(key=lambda t: t[0])
    sigs.sort(key=lambda t: t[0])

    def seconds(tick):
        total, last, tempo = 0.0, 0, tempi[0][1]
        for at, value in tempi:
            if at >= tick:
                break
            total += (at - last) * tempo
            last, tempo = at, value
        return (total + (tick - last) * tempo) / ppq / 1e6 / speed

    raw.sort()
    lead = seconds(raw[0][0])
    top = {}
    for start, _, note, _, hand in raw:
        top[(start, hand)] = max(note, top.get((start, hand), 0))
    notes, seen = [], set()
    for start, end, note, vel, hand in raw:
        if (start, note) in seen:
            continue
        seen.add((start, note))
        at, sig = [s for s in sigs if s[0] <= start][-1]
        m = metre(start, ppq, sig, at)
        # The files are flat, so add the touch a pianist would: sing the top line, lean on the beat.
        touch = (70 if hand == 0 else 44) + (vel - 80) * 0.2 + m * 0.12 + (10 if note == top[(start, hand)] and hand == 0 else 0)
        t = seconds(start) - lead
        notes.append([round(t * 1000), round((seconds(end) - lead - t + ring) * 1000), note, round(max(20, min(100, touch))), hand, m])
    length = max(n[0] + n[1] for n in notes)
    # Every beat of the bar as written, so the tile grid follows tempo changes.
    end_tick = max(r[1] for r in raw)
    num, den = sigs[-1][1]
    step = round(ppq * 4 / den * (3 if den == 8 and num > 3 and num % 3 == 0 else 1))
    start_tick = raw[0][0] // step * step
    beats = [round((seconds(t) - lead) * 1000) for t in range(start_tick, end_tick + step, step)]
    meter = num // 3 if den == 8 and num > 3 and num % 3 == 0 else num
    bar_ticks = step * meter
    phase = next((i for i in range(meter) if (start_tick + i * step - sigs[-1][0]) % bar_ticks == 0), 0)
    if repeat > 1:
        bar = round(ppq * 4 * sigs[-1][1][0] / sigs[-1][1][1])
        span = max(r[1] for r in raw) - raw[0][0]
        loop = round(seconds(raw[0][0] + -(-span // bar) * bar) * 1000 - lead * 1000)
        notes = [[n[0] + loop * k, *n[1:]] for k in range(repeat) for n in notes]
        length += loop * (repeat - 1)
        count = round((-(-span // bar) * bar) / step)
        beats = [b + loop * k for k in range(repeat) for b in beats[:count]]
    gaps = sorted(b - a for a, b in zip(beats, beats[1:]))
    return dict(bpm=round(60000 / gaps[len(gaps) // 2]), meter=meter, barPhase=phase, beats=beats, duration=round(length / 1000 + 0.8, 2), notes=notes)


if __name__ == "__main__":
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    for name, opts in PIECES.items():
        score = convert(src / f"{name}.mid", **opts)
        (out / f"{name}.json").write_text(json.dumps(score, separators=(",", ":")))
        print(f"{name:22s} {score['duration']:6.1f}s  {len(score['notes'])} notes  {score['bpm']} bpm")
