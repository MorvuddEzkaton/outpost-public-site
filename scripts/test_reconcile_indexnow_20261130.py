#!/usr/bin/env python3
"""Offline tests for bounded historical receipt reconciliation."""
import unittest
import reconcile_indexnow_20261130 as recovery

O = recovery.indexnow.ORIGIN
MARK = "HTTP acceptance confirms receipt, not crawl or indexing"

class RecoveryTests(unittest.TestCase):
    def test_exact_complete_receipt(self):
        log = "2026-11-30T08:32:01Z OutPOSt IndexNow: ACCEPTED HTTP 200\n"
        log += "2026-11-30T08:32:01Z   submitted public URLs: 2\n"
        log += f"2026-11-30T08:32:01Z   - {O}/en/features\n"
        log += f"2026-11-30T08:32:01Z   - {O}/en/inventory\n"
        log += "2026-11-30T08:32:01Z   " + MARK
        self.assertEqual(recovery.accepted_receipts(log), {O+"/en/features", O+"/en/inventory"})

    def test_skip_dry_run_and_truncated_not_receipts(self):
        for log in ["OutPOSt IndexNow: SKIP — no changed public sitemap URLs",
                    '{"dry_run":true,"urls":["https://outpost.com.ua/en"]}',
                    f"OutPOSt IndexNow: ACCEPTED HTTP 200\nsubmitted public URLs: 1\n- {O}/en"]:
            self.assertEqual(recovery.accepted_receipts(log), set())

    def test_foreign_duplicate_or_noncanonical_rejected(self):
        for urls in [[O+"/en", O+"/en"], ["https://example.com/en"], [O+"/en?x=1"]]:
            log = "\n".join(["OutPOSt IndexNow: ACCEPTED HTTP 202",
                f"submitted public URLs: {len(urls)}", *["- "+u for u in urls], MARK])
            self.assertEqual(recovery.accepted_receipts(log), set())

    def test_five_remaining_and_later_receipt(self):
        all_urls = recovery.EXPECTED_HISTORICAL
        done = {O+p for p in ["/en/features","/en/inventory","/en/purchasing","/en/interface","/en/support"]}
        plan = recovery.reconcile(all_urls, done, all_urls)
        self.assertEqual(plan["remaining"], sorted(O+p for p in ["/en","/en/download","/en/license","/en/lite","/en/offline"]))
        later = recovery.reconcile(all_urls, done | {O+"/en"}, all_urls - {O+"/en/lite"})
        self.assertEqual(later["remaining"], sorted(O+p for p in ["/en/download","/en/license","/en/offline"]))
        self.assertEqual(later["no_longer_canonical"], [O+"/en/lite"])
        self.assertFalse(later["network_submission"])

    def test_fail_closed_if_historical_range_differs(self):
        with self.assertRaises(recovery.indexnow.IndexNowError):
            recovery.reconcile({O+"/en"}, set(), recovery.EXPECTED_HISTORICAL)

if __name__ == "__main__":
    unittest.main()
