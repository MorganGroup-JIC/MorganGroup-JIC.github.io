#!/usr/bin/env python3
"""
Small, sharp copies of the photos the home page shows in circles.

The page shows the group leader's photo 124 px across and each person's photo 96 px across.
Browsers shrink a large photo to that size with a quick filter, which leaves fine detail
speckled ("grainy") on ordinary monitors; Retina screens hide it. So before Jekyll builds the
site, this script makes a square copy of each photo at 1x, 2x and 3x the size it is shown at,
shrunk with a high-quality (Lanczos) filter, and lists them in _data/thumbs.json. The page
offers them with `srcset`, so each screen downloads the size it needs. Uploaded originals are
never changed, and any upload size works.

The copies are cropped to a square from the centre, as the page's circles show the photo,
turned upright if the camera recorded a rotation, keep the photo's colour profile, and drop
other metadata (camera details, location).

Run it from the repository root before building; the GitHub Actions workflow does this on
every build:
    python scripts/make_thumbnails.py
It needs Pillow and PyYAML. Photos given as web addresses, missing files and unreadable files
are skipped with a warning, and the page shows those photos as they are.
"""
import hashlib
import json
import sys
from pathlib import Path
from urllib.parse import unquote

import yaml
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'thumbs'                  # published at /thumbs/
MAP_FILE = ROOT / '_data' / 'thumbs.json'  # read by index.html as site.data.thumbs


def leader_photos(data):
    leader = (data or {}).get('leader') or {}
    return [leader.get('photo')]


def people_photos(data):
    return [p.get('photo') for p in (data or []) if isinstance(p, dict)]


# Data file, how to find its photos, and the size the page shows them at (CSS pixels)
SOURCES = [
    ('_data/home.yml', leader_photos, 124),
    ('_data/people.yml', people_photos, 96),
]


def warn(msg):
    print(f'warning: {msg}', file=sys.stderr)


def local_file(value):
    """The file a photo value points to inside the repository, or None for a web address."""
    if value.startswith(('http://', 'https://', '//', 'data:')):
        return None
    path = (ROOT / unquote(value.split('?')[0].split('#')[0]).lstrip('/')).resolve()
    return path if path.is_relative_to(ROOT) else None


def save(img, path, icc):
    if img.mode in ('RGBA', 'LA'):
        img.save(path, 'PNG', optimize=True, icc_profile=icc)
    else:
        img.convert('RGB').save(path, 'JPEG', quality=86, optimize=True, progressive=True, icc_profile=icc)


def main():
    OUT_DIR.mkdir(exist_ok=True)
    thumbs, made = {}, 0
    for data_file, find, css_px in SOURCES:
        src = ROOT / data_file
        if not src.exists():
            continue
        try:
            data = yaml.safe_load(src.read_text(encoding='utf-8'))
        except yaml.YAMLError as e:
            warn(f'{data_file}: could not read it ({e})')
            continue
        for value in find(data):
            if not isinstance(value, str) or not value.strip() or value.strip() in thumbs:
                continue
            value = value.strip()
            path = local_file(value)
            if path is None:
                warn(f'{value}: a web address, so it is shown as it is')
                continue
            if not path.is_file():
                warn(f'{value}: no such file in the repository')
                continue
            try:
                with Image.open(path) as im:
                    im.load()
                    icc = im.info.get('icc_profile')
                    im = ImageOps.exif_transpose(im)
                    has_alpha = im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info)
                    im = im.convert('RGBA' if has_alpha else 'RGB')
            except Exception as e:  # not an image Pillow can read
                warn(f'{value}: could not open it as an image ({e})')
                continue

            # Name the copies after the file's contents, so a replaced photo never shows a stale copy
            key = hashlib.sha1(path.read_bytes()).hexdigest()[:12]
            ext = 'png' if has_alpha else 'jpg'
            side = min(im.size)
            entry = {}
            for density in (1, 2, 3):
                px = min(css_px * density, side)  # never enlarge a small photo
                name = f'{key}-{px}.{ext}'
                out = OUT_DIR / name
                if not out.exists():
                    save(ImageOps.fit(im, (px, px), Image.LANCZOS, centering=(0.5, 0.5)), out, icc)
                    made += 1
                entry[f'{density}x'] = f'/thumbs/{name}'
            thumbs[value] = entry

    MAP_FILE.write_text(json.dumps(thumbs, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    print(f'{len(thumbs)} photo(s), {made} new cop{"y" if made == 1 else "ies"} in {OUT_DIR.relative_to(ROOT)}/')


if __name__ == '__main__':
    main()
