"""Read approved layer groups; derive rig v2 silhouettes and prototype wall-peek geometry.

Offline only: run with the Python environment in tools/requirements.txt.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import io
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET

import numpy as np
import resvg_py
from PIL import Image

from master_spec import CANVAS, MASTERS, NS, load_master, numbers, silhouette, svg

ROOT = Path(__file__).resolve().parents[1]
TILT, CUT = 1.25, 340


def alpha(groups):
    png = resvg_py.svg_to_bytes(svg_string=svg(groups).decode())
    return np.asarray(Image.open(io.BytesIO(bytes(png))).convert('RGBA'))[..., 3] > 8


def outline(groups):
    """Identical sampling and vertical erosion to approved peek-tools/edge.py."""
    a = alpha([g for g in groups if g.get('data-role') == 'body'])
    eroded = a.copy()
    for d in range(1, 13):
        eroded[d:] &= a[:-d]
        eroded[:-d] &= a[d:]
    left, right = [], []
    for y in range(0, CANVAS, 8):
        xs = np.nonzero(eroded[y])[0]
        left.append(int(xs.min()) if len(xs) else -1)
        right.append(int(xs.max()) if len(xs) else -1)
    return {'step': 8, 'l': left, 'r': right}


def hand_box(group):
    ys, xs = np.nonzero(alpha([group]))
    return [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]


def point(values):
    return dict(zip(('x', 'y'), values))


def wall_geometry(groups, corner):
    direction = 1 if corner == 'bottom-right' else -1
    wall = CANVAS if direction > 0 else 0
    ey = sum(numbers(g.get('data-pivot'), 2)[1] for g in groups if g.get('data-role') == 'eye') / 2

    def rotate(p, angle):
        a = math.radians(angle)
        x, y = p[0] - 627, p[1] - CANVAS
        return x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a)

    def solve(p, target, angle):
        rx, ry = rotate(p, angle)
        return {'x': target[0] - 627 - rx, 'y': target[1] - CANVAS - ry, 'r': angle}

    r1, r2, r3 = (direction * angle * TILT for angle in (-35, -24, -19))
    p1 = solve([627, ey], [wall - direction * 260, CANVAS + 190], r1)
    p2 = solve([627 + direction * 40, ey], [wall, CANVAS - 430], r2)
    p3 = solve([627 + direction * CUT, ey], [wall, CANVAS - 600], r3)
    hidden = {'r': r1, 'x': p1['x'] + direction * 120, 'y': p1['y'] + 560}
    bob = {'r': r1 * .9, 'x': p1['x'] - direction * 14, 'y': p1['y'] - 24}
    overshoot = {k: p3[k] + (p3[k] - p2[k]) * (.4 if k == 'r' else .12) for k in p3}
    settle = {k: p3[k] - (p3[k] - p2[k]) * (.12 if k == 'r' else .03) for k in p3}
    outer_side = 'right' if direction > 0 else 'left'
    inner_side = 'left' if direction > 0 else 'right'
    outer = next(g for g in groups if g.get('data-role') == 'hand' and g.get('data-side') == outer_side)
    inner = next(g for g in groups if g.get('data-role') == 'hand' and g.get('data-side') == inner_side)
    ox, oy = numbers(outer.get('data-pivot'), 2)
    ix, iy = numbers(inner.get('data-pivot'), 2)
    sy = CANVAS + p3['y'] + rotate([ix, iy], r3)[1]
    lift = min(420, max(140, (sy - (CANVAS - 240)) / math.cos(math.radians(r3))))
    box = hand_box(inner)
    hx, hy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    profile = outline(groups)
    col = profile['l' if direction > 0 else 'r']
    # JS Math.round is floor(v + .5), unlike Python's ties-to-even round.
    index = max(0, min(len(col) - 1, math.floor((hy - lift) / profile['step'] + .5)))
    while col[index] < 0 and index < len(col) - 1:
        index += 1
    if col[index] < 0:
        raise ValueError('no body outline at raised hand height')
    wx, wy = col[index] - hx, -lift
    return {
        'type': 'wall-peek', 'tilt': TILT, 'cut': CUT,
        'poses': {'hidden': hidden, 'crown': p1, 'bob': bob, 'split': p2,
                  'overshoot': overshoot, 'settle': settle, 'rest': p3, 'out': hidden.copy()},
        'grip': {'side': outer_side, 'x': wall - direction * 46 - ox,
                 'outX': wall - direction * 46 + direction * 300 - ox,
                 'y2': CANVAS - 430 + 400 - oy, 'y3': CANVAS - 600 + 400 - oy, 'r': -72 * direction},
        'wave': {'side': inner_side, 'x': wx, 'y': wy, 'r': 16},
        'arcs': {'head': {'x': 627 - direction * 280, 'y': ey - 330, 'r': 60 * direction, 'radii': [100, 160]},
                 'hand': {'x': ix + wx, 'y': iy + wy, 'r': 15 * direction, 'radii': [150, 220]}},
    }


def generate(buddy, form):
    master, groups, _ = load_master(buddy, form)
    layers = []
    figure = [g for g in groups if g.get('data-role') != 'hand']
    hands = [g for g in groups if g.get('data-role') == 'hand']
    for variant, color, width in [('shadow', '#24292e', 21), ('rim', '#ece4d7', 52)]:
        for part, members in [('figure', figure), *[('hand', [g]) for g in hands]]:
            pivot = numbers(members[0].get('data-pivot'), 2) if part == 'hand' else [627, CANVAS]
            layer = {'role': 'silhouette', 'variant': variant, 'part': part, 'pivot': point(pivot),
                     'groups': silhouette(members, color, width)}
            if part == 'hand':
                layer['side'] = members[0].get('data-side')
            layers.append(layer)
    for g in groups:
        role = g.get('data-role')
        layer = {'role': role, 'pivot': point(numbers(g.get('data-pivot', '627 1254'), 2)), 'groups': [g]}
        if g.get('data-side'):
            layer['side'] = g.get('data-side')
        if g.get('data-range'):
            amplitude = numbers(g.get('data-range'), 1)[0]
            layer['range'] = [-amplitude, amplitude]
        if g.get('data-hinge'):
            x0, y0, x1, y1 = numbers(g.get('data-hinge'), 4)
            dx, dy = x1-x0, y1-y0
            length = math.hypot(dx, dy)
            nx, ny = -dy / length, dx / length
            # Normal points away from the face centre, into the ear.
            px, py = numbers(g.get('data-pivot'), 2)
            if nx * (px - 627) + ny * (py - 627) < 0:
                nx, ny = -nx, -ny
            layer['hinge'] = {'from': [x0, y0], 'to': [x1, y1], 'normal': [nx, ny]}
        for attribute in ('look', 'slide'):
            if g.get(f'data-{attribute}'):
                layer[attribute] = point(numbers(g.get(f'data-{attribute}'), 2))
        layers.append(layer)
    directory = ROOT / 'bundles' / buddy / form
    directory.mkdir(parents=True, exist_ok=True)
    for stale in directory.glob('*.svg'):
        stale.unlink()
    files, digest = [], hashlib.sha256()
    for z, layer in enumerate(layers):
        name = '-'.join(layer[k] for k in ('role', 'variant', 'part', 'side') if k in layer)
        raw = svg(layer.pop('groups'), f'{buddy} · {form} · {name}')
        (directory / f'{name}.svg').write_bytes(raw)
        entry = {**layer, 'file': f'{name}.svg', 'z': z, 'bytes': len(raw)}
        files.append(entry)
        digest.update(raw)
    digest.update(json.dumps(files, sort_keys=True).encode())
    manifest = {'rigVersion': 2, 'buddyId': buddy, 'form': form, 'version': digest.hexdigest()[:12],
                'canvas': CANVAS, 'background': '#ece4d7', 'cropSide': 'none',
                'naturalCorner': master.get('data-corner'), 'entrance': wall_geometry(groups, master.get('data-corner')),
                'layers': files}
    (directory / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(f'Rigged {buddy}/{form}: {len(files)} layers')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('buddy', nargs='?')
    parser.add_argument('--form', default='base')
    parser.add_argument('--all', action='store_true')
    args = parser.parse_args()
    if args.all:
        for master in sorted(MASTERS.glob('*/*.svg')):
            generate(master.parent.name, master.stem)
    elif args.buddy:
        generate(args.buddy, args.form)
    else:
        parser.error('specify buddy or --all')


if __name__ == '__main__':
    main()
