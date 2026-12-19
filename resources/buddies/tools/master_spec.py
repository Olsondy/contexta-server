"""Editorial Paper master hard spec. Standard library, with the repo's sharp for raster checks."""
from __future__ import annotations

import colorsys
import copy
import json
import math
import re
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
MASTERS = ROOT / 'resources/buddies/masters'
NS = 'http://www.w3.org/2000/svg'
ET.register_namespace('', NS)
CANVAS = 1254
PALETTE = {'#24292e', '#ece4d7', '#d49a74', '#6f8f89', '#fffdf9', '#2c3539', '#e3afa4'}
ROLES = ['ear', 'body', 'eye', 'eyewear', 'hand']
NUMBER = r'-?(?:\d+(?:\.\d+)?|\.\d+)'
ALLOWED = {'svg', 'title', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon'}
ATTRIBUTES = {
    'viewBox', 'width', 'height', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y',
    'x1', 'y1', 'x2', 'y2', 'points', 'fill', 'stroke', 'stroke-width',
    'stroke-linecap', 'stroke-linejoin', 'opacity', 'transform',
    'data-style', 'data-buddy', 'data-form', 'data-crop-side', 'data-corner',
    'data-role', 'data-side', 'data-pivot', 'data-hinge', 'data-range', 'data-look', 'data-slide',
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def numbers(value, count):
    require(isinstance(value, str) and bool(re.fullmatch(rf'{NUMBER}(?: {NUMBER}){{{count - 1}}}', value)),
            f'invalid numeric attribute ({count} values): {value}')
    result = list(map(float, value.split()))
    require(all(math.isfinite(x) for x in result), 'non-finite attribute')
    return result


def svg(groups, title=None):
    root = ET.Element(f'{{{NS}}}svg', {'viewBox': '0 0 1254 1254', 'width': '1254', 'height': '1254'})
    if title:
        ET.SubElement(root, f'{{{NS}}}title').text = title
    for group in groups:
        cloned = copy.deepcopy(group)
        for node in cloned.iter():
            node.text = node.text.strip() if node.text and node.text.strip() else None
            node.tail = None
        root.append(cloned)
    return ET.tostring(root, encoding='utf-8') + b'\n'


def alpha(groups):
    return subprocess.run(['node', str(ROOT / 'scripts/buddies/svg-alpha.mjs')],
                          input=svg(groups), stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout


def validate_elements(root, palette, silhouette=False):
    for node in root.iter():
        tag = node.tag.removeprefix(f'{{{NS}}}')
        require(tag in ALLOWED, f'forbidden SVG element: {tag}')
        for key, value in node.attrib.items():
            require(key in ATTRIBUTES, f'forbidden SVG attribute: {key}')
            if key in {'fill', 'stroke'}:
                require(value in palette or (key == 'fill' and value == 'none'), f'off-palette {key}: {value}')
            if key == 'opacity':
                require(math.isfinite(float(value)) and 0 <= float(value) <= 1, 'invalid opacity')
            if key == 'transform':
                require(bool(re.fullmatch(rf'rotate\({NUMBER}(?: {NUMBER} {NUMBER})?\)', value)), 'invalid transform')
        for key in ('cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'stroke-width'):
            if key in node.attrib:
                numbers(node.get(key), 1)
        if node.get('fill') == '#e3afa4':
            require(node.get('opacity') == '0.8', 'blush opacity must be 0.8')
        if node.get('stroke'):
            width = float(node.get('stroke-width', 'nan'))
            require(any(abs(width - tier) <= .5 for tier in ([21, 52] if silhouette else [21, 17, 14])), 'invalid stroke tier')
            require(node.get('stroke') in {'#24292e', '#2c3539', *({'#ece4d7'} if silhouette else set())}, 'invalid stroke colour')
            require(node.get('stroke-linecap') == 'round' and (tag == 'line' or node.get('stroke-linejoin') == 'round'), 'stroke must be round')


def load_master(buddy, form, directory=None, raster=True):
    directory = directory or MASTERS / buddy
    path = directory / f'{form}.svg'
    require(path.stat().st_size <= 30_000, 'master exceeds 30 KB')
    root = ET.parse(path).getroot()
    expected = {'data-style': 'editorial-paper-1', 'data-buddy': buddy, 'data-form': form,
                'data-crop-side': 'none', 'viewBox': '0 0 1254 1254', 'width': '1254', 'height': '1254'}
    require(root.tag == f'{{{NS}}}svg' and all(root.get(k) == v for k, v in expected.items()), 'invalid master root attributes')
    require(root.get('data-corner') in {'bottom-left', 'bottom-right'}, 'invalid corner')
    meta = json.loads(path.with_suffix('.meta.json').read_text())
    require(meta['buddyId'] == buddy and meta['formId'] == form and meta['style'] == 'editorial-paper-1', 'metadata mismatch')
    require('reference' in meta, 'reference provenance missing')
    if meta['reference'] is not None:
        reference = meta['reference']
        require(all(key in reference for key in ('model', 'prompt', 'size', 'sha256')), 'incomplete reference provenance')
        require(bool(re.fullmatch('[0-9a-f]{64}', reference['sha256'])), 'invalid reference SHA-256')
    accents = set(meta['palette']['exclusive'])
    base_meta = json.loads((directory / 'base.meta.json').read_text())
    base_accents = set(base_meta['palette']['exclusive'])
    require(len(base_accents) <= 2 and len(accents - base_accents) <= (0 if form == 'base' else 1), 'accent budget exceeded')
    require(base_accents <= accents, 'base accents missing')
    if buddy == 'timi':
        require(base_accents == {'#7c8a96', '#c99d62'}, 'invalid Timi accents')
    for color in accents:
        require(bool(re.fullmatch('#[0-9a-f]{6}', color)), 'invalid accent colour')
        _, light, saturation = colorsys.rgb_to_hls(*(int(color[i:i+2], 16) / 255 for i in (1, 3, 5)))
        require(saturation <= .5 and .35 <= light <= .85, f'accent outside HSL limits: {color}')
    validate_elements(root, PALETTE | accents)
    require(all(child.tag in {f'{{{NS}}}title', f'{{{NS}}}g'} for child in root), 'master children must be layer groups')
    groups = [g for g in root if g.tag == f'{{{NS}}}g']
    roles = [g.get('data-role') for g in groups]
    require(all(role in ROLES for role in roles), 'invalid role')
    require([ROLES.index(role) for role in roles] == sorted(ROLES.index(role) for role in roles), 'invalid group order')
    require(roles.count('body') == 1 and roles.count('eyewear') <= 1, 'invalid body/eyewear count')
    for role in ('eye', 'hand', 'ear'):
        sided = [g.get('data-side') for g in groups if g.get('data-role') == role]
        require(sorted(sided) == ['left', 'right'] or (role == 'ear' and not sided), f'invalid {role} sides')
    for g in groups:
        role = g.get('data-role')
        allowed = {'data-role', 'data-pivot'}
        if role in {'eye', 'ear', 'hand'}:
            allowed.add('data-side')
        if role in {'ear', 'hand'}:
            allowed.add('data-range')
            require(0 < numbers(g.get('data-range'), 1)[0] <= 90, 'invalid range')
        if role == 'ear':
            allowed.add('data-hinge')
            hinge = numbers(g.get('data-hinge'), 4)
            require(hinge[:2] != hinge[2:], 'degenerate hinge')
        if role == 'eye':
            allowed.add('data-look')
            if g.get('data-look'):
                require(all(0 <= n <= 100 for n in numbers(g.get('data-look'), 2)), 'invalid look')
        if role == 'eyewear':
            allowed.add('data-slide')
            numbers(g.get('data-slide'), 2)
        if role == 'body':
            require(g.get('data-pivot') == '627 1254', 'body pivot must be bottom centre')
        if role != 'eyewear' or g.get('data-pivot'):
            pivot = numbers(g.get('data-pivot'), 2)
            require(all(0 <= n <= CANVAS for n in pivot), 'pivot outside canvas')
        require(set(g.attrib) <= allowed, 'unexpected layer parameters')
        require(all(node.get('data-role') is None for node in list(g.iter())[1:]), 'nested layer group')
    if raster:
        check_raster(groups)
    return root, groups, PALETTE | accents


def check_raster(groups):
    # Canvas units are pixels at the master resolution. Use the complete geometry,
    # not bounding-box containment (rounded lenses can leak at their corners).
    figure = alpha(groups)
    require(len(figure) == CANVAS * CANVAS, 'invalid raster dimensions')
    require(not any(figure[y * CANVAS + x] > 8 for y in range(CANVAS) for x in (*range(60), *range(CANVAS-60, CANVAS))), 'figure violates 60-unit side margin')
    eyewear = [g for g in groups if g.get('data-role') == 'eyewear']
    cover = alpha(eyewear) if eyewear else None
    for eye in (g for g in groups if g.get('data-role') == 'eye'):
        mask = alpha([eye])
        points = [(i % CANVAS, i // CANVAS) for i, a in enumerate(mask) if a > 8]
        require(points and min(x for x, _ in points) >= 200 and max(x for x, _ in points) < CANVAS - 200, 'eye violates 200-unit side margin')
        if cover is None:
            continue
        look = numbers(eye.get('data-look', '0 0'), 2)
        dx, dy = math.ceil(look[0] + 4), math.ceil(look[1] + 4)
        # A rectangle dilates each row's pupil interval. This checks the entire
        # continuous look envelope plus margin, including intermediate positions.
        rows = {}
        for x, y in points:
            rows.setdefault(y, []).append(x)
        for y, xs in rows.items():
            left, right = min(xs) - dx, max(xs) + dx
            require(0 <= left <= right < CANVAS and 0 <= y-dy <= y+dy < CANVAS, 'eye envelope outside canvas')
            for yy in range(y-dy, y+dy+1):
                require(all(a >= 250 for a in cover[yy*CANVAS+left:yy*CANVAS+right+1]), 'eyewear does not cover pupil + look + 4px margin')


def silhouette(groups, color, width):
    result = copy.deepcopy(groups)
    for group in result:
        for node in group.iter():
            for key in list(node.attrib):
                if key.startswith('data-'):
                    del node.attrib[key]
            if node.tag == f'{{{NS}}}g':
                continue
            node.set('fill', color)
            node.set('stroke', color)
            node.set('stroke-width', str(width))
            node.set('stroke-linecap', 'round')
            node.set('stroke-linejoin', 'round')
            node.attrib.pop('opacity', None)
    return result
