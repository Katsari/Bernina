#!/usr/bin/env python3
"""Top-down debug PNG of the pipeline output, written to `renders/step2/debug_map.png`."""
from __future__ import annotations

import json

import matplotlib

matplotlib.use("Agg")
import matplotlib.patches as mpatches
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.collections import LineCollection, PatchCollection

from common import BOX, CACHE, OUT, RENDERS, log
from pack import read

# The zoomed crops, as lat, lon and a half-width in metres. The centres are
# measured from the built line by heading change, so each crop is centred on
# the curve itself rather than on the nearest village.
ZOOMS = {
    "alp_grum": ("Alp Grüm station and the loop below it", 46.3700, 10.0290, 2200.0),
    "poschiavo": ("Val Poschiavo switchbacks, Cavaglia down to Poschiavo", 46.3460, 10.0520, 3200.0),
    "brusio": ("Brusio spiral viaduct", 46.2537, 10.1279, 450.0),
}


def hillshade(grid, azimuth=315.0, altitude=45.0, cell=20.0):
    dy, dx = np.gradient(grid, cell)
    slope = np.arctan(np.hypot(dx, dy))
    aspect = np.arctan2(-dx, dy)
    az = np.radians(360.0 - azimuth + 90.0)
    alt = np.radians(altitude)
    shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    return np.clip(shade, 0, 1)


def scaled(header, arrays, name):
    entry = next(e for e in header["arrays"] if e["name"] == name)
    return arrays[name].astype(np.float64) * entry["scale"]


def draw(ax, layers, extent, window=None, label_stations=True, lw=1.0, font=7):
    grid = layers["grid"]
    ax.imshow(
        hillshade(grid, cell=BOX.metres_per_pixel),
        cmap="gray",
        extent=extent,
        origin="upper",
        vmin=0.0,
        vmax=1.2,
        zorder=0,
        interpolation="bilinear",
    )

    for key, colour, alpha, z in [
        ("forests", "#4f7a3a", 0.55, 1),
        ("glaciers", "#e8f4fa", 0.85, 2),
        ("lakes", "#2f6fb0", 0.9, 3),
    ]:
        patches = layers.get(key)
        if patches:
            ax.add_collection(
                PatchCollection(
                    patches, facecolor=colour, edgecolor="none", alpha=alpha, zorder=z
                )
            )

    if layers.get("rivers"):
        ax.add_collection(
            LineCollection(layers["rivers"], colors="#7fb4cc", linewidths=lw * 0.8, zorder=4)
        )

    b = layers.get("buildings")
    if b is not None and len(b):
        ax.scatter(b[:, 0], b[:, 1], s=lw * 0.6, c="#2b2b2b", marker=".", linewidths=0, zorder=5)

    pts = layers["track"]
    open_mask = layers["open_mask"]
    ax.add_collection(
        LineCollection(
            _runs(pts, open_mask), colors="#c8102e", linewidths=lw * 1.8, zorder=6
        )
    )
    ax.add_collection(
        LineCollection(
            _runs(pts, ~open_mask),
            colors="#c8102e",
            linewidths=lw * 1.4,
            linestyles=(0, (3, 3)),
            zorder=6,
        )
    )

    # Keep labels a little inside the frame; one drawn at the very top edge
    # lands on the title.
    view = window or extent
    inset_x = (view[1] - view[0]) * 0.02
    inset_z = (view[2] - view[3]) * 0.02
    for s in layers["stations"]:
        x, z = s["world"][0], s["world"][2]
        if not (view[0] <= x <= view[1] and view[3] <= z <= view[2]):
            continue
        if label_stations and not (
            view[0] + inset_x <= x <= view[1] - inset_x
            and view[3] + inset_z <= z <= view[2] - inset_z
        ):
            continue
        ax.plot(x, z, "o", ms=lw * 2.6, mfc="white", mec="#c8102e", mew=lw * 0.9, zorder=7)
        if label_stations:
            ax.annotate(
                s["name"],
                (x, z),
                xytext=(lw * 3.5, lw * 3.5),
                textcoords="offset points",
                fontsize=font,
                color="#101010",
                zorder=8,
                path_effects=_halo(),
            )


def _halo():
    import matplotlib.patheffects as pe

    return [pe.withStroke(linewidth=2.2, foreground="white")]


def _runs(pts, mask):
    segs = []
    start = None
    for i, on in enumerate(mask):
        if on and start is None:
            start = i
        elif not on and start is not None:
            if i - start > 1:
                segs.append(pts[start:i])
            start = None
    if start is not None and len(pts) - start > 1:
        segs.append(pts[start:])
    return segs


def scale_bar(ax, extent, metres=None):
    span = extent[1] - extent[0]
    if metres is None:
        nice = [100, 200, 500, 1000, 2000, 5000, 10000]
        metres = min(nice, key=lambda m: abs(m - span * 0.22))
    x0 = extent[0] + span * 0.05
    y0 = extent[3] + (extent[2] - extent[3]) * 0.05
    h = span * 0.006
    for i, colour in enumerate(("#101010", "#ffffff")):
        ax.add_patch(
            mpatches.Rectangle(
                (x0 + i * metres / 2, y0),
                metres / 2,
                h,
                facecolor=colour,
                edgecolor="#101010",
                linewidth=0.6,
                zorder=20,
            )
        )
    label = f"{metres / 1000:g} km" if metres >= 1000 else f"{metres:g} m"
    ax.annotate(
        label,
        (x0 + metres / 2, y0 + h * 2.2),
        ha="center",
        fontsize=8,
        zorder=21,
        path_effects=_halo(),
    )


def load_layers():
    from PIL import Image

    from common import PNG_ELEV_OFFSET, PNG_ELEV_SCALE

    img = np.asarray(Image.open(CACHE / "heightmap_full.png")).astype(np.float32)
    grid = img / PNG_ELEV_SCALE - PNG_ELEV_OFFSET

    layers = {"grid": grid}

    th, ta = read(OUT / "track.bin")
    pts3 = scaled(th, ta, "points")
    layers["track"] = pts3[:, [0, 2]]
    layers["stations"] = th["stations"]
    layers["tunnels"] = th["tunnels"]
    layers["bridges"] = th["bridges"]

    dist = scaled(th, ta, "distances")
    open_mask = np.ones(len(dist), dtype=bool)
    for t in th["tunnels"]:
        open_mask &= ~((dist >= t["start"]) & (dist <= t["end"]))
    layers["open_mask"] = open_mask

    for key, fn in [("lakes", "lakes.bin"), ("glaciers", "glaciers.bin"), ("forests", "forests.bin")]:
        path = OUT / fn
        if not path.exists():
            continue
        h, a = read(path)
        coords = scaled(h, a, "coords")
        offsets = a["offsets"]
        layers[key] = [
            mpatches.Polygon(coords[offsets[i] : offsets[i + 1]], closed=True)
            for i in range(len(offsets) - 1)
            if offsets[i + 1] - offsets[i] >= 3
        ]

    rp = OUT / "rivers.bin"
    if rp.exists():
        h, a = read(rp)
        coords = scaled(h, a, "coords")
        offsets = a["offsets"]
        layers["rivers"] = [
            coords[offsets[i] : offsets[i + 1]]
            for i in range(len(offsets) - 1)
            if offsets[i + 1] - offsets[i] >= 2
        ]

    bp = OUT / "buildings.bin"
    if bp.exists():
        h, a = read(bp)
        layers["buildings"] = scaled(h, a, "centres")

    return layers


def run() -> list:
    RENDERS.mkdir(parents=True, exist_ok=True)
    layers = load_layers()
    half = BOX.size_m / 2
    extent = (-half, half, half, -half)  # left, right, bottom, top in world x, z

    written = []

    fig, ax = plt.subplots(figsize=(14, 14), dpi=130)
    draw(ax, layers, extent, lw=1.0, font=6.5)
    scale_bar(ax, extent)
    ax.set_xlim(extent[0], extent[1])
    ax.set_ylim(extent[2], extent[3])
    ax.set_aspect("equal")
    ax.set_title(
        f"Bernina step 2, world box {BOX.size_m / 1000:.1f} km square, "
        f"{BOX.metres_per_pixel:.1f} m per heightmap pixel",
        fontsize=10,
    )
    ax.set_xlabel("world x, metres east of origin")
    ax.set_ylabel("world z, metres south of origin")
    _legend(ax)
    path = RENDERS / "debug_map.png"
    fig.savefig(path, bbox_inches="tight")
    plt.close(fig)
    written.append(path)
    log(f"  wrote {path}")

    from common import to_world

    for key, (title, lat, lon, halfw) in ZOOMS.items():
        x, _, z = to_world(lat, lon, 0.0)
        x, z = float(x), float(z)
        sub = (x - halfw, x + halfw, z + halfw, z - halfw)
        fig, ax = plt.subplots(figsize=(10, 10), dpi=140)
        draw(ax, layers, extent, window=sub, lw=2.4, font=11)
        scale_bar(ax, sub)
        ax.set_xlim(sub[0], sub[1])
        ax.set_ylim(sub[2], sub[3])
        ax.set_aspect("equal")
        ax.set_title(title, fontsize=12, pad=10)
        ax.set_xlabel("world x, metres east of origin", fontsize=9)
        ax.set_ylabel("world z, metres south of origin", fontsize=9)
        p = RENDERS / f"debug_map_{key}.png"
        fig.savefig(p, bbox_inches="tight")
        plt.close(fig)
        written.append(p)
        log(f"  wrote {p}")

    return written


def _legend(ax):
    items = [
        mpatches.Patch(color="#c8102e", label="track (dashed = tunnel)"),
        mpatches.Patch(color="#2f6fb0", label="lakes"),
        mpatches.Patch(color="#7fb4cc", label="rivers"),
        mpatches.Patch(color="#e8f4fa", label="glaciers"),
        mpatches.Patch(color="#4f7a3a", label="forest"),
        mpatches.Patch(color="#2b2b2b", label="buildings"),
    ]
    ax.legend(handles=items, loc="upper right", fontsize=8, framealpha=0.9)


if __name__ == "__main__":
    run()
