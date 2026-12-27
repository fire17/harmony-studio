"""Materialize the browser ranges of the two versioned release assets on Pages."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import re

source = Path(__file__).resolve().parent.parent
packs = Path(sys.argv[1])
output = Path(sys.argv[2])
manifest = json.loads((source / 'delivery.js').read_text().split('=', 1)[1].strip().rstrip(';'))
for file, (size, sha) in manifest['files'].items():
    if file not in {'Harmony-kim.hmodel', 'Harmony-sw.hmodel'}:
        raise ValueError(file)
    h = hashlib.sha256()
    with (packs/file).open('rb') as src:
        for chunk in iter(lambda:src.read(1<<20), b''):
            h.update(chunk)
        if src.tell()!=size or h.hexdigest()!=sha:
            raise ValueError('Incomplete release asset '+file)
output.mkdir(exist_ok=True)
for p in source.iterdir():
    if p.is_file() and p.suffix in ('.css','.js','.html','.webmanifest','.svg','.png'):
        shutil.copyfile(p,output/p.name)
for folder in ('licenses','engine','session','preview'):
    shutil.copytree(source/folder,output/folder)
(output/'models').mkdir()
for name, (host, file, start, size, sha) in manifest['parts'].items():
    if not re.fullmatch(r'(kim|sw)-[0-9]+\.hmc',name) or file not in manifest['files']:
        raise ValueError(name)
    if host=='raw':
        continue
    with (packs/file).open('rb') as src:
        src.seek(start)
        data=src.read(size)
    if hashlib.sha256(data).hexdigest()!=sha:
        raise ValueError('Bad block '+name)
    (output/'models'/name).write_bytes(data)
size=sum(f.stat().st_size for f in output.rglob('*') if f.is_file())
print('Pages payload',size,'bytes')
if size>=1_000_000_000:
    raise ValueError('Pages site too large')
