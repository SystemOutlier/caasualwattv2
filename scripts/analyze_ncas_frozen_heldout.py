#!/usr/bin/env python3
"""Deterministic frozen-dataset statistical & metrological analyzer for NCAS held-out campaigns.

Reads the 3 cryptographically certified held-out Windows 11 local campaigns:
  1. docs/results/ncas_heldout_paired_b3_b5_qwen35_4b_v2.json (Ollama B3 vs B5, n=64)
  2. docs/results/ncas_heldout_b5_gbnf_qwen35_4b.json         (llama-server native GBNF, n=32)
  3. docs/results/ncas_heldout_b5_llguidance_qwen35_4b.json   (llama-server llguidance Lark, n=32)

Computes exact overall & VALID-only metrics, Wilson 95% CIs, paired exact McNemar tests,
paired Wilcoxon signed-rank tests (pure Python, zero external SciPy dependency),
baseline-v2 metrology diagnostics, failure forensics, and cryptographic provenance,
writing docs/results/ncas_frozen_heldout_summary.json.
"""

from __future__ import annotations

import hashlib
import json
import math
import statistics
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent

CAMPAIGNS = {
    "ollama_paired": ROOT / "docs/results/ncas_heldout_paired_b3_b5_qwen35_4b_v2.json",
    "llamacpp_gbnf": ROOT / "docs/results/ncas_heldout_b5_gbnf_qwen35_4b.json",
    "llamacpp_llguidance": ROOT / "docs/results/ncas_heldout_b5_llguidance_qwen35_4b.json",
}

OUT_JSON = ROOT / "docs/results/ncas_frozen_heldout_summary.json"


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def wilson_ci95(k: int, n: int) -> tuple[float, float]:
    if n <= 0:
        return (0.0, 0.0)
    z = 1.959963984540054
    p = k / n
    denom = 1.0 + (z * z) / n
    center = (p + (z * z) / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * n)) / n)) / denom
    return (max(0.0, center - half) * 100.0, min(1.0, center + half) * 100.0)


def exact_mcnemar_two_sided(b: int, c: int) -> float:
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    # Exact binomial two-sided p-value with p=0.5
    tail = sum(math.comb(n, i) for i in range(k + 1)) / (2.0 ** n)
    return min(1.0, 2.0 * tail)


def quantile(vals: list[float], q: float) -> float | None:
    if not vals:
        return None
    sv = sorted(vals)
    if len(sv) == 1:
        return sv[0]
    pos = (len(sv) - 1) * q
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return sv[lo]
    return sv[lo] + (sv[hi] - sv[lo]) * (pos - lo)


def wilcoxon_signed_rank(xs: list[float], ys: list[float]) -> dict[str, Any]:
    """Paired two-sided Wilcoxon signed-rank test on diffs = (y - x).
    Uses exact enumeration for n_nonzero <= 20 and normal approx with tie & continuity correction otherwise.
    Also computes exact normal z-score and Hodges-Lehmann / median paired diff.
    """
    assert len(xs) == len(ys)
    diffs = [y - x for x, y in zip(xs, ys)]
    nz = [d for d in diffs if abs(d) > 1e-12]
    n_nz = len(nz)
    if n_nz == 0:
        return {
            "nPairs": len(diffs),
            "nNonZero": 0,
            "wPlus": 0.0,
            "wMinus": 0.0,
            "wStat": 0.0,
            "pTwoSided": 1.0,
            "medianDiff": 0.0,
            "meanDiff": 0.0,
            "method": "degenerate_zero_diffs",
        }

    abs_vals = sorted((abs(d), i) for i, d in enumerate(nz))
    ranks = [0.0] * n_nz
    tie_counts: list[int] = []
    idx = 0
    while idx < n_nz:
        j = idx
        while j + 1 < n_nz and abs(abs_vals[j + 1][0] - abs_vals[idx][0]) <= 1e-12:
            j += 1
        avg_rank = (idx + 1 + j + 1) / 2.0
        tie_len = j - idx + 1
        if tie_len > 1:
            tie_counts.append(tie_len)
        for k in range(idx, j + 1):
            ranks[abs_vals[k][1]] = avg_rank
        idx = j + 1

    w_plus = sum(r for d, r in zip(nz, ranks) if d > 0)
    w_minus = sum(r for d, r in zip(nz, ranks) if d < 0)
    w_stat = min(w_plus, w_minus)

    # Normal approximation with tie correction (standard for n > 20; also check exact if n <= 20 and no ties)
    mean_w = n_nz * (n_nz + 1) / 4.0
    var_w = n_nz * (n_nz + 1) * (2 * n_nz + 1) / 24.0
    tie_corr = sum(t * t * t - t for t in tie_counts) / 48.0
    var_w -= tie_corr
    sd_w = math.sqrt(max(var_w, 1e-15))
    # Continuity-corrected z
    z = (abs(w_plus - mean_w) - 0.5) / sd_w if abs(w_plus - mean_w) > 0.5 else 0.0
    p_norm = math.erfc(z / math.sqrt(2.0))

    method = "normal_approx_cc"
    p_val = p_norm
    if n_nz <= 20 and not tie_counts:
        # Exact DP for sum of subset of {1..n_nz}
        max_s = n_nz * (n_nz + 1) // 2
        dp = [0] * (max_s + 1)
        dp[0] = 1
        for r in range(1, n_nz + 1):
            for s in range(max_s, r - 1, -1):
                dp[s] += dp[s - r]
        w_int = int(round(w_stat))
        p_exact = min(1.0, 2.0 * sum(dp[: w_int + 1]) / (2 ** n_nz))
        p_val = p_exact
        method = "exact"

    return {
        "nPairs": len(diffs),
        "nNonZero": n_nz,
        "wPlus": round(w_plus, 3),
        "wMinus": round(w_minus, 3),
        "wStat": round(w_stat, 3),
        "zScore": round(z, 4),
        "pTwoSided": p_val,
        "medianDiff": round(statistics.median(diffs), 4),
        "meanDiff": round(statistics.mean(diffs), 4),
        "q1Diff": round(quantile(diffs, 0.25) or 0.0, 4),
        "q3Diff": round(quantile(diffs, 0.75) or 0.0, 4),
        "method": method,
    }


def summarize_energy_subset(runs: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(runs)
    if n == 0:
        return {"n": 0}
    correct = sum(1 for r in runs if (r.get("verdict") or {}).get("overallCorrect"))
    acc = (correct / n) * 100.0
    ci_lo, ci_hi = wilson_ci95(correct, n)

    gross = [float(r["energy"]["grossJ"]) for r in runs if r.get("energy", {}).get("grossJ") is not None]
    inc = [float(r["energy"]["incrementalJ"]) for r in runs if r.get("energy", {}).get("incrementalJ") is not None]
    lat_s = [float(r["totalLatencyMs"]) / 1000.0 for r in runs if r.get("totalLatencyMs") is not None]
    ptok = [int(r.get("totalPromptTokens") or 0) for r in runs]
    ctok = [int(r.get("totalCompletionTokens") or 0) for r in runs]

    sum_gross = sum(gross)
    sum_inc = sum(inc)
    ecpc_gross = (sum_gross / correct) if correct > 0 else None
    ecpc_inc = (sum_inc / correct) if correct > 0 else None

    return {
        "n": n,
        "correct": correct,
        "accuracyPct": round(acc, 2),
        "wilson95LowPct": round(ci_lo, 2),
        "wilson95HighPct": round(ci_hi, 2),
        "totalGrossJ": round(sum_gross, 2),
        "totalIncJ": round(sum_inc, 2),
        "meanGrossJ": round(statistics.mean(gross), 2) if gross else None,
        "medianGrossJ": round(statistics.median(gross), 2) if gross else None,
        "q1GrossJ": round(quantile(gross, 0.25) or 0.0, 2) if gross else None,
        "q3GrossJ": round(quantile(gross, 0.75) or 0.0, 2) if gross else None,
        "minGrossJ": round(min(gross), 2) if gross else None,
        "maxGrossJ": round(max(gross), 2) if gross else None,
        "meanIncJ": round(statistics.mean(inc), 2) if inc else None,
        "medianIncJ": round(statistics.median(inc), 2) if inc else None,
        "q1IncJ": round(quantile(inc, 0.25) or 0.0, 2) if inc else None,
        "q3IncJ": round(quantile(inc, 0.75) or 0.0, 2) if inc else None,
        "ecpcGrossJ": round(ecpc_gross, 2) if ecpc_gross is not None else None,
        "ecpcIncJ": round(ecpc_inc, 2) if ecpc_inc is not None else None,
        "meanLatencyS": round(statistics.mean(lat_s), 2) if lat_s else None,
        "medianLatencyS": round(statistics.median(lat_s), 2) if lat_s else None,
        "q1LatencyS": round(quantile(lat_s, 0.25) or 0.0, 2) if lat_s else None,
        "q3LatencyS": round(quantile(lat_s, 0.75) or 0.0, 2) if lat_s else None,
        "meanPromptTokens": round(statistics.mean(ptok), 1) if ptok else None,
        "meanCompletionTokens": round(statistics.mean(ctok), 1) if ctok else None,
        "medianCompletionTokens": round(statistics.median(ctok), 1) if ctok else None,
        "maxCompletionTokens": max(ctok) if ctok else None,
    }


def analyze_strategy_runs(label: str, runs: list[dict[str, Any]]) -> dict[str, Any]:
    n = len(runs)
    overall = summarize_energy_subset(runs)

    valid_runs = [r for r in runs if (r.get("energy") or {}).get("qualityBadge") == "VALID"]
    uncertain_runs = [r for r in runs if (r.get("energy") or {}).get("qualityBadge") == "UNCERTAIN"]
    unavail_runs = [r for r in runs if (r.get("energy") or {}).get("qualityBadge") == "UNAVAILABLE"]

    lbl_ok = sum(1 for r in runs if (r.get("verdict") or {}).get("labelOk") is True)
    map_ok = sum(1 for r in runs if (r.get("verdict") or {}).get("mappingOk") is True)

    # Repairs
    repair_runs = 0
    total_repair_steps = 0
    for r in runs:
        steps = r.get("steps") or []
        rsteps = [s for s in steps if "repair" in str(s.get("name", "")).lower()]
        if rsteps:
            repair_runs += 1
            total_repair_steps += len(rsteps)

    # Metrology baseline-v2 diagnostics
    pre_w = [float(r["energy"]["preMedianW"]) for r in runs if r.get("energy", {}).get("preMedianW") is not None]
    post_w = [float(r["energy"]["postMedianW"]) for r in runs if r.get("energy", {}).get("postMedianW") is not None]
    pre_cv = [float(r["energy"]["preCvPercent"]) for r in runs if r.get("energy", {}).get("preCvPercent") is not None]
    post_cv = [float(r["energy"]["postCvPercent"]) for r in runs if r.get("energy", {}).get("postCvPercent") is not None]
    drift = [float(r["energy"]["driftPercent"]) for r in runs if r.get("energy", {}).get("driftPercent") is not None]
    abs_drift = [abs(x) for x in drift]
    part_bound = [
        float(r["energy"]["uncertaintyBudget"]["partial_baseline_conservative_bound_j"])
        for r in runs
        if (r.get("energy", {}).get("uncertaintyBudget") or {}).get("partial_baseline_conservative_bound_j") is not None
    ]
    reason_counts = Counter()
    for r in uncertain_runs:
        rs = (r.get("energy") or {}).get("reasons") or []
        if not rs:
            reason_counts["unspecified"] += 1
        else:
            for item in rs:
                key = str(item).split(" (")[0]
                reason_counts[key] += 1

    # Breakdowns
    by_suite: dict[str, Any] = {}
    for s in sorted({r["suiteId"] for r in runs}):
        sub = [r for r in runs if r["suiteId"] == s]
        by_suite[s] = summarize_energy_subset(sub)

    by_branch: dict[str, Any] = {}
    for br in ["cond_prob", "inter", "coherence", "counterfactual"]:
        sub = [r for r in runs if r["ramo"] == br]
        if sub:
            by_branch[br] = summarize_energy_subset(sub)

    by_variant: dict[str, Any] = {}
    for v in ["base", "perturbed"]:
        sub = [r for r in runs if r["networkVariant"] == v]
        if sub:
            by_variant[v] = summarize_energy_subset(sub)

    failures = []
    for r in runs:
        v = r.get("verdict") or {}
        if not v.get("overallCorrect"):
            failures.append({
                "taskId": r["taskId"],
                "suiteId": r["suiteId"],
                "ramo": r["ramo"],
                "networkVariant": r["networkVariant"],
                "failureCategory": v.get("failureCategory"),
                "labelOk": v.get("labelOk"),
                "mappingOk": v.get("mappingOk"),
                "toolOk": v.get("toolOk"),
                "numberOk": v.get("numberOk"),
                "predictedLabel": r.get("predictedLabel"),
                "predictedTarget": r.get("predictedTarget"),
                "predictedInput": r.get("predictedInput"),
                "adjustments": r.get("adjustments"),
                "notes": v.get("notes"),
                "grossJ": r.get("energy", {}).get("grossJ"),
                "qualityBadge": r.get("energy", {}).get("qualityBadge"),
            })

    return {
        "label": label,
        "overall": overall,
        "labelAccuracyPct": round((lbl_ok / n) * 100.0, 2) if n else 0.0,
        "mappingAccuracyPct": round((map_ok / n) * 100.0, 2) if n else 0.0,
        "repairRuns": repair_runs,
        "totalRepairSteps": total_repair_steps,
        "qualityCounts": {
            "VALID": len(valid_runs),
            "UNCERTAIN": len(uncertain_runs),
            "UNAVAILABLE": len(unavail_runs),
            "validPct": round((len(valid_runs) / n) * 100.0, 2) if n else 0.0,
        },
        "validOnly": summarize_energy_subset(valid_runs),
        "metrology": {
            "nWithPre": len(pre_w),
            "nWithPost": len(post_w),
            "nWithDrift": len(drift),
            "medianPreW": round(statistics.median(pre_w), 2) if pre_w else None,
            "medianPostW": round(statistics.median(post_w), 2) if post_w else None,
            "medianPreCvPct": round(statistics.median(pre_cv), 2) if pre_cv else None,
            "medianPostCvPct": round(statistics.median(post_cv), 2) if post_cv else None,
            "medianAbsDriftPct": round(statistics.median(abs_drift), 2) if abs_drift else None,
            "maxAbsDriftPct": round(max(abs_drift), 2) if abs_drift else None,
            "medianPartialBaselineBoundJ": round(statistics.median(part_bound), 2) if part_bound else None,
            "maxPartialBaselineBoundJ": round(max(part_bound), 2) if part_bound else None,
            "uncertainReasons": dict(reason_counts),
        },
        "bySuite": by_suite,
        "byBranch": by_branch,
        "byVariant": by_variant,
        "failures": failures,
    }


def paired_comparison(name: str, runs_a: list[dict[str, Any]], runs_b: list[dict[str, Any]]) -> dict[str, Any]:
    map_a = {r["taskId"]: r for r in runs_a}
    map_b = {r["taskId"]: r for r in runs_b}
    common_ids = sorted(set(map_a.keys()) & set(map_b.keys()))
    assert len(common_ids) == 32, f"Expected 32 paired tasks for {name}, got {len(common_ids)}"

    both_ok = a_only = b_only = both_fail = 0
    a_gross, b_gross = [], []
    a_inc, b_inc = [], []
    a_lat, b_lat = [], []
    a_tok, b_tok = [], []

    v_a_gross, v_b_gross = [], []
    v_a_inc, v_b_inc = [], []
    v_a_lat, v_b_lat = [], []

    for tid in common_ids:
        ra, rb = map_a[tid], map_b[tid]
        oka = bool((ra.get("verdict") or {}).get("overallCorrect"))
        okb = bool((rb.get("verdict") or {}).get("overallCorrect"))
        if oka and okb:
            both_ok += 1
        elif oka and not okb:
            a_only += 1
        elif not oka and okb:
            b_only += 1
        else:
            both_fail += 1

        ga, gb = float(ra["energy"]["grossJ"]), float(rb["energy"]["grossJ"])
        ia, ib = float(ra["energy"]["incrementalJ"]), float(rb["energy"]["incrementalJ"])
        la, lb = float(ra["totalLatencyMs"]) / 1000.0, float(rb["totalLatencyMs"]) / 1000.0
        ta, tb = float(ra["totalCompletionTokens"]), float(rb["totalCompletionTokens"])

        a_gross.append(ga); b_gross.append(gb)
        a_inc.append(ia); b_inc.append(ib)
        a_lat.append(la); b_lat.append(lb)
        a_tok.append(ta); b_tok.append(tb)

        if ra["energy"].get("qualityBadge") == "VALID" and rb["energy"].get("qualityBadge") == "VALID":
            v_a_gross.append(ga); v_b_gross.append(gb)
            v_a_inc.append(ia); v_b_inc.append(ib)
            v_a_lat.append(la); v_b_lat.append(lb)

    mean_ga, mean_gb = statistics.mean(a_gross), statistics.mean(b_gross)
    mean_ia, mean_ib = statistics.mean(a_inc), statistics.mean(b_inc)
    mean_la, mean_lb = statistics.mean(a_lat), statistics.mean(b_lat)

    return {
        "comparison": name,
        "nPairs": len(common_ids),
        "mcnemar": {
            "bothCorrect": both_ok,
            "aOnlyCorrect": a_only,
            "bOnlyCorrect": b_only,
            "bothWrong": both_fail,
            "pExactTwoSided": round(exact_mcnemar_two_sided(b_only, a_only), 6),
        },
        "allPairs": {
            "grossJ": {
                "meanA": round(mean_ga, 2),
                "meanB": round(mean_gb, 2),
                "deltaPctBvsA": round((mean_gb - mean_ga) / mean_ga * 100.0, 2),
                "wilcoxon": wilcoxon_signed_rank(a_gross, b_gross),
            },
            "incrementalJ": {
                "meanA": round(mean_ia, 2),
                "meanB": round(mean_ib, 2),
                "deltaPctBvsA": round((mean_ib - mean_ia) / mean_ia * 100.0, 2),
                "wilcoxon": wilcoxon_signed_rank(a_inc, b_inc),
            },
            "latencyS": {
                "meanA": round(mean_la, 2),
                "meanB": round(mean_lb, 2),
                "deltaPctBvsA": round((mean_lb - mean_la) / mean_la * 100.0, 2),
                "wilcoxon": wilcoxon_signed_rank(a_lat, b_lat),
            },
            "completionTokens": {
                "meanA": round(statistics.mean(a_tok), 2),
                "meanB": round(statistics.mean(b_tok), 2),
                "wilcoxon": wilcoxon_signed_rank(a_tok, b_tok),
            },
        },
        "validIntersectionPairs": {
            "nValidPairs": len(v_a_gross),
            "grossJ": {
                "meanA": round(statistics.mean(v_a_gross), 2) if v_a_gross else None,
                "meanB": round(statistics.mean(v_b_gross), 2) if v_b_gross else None,
                "deltaPctBvsA": round((statistics.mean(v_b_gross) - statistics.mean(v_a_gross)) / statistics.mean(v_a_gross) * 100.0, 2) if v_a_gross else None,
                "wilcoxon": wilcoxon_signed_rank(v_a_gross, v_b_gross) if v_a_gross else None,
            },
            "incrementalJ": {
                "meanA": round(statistics.mean(v_a_inc), 2) if v_a_inc else None,
                "meanB": round(statistics.mean(v_b_inc), 2) if v_b_inc else None,
                "deltaPctBvsA": round((statistics.mean(v_b_inc) - statistics.mean(v_a_inc)) / statistics.mean(v_a_inc) * 100.0, 2) if v_a_inc else None,
                "wilcoxon": wilcoxon_signed_rank(v_a_inc, v_b_inc) if v_a_inc else None,
            },
            "latencyS": {
                "meanA": round(statistics.mean(v_a_lat), 2) if v_a_lat else None,
                "meanB": round(statistics.mean(v_b_lat), 2) if v_b_lat else None,
                "deltaPctBvsA": round((statistics.mean(v_b_lat) - statistics.mean(v_a_lat)) / statistics.mean(v_a_lat) * 100.0, 2) if v_a_lat else None,
                "wilcoxon": wilcoxon_signed_rank(v_a_lat, v_b_lat) if v_a_lat else None,
            },
        },
    }


def main() -> None:
    loaded = {k: json.loads(p.read_text(encoding="utf-8")) for k, p in CAMPAIGNS.items()}

    ollama_b3 = [r for r in loaded["ollama_paired"]["runs"] if r["strategyId"] == "B3_py_single_pass"]
    ollama_b5 = [r for r in loaded["ollama_paired"]["runs"] if r["strategyId"] == "B5_py_constrained_verified"]
    gbnf_b5 = [r for r in loaded["llamacpp_gbnf"]["runs"] if r["strategyId"] == "B5_py_constrained_verified"]
    llg_b5 = [r for r in loaded["llamacpp_llguidance"]["runs"] if r["strategyId"] == "B5_py_constrained_verified"]

    provenance = {}
    for k, p in CAMPAIGNS.items():
        d = loaded[k]
        r0 = d["runs"][0]
        provenance[k] = {
            "file": p.relative_to(ROOT).as_posix(),
            "fileSha256": sha256_file(p),
            "runsCount": len(d["runs"]),
            "splitFilter": d.get("splitFilter"),
            "splitCounts": d.get("splitCounts"),
            "baselineProtocol": d.get("baselineProtocol"),
            "oracleVersion": r0.get("oracleVersion"),
            "benchmarkManifestSha256": r0.get("benchmarkManifestSha256"),
            "codeProvenance": d.get("codeProvenance"),
            "modelProvenance": d.get("modelProvenance"),
            "counterId": (r0.get("energy") or {}).get("counterId"),
            "gateConfig": (r0.get("energy") or {}).get("gateConfig"),
            "elapsedS": d.get("elapsedS"),
        }

    arms = {
        "ollama_b3": analyze_strategy_runs("Qwen3.5 4B (Ollama B3)", ollama_b3),
        "ollama_b5": analyze_strategy_runs("Qwen3.5 4B (Ollama B5)", ollama_b5),
        "llamacpp_gbnf_b5": analyze_strategy_runs("Qwen3.5 4B (llama.cpp GBNF B5)", gbnf_b5),
        "llamacpp_llguidance_b5": analyze_strategy_runs("Qwen3.5 4B (llama.cpp llguidance B5)", llg_b5),
    }

    comparisons = {
        "ollama_b5_vs_b3": paired_comparison("Ollama B5 vs Ollama B3", ollama_b3, ollama_b5),
        "llamacpp_llg_vs_gbnf": paired_comparison("llama.cpp llguidance vs GBNF (B5)", gbnf_b5, llg_b5),
        "llamacpp_llg_vs_ollama_b5": paired_comparison("llama.cpp llguidance B5 vs Ollama B5", ollama_b5, llg_b5),
        "llamacpp_gbnf_vs_ollama_b5": paired_comparison("llama.cpp GBNF B5 vs Ollama B5", ollama_b5, gbnf_b5),
    }

    summary = {
        "schemaVersion": "ncas-frozen-heldout-summary/1.0",
        "benchmarkManifestSha256": provenance["ollama_paired"]["benchmarkManifestSha256"],
        "oracleVersion": provenance["ollama_paired"]["oracleVersion"],
        "totalHeldOutRuns": sum(len(d["runs"]) for d in loaded.values()),
        "nTasksPerArm": 32,
        "provenance": provenance,
        "arms": arms,
        "pairedComparisons": comparisons,
    }

    OUT_JSON.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"WROTE {OUT_JSON.relative_to(ROOT)}")

    # Print concise human-readable verification dump
    for arm_key, a in arms.items():
        o = a["overall"]
        v = a["validOnly"]
        q = a["qualityCounts"]
        m = a["metrology"]
        print(
            f"\n[{arm_key}] {a['label']}: {o['correct']}/{o['n']} ({o['accuracyPct']}%, Wilson [{o['wilson95LowPct']}-{o['wilson95HighPct']}%])"
            f" | Lbl={a['labelAccuracyPct']}% Map={a['mappingAccuracyPct']}% Rep={a['repairRuns']}"
        )
        print(
            f"  ALL : E_gross={o['meanGrossJ']} J (med {o['medianGrossJ']}, IQR {o['q1GrossJ']}-{o['q3GrossJ']}), "
            f"E_inc={o['meanIncJ']} J (med {o['medianIncJ']}), ECPC_g={o['ecpcGrossJ']} J, ECPC_i={o['ecpcIncJ']} J, "
            f"Lat={o['meanLatencyS']} s (med {o['medianLatencyS']}), TokOut={o['meanCompletionTokens']} (max {o['maxCompletionTokens']})"
        )
        print(
            f"  VALID ({q['VALID']}/{o['n']}={q['validPct']}%, UNC={q['UNCERTAIN']}, UNAV={q['UNAVAILABLE']}): "
            f"Acc={v['correct']}/{v['n']} ({v['accuracyPct']}%), E_gross={v['meanGrossJ']} J (med {v['medianGrossJ']}), "
            f"E_inc={v['meanIncJ']} J (med {v['medianIncJ']}), ECPC_g={v['ecpcGrossJ']} J, ECPC_i={v['ecpcIncJ']} J, Lat={v['meanLatencyS']} s"
        )
        print(
            f"  METR: preW={m['medianPreW']}W postW={m['medianPostW']}W preCV={m['medianPreCvPct']}% postCV={m['medianPostCvPct']}% "
            f"med|drift|={m['medianAbsDriftPct']}% max|drift|={m['maxAbsDriftPct']}% medBound={m['medianPartialBaselineBoundJ']}J reasons={m['uncertainReasons']}"
        )
        print(
            "  SUITES:",
            {k: f"{val['correct']}/{val['n']}" for k, val in a["bySuite"].items()},
            "BRANCHES:",
            {k: f"{val['correct']}/{val['n']}" for k, val in a["byBranch"].items()},
            "VARIANTS:",
            {k: f"{val['correct']}/{val['n']}" for k, val in a["byVariant"].items()},
        )
        if a["failures"]:
            print("  FAILURES:", [(f["taskId"], f["suiteId"], f["ramo"], f["failureCategory"]) for f in a["failures"]])

    print("\n=== PAIRED COMPARISONS ===")
    for ck, c in comparisons.items():
        mc = c["mcnemar"]
        ap = c["allPairs"]
        vp = c["validIntersectionPairs"]
        print(
            f"[{ck}] McNemar b={mc['bOnlyCorrect']} c={mc['aOnlyCorrect']} p={mc['pExactTwoSided']}"
            f" | ALL gross: {ap['grossJ']['meanA']}->{ap['grossJ']['meanB']} J ({ap['grossJ']['deltaPctBvsA']:+}%, Wilc p={ap['grossJ']['wilcoxon']['pTwoSided']:.5g}, medDiff={ap['grossJ']['wilcoxon']['medianDiff']} J)"
            f" | ALL inc: {ap['incrementalJ']['meanA']}->{ap['incrementalJ']['meanB']} J ({ap['incrementalJ']['deltaPctBvsA']:+}%, Wilc p={ap['incrementalJ']['wilcoxon']['pTwoSided']:.5g})"
            f" | ALL lat: {ap['latencyS']['meanA']}->{ap['latencyS']['meanB']} s ({ap['latencyS']['deltaPctBvsA']:+}%, Wilc p={ap['latencyS']['wilcoxon']['pTwoSided']:.5g})"
        )
        print(
            f"  VALID-INTERSECT (n={vp['nValidPairs']}): gross {vp['grossJ']['meanA']}->{vp['grossJ']['meanB']} J ({vp['grossJ']['deltaPctBvsA']:+}%, Wilc p={vp['grossJ']['wilcoxon']['pTwoSided']:.5g}, medDiff={vp['grossJ']['wilcoxon']['medianDiff']} J)"
            f" | inc {vp['incrementalJ']['meanA']}->{vp['incrementalJ']['meanB']} J ({vp['incrementalJ']['deltaPctBvsA']:+}%, Wilc p={vp['incrementalJ']['wilcoxon']['pTwoSided']:.5g})"
        )


if __name__ == "__main__":
    main()
