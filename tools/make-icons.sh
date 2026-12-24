#!/usr/bin/env bash
# The toolbar icon: a ring with a gap and a flame-shaped head, drawn in a single
# colour so it can be white on a dark toolbar and black on a light one. Both
# variants are generated here; background.js picks by browser theme.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p icons
python3 - <<'PY'
import math
from PIL import Image, ImageDraw

VARIANTS = {"white": (255, 255, 255, 255), "black": (26, 28, 33, 255)}

def ring(size, colour):
    s = size * 8                                   # draw big, downscale: crisp
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    w = max(2, s // 8)
    pad = s // 8
    d.arc([pad, pad, s - pad, s - pad], start=35, end=325, fill=colour, width=w)
    # the head, sitting in the gap like a flame licking around the ring
    cx = cy = s / 2
    r = (s / 2) - pad
    ax = cx + r * math.cos(math.radians(-28))
    ay = cy + r * math.sin(math.radians(-28))
    h = s / 4.6
    d.polygon([
        (ax + h * 0.55, ay - h * 0.45),
        (ax - h * 0.62, ay - h * 0.10),
        (ax + h * 0.10, ay + h * 0.72),
    ], fill=colour)
    return im.resize((size, size), Image.LANCZOS)

for name, colour in VARIANTS.items():
    for size in (16, 48, 128):
        out = f"icons/{name}-{size}.png"
        ring(size, colour).save(out)
        print(out)
PY
