"""Exercise the real publishing seam in an isolated tree; no writes to repository assets."""
import copy
import hashlib
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('publisher', 'scripts/buddies/publish-bundles.py')
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


def rejected(action, message):
    try:
        action()
    except (ValueError, KeyError, TypeError):
        return
    raise AssertionError(message)


with tempfile.TemporaryDirectory(prefix='contexta-buddy-publish-') as temporary:
    root = Path(temporary)
    shutil.copytree(publisher.SOURCE, root / 'source')
    shutil.copytree(publisher.MASTERS, root / 'masters')
    publisher.ROOT = root
    publisher.SOURCE = root / 'source'
    publisher.MASTERS = root / 'masters'
    publisher.PUBLIC = root / 'public'
    publisher.FIXTURE = root / 'fixture'
    publisher.INDEX = root / 'registry.json'
    advanced = publisher.SOURCE / 'timi' / 'test-reading'
    shutil.copytree(publisher.SOURCE / 'timi' / 'base', advanced)
    manifest_path = advanced / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['form'] = 'test-reading'
    digest = hashlib.sha256()
    for layer in manifest['layers']:
        path = advanced / layer['file']
        raw = path.read_bytes().replace(b'timi \xc2\xb7 base', b'timi \xc2\xb7 test-reading')
        path.write_bytes(raw)
        layer['bytes'] = len(raw)
        digest.update(raw)
    digest.update(json.dumps(manifest['layers'], sort_keys=True).encode())
    manifest['version'] = digest.hexdigest()[:12]
    manifest_path.write_text(json.dumps(manifest))
    master = publisher.MASTERS / 'timi' / 'base.svg'
    raw = master.read_text()
    (master.parent / 'test-reading.svg').write_text(raw.replace('data-form="base"', 'data-form="test-reading"'))
    meta = json.loads(master.with_suffix('.meta.json').read_text())
    meta['formId'] = 'test-reading'
    (master.parent / 'test-reading.meta.json').write_text(json.dumps(meta))
    sys.argv = ['publisher']
    publisher.main()
    sys.argv = ['publisher', '--check']
    publisher.main()
    manifests = json.loads(publisher.INDEX.read_text())['bundles']
    selected = next(item for item in manifests if item['form'] == 'test-reading')
    public_manifest = publisher.PUBLIC / 'timi' / 'test-reading' / selected['version'] / 'manifest.json'
    assert public_manifest.is_file()
    assert not (publisher.FIXTURE / 'timi' / 'test-reading').exists()
    public_manifest.write_text('tampered')
    rejected(lambda: publisher.write_or_check(public_manifest, b'changed', False), 'mutable published version accepted')
    rejected(lambda: publisher.write_or_check(public_manifest, b'changed', True), 'stale public file accepted')

    validate = lambda: publisher.validated_bundle('timi', 'base')
    for before, after in [
        ('data-style="editorial-paper-1"', 'data-style="other"'),
        ('#7c8a96', '#ff0000'),
        ('stroke-width="21"', 'stroke-width="20"'),
        ('data-range="6"', 'data-range="nan"'),
        ('data-hinge="322 448 448 322"', 'data-hinge="322 448 322 448"'),
        ('data-look="14 10"', 'data-look="14 inf"'),
        ('data-pivot="385 385"', ''),
        ('data-role="ear"', 'data-role="hand"'),
        ('<title>', '<filter>'),
        ('<title>', '<text>'),
        ('<title>', '<use>'),
        ('<title>', '<style>'),
        ('<title>', '<mask>'),
        ('<title>', '<clipPath>'),
        ('<title>', '<image>'),
        ('<title>', '<linearGradient>'),
        ('<title>', '<title class="bad">'),
        ('data-corner="bottom-right"', 'data-corner="left"'),
        ('opacity="0.8"', 'opacity="0.7"'),
    ]:
        assert before in raw
        # For forbidden nodes replace matching closing tags too so XML stays well-formed.
        mutated = raw.replace(before, after)
        if before == '<title>' and after != '<title class="bad">':
            mutated = mutated.replace('</title>', after.replace('<', '</'))
        master.write_text(mutated)
        rejected(validate, f'Invalid master accepted: {after}')
    master.write_text(raw)
    master_meta = master.with_suffix('.meta.json')
    original_meta = master_meta.read_text()
    invalid_meta = json.loads(original_meta)
    invalid_meta['palette']['exclusive'].append('#887766')
    master_meta.write_text(json.dumps(invalid_meta))
    rejected(validate, 'Accent budget accepted')
    master_meta.write_text(original_meta)
    base_manifest = publisher.SOURCE / 'timi/base/manifest.json'
    original_manifest = base_manifest.read_bytes()
    for mutate in [
        lambda m: m.update(form='mismatched'),
        lambda m: m.update(rigVersion=1),
        lambda m: m['entrance']['poses']['hidden'].update(x=float('nan')),
        lambda m: m['entrance']['poses'].pop('rest'),
        lambda m: m['entrance']['poses'].update(settle=m['entrance']['poses']['rest'].copy()),
        lambda m: m['layers'][1]['pivot'].update(x=0),
    ]:
        m = json.loads(original_manifest)
        mutate(m)
        base_manifest.write_text(json.dumps(m))
        rejected(validate, 'Invalid bundle manifest accepted')
    base_manifest.write_bytes(original_manifest)
    figure = publisher.SOURCE / 'timi/base/silhouette-rim-figure.svg'
    figure_raw = figure.read_bytes()
    m = json.loads(original_manifest)
    figure.write_bytes(figure_raw.replace(b'</svg>', b'<ellipse cx="286.6" cy="968" rx="89.6" ry="67.2" fill="#ece4d7" /></svg>'))
    for layer in m['layers']:
        if layer['file'] == figure.name:
            layer['bytes'] = figure.stat().st_size
    digest = hashlib.sha256()
    for layer in m['layers']:
        digest.update((figure.parent / layer['file']).read_bytes())
    digest.update(json.dumps(m['layers'], sort_keys=True).encode())
    m['version'] = digest.hexdigest()[:12]
    base_manifest.write_text(json.dumps(m))
    rejected(validate, 'Ghost hand silhouette accepted')
    base_manifest.write_bytes(original_manifest)
    figure.write_bytes(figure_raw)
    # The expanded look envelope must be covered even when the static pupil fits.
    shades = publisher.MASTERS / 'dalmatian/street-cool.svg'
    shades_raw = shades.read_text()
    shades.write_text(shades_raw.replace('data-look="14 10"', 'data-look="14 80"'))
    rejected(lambda: publisher.validated_bundle('dalmatian', 'street-cool'), 'Exposed look envelope accepted')
    shades.write_text(shades_raw)
    # Budget is checked on the actual serialized public bundle, not an estimated count.
    oversized = json.loads(original_manifest)
    oversized['padding'] = 'x' * 40_000
    base_manifest.write_text(json.dumps(oversized))
    rejected(validate, '40 KB budget exceeded without rejection')
    base_manifest.write_bytes(original_manifest)
    print('Rejected all invalid master and bundle mutations')
