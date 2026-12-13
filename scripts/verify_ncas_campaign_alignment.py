#!/usr/bin/env python3
"""Verify cryptographic and ground-truth alignment between NCAS campaign JSON files
and the currently certified Insurance / Asia / Sachs benchmark suites.

Detects stale or pre-realignment experimental results where:
- Top-level `benchmarkManifest` is missing or its SHA-256 differs from current `.bif`/`.csv`/`.json` files;
- Individual run `query`, `networkVariant`, `networkSha256`, `ramo`, `taskSnapshotSha256`,
  ground-truth `expectedSummary` (probability / bounds / decision), or non-binary pairwise
  `contrastState` diverge from the current certified benchmark.

Exit status:
  0 -> ALL audited campaign JSON files are 100% aligned with the current certified benchmarks.
  1 -> One or more files are misaligned / historical (pre-realignment) and require re-execution.

Usage:
    python3 scripts/verify_ncas_campaign_alignment.py public/assets/aistudio/b5_llamacpp_llguidance_qwen35_4b_e138ba0b.json
    python3 scripts/verify_ncas_campaign_alignment.py docs/results/mudilab_live_local_pc.json --json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from mudilab_sut.fixed_core.api_bridge import _load_insurance_tasks, _load_json_suite_tasks
from mudilab_sut.fixed_core.evaluator import _build_expected_summary
from scripts.run_mudilab_live_campaign import (
    build_task_snapshot,
    compute_benchmark_manifest,
)

DATA_ROOT = REPO_ROOT / "mudilab_sut" / "data"


def load_current_task_index() -> dict[tuple[str, str], dict[str, Any]]:
    """Return {(suiteId, taskId): snapshot_with_expected_summary} for all certified suites."""
    index: dict[tuple[str, str], dict[str, Any]] = {}
    suite_loaders = {
        "insurance_161": _load_insurance_tasks(),
        "asia_bnlearn": _load_json_suite_tasks(DATA_ROOT / "bnlearn" / "asia_benchmark.json"),
        "sachs_bnlearn": _load_json_suite_tasks(DATA_ROOT / "bnlearn" / "sachs_benchmark.json"),
    }
    for sid, tasks in suite_loaders.items():
        for t in tasks:
            snap = build_task_snapshot(sid, t)
            snap["expectedSummary"] = _build_expected_summary(
                str(t["ramo"]),
                t.get("expectedProbability"),
                t.get("expectedLower"),
                t.get("expectedUpper"),
                t.get("expectedDecision"),
            )
            index[(sid, str(t["taskId"]))] = snap
    return index


def audit_campaign_file(
    path: Path,
    current_manifest: dict[str, Any],
    task_index: dict[tuple[str, str], dict[str, Any]],
) -> dict[str, Any]:
    doc = json.loads(path.read_text(encoding="utf-8"))
    runs = doc.get("runs") if isinstance(doc.get("runs"), list) else []

    file_manifest = doc.get("benchmarkManifest") if isinstance(doc.get("benchmarkManifest"), dict) else None
    manifest_present = file_manifest is not None
    manifest_match = bool(
        manifest_present
        and file_manifest.get("manifestSha256") == current_manifest["manifestSha256"]
    )
    manifest_file_diffs: list[str] = []
    if manifest_present and not manifest_match:
        prev_files = file_manifest.get("files") or {}
        for k, cur_sha in current_manifest["files"].items():
            if prev_files.get(k) != cur_sha:
                manifest_file_diffs.append(k)
        if file_manifest.get("oracleVersion") != current_manifest["oracleVersion"]:
            manifest_file_diffs.append(
                f"oracleVersion({file_manifest.get('oracleVersion')} != {current_manifest['oracleVersion']})"
            )

    aligned_runs = 0
    mismatched_runs: list[dict[str, Any]] = []
    by_suite_status: dict[str, dict[str, int]] = {}

    for r in runs:
        sid = str(r.get("suiteId") or "")
        tid = str(r.get("taskId") or "")
        by_suite_status.setdefault(sid, {"total": 0, "aligned": 0, "mismatched": 0})
        by_suite_status[sid]["total"] += 1

        cur = task_index.get((sid, tid))
        diffs: list[str] = []
        if cur is None:
            diffs.append(f"unknown_task:{sid}::{tid}")
        else:
            if r.get("query") and r.get("query") != cur["query"]:
                diffs.append(f"query_diff: run='{r.get('query')}' vs current='{cur['query']}'")
            if r.get("networkVariant") and r.get("networkVariant") != cur["networkVariant"]:
                diffs.append(f"variant_diff: {r.get('networkVariant')} vs {cur['networkVariant']}")
            if r.get("networkSha256") and cur.get("networkSha256") and r.get("networkSha256") != cur["networkSha256"]:
                diffs.append(f"network_sha_diff: {str(r.get('networkSha256'))[:12]} vs {str(cur['networkSha256'])[:12]}")
            if r.get("ramo") and r.get("ramo") != cur["ramo"]:
                diffs.append(f"ramo_diff: {r.get('ramo')} vs {cur['ramo']}")
            if r.get("taskSnapshotSha256") and r.get("taskSnapshotSha256") != cur["taskSnapshotSha256"]:
                diffs.append("task_snapshot_sha256_diff")

            verdict = r.get("verdict") if isinstance(r.get("verdict"), dict) else None
            if verdict is not None:
                run_exp_sum = verdict.get("expectedSummary")
                if run_exp_sum and run_exp_sum != cur["expectedSummary"]:
                    diffs.append(f"expected_ground_truth_diff: run='{run_exp_sum}' vs current='{cur['expectedSummary']}'")

                # If run passed under old benchmark, verify its extracted target/input still match current ground truth
                if verdict.get("overallCorrect") and verdict.get("mappingOk") is True:
                    cur_in = cur["evidence"] or cur["intervention"]
                    pred_in = r.get("predictedInput") or {}
                    if {str(k).lower(): str(v).lower() for k, v in pred_in.items()} != {
                        str(k).lower(): str(v).lower() for k, v in cur_in.items()
                    }:
                        diffs.append(f"input_vars_diff: run={pred_in} vs current={cur_in}")
                    pred_tgt = r.get("predictedTarget") or {}
                    cur_tgt = {cur["targetVariable"]: cur["targetState"]}
                    if {str(k).lower(): str(v).lower() for k, v in pred_tgt.items()} != {
                        str(k).lower(): str(v).lower() for k, v in cur_tgt.items()
                    }:
                        diffs.append(f"target_var_diff: run={pred_tgt} vs current={cur_tgt}")

                # Check non-binary pairwise contrast_state requirement (Li & Pearl 2024)
                if cur["ramo"] == "counterfactual" and cur.get("contrastState"):
                    tr = r.get("toolResult") if isinstance(r.get("toolResult"), dict) else {}
                    run_estimand = tr.get("estimand") or (tr.get("bounds") or {}).get("estimand")
                    if run_estimand != "PNS_nonbinary_pairwise":
                        diffs.append(
                            f"nonbinary_pns_estimand_stale: run estimand='{run_estimand}' "
                            f"vs required 'PNS_nonbinary_pairwise' (contrast={cur['contrastState']})"
                        )

        if diffs:
            by_suite_status[sid]["mismatched"] += 1
            mismatched_runs.append({
                "suiteId": sid,
                "taskId": tid,
                "model": r.get("model"),
                "strategyId": r.get("strategyId"),
                "diffs": diffs,
            })
        else:
            aligned_runs += 1
            by_suite_status[sid]["aligned"] += 1

    fully_aligned = manifest_match and len(mismatched_runs) == 0 and len(runs) > 0
    return {
        "file": str(path),
        "models": doc.get("models") or [],
        "totalRuns": len(runs),
        "alignedRuns": aligned_runs,
        "mismatchedRunsCount": len(mismatched_runs),
        "manifestPresent": manifest_present,
        "manifestMatch": manifest_match,
        "manifestFileDiffs": manifest_file_diffs,
        "bySuite": by_suite_status,
        "fullyAligned": fully_aligned,
        "status": "ALIGNED_CERTIFIED" if fully_aligned else "PRE_REALIGNMENT_STALE",
        "sampleMismatches": mismatched_runs[:15],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Audit NCAS campaign JSON files for cryptographic & ground-truth alignment."
    )
    parser.add_argument("files", nargs="+", help="One or more campaign JSON file paths.")
    parser.add_argument("--json", action="store_true", help="Output full JSON audit report.")
    args = parser.parse_args(argv)

    current_manifest = compute_benchmark_manifest()
    task_index = load_current_task_index()

    reports = [audit_campaign_file(Path(f), current_manifest, task_index) for f in args.files]
    all_aligned = all(r["fullyAligned"] for r in reports)

    if args.json:
        print(json.dumps({
            "currentManifest": current_manifest,
            "allAligned": all_aligned,
            "reports": reports,
        }, indent=2, ensure_ascii=False))
    else:
        print(f"Current certified benchmarkManifestSha256: {current_manifest['manifestSha256']}")
        print(f"Oracle version: {current_manifest['oracleVersion']} | PNS policy: {current_manifest['pnsNonBinaryPolicy']}")
        for rep in reports:
            print(
                f"\n[{rep['status']}] {rep['file']}\n"
                f"  models={rep['models']} | runs={rep['alignedRuns']}/{rep['totalRuns']} aligned | "
                f"manifestPresent={rep['manifestPresent']} manifestMatch={rep['manifestMatch']}"
            )
            for sid, st in sorted(rep["bySuite"].items()):
                print(f"    suite {sid:15s}: {st['aligned']:3d}/{st['total']:3d} aligned ({st['mismatched']} mismatched)")
            if rep["sampleMismatches"]:
                print("  Sample divergences:")
                for mm in rep["sampleMismatches"][:6]:
                    print(f"    - {mm['suiteId']} {mm['taskId']} ({mm['model']} {mm['strategyId']}): {mm['diffs'][0]}")

    return 0 if all_aligned else 1


if __name__ == "__main__":
    sys.exit(main())
