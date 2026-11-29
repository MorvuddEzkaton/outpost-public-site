#!/usr/bin/env python3
"""Read-only experiment: can existing lossy WebP screenshots be made smaller
without changing decoded RGBA pixels, dimensions or image metadata?

This is not a quality-reduction or resize pass. No repository file is written.
A candidate is counted only if a full decode of its encoded bytes matches.
"""
from __future__ import annotations

import hashlib
import io
import json
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
PAGE = SITE / "oblik-tovariv-u-magazyni.html"


class Screenshots(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.paths: set[Path] = set()

    def handle_starttag(self, tag, attrs):
        if tag != "img":
            return
        raw = dict(attrs).get("src", "")
        path = urlsplit(raw)
        if path.scheme or path.netloc or not path.path.startswith("/assets/screenshots/"):
            return
        target = (SITE / unquote(path.path).lstrip("/")).resolve()
        if not target.is_relative_to(SITE.resolve()):
            raise RuntimeError("screenshot path escapes site")
        if target.suffix.lower() == ".webp":
            self.paths.add(target)


def pixels(image: Image.Image) -> bytes:
    return image.convert("RGBA").tobytes()


def evaluate(raw: bytes) -> dict:
    with Image.open(io.BytesIO(raw)) as original:
        original.load()
        if original.format != "WEBP" or getattr(original, "n_frames", 1) != 1:
            raise RuntimeError("expected static WebP")
        size = original.size
        expected = pixels(original)
        metadata = {k: original.info[k] for k in ("icc_profile", "exif", "xmp") if k in original.info}
        # Try lossless encodes of decoded source pixels; never use lossy
        # transcoding or compare only a hash of the compressed payload.
        results = []
        for method in (0, 4):
            buf = io.BytesIO()
            original.convert("RGBA").save(buf, format="WEBP", lossless=True, method=method, quality=100, exact=True, **metadata)
            encoded = buf.getvalue()
            with Image.open(io.BytesIO(encoded)) as candidate:
                candidate.load()
                same = (
                    candidate.size == size and pixels(candidate) == expected
                    and all(candidate.info.get(k) == original.info.get(k) for k in ("icc_profile", "exif", "xmp"))
                )
            if not same:
                raise RuntimeError("lossless encoder returned a non-equivalent candidate")
            results.append({"method": method, "bytes": len(encoded), "pixel_equal": same})
        best = min(results, key=lambda x: x["bytes"])
        return {
            "source_bytes": len(raw), "width": size[0], "height": size[1],
            "pixel_sha256": hashlib.sha256(expected).hexdigest(), "encodes": results,
            "best_bytes": best["bytes"], "best_method": best["method"],
            "recoverable_bytes": max(0, len(raw) - best["bytes"]),
        }


def main() -> None:
    parser = Screenshots()
    parser.feed(PAGE.read_text(encoding="utf-8"))
    if len(parser.paths) != 19:
        raise RuntimeError(f"inventory screenshot coverage changed: {len(parser.paths)}")
    rows = []
    for target in sorted(parser.paths):
        row = {"path": target.relative_to(SITE).as_posix(), **evaluate(target.read_bytes())}
        rows.append(row)
        print("INVENTORY_WEBP_LOSSLESS " + json.dumps(row, sort_keys=True), flush=True)
    print("INVENTORY_WEBP_SUMMARY " + json.dumps({
        "images": len(rows), "source_bytes": sum(r["source_bytes"] for r in rows),
        "best_candidate_bytes": sum(r["best_bytes"] for r in rows),
        "recoverable_bytes": sum(r["recoverable_bytes"] for r in rows),
        "smaller_images": sum(r["recoverable_bytes"] > 0 for r in rows),
        "mode": "read_only_no_assets_changed",
    }, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
