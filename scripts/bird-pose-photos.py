"""Draws the pose landmarks of scripts/bird-pose-landmarks.json on the reference photos and prints, per view, each line's direction and each landmark's place in the blueprint's frame.

usage: python3 -I scripts/bird-pose-photos.py <photo dir> <out dir>

A direction is in degrees: 0 points toward the bill, 90 straight up, 180
toward the tail, -90 straight down. Places are (z, y) in metres.
"""
import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw

COLOURS = [(255, 80, 60), (255, 200, 0), (90, 220, 255), (120, 255, 120), (255, 120, 255), (255, 255, 255), (255, 150, 40), (150, 150, 255)]


def place(view, key):
    """Landmark `key` in the blueprint's frame, (z toward the bill, y up), metres."""
    x, y = view["points"][key]
    f = view["frame"]
    z = (x - f["originX"]) * f["metresPerPixel"] * (-1 if view["facing"] == "left" else 1)
    return [round(z, 4), round((f["originY"] - y) * f["metresPerPixel"], 4)]


def direction(view, a, b):
    (z0, y0), (z1, y1) = place(view, a), place(view, b)
    return round(math.degrees(math.atan2(y1 - y0, z1 - z0)), 1)


def main():
    photos, out = Path(sys.argv[1]), Path(sys.argv[2])
    spec = json.loads((Path(__file__).parent / "bird-pose-landmarks.json").read_text())
    out.mkdir(parents=True, exist_ok=True)
    result = {}
    for name in ("side2", "side3"):
        view = spec[name]
        image = Image.open(photos / view["photo"]).convert("RGB")
        scale = max(1, round(1200 / image.width))
        image = image.resize((image.width * scale, image.height * scale), Image.LANCZOS)
        draw = ImageDraw.Draw(image)
        angles = {}
        for i, (label, a, b) in enumerate(spec["lines"]):
            deg = direction(view, a, b)
            angles[label] = deg
            (x0, y0), (x1, y1) = view["points"][a], view["points"][b]
            colour = COLOURS[i % len(COLOURS)]
            draw.line([(x0 * scale, y0 * scale), (x1 * scale, y1 * scale)], fill=colour, width=3)
            draw.text(((x0 + x1) / 2 * scale + 6, (y0 + y1) / 2 * scale), f"{label} {deg:.0f}", fill=colour)
        for key, (x, y) in view["points"].items():
            draw.ellipse([x * scale - 4, y * scale - 4, x * scale + 4, y * scale + 4], outline=(0, 0, 0), fill=(255, 255, 255))
            draw.text((x * scale + 6, y * scale - 12), key, fill=(255, 255, 255))
        draw.text((8, 8), f"{name}: line directions in degrees, 0 toward the bill, 90 up (in the photo's plane)", fill=(255, 255, 255))
        image.save(out / f"pose-{name}.png")
        result[name] = {"angles": angles, "at": {key: place(view, key) for key in view["points"]}}
    print(json.dumps(result))


main()
