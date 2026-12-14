"""
Measure the frontend's *initial* JavaScript payload.

Why this exists
---------------
The CI bundle gate measured `dist/assets/index-*.js` and nothing else. That chunk was 30.2 KB
gzipped, so the gate passed with a ~7x margin while the browser actually had to download **231 KB
gzipped** before the app could render - because the entry chunk statically imported the 129.6 KB
`charts` (Recharts) chunk.

A bundle budget that measures one file is not a budget. This tool walks the real static import
graph from the entry and reports what a first-time visitor actually downloads.

It reads `dist/.vite/manifest.json`, so build with the manifest enabled:

    npx vite build --manifest
    python scripts/measure_frontend_payload.py

The manifest is used rather than parsing the chunks, because parsing minified import statements is
guesswork; the manifest is the bundler's own record of the graph.
"""

from __future__ import annotations

import gzip
import json
import sys
from pathlib import Path

DIST = Path(__file__).resolve().parents[1] / 'dist'
MANIFEST = DIST / '.vite' / 'manifest.json'


def gzipped_size(path: Path) -> int:
    with path.open('rb') as handle:
        return len(gzip.compress(handle.read()))


def main() -> int:
    if not MANIFEST.exists():
        print(f'no manifest at {MANIFEST}')
        print('build with:  npx vite build --manifest')
        return 2

    manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
    by_key = {k: v for k, v in manifest.items()}
    entry = next((v for v in manifest.values() if v.get('isEntry')), None)
    if entry is None:
        print('no entry chunk found in the manifest')
        return 2

    # Walk the static import graph. Dynamic imports are NOT included: those load on demand.
    initial: set[str] = set()
    stack = [entry]
    while stack:
        node = stack.pop()
        for imp in node.get('imports', []) or []:
            if imp in initial:
                continue
            initial.add(imp)
            target = by_key.get(imp)
            if target:
                stack.append(target)

    rows = []
    total = 0
    for key in sorted(initial):
        file = by_key[key].get('file')
        path = DIST / file
        if not path.exists():
            continue
        size = gzipped_size(path)
        total += size
        rows.append((file, path.stat().st_size, size))

    entry_file = entry.get('file')
    entry_path = DIST / entry_file
    entry_size = gzipped_size(entry_path)
    total += entry_size
    rows.append((entry_file, entry_path.stat().st_size, entry_size))

    print('=' * 84)
    print('INITIAL JAVASCRIPT PAYLOAD  (entry + its static imports)')
    print('=' * 84)
    print(f"{'file':<44}{'raw KB':>12}{'gzip KB':>12}")
    print('-' * 84)
    for file, raw, gz in sorted(rows, key=lambda r: -r[2]):
        print(f'{file:<44}{raw / 1024:>12.1f}{gz / 1024:>12.1f}')
    print('-' * 84)
    print(f"{'TOTAL INITIAL':<44}{sum(r[1] for r in rows) / 1024:>12.1f}{total / 1024:>12.1f}")

    # Everything else is deferred to a route.
    deferred = sum(
        gzipped_size(DIST / v['file'])
        for k, v in manifest.items()
        if v.get('file') and k not in initial and v is not entry
        and (DIST / v['file']).exists() and str(v['file']).endswith('.js')
    )
    print(f"{'Deferred (lazy route chunks)':<44}{'':>12}{deferred / 1024:>12.1f}")
    print()
    print('CI budget: the initial payload must stay under the agreed ceiling.')
    print('Recharts is deferred unless a route that draws a chart is opened.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
