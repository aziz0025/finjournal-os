#!/usr/bin/env python3
"""Draws the flying bird of the start screen from the logo.

Source:  assets/finjournal-os-bird-logo.png (kept verbatim)
Output:  src/assets/bird-flight.webp - FRAMES pictures in one row,
         one full wing beat; src/depths.css steps through them.

The wing is cut out along its own outline and turned around the
shoulder. The feather tips follow a little later than the shoulder,
as on a real wing. Requires Pillow + numpy:
    python3 scripts/build-bird-flight.py
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
FRAMES = 16
CELL = 360          # one picture, px
VIEW = (15, -30, 1530, 1530)   # part of the logo in a cell: x, y, w, h
PIVOT = (985, 730)  # the shoulder
SCALE = 2           # working size against CELL
WING = [(847, 512), (957, 613), (1070, 711), (1003, 744), (935, 792),
        (884, 862), (816, 919), (560, 985), (0, 960), (0, 0), (700, 0)]
# The part of the wing that stays: the back of the bird below it.
BACK = [(957, 613), (1070, 711), (1003, 744), (935, 792), (884, 862),
        (816, 919), (850, 800), (893, 700)]

src = Image.open(ROOT / "assets/finjournal-os-bird-logo.png").convert("RGBA")
src.paste((0, 0, 0, 0), (0, 1540, src.width, src.height))   # no lettering


def mask(points, blur=1.2):
    m = Image.new("L", src.size, 0)
    ImageDraw.Draw(m).polygon(points, fill=255)
    return np.asarray(m.filter(ImageFilter.GaussianBlur(blur)), float) / 255


pixels = np.asarray(src, float) / 255
pixels[..., :3] *= pixels[..., 3:]          # premultiplied
wing_mask, back_mask = mask(WING), mask(BACK)
wing = pixels * wing_mask[..., None]
body = pixels * np.maximum(1 - wing_mask, back_mask)[..., None]

N = CELL * SCALE
gx, gy = np.meshgrid(VIEW[0] + (np.arange(N) + .5) * VIEW[2] / N,
                     VIEW[1] + (np.arange(N) + .5) * VIEW[3] / N)


def sample(img, x, y):
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]
    h, w = img.shape[:2]

    def at(ix, iy):
        ok = (ix >= 0) & (ix < w) & (iy >= 0) & (iy < h)
        return img[iy.clip(0, h - 1), ix.clip(0, w - 1)] * ok[..., None]
    return ((at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy)
            + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy)


def angle(phase):
    """Wing angle in degrees: + is up. Down is quicker than up."""
    p = phase + .09 * np.sin(2 * np.pi * phase)
    return -22 + 36 * np.cos(2 * np.pi * p)


def frame(i):
    phase = i / FRAMES
    lift = 14 * np.sin(2 * np.pi * phase)   # the body answers the beat
    y = gy + lift
    base = sample(body, gx, y)
    dx, dy = gx - PIVOT[0], y - PIVOT[1]
    reach = np.clip(np.hypot(dx, dy) / 900, 0, 1)
    turn = np.radians(angle(phase - .11 * reach))
    # A wing seen level is a little shorter than one held up.
    length = 1 - .16 * np.sin(np.pi * np.clip((14 - angle(phase)) / 72, 0, 1))
    c, s = np.cos(turn), np.sin(turn)
    wx, wy = (c * dx + s * dy) / length, (-s * dx + c * dy) / length
    over = sample(wing, wx + PIVOT[0], wy + PIVOT[1])
    out = over + base * (1 - over[..., 3:])
    a = out[..., 3:]
    out = np.concatenate([np.divide(out[..., :3], a, out=np.zeros_like(out[..., :3]), where=a > 0), a], -1)
    # Resize premultiplied (mode RGBa), so no dark edge appears.
    im = Image.fromarray((out.clip(0, 1) * 255).round().astype("uint8"), "RGBA")
    return im.convert("RGBa").resize((CELL, CELL), Image.LANCZOS).convert("RGBA")


strip = Image.new("RGBA", (CELL * FRAMES, CELL))
for i in range(FRAMES):
    strip.paste(frame(i), (i * CELL, 0))
target = ROOT / "src/assets/bird-flight.webp"
target.parent.mkdir(exist_ok=True)
strip.save(target, quality=72, alpha_quality=85, method=6)
print("wrote", target, strip.size, target.stat().st_size)
