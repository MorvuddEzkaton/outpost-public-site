"""Read public Store catalog metadata. No credentials, installs or writes."""
import json
import re
import urllib.parse
import urllib.request

IDS = ("9N3ZC6Z3PDWZ", "9N5K4B1229VC")
MARKETS = (("UA", "uk-UA"), ("US", "en-US"))

def walk(node):
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from walk(value)
    elif isinstance(node, list):
        for value in node:
            yield from walk(value)

def summarize(product, market, locale):
    localized = []
    for item in product.get("LocalizedProperties", []):
        if not isinstance(item, dict):
            continue
        images = item.get("Images") or []
        screenshots = [x for x in images if isinstance(x, dict)
                       and "screenshot" in str(x.get("ImagePurpose", "")).lower()]
        ids = {x.get("FileId") for x in screenshots if x.get("FileId")}
        localized.append({
            "language": item.get("Language"), "title": item.get("ProductTitle"),
            "description_present": bool(item.get("ProductDescription")),
            "support_uri_present": bool(item.get("SupportUri")),
            "release_notes_present": bool(item.get("ReleaseNotes")),
            "screenshot_entries": len(screenshots),
            "unique_screenshot_file_ids": len(ids),
            "screenshot_purposes": sorted({str(x.get("ImagePurpose")) for x in screenshots}),
        })
    packages = set()
    for item in walk(product.get("DisplaySkuAvailabilities", [])):
        name = item.get("PackageFullName")
        if isinstance(name, str):
            # Only print public version and architecture, never package download URLs.
            match = re.search(r"_(\d+\.\d+\.\d+\.\d+)_([A-Za-z0-9]+)_", name)
            if match:
                packages.add(match.groups())
    return {"market": market, "requested_locale": locale,
            "product_id": product.get("ProductId"),
            "localized": localized, "package_versions_architectures": sorted(packages),
            "last_modified": product.get("LastModifiedDate")}

def main():
    failures = 0
    for market, locale in MARKETS:
        for product_id in IDS:
            args = urllib.parse.urlencode({"bigIds": product_id, "market": market,
                                           "languages": locale, "actionFilter": "Browse"})
            url = "https://displaycatalog.mp.microsoft.com/v7.0/products?" + args
            try:
                request = urllib.request.Request(url, headers={"Accept": "application/json"})
                with urllib.request.urlopen(request, timeout=20) as response:
                    payload = json.load(response)
                products = [p for p in payload.get("Products", []) if p.get("ProductId") == product_id]
                if len(products) != 1:
                    print("STORE_UNCONFIRMED", market, locale, product_id, "matched_products", len(products))
                    failures += 1
                    continue
                print("STORE_CATALOG", json.dumps(summarize(products[0], market, locale), ensure_ascii=False))
            except Exception as exc:
                print("STORE_UNCONFIRMED", market, locale, product_id, type(exc).__name__, getattr(exc, "code", ""))
                failures += 1
    print("STORE_SUMMARY", 4 - failures, "of 4 product/locale responses confirmed")
    return int(failures != 0)

if __name__ == "__main__":
    raise SystemExit(main())
