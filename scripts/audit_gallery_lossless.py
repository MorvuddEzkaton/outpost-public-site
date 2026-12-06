#!/usr/bin/env python3
"""Offline diagnostic only. Decode/re-encode in memory, never modify site assets."""
import ctypes as C
import ctypes.util
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
GROUPS = {"02423/batch-fefo": 8, "02415/inventory": 5, "02426/writeoff": 6}
libname = ctypes.util.find_library("webp")
if not libname:
    raise SystemExit("Missing system libwebp: no experiment performed")
lib = C.CDLL(libname)
lib.WebPDecodeRGBA.argtypes = [C.c_void_p, C.c_size_t, C.POINTER(C.c_int), C.POINTER(C.c_int)]
lib.WebPDecodeRGBA.restype = C.c_void_p
lib.WebPEncodeLosslessRGBA.argtypes = [C.c_void_p, C.c_int, C.c_int, C.c_int, C.POINTER(C.c_void_p)]
lib.WebPEncodeLosslessRGBA.restype = C.c_size_t
lib.WebPFree.argtypes = [C.c_void_p]
lib.WebPFree.restype = None
lib.WebPGetDecoderVersion.restype = C.c_int
lib.WebPGetEncoderVersion.restype = C.c_int

def decode(data):
    w, h = C.c_int(), C.c_int()
    p = lib.WebPDecodeRGBA(data, len(data), C.byref(w), C.byref(h))
    if not p:
        raise ValueError("decode failed")
    try:
        return w.value, h.value, C.string_at(p, w.value*h.value*4)
    finally:
        lib.WebPFree(p)

def lossless(w, h, rgba):
    p = C.c_void_p()
    n = lib.WebPEncodeLosslessRGBA(rgba, w, h, w*4, C.byref(p))
    if not n or not p:
        raise ValueError("encode failed")
    try:
        return C.string_at(p, n)
    finally:
        lib.WebPFree(p)

def main():
    print("LOSSLESS_META " + json.dumps({"decoder": hex(lib.WebPGetDecoderVersion()),
        "encoder": hex(lib.WebPGetEncoderVersion()), "cwebp": bool(shutil.which("cwebp")),
        "scope": "local tracked gallery originals only; no site writes, network or deployment"}))
    original_total = best_total = exact_candidates = 0
    with tempfile.TemporaryDirectory(prefix="outpost-lossless-") as tmp:
        for group, count in GROUPS.items():
            files = sorted((ROOT/"site/assets/screenshots"/group).glob("*.webp"))
            if len(files) != count:
                raise ValueError("unexpected gallery count: " + group)
            for path in files:
                raw = path.read_bytes()
                decoded = decode(raw)
                w, h, pixels = decoded
                variants = {"libwebp_lossless_default": lossless(w, h, pixels)}
                if shutil.which("cwebp"):
                    out = Path(tmp)/"candidate.webp"
                    subprocess.run(["cwebp", "-quiet", "-lossless", "-exact", "-m", "6",
                                    str(path), "-o", str(out)], check=True, timeout=60)
                    variants["cwebp_lossless_m6_exact"] = out.read_bytes()
                    out.unlink()
                checks = []
                best = len(raw)
                for label, candidate in variants.items():
                    identical = decode(candidate) == decoded
                    if identical and len(candidate) < best:
                        best = len(candidate)
                    checks.append({"method": label, "bytes": len(candidate), "identical_rgba": identical})
                exact_candidates += int(best < len(raw))
                original_total += len(raw)
                best_total += best
                print("LOSSLESS_ROW " + json.dumps({"file": path.relative_to(ROOT).as_posix(),
                    "width": w, "height": h, "original_bytes": len(raw),
                    "original_sha256": hashlib.sha256(raw).hexdigest(),
                    "rgba_sha256": hashlib.sha256(pixels).hexdigest(), "variants": checks,
                    "best_bytes_including_original": best, "savings": len(raw)-best}))
    print("LOSSLESS_TOTAL " + json.dumps({"files": sum(GROUPS.values()), "original_bytes": original_total,
        "best_bytes": best_total, "potential_savings_bytes": original_total-best_total,
        "smaller_exact_files": exact_candidates, "target_32KiB_met": original_total-best_total >= 32768,
        "site_changes": 0}))

if __name__ == "__main__":
    main()
