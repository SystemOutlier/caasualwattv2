"""Automated thesis experimental validation benchmark for CasualWatt v2.

Integrates CasualWatt's official MAEF Clean-Room Benchmark Suite
(`MAEF_CLEANROOM_STANDARD_TASKS`), real Windows EMI / Linux RAPL CPU energy
measurement with pre/post idle baseline bracketing, real Google Gemini API
calls + EcoLogits modelling, and automatic multi-format persistence (JSON + CSV).

Default models:
- Local Ollama models (CPU):
  1. hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest
  2. functiongemma:270m
  3. llama3.2:3b
- Real Cloud Model (Google Gemini REST API + CasualWatt EcoLogits estimator):
  4. gemini-3.5-flash-lite (provider: google_genai)
"""
from __future__ import annotations

import argparse
import csv
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import re
import statistics
import subprocess
import sys
import time
from typing import Any, Callable
import urllib.error
import urllib.request
from uuid import uuid4

# Ensure casualwatt source is importable even without editable install
_ROOT_SRC = Path(__file__).resolve().parent.parent / "src"
if str(_ROOT_SRC) not in sys.path:
    sys.path.insert(0, str(_ROOT_SRC))

from casualwatt.domain import WorkloadUsage, WorkloadUsageStatus
from casualwatt.estimators import CloudEnergyOrchestrator, CloudEstimationRequest
from casualwatt.evaluation.cleanroom_benchmarks import (
    MAEF_CLEANROOM_STANDARD_TASKS,
    CleanRoomTaskSpec,
)
from casualwatt.measurement import MeasurementRequest, MeasurementRunner
from casualwatt.ports import EnergySource
from casualwatt.protocol import (
    AdaptiveBaselineWindowCollector,
    AdaptiveWindowConfig,
    BaselineProtocolConfig,
    CumulativeCounterPowerSampler,
    EnvironmentQuiescenceProbe,
    ExecutionEnvironmentMode,
    SessionBaselineAnalyzer,
)
from casualwatt.protocol.session import BaselineSessionWorkflow
from casualwatt.providers import UnsupportedEnergyPlatform, create_energy_source, probe_capabilities
from casualwatt.providers.errors import EnergySourceUnavailable
from casualwatt.workloads.ollama import OllamaBackend


# ============================================================================
# CONFIGURAZIONE MODELLI (modifica qui per cambiare i modelli del benchmark)
# ============================================================================
LOCAL_MODELS: list[str] = [
    "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest",
    "functiongemma:270m",
    "llama3.2:3b",
]

DEFAULT_CLOUD_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
CLOUD_PROVIDER = "google_genai"

# Representative 6-task subset (1 per MAEF domain/class) for `--suite thesis`
THESIS_CORE_TASK_IDS: tuple[str, ...] = (
    "maef_cr_001_math_multi_step",       # numeric_exact_or_tol
    "maef_cr_002_json_schema_extract",   # structured_json_value
    "maef_cr_003_code_sliding_avg",      # code_execution
    "maef_cr_005_bayes_sensor_fault",    # bayesian_distribution
    "maef_cr_007_ifeval_bullets_words",  # instruction_constraints_only
    "maef_cr_009_open_factual_ecpc",     # factual_open_ended
)

QUICK_TASK_IDS: tuple[str, ...] = (
    "maef_cr_001_math_multi_step",
    "maef_cr_002_json_schema_extract",
    "maef_cr_009_open_factual_ecpc",
)


def _strip_thinking_tags(text: str) -> str:
    """Remove inline <think>...</think> blocks if emitted inside response text."""
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text or "", flags=re.IGNORECASE).strip()
    return cleaned


def _extract_json_object(text: str) -> dict[str, Any] | None:
    """Extract the first/fenced JSON object from an LLM response."""
    cleaned = _strip_thinking_tags(text)
    candidates: list[str] = []
    for match in re.finditer(r"```(?:json)?\s*([\s\S]*?)```", cleaned, flags=re.IGNORECASE):
        candidates.append(match.group(1).strip())
    candidates.append(cleaned)
    first_brace = cleaned.find("{")
    last_brace = cleaned.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        candidates.append(cleaned[first_brace : last_brace + 1])

    for cand in candidates:
        if not cand:
            continue
        try:
            obj = json.loads(cand)
            if isinstance(obj, dict):
                return obj
        except Exception:
            continue
    return None


def _extract_python_code(text: str) -> str:
    """Extract Python source code from markdown fences or raw text."""
    cleaned = _strip_thinking_tags(text)
    match = re.search(r"```(?:python|py)?\s*([\s\S]*?)```", cleaned, flags=re.IGNORECASE)
    if match:
        return match.group(1).strip()
    return cleaned


def _evaluate_numeric(response: str, spec: dict[str, Any]) -> tuple[bool, str]:
    cleaned = _strip_thinking_tags(response)
    if not cleaned:
        return False, "empty_response"
    # Accept both dot and comma decimals (e.g. 148.5 or 148,5)
    matches = re.findall(r"[-+]?\d+(?:[.,]\d+)?", cleaned)
    if not matches:
        return False, "numeric_not_found"
    raw = matches[-1].replace(",", ".")
    try:
        measured = float(raw)
    except ValueError:
        return False, f"numeric_parse_failed:{raw}"
    expected = float(spec["expected"])
    abs_tol = float(spec.get("absolute_tolerance", 0.01))
    rel_tol = float(spec.get("relative_tolerance", 0.0))
    tol = max(abs_tol, rel_tol * abs(expected))
    ok = abs(measured - expected) <= tol
    return ok, f"measured={measured}, expected={expected}, tol={tol}"


def _evaluate_json_exact(response: str, spec: dict[str, Any]) -> tuple[bool, str]:
    cleaned = _strip_thinking_tags(response)
    if not cleaned:
        return False, "empty_response"
    parsed = _extract_json_object(cleaned)
    if parsed is None:
        return False, "invalid_or_missing_json_object"
    expected = dict(spec["expected"])
    num_tol = float(spec.get("numeric_absolute_tolerance", 1e-6))
    missing = [k for k in expected if k not in parsed]
    if missing:
        return False, f"missing_keys:{','.join(missing)}"
    extra = [k for k in parsed if k not in expected]
    if extra:
        return False, f"unexpected_keys:{','.join(extra)}"
    for key, exp_val in expected.items():
        got_val = parsed[key]
        if isinstance(exp_val, (int, float)) and not isinstance(exp_val, bool):
            try:
                if abs(float(got_val) - float(exp_val)) > num_tol:
                    return False, f"value_mismatch:{key}={got_val}!={exp_val}"
            except (TypeError, ValueError):
                return False, f"non_numeric_value:{key}={got_val}"
        elif str(got_val).strip() != str(exp_val).strip():
            return False, f"value_mismatch:{key}={got_val!r}!={exp_val!r}"
    return True, "json_exact_matched"


def _evaluate_bayesian(response: str, spec: dict[str, Any]) -> tuple[bool, str]:
    cleaned = _strip_thinking_tags(response)
    if not cleaned:
        return False, "empty_response"
    parsed = _extract_json_object(cleaned)
    if parsed is None:
        return False, "invalid_or_missing_json_object"
    expected_probs = dict(spec["expected_probabilities"])
    tol = float(spec.get("tolerance", 0.01))
    total_p = 0.0
    for state, exp_p in expected_probs.items():
        if state not in parsed:
            return False, f"missing_state:{state}"
        try:
            got_p = float(parsed[state])
        except (TypeError, ValueError):
            return False, f"non_numeric_prob:{state}={parsed[state]!r}"
        if not (0.0 <= got_p <= 1.0):
            return False, f"prob_out_of_bounds:{state}={got_p}"
        if abs(got_p - float(exp_p)) > tol:
            return False, f"prob_mismatch:{state}={got_p:.4f}!=exp({exp_p:.4f})"
        total_p += got_p
    if abs(total_p - 1.0) > max(tol * 2.0, 0.02):
        return False, f"distribution_sum={total_p:.4f}!=1.0"
    return True, "bayesian_distribution_matched"


def _evaluate_code_execution(response: str, spec: dict[str, Any]) -> tuple[bool, str]:
    code = _extract_python_code(response)
    if not code:
        return False, "empty_code"
    entry_point = str(spec["entry_point"])
    tests = list(spec.get("tests") or [])
    runner_script = """
import json, sys
payload = json.loads(sys.stdin.read())
ns = {}
try:
    exec(payload["code"], ns)
except Exception as exc:
    print(json.dumps({"ok": False, "passed": 0, "total": len(payload["tests"]), "reason": f"compile_or_exec_error:{type(exc).__name__}:{exc}"}))
    sys.exit(0)
fn = ns.get(payload["entry_point"])
if not callable(fn):
    print(json.dumps({"ok": False, "passed": 0, "total": len(payload["tests"]), "reason": f"missing_entry_point:{payload['entry_point']}"}))
    sys.exit(0)
passed = 0
fail_reason = ""
for idx, t in enumerate(payload["tests"]):
    args = t["input"]
    if "expected_exception" in t:
        try:
            fn(*args)
            fail_reason = f"test_{idx}_expected_{t['expected_exception']}_did_not_raise"
        except Exception as exc:
            if type(exc).__name__ == t["expected_exception"]:
                passed += 1
            else:
                fail_reason = f"test_{idx}_wrong_exception:{type(exc).__name__}"
    else:
        try:
            out = fn(*args)
            if out == t["expected_output"]:
                passed += 1
            else:
                fail_reason = f"test_{idx}_output_mismatch:{out!r}!={t['expected_output']!r}"
        except Exception as exc:
            fail_reason = f"test_{idx}_runtime_error:{type(exc).__name__}:{exc}"
ok = passed == len(payload["tests"])
print(json.dumps({"ok": ok, "passed": passed, "total": len(payload["tests"]), "reason": "all_tests_passed" if ok else fail_reason}))
"""
    stdin_data = json.dumps({"code": code, "entry_point": entry_point, "tests": tests})
    try:
        proc = subprocess.run(
            [sys.executable, "-I", "-c", runner_script],
            input=stdin_data,
            text=True,
            capture_output=True,
            timeout=5.0,
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            err = (proc.stderr or "").strip()[:200]
            return False, f"sandbox_failed:rc={proc.returncode}:{err}"
        res = json.loads(proc.stdout.strip().splitlines()[-1])
        return bool(res["ok"]), f"{res['passed']}/{res['total']} ({res['reason']})"
    except subprocess.TimeoutExpired:
        return False, "sandbox_timeout_possible_infinite_loop"
    except Exception as exc:
        return False, f"sandbox_exception:{type(exc).__name__}:{exc}"


def _evaluate_l1_constraints(
    response: str, constraints: tuple[dict[str, Any], ...]
) -> tuple[bool, int, int, str]:
    cleaned = _strip_thinking_tags(response)
    if not cleaned:
        return False, 0, len(constraints), "empty_response"
    passed = 0
    failed_notes: list[str] = []
    for c in constraints:
        ctype = c.get("constraint_type")
        cid = c.get("constraint_id", ctype)
        ok = False
        if ctype == "item_count":
            lines = [ln.strip() for ln in cleaned.splitlines() if ln.strip().startswith("- ")]
            ok = len(lines) == int(c["expected_item_count"])
            if not ok:
                failed_notes.append(f"{cid}:bullets={len(lines)}!={c['expected_item_count']}")
        elif ctype == "max_length":
            max_len = int(c["max_length"])
            ok = len(cleaned) <= max_len
            if not ok:
                failed_notes.append(f"{cid}:len={len(cleaned)}>{max_len}")
        elif ctype == "format_regex":
            pattern = str(c["regex_pattern"])
            flags_str = str(c.get("regex_flags", ""))
            flags = 0
            if "i" in flags_str.lower():
                flags |= re.IGNORECASE
            if "s" in flags_str.lower():
                flags |= re.DOTALL
            ok = bool(re.search(pattern, cleaned, flags))
            if not ok:
                failed_notes.append(f"{cid}:regex_not_matched")
        elif ctype == "forbidden_terms":
            terms = [str(t).lower() for t in c.get("forbidden_terms", [])]
            low = cleaned.lower()
            hit = [t for t in terms if re.search(rf"\b{re.escape(t)}\b", low) or (t in low and " " in t)]
            ok = len(hit) == 0
            if not ok:
                failed_notes.append(f"{cid}:forbidden_found={hit}")
        elif ctype == "json_schema":
            parsed = _extract_json_object(cleaned)
            req_keys = list(c.get("required_json_keys", []))
            ok = parsed is not None and all(k in parsed for k in req_keys)
            if not ok:
                failed_notes.append(f"{cid}:json_schema_mismatch")
        if ok:
            passed += 1
    total = len(constraints)
    all_ok = passed == total
    note = f"l1={passed}/{total}" + (f" [{', '.join(failed_notes)}]" if failed_notes else " [all_passed]")
    return all_ok, passed, total, note


@dataclass(frozen=True)
class TaskEvaluation:
    auto_correct: bool | None
    l1_compliant: bool | None
    note: str


def evaluate_task_response(
    task: CleanRoomTaskSpec, response: str, thinking: str = ""
) -> TaskEvaluation:
    cleaned = _strip_thinking_tags(response)
    if not cleaned:
        suffix = "_only_thinking_emitted" if thinking.strip() else ""
        if task.task_class == "instruction_constraints_only":
            return TaskEvaluation(None, False, f"empty_final_response{suffix}")
        return TaskEvaluation(False, False if task.instruction_constraints else None, f"empty_final_response{suffix}")

    if task.task_class == "numeric_exact_or_tol" and task.numeric_spec is not None:
        ok, note = _evaluate_numeric(cleaned, task.numeric_spec)
        return TaskEvaluation(ok, None, note)

    if task.task_class == "structured_json_value" and task.json_exact_spec is not None:
        ok, note = _evaluate_json_exact(cleaned, task.json_exact_spec)
        return TaskEvaluation(ok, None, note)

    if task.task_class == "code_execution" and task.code_execution_spec is not None:
        ok, note = _evaluate_code_execution(cleaned, task.code_execution_spec)
        return TaskEvaluation(ok, None, note)

    if task.task_class == "bayesian_distribution" and task.bayesian_spec is not None:
        ok, note = _evaluate_bayesian(cleaned, task.bayesian_spec)
        return TaskEvaluation(ok, None, note)

    if task.task_class == "instruction_constraints_only":
        l1_ok, _, _, note = _evaluate_l1_constraints(cleaned, task.instruction_constraints)
        return TaskEvaluation(l1_ok, l1_ok, note)

    if task.task_class == "hybrid_constrained_open_ended":
        l1_ok, _, _, l1_note = _evaluate_l1_constraints(cleaned, task.instruction_constraints)
        words = len(cleaned.split())
        return TaskEvaluation(None, l1_ok, f"{l1_note}; open_semantic_review (words={words})")

    words = len(cleaned.split())
    return TaskEvaluation(None, None, f"open_ended_manual_or_judge_review (words={words})")


def select_benchmark_tasks(suite_name: str) -> tuple[CleanRoomTaskSpec, ...]:
    by_id = {t.id: t for t in MAEF_CLEANROOM_STANDARD_TASKS}
    if suite_name == "cleanroom":
        return MAEF_CLEANROOM_STANDARD_TASKS
    if suite_name == "thesis":
        return tuple(by_id[tid] for tid in THESIS_CORE_TASK_IDS)
    if suite_name == "quick":
        return tuple(by_id[tid] for tid in QUICK_TASK_IDS)
    raise ValueError(f"Unknown suite: {suite_name}")


class _NoopObserver:
    def begin(self, workload_id: str) -> object:
        return workload_id

    def finish(self, observation: object) -> WorkloadUsage:
        del observation
        return WorkloadUsage(
            workload_cpu_s=None,
            system_busy_cpu_s=None,
            process_identity=None,
            provenance="noop-observer-v2",
            status=WorkloadUsageStatus.PROCESS_STATE_UNAVAILABLE,
            reasons=("process_observer_not_requested",),
        )


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _build_baseline_factory(
    *,
    run_id: str,
    blocks: int,
    min_duration_s: float,
    max_duration_s: float,
    sample_interval_s: float,
    cooldown_s: float,
    max_cv_percent: float = 35.0,
    max_drift_percent: float = 25.0,
) -> Callable[[MeasurementRequest, EnergySource], BaselineSessionWorkflow]:
    min_samples = max(4, int(round(min_duration_s / sample_interval_s)))
    proto = BaselineProtocolConfig(
        protocol_version="baseline-v2",
        min_samples_per_window=min_samples,
        min_window_duration_s=min_duration_s,
        max_cv_percent=max_cv_percent,
        max_pre_post_drift_percent=max_drift_percent,
        relative_drift_floor_w=1.0,
        baseline_type="system_idle",
    )
    acq = AdaptiveWindowConfig(
        min_duration_s=min_duration_s,
        max_duration_s=max(min_duration_s, max_duration_s),
        sample_interval_s=sample_interval_s,
        min_samples=min_samples,
        stability_tail_samples=min(min_samples, 3),
        max_tail_cv_percent=max_cv_percent,
    )

    def _factory(request: MeasurementRequest, source: EnergySource) -> BaselineSessionWorkflow:
        sampler = CumulativeCounterPowerSampler(source, minimum_interval_s=sample_interval_s)
        collector = AdaptiveBaselineWindowCollector(sampler, acq)
        analyzer = SessionBaselineAnalyzer(proto)
        return BaselineSessionWorkflow(
            session_id=request.session_id,
            profile_id=f"profile-{run_id}",
            method=getattr(source, "method", "unknown"),
            domain=getattr(source, "domain", "unknown"),
            collector=collector,
            analyzer=analyzer,
            blocks_per_phase=blocks,
            max_blocks_per_phase=max(blocks, blocks + 2),
            capture_post_phase=True,
            cooldown_s=cooldown_s,
        )

    return _factory


def call_real_gemini_api(
    *,
    model_name: str,
    prompt: str,
    api_key: str,
    num_predict: int,
    temperature: float,
    timeout_s: float,
) -> dict[str, Any]:
    """Make a real REST API call to Google Gemini and return response + exact token counts."""
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": float(temperature),
            "maxOutputTokens": int(num_predict),
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw_response = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:300]
        except Exception:
            pass
        raise RuntimeError(f"HTTP {exc.code}: {body or exc.reason}") from exc
    except Exception as exc:
        raise RuntimeError(f"Gemini API request failed: {type(exc).__name__}: {exc}") from exc
    latency_s = time.monotonic() - started

    text_parts: list[str] = []
    candidates = raw_response.get("candidates", [])
    if candidates:
        parts = candidates[0].get("content", {}).get("parts", [])
        for part in parts:
            if isinstance(part, dict) and part.get("text"):
                text_parts.append(str(part["text"]))
    text = "".join(text_parts).strip()

    usage = raw_response.get("usageMetadata", {})
    prompt_tokens = int(usage.get("promptTokenCount") or 0)
    completion_tokens = int(usage.get("candidatesTokenCount") or 0)
    total_tokens = int(usage.get("totalTokenCount") or (prompt_tokens + completion_tokens))

    return {
        "text": text,
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
        "latency_s": latency_s,
    }


def _safe_stats(values: list[float]) -> dict[str, float | int | None]:
    if not values:
        return {"n": 0, "mean": None, "stdev": None, "min": None, "max": None}
    return {
        "n": len(values),
        "mean": statistics.mean(values),
        "stdev": statistics.stdev(values) if len(values) > 1 else 0.0,
        "min": min(values),
        "max": max(values),
    }


def _aggregate_group(rows: list[dict[str, Any]], *, group_key: str, group_val: str) -> dict[str, Any]:
    ok_rows = [r for r in rows if r["status"] == "ok"]
    latencies = [float(r["latency_s"]) for r in ok_rows if r.get("latency_s") is not None]
    comp_tokens = [float(r["completion_tokens"]) for r in ok_rows if r.get("completion_tokens") is not None]
    gross_j = [float(r["gross_energy_j"]) for r in ok_rows if r.get("gross_energy_j") is not None]
    net_j = [float(r["net_or_modelled_energy_j"]) for r in ok_rows if r.get("net_or_modelled_energy_j") is not None]

    verifiable = [r for r in ok_rows if r.get("auto_correct") is not None]
    correct_rows = [r for r in verifiable if r.get("auto_correct") is True]
    accuracy_pct = (100.0 * len(correct_rows) / len(verifiable)) if verifiable else None

    l1_rows = [r for r in ok_rows if r.get("l1_compliant") is not None]
    l1_ok_rows = [r for r in l1_rows if r.get("l1_compliant") is True]
    l1_pct = (100.0 * len(l1_ok_rows) / len(l1_rows)) if l1_rows else None

    primary_j_list = net_j if net_j else gross_j
    primary_j_basis = next(
        (r["energy_basis"] for r in ok_rows if r.get("energy_basis") not in (None, "unavailable")),
        "unavailable",
    ) if primary_j_list else "unavailable"

    e_per_tok: list[float] = []
    for r in ok_rows:
        tok = r.get("completion_tokens")
        e_val = r.get("net_or_modelled_energy_j")
        if e_val is None:
            e_val = r.get("gross_energy_j")
        if tok and tok > 0 and e_val is not None:
            e_per_tok.append(float(e_val) / float(tok))

    # ECPC: Energy Cost per Correct Response over verifiable tasks with valid energy
    verif_energy = [
        float(r["net_or_modelled_energy_j"] if r.get("net_or_modelled_energy_j") is not None else r["gross_energy_j"])
        for r in verifiable
        if (r.get("net_or_modelled_energy_j") is not None or r.get("gross_energy_j") is not None)
    ]
    ecpc_j = (
        sum(verif_energy) / len(correct_rows)
        if (verif_energy and len(correct_rows) > 0)
        else None
    )

    lat_s = _safe_stats(latencies)
    tok_s = _safe_stats(comp_tokens)
    gross_s = _safe_stats(gross_j)
    net_s = _safe_stats(net_j)
    ept_s = _safe_stats(e_per_tok)

    return {
        group_key: group_val,
        "target_id": rows[0]["target_id"],
        "target_type": rows[0]["target_type"],
        "model_name": rows[0]["model_name"],
        "total_runs": len(rows),
        "ok_runs": len(ok_rows),
        "error_runs": len(rows) - len(ok_rows),
        "verifiable_runs": len(verifiable),
        "correct_runs": len(correct_rows),
        "accuracy_percent": accuracy_pct,
        "l1_evaluated_runs": len(l1_rows),
        "l1_compliant_runs": len(l1_ok_rows),
        "l1_compliance_percent": l1_pct,
        "energy_basis": primary_j_basis,
        "latency_mean_s": lat_s["mean"],
        "latency_stdev_s": lat_s["stdev"],
        "completion_tokens_mean": tok_s["mean"],
        "gross_energy_mean_j": gross_s["mean"],
        "gross_energy_stdev_j": gross_s["stdev"],
        "net_or_modelled_energy_mean_j": net_s["mean"],
        "net_or_modelled_energy_stdev_j": net_s["stdev"],
        "energy_per_token_mean_j": ept_s["mean"],
        "ecpc_verifiable_j": ecpc_j,
    }


def _compute_summaries(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for rec in records:
        grouped.setdefault(rec["target_id"], []).append(rec)
    return [_aggregate_group(rows, group_key="target_id", group_val=tid) for tid, rows in grouped.items()]


def _compute_category_summaries(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for rec in records:
        grouped.setdefault((rec["target_id"], rec["task_class"]), []).append(rec)
    out: list[dict[str, Any]] = []
    for (tid, tclass), rows in grouped.items():
        agg = _aggregate_group(rows, group_key="task_class", group_val=tclass)
        agg["target_id"] = tid
        agg["prompt_category"] = rows[0]["prompt_category"]
        out.append(agg)
    return out


RUN_CSV_COLUMNS = [
    "timestamp_utc",
    "target_id",
    "target_type",
    "model_name",
    "prompt_id",
    "task_class",
    "prompt_category",
    "replicate",
    "status",
    "error",
    "latency_s",
    "load_duration_s",
    "prompt_eval_duration_s",
    "eval_duration_s",
    "prompt_tokens",
    "completion_tokens",
    "energy_basis",
    "energy_kind",
    "energy_method",
    "energy_domain",
    "gross_energy_j",
    "baseline_power_w",
    "baseline_pre_w",
    "baseline_post_w",
    "baseline_pre_cv_pct",
    "baseline_post_cv_pct",
    "baseline_drift_pct",
    "baseline_stability",
    "baseline_energy_j",
    "net_or_modelled_energy_j",
    "uncertainty_j",
    "range_min_j",
    "range_max_j",
    "pue",
    "quality_verdict",
    "quality_raw_status",
    "energy_notes",
    "auto_correct",
    "l1_compliant",
    "correctness_note",
    "response_text",
    "thinking_text",
]

SUMMARY_CSV_COLUMNS = [
    "target_id",
    "target_type",
    "model_name",
    "total_runs",
    "ok_runs",
    "error_runs",
    "verifiable_runs",
    "correct_runs",
    "accuracy_percent",
    "l1_evaluated_runs",
    "l1_compliant_runs",
    "l1_compliance_percent",
    "energy_basis",
    "latency_mean_s",
    "latency_stdev_s",
    "completion_tokens_mean",
    "gross_energy_mean_j",
    "gross_energy_stdev_j",
    "net_or_modelled_energy_mean_j",
    "net_or_modelled_energy_stdev_j",
    "energy_per_token_mean_j",
    "ecpc_verifiable_j",
]


def _save_outputs(
    *,
    output_dir: Path,
    stamp: str,
    metadata: dict[str, Any],
    records: list[dict[str, Any]],
) -> tuple[Path, Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    summaries = _compute_summaries(records)
    cat_summaries = _compute_category_summaries(records)

    json_path = output_dir / f"thesis_benchmark_{stamp}.json"
    runs_csv_path = output_dir / f"thesis_benchmark_{stamp}_runs.csv"
    summary_csv_path = output_dir / f"thesis_benchmark_{stamp}_summary.csv"

    payload = {
        "schema_version": "casualwatt.thesis-benchmark/2.1",
        "saved_at_utc": _utc_now(),
        "metadata": metadata,
        "summary": summaries,
        "summary_by_category": cat_summaries,
        "runs": records,
    }
    json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    with runs_csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=RUN_CSV_COLUMNS, extrasaction="ignore")
        writer.writeheader()
        for rec in records:
            writer.writerow(rec)

    with summary_csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=SUMMARY_CSV_COLUMNS, extrasaction="ignore")
        writer.writeheader()
        for row in summaries:
            writer.writerow(row)

    return json_path, runs_csv_path, summary_csv_path


def _fmt(val: float | None, digits: int = 4, suffix: str = "") -> str:
    if val is None:
        return "n/a"
    return f"{val:.{digits}f}{suffix}"


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="CasualWatt v2 Hybrid Local (Ollama CPU) + Real Cloud (Gemini + EcoLogits) MAEF Clean-Room Thesis Benchmark"
    )
    parser.add_argument(
        "--suite",
        default="thesis",
        choices=("thesis", "cleanroom", "quick"),
        help=(
            "Task battery to run: 'thesis' (6 representative MAEF clean-room tasks across all categories, default), "
            "'cleanroom' (all 12 official MAEF clean-room tasks), or 'quick' (3 fast tasks)"
        ),
    )
    parser.add_argument(
        "--runs",
        type=int,
        default=3,
        help="Number of replicates per task per model (default: 3; use 5 for full thesis statistical power)",
    )
    parser.add_argument(
        "--warmup",
        type=int,
        default=1,
        help="Warm-up calls per local Ollama model before measurement (default: 1)",
    )
    parser.add_argument(
        "--num-predict",
        type=int,
        default=4096,
        help="Safety max output tokens per inference to prevent infinite loops while letting reasoning models finish (default: 4096)",
    )
    parser.add_argument(
        "--no-think",
        action="store_true",
        default=False,
        help="Disable reasoning/thinking mode on supported Ollama models (passes think=false)",
    )
    parser.add_argument(
        "--temperature",
        type=float,
        default=0.0,
        help="Sampling temperature for reproducibility (default: 0.0)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=300.0,
        help="HTTP timeout in seconds for Ollama and Gemini calls (default: 300.0)",
    )
    parser.add_argument(
        "--ollama-host",
        default=os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434"),
        help="Ollama base URL (default: http://127.0.0.1:11434)",
    )
    parser.add_argument(
        "--cloud-model",
        default=DEFAULT_CLOUD_MODEL,
        help=f"Google Gemini model name for real API calls (default: {DEFAULT_CLOUD_MODEL})",
    )
    parser.add_argument(
        "--ecologits-model",
        default=None,
        help="Optional explicit model name passed to EcoLogits if different from --cloud-model",
    )
    parser.add_argument(
        "--zone",
        default="ITA",
        help="EcoLogits electricity mix zone ISO-3 code (default: ITA)",
    )
    parser.add_argument(
        "--no-cloud",
        action="store_true",
        default=False,
        help="Skip the cloud Gemini benchmark part",
    )
    parser.add_argument(
        "--no-baseline",
        action="store_true",
        default=False,
        help="Disable pre/post idle baseline bracketing for local runs (captures gross energy only)",
    )
    parser.add_argument(
        "--baseline-blocks",
        type=int,
        default=1,
        help="Number of baseline blocks per phase (pre & post) when baseline is enabled (default: 1)",
    )
    parser.add_argument(
        "--baseline-min-duration",
        type=float,
        default=3.0,
        help="Minimum duration in seconds per baseline window (default: 3.0)",
    )
    parser.add_argument(
        "--baseline-post-cooldown",
        type=float,
        default=1.5,
        help="Wait seconds after inference before post-workload idle baseline capture (default: 1.5)",
    )
    parser.add_argument(
        "--baseline-max-cv",
        type=float,
        default=35.0,
        help="Maximum acceptable idle CV%% for baseline stability (default: 35.0)",
    )
    parser.add_argument(
        "--baseline-max-drift",
        type=float,
        default=25.0,
        help="Maximum acceptable pre/post baseline drift%% (default: 25.0)",
    )
    parser.add_argument(
        "--cooldown",
        type=float,
        default=2.0,
        help="Cooldown seconds between measured replicates (default: 2.0)",
    )
    parser.add_argument(
        "--output-dir",
        default="thesis_results",
        help="Directory where JSON and CSV files are saved (default: thesis_results)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    tasks = select_benchmark_tasks(args.suite)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    output_dir = Path(args.output_dir).resolve()

    ollama = OllamaBackend(host=args.ollama_host, timeout_s=args.timeout)
    cloud_orch = CloudEnergyOrchestrator()

    print("========================================================================")
    print(" CasualWatt v2 - Thesis Validation Benchmark (MAEF Clean-Room Suite)")
    print("========================================================================")
    print(f"Started UTC : {_utc_now()}")
    print(f"Host OS     : {platform.system()} {platform.release()} ({platform.machine()})")
    print(f"Python      : {platform.python_version()}")
    print(f"Output Dir  : {output_dir}")
    print(f"Ollama Host : {ollama._host}")
    print(f"Suite       : {args.suite} ({len(tasks)} tasks) x {args.runs} replicates")
    print(f"Max Tokens  : {args.num_predict} (safety anti-loop cap)")
    print(f"Local Models: {', '.join(LOCAL_MODELS)}")
    print(f"Cloud Model : {args.cloud_model if not args.no_cloud else 'DISABLED'}")
    print("------------------------------------------------------------------------")

    # 1. Probe hardware sensors and OS quiescence
    caps = probe_capabilities()
    caps_dict = {k: v.as_dict() for k, v in caps.items()}
    quiescence = EnvironmentQuiescenceProbe().check(mode=ExecutionEnvironmentMode.QUIET_LAB)
    quiescence_dict = quiescence.as_dict()

    sensor_available = False
    sensor_method = "unavailable"
    sensor_domain = "cpu_package"
    sensor_reason = None
    try:
        probe_src = create_energy_source()
        sensor_available = bool(probe_src.available)
        sensor_method = getattr(probe_src, "method", "unknown")
        sensor_domain = getattr(probe_src, "domain", "unknown")
        if not sensor_available:
            sensor_reason = probe_src.capabilities().reason or "energy_source_unavailable"
        close_fn = getattr(probe_src, "close", None)
        if callable(close_fn):
            close_fn()
    except (UnsupportedEnergyPlatform, EnergySourceUnavailable, Exception) as exc:
        sensor_available = False
        sensor_reason = f"{type(exc).__name__}: {exc}"

    print(
        f"[SENSOR] available={sensor_available} method={sensor_method} "
        f"domain={sensor_domain}"
        + (f" reason={sensor_reason}" if sensor_reason else "")
    )
    print(f"[QUIET ] quiet_ready={quiescence.quiet_ready}")

    metadata: dict[str, Any] = {
        "started_at_utc": _utc_now(),
        "host": {
            "system": platform.system(),
            "release": platform.release(),
            "version": platform.version(),
            "machine": platform.machine(),
            "processor": platform.processor(),
            "python_version": platform.python_version(),
        },
        "config": {
            "suite": args.suite,
            "runs": args.runs,
            "warmup": args.warmup,
            "num_predict": args.num_predict,
            "no_think": bool(args.no_think),
            "temperature": args.temperature,
            "ollama_host": ollama._host,
            "local_models": LOCAL_MODELS,
            "cloud_model": args.cloud_model,
            "ecologits_model": args.ecologits_model or args.cloud_model,
            "cloud_provider": CLOUD_PROVIDER,
            "electricity_mix_zone": args.zone,
            "baseline_enabled": not args.no_baseline,
            "baseline_blocks": args.baseline_blocks,
            "baseline_min_duration_s": args.baseline_min_duration,
            "baseline_post_cooldown_s": args.baseline_post_cooldown,
            "baseline_max_cv_percent": args.baseline_max_cv,
            "baseline_max_drift_percent": args.baseline_max_drift,
            "cooldown_s": args.cooldown,
        },
        "sensor_probe": {
            "primary_available": sensor_available,
            "primary_method": sensor_method,
            "primary_domain": sensor_domain,
            "primary_reason": sensor_reason,
            "capabilities": caps_dict,
        },
        "quiescence_check": quiescence_dict,
        "tasks": [
            {
                "prompt_id": t.id,
                "name": t.name,
                "category": t.category,
                "task_class": t.task_class,
                "difficulty": t.difficulty,
                "evaluation_mode": t.evaluation_mode,
                "prompt": t.prompt,
                "expected_ground_truth": t.expected_ground_truth,
                "expected_output": t.expected_output,
            }
            for t in tasks
        ],
    }

    records: list[dict[str, Any]] = []

    # 2. PART 1: Local Ollama Models
    print("\n--- [PART 1] Local Ollama Models (CPU Measurement) ---")
    for model_name in LOCAL_MODELS:
        print(f"\n[LOCAL] Model: {model_name}")
        target_id = f"local:{model_name}"

        if args.warmup > 0:
            for w_idx in range(1, args.warmup + 1):
                try:
                    print(f"  Warm-up {w_idx}/{args.warmup}...", end=" ", flush=True)
                    w_out = ollama.run(
                        model=model_name,
                        prompt="Reply with OK.",
                        temperature=args.temperature,
                        num_predict=16,
                    )
                    print(f"done ({w_out.get('latency_s', 0.0):.2f}s)")
                except Exception as exc:
                    print(f"failed ({exc})")
                    break

        for task in tasks:
            for rep in range(1, args.runs + 1):
                run_ts = _utc_now()
                run_id = f"thesis-{stamp}-{uuid4().hex[:8]}"
                session_id = f"sess-{uuid4().hex[:8]}"
                outcome_box: dict[str, Any] = {}

                try:
                    if sensor_available:
                        b_factory = (
                            None
                            if args.no_baseline
                            else _build_baseline_factory(
                                run_id=run_id,
                                blocks=args.baseline_blocks,
                                min_duration_s=args.baseline_min_duration,
                                max_duration_s=args.baseline_min_duration + 2.0,
                                sample_interval_s=0.5,
                                cooldown_s=args.baseline_post_cooldown,
                                max_cv_percent=args.baseline_max_cv,
                                max_drift_percent=args.baseline_max_drift,
                            )
                        )
                        req = MeasurementRequest(
                            workload_id=f"{model_name}:{task.id}:r{rep}",
                            method=sensor_method,
                            domain=sensor_domain,
                            session_id=session_id,
                            result_id=f"res-{uuid4().hex[:8]}",
                            run_id=run_id,
                            metadata={"prompt_id": task.id, "task_class": task.task_class, "replicate": rep},
                            configuration={
                                "model": model_name,
                                "temperature": args.temperature,
                                "num_predict": args.num_predict,
                            },
                        )

                        def _run_ollama_once() -> None:
                            outcome_box["outcome"] = ollama.run(
                                model=model_name,
                                prompt=task.prompt,
                                temperature=args.temperature,
                                num_predict=args.num_predict,
                                think=(False if args.no_think else None),
                            )

                        runner = MeasurementRunner(
                            observer=_NoopObserver(),
                            source_factory=create_energy_source,
                            baseline_session_factory=b_factory,
                        )
                        mres = runner.run(
                            req,
                            prepare=lambda: None,
                            start=lambda: None,
                            completion=_run_ollama_once,
                            cleanup=lambda: None,
                        )
                        if mres.workload_error:
                            raise RuntimeError(mres.workload_error)

                        outcome = outcome_box["outcome"]
                        text = str(outcome.get("text") or "")
                        thinking_text = str(outcome.get("thinking") or "")
                        ev = evaluate_task_response(task, text, thinking_text)

                        gross_j = mres.gross_energy.joules if mres.gross_energy is not None else None
                        base_j = mres.baseline_energy.joules if mres.baseline_energy is not None else None
                        base_w = mres.baseline.power_w if mres.baseline is not None else None
                        inc_j = mres.incremental_energy.joules if mres.incremental_energy is not None else None
                        unc_j = (
                            mres.incremental_energy.uncertainty_j
                            if mres.incremental_energy is not None
                            else (mres.gross_energy.uncertainty_j if mres.gross_energy is not None else None)
                        )
                        verdict = mres.quality.verdict.value if mres.quality is not None else "unknown"
                        raw_status = (
                            mres.quality.raw_status.value
                            if mres.quality is not None and mres.quality.raw_status is not None
                            else verdict
                        )
                        b_analysis = mres.baseline_session.analysis if mres.baseline_session is not None else None
                        b_pre_w = b_analysis.pre_median_w if b_analysis is not None else None
                        b_post_w = b_analysis.post_median_w if b_analysis is not None else None
                        b_pre_cv = b_analysis.pre_cv_percent if b_analysis is not None else None
                        b_post_cv = b_analysis.post_cv_percent if b_analysis is not None else None
                        b_drift = b_analysis.pre_post_drift_percent if b_analysis is not None else None
                        b_stability = (
                            mres.baseline.stability
                            if mres.baseline is not None
                            else ("unstable" if b_analysis is not None else "unavailable")
                        )
                        note_parts = list(mres.reasons)
                        if b_analysis is not None and b_analysis.reasons:
                            note_parts.extend(b_analysis.reasons)
                        notes = "; ".join(dict.fromkeys(note_parts))
                        energy_basis = "incremental_cpu_package" if inc_j is not None else "gross_cpu_package"
                        energy_kind = (
                            mres.incremental_energy.kind.value
                            if mres.incremental_energy is not None
                            else (mres.gross_energy.kind.value if mres.gross_energy is not None else "unavailable")
                        )

                        rec = {
                            "timestamp_utc": run_ts,
                            "target_id": target_id,
                            "target_type": "local_ollama",
                            "model_name": model_name,
                            "prompt_id": task.id,
                            "task_class": task.task_class,
                            "prompt_category": task.category,
                            "replicate": rep,
                            "status": "ok",
                            "error": None,
                            "latency_s": float(outcome["latency_s"]),
                            "load_duration_s": float(outcome.get("load_duration_s") or 0.0),
                            "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
                            "eval_duration_s": float(outcome.get("eval_duration_s") or 0.0),
                            "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
                            "completion_tokens": int(outcome.get("completion_tokens") or 0),
                            "energy_basis": energy_basis,
                            "energy_kind": energy_kind,
                            "energy_method": sensor_method,
                            "energy_domain": sensor_domain,
                            "gross_energy_j": gross_j,
                            "baseline_power_w": base_w,
                            "baseline_pre_w": b_pre_w,
                            "baseline_post_w": b_post_w,
                            "baseline_pre_cv_pct": b_pre_cv,
                            "baseline_post_cv_pct": b_post_cv,
                            "baseline_drift_pct": b_drift,
                            "baseline_stability": b_stability,
                            "baseline_energy_j": base_j,
                            "net_or_modelled_energy_j": inc_j,
                            "uncertainty_j": unc_j,
                            "range_min_j": None,
                            "range_max_j": None,
                            "pue": None,
                            "quality_verdict": verdict,
                            "quality_raw_status": raw_status,
                            "energy_notes": notes,
                            "auto_correct": ev.auto_correct,
                            "l1_compliant": ev.l1_compliant,
                            "correctness_note": ev.note,
                            "response_text": text,
                            "thinking_text": thinking_text,
                        }
                    else:
                        outcome = ollama.run(
                            model=model_name,
                            prompt=task.prompt,
                            temperature=args.temperature,
                            num_predict=args.num_predict,
                            think=(False if args.no_think else None),
                        )
                        text = str(outcome.get("text") or "")
                        thinking_text = str(outcome.get("thinking") or "")
                        ev = evaluate_task_response(task, text, thinking_text)
                        rec = {
                            "timestamp_utc": run_ts,
                            "target_id": target_id,
                            "target_type": "local_ollama",
                            "model_name": model_name,
                            "prompt_id": task.id,
                            "task_class": task.task_class,
                            "prompt_category": task.category,
                            "replicate": rep,
                            "status": "ok",
                            "error": None,
                            "latency_s": float(outcome["latency_s"]),
                            "load_duration_s": float(outcome.get("load_duration_s") or 0.0),
                            "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
                            "eval_duration_s": float(outcome.get("eval_duration_s") or 0.0),
                            "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
                            "completion_tokens": int(outcome.get("completion_tokens") or 0),
                            "energy_basis": "unavailable",
                            "energy_kind": "unavailable",
                            "energy_method": sensor_method,
                            "energy_domain": sensor_domain,
                            "gross_energy_j": None,
                            "baseline_power_w": None,
                            "baseline_pre_w": None,
                            "baseline_post_w": None,
                            "baseline_pre_cv_pct": None,
                            "baseline_post_cv_pct": None,
                            "baseline_drift_pct": None,
                            "baseline_stability": "unavailable",
                            "baseline_energy_j": None,
                            "net_or_modelled_energy_j": None,
                            "uncertainty_j": None,
                            "range_min_j": None,
                            "range_max_j": None,
                            "pue": None,
                            "quality_verdict": "sensor_unavailable",
                            "quality_raw_status": "UNAVAILABLE",
                            "energy_notes": sensor_reason or "hardware_energy_sensor_unavailable",
                            "auto_correct": ev.auto_correct,
                            "l1_compliant": ev.l1_compliant,
                            "correctness_note": ev.note,
                            "response_text": text,
                            "thinking_text": thinking_text,
                        }

                    records.append(rec)
                    print(
                        f"  [{task.id} r{rep}/{args.runs}] "
                        f"lat={rec['latency_s']:.2f}s tok={rec['completion_tokens']} "
                        f"gross={_fmt(rec['gross_energy_j'], 2, 'J')} "
                        f"net={_fmt(rec['net_or_modelled_energy_j'], 2, 'J')} "
                        f"base={_fmt(rec['baseline_power_w'], 2, 'W')} "
                        f"ok={rec['auto_correct']} verdict={rec['quality_verdict']}"
                    )
                except Exception as exc:
                    rec = {
                        "timestamp_utc": run_ts,
                        "target_id": target_id,
                        "target_type": "local_ollama",
                        "model_name": model_name,
                        "prompt_id": task.id,
                        "task_class": task.task_class,
                        "prompt_category": task.category,
                        "replicate": rep,
                        "status": "error",
                        "error": f"{type(exc).__name__}: {exc}",
                        "latency_s": None,
                        "load_duration_s": None,
                        "prompt_eval_duration_s": None,
                        "eval_duration_s": None,
                        "prompt_tokens": None,
                        "completion_tokens": None,
                        "energy_basis": "unavailable",
                        "energy_kind": "unavailable",
                        "energy_method": sensor_method,
                        "energy_domain": sensor_domain,
                        "gross_energy_j": None,
                        "baseline_power_w": None,
                        "baseline_pre_w": None,
                        "baseline_post_w": None,
                        "baseline_pre_cv_pct": None,
                        "baseline_post_cv_pct": None,
                        "baseline_drift_pct": None,
                        "baseline_stability": "error",
                        "baseline_energy_j": None,
                        "net_or_modelled_energy_j": None,
                        "uncertainty_j": None,
                        "range_min_j": None,
                        "range_max_j": None,
                        "pue": None,
                        "quality_verdict": "error",
                        "quality_raw_status": "ERROR",
                        "energy_notes": "",
                        "auto_correct": None,
                        "l1_compliant": None,
                        "correctness_note": "run_failed",
                        "response_text": "",
                        "thinking_text": "",
                    }
                    records.append(rec)
                    print(f"  [{task.id} r{rep}/{args.runs}] [ERROR] {rec['error']}")

                if args.cooldown > 0 and not (task == tasks[-1] and rep == args.runs):
                    time.sleep(args.cooldown)

        _save_outputs(output_dir=output_dir, stamp=stamp, metadata=metadata, records=records)

    # 3. PART 2: Real Cloud Model (Gemini API + EcoLogits)
    if not args.no_cloud:
        print(f"\n--- [PART 2] Real Cloud Model ({args.cloud_model} + EcoLogits) ---")
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        target_id = f"cloud:{args.cloud_model}"
        eco_model = args.ecologits_model or args.cloud_model

        if not api_key:
            print("[!] GEMINI_API_KEY non trovata nelle variabili d'ambiente: chiamate cloud saltate.")
            print("    Imposta GEMINI_API_KEY prima di lanciare lo script per includere il modello cloud.")
            for task in tasks:
                records.append(
                    {
                        "timestamp_utc": _utc_now(),
                        "target_id": target_id,
                        "target_type": "cloud_gemini",
                        "model_name": args.cloud_model,
                        "prompt_id": task.id,
                        "task_class": task.task_class,
                        "prompt_category": task.category,
                        "replicate": 1,
                        "status": "skipped",
                        "error": "GEMINI_API_KEY_not_set",
                        "latency_s": None,
                        "load_duration_s": None,
                        "prompt_eval_duration_s": None,
                        "eval_duration_s": None,
                        "prompt_tokens": None,
                        "completion_tokens": None,
                        "energy_basis": "unavailable",
                        "energy_kind": "unavailable",
                        "energy_method": "ecologits-modelled",
                        "energy_domain": "cloud_server",
                        "gross_energy_j": None,
                        "baseline_power_w": None,
                        "baseline_pre_w": None,
                        "baseline_post_w": None,
                        "baseline_pre_cv_pct": None,
                        "baseline_post_cv_pct": None,
                        "baseline_drift_pct": None,
                        "baseline_stability": "skipped",
                        "baseline_energy_j": None,
                        "net_or_modelled_energy_j": None,
                        "uncertainty_j": None,
                        "range_min_j": None,
                        "range_max_j": None,
                        "pue": None,
                        "quality_verdict": "skipped",
                        "quality_raw_status": "SKIPPED",
                        "energy_notes": "GEMINI_API_KEY_not_set",
                        "auto_correct": None,
                        "l1_compliant": None,
                        "correctness_note": "skipped",
                        "response_text": "",
                        "thinking_text": "",
                    }
                )
        else:
            for task in tasks:
                for rep in range(1, args.runs + 1):
                    run_ts = _utc_now()
                    try:
                        api_res = call_real_gemini_api(
                            model_name=args.cloud_model,
                            prompt=task.prompt,
                            api_key=api_key,
                            num_predict=args.num_predict,
                            temperature=args.temperature,
                            timeout_s=args.timeout,
                        )
                        text = api_res["text"]
                        ev = evaluate_task_response(task, text)

                        est_req = CloudEstimationRequest(
                            provider=CLOUD_PROVIDER,
                            model_name=eco_model,
                            prompt_tokens=int(api_res["prompt_tokens"]),
                            completion_tokens=max(1, int(api_res["completion_tokens"])),
                            duration_s=float(api_res["latency_s"]),
                            electricity_mix_zone=args.zone,
                        )
                        cloud_est = cloud_orch.estimate(est_req)
                        notes = cloud_est.unavailable_reason or cloud_est.qualification_reason

                        rec = {
                            "timestamp_utc": run_ts,
                            "target_id": target_id,
                            "target_type": "cloud_gemini",
                            "model_name": args.cloud_model,
                            "prompt_id": task.id,
                            "task_class": task.task_class,
                            "prompt_category": task.category,
                            "replicate": rep,
                            "status": "ok",
                            "error": None,
                            "latency_s": float(api_res["latency_s"]),
                            "load_duration_s": None,
                            "prompt_eval_duration_s": None,
                            "eval_duration_s": None,
                            "prompt_tokens": int(api_res["prompt_tokens"]),
                            "completion_tokens": int(api_res["completion_tokens"]),
                            "energy_basis": cloud_est.tier if cloud_est.total_energy_j is not None else "unavailable",
                            "energy_kind": cloud_est.kind,
                            "energy_method": cloud_est.method,
                            "energy_domain": cloud_est.domain,
                            "gross_energy_j": None,
                            "baseline_power_w": None,
                            "baseline_pre_w": None,
                            "baseline_post_w": None,
                            "baseline_pre_cv_pct": None,
                            "baseline_post_cv_pct": None,
                            "baseline_drift_pct": None,
                            "baseline_stability": "not_applicable",
                            "baseline_energy_j": None,
                            "net_or_modelled_energy_j": cloud_est.total_energy_j,
                            "uncertainty_j": cloud_est.uncertainty_j,
                            "range_min_j": cloud_est.range_min_j,
                            "range_max_j": cloud_est.range_max_j,
                            "pue": cloud_est.pue,
                            "quality_verdict": cloud_est.status,
                            "quality_raw_status": cloud_est.status,
                            "energy_notes": notes,
                            "auto_correct": ev.auto_correct,
                            "l1_compliant": ev.l1_compliant,
                            "correctness_note": ev.note,
                            "response_text": text,
                            "thinking_text": "",
                        }
                        records.append(rec)
                        print(
                            f"  [{task.id} r{rep}/{args.runs}] "
                            f"lat={rec['latency_s']:.2f}s tok={rec['completion_tokens']} "
                            f"cloud_est={_fmt(rec['net_or_modelled_energy_j'], 4, 'J')} "
                            f"tier={cloud_est.tier} ok={rec['auto_correct']}"
                        )
                        if cloud_est.total_energy_j is None and rep == 1:
                            print(f"    [NOTE] Cloud energy unavailable: {notes}")
                    except Exception as exc:
                        rec = {
                            "timestamp_utc": run_ts,
                            "target_id": target_id,
                            "target_type": "cloud_gemini",
                            "model_name": args.cloud_model,
                            "prompt_id": task.id,
                            "task_class": task.task_class,
                            "prompt_category": task.category,
                            "replicate": rep,
                            "status": "error",
                            "error": f"{type(exc).__name__}: {exc}",
                            "latency_s": None,
                            "load_duration_s": None,
                            "prompt_eval_duration_s": None,
                            "eval_duration_s": None,
                            "prompt_tokens": None,
                            "completion_tokens": None,
                            "energy_basis": "unavailable",
                            "energy_kind": "unavailable",
                            "energy_method": "ecologits-modelled",
                            "energy_domain": "cloud_server",
                            "gross_energy_j": None,
                            "baseline_power_w": None,
                            "baseline_pre_w": None,
                            "baseline_post_w": None,
                            "baseline_pre_cv_pct": None,
                            "baseline_post_cv_pct": None,
                            "baseline_drift_pct": None,
                            "baseline_stability": "error",
                            "baseline_energy_j": None,
                            "net_or_modelled_energy_j": None,
                            "uncertainty_j": None,
                            "range_min_j": None,
                            "range_max_j": None,
                            "pue": None,
                            "quality_verdict": "error",
                            "quality_raw_status": "ERROR",
                            "energy_notes": "",
                            "auto_correct": None,
                            "l1_compliant": None,
                            "correctness_note": "run_failed",
                            "response_text": "",
                            "thinking_text": "",
                        }
                        records.append(rec)
                        print(f"  [{task.id} r{rep}/{args.runs}] [ERROR] {rec['error']}")

                    if args.cooldown > 0 and not (task == tasks[-1] and rep == args.runs):
                        time.sleep(min(args.cooldown, 1.0))

    # 4. Final save & summary
    metadata["finished_at_utc"] = _utc_now()
    json_path, runs_csv_path, summary_csv_path = _save_outputs(
        output_dir=output_dir,
        stamp=stamp,
        metadata=metadata,
        records=records,
    )

    summaries = _compute_summaries(records)
    print("\n========================================================================")
    print(" RIEPILOGO AGGREGATO PER LA TESI (LOCAL CPU vs REAL CLOUD)")
    print("========================================================================")
    for s in summaries:
        acc_str = _fmt(s["accuracy_percent"], 1, "%") if s["accuracy_percent"] is not None else "n/a"
        l1_str = _fmt(s["l1_compliance_percent"], 1, "%") if s["l1_compliance_percent"] is not None else "n/a"
        print(
            f"- {s['target_id']} | ok={s['ok_runs']}/{s['total_runs']} "
            f"| acc={acc_str} | l1={l1_str} "
            f"| lat={_fmt(s['latency_mean_s'], 2, 's')} "
            f"| gross={_fmt(s['gross_energy_mean_j'], 3, 'J')} "
            f"| net/cloud={_fmt(s['net_or_modelled_energy_mean_j'], 3, 'J')} "
            f"| ECPC={_fmt(s['ecpc_verifiable_j'], 3, 'J')}"
        )

    print("\n------------------------------------------------------------------------")
    print(" RISULTATI SALVATI SU DISCO:")
    print(f"   JSON completo : {json_path}")
    print(f"   CSV repliche  : {runs_csv_path}")
    print(f"   CSV riepilogo : {summary_csv_path}")
    print("========================================================================")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
