#!/usr/bin/env python3
"""Read-only, credential-free diagnostic for current public production contracts.

This is not a publication acceptance or recovery proof: it identifies the
specific independently failing verifier before any more write attempts.
Never emits response bodies, URLs with tokens or the verifier's stdout/stderr.
"""
from __future__ import annotations

import os
from pathlib import Path
import production_publisher as publisher

ROOT = Path(__file__).resolve().parents[1]



def diagnose_static_asset_failures() -> None:
    """Print only bounded, public URL paths and normalized failure classes.

    No HTTP bodies, response headers, redirect locations, query strings or
    exceptions are logged. The protected publisher's own acceptance remains
    unchanged; this diagnostic has no credentials and performs no writes.
    """
    from urllib.parse import urlparse
    import re
    import verify_live_static_assets as static

    urls, pages, demo = static.collect_public_assets()
    failures = []
    for url in urls:
        problem, cache = static.verify_asset(url, attempts=1, delay_seconds=0)
        reason = None
        if problem:
            status = re.fullmatch(r"expected HTTP 200, got ([0-9]{3})", problem)
            if status:
                reason = "http-" + status.group(1)
            elif problem.startswith("HTTP ") and " redirect -> " in problem:
                reason = "redirect"
            elif problem.startswith("content-type "):
                reason = "content-type-mismatch"
            elif problem.startswith("network error: "):
                reason = "network-error"
            else:
                reason = "other-http-check-failure"
        elif url in demo and not static.cache_control_revalidates(cache):
            reason = "demo-cache-policy"

        if reason:
            path = urlparse(url).path
            if not re.fullmatch(r"/[A-Za-z0-9_./%~-]{1,240}", path):
                path = "[redacted-path]"
            failures.append((path, reason))

    print(f"Static asset diagnostic: {len(urls)} public files from {pages} sitemap pages; "
          f"{len(failures)} failures. Read-only; not a deployment acceptance.", flush=True)
    for path, reason in failures[:30]:
        print(f"  asset: {path} | {reason}", flush=True)
    if len(failures) > 30:
        print(f"  ... {len(failures) - 30} additional failures omitted", flush=True)


def diagnose_current_installer() -> bool:
    """Check the exact public EXE independently of deployment provenance.

    Reuse the strict production verifier: Range only, HTTP 206, canonical URL,
    Content-Range, complete size and SHA-256. Report only normalized failures.
    This is a read-only observation, not an accepted deployment.
    """
    import re
    import verify_live_production as release

    try:
        version, exe_name, _, size, sha = release.expected_release()
        release.verify_installer(exe_name, size, sha)
    except release.VerifyError as exc:
        message = str(exc)
        status = re.fullmatch(r"HTTP ([0-9]{3}) for https://outpost\.com\.ua/downloads/OutPOSt-Setup-v[0-9]+\.[0-9]+\.[0-9]+\.exe", message)
        if status:
            reason = "http-" + status.group(1)
        elif "requires HTTP 206" in message:
            reason = "range-status-mismatch"
        elif "Content-Range mismatch" in message:
            reason = "content-range-mismatch"
        elif "size mismatch" in message:
            reason = "size-mismatch"
        elif "SHA-256 mismatch" in message:
            reason = "sha256-mismatch"
        elif "changed its canonical URL" in message:
            reason = "canonical-url-mismatch"
        else:
            reason = "other-verification-failure"
        print(f"Installer Range diagnostic: FAIL ({reason}); no deployment acceptance", flush=True)
        return False
    except Exception:
        print("Installer Range diagnostic: ERROR (execution aborted); no deployment acceptance", flush=True)
        return False
    print(f"Installer Range diagnostic: PASS v{version}, HTTP 206, {size} bytes, SHA-256 matches; no deployment acceptance", flush=True)
    return True


def main() -> int:
    # Bound diagnosis so a broken public endpoint does not hold a runner for
    # hours. Full protected publisher retains its stricter default retries.
    for name in publisher.LIVE_TUNING_ENV:
        if name.endswith('_ATTEMPTS'):
            os.environ[name] = '2'
        elif name.endswith('_DELAY_SECONDS'):
            os.environ[name] = '2'
        elif name.endswith('_WORKERS'):
            os.environ[name] = '2'
    installer_ok = diagnose_current_installer()
    failed = []
    for command in publisher.LIVE_COMMANDS:
        try:
            okay = publisher.run_live(ROOT, command)
        except Exception:
            print(f'Live verifier: ERROR — {command} (execution aborted)', flush=True)
            okay = False
        if not okay:
            failed.append(command)
            if command == 'verify_live_static_assets.py':
                try:
                    diagnose_static_asset_failures()
                except Exception:
                    print('Static asset diagnostic aborted without disclosing raw responses', flush=True)
    print(f'Diagnostic summary: {len(publisher.LIVE_COMMANDS) - len(failed)}/{len(publisher.LIVE_COMMANDS)} PASS; public GET only; no acceptance recorded', flush=True)
    return 1 if failed or not installer_ok else 0


if __name__ == '__main__':
    raise SystemExit(main())
