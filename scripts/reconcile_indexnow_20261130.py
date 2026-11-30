#!/usr/bin/env python3
"""Read-only reconciliation of the 30 November skipped IndexNow recovery.

This planner deliberately cannot POST. It compares the actual historical Git
range, accepts only canonical URL receipts in a complete HTTP 200/202 block,
and intersects the remaining set with the current exact sitemap. A later
reviewed execution must independently verify live production and current main.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import submit_indexnow as indexnow

OLD_ACCEPTED = "cbb2fcb77ba07e5d32a5499ab2b36f782092db94"
RECOVERED_SOURCE = "50d208398d248c24e2f25330fbc7257cf69b4c11"
EXPECTED_HISTORICAL = {indexnow.ORIGIN + p for p in (
    "/en", "/en/download", "/en/features", "/en/interface", "/en/inventory",
    "/en/license", "/en/lite", "/en/offline", "/en/purchasing", "/en/support",
)}
# GitHub job log timestamps are optional in fixtures.
STAMP = re.compile(r"^\d{4}-\d\d-\d\dT\S+\s+")


def accepted_receipts(log: str) -> set[str]:
    """Do not treat a green job, SKIP, dry-run or truncated receipt as acceptance."""
    lines = [STAMP.sub("", line).strip() for line in log.splitlines()]
    accepted = set()
    for i, line in enumerate(lines):
        if line not in ("OutPOSt IndexNow: ACCEPTED HTTP 200",
                        "OutPOSt IndexNow: ACCEPTED HTTP 202"):
            continue
        if i + 1 >= len(lines):
            continue
        count = re.fullmatch(r"submitted public URLs: ([1-9][0-9]{0,4})", lines[i + 1])
        if count is None:
            continue
        n = int(count.group(1))
        if n > 10_000 or i + 2 + n >= len(lines):
            continue
        block = lines[i + 2:i + 2 + n]
        if lines[i + 2 + n] != "HTTP acceptance confirms receipt, not crawl or indexing":
            continue
        if any(not x.startswith("- ") for x in block):
            continue
        urls = [x[2:] for x in block]
        if len(set(urls)) != n:
            continue
        try:
            for url in urls:
                indexnow.source_path_for_url(url)
        except indexnow.IndexNowError:
            continue
        accepted.update(urls)
    return accepted


def reconcile(historical: set[str], receipts: set[str], canonical: set[str]) -> dict:
    if historical != EXPECTED_HISTORICAL:
        raise indexnow.IndexNowError("historical source range differs from reviewed ten URLs")
    return {
        "historical": sorted(historical),
        "accepted": sorted(historical & receipts),
        "remaining": sorted((historical - receipts) & canonical),
        "no_longer_canonical": sorted((historical - receipts) - canonical),
        "dry_run": True,
        "network_submission": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--head", required=True, help="exact reviewed current main commit")
    parser.add_argument("--receipt-log", action="append", required=True, type=Path,
                        help="actual successful submit-after-production job log; repeat for every later receipt")
    args = parser.parse_args()
    if not indexnow.SHA_RE.fullmatch(args.head):
        raise indexnow.IndexNowError("expected exact SHA")
    historical = set(indexnow.changed_public_urls(OLD_ACCEPTED, RECOVERED_SOURCE))
    canonical = set(indexnow.parse_sitemap(indexnow.git_text(args.head, "site/sitemap.xml")).values())
    receipts = set()
    for path in args.receipt_log:
        receipts.update(accepted_receipts(path.read_text(encoding="utf-8")))
    print(json.dumps({"head": args.head, **reconcile(historical, receipts, canonical)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
