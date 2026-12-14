"""
A static accessibility scan over the JSX (Gate H).

What this is, and what it is not
--------------------------------
This is a **heuristic static scan**, not a browser audit. It looks for the accessibility problems
that can be seen in source and that account for most real-world violations:

  * an `<img>` with no `alt` attribute (a screen reader announces nothing useful),
  * a form control with no accessible name (no `<label htmlFor>`, no `aria-label`),
  * a click handler on a non-interactive element (`<div onClick>`) that is not reachable by
    keyboard — no `role`, no `tabIndex`, no key handler,
  * a `<button>` with no text and no `aria-label`,
  * an `<a>` with no `href`.

It does **not** check colour contrast, focus order, ARIA correctness, or anything requiring a
rendered DOM. Those need a real audit (axe + a browser), which is recorded as not-done rather than
implied. Treat findings as leads to inspect, not as a verdict.

Usage:
    python scripts/a11y_scan.py            # summary
    python scripts/a11y_scan.py --verbose  # every finding with its line
"""

from __future__ import annotations

import re
import sys
from collections import Counter
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / 'src'

# A JSX opening tag, e.g. `<img ...>` or `<div ... >`
_TAG = re.compile(r'<([a-zA-Z][\w.]*)((?:\s+[^<>{}]|\{[^{}]*\})*?)/?>', re.S)
_IMG = re.compile(r'<img\b([^>]*)>', re.S | re.I)
_CONTROL = re.compile(r'<(input|select|textarea)\b([^>]*)>', re.S | re.I)
_BUTTON = re.compile(r'<button\b([^>]*)>(.*?)</button>', re.S | re.I)
_CLICKABLE = re.compile(r'<(div|span|li|td|tr)\b([^>]*\bonClick\b[^>]*)>', re.S | re.I)
_ANCHOR = re.compile(r'<a\b([^>]*)>', re.S | re.I)


def _has_attr(attrs: str, name: str) -> bool:
    return re.search(rf'\b{re.escape(name)}\b\s*=', attrs) is not None


def scan_file(path: Path) -> list[tuple[int, str, str]]:
    """(line, code, message) findings for one file."""
    text = path.read_text(encoding='utf-8', errors='replace')
    findings: list[tuple[int, str, str]] = []

    def line_of(index: int) -> int:
        return text.count('\n', 0, index) + 1

    for m in _IMG.finditer(text):
        attrs = m.group(1)
        if not _has_attr(attrs, 'alt'):
            findings.append((line_of(m.start()), 'img-no-alt',
                             '<img> without alt — a screen reader announces nothing useful'))
        elif re.search(r'alt\s*=\s*["\']\s*["\']', attrs) and not _has_attr(attrs, 'aria-hidden'):
            findings.append((line_of(m.start()), 'img-empty-alt',
                             '<img alt=""> is correct ONLY for decorative images; add aria-hidden'))

    for m in _CONTROL.finditer(text):
        kind, attrs = m.group(1).lower(), m.group(2)
        if _has_attr(attrs, 'aria-label') or _has_attr(attrs, 'aria-labelledby'):
            continue
        if _has_attr(attrs, 'id'):
            ident = re.search(r'\bid\s*=\s*["\']([^"\']+)["\']', attrs)
            if ident and re.search(rf'htmlFor\s*=\s*["\']{re.escape(ident.group(1))}["\']', text):
                continue
            # An input with an `id` is usually labelled by a WRAPPER component (e.g.
            # `<Field label="Goal name"><TextInput id=.../></Field>`), whose label lives in another
            # file. That cannot be judged statically, so it is reported as REVIEW rather than as a
            # violation - over-reporting is how a scan gets ignored.
            findings.append((line_of(m.start()), f'{kind}-label-unproven',
                             f'<{kind} id=...> has no matching htmlFor in THIS file — likely a '
                             f'wrapper-provided label; verify the caller sets one'))
        else:
            findings.append((line_of(m.start()), f'{kind}-no-label',
                             f'<{kind}> has no accessible name at all (no id, aria-label or htmlFor)'))

    for m in _BUTTON.finditer(text):
        attrs, inner = m.group(1), m.group(2)
        if _has_attr(attrs, 'aria-label') or _has_attr(attrs, 'title'):
            continue
        # A JSX expression child means the accessible name is dynamic and cannot be judged
        # statically. `<Button>{expanded ? 'Hide' : 'Show'}</Button>` has a perfectly good name;
        # flagging it would be noise, and noise is how a scan gets ignored. Only a button whose
        # content is *statically empty* is a real finding.
        if re.search(r'\{', inner):
            continue
        stripped = re.sub(r'<[^>]+>', '', inner).strip()
        if not stripped and 'aria-hidden' not in attrs:
            findings.append((line_of(m.start()), 'button-no-name',
                             '<button> has no text, no aria-label and no title'))

    for m in _CLICKABLE.finditer(text):
        tag, attrs = m.group(1).lower(), m.group(2)
        if _has_attr(attrs, 'role') or _has_attr(attrs, 'tabIndex') or _has_attr(attrs, 'onKeyDown'):
            continue
        # If the element CONTAINS an accessible control, the click handler is a mouse convenience on
        # top of a keyboard-reachable action (a table row whose first cell holds an
        # `aria-expanded` button, or a modal backdrop while a document-level Escape handler exists).
        # Those are not failures, so they are reported as REVIEW instead of as violations.
        window = text[m.end():m.end() + 3000]
        # `<Link>`/`<NavLink>` render an `<a href>` and are keyboard-reachable, so they count as
        # accessible controls just as a raw anchor does. Missing this made the scan report rows that
        # had just been fixed.
        has_control = re.search(
            r'<(button|input|select|textarea|Link|NavLink)\b|<a\s[^>]*href\b', window, re.I)
        if has_control:
            findings.append((line_of(m.start()), 'clickable-div-with-control',
                             f'<{tag} onClick> has an accessible control inside — the click is a '
                             f'mouse shortcut; verify the inner control covers the same action'))
        else:
            findings.append((line_of(m.start()), 'clickable-div',
                             f'<{tag} onClick> is unreachable by keyboard (no role/tabIndex/onKeyDown '
                             f'and no inner control)'))

    for m in _ANCHOR.finditer(text):
        attrs = m.group(1)
        if not _has_attr(attrs, 'href'):
            findings.append((line_of(m.start()), 'anchor-no-href',
                             '<a> without href is not focusable — use a <button> for actions'))

    return findings


def main() -> int:
    verbose = '--verbose' in sys.argv
    files = sorted(SRC.rglob('*.jsx')) + sorted(SRC.rglob('*.js'))
    files = [f for f in files if 'test' not in f.name and '.test.' not in f.name]

    all_findings: list[tuple[Path, int, str, str]] = []
    for path in files:
        for line, code, message in scan_file(path):
            all_findings.append((path, line, code, message))

    print('=' * 92)
    print('STATIC ACCESSIBILITY SCAN  (heuristic - source-level only)')
    print('=' * 92)
    print(f'files scanned: {len(files)}   findings: {len(all_findings)}')
    print()

    counts = Counter(code for _, _, code, _ in all_findings)
    review_suffixes = ('label-unproven', 'clickable-div-with-control')
    definite = {c: n for c, n in counts.items() if not c.endswith(review_suffixes)}
    review = {c: n for c, n in counts.items() if c.endswith(review_suffixes)}

    if not counts:
        print('No source-level accessibility problems found.')
    print('DEFINITE (actionable without further context):')
    for code, n in sorted(definite.items(), key=lambda kv: -kv[1]):
        print(f'  {n:>4}  {code}')
    if not definite:
        print('       none')
    print()
    print('REVIEW (cannot be judged statically - e.g. a label supplied by a wrapper component):')
    for code, n in sorted(review.items(), key=lambda kv: -kv[1]):
        print(f'  {n:>4}  {code}')
    if not review:
        print('       none')

    if verbose:
        print()
        for path, line, code, message in all_findings:
            rel = path.relative_to(SRC.parent)
            print(f'{rel}:{line}: [{code}] {message}')
    else:
        print()
        print('Run with --verbose for every finding with its line.')

    print()
    print('NOT covered (needs a browser audit): colour contrast, focus order, ARIA correctness,')
    print('keyboard traps, screen-reader output. This is a lead generator, not a verdict.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
