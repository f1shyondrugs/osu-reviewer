#!/usr/bin/env python3
"""Builds the synthetic self-test fixture: a small beatmap (synth.osu) and a hand-made replay (synth.osr)
with known mistakes. Run from the repository root: python3 test/make-fixture.py"""
import hashlib, lzma, os, struct

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')
os.makedirs(HERE, exist_ok=True)

OSU = """osu file format v14

[General]
StackLeniency: 0.7
Mode: 0

[Metadata]
Title:Selftest
Artist:osu-reviewer
Creator:test
Version:Synthetic

[Difficulty]
HPDrainRate:5
CircleSize:4
OverallDifficulty:5
ApproachRate:9
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
1000,500,4,2,0,100,1,0

[HitObjects]
100,100,1000,1,0
300,100,1500,1,0
300,300,2000,1,0
100,300,2500,1,0
100,100,3000,2,0,L|300:100,1,200
400,300,4500,2,0,L|400:100,1,200
256,192,6000,1,0
"""
osu_bytes = OSU.encode('utf-8')
with open(os.path.join(HERE, 'synth.osu'), 'wb') as f:
    f.write(osu_bytes)

# cursor waypoints (time, x, y); linear in between
WAY = [
    (0, 100, 100), (1000, 100, 100), (1450, 300, 100), (1630, 300, 100),
    (1990, 300, 355), (2000, 300, 355), (2100, 300, 300),  # overshoot: clicks 55 px past circle 3
    (2450, 100, 300), (2600, 100, 300),                     # circle 4: there, but never clicks
    (2950, 100, 100), (3000, 100, 100), (3714, 300, 100), (3800, 300, 100),   # slider 1 followed
    (4450, 400, 300), (4500, 400, 300), (5214, 400, 100), (5300, 400, 100),   # slider 2 followed, key released early
    (5900, 256, 192), (6500, 256, 192),
]
PRESS = [(1000, 1050), (1580, 1630), (2000, 2040), (3000, 3800), (4500, 4700), (5930, 5980)]


def pos(t):
    for (t0, x0, y0), (t1, x1, y1) in zip(WAY, WAY[1:]):
        if t0 <= t <= t1:
            f = 0 if t1 == t0 else (t - t0) / (t1 - t0)
            return x0 + (x1 - x0) * f, y0 + (y1 - y0) * f
    return WAY[-1][1], WAY[-1][2]


def keys(t):
    return 1 if any(a <= t < b for a, b in PRESS) else 0


times = sorted(set(list(range(0, 6501, 10)) + [a for a, _ in PRESS] + [b for _, b in PRESS]))
frames, last = [], 0
for t in times:
    x, y = pos(t)
    frames.append('%d|%.4f|%.4f|%d' % (t - last, x, y, keys(t)))
    last = t
frames.append('-12345|0|0|0')
data = lzma.compress((','.join(frames) + ',').encode('ascii'), format=lzma.FORMAT_ALONE)


def s(v):
    if not v:
        return b'\x00'
    b = v.encode('utf-8')
    out, n = bytearray(), len(b)
    while True:
        c = n & 0x7f
        n >>= 7
        out.append(c | (0x80 if n else 0))
        if not n:
            break
    return b'\x0b' + bytes(out) + b


ticks = 621355968000000000 + 1765584000000 * 10000  # 2025-12-13
osr = b''.join([
    struct.pack('<Bi', 0, 30000019),
    s(hashlib.md5(osu_bytes).hexdigest()), s('selftest'), s(''),
    struct.pack('<hhhhhhihBi', 3, 2, 0, 0, 0, 2, 12345, 3, 0, 0),
    s(''), struct.pack('<q', ticks), struct.pack('<i', len(data)), data, struct.pack('<q', 0),
])
with open(os.path.join(HERE, 'synth.osr'), 'wb') as f:
    f.write(osr)
print('fixture written:', len(osu_bytes), 'B map,', len(osr), 'B replay,', len(frames), 'frames')
