#!/usr/bin/env python3
"""Fail closed on accidental public front-end payload bloat.

This is intentionally a coarse regression guard, not a Lighthouse score. It
checks sitemap HTML plus the first-party CSS/JS/images/fonts those pages load.
Download links (for example installers) are not initial page resources and are
therefore outside this budget.
"""

from __future__ import annotations

import re
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
SITEMAP = SITE / "sitemap.xml"

KIB = 1024
MAX_HTML = 256 * KIB
# Changelog preserves the complete append-only release history; it needs a distinct bounded ceiling.
MAX_CHANGELOG_HTML = 320 * KIB
MAX_CSS = 128 * KIB
MAX_JS = 128 * KIB
MAX_IMAGE = 512 * KIB
MAX_FONT = 256 * KIB
MAX_PAGE_PAYLOAD = 768 * KIB

CSS_EXTS = {".css"}
JS_EXTS = {".js", ".mjs"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".ico", ".avif"}
FONT_EXTS = {".woff", ".woff2", ".ttf", ".otf"}
CSS_URL_RE = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.IGNORECASE)
CSS_IMPORT_RE = re.compile(r"@import\s+(['\"])([^'\"]+)\1", re.IGNORECASE)
PUBLIC_ORIGIN = "https://outpost.com.ua"


class ResourceParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.resources: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = {k.lower(): (v or "") for k, v in attrs}
        tag = tag.lower()

        if tag == "script" and data.get("src"):
            self.resources.append(data["src"])
        elif tag == "img":
            if data.get("src"):
                self.resources.append(data["src"])
            self._add_srcset(data.get("srcset", ""))
        elif tag == "source":
            if data.get("src"):
                self.resources.append(data["src"])
            self._add_srcset(data.get("srcset", ""))
        elif tag == "video" and data.get("poster"):
            self.resources.append(data["poster"])
        elif tag == "link":
            rel = {part.lower() for part in data.get("rel", "").split()}
            as_value = data.get("as", "").lower()
            if data.get("href") and (rel & {"stylesheet", "icon", "apple-touch-icon", "apple-touch-icon-precomposed", "modulepreload"} or ("preload" in rel and as_value in {"style", "script", "image", "font"})):
                self.resources.append(data["href"])
            if "preload" in rel and as_value == "image":
                self._add_srcset(data.get("imagesrcset", ""))

    def _add_srcset(self, value: str) -> None:
        for item in value.split(","):
            candidate = item.strip().split()
            if candidate:
                self.resources.append(candidate[0])


def human(size: int) -> str:
    return f"{size / KIB:.1f} KiB"


def sitemap_paths() -> list[str]:
    root = ET.parse(SITEMAP).getroot()
    ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    paths: list[str] = []
    for loc in root.findall("sm:url/sm:loc", ns):
        text = (loc.text or "").strip()
        parsed = urlsplit(text)
        path = parsed.path or "/"
        paths.append(path)
    if not paths:
        raise RuntimeError("sitemap contains no URLs")
    if len(paths) != len(set(paths)):
        raise RuntimeError("sitemap contains duplicate paths")
    return paths


def html_file_for(path: str) -> Path:
    if path == "/":
        return SITE / "index.html"
    clean = path.strip("/")
    return SITE / f"{clean}.html"


def local_resource_path(raw: str, page_path: str, site_root: Path = SITE) -> Path | None:
    raw = raw.strip()
    if not raw or raw.startswith(("data:", "blob:", "mailto:", "tel:", "javascript:", "#")):
        return None

    resolved = urlsplit(urljoin(PUBLIC_ORIGIN + page_path, raw))
    if resolved.scheme != "https" or resolved.netloc.lower() != "outpost.com.ua":
        return None
    # Decode URL escapes once, discard query/fragment and normalize to one
    # physical asset so relative and absolute aliases cannot evade the budget.
    root = site_root.resolve()
    target = (root / unquote(resolved.path).lstrip("/")).resolve()
    if not target.is_relative_to(root):
        raise RuntimeError(f"resource escapes site root: {raw!r}")
    return target


def limit_for(path: Path) -> tuple[int | None, str]:
    suffix = path.suffix.lower()
    if suffix in CSS_EXTS:
        return MAX_CSS, "CSS"
    if suffix in JS_EXTS:
        return MAX_JS, "JS"
    if suffix in IMAGE_EXTS:
        return MAX_IMAGE, "image"
    if suffix in FONT_EXTS:
        return MAX_FONT, "font"
    return None, "resource"


def css_dependencies(css_path: Path, site_root: Path = SITE) -> list[Path]:
    text = css_path.read_text(encoding="utf-8")
    css_url = "/" + css_path.relative_to(site_root.resolve()).as_posix()
    # url() already covers @import url(...); explicitly include quoted imports.
    values = [raw for _, raw in CSS_URL_RE.findall(text)]
    values.extend(raw for _, raw in CSS_IMPORT_RE.findall(text))
    deps: list[Path] = []
    for raw in values:
        dep = local_resource_path(raw, css_url, site_root)
        if dep is not None:
            deps.append(dep)
    return deps


def resource_payload(
    html: str, page_path: str, errors: list[str],
    largest_by_kind: dict[str, tuple[int, Path]], site_root: Path = SITE,
) -> int:
    """Count unique static resources, recursively following local CSS."""
    root = site_root.resolve()
    parser = ResourceParser()
    parser.feed(html)
    resources: set[Path] = set()
    queue: list[Path] = []
    for raw in parser.resources:
        resource = local_resource_path(raw, page_path, root)
        if resource is not None:
            queue.append(resource)

    payload = 0
    while queue:
        resource = queue.pop()
        if resource in resources:
            continue
        resources.add(resource)
        if not resource.is_file():
            errors.append(f"{page_path}: missing local resource {resource.relative_to(root).as_posix()}")
            continue

        size = resource.stat().st_size
        payload += size
        limit, kind = limit_for(resource)
        if limit is not None and size > limit:
            errors.append(
                f"{page_path}: {kind} {resource.relative_to(root).as_posix()} is {human(size)}, exceeds {human(limit)}"
            )
        previous = largest_by_kind.get(kind)
        if previous is None or size > previous[0]:
            largest_by_kind[kind] = (size, resource)

        if resource.suffix.lower() == ".css":
            try:
                queue.extend(css_dependencies(resource, root))
            except UnicodeDecodeError:
                errors.append(f"{page_path}: CSS is not UTF-8: {resource.relative_to(root).as_posix()}")
    return payload


def check_regression_fixtures() -> None:
    # Exercise the real accounting loop with a cycle, aliases and an oversize
    # nested asset. No network, dependencies or production files are touched.
    with tempfile.TemporaryDirectory(prefix="outpost-budget-") as directory:
        root = Path(directory)
        assets = root / "assets"
        assets.mkdir()
        files = {
            "base.css": b'@import "nested.css";',
            "nested.css": b'@import url(base.css); .x{background:url("big.webp")}',
            "big.webp": b"x" * (MAX_IMAGE + 1),
            "entry.js": b"module",
            "picture one.webp": b"image",
            "mobile.webp": b"mobile",
        }
        for name, value in files.items():
            (assets / name).write_bytes(value)
        html = (
            '<link rel="stylesheet" href="https://outpost.com.ua/assets/base.css?v=1">'
            '<link rel="stylesheet" href="/assets/base.css#alias">'
            '<link rel="modulepreload" href="//outpost.com.ua/assets/entry.js">'
            '<img srcset="/assets/picture%20one.webp 1x">'
            '<link rel="preload" as="image" imagesrcset="/assets/mobile.webp 640w">'
            '<img src="/assets/mobile.webp">'
            '<a href="/missing.exe">Download</a>'
            '<img src="https://external.invalid/not-counted.webp">'
            '<img src="https://outpost.com.ua/assets/missing.webp">'
        )
        errors: list[str] = []
        largest: dict[str, tuple[int, Path]] = {}
        total = resource_payload(html, "/en/test", errors, largest, root)
        if total != sum(map(len, files.values())):
            raise RuntimeError(f"resource accounting fixture: wrong total {total}")
        if len(errors) != 2 or not any("missing local resource assets/missing.webp" in e for e in errors) or not any("big.webp" in e and "exceeds" in e for e in errors):
            raise RuntimeError(f"resource accounting fixture: unexpected errors {errors!r}")
        if largest.get("image") != (MAX_IMAGE + 1, assets / "big.webp"):
            raise RuntimeError("resource accounting fixture: wrong largest image")
        try:
            local_resource_path("/%2e%2e/private.png", "/", root)
        except RuntimeError:
            pass
        else:
            raise RuntimeError("resource accounting fixture: path escape accepted")
    print("PUBLIC ASSET BUDGET regression fixtures: PASS")


def main() -> int:
    errors: list[str] = []
    fixture = ResourceParser()
    fixture.feed('<link rel="apple-touch-icon" href="/apple-touch-icon.png">'
                 '<link rel="apple-touch-icon-precomposed" href="/legacy.png">'
                 '<link rel="icon" href="/favicon.png">'
                 '<link rel="stylesheet" href="/style.css">'
                 '<link rel="canonical" href="https://outpost.com.ua/">')
    if fixture.resources != ["/apple-touch-icon.png", "/legacy.png", "/favicon.png", "/style.css"]:
        raise RuntimeError("resource parser link relation contract failed")
    check_regression_fixtures()
    paths = sitemap_paths()
    largest_by_kind: dict[str, tuple[int, Path]] = {}
    worst_page = (0, "")

    for page_path in paths:
        html_path = html_file_for(page_path)
        if not html_path.is_file():
            errors.append(f"{page_path}: missing HTML file {html_path.relative_to(ROOT)}")
            continue

        html_size = html_path.stat().st_size
        html_limit = MAX_CHANGELOG_HTML if page_path == "/changelog" else MAX_HTML
        if html_size > html_limit:
            errors.append(f"{page_path}: HTML {human(html_size)} exceeds {human(html_limit)}")
        largest_by_kind["HTML"] = max(largest_by_kind.get("HTML", (0, html_path)), (html_size, html_path), key=lambda x: x[0])

        payload = html_size + resource_payload(
            html_path.read_text(encoding="utf-8"), page_path, errors, largest_by_kind,
        )
        if payload > MAX_PAGE_PAYLOAD:
            errors.append(
                f"{page_path}: first-party page payload {human(payload)} exceeds {human(MAX_PAGE_PAYLOAD)}"
            )
        if payload > worst_page[0]:
            worst_page = (payload, page_path)

    if errors:
        print("PUBLIC ASSET BUDGET: FAIL")
        for error in errors:
            print(f"- {error}")
        return 1

    print(
        f"PUBLIC ASSET BUDGET: PASS — {len(paths)} sitemap pages; "
        f"worst first-party payload {human(worst_page[0])} on {worst_page[1]}"
    )
    for kind in ("HTML", "CSS", "JS", "image", "font"):
        item = largest_by_kind.get(kind)
        if item:
            size, path = item
            print(f"- largest {kind}: {human(size)} — {path.relative_to(SITE)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
