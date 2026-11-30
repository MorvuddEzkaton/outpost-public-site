#!/usr/bin/env python3
"""Offline regression tests for OutPOSt IndexNow submission logic."""

from __future__ import annotations

from pathlib import Path
import json
import os
import subprocess
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

import submit_indexnow as indexnow

ROOT = Path(__file__).resolve().parents[1]


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def test_repository_key_contract() -> None:
    require(8 <= len(indexnow.KEY) <= 128, "IndexNow key length is invalid")
    require(all(ch.isalnum() or ch == "-" for ch in indexnow.KEY), "IndexNow key contains invalid characters")
    key_file = ROOT / indexnow.KEY_RELATIVE_PATH
    require(key_file.is_file(), "IndexNow key file is missing")
    require(key_file.read_text(encoding="utf-8").strip() == indexnow.KEY, "IndexNow key file content mismatch")


def test_current_sitemap_contract() -> None:
    mapping = indexnow.parse_sitemap((ROOT / "site" / "sitemap.xml").read_text(encoding="utf-8"))
    # New public pages (e.g. the v0.24.10 screenshot tour) are expected to grow
    # the sitemap. Guard the accepted baseline without blocking future additions.
    require(len(mapping) >= 24, f"expected at least 24 public sitemap URLs, got {len(mapping)}")
    require(mapping["site/interfeis.html"] == "https://outpost.com.ua/interfeis",
            "real-screenshot gallery is missing from canonical sitemap")
    require(mapping["site/index.html"] == "https://outpost.com.ua/", "homepage mapping mismatch")
    require(mapping["site/support.html"] == "https://outpost.com.ua/support", "support mapping mismatch")
    require(all(url.startswith(indexnow.ORIGIN + "/") for url in mapping.values()), "non-canonical URL in sitemap mapping")


def test_changed_url_selection() -> None:
    current = {
        "site/index.html": "https://outpost.com.ua/",
        "site/support.html": "https://outpost.com.ua/support",
        "site/new-page.html": "https://outpost.com.ua/new-page",
    }
    base = {
        "site/index.html": "https://outpost.com.ua/",
        "site/support.html": "https://outpost.com.ua/support",
        "site/old-page.html": "https://outpost.com.ua/old-page",
    }
    selected = indexnow.select_urls(
        {"site/support.html", "site/old-page.html", "site/sitemap.xml", "site/styles.css", "site/_worker.js"},
        current,
        base,
    )
    require(
        selected == ["https://outpost.com.ua/new-page", "https://outpost.com.ua/old-page", "https://outpost.com.ua/support"],
        f"unexpected changed URL selection: {selected!r}",
    )


def test_key_bootstrap_seeds_current_sitemap() -> None:
    current = {
        "site/index.html": "https://outpost.com.ua/",
        "site/support.html": "https://outpost.com.ua/support",
    }
    selected = indexnow.select_urls({indexnow.KEY_RELATIVE_PATH}, current, {})
    require(selected == ["https://outpost.com.ua/", "https://outpost.com.ua/support"], "key bootstrap did not seed current URLs")


def test_payload_contract() -> None:
    payload = json.loads(indexnow.build_payload(["https://outpost.com.ua/support"]).decode("utf-8"))
    require(payload["host"] == "outpost.com.ua", "payload host mismatch")
    require(payload["key"] == indexnow.KEY, "payload key mismatch")
    require(payload["keyLocation"] == indexnow.KEY_URL, "payload keyLocation mismatch")
    require(payload["urlList"] == ["https://outpost.com.ua/support"], "payload URL list mismatch")


def test_fail_closed_inputs() -> None:
    try:
        indexnow.source_path_for_url("https://example.com/support")
    except indexnow.IndexNowError:
        pass
    else:
        raise AssertionError("foreign sitemap URL unexpectedly passed")

    try:
        indexnow.build_payload([])
    except indexnow.IndexNowError:
        pass
    else:
        raise AssertionError("empty payload unexpectedly passed")


def test_notification_checkpoint_after_failed_publication() -> None:
    current, failed, previous, older, foreign = (ch * 40 for ch in "abcde")
    def run(sha, run_id, **changes):
        return dict({"head_sha": sha, "id": run_id, "path": indexnow.INDEXNOW_PATH,
                     "head_branch": "main", "event": "workflow_run", "status": "completed",
                     "conclusion": "success"}, **changes)
    runs = [run(current, 1), run(failed, 2, conclusion="failure"),
            run(previous, 3), run(older, 4), run(foreign, 5),
            run(failed, 6, event="pull_request"), run(failed, 7)]
    checked = []
    def actual_job(run_id):
        checked.append(run_id)
        return run_id in (1, 3, 4, 5)
    base = indexnow.select_notification_base(runs, [current, failed, previous, older],
                                             current, actual_job)
    require(base == previous, "failed publication or skipped submit became checkpoint")
    require(checked == [7, 3], f"unexpected candidates: {checked}")
    # No baseline is safer than silently selecting HEAD^ or all URLs.
    try:
        indexnow.select_notification_base(runs, [current, failed, previous], current,
                                          lambda _: False)
    except indexnow.IndexNowError:
        pass
    else:
        raise AssertionError("missing checkpoint did not fail closed")


def test_notification_checkpoint_rejects_wrong_history() -> None:
    try:
        indexnow.select_notification_base([], ["b" * 40], "a" * 40, lambda _: True)
    except indexnow.IndexNowError:
        pass
    else:
        raise AssertionError("wrong checkout was accepted")


def test_notification_same_sha_and_actual_step() -> None:
    current, previous = "a" * 40, "b" * 40
    def run(sha, run_id):
        return {"head_sha": sha, "id": run_id, "path": indexnow.INDEXNOW_PATH,
                "head_branch": "main", "event": "workflow_run", "status": "completed",
                "conclusion": "success"}
    runs = [run(current, 9), run(current, 8), run(previous, 7)]
    checked = []
    def job(run_id):
        checked.append(run_id)
        return True
    base = indexnow.select_notification_base(runs, [current, previous], current, job, 9)
    require(base == current and checked == [8], "duplicate exact SHA was not deduplicated")
    step = {"name": "Submit changed public URLs to IndexNow", "status": "completed", "conclusion": "success"}
    job = {"name": "submit-after-production", "status": "completed", "conclusion": "success",
           "steps": [step]}
    require(indexnow.successful_notification_job([job]), "actual successful submit step rejected")
    require(not indexnow.successful_notification_job([dict(job, steps=[])]), "missing step accepted")
    require(not indexnow.successful_notification_job([dict(job, steps=[dict(step, conclusion="skipped")])]),
            "skipped step accepted")
    require(not indexnow.successful_notification_job([job, job]), "ambiguous job accepted")


def test_automatic_checkpoint_context_and_stale_main() -> None:
    head, previous = "a" * 40, "b" * 40
    event = {"repository": {"full_name": indexnow.REPOSITORY},
             "workflow_run": {"head_sha": head, "head_repository": {"full_name": indexnow.REPOSITORY},
                              "path": indexnow.VERIFY_PATH, "head_branch": "main",
                              "conclusion": "success", "status": "completed"}}
    candidate = {"head_sha": previous, "id": 7, "path": indexnow.INDEXNOW_PATH,
                 "head_branch": "main", "event": "workflow_run", "status": "completed",
                 "conclusion": "success"}
    job = {"name": "submit-after-production", "status": "completed", "conclusion": "success",
           "steps": [{"name": "Submit changed public URLs to IndexNow",
                      "status": "completed", "conclusion": "success"}]}
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "event.json"
        path.write_text(json.dumps(event), encoding="utf-8")
        env = {"GITHUB_REPOSITORY": indexnow.REPOSITORY, "GITHUB_EVENT_NAME": "workflow_run",
               "GITHUB_REF": "refs/heads/main", "GITHUB_EVENT_PATH": str(path), "GITHUB_RUN_ID": "9"}
        with patch.dict(os.environ, env, clear=True), patch.object(indexnow.subprocess, "run",
                return_value=SimpleNamespace(stdout=head+"\n"+previous+"\n")) as git, patch.object(
                indexnow, "gh_json", side_effect=[{"object": {"sha": head}},
                {"workflow_runs": [candidate]}, {"jobs": [job]}]) as api:
            require(indexnow.automatic_base() == (previous, head), "trusted recovery range mismatch")
            require(api.call_count == 3 and git.call_count == 1, "unexpected evidence reads")
        with patch.dict(os.environ, env, clear=True), patch.object(indexnow.subprocess, "run",
                return_value=SimpleNamespace(stdout=head+"\n"+previous+"\n")), patch.object(
                indexnow, "gh_json", return_value={"object": {"sha": previous}}):
            try:
                indexnow.automatic_base()
            except indexnow.IndexNowError:
                pass
            else:
                raise AssertionError("stale main accepted")
        event["workflow_run"]["conclusion"] = "failure"
        path.write_text(json.dumps(event), encoding="utf-8")
        with patch.dict(os.environ, env, clear=True), patch.object(indexnow, "gh_json") as api:
            try:
                indexnow.automatic_base()
            except indexnow.IndexNowError:
                pass
            else:
                raise AssertionError("failed verification accepted")
            require(not api.called, "untrusted event requested API")


def test_stale_main_blocks_submission() -> None:
    head, previous = "a" * 40, "b" * 40
    with patch.object(indexnow.sys, "argv", ["submit_indexnow.py", "--auto-base"]), patch.object(
            indexnow, "automatic_base", return_value=(previous, head)), patch.object(
            indexnow, "changed_public_urls", return_value=[indexnow.ORIGIN+"/support"]), patch.object(
            indexnow, "verify_live_key"), patch.object(indexnow, "assert_current_main",
            side_effect=indexnow.IndexNowError("verified source is no longer current main")), patch.object(
            indexnow, "submit") as submit:
        require(indexnow.main() == 1, "stale source should fail closed before POST")
        require(not submit.called, "stale source reached IndexNow")


def test_sitemap_membership_without_html_change() -> None:
    base = {"site/index.html": indexnow.ORIGIN+"/", "site/old.html": indexnow.ORIGIN+"/old"}
    current = {"site/index.html": indexnow.ORIGIN+"/", "site/new.html": indexnow.ORIGIN+"/new"}
    require(indexnow.select_urls({"site/sitemap.xml"}, current, base) ==
            [indexnow.ORIGIN+"/new", indexnow.ORIGIN+"/old"], "sitemap-only membership lost")
    require(indexnow.select_urls({"site/sitemap.xml"}, current, current) == [],
            "lastmod-only change should not resubmit unchanged URLs")


def test_real_git_recovery_range_and_exact_head() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        def git(*args):
            return subprocess.run(["git", *args], cwd=root, check=True,
                                  capture_output=True, text=True).stdout.strip()
        git("init", "-q")
        git("config", "user.name", "Offline fixture")
        git("config", "user.email", "fixture@example.invalid")
        (root/"site").mkdir()
        def write(path, text):
            (root/"site"/path).write_text(text, encoding="utf-8")
        def commit(message):
            git("add", ".")
            git("commit", "-qm", message)
            return git("rev-parse", "HEAD")
        sitemap = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://outpost.com.ua/</loc></url><url><loc>https://outpost.com.ua/support</loc></url></urlset>'
        write("sitemap.xml", sitemap)
        write("index.html", "Old home")
        write("support.html", "Old help")
        base = commit("Last accepted notification")
        write("index.html", "New home")
        write("support.html", "New help")
        failed = commit("Unpublished revision")
        write("sitemap.xml", sitemap.replace("</urlset>", "<!-- date correction --></urlset>"))
        head = commit("Corrected publication")
        write("sitemap.xml", '<urlset><url><loc>https://outpost.com.ua/unrelated</loc></url></urlset>')
        with patch.object(indexnow, "ROOT", root), patch.object(indexnow, "SITE", root/"site"):
            require(indexnow.changed_public_urls(failed, head) == [], "last parent should miss recovered HTML")
            require(indexnow.changed_public_urls(base, head) == [indexnow.ORIGIN+"/", indexnow.ORIGIN+"/support"],
                    "recovery range lost changed public pages or read the dirty working tree")


def test_dry_run_never_posts() -> None:
    with patch.object(indexnow.sys, "argv", ["submit_indexnow.py", "--dry-run"]), patch.object(
            indexnow, "changed_public_urls", return_value=[indexnow.ORIGIN+"/support"]), patch.object(
            indexnow, "verify_live_key") as key, patch.object(indexnow, "submit") as post:
        require(indexnow.main() == 0, "dry run failed")
        require(not key.called and not post.called, "dry run attempted external request")


def main() -> int:
    tests = (
        test_repository_key_contract,
        test_current_sitemap_contract,
        test_changed_url_selection,
        test_key_bootstrap_seeds_current_sitemap,
        test_payload_contract,
        test_fail_closed_inputs,
        test_notification_checkpoint_after_failed_publication,
        test_notification_checkpoint_rejects_wrong_history,
        test_notification_same_sha_and_actual_step,
        test_automatic_checkpoint_context_and_stale_main,
        test_stale_main_blocks_submission,
        test_sitemap_membership_without_html_change,
        test_real_git_recovery_range_and_exact_head,
        test_dry_run_never_posts,
    )
    try:
        for test in tests:
            test()
    except (AssertionError, indexnow.IndexNowError) as exc:
        print("OutPOSt IndexNow synthetic tests: FAIL")
        print(f"  - {exc}")
        return 1

    print("OutPOSt IndexNow synthetic tests: PASS")
    print(f"  {len(tests)}/{len(tests)} offline tests passed")
    print("  canonical sitemap mapping, deletion handling, bootstrap and payload contract are guarded")
    print("  production network was not called")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
