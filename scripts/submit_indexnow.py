#!/usr/bin/env python3
"""Submit changed public OutPOSt URLs to IndexNow after a verified production deploy."""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
ORIGIN = "https://outpost.com.ua"
HOST = "outpost.com.ua"
KEY = "0e9134a8bef16d4343aa1a75d8be5ecd"
KEY_RELATIVE_PATH = f"site/{KEY}.txt"
KEY_URL = f"{ORIGIN}/{KEY}.txt"
ENDPOINT = "https://api.indexnow.org/indexnow"
USER_AGENT = "OutPOSt-IndexNow/1.0"


class IndexNowError(RuntimeError):
    pass


REPOSITORY = "MorvuddEzkaton/outpost-public-site"
SHA_RE = re.compile(r"[0-9a-f]{40}")
INDEXNOW_PATH = ".github/workflows/indexnow.yml"
VERIFY_PATH = ".github/workflows/live-production-verify.yml"


def select_notification_base(runs: list[dict], parents: list[str], current_sha: str,
                             job_success, current_run_id: int | None = None) -> str:
    """Choose nearest first-parent with an actual successful submit job.

    A successful or skipped workflow alone is not a notification checkpoint.
    Never use a newer or unrelated commit. A prior completed run for the same
    SHA is a valid no-op checkpoint when the active run ID is known.
    """
    if not SHA_RE.fullmatch(current_sha) or not parents or parents[0] != current_sha:
        raise IndexNowError("invalid current source or first-parent history")
    candidates = {}
    for run in runs:
        sha = run.get("head_sha")
        run_id = run.get("id")
        if (run.get("path") == INDEXNOW_PATH and run.get("event") == "workflow_run"
                and run.get("head_branch") == "main" and run.get("status") == "completed"
                and run.get("conclusion") == "success" and isinstance(sha, str)
                and SHA_RE.fullmatch(sha) and type(run_id) is int and run_id > 0):
            candidates.setdefault(sha, []).append(run_id)
    for sha in parents[0 if current_run_id is not None else 1:]:
        for run_id in candidates.get(sha, []):
            if run_id != current_run_id and job_success(run_id):
                return sha
    raise IndexNowError("no successful notification checkpoint in bounded main history")


def gh_json(endpoint: str) -> dict:
    result = subprocess.run(["gh", "api", endpoint], cwd=ROOT, check=True,
                            capture_output=True, text=True, encoding="utf-8", timeout=30)
    data = json.loads(result.stdout)
    if not isinstance(data, dict):
        raise IndexNowError("unexpected GitHub API response")
    return data


def assert_current_main(head: str) -> None:
    if gh_json(f"repos/{REPOSITORY}/git/ref/heads/main").get("object", {}).get("sha") != head:
        raise IndexNowError("verified source is no longer current main")


def successful_notification_job(jobs: list[dict]) -> bool:
    matching = [job for job in jobs if job.get("name") == "submit-after-production"]
    if len(matching) != 1:
        return False
    job = matching[0]
    steps = [step for step in job.get("steps", [])
             if step.get("name") == "Submit changed public URLs to IndexNow"]
    return (job.get("status") == "completed" and job.get("conclusion") == "success"
            and len(steps) == 1 and steps[0].get("status") == "completed"
            and steps[0].get("conclusion") == "success")


def automatic_base() -> tuple[str, str]:
    """Read GitHub evidence only in the existing successful verification trigger."""
    if (os.environ.get("GITHUB_REPOSITORY") != REPOSITORY
            or os.environ.get("GITHUB_EVENT_NAME") != "workflow_run"
            or os.environ.get("GITHUB_REF") != "refs/heads/main"):
        raise IndexNowError("automatic baseline requires trusted main verification context")
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    run = event.get("workflow_run", {})
    head = run.get("head_sha", "")
    if (event.get("repository", {}).get("full_name") != REPOSITORY
            or run.get("head_repository", {}).get("full_name") != REPOSITORY
            or run.get("path") != VERIFY_PATH or run.get("head_branch") != "main"
            or run.get("conclusion") != "success" or run.get("status") != "completed"
            or not isinstance(head, str) or not SHA_RE.fullmatch(head)):
        raise IndexNowError("untrusted or unsuccessful live-verification event")
    parents = subprocess.run(
        ["git", "rev-list", "--first-parent", "--max-count=1000", "HEAD"],
        cwd=ROOT, check=True, capture_output=True, text=True, timeout=30,
    ).stdout.splitlines()
    if not parents or parents[0] != head:
        raise IndexNowError("checked-out source does not match verified head")
    assert_current_main(head)
    active_run = os.environ.get("GITHUB_RUN_ID", "")
    if not active_run.isdecimal() or int(active_run) <= 0:
        raise IndexNowError("missing active notification run ID")
    result = gh_json(f"repos/{REPOSITORY}/actions/workflows/indexnow.yml/runs?branch=main&status=success&per_page=100")
    runs = result.get("workflow_runs")
    if not isinstance(runs, list):
        raise IndexNowError("missing notification run history")

    def job_success(run_id: int) -> bool:
        jobs = gh_json(f"repos/{REPOSITORY}/actions/runs/{run_id}/jobs?filter=latest&per_page=100").get("jobs")
        if not isinstance(jobs, list):
            raise IndexNowError("missing notification job history")
        return successful_notification_job(jobs)

    base = select_notification_base(runs, parents, head, job_success, int(active_run))
    print(f"OutPOSt IndexNow checkpoint: {base} -> {head}")
    return base, head


def source_path_for_url(url: str) -> str:
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc != HOST:
        raise IndexNowError(f"sitemap URL is outside canonical origin: {url}")
    if parsed.query or parsed.fragment:
        raise IndexNowError(f"sitemap URL must not contain query/fragment: {url}")
    path = parsed.path
    if path == "/":
        return "site/index.html"
    if not path.startswith("/") or path.endswith("/"):
        raise IndexNowError(f"unsupported canonical public path: {path}")
    return f"site{path}.html"


def parse_sitemap(text: str) -> dict[str, str]:
    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise IndexNowError(f"cannot parse sitemap: {exc}") from exc

    mapping: dict[str, str] = {}
    for node in root.iter():
        if node.tag.rsplit("}", 1)[-1] != "loc" or not node.text:
            continue
        url = node.text.strip()
        source = source_path_for_url(url)
        if source in mapping and mapping[source] != url:
            raise IndexNowError(f"duplicate sitemap source mapping for {source}")
        mapping[source] = url
    if not mapping:
        raise IndexNowError("sitemap contains no public URLs")
    return mapping


def git_text(ref: str, path: str) -> str:
    result = subprocess.run(
        ["git", "show", f"{ref}:{path}"],
        cwd=ROOT,
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if result.returncode != 0:
        return ""
    return result.stdout


def git_changed_paths(base: str, head: str) -> set[str]:
    result = subprocess.run(
        ["git", "diff", "--name-only", base, head, "--", "site"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    return {line.strip() for line in result.stdout.splitlines() if line.strip()}


def select_urls(
    changed_paths: set[str],
    current_map: dict[str, str],
    base_map: dict[str, str],
) -> list[str]:
    # First deployment of the ownership key seeds all current public URLs once.
    if KEY_RELATIVE_PATH in changed_paths:
        return sorted(current_map.values())

    source_to_url = dict(base_map)
    source_to_url.update(current_map)
    urls = {source_to_url[path] for path in changed_paths if path in source_to_url}
    # A sitemap-only membership change still adds or removes a canonical URL.
    # Ignore lastmod-only changes and ordinary shared assets.
    urls.update(set(current_map.values()) ^ set(base_map.values()))
    return sorted(urls)


def changed_public_urls(base: str, head: str) -> list[str]:
    current_text = git_text(head, "site/sitemap.xml")
    current_map = parse_sitemap(current_text)
    base_text = git_text(base, "site/sitemap.xml")
    base_map = parse_sitemap(base_text) if base_text.strip() else {}
    return select_urls(git_changed_paths(base, head), current_map, base_map)


def build_payload(urls: list[str]) -> bytes:
    if not urls:
        raise IndexNowError("cannot build IndexNow payload with no URLs")
    if len(urls) > 10_000:
        raise IndexNowError("IndexNow payload exceeds 10,000 URLs")
    body = {
        "host": HOST,
        "key": KEY,
        "keyLocation": KEY_URL,
        "urlList": urls,
    }
    return json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def verify_live_key() -> None:
    request = urllib.request.Request(
        KEY_URL,
        headers={"User-Agent": USER_AGENT, "Cache-Control": "no-cache"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            status = int(getattr(response, "status", response.getcode()))
            body = response.read(1024).decode("utf-8", "replace").strip()
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise IndexNowError(f"cannot verify live key file: {type(exc).__name__}: {exc}") from exc
    if status != 200:
        raise IndexNowError(f"live key file returned HTTP {status}")
    if body != KEY:
        raise IndexNowError("live IndexNow key file content does not match repository key")


def submit(urls: list[str]) -> int:
    request = urllib.request.Request(
        ENDPOINT,
        data=build_payload(urls),
        headers={
            "User-Agent": USER_AGENT,
            "Content-Type": "application/json; charset=utf-8",
            "Accept": "application/json,text/plain,*/*",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return int(getattr(response, "status", response.getcode()))
    except urllib.error.HTTPError as exc:
        detail = exc.read(4096).decode("utf-8", "replace").strip()
        raise IndexNowError(f"IndexNow returned HTTP {exc.code}: {detail or '-'}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise IndexNowError(f"IndexNow request failed: {type(exc).__name__}: {exc}") from exc


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="HEAD^")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--all", action="store_true", help="submit all current sitemap URLs")
    parser.add_argument("--auto-base", action="store_true", help="use previous successful notification on main")
    parser.add_argument("--dry-run", action="store_true", help="print URL selection without contacting IndexNow")
    args = parser.parse_args()

    try:
        key_file = SITE / f"{KEY}.txt"
        if not key_file.is_file() or key_file.read_text(encoding="utf-8").strip() != KEY:
            raise IndexNowError("repository IndexNow key file is missing or invalid")

        if args.auto_base and (args.all or args.base != "HEAD^" or args.head != "HEAD"):
            raise IndexNowError("automatic baseline cannot be combined with manual range or --all")
        base, head = automatic_base() if args.auto_base else (args.base, args.head)
        current_map = parse_sitemap((SITE / "sitemap.xml").read_text(encoding="utf-8"))
        urls = sorted(current_map.values()) if args.all else changed_public_urls(base, head)
        if args.dry_run:
            print(json.dumps({"dry_run": True, "base": base, "head": head, "urls": urls}, sort_keys=True))
            return 0
        if not urls:
            print("OutPOSt IndexNow: SKIP — no changed public sitemap URLs")
            return 0

        verify_live_key()
        if args.auto_base:
            assert_current_main(head)
        status = submit(urls)
        if status not in (200, 202):
            raise IndexNowError(f"unexpected successful-response status: HTTP {status}")

        print(f"OutPOSt IndexNow: ACCEPTED HTTP {status}")
        print(f"  submitted public URLs: {len(urls)}")
        for url in urls:
            print(f"  - {url}")
        print("  HTTP acceptance confirms receipt, not crawl or indexing")
        return 0
    except (IndexNowError, subprocess.SubprocessError, OSError, ValueError, KeyError) as exc:
        print(f"OutPOSt IndexNow: FAIL\n  - {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
