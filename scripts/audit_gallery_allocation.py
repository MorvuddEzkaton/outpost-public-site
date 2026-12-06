#!/usr/bin/env python3
"""Read-only what-if accounting using the unchanged production budget parser."""
import json
import re
import verify_public_asset_budget as budget

def section(html, id_value):
    pattern = r'<section\b[^>]*\bid="' + re.escape(id_value) + r'"[^>]*>[\s\S]*?</section>'
    matches = list(re.finditer(pattern, html))
    if len(matches) != 1:
        raise ValueError("expected one section: " + id_value)
    return matches[0].group()

def measure(pages):
    result = {}
    for route, html in pages.items():
        errors = []
        size = len(html.encode("utf-8"))
        payload = size + budget.resource_payload(html, route, errors, {})
        if errors:
            raise ValueError(str(errors))
        result[route] = payload
    return result

def main():
    pages = {p: budget.html_file_for(p).read_text(encoding="utf-8") for p in budget.sitemap_paths()}
    original = measure(pages)
    inventory = "/oblik-tovariv-u-magazyni"
    modules = "/modules"
    full = section(pages[inventory], "writeoff-tour")
    preview = section(pages[modules], "batch-writeoff-tour")
    # Arithmetic scenario only, not production-ready HTML. Preserve source anchor
    # and provide a preview; destination owns complete historical tour.
    short = preview.replace('id="batch-writeoff-tour"', 'id="writeoff-tour"').replace(
        "batch-writeoff-tour-heading", "writeoff-tour-heading").replace(
        '/oblik-tovariv-u-magazyni#writeoff-tour', '/modules#batch-writeoff-tour')
    long = full.replace('id="writeoff-tour"', 'id="batch-writeoff-tour"').replace(
        "writeoff-tour-heading", "batch-writeoff-tour-heading")
    candidate = dict(pages)
    candidate[inventory] = pages[inventory].replace(full, short)
    candidate[modules] = pages[modules].replace(preview, long)
    altered = measure(candidate)
    for route in sorted(original, key=original.get, reverse=True):
        print("BUDGET_ROW "+json.dumps({"route":route,"original_bytes":original[route],
            "candidate_bytes":altered[route],"delta":altered[route]-original[route],
            "candidate_headroom":budget.MAX_PAGE_PAYLOAD-altered[route]}))
    print("BUDGET_TOTAL "+json.dumps({"pages":len(pages),"limit":budget.MAX_PAGE_PAYLOAD,
        "original_worst":max(original.values()),"candidate_worst":max(altered.values()),
        "candidate_worst_route":max(altered,key=altered.get),
        "candidate_min_headroom":budget.MAX_PAGE_PAYLOAD-max(altered.values()),
        "all_within_limit":max(altered.values())<=budget.MAX_PAGE_PAYLOAD,
        "target_32KiB_met":budget.MAX_PAGE_PAYLOAD-max(altered.values())>=32768,
        "site_changes":0,"caveat":"resource-budget estimate, not ready-to-publish HTML or UX approval"}))

if __name__ == "__main__":
    main()
