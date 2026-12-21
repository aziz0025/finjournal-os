#!/usr/bin/env python3
"""Generate supabase/functions/_shared/market-smc.ts from the pure
frontend modules src/lib/smc.js + src/lib/signals.js.

The v13.15.3 background evaluator runs inside the market-prices
Edge Function, which cannot import from src/. Instead of keeping a
hand-copied second SMC implementation (which would drift), this
script generates the Edge copy mechanically from the exact same
source files the browser uses. The only transforms are:

  * the local `num` helper is renamed (smcNum / signalNum) because
    both modules define one and the Edge Function has its own;
  * a generated-file header with the SHA-256 of each source, so
    tests can prove the generated file is current (parity).

Everything else is byte-for-byte the frontend logic: same strict
M5 gate (RR >= 1:3, confidence >= 70, kill zone + HTF + sweep +
displacement + FVG/OB, 2-hour cooldown), same record building,
same pessimistic
signal evaluation. Run after editing either source module:

  python3 scripts/build-market-shared.py
  python3 scripts/build-edge-bundles.py edge-functions
"""
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "supabase/functions/_shared/market-smc.ts"
SOURCES = [
    ("src/lib/smc.js", "smcNum"),
    ("src/lib/signals.js", "signalNum"),
]


def main() -> None:
    version = json.loads((ROOT / "package.json").read_text())["version"]
    parts = []
    hashes = []
    for rel, helper in SOURCES:
        src = (ROOT / rel).read_text()
        digest = hashlib.sha256(src.encode()).hexdigest()
        hashes.append(f"//   {rel} sha256:{digest}")
        # Rename only the module-local numeric helper; word-boundary
        # replace is safe here (no string literal contains bare num).
        src = re.sub(r"\bnum\b", helper, src)
        parts.append(f"// ---- generated from {rel} ----\n{src.rstrip()}\n")
    header = (
        f"// FinJournal OS v{version} — GENERATED FILE, do not edit.\n"
        "// Pure SMC + signal logic for the market-prices Edge\n"
        "// Function background evaluator, generated verbatim from\n"
        "// the frontend modules by scripts/build-market-shared.py:\n"
        + "\n".join(hashes) + "\n"
        "// Edit src/lib/smc.js / src/lib/signals.js, then regenerate\n"
        "// this file and the edge-functions/ paste bundles. The\n"
        "// parity test (tests/v13153-m5-strict-signals.test.js)\n"
        "// fails if this file is stale or behaves differently.\n"
        "// @ts-nocheck -- plain-JS pure logic, shared with the browser.\n\n"
    )
    OUT.write_text(header + "\n".join(parts))
    print("wrote", OUT, len(header) + sum(len(p) for p in parts), "bytes")


if __name__ == "__main__":
    main()
