#!/usr/bin/env python3
"""Structural check across the language versions of the site.

This site has no build step. Translations are kept in sync by editing every
language in the same pass, which works but has one failure mode: a pass that
forgets a language leaves no trace. This script is that missing trace. It does
not read the translations — it cannot tell you a sentence is wrong — it tells
you a language is missing, stale in shape, or wired up incorrectly.

Run from the repository root:

    python3 scripts/check-i18n.py

Exit status is 0 when everything lines up, 1 otherwise.
"""

import html
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from langs import LANGS, PAGES, page_url  # noqa: E402
from langs import PARTIAL_PAGES, page_languages  # noqa: E402
from langs import PERSON_ID, PERSON_LANGS, person_node, profiles  # noqa: E402


def attr(tag: str, name: str):
    m = re.search(rf'{name}\s*=\s*"([^"]*)"', tag)
    return html.unescape(m.group(1)) if m else None


def author_nodes(src: str) -> list:
    """The author's own Person nodes in a page's JSON-LD, as parsed data.

    Found by @id, at the top level or in a @graph. An author nested inside a
    work, and the co-authors some academic works list, are deliberately not
    matched: the first is the shape wire-person.py exists to remove, and the
    second is somebody else.
    """
    found = []
    for block in re.findall(r'<script type="application/ld\+json">(.*?)</script>', src, re.S):
        doc = json.loads(block)
        for node in doc["@graph"] if "@graph" in doc else [doc]:
            if node.get("@type") == "Person" and node.get("@id") == PERSON_ID:
                found.append({k: v for k, v in node.items() if k != "@context"})
    return found


def check(langs=None) -> list:
    langs = langs or LANGS
    root = Path(__file__).resolve().parent.parent
    problems = []

    def bad(where, msg):
        problems.append(f"{where}: {msg}")

    for page in [*PAGES, *PARTIAL_PAGES]:
        available = page_languages(page, langs)
        if not available:
            continue
        expected_alts = {code: page_url(d, page) for code, d, _, _ in available}
        default_dir = available[0][1] if page in PARTIAL_PAGES else ""
        expected_alts["x-default"] = page_url(default_dir, page)

        # Japanese is the default source (owner instruction, 2026-10-06).
        # A completed Japanese write-up can precede its other translations.
        reference_h2 = None
        reference_code = None
        japanese_dir = next((d for code, d, _, _ in langs if code == "ja"), None)
        if japanese_dir is not None:
            japanese_path = root / japanese_dir / page / "index.html"
            if japanese_path.exists():
                japanese_src = japanese_path.read_text(encoding="utf-8")
                if '"creativeWorkStatus"' not in japanese_src:
                    reference_h2 = len(re.findall(r"<h2\b", japanese_src))
                    reference_code = "ja"

        for code, d, endonym, direction in available:
            path = root / d / page / "index.html"
            where = str(path.relative_to(root))

            if not path.exists():
                bad(where, "missing")
                continue

            src = path.read_text(encoding="utf-8")

            m = re.search(r"<html\b[^>]*>", src)
            if not m:
                bad(where, "no <html> tag")
                continue
            if attr(m.group(0), "lang") != code:
                bad(where, f'<html lang> is {attr(m.group(0), "lang")!r}, expected {code!r}')
            if attr(m.group(0), "dir") != direction:
                bad(where, f'<html dir> is {attr(m.group(0), "dir")!r}, expected {direction!r}')

            want = page_url(d, page)
            canon = next(
                (attr(t, "href") for t in re.findall(r"<link\b[^>]*>", src)
                 if attr(t, "rel") == "canonical"), None)
            if canon != want:
                bad(where, f"canonical is {canon!r}, expected {want!r}")

            og_url = next(
                (attr(t, "content") for t in re.findall(r"<meta\b[^>]*>", src)
                 if attr(t, "property") == "og:url"), None)
            if og_url != want:
                bad(where, f"og:url is {og_url!r}, expected {want!r}")

            og_locale = next(
                (attr(t, "content") for t in re.findall(r"<meta\b[^>]*>", src)
                 if attr(t, "property") == "og:locale"), None)
            if not og_locale:
                bad(where, "og:locale missing")

            # The alternates must be complete and identical on every version;
            # one missing link silently voids the whole cluster.
            alts = {}
            for tag in re.findall(r"<link\b[^>]*>", src):
                if attr(tag, "rel") == "alternate" and attr(tag, "hreflang"):
                    alts[attr(tag, "hreflang")] = attr(tag, "href")
            for k, v in expected_alts.items():
                if k not in alts:
                    bad(where, f"hreflang {k} missing")
                elif alts[k] != v:
                    bad(where, f"hreflang {k} points at {alts[k]!r}, expected {v!r}")
            for k in alts.keys() - expected_alts.keys():
                bad(where, f"hreflang {k} is not a language of this site")

            # Switcher: every language present, the current one not a link.
            for c2, _, endo2, _ in available:
                if c2 == code:
                    continue
                if f'lang="{c2}" hreflang="{c2}"' not in src:
                    bad(where, f"language switcher has no entry for {c2}")
            if f'lang="{code}" translate="no" aria-current' not in src:
                bad(where, "language switcher does not mark the current language")

            # The author, for the languages wire-person.py has taken over: the
            # one Person node must be the one langs.py describes, and the home
            # page's profile links must be the same list, in the same order.
            if code in PERSON_LANGS:
                nodes = author_nodes(src)
                if len(nodes) != 1:
                    bad(where, f"{len(nodes)} author Person nodes, expected 1 "
                               "— run scripts/wire-person.py")
                elif nodes[0] != person_node(code):
                    bad(where, "author Person node differs from langs.py "
                               "— run scripts/wire-person.py")
                if page == "":
                    shown = [attr(t, "href") for t in re.findall(r"<a\b[^>]*>", src)
                             if attr(t, "rel") == "me"]
                    if shown != [url for _, url in profiles(code)]:
                        bad(where, "profile links differ from profiles() in langs.py "
                                   "— run scripts/wire-person.py")

            # Scaffolds declare creativeWorkStatus; compare completed versions
            # only. Fall back to the first completed language if Japanese is
            # still a draft or is not included in this check.
            if '"creativeWorkStatus"' in src:
                continue
            h2 = len(re.findall(r"<h2\b", src))
            if reference_h2 is None:
                reference_h2 = h2
                reference_code = code
            elif reference_h2 is not None and h2 != reference_h2:
                bad(where, f"{h2} <h2> headings, {reference_code} source has {reference_h2} "
                           "— a section is missing or extra")

    return problems


if __name__ == "__main__":
    found = check()
    if found:
        print(f"{len(found)} problem(s):\n")
        for p in found:
            print("  " + p)
        sys.exit(1)
    print(f"OK — {len(LANGS)} languages x {len(PAGES)} pages and {len(PARTIAL_PAGES)} partial-language page(s) line up")
