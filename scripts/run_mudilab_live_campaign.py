#!/usr/bin/env python3
"""Run paired live MUDILab campaigns via /api/mudilab/run across all 9 strategies (C0, A1-A2, B1-B6)."""
from __future__ import annotations

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.request
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
MUDILAB_DATA_ROOT = REPO_ROOT / "mudilab_sut" / "data"

BENCHMARK_TRACKED_FILES: dict[str, Path] = {
    "insurance/insurance_grafo.bif": MUDILAB_DATA_ROOT / "insurance" / "insurance_grafo.bif",
    "insurance/insurance_grafo_perturbato.bif": MUDILAB_DATA_ROOT / "insurance" / "insurance_grafo_perturbato.bif",
    "insurance/benchmark_161.csv": MUDILAB_DATA_ROOT / "insurance" / "benchmark_161.csv",
    "bnlearn/asia.bif": MUDILAB_DATA_ROOT / "bnlearn" / "asia.bif",
    "bnlearn/asia_perturbed.bif": MUDILAB_DATA_ROOT / "bnlearn" / "asia_perturbed.bif",
    "bnlearn/asia_benchmark.json": MUDILAB_DATA_ROOT / "bnlearn" / "asia_benchmark.json",
    "bnlearn/sachs.bif": MUDILAB_DATA_ROOT / "bnlearn" / "sachs.bif",
    "bnlearn/sachs_perturbed.bif": MUDILAB_DATA_ROOT / "bnlearn" / "sachs_perturbed.bif",
    "bnlearn/sachs_benchmark.json": MUDILAB_DATA_ROOT / "bnlearn" / "sachs_benchmark.json",
}


def _canonical_file_sha256(path: Path) -> str:
    """Hash text-based benchmark/code artifacts with LF-normalized line endings across OSes."""
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def compute_benchmark_manifest() -> dict[str, Any]:
    """Compute a deterministic SHA-256 manifest of all certified NCAS benchmark artifacts."""
    files: dict[str, str] = {}
    for rel_key, path in sorted(BENCHMARK_TRACKED_FILES.items()):
        if path.exists():
            files[rel_key] = _canonical_file_sha256(path)
    oracle_version = "mudilab-oracle/2.3.0"
    try:
        if str(REPO_ROOT) not in sys.path:
            sys.path.insert(0, str(REPO_ROOT))
        from mudilab_sut.fixed_core.evaluator import ORACLE_VERSION  # type: ignore
        oracle_version = str(ORACLE_VERSION)
    except Exception:
        pass
    core_payload = {
        "oracleVersion": oracle_version,
        "pnsNonBinaryPolicy": "li_pearl_2024_explicit_pairwise",
        "files": files,
    }
    manifest_sha = hashlib.sha256(
        json.dumps(core_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    return {
        **core_payload,
        "manifestSha256": manifest_sha,
    }


def _canon_opt_float(v: Any) -> float | None:
    if v is None:
        return None
    return float(v)


def build_task_snapshot(suite_id: str, task: dict[str, Any]) -> dict[str, Any]:
    """Canonical ground-truth snapshot of a single benchmark task for cryptographic traceability."""
    snap = {
        "suiteId": suite_id,
        "taskId": task.get("taskId"),
        "networkVariant": task.get("networkVariant"),
        "networkSha256": task.get("networkSha256"),
        "query": task.get("query"),
        "ramo": task.get("ramo"),
        "expectedLabel": task.get("expectedLabel"),
        "evidence": task.get("evidence") or {},
        "intervention": task.get("intervention") or {},
        "contrastState": task.get("contrastState") or None,
        "targetVariable": task.get("targetVariable"),
        "targetState": task.get("targetState"),
        "expectedProbability": _canon_opt_float(task.get("expectedProbability")),
        "expectedLower": _canon_opt_float(task.get("expectedLower")),
        "expectedUpper": _canon_opt_float(task.get("expectedUpper")),
        "expectedDecision": task.get("expectedDecision"),
        "oracleMethod": task.get("oracleMethod"),
    }
    snap_sha = hashlib.sha256(
        json.dumps(snap, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    snap["taskSnapshotSha256"] = snap_sha
    return snap

STRATEGIES = [
    "C0_direct_llm",
    "A1_llm_tools_fixed",
    "A2_llm_tools_typed",
    "B1_py_number_only",
    "B2_py_explained",
    "B3_py_single_pass",
    "B4_py_pgmpy_codegen",
    "B5_py_constrained_verified",
    "B6_py_energy_cascade",
]

STRATEGY_ALIASES: dict[str, str] = {
    "C0": "C0_direct_llm",
    "A1": "A1_llm_tools_fixed",
    "A2": "A2_llm_tools_typed",
    "B1": "B1_py_number_only",
    "B2": "B2_py_explained",
    "B3": "B3_py_single_pass",
    "B4": "B4_py_pgmpy_codegen",
    "B5": "B5_py_constrained_verified",
    "B6": "B6_py_energy_cascade",
}


def normalize_strategy_id(raw: str) -> str:
    key = raw.strip()
    return STRATEGY_ALIASES.get(key.upper(), key)


def normalize_split_name(raw: str | None) -> str:
    s = (raw or "all").strip().lower().replace("_", "-")
    if s in ("held-out", "heldout", "test"):
        return "held-out"
    if s == "dev":
        return "dev"
    return "all"


CODE_PROVENANCE_FILES: tuple[str, ...] = (
    "mudilab_sut/fixed_core/bif_engine.py",
    "mudilab_sut/fixed_core/evaluator.py",
    "mudilab_sut/fixed_core/causal_tool.py",
    "mudilab_sut/fixed_core/semantic_verifier.py",
    "mudilab_sut/fixed_core/independent_certifier.py",
    "mudilab_sut/fixed_core/bnlearn_generator.py",
    "src/server/mudilabService.ts",
    "scripts/run_mudilab_live_campaign.py",
)


def compute_code_provenance() -> dict[str, Any]:
    """Capture git commit, dirty state, and SHA-256 of core NCAS execution files."""
    git_commit: str | None = None
    git_dirty: bool | None = None
    try:
        cp = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if cp.returncode == 0:
            git_commit = cp.stdout.strip() or None
        st = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if st.returncode == 0:
            git_dirty = bool(st.stdout.strip())
    except Exception:
        pass
    file_hashes: dict[str, str] = {}
    for rel in CODE_PROVENANCE_FILES:
        p = REPO_ROOT / rel
        if p.exists():
            file_hashes[rel] = _canonical_file_sha256(p)
    bundle_sha = hashlib.sha256(
        json.dumps(file_hashes, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    return {
        "gitCommit": git_commit,
        "gitDirty": git_dirty,
        "codeBundleSha256": bundle_sha,
        "files": file_hashes,
    }


def probe_model_provenance(
    execution_target: str,
    models: list[str],
    ollama_host: str,
    llamacpp_host: str,
    use_llguidance: bool,
) -> dict[str, Any]:
    """Best-effort runtime model digest/GGUF metadata probe for campaign reproducibility."""
    info: dict[str, Any] = {
        "executionTarget": execution_target,
        "models": {},
    }
    if execution_target == "local_llamacpp":
        info["llamacppHost"] = llamacpp_host
        info["grammarBackend"] = "llguidance_lark" if use_llguidance else "native_gbnf_json_schema"
        try:
            raw = urllib.request.urlopen(f"{llamacpp_host.rstrip('/')}/props", timeout=5).read().decode("utf-8")
            props = json.loads(raw)
            info["llamacppProps"] = {
                "model_path": props.get("model_path") or props.get("default_generation_settings", {}).get("model"),
                "total_slots": props.get("total_slots"),
                "n_ctx": props.get("default_generation_settings", {}).get("n_ctx"),
                "build_info": props.get("build_info"),
            }
        except Exception:
            info["llamacppProps"] = None
    elif execution_target == "local_ollama":
        info["ollamaHost"] = ollama_host
        for m in models:
            try:
                req = urllib.request.Request(
                    f"{ollama_host.rstrip('/')}/api/show",
                    data=json.dumps({"name": m}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    meta = json.loads(resp.read().decode("utf-8"))
                details = meta.get("details") if isinstance(meta.get("details"), dict) else {}
                info["models"][m] = {
                    "family": details.get("family"),
                    "parameterSize": details.get("parameter_size"),
                    "quantizationLevel": details.get("quantization_level"),
                    "modifiedAt": meta.get("modified_at"),
                }
            except Exception:
                info["models"][m] = None
    return info

BRANCHES = ["cond_prob", "inter", "coherence", "counterfactual"]
DIFFICULTIES = ["L1_easy", "L2_medium", "L3_hard"]


def wilson_ci(k: int, n: int, z: float = 1.959963984540054) -> list[float] | None:
    if n <= 0:
        return None
    p = k / n
    denom = 1.0 + z * z / n
    center = (p + z * z / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + z * z / (4.0 * n)) / n)) / denom
    return [round(max(0.0, center - half), 4), round(min(1.0, center + half), 4)]


def mcnemar_exact_p(b: int, c: int) -> float:
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    p = sum(math.comb(n, i) * (0.5 ** n) for i in range(0, k + 1))
    return min(1.0, 2.0 * p)


_CONFUSABLE_COST_VARS = frozenset({
    "ThisCarCost",
    "CarValue",
    "OtherCarCost",
    "PropCost",
    "MedCost",
    "ILiCost",
})
_CONFUSABLE_SKILL_VARS = frozenset({"DrivQuality", "DrivingSkill", "SocioEcon"})
_BRANCH_DIFFICULTY_WEIGHT = {
    "cond_prob": 0,
    "inter": 1,
    "coherence": 2,
    "counterfactual": 3,
}
_DIFFICULTY_LABELS = {
    "L1_easy": "L1 Facile",
    "L2_medium": "L2 Medio",
    "L3_hard": "L3 Difficile",
}


def _classify_task_difficulty_fallback(task: dict[str, Any]) -> dict[str, Any]:
    ev = task.get("evidence") or {}
    iv = task.get("intervention") or {}
    target = str(task.get("targetVariable") or "")
    ramo = str(task.get("ramo") or "cond_prob")
    variant = str(task.get("networkVariant") or "base")
    vars_used = set(ev.keys()) | set(iv.keys()) | ({target} if target else set())
    cost_hits = len(vars_used & _CONFUSABLE_COST_VARS)
    skill_hits = len(vars_used & _CONFUSABLE_SKILL_VARS)
    score = _BRANCH_DIFFICULTY_WEIGHT.get(ramo, 1)
    if variant == "perturbed":
        score += 1
    if cost_hits >= 2:
        score += 2
    elif cost_hits == 1:
        score += 1
    elif skill_hits >= 1:
        score += 1
    tier = "L1_easy" if score <= 1 else ("L2_medium" if score <= 3 else "L3_hard")
    return {
        "difficulty": tier,
        "difficultyLabel": _DIFFICULTY_LABELS[tier],
        "difficultyScore": score,
    }


def filter_and_select_tasks(
    tasks: list[dict[str, Any]],
    per_branch_per_variant: int,
    difficulties: list[str] | None = None,
    by_difficulty: int = 0,
    split_filter: str = "all",
) -> list[dict[str, Any]]:
    """Pure task-selection helper supporting split isolation (dev / held-out / all) before stratified slicing."""
    norm_tasks = [t if t.get("difficulty") else {**t, **_classify_task_difficulty_fallback(t)} for t in tasks]

    norm_split = normalize_split_name(split_filter)
    if norm_split != "all":
        norm_tasks = [
            t for t in norm_tasks
            if normalize_split_name(str(t.get("split") or "")) == norm_split
        ]

    if difficulties and "all" not in difficulties:
        allowed = set(difficulties)
        norm_tasks = [t for t in norm_tasks if t.get("difficulty") in allowed]

    selected: list[dict[str, Any]] = []
    if by_difficulty > 0:
        tiers = [d for d in DIFFICULTIES if not difficulties or "all" in difficulties or d in difficulties]
        for tier in tiers:
            tier_pool = [t for t in norm_tasks if t.get("difficulty") == tier]
            tier_pool.sort(key=lambda t: (0 if t["taskId"] == "CP1" else 1, 0 if t["networkVariant"] == "base" else 1, t["taskId"]))
            picked_tier: list[dict[str, Any]] = []
            buckets = [
                [t for t in tier_pool if t["ramo"] == br]
                for br in BRANCHES
            ]
            idx = 0
            while len(picked_tier) < by_difficulty and len(picked_tier) < len(tier_pool):
                added = False
                for b in buckets:
                    if idx < len(b) and len(picked_tier) < by_difficulty:
                        picked_tier.append(b[idx])
                        added = True
                if not added:
                    break
                idx += 1
            selected.extend(picked_tier)
        return selected

    for ramo in BRANCHES:
        for variant in ("base", "perturbed"):
            pool = [t for t in norm_tasks if t["ramo"] == ramo and t["networkVariant"] == variant]
            # Keep CP1 first when available (in dev/all) for continuity with the reference query
            pool.sort(key=lambda t: (0 if t["taskId"] == "CP1" else 1, t["taskId"]))
            selected.extend(pool[:per_branch_per_variant])
    return selected


def select_stratified_tasks(
    base_url: str,
    suite_id: str,
    per_branch_per_variant: int,
    difficulties: list[str] | None = None,
    by_difficulty: int = 0,
    split_filter: str = "all",
) -> list[dict[str, Any]]:
    data = json.loads(urllib.request.urlopen(f"{base_url}/api/mudilab/suite/{suite_id}", timeout=20).read().decode())
    tasks = data["tasks"]
    if any(not t.get("difficulty") for t in tasks):
        print(
            f"Note: {base_url} served {suite_id} without 'difficulty' fields (old backend); computing L1/L2/L3 locally.",
            flush=True,
        )
    selected = filter_and_select_tasks(
        tasks,
        per_branch_per_variant=per_branch_per_variant,
        difficulties=difficulties,
        by_difficulty=by_difficulty,
        split_filter=split_filter,
    )
    expected_min = by_difficulty * len(DIFFICULTIES) if by_difficulty > 0 else per_branch_per_variant * len(BRANCHES) * 2
    if len(selected) < expected_min:
        print(
            f"Warning: {suite_id} (split={normalize_split_name(split_filter)}) returned {len(selected)} tasks "
            f"(requested up to {expected_min}).",
            flush=True,
        )
    return selected


def run_one(
    base_url: str,
    suite_id: str,
    task: dict[str, Any],
    strategy_id: str,
    provider: str,
    model: str,
    retries: int = 4,
    delay_s: float = 0.0,
    execution_target: str = "cloud_model",
    ollama_host: str = "http://localhost:11434",
    timeout_s: int = 60,
    cascade_model: str = "",
    llamacpp_host: str = "http://127.0.0.1:8081",
    use_llguidance: bool = True,
    capture_baseline_post: bool = False,
) -> dict[str, Any]:
    body_obj: dict[str, Any] = {
        "strategyId": strategy_id,
        "suiteId": suite_id,
        "networkVariant": task["networkVariant"],
        "query": task["query"],
        "executionTarget": execution_target,
        "model": model,
        "taskMeta": task,
        "captureBaselinePost": bool(capture_baseline_post),
    }
    if cascade_model:
        body_obj["cascadeModel"] = cascade_model
    if execution_target == "local_ollama":
        body_obj["ollamaHost"] = ollama_host
    elif execution_target == "local_llamacpp":
        body_obj["llamacppHost"] = llamacpp_host
        body_obj["useLlguidance"] = use_llguidance
    else:
        body_obj["cloudProvider"] = provider
    payload = json.dumps(body_obj).encode("utf-8")

    last_err = ""
    for attempt in range(retries):
        req = urllib.request.Request(
            f"{base_url}/api/mudilab/run",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                if delay_s > 0:
                    time.sleep(delay_s)
                return data
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")[:300]
            last_err = f"HTTP {exc.code}: {body}"
            body_l = body.lower()
            is_rate_limit = exc.code == 429 or "429" in body_l or "rate" in body_l
            is_transient_overload = (
                exc.code in (502, 503, 504)
                or "503" in body_l
                or "overload" in body_l
                or "queue max_wait_ms" in body_l
            )
            if (is_rate_limit or is_transient_overload) and attempt + 1 < retries:
                wait_s = (15.0 * (attempt + 1)) if (is_rate_limit or "queue max_wait_ms" in body_l or "overload" in body_l) else (3.0 * (attempt + 1))
                print(f"    retry {attempt + 1}/{retries - 1} ({task['taskId']} {strategy_id}) after {last_err[:95]} (sleep {wait_s:.0f}s)", flush=True)
                time.sleep(wait_s)
                continue
            break
        except Exception as exc:
            last_err = str(exc)
            is_timeout = "timed out" in last_err.lower() or "timeout" in last_err.lower()
            if not is_timeout and attempt + 1 < retries:
                print(f"    retry {attempt + 1}/{retries - 1} ({task['taskId']} {strategy_id}) after {last_err[:90]}", flush=True)
                time.sleep(2.5 * (attempt + 1))
                continue
            break

    return {
        "runId": f"err_{task['taskId']}_{strategy_id}",
        "executionStatus": "FAILED_BEFORE_INFERENCE",
        "scoringStatus": "NOT_SCORED",
        "errorReason": last_err,
        "strategyId": strategy_id,
        "track": "C0" if strategy_id == "C0_direct_llm" else ("A" if strategy_id.startswith("A") else "B"),
        "suiteId": suite_id,
        "networkVariant": task["networkVariant"],
        "model": model,
        "cloudProvider": provider,
        "taskId": task["taskId"],
        "ramo": task["ramo"],
        "difficulty": task.get("difficulty"),
        "difficultyLabel": task.get("difficultyLabel"),
        "difficultyScore": task.get("difficultyScore"),
        "verdict": None,
        "energy": None,
        "totalLatencyMs": None,
    }


def summarize_runs(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for r in runs:
        groups[(r["model"], r["strategyId"])].append(r)

    summaries: list[dict[str, Any]] = []
    for (model, strat), items in sorted(
        groups.items(),
        key=lambda kv: (kv[0][0], STRATEGIES.index(kv[0][1]) if kv[0][1] in STRATEGIES else 99),
    ):
        scored = [x for x in items if x.get("verdict") is not None]
        n = len(scored)
        correct = sum(1 for x in scored if x["verdict"].get("overallCorrect"))
        acc = (correct / n) if n else 0.0
        energies = [
            float(x["energy"]["grossJ"])
            for x in scored
            if isinstance(x.get("energy"), dict) and x["energy"].get("grossJ") is not None
        ]
        inc_energies = [
            float(x["energy"]["incrementalJ"])
            for x in scored
            if isinstance(x.get("energy"), dict) and x["energy"].get("incrementalJ") is not None
        ]
        lats = [float(x["totalLatencyMs"]) for x in scored if x.get("totalLatencyMs") is not None]
        tot_j = sum(energies)
        tot_inc_j = sum(inc_energies)
        ecpc = (tot_j / correct) if (correct > 0 and energies) else None
        ecpc_inc = (tot_inc_j / correct) if (correct > 0 and inc_energies) else None

        lbl_eval = [x for x in scored if x["verdict"].get("labelOk") is not None]
        map_eval = [x for x in scored if x["verdict"].get("mappingOk") is not None]
        tool_eval = [x for x in scored if x["verdict"].get("toolOk") is not None]
        lbl_ok = sum(1 for x in lbl_eval if x["verdict"]["labelOk"])
        map_ok = sum(1 for x in map_eval if x["verdict"]["mappingOk"])
        tool_inv = sum(
            1
            for x in scored
            if any(tc.get("name") in ("cau_inference", "pgmpy_sandbox") for tc in (x.get("toolCalls") or []))
        )

        by_branch: dict[str, Any] = {}
        for br in BRANCHES:
            sub = [x for x in scored if x.get("ramo") == br]
            sub_ok = sum(1 for x in sub if x["verdict"].get("overallCorrect"))
            by_branch[br] = {"n": len(sub), "correct": sub_ok, "accuracy": round(sub_ok / len(sub), 4) if sub else 0.0}

        by_var: dict[str, Any] = {}
        for var in ("base", "perturbed"):
            sub = [x for x in scored if x.get("networkVariant") == var]
            sub_ok = sum(1 for x in sub if x["verdict"].get("overallCorrect"))
            by_var[var] = {"n": len(sub), "correct": sub_ok, "accuracy": round(sub_ok / len(sub), 4) if sub else 0.0}

        by_diff: dict[str, Any] = {}
        for tier in DIFFICULTIES:
            sub = [x for x in scored if x.get("difficulty") == tier]
            if sub:
                sub_ok = sum(1 for x in sub if x["verdict"].get("overallCorrect"))
                by_diff[tier] = {"n": len(sub), "correct": sub_ok, "accuracy": round(sub_ok / len(sub), 4)}

        failures: dict[str, int] = defaultdict(int)
        for x in scored:
            cat = x["verdict"].get("failureCategory")
            if cat and cat != "none":
                failures[cat] += 1

        summaries.append({
            "model": model,
            "strategyId": strat,
            "attempts": len(items),
            "scored": n,
            "failedBeforeInference": len(items) - n,
            "correct": correct,
            "accuracy": round(acc, 4),
            "ci95": wilson_ci(correct, n),
            "labelAccuracy": round(lbl_ok / len(lbl_eval), 4) if lbl_eval else None,
            "mappingAccuracy": round(map_ok / len(map_eval), 4) if map_eval else None,
            "toolInvokeRate": round(tool_inv / n, 4) if (n and tool_eval) else 0.0,
            "meanEnergyJ": round(tot_j / len(energies), 2) if energies else None,
            "ecpcJ": round(ecpc, 2) if ecpc is not None else None,
            "ecpcIncrementalJ": round(ecpc_inc, 2) if ecpc_inc is not None else None,
            "meanLatencyMs": round(sum(lats) / len(lats), 1) if lats else None,
            "byBranch": by_branch,
            "byVariant": by_var,
            "byDifficulty": by_diff,
            "failures": dict(failures),
        })
    return summaries


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:3000")
    parser.add_argument("--suites", nargs="+", default=["insurance_161:2", "asia_bnlearn:1", "sachs_bnlearn:1"])
    parser.add_argument(
        "--split",
        choices=["all", "dev", "held-out"],
        default="all",
        help="Filter benchmark split before stratified sampling. Use --split held-out for confirmatory thesis validation.",
    )
    parser.add_argument("--difficulty", nargs="+", default=["all"], choices=["all", *DIFFICULTIES], help="Filter tasks by difficulty tier (L1_easy, L2_medium, L3_hard)")
    parser.add_argument("--by-difficulty", type=int, default=0, help="Sample N tasks per difficulty tier (overrides per-branch count)")
    parser.add_argument("--provider", default="cohere", help="Cloud provider (cohere, nvidia, openrouter, ...) or local_ollama / local_llamacpp")
    parser.add_argument("--target", choices=["auto", "cloud_model", "local_ollama", "local_llamacpp"], default="auto")
    parser.add_argument("--ollama-host", default="http://localhost:11434")
    parser.add_argument("--llamacpp-host", default="http://127.0.0.1:8081", help="Optional llama-server host for local_llamacpp (llguidance) micro-benchmark")
    parser.add_argument("--no-llguidance", action="store_true", help="Disable llguidance Lark grammar on local_llamacpp (use native llama-server json_schema GBNF)")
    parser.add_argument(
        "--baseline-v2-full",
        action="store_true",
        help="Capture full baseline-v2 (both pre-load and post-load idle baselines, drift %%, uncertainty, and session diagnostics) on local hardware runs.",
    )
    parser.add_argument("--models", nargs="+", default=["command-r7b-12-2024", "command-a-03-2025"])
    parser.add_argument("--cascade-model", default="", help="Optional fallback model for B6_py_energy_cascade (e.g. qwen3:14b)")
    parser.add_argument("--strategies", nargs="+", default=STRATEGIES, help="Subset of strategies to execute (supports aliases like B3, B5, C0)")
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--delay", type=float, default=3.0)
    parser.add_argument("--retries", type=int, default=2, help="Max attempts per run on transient errors (default 2)")
    parser.add_argument("--timeout", type=int, default=0, help="Per-run HTTP timeout in seconds (0=auto: 180s local, 180s cloud)")
    parser.add_argument("--max-jobs", type=int, default=0)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument(
        "--allow-stale-resume",
        action="store_true",
        help="Allow --resume even if benchmarkManifest or taskSnapshotSha256 differs (NOT recommended for thesis runs).",
    )
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    args.strategies = [normalize_strategy_id(s) for s in args.strategies]

    if args.target == "auto":
        prov_l = args.provider.lower()
        if prov_l in ("local", "ollama", "local_ollama"):
            execution_target = "local_ollama"
        elif prov_l in ("llamacpp", "llama_cpp", "llama_server", "local_llamacpp", "llguidance"):
            execution_target = "local_llamacpp"
        else:
            execution_target = "cloud_model"
    else:
        execution_target = args.target
    timeout_s = args.timeout if args.timeout > 0 else 180

    current_manifest = compute_benchmark_manifest()
    code_provenance = compute_code_provenance()
    model_provenance = probe_model_provenance(
        execution_target=execution_target,
        models=args.models,
        ollama_host=args.ollama_host,
        llamacpp_host=args.llamacpp_host,
        use_llguidance=not args.no_llguidance,
    )
    split_counts: dict[str, int] = defaultdict(int)
    suite_tasks: dict[str, list[dict[str, Any]]] = {}
    task_snapshots: dict[str, dict[str, Any]] = {}
    for spec in args.suites:
        sid, cnt_s = spec.split(":")
        tasks = select_stratified_tasks(
            args.base_url,
            sid,
            int(cnt_s),
            difficulties=args.difficulty,
            by_difficulty=args.by_difficulty,
            split_filter=args.split,
        )
        suite_tasks[sid] = tasks
        for t in tasks:
            sp = normalize_split_name(str(t.get("split") or "unknown")) if t.get("split") else "unknown"
            split_counts[sp] += 1
            snap = build_task_snapshot(sid, t)
            snap["split"] = t.get("split")
            task_snapshots[f"{sid}::{t['taskId']}"] = snap
    if args.split != "held-out" and split_counts.get("dev", 0) > 0:
        print(
            f"Note: selected task pool includes {split_counts['dev']} 'dev' task(s) "
            f"(splitCounts={dict(split_counts)}). Pass --split held-out for confirmatory held-out validation.",
            flush=True,
        )

    out_path = Path(args.out)
    existing_ok: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    if args.resume and out_path.exists():
        prev = json.loads(out_path.read_text(encoding="utf-8"))
        prev_manifest = prev.get("benchmarkManifest") if isinstance(prev.get("benchmarkManifest"), dict) else None
        prev_manifest_sha = prev_manifest.get("manifestSha256") if prev_manifest else None
        if prev_manifest_sha != current_manifest["manifestSha256"] and not args.allow_stale_resume:
            raise SystemExit(
                f"ABORT (--resume fail-closed): benchmarkManifest mismatch in {out_path}.\n"
                f"  cached manifestSha256 : {prev_manifest_sha}\n"
                f"  current manifestSha256: {current_manifest['manifestSha256']}\n"
                f"Re-run to a fresh --out file (recommended) or pass --allow-stale-resume explicitly."
            )
        stale_skipped = 0
        for r in prev.get("runs", []):
            if r.get("verdict") is not None and r.get("executionStatus") != "FAILED_BEFORE_INFERENCE":
                k = (r.get("suiteId", ""), r.get("taskId", ""), r.get("strategyId", ""), r.get("model", ""))
                snap = task_snapshots.get(f"{k[0]}::{k[1]}")
                if snap is not None and not args.allow_stale_resume:
                    if (
                        r.get("taskSnapshotSha256") != snap["taskSnapshotSha256"]
                        or r.get("query") != snap["query"]
                    ):
                        stale_skipped += 1
                        continue
                existing_ok[k] = r
        print(
            f"Resuming from {out_path}: keeping {len(existing_ok)} hash-verified runs "
            f"(skipped {stale_skipped} stale).",
            flush=True,
        )

    jobs: list[tuple[str, dict[str, Any], str, str]] = []
    for sid, tasks in suite_tasks.items():
        for model in args.models:
            for strat in args.strategies:
                for t in tasks:
                    k = (sid, t["taskId"], strat, model)
                    if k not in existing_ok:
                        jobs.append((sid, t, strat, model))

    if args.max_jobs > 0 and len(jobs) > args.max_jobs:
        print(f"Capping this batch to {args.max_jobs} of {len(jobs)} pending jobs.", flush=True)
        jobs = jobs[:args.max_jobs]

    def save_checkpoint(current_runs: list[dict[str, Any]], elapsed_s: float) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        summaries = summarize_runs(current_runs)
        all_models = sorted({r.get("model", "") for r in current_runs if r.get("model")}) or args.models
        paired: dict[str, Any] = {}
        for model in all_models:
            paired[model] = {}
            by_strat_task: dict[tuple[str, str, str], bool] = {}
            for r in current_runs:
                if r.get("model") == model and r.get("verdict") is not None:
                    by_strat_task[(r["strategyId"], r.get("suiteId", ""), r.get("taskId", ""))] = bool(r["verdict"].get("overallCorrect"))
            for s_a, s_b in [
                ("B3_py_single_pass", "A2_llm_tools_typed"),
                ("B1_py_number_only", "A2_llm_tools_typed"),
                ("B3_py_single_pass", "C0_direct_llm"),
                ("B1_py_number_only", "B2_py_explained"),
                ("B4_py_pgmpy_codegen", "B3_py_single_pass"),
                ("B4_py_pgmpy_codegen", "C0_direct_llm"),
                ("B5_py_constrained_verified", "B3_py_single_pass"),
                ("B5_py_constrained_verified", "B4_py_pgmpy_codegen"),
                ("B6_py_energy_cascade", "B3_py_single_pass"),
                ("B6_py_energy_cascade", "B5_py_constrained_verified"),
            ]:
                b_cnt = 0
                c_cnt = 0
                n_pairs = 0
                for (sid, tasks) in suite_tasks.items():
                    for t in tasks:
                        ka = (s_a, sid, t["taskId"])
                        kb = (s_b, sid, t["taskId"])
                        if ka in by_strat_task and kb in by_strat_task:
                            n_pairs += 1
                            if by_strat_task[ka] and not by_strat_task[kb]:
                                b_cnt += 1
                            elif not by_strat_task[ka] and by_strat_task[kb]:
                                c_cnt += 1
                paired[model][f"{s_a}_vs_{s_b}"] = {
                    "n_pairs": n_pairs,
                    "a_only": b_cnt,
                    "b_only": c_cnt,
                    "p_exact": round(mcnemar_exact_p(b_cnt, c_cnt), 6),
                }
        out_path.parent.mkdir(parents=True, exist_ok=True)
        doc = {
            "title": "MUDILab Live Experimental Campaign — C0, A1-A2, B1-B6 (Insurance + Asia + Sachs)",
            "provider": args.provider,
            "executionTarget": execution_target,
            "models": all_models,
            "cascadeModel": args.cascade_model or None,
            "splitFilter": args.split,
            "splitCounts": dict(split_counts),
            "baselineProtocol": "baseline_v2_pre_and_post" if args.baseline_v2_full else "baseline_v2_pre_only",
            "suites": {k: len(v) for k, v in suite_tasks.items()},
            "benchmarkManifest": current_manifest,
            "codeProvenance": code_provenance,
            "modelProvenance": model_provenance,
            "taskSnapshots": task_snapshots,
            "elapsedS": round(elapsed_s, 2),
            "summaries": summaries,
            "pairedMcNemar": paired,
            "runs": current_runs,
        }
        out_path.write_text(json.dumps(doc, indent=2, ensure_ascii=False), encoding="utf-8")
        return summaries, paired

    print(
        f"Running {len(jobs)} live runs (plus {len(existing_ok)} cached) | "
        f"split={args.split} ({dict(split_counts)}) | "
        f"baseline={'pre+post' if args.baseline_v2_full else 'pre-only'} | "
        f"manifestSha256={current_manifest['manifestSha256'][:12]}...",
        flush=True,
    )
    t0 = time.perf_counter()
    new_runs: list[dict[str, Any]] = []
    if args.workers <= 1:
        for idx, (sid, task, strat, model) in enumerate(jobs, start=1):
            res = run_one(
                args.base_url, sid, task, strat, args.provider, model,
                retries=args.retries, delay_s=args.delay, execution_target=execution_target,
                ollama_host=args.ollama_host, timeout_s=timeout_s,
                cascade_model=args.cascade_model,
                llamacpp_host=args.llamacpp_host,
                use_llguidance=not args.no_llguidance,
                capture_baseline_post=args.baseline_v2_full,
            )
            snap = task_snapshots.get(f"{sid}::{task['taskId']}")
            if snap:
                res["taskSnapshotSha256"] = snap["taskSnapshotSha256"]
                res["benchmarkManifestSha256"] = current_manifest["manifestSha256"]
            res["split"] = task.get("split")
            new_runs.append(res)
            ok_flag = res.get("verdict") is not None
            corr_flag = bool(res.get("verdict", {}).get("overallCorrect")) if ok_flag else False
            esc_flag = " [CASCADE->ESC]" if res.get("cascadeEscalated") else ""
            print(f"  [{idx}/{len(jobs)}] {sid} {task['taskId']} {strat} {model} -> ok={ok_flag} corr={corr_flag}{esc_flag} ({time.perf_counter() - t0:.1f}s)", flush=True)
            save_checkpoint(list(existing_ok.values()) + new_runs, time.perf_counter() - t0)
    else:
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futs = {
                pool.submit(
                    run_one, args.base_url, sid, task, strat, args.provider, model,
                    args.retries, args.delay, execution_target, args.ollama_host, timeout_s,
                    args.cascade_model, args.llamacpp_host, not args.no_llguidance,
                    args.baseline_v2_full,
                ): (sid, task["taskId"], task.get("split"), strat, model)
                for sid, task, strat, model in jobs
            }
            done = 0
            for fut in as_completed(futs):
                sid_f, tid_f, split_f, _, _ = futs[fut]
                res = fut.result()
                snap = task_snapshots.get(f"{sid_f}::{tid_f}")
                if snap:
                    res["taskSnapshotSha256"] = snap["taskSnapshotSha256"]
                    res["benchmarkManifestSha256"] = current_manifest["manifestSha256"]
                res["split"] = split_f
                new_runs.append(res)
                done += 1
                if done % 5 == 0 or done == len(jobs):
                    save_checkpoint(list(existing_ok.values()) + new_runs, time.perf_counter() - t0)
                if done % 10 == 0 or done == len(jobs):
                    ok_cnt = sum(1 for r in new_runs if r.get("verdict") is not None)
                    print(f"  Progress: {done}/{len(jobs)} (ok={ok_cnt}, elapsed={time.perf_counter() - t0:.1f}s)", flush=True)

    runs = list(existing_ok.values()) + new_runs
    summaries, _ = save_checkpoint(runs, time.perf_counter() - t0)
    print(f"Saved {len(runs)} runs to {out_path} in {round(time.perf_counter() - t0, 2)}s")
    for s in summaries:
        print(
            f"  {s['model']:20s} | {s['strategyId']:18s} | {s['correct']:2d}/{s['scored']:2d} ({s['accuracy']*100:5.1f}%) "
            f"| fail={s['failedBeforeInference']:2d} | ECPC={str(s['ecpcJ']):>7s} J | meanE={str(s['meanEnergyJ']):>6s} J | lat={str(s['meanLatencyMs']):>7s} ms "
            f"| base={s['byVariant']['base']['accuracy']*100:4.0f}% pert={s['byVariant']['perturbed']['accuracy']*100:4.0f}%"
        )


if __name__ == "__main__":
    main()
