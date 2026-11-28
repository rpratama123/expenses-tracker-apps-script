#!/usr/bin/env python3
"""Run the reference Python parser over every fixture and compare with expected.json.

This proves the synthetic emails exercise the same behaviour the original parser
was tested for. The new Apps Script rule engine must reach the `outcome` column;
`unmatched` and `unverified` are new behaviours the old parser didn't have, so for
those only `python_status` is checked here.

Usage: python3 check_fixtures.py
"""
from __future__ import annotations

import base64
import email
import importlib.util
import json
import os
import shutil
import sys
import tempfile
from email import policy
from pathlib import Path

PACK = Path(__file__).resolve().parent.parent
FIX = PACK / "fixtures"
REF = PACK / "reference" / "python"

data_dir = Path(tempfile.mkdtemp(prefix="expense-fixture-check-"))
shutil.copy(PACK / "reference" / "default_config.json", data_dir / "config.json")
os.environ["EXPENSE_TRACKER_ROOT"] = str(data_dir)
os.environ["EXPENSE_OWNER_NAMES"] = "ANDI WIJAYA"

spec = importlib.util.spec_from_file_location("ref_import", REF / "email_import.py")
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)


def plain_body(msg) -> str:
    part = msg.get_body(preferencelist=("plain",))
    return part.get_content() if part else ""


expected = json.loads((FIX / "expected.json").read_text())
failures = 0
for rel, exp in expected.items():
    raw = (FIX / rel).read_bytes()
    msg = email.message_from_bytes(raw, policy=policy.default)
    if exp["bank"] == "mandiri":
        row = {"uid": rel, "message_id": msg["Message-ID"], "from": msg["From"], "subject": msg["Subject"],
               "date": msg["Date"], "raw": base64.b64encode(raw).decode()}
        got = ref.parse_mandiri(row)
    else:
        row = {"id": rel, "internet_message_id": msg["Message-ID"], "from": msg["From"], "subject": msg["Subject"],
               "date": msg["Date"], "body": plain_body(msg)}
        got = ref.parse_jenius(row)
    candidate = got.get("candidate") or {}
    checks = {"python_status": got.get("status")}
    if exp["python_status"] == "expense" and exp["outcome"] == "expense":
        checks.update(payment_method=got.get("payment_method"), amount=got.get("amount"), currency=got.get("currency"),
                      merchant=got.get("merchant"), expense_at=got.get("date"))
        if "bank_reference" in exp:
            checks["bank_reference"] = got.get("bank_reference")
        if "category" in exp:
            checks["category"] = got.get("category")
    if "candidate_amount" in exp:
        checks["candidate_amount"] = candidate.get("amount")
    if "merchant" in exp and exp["outcome"] == "review":
        checks["merchant"] = candidate.get("merchant")
    bad = {k: (v, exp.get(k)) for k, v in checks.items() if v != exp.get(k)}
    if bad:
        failures += 1
        print(f"FAIL {rel}")
        for k, (g, w) in bad.items():
            print(f"     {k}: got {g!r}, want {w!r}")
        print(f"     detail: {got.get('detail')}")
    else:
        print(f"PASS {rel}  ({exp['outcome']})")
shutil.rmtree(data_dir, ignore_errors=True)
print(f"\n{len(expected) - failures}/{len(expected)} fixtures match the reference parser")
sys.exit(1 if failures else 0)
