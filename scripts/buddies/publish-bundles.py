"""Validate and publish registered buddy form bundles as immutable static assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'resources/buddies/tools'))
from master_spec import load_master, numbers, silhouette, svg, validate_elements

MASTERS = ROOT / 'resources/buddies/masters'
SOURCE = ROOT / "resources" / "buddies" / "bundles"
PUBLIC = ROOT / "public" / "buddy-assets"
FIXTURE = ROOT / "docs" / "api" / "fixtures" / "buddy-assets"
INDEX = ROOT / "src" / "modules" / "buddy-assets" / "registry.generated.json"
BUDDIES = (
    "timi",
    "robot",
    "strawberry",
    "american-shorthair-cat",
    "dalmatian",
    "calf",
    "happy-fox",
    "panda",
    "ragdoll-cat",
)
SAFE_FILE = re.compile(r"[a-z0-9-]+\.svg\Z")
HASH = re.compile(r"[0-9a-f]{12}\Z")
MAX_BUNDLE_BYTES = 150 * 1024
# Offline Client contract tests: the basic rig, plus one eyewear rig.
FIXTURE_BUNDLES = {("timi", "base"), ("dalmatian", "street-cool")}


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def vector(value, axes=('x', 'y')):
    return isinstance(value, dict) and set(value) == set(axes) and all(finite(value[k]) for k in axes)


def validate_entrance(entrance, corner):
    require(set(entrance) == {'type', 'tilt', 'cut', 'poses', 'grip', 'wave', 'arcs'}, 'invalid entrance fields')
    require(entrance['type'] == 'wall-peek' and entrance['tilt'] == 1.25 and entrance['cut'] == 340, 'invalid entrance constants')
    poses = entrance['poses']
    require(set(poses) == {'hidden', 'crown', 'bob', 'split', 'overshoot', 'settle', 'rest', 'out'}, 'invalid poses')
    require(all(vector(p, ('x', 'y', 'r')) for p in poses.values()), 'invalid pose')
    for axis in ('x', 'y', 'r'):
        rest, split = poses['rest'][axis], poses['split'][axis]
        expected = rest - (rest - split) * (.12 if axis == 'r' else .03)
        require(math.isclose(poses['settle'][axis], expected, abs_tol=1e-6), 'invalid settle-back pose')
    require(poses['out'] == poses['hidden'], 'invalid exit pose')
    direction = 1 if corner == 'bottom-right' else -1
    grip, wave = entrance['grip'], entrance['wave']
    require(set(grip) == {'side', 'x', 'outX', 'y2', 'y3', 'r'} and
            all(finite(grip[k]) for k in ('x', 'outX', 'y2', 'y3', 'r')), 'invalid grip')
    require(set(wave) == {'side', 'x', 'y', 'r'} and
            all(finite(wave[k]) for k in ('x', 'y', 'r')), 'invalid wave')
    require(grip['side'] == ('right' if direction > 0 else 'left') and grip['r'] == -72 * direction, 'invalid grip direction')
    require(wave['side'] != grip['side'] and wave['side'] in {'left', 'right'} and wave['r'] == 16 and -420 <= wave['y'] <= -140, 'invalid wave range')
    require(set(entrance['arcs']) == {'head', 'hand'}, 'invalid arc names')
    for name, radii, angle in [('head', [100, 160], 60), ('hand', [150, 220], 15)]:
        arc = entrance['arcs'][name]
        require(set(arc) == {'x', 'y', 'r', 'radii'} and all(finite(arc[k]) for k in ('x', 'y', 'r')), 'invalid arc')
        require(arc['radii'] == radii and arc['r'] == angle * direction, 'invalid arc geometry')


def validated_bundle(buddy_id: str, form_id: str = 'base') -> tuple[dict, dict[str, bytes]]:
    directory = SOURCE / buddy_id / form_id
    raw_manifest = (directory / 'manifest.json').read_bytes()
    manifest = json.loads(raw_manifest)
    master, groups, palette = load_master(buddy_id, form_id, MASTERS / buddy_id)
    require(manifest['rigVersion'] == 2, f'{buddy_id}: unsupported rigVersion')
    require(manifest['buddyId'] == buddy_id and manifest['form'] == form_id, 'bundle identity mismatch')
    require(bool(HASH.fullmatch(manifest['version'])), 'invalid version')
    require(manifest['canvas'] == 1254 and manifest['background'] == '#ece4d7', 'invalid canvas/background')
    require(manifest['cropSide'] == 'none' and manifest['naturalCorner'] == master.get('data-corner'), 'invalid corner/crop')
    validate_entrance(manifest['entrance'], manifest['naturalCorner'])
    layers = manifest['layers']
    require(isinstance(layers, list) and len(layers) == len(groups) + 6, 'invalid layer count')
    require([item['z'] for item in layers] == list(range(len(layers))), 'invalid layer order')
    expected = []
    hands = [g for g in groups if g.get('data-role') == 'hand']
    figure = [g for g in groups if g.get('data-role') != 'hand']
    for variant, color, width in [('shadow', '#24292e', 21), ('rim', '#ece4d7', 52)]:
        for part, members in [('figure', figure), *[('hand', [g]) for g in hands]]:
            expected.append(({'role': 'silhouette', 'variant': variant, 'part': part,
                              **({'side': members[0].get('data-side')} if part == 'hand' else {})},
                             silhouette(members, color, width), members[0] if part == 'hand' else None))
    expected.extend(({'role': g.get('data-role'), **({'side': g.get('data-side')} if g.get('data-side') else {})}, [g], g) for g in groups)
    digest, output = hashlib.sha256(), {}
    for layer, (identity, members, group) in zip(layers, expected):
        require(all(layer.get(k) == v for k, v in identity.items()), 'invalid layer identity/order')
        allowed = {*identity, 'pivot', 'file', 'z', 'bytes'}
        if identity['role'] in {'ear', 'hand'}:
            allowed.add('range')
        if identity['role'] == 'ear':
            allowed.add('hinge')
        if identity['role'] == 'eye':
            allowed.add('look')
        if identity['role'] == 'eyewear':
            allowed.add('slide')
        require(set(layer) <= allowed, 'unexpected layer metadata')
        name = '-'.join(identity[k] for k in ('role', 'variant', 'part', 'side') if k in identity)
        file_name = layer['file']
        require(file_name == name + '.svg' and bool(SAFE_FILE.fullmatch(file_name)) and file_name not in output, 'unsafe/duplicate layer file')
        pivot = numbers(group.get('data-pivot', '627 1254'), 2) if group is not None else [627, 1254]
        require(layer['pivot'] == dict(zip(('x', 'y'), pivot)), 'invalid pivot')
        for parameter in ('look', 'slide'):
            value = group.get('data-' + parameter) if group is not None and identity['role'] != 'silhouette' else None
            require((parameter in layer) == (value is not None), f'invalid {parameter} presence')
            if value is not None:
                require(layer[parameter] == dict(zip(('x', 'y'), numbers(value, 2))), f'invalid {parameter}')
        has_range = identity['role'] in {'ear', 'hand'}
        require(('range' in layer) == has_range, 'invalid range presence')
        if has_range:
            amplitude = numbers(group.get('data-range'), 1)[0]
            require(layer['range'] == [-amplitude, amplitude], 'range mismatch')
        require(('hinge' in layer) == (identity['role'] == 'ear'), 'invalid hinge presence')
        if identity['role'] == 'ear':
            hinge = layer['hinge']
            values = numbers(group.get('data-hinge'), 4)
            require(set(hinge) == {'from', 'to', 'normal'} and hinge['from'] == values[:2] and hinge['to'] == values[2:], 'invalid hinge endpoints')
            normal = hinge['normal']
            require(isinstance(normal, list) and len(normal) == 2 and all(finite(x) for x in normal), 'invalid hinge normal')
            dx, dy = values[2] - values[0], values[3] - values[1]
            require(abs(math.hypot(*normal) - 1) < 1e-6 and abs(dx*normal[0] + dy*normal[1]) < 1e-6, 'invalid hinge normal geometry')
        raw_layer = (directory / file_name).read_bytes()
        require(len(raw_layer) == layer['bytes'], 'layer size mismatch')
        validate_elements(ET.fromstring(raw_layer), palette, silhouette=identity['role'] == 'silhouette')
        # Exact derivation catches stale masters and ghost hands in figure silhouettes.
        require(raw_layer == svg(members, f'{buddy_id} · {form_id} · {name}'), f'{buddy_id}/{file_name}: stale derived layer')
        digest.update(raw_layer)
        output[file_name] = raw_layer
    require(set(p.name for p in directory.iterdir()) == {*output, 'manifest.json'}, 'unexpected source bundle files')
    digest.update(json.dumps(layers, sort_keys=True).encode())
    require(digest.hexdigest()[:12] == manifest['version'], 'version hash mismatch')
    published_digest = hashlib.sha256(raw_manifest)
    for name in sorted(output):
        published_digest.update(name.encode())
        published_digest.update(output[name])
    published_manifest = {**manifest, 'version': published_digest.hexdigest()[:12]}
    output['manifest.json'] = (json.dumps(published_manifest, ensure_ascii=False, indent=2) + '\n').encode()
    total = sum(map(len, output.values()))
    require(total <= MAX_BUNDLE_BYTES, f'{buddy_id}: bundle exceeds 150 KB hard cap')
    require(total <= 40_000, f'{buddy_id}: bundle exceeds 40 KB budget')
    return published_manifest, output


def write_or_check(path: Path, content: bytes, check: bool) -> None:
    if check:
        require(path.is_file() and path.read_bytes() == content, f"stale published asset: {path.relative_to(ROOT)}")
        return
    if path.exists():
        require(path.read_bytes() == content, f"immutable asset changed: {path.relative_to(ROOT)}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    manifests = []
    for buddy_id in BUDDIES:
        directories = sorted((SOURCE / buddy_id).iterdir())
        require(any(item.name == "base" for item in directories), f"{buddy_id}: missing base form")
        for directory in directories:
            require(directory.is_dir() and bool(re.fullmatch(r"[a-z0-9-]+", directory.name)), f"{buddy_id}: invalid form directory")
            form_id = directory.name
            manifest, files = validated_bundle(buddy_id, form_id)
            target = PUBLIC / buddy_id / form_id / manifest["version"]
            for name, content in files.items():
                write_or_check(target / name, content, args.check)
                if (buddy_id, form_id) in FIXTURE_BUNDLES:
                    write_or_check(FIXTURE / buddy_id / form_id / manifest["version"] / name, content, args.check)
            manifests.append(manifest)
    index = (json.dumps({"bundles": manifests}, ensure_ascii=False, indent=2) + "\n").encode()
    if args.check:
        require(INDEX.is_file() and INDEX.read_bytes() == index, "stale buddy asset registry")
    else:
        INDEX.parent.mkdir(parents=True, exist_ok=True)
        INDEX.write_bytes(index)
    print(f"{'Checked' if args.check else 'Published'} {len(manifests)} buddy bundles")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, ET.ParseError) as error:
        print(f"Buddy bundle publication failed: {error}", file=sys.stderr)
        raise SystemExit(1) from error
