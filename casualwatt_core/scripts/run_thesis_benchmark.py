"""Automated thesis experimental validation benchmark for CasualWatt.

Integrates CasualWatt's official MAEF Clean-Room Benchmark Suite
(`MAEF_CLEANROOM_STANDARD_TASKS`), real Windows EMI / Linux RAPL CPU energy
measurement comparing BOTH baseline protocols back-to-back (`baseline-v2`
pre/post bracketing vs `baseline-legacy-v1` pre-only), real Cloud LLM REST API
calls (Groq / OpenRouter / OpenAI-compatible / Google Gemini) + CasualWatt
CloudEnergyOrchestrator (Tier 2 Analytical Roofline & Tier 3 EcoLogits), and
automatic multi-format persistence (JSON + CSV).

Default local Ollama models (CPU):
  1. hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest
  2. functiongemma:270m
  3. functiongemma:270m-it-fp16
  4. llama3.2:3b
  5. llama3.2:3b-instruct-q4_K_M

Default Cloud provider:
  - Auto-detected from GROQ_API_KEY -> OPENROUTER_API_KEY -> OPENAI_API_KEY -> GEMINI_API_KEY
  - Groq default: llama-3.3-70b-versatile (Tier 2 Roofline open-weight 70B)
  - OpenRouter default: meta-llama/llama-3.3-70b-instruct:free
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
from casualwatt.estimators.cloud_registry import resolve_model_architecture
from casualwatt.evaluation.cleanroom_benchmarks import (
    MAEF_CLEANROOM_STANDARD_TASKS,
    CleanRoomTaskSpec,
)
from casualwatt.evaluation.thesis_report import (
    AMORTIZATION_NS,
    export_phase_segments_csv,
    infer_environment_profile,
    write_thesis_report_bundle,
)
from casualwatt.measurement import (
    InferencePhase,
    MeasurementRequest,
    MeasurementRunner,
    PhaseCheckpoint,
    aggregate_phase_breakdown,
)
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
# CONFIGURAZIONE MODELLI (modifica qui o usa --local-models / --cloud-provider)
# ============================================================================
LOCAL_MODELS: list[str] = [
    "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest",
    "functiongemma:270m",
    "functiongemma:270m-it-fp16",
    "llama3.2:3b",
    "llama3.2:3b-instruct-q4_K_M",
]

CLOUD_PROVIDER_SPECS: dict[str, dict[str, str]] = {
    "groq": {
        "api_key_env": "GROQ_API_KEY",
        "model_env": "GROQ_MODEL",
        "default_model": "qwen/qwen3.8-27b",
        "endpoint": "https://api.groq.com/openai/v1/chat/completions",
        "api_style": "openai_compat",
    },
    "openrouter": {
        "api_key_env": "OPENROUTER_API_KEY",
        "model_env": "OPENROUTER_MODEL",
        "default_model": "nvidia/nemotron-3.5-rerank-8b:free",
        "fallback_model": "nvidia/nemotron-3.5-rerank-8b:free",
        "endpoint": "https://openrouter.ai/api/v1/chat/completions",
        "api_style": "openai_compat",
    },
    "openai": {
        "api_key_env": "OPENAI_API_KEY",
        "model_env": "OPENAI_MODEL",
        "default_model": "gpt-4o-mini",
        "endpoint": os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1/chat/completions"),
        "api_style": "openai_compat",
    },
    "google_genai": {
        "api_key_env": "GEMINI_API_KEY",
        "model_env": "GEMINI_MODEL",
        "default_model": "gemini-3.5-flash-lite",
        "endpoint": "https://generativelanguage.googleapis.com/v1beta",
        "api_style": "gemini",
    },
}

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
    return re.sub(r"<think>[\s\S]*?</think>", "", text or "", flags=re.IGNORECASE).strip()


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


def _resolve_baseline_phases(baseline_mode: str) -> list[str]:
    if baseline_mode == "both":
        return ["baseline-v2", "baseline-legacy-v1"]
    if baseline_mode == "v2":
        return ["baseline-v2"]
    if baseline_mode == "v1":
        return ["baseline-legacy-v1"]
    if baseline_mode == "none":
        return ["none"]
    raise ValueError(f"Unknown baseline_mode: {baseline_mode}")


def _build_baseline_factory(
    *,
    run_id: str,
    protocol_version: str,
    capture_post_phase: bool,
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
        protocol_version=protocol_version,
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
            capture_post_phase=capture_post_phase,
            cooldown_s=cooldown_s if capture_post_phase else 0.0,
        )

    return _factory


@dataclass(frozen=True)
class CloudTargetConfig:
    provider: str
    model_name: str
    api_key: str
    api_key_env: str
    endpoint: str
    api_style: str


_OPENROUTER_PREFERRED_FREE_MODELS: tuple[str, ...] = (
    "qwen/qwen-2.5-7b-instruct:free",
    "qwen/qwen2.5-7b-instruct:free",
    "deepseek/deepseek-chat:free",
    "meta-llama/llama-3.1-8b-instruct:free",
    "mistralai/mixtral-8x7b-instruct:free",
    "meta-llama/llama-3.3-70b-instruct:free",
)


def _resolve_openrouter_free_model(api_key: str, timeout_s: float = 8.0) -> str:
    """Query OpenRouter live catalog and select an active :free open-weight model."""
    fallback = CLOUD_PROVIDER_SPECS["openrouter"]["fallback_model"]
    headers = {
        "Accept": "application/json",
        "User-Agent": "CasualWatt-Benchmark/2.1",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    req = urllib.request.Request("https://openrouter.ai/api/v1/models", headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        models = payload.get("data") or []
    except Exception:
        return fallback

    live_ids: list[str] = []
    live_free_ids: list[str] = []
    for entry in models:
        if not isinstance(entry, dict):
            continue
        mid = str(entry.get("id") or "").strip()
        if not mid:
            continue
        live_ids.append(mid)
        pricing = entry.get("pricing") or {}
        is_zero_price = str(pricing.get("prompt", "")) == "0" and str(pricing.get("completion", "")) == "0"
        if mid.endswith(":free") or is_zero_price:
            live_free_ids.append(mid)

    live_free_set = set(live_free_ids)
    for pref in _OPENROUTER_PREFERRED_FREE_MODELS:
        if pref in live_free_set:
            return pref

    # Next: any live :free model already verified in CasualWatt Roofline registry
    for mid in live_free_ids:
        arch, _ = resolve_model_architecture(mid)
        if arch is not None:
            return mid

    # Next: any live :free instruct/chat model from major open families
    for family_prefix in ("qwen/", "meta-llama/", "deepseek/", "mistralai/", "google/gemma"):
        for mid in live_free_ids:
            if mid.lower().startswith(family_prefix):
                return mid

    if live_free_ids:
        return live_free_ids[0]
    return fallback


def _build_single_cloud_target(
    *,
    provider: str,
    requested_model: str | None = None,
    requested_base_url: str | None = None,
) -> CloudTargetConfig:
    norm_p = provider.strip().lower()
    if norm_p == "gemini":
        norm_p = "google_genai"
    if norm_p not in CLOUD_PROVIDER_SPECS:
        raise ValueError(f"Unsupported cloud provider: {provider}")
    spec = CLOUD_PROVIDER_SPECS[norm_p]
    api_key_env = spec["api_key_env"]
    api_key = os.environ.get(api_key_env, "").strip()

    env_model = os.environ.get(spec["model_env"], "").strip()
    raw_model = (
        requested_model.strip()
        if requested_model and requested_model.strip()
        else (env_model or spec["default_model"])
    )
    if norm_p == "openrouter" and raw_model.lower() == "auto":
        model_name = _resolve_openrouter_free_model(api_key)
    else:
        model_name = raw_model

    endpoint = requested_base_url.strip() if requested_base_url and requested_base_url.strip() else spec["endpoint"]
    return CloudTargetConfig(
        provider=norm_p,
        model_name=model_name,
        api_key=api_key,
        api_key_env=api_key_env,
        endpoint=endpoint,
        api_style=spec["api_style"],
    )


def resolve_cloud_target(
    *,
    requested_provider: str,
    requested_model: str | None,
    requested_base_url: str | None = None,
) -> CloudTargetConfig:
    targets = resolve_cloud_targets(
        requested_provider=requested_provider,
        requested_model=requested_model,
        requested_targets=None,
        requested_base_url=requested_base_url,
    )
    return targets[0]


def resolve_cloud_targets(
    *,
    requested_provider: str,
    requested_model: str | None,
    requested_targets: list[str] | None = None,
    requested_base_url: str | None = None,
) -> list[CloudTargetConfig]:
    if requested_targets:
        out: list[CloudTargetConfig] = []
        for item in requested_targets:
            for part in item.split(","):
                cleaned = part.strip()
                if not cleaned:
                    continue
                if ":" in cleaned:
                    prov, mod = cleaned.split(":", 1)
                    out.append(
                        _build_single_cloud_target(
                            provider=prov,
                            requested_model=mod,
                            requested_base_url=requested_base_url,
                        )
                    )
                else:
                    out.append(
                        _build_single_cloud_target(
                            provider=cleaned,
                            requested_model=None,
                            requested_base_url=requested_base_url,
                        )
                    )
        if out:
            return out

    norm_req = (requested_provider or "auto").strip().lower()
    if norm_req == "gemini":
        norm_req = "google_genai"

    if norm_req == "auto":
        primary_providers = [
            p
            for p in ("groq", "openrouter")
            if os.environ.get(CLOUD_PROVIDER_SPECS[p]["api_key_env"], "").strip()
        ]
        if primary_providers:
            return [
                _build_single_cloud_target(
                    provider=p,
                    requested_model=(requested_model if len(primary_providers) == 1 else None),
                    requested_base_url=requested_base_url,
                )
                for p in primary_providers
            ]
        for fallback_p in ("openai", "google_genai"):
            if os.environ.get(CLOUD_PROVIDER_SPECS[fallback_p]["api_key_env"], "").strip():
                return [
                    _build_single_cloud_target(
                        provider=fallback_p,
                        requested_model=requested_model,
                        requested_base_url=requested_base_url,
                    )
                ]
        return [
            _build_single_cloud_target(
                provider="groq",
                requested_model=requested_model,
                requested_base_url=requested_base_url,
            )
        ]

    return [
        _build_single_cloud_target(
            provider=norm_req,
            requested_model=requested_model,
            requested_base_url=requested_base_url,
        )
    ]


def _parse_retry_after_seconds(headers: Any, body: str, attempt: int) -> float:
    if headers is not None:
        raw_ra = headers.get("Retry-After") or headers.get("retry-after")
        if raw_ra:
            try:
                return min(65.0, max(1.0, float(str(raw_ra).strip()) + 0.5))
            except ValueError:
                pass
    # Groq: "Please try again in 4.32s" or "in 650ms"
    m_s = re.search(r"try again in\s+([0-9]+(?:\.[0-9]+)?)\s*s\b", body, flags=re.IGNORECASE)
    if m_s:
        return min(65.0, max(1.0, float(m_s.group(1)) + 0.5))
    m_ms = re.search(r"try again in\s+([0-9]+(?:\.[0-9]+)?)\s*ms\b", body, flags=re.IGNORECASE)
    if m_ms:
        return min(65.0, max(1.0, float(m_ms.group(1)) / 1000.0 + 0.5))
    # Gemini JSON retryDelay: "retryDelay": "18s"
    m_gem = re.search(r'"retryDelay"\s*:\s*"([0-9]+(?:\.[0-9]+)?)s"', body)
    if m_gem:
        return min(65.0, max(1.0, float(m_gem.group(1)) + 1.0))
    return min(60.0, 2.0 * (2**attempt))


def _execute_cloud_request_with_retry(
    *,
    build_request: Callable[[], urllib.request.Request],
    timeout_s: float,
    max_retries: int,
    provider_label: str,
) -> tuple[dict[str, Any], float]:
    last_err: Exception | None = None
    for attempt in range(max_retries + 1):
        req = build_request()
        started = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                raw_response = json.loads(resp.read().decode("utf-8"))
            return raw_response, time.monotonic() - started
        except urllib.error.HTTPError as exc:
            body = ""
            try:
                body = exc.read().decode("utf-8", errors="replace")[:500]
            except Exception:
                pass
            if exc.code in {429, 500, 502, 503, 504} and attempt < max_retries:
                wait_s = _parse_retry_after_seconds(exc.headers, body, attempt)
                print(
                    f"    [RETRY {attempt + 1}/{max_retries}] {provider_label} HTTP {exc.code}, "
                    f"attesa {wait_s:.1f}s..."
                )
                time.sleep(wait_s)
                last_err = RuntimeError(f"HTTP {exc.code}: {body or exc.reason}")
                continue
            raise RuntimeError(f"HTTP {exc.code}: {body or exc.reason}") from exc
        except Exception as exc:
            if attempt < max_retries:
                wait_s = min(30.0, 2.0 * (2**attempt))
                print(
                    f"    [RETRY {attempt + 1}/{max_retries}] {provider_label} "
                    f"{type(exc).__name__}, attesa {wait_s:.1f}s..."
                )
                time.sleep(wait_s)
                last_err = exc
                continue
            raise RuntimeError(f"{provider_label} request failed: {type(exc).__name__}: {exc}") from exc
    raise RuntimeError(f"{provider_label} exhausted retries: {last_err}")


def call_real_cloud_api(
    *,
    target: CloudTargetConfig,
    prompt: str,
    num_predict: int,
    temperature: float,
    timeout_s: float,
    max_retries: int = 4,
) -> dict[str, Any]:
    """Call Groq / OpenRouter / OpenAI-compatible or Gemini REST API with retry/backoff."""
    if target.api_style == "gemini":
        url = f"{target.endpoint.rstrip('/')}/models/{target.model_name}:generateContent"
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": float(temperature),
                "maxOutputTokens": int(num_predict),
            },
        }
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "CasualWatt-Benchmark/2.1",
            "x-goog-api-key": target.api_key,
        }
        raw_bytes = json.dumps(payload).encode("utf-8")
        raw_response, latency_s = _execute_cloud_request_with_retry(
            build_request=lambda: urllib.request.Request(url, data=raw_bytes, headers=headers, method="POST"),
            timeout_s=timeout_s,
            max_retries=max_retries,
            provider_label=target.provider,
        )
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
            "thinking": "",
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": total_tokens,
            "latency_s": latency_s,
        }

    # OpenAI-compatible chat completions (Groq, OpenRouter, OpenAI, custom)
    payload_oa: dict[str, Any] = {
        "model": target.model_name,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": float(temperature),
        "max_tokens": int(num_predict),
    }
    headers_oa = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "CasualWatt-Benchmark/2.1",
        "Authorization": f"Bearer {target.api_key}",
    }
    if target.provider == "openrouter":
        headers_oa["HTTP-Referer"] = "https://github.com/casualwatt"
        headers_oa["X-Title"] = "CasualWatt Thesis Benchmark"

    raw_bytes_oa = json.dumps(payload_oa).encode("utf-8")
    raw_response, latency_s = _execute_cloud_request_with_retry(
        build_request=lambda: urllib.request.Request(
            target.endpoint, data=raw_bytes_oa, headers=headers_oa, method="POST"
        ),
        timeout_s=timeout_s,
        max_retries=max_retries,
        provider_label=target.provider,
    )

    choices = raw_response.get("choices") or []
    text = ""
    thinking = ""
    if choices:
        msg = choices[0].get("message") or {}
        content = msg.get("content")
        if isinstance(content, str):
            text = content.strip()
        elif isinstance(content, list):
            text = "".join(
                str(part.get("text") or "") for part in content if isinstance(part, dict)
            ).strip()
        reasoning = msg.get("reasoning_content") or msg.get("reasoning") or ""
        if reasoning:
            thinking = str(reasoning).strip()

    usage_oa = raw_response.get("usage") or {}
    prompt_tokens = int(usage_oa.get("prompt_tokens") or 0)
    completion_tokens = int(usage_oa.get("completion_tokens") or 0)
    total_tokens = int(usage_oa.get("total_tokens") or (prompt_tokens + completion_tokens))
    return {
        "text": text,
        "thinking": thinking,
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
    net_rows = [r for r in ok_rows if r.get("net_or_modelled_energy_j") is not None]
    net_j = [float(r["net_or_modelled_energy_j"]) for r in net_rows]
    gross_on_net_subset_j = [
        float(r["gross_energy_j"]) for r in net_rows if r.get("gross_energy_j") is not None
    ]
    base_w = [float(r["baseline_power_w"]) for r in ok_rows if r.get("baseline_power_w") is not None]
    drift_pct = [float(r["baseline_drift_pct"]) for r in ok_rows if r.get("baseline_drift_pct") is not None]
    unc_j = [float(r["uncertainty_j"]) for r in ok_rows if r.get("uncertainty_j") is not None]
    env_j = [float(r["scenario_envelope_j"]) for r in ok_rows if r.get("scenario_envelope_j") is not None]

    stable_rows = [r for r in ok_rows if r.get("baseline_stability") == "stable"]
    valid_verdict_rows = [r for r in ok_rows if str(r.get("quality_verdict", "")).lower() == "valid"]

    verifiable = [r for r in ok_rows if r.get("auto_correct") is not None]
    correct_rows = [r for r in verifiable if r.get("auto_correct") is True]
    accuracy_pct = (100.0 * len(correct_rows) / len(verifiable)) if verifiable else None

    l1_rows = [r for r in ok_rows if r.get("l1_compliant") is not None]
    l1_ok_rows = [r for r in l1_rows if r.get("l1_compliant") is True]
    l1_pct = (100.0 * len(l1_ok_rows) / len(l1_rows)) if l1_rows else None

    # Determine single homogeneous primary energy basis (fail-closed when mixed)
    def _row_basis_and_energy(r: dict[str, Any]) -> tuple[str | None, float | None]:
        basis = r.get("energy_basis")
        if basis in (None, "", "unavailable"):
            return None, None
        if r.get("net_or_modelled_energy_j") is not None:
            return str(basis), float(r["net_or_modelled_energy_j"])
        if r.get("gross_energy_j") is not None:
            return str(basis), float(r["gross_energy_j"])
        return None, None

    row_basis_pairs = [_row_basis_and_energy(r) for r in ok_rows]
    distinct_bases = sorted({b for b, e in row_basis_pairs if b is not None and e is not None})
    if len(distinct_bases) == 1:
        primary_j_basis = distinct_bases[0]
        energy_homogeneous = True
    elif len(distinct_bases) > 1:
        primary_j_basis = "mixed_ineligible"
        energy_homogeneous = False
    else:
        primary_j_basis = "unavailable"
        energy_homogeneous = False

    # Ratio-of-sums energy per token strictly on a single homogeneous basis
    ept_energy_sum = 0.0
    ept_token_sum = 0.0
    if energy_homogeneous:
        for r in ok_rows:
            tok = r.get("completion_tokens")
            b, e_val = _row_basis_and_energy(r)
            if b == primary_j_basis and e_val is not None and tok is not None and float(tok) > 0:
                ept_energy_sum += e_val
                ept_token_sum += float(tok)
    energy_per_token_ratio_j = (ept_energy_sum / ept_token_sum) if ept_token_sum > 0 else None

    # ECPC strictly requires single homogeneous basis AND 100% energy coverage across all verifiable rows
    ecpc_j: float | None = None
    if energy_homogeneous and verifiable and len(correct_rows) > 0:
        verif_pairs = [_row_basis_and_energy(r) for r in verifiable]
        if all(b == primary_j_basis and e is not None for b, e in verif_pairs):
            ecpc_j = sum(float(e) for _b, e in verif_pairs if e is not None) / len(correct_rows)

    lat_s = _safe_stats(latencies)
    tok_s = _safe_stats(comp_tokens)
    gross_s = _safe_stats(gross_j)
    gross_net_sub_s = _safe_stats(gross_on_net_subset_j)
    net_s = _safe_stats(net_j)
    base_s = _safe_stats(base_w)
    drift_s = _safe_stats(drift_pct)
    unc_s = _safe_stats(unc_j)
    env_s = _safe_stats(env_j)

    return {
        group_key: group_val,
        "target_id": rows[0]["target_id"],
        "target_type": rows[0]["target_type"],
        "model_name": rows[0]["model_name"],
        "baseline_protocol": rows[0]["baseline_protocol"],
        "total_runs": len(rows),
        "ok_runs": len(ok_rows),
        "error_runs": len(rows) - len(ok_rows),
        "stable_runs": len(stable_rows),
        "valid_verdict_runs": len(valid_verdict_rows),
        "verifiable_runs": len(verifiable),
        "correct_runs": len(correct_rows),
        "accuracy_percent": accuracy_pct,
        "l1_evaluated_runs": len(l1_rows),
        "l1_compliant_runs": len(l1_ok_rows),
        "l1_compliance_percent": l1_pct,
        "energy_basis": primary_j_basis,
        "energy_basis_homogeneous": energy_homogeneous,
        "gross_energy_coverage_runs": len(gross_j),
        "net_energy_coverage_runs": len(net_j),
        "latency_mean_s": lat_s["mean"],
        "latency_stdev_s": lat_s["stdev"],
        "completion_tokens_mean": tok_s["mean"],
        "baseline_power_mean_w": base_s["mean"],
        "baseline_drift_mean_pct": drift_s["mean"],
        "gross_energy_mean_j": gross_s["mean"],
        "gross_energy_stdev_j": gross_s["stdev"],
        "gross_energy_mean_on_net_subset_j": gross_net_sub_s["mean"],
        "net_or_modelled_energy_mean_j": net_s["mean"] if len(net_j) == len(ok_rows) and ok_rows else None,
        "net_or_modelled_energy_stdev_j": net_s["stdev"] if len(net_j) == len(ok_rows) and ok_rows else None,
        "net_or_modelled_energy_partial_subset_mean_j": net_s["mean"],
        "uncertainty_mean_j": unc_s["mean"],
        "scenario_envelope_mean_j": env_s["mean"],
        "energy_per_token_mean_j": energy_per_token_ratio_j,
        "ecpc_verifiable_j": ecpc_j,
    }


def _compute_summaries(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for rec in records:
        grouped.setdefault((rec["target_id"], rec["baseline_protocol"]), []).append(rec)
    return [
        _aggregate_group(rows, group_key="target_id", group_val=tid)
        for (tid, _bp), rows in grouped.items()
    ]


def _compute_category_summaries(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    for rec in records:
        grouped.setdefault((rec["target_id"], rec["baseline_protocol"], rec["task_class"]), []).append(rec)
    out: list[dict[str, Any]] = []
    for (tid, bp, tclass), rows in grouped.items():
        agg = _aggregate_group(rows, group_key="task_class", group_val=tclass)
        agg["target_id"] = tid
        agg["baseline_protocol"] = bp
        agg["prompt_category"] = rows[0]["prompt_category"]
        out.append(agg)
    return out


def _compute_baseline_comparison(summaries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_target: dict[str, dict[str, dict[str, Any]]] = {}
    for s in summaries:
        bp = s.get("baseline_protocol")
        if bp in {"baseline-v2", "baseline-legacy-v1"}:
            by_target.setdefault(s["target_id"], {})[bp] = s

    comparisons: list[dict[str, Any]] = []
    for tid, phases in by_target.items():
        v2 = phases.get("baseline-v2")
        v1 = phases.get("baseline-legacy-v1")
        if not v2 or not v1:
            continue

        def _delta(a: float | None, b: float | None) -> float | None:
            return (a - b) if (a is not None and b is not None) else None

        def _delta_pct(a: float | None, b: float | None) -> float | None:
            if a is None or b is None or b == 0.0:
                return None
            return ((a - b) / abs(b)) * 100.0

        comparisons.append(
            {
                "target_id": tid,
                "model_name": v2["model_name"],
                "v2_ok_runs": v2["ok_runs"],
                "v1_ok_runs": v1["ok_runs"],
                "v2_stable_runs": v2["stable_runs"],
                "v1_stable_runs": v1["stable_runs"],
                "v2_valid_verdict_runs": v2["valid_verdict_runs"],
                "v1_valid_verdict_runs": v1["valid_verdict_runs"],
                "v2_accuracy_percent": v2["accuracy_percent"],
                "v1_accuracy_percent": v1["accuracy_percent"],
                "v2_latency_mean_s": v2["latency_mean_s"],
                "v1_latency_mean_s": v1["latency_mean_s"],
                "v2_baseline_power_mean_w": v2["baseline_power_mean_w"],
                "v1_baseline_power_mean_w": v1["baseline_power_mean_w"],
                "baseline_power_delta_w": _delta(
                    v2["baseline_power_mean_w"], v1["baseline_power_mean_w"]
                ),
                "v2_drift_mean_pct": v2["baseline_drift_mean_pct"],
                "v2_gross_energy_mean_j": v2["gross_energy_mean_j"],
                "v1_gross_energy_mean_j": v1["gross_energy_mean_j"],
                "v2_net_energy_mean_j": v2["net_or_modelled_energy_mean_j"],
                "v1_net_energy_mean_j": v1["net_or_modelled_energy_mean_j"],
                "net_energy_delta_j": _delta(
                    v2["net_or_modelled_energy_mean_j"], v1["net_or_modelled_energy_mean_j"]
                ),
                "net_energy_delta_pct": _delta_pct(
                    v2["net_or_modelled_energy_mean_j"], v1["net_or_modelled_energy_mean_j"]
                ),
                "v2_uncertainty_mean_j": v2["uncertainty_mean_j"],
                "v1_uncertainty_mean_j": v1["uncertainty_mean_j"],
                "v2_ecpc_j": v2["ecpc_verifiable_j"],
                "v1_ecpc_j": v1["ecpc_verifiable_j"],
            }
        )
    return comparisons


RUN_CSV_COLUMNS = [
    "timestamp_utc",
    "environment_profile",
    "experiment_phase",
    "baseline_protocol",
    "target_id",
    "target_type",
    "cloud_provider",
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
    "ttft_s",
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
    "it_energy_j",
    "cold_load_energy_j",
    "warm_up_energy_j",
    "prefill_energy_j",
    "decode_energy_j",
    "teardown_energy_j",
    "prefill_j_per_input_token",
    "decode_j_per_output_token",
    "lifecycle_overhead_j",
    "marginal_inference_energy_j",
    "conservation_verified",
    "conservation_residual_j",
    "uncertainty_j",
    "scenario_envelope_j",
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
    "baseline_protocol",
    "total_runs",
    "ok_runs",
    "error_runs",
    "stable_runs",
    "valid_verdict_runs",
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
    "baseline_power_mean_w",
    "baseline_drift_mean_pct",
    "gross_energy_mean_j",
    "gross_energy_stdev_j",
    "net_or_modelled_energy_mean_j",
    "net_or_modelled_energy_stdev_j",
    "uncertainty_mean_j",
    "scenario_envelope_mean_j",
    "energy_per_token_mean_j",
    "ecpc_verifiable_j",
]

COMPARISON_CSV_COLUMNS = [
    "target_id",
    "model_name",
    "v2_ok_runs",
    "v1_ok_runs",
    "v2_stable_runs",
    "v1_stable_runs",
    "v2_valid_verdict_runs",
    "v1_valid_verdict_runs",
    "v2_accuracy_percent",
    "v1_accuracy_percent",
    "v2_latency_mean_s",
    "v1_latency_mean_s",
    "v2_baseline_power_mean_w",
    "v1_baseline_power_mean_w",
    "baseline_power_delta_w",
    "v2_drift_mean_pct",
    "v2_gross_energy_mean_j",
    "v1_gross_energy_mean_j",
    "v2_net_energy_mean_j",
    "v1_net_energy_mean_j",
    "net_energy_delta_j",
    "net_energy_delta_pct",
    "v2_uncertainty_mean_j",
    "v1_uncertainty_mean_j",
    "v2_ecpc_j",
    "v1_ecpc_j",
]


def _save_outputs(
    *,
    output_dir: Path,
    stamp: str,
    metadata: dict[str, Any],
    records: list[dict[str, Any]],
    phase_profiles: list[dict[str, Any]] | None = None,
) -> tuple[Path, Path, Path, Path | None, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    summaries = _compute_summaries(records)
    cat_summaries = _compute_category_summaries(records)
    comparisons = _compute_baseline_comparison(summaries)
    env_profile = str(metadata.get("environment_profile") or infer_environment_profile(metadata, records))

    json_path = output_dir / f"thesis_benchmark_{stamp}.json"
    runs_csv_path = output_dir / f"thesis_benchmark_{stamp}_runs.csv"
    phases_csv_path = output_dir / f"thesis_benchmark_{stamp}_phases.csv"
    summary_csv_path = output_dir / f"thesis_benchmark_{stamp}_summary.csv"
    comp_csv_path: Path | None = None

    payload = {
        "schema_version": "casualwatt.thesis-benchmark/2.3",
        "saved_at_utc": _utc_now(),
        "environment_profile": env_profile,
        "metadata": metadata,
        "summary": summaries,
        "summary_by_category": cat_summaries,
        "baseline_comparison": comparisons,
        "phase_profiles": list(phase_profiles or []),
        "runs": records,
    }
    json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    with runs_csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=RUN_CSV_COLUMNS, extrasaction="ignore")
        writer.writeheader()
        for rec in records:
            writer.writerow(rec)

    phases_csv_path.write_text(export_phase_segments_csv([payload]), encoding="utf-8")

    with summary_csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=SUMMARY_CSV_COLUMNS, extrasaction="ignore")
        writer.writeheader()
        for row in summaries:
            writer.writerow(row)

    if comparisons:
        comp_csv_path = output_dir / f"thesis_benchmark_{stamp}_baseline_comparison.csv"
        with comp_csv_path.open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=COMPARISON_CSV_COLUMNS, extrasaction="ignore")
            writer.writeheader()
            for row in comparisons:
                writer.writerow(row)

    return json_path, runs_csv_path, summary_csv_path, comp_csv_path, phases_csv_path


def _fmt(val: float | None, digits: int = 4, suffix: str = "") -> str:
    if val is None:
        return "n/a"
    return f"{val:.{digits}f}{suffix}"


def _parse_local_models(raw_items: list[str] | None) -> list[str]:
    if not raw_items:
        return list(LOCAL_MODELS)
    models: list[str] = []
    for item in raw_items:
        for part in item.split(","):
            cleaned = part.strip()
            if cleaned and cleaned not in models:
                models.append(cleaned)
    return models or list(LOCAL_MODELS)


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "CasualWatt Hybrid Local (Ollama CPU, Baseline v2 vs v1) + "
            "Real Cloud (Groq / OpenRouter / OpenAI / Gemini + Roofline/EcoLogits) Thesis Benchmark"
        )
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
        help="Number of replicates per task per model per experiment phase (default: 3; use 5 for full statistical power)",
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
        help="Safety max output tokens for local Ollama models (default: 4096)",
    )
    parser.add_argument(
        "--cloud-max-tokens",
        type=int,
        default=2048,
        help="Max output tokens for cloud API calls (default: 2048)",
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
        help="HTTP timeout in seconds for Ollama and Cloud calls (default: 300.0)",
    )
    parser.add_argument(
        "--ollama-host",
        default=os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434"),
        help="Ollama base URL (default: http://127.0.0.1:11434)",
    )
    parser.add_argument(
        "--local-models",
        action="append",
        default=None,
        help="Optional override/comma-separated list of local Ollama models",
    )
    parser.add_argument(
        "--cloud-provider",
        default="auto",
        choices=("auto", "groq", "openrouter", "openai", "google_genai", "gemini"),
        help="Cloud API provider: 'auto' detects all configured Groq/OpenRouter keys (or OpenAI/Gemini fallback)",
    )
    parser.add_argument(
        "--cloud-model",
        default=None,
        help="Cloud model ID when targeting a single cloud provider",
    )
    parser.add_argument(
        "--cloud-targets",
        action="append",
        default=None,
        help=(
            "Comma-separated or repeatable list of cloud targets in 'provider:model' or 'provider' format "
            "(e.g. groq:llama-3.3-70b-versatile,openrouter:auto)"
        ),
    )
    parser.add_argument(
        "--cloud-base-url",
        default=None,
        help="Optional custom OpenAI-compatible chat completions URL",
    )
    parser.add_argument(
        "--cloud-cooldown",
        type=float,
        default=None,
        help="Cooldown seconds between cloud requests (default: 2.5s; 4.5s for Google Gemini)",
    )
    parser.add_argument(
        "--cloud-max-retries",
        type=int,
        default=4,
        help="Max automatic retries on cloud HTTP 429 / transient errors (default: 4)",
    )
    parser.add_argument(
        "--ecologits-provider",
        default=None,
        help="Optional explicit provider passed to CloudEnergyOrchestrator if different from --cloud-provider",
    )
    parser.add_argument(
        "--ecologits-model",
        default=None,
        help="Optional explicit model name passed to CloudEnergyOrchestrator if different from --cloud-model",
    )
    parser.add_argument(
        "--gpu-id",
        default=None,
        help="Optional datacenter GPU ID override for Tier 2 Roofline (e.g. H100_SXM, H200_SXM, A100_80GB_SXM)",
    )
    parser.add_argument(
        "--zone",
        default="ITA",
        help="Electricity mix zone ISO-3 code for Tier 3 EcoLogits (default: ITA)",
    )
    parser.add_argument(
        "--no-cloud",
        action="store_true",
        default=False,
        help="Skip the cloud benchmark part",
    )
    parser.add_argument(
        "--only-cloud",
        action="store_true",
        default=False,
        help="Skip local Ollama experiments and run only the cloud benchmark",
    )
    parser.add_argument(
        "--only-local",
        action="store_true",
        default=False,
        help="Alias for --no-cloud",
    )
    parser.add_argument(
        "--baseline-mode",
        default="v2",
        choices=("both", "v2", "v1", "none"),
        help=(
            "Baseline protocol experiment mode: 'v2' balanced pre/post only (default), "
            "'both' back-to-back comparison (baseline-v2 pre/post then baseline-legacy-v1 pre-only), "
            "'v1' pre-only, or 'none' gross only"
        ),
    )
    parser.add_argument(
        "--no-baseline",
        action="store_true",
        default=False,
        help="Deprecated alias for --baseline-mode none",
    )
    parser.add_argument(
        "--baseline-blocks",
        type=int,
        default=1,
        help="Number of baseline blocks per phase (default: 1)",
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
        default=5.0,
        help="Wait seconds after inference before post-workload idle baseline capture in v2 (default: 5.0)",
    )
    parser.add_argument(
        "--baseline-max-cv",
        type=float,
        default=50.0,
        help="Maximum acceptable idle CV%% for baseline stability (default: 50.0)",
    )
    parser.add_argument(
        "--baseline-max-drift",
        type=float,
        default=40.0,
        help="Maximum acceptable pre/post baseline drift%% in v2 (default: 40.0)",
    )
    parser.add_argument(
        "--cooldown",
        type=float,
        default=8.0,
        help="Cooldown seconds between measured local replicates and after warm-up (default: 8.0)",
    )
    parser.add_argument(
        "--phase-cooldown",
        type=float,
        default=10.0,
        help="Cooldown seconds between Experiment 1 (v2) and Experiment 2 (v1) (default: 10.0)",
    )
    parser.add_argument(
        "--environment-profile",
        default="auto",
        choices=("auto", "windows_cpu_emi", "linux_live_cpu_rapl", "colab_gpu_nvml"),
        help="Explicit campaign environment label (default: auto-detected from OS & sensor)",
    )
    phase_group = parser.add_mutually_exclusive_group()
    phase_group.add_argument(
        "--enable-phases",
        dest="enable_phases",
        action="store_true",
        default=True,
        help="Capture 5-phase lifecycle decomposition (cold_load/warm_up/prefill/decode/teardown) and per-run TTFT checkpoints (default: enabled)",
    )
    phase_group.add_argument(
        "--no-phases",
        dest="enable_phases",
        action="store_false",
        help="Disable 5-phase lifecycle checkpoints",
    )
    parser.add_argument(
        "--teardown-tail",
        type=float,
        default=1.5,
        help="Power-tail observation window in seconds after keep_alive=0 model unload during teardown phase (default: 1.5)",
    )
    parser.add_argument(
        "--output-dir",
        default="thesis_results",
        help="Directory where JSON, CSV, and thesis report files are saved (default: thesis_results)",
    )
    return parser.parse_args(argv)


def _measure_model_lifecycle_phases(
    *,
    model_name: str,
    probe_task: CleanRoomTaskSpec,
    ollama: OllamaBackend,
    args: argparse.Namespace,
    env_profile: str,
    baseline_protocol: str,
    source_factory: Callable[[], EnergySource] = create_energy_source,
) -> dict[str, Any] | None:
    """Measure complete 5-phase lifecycle (cold_load -> warm_up -> prefill -> decode -> teardown) with keep_alive=0."""
    source: EnergySource | None = None
    try:
        # 1. Force cold state before opening counter window
        try:
            ollama.unload_model(model_name)
            time.sleep(min(2.0, max(0.5, float(args.teardown_tail))))
        except Exception:
            pass

        source = source_factory()
        if not source.available:
            return None

        use_baseline = baseline_protocol in {"baseline-v2", "baseline-legacy-v1"}
        capture_post = baseline_protocol == "baseline-v2"
        baseline_snap = None
        baseline_analysis = None
        b_workflow = None
        if use_baseline:
            req_stub = MeasurementRequest(
                workload_id=f"phase_probe:{model_name}",
                method=getattr(source, "method", "unknown"),
                domain=getattr(source, "domain", "unknown"),
                session_id=f"phase-sess-{uuid4().hex[:8]}",
                result_id=f"phase-res-{uuid4().hex[:8]}",
                run_id=f"phase-run-{uuid4().hex[:8]}",
            )
            b_factory = _build_baseline_factory(
                run_id=req_stub.run_id,
                protocol_version=baseline_protocol,
                capture_post_phase=capture_post,
                blocks=args.baseline_blocks,
                min_duration_s=args.baseline_min_duration,
                max_duration_s=args.baseline_min_duration + 2.0,
                sample_interval_s=0.5,
                cooldown_s=args.baseline_post_cooldown,
                max_cv_percent=args.baseline_max_cv,
                max_drift_percent=args.baseline_max_drift,
            )
            b_workflow = b_factory(req_stub, source)
            b_workflow.begin()

        checkpoints: list[PhaseCheckpoint] = []
        start_reading = source.read()

        # Phase 1: cold_load (minimal 1-token request to isolate deserialization/allocation)
        checkpoints.append(PhaseCheckpoint(InferencePhase.COLD_LOAD, "start", start_reading))
        cold_out = ollama.run(
            model=model_name,
            prompt="Hi",
            temperature=args.temperature,
            num_predict=1,
            think=(False if args.no_think else None),
            stream=False,
        )
        r_after_cold = source.read()
        checkpoints.append(PhaseCheckpoint(InferencePhase.COLD_LOAD, "end", r_after_cold))

        # Phase 2: warm_up
        checkpoints.append(PhaseCheckpoint(InferencePhase.WARM_UP, "start", r_after_cold))
        ollama.run(
            model=model_name,
            prompt="Reply with OK.",
            temperature=args.temperature,
            num_predict=16,
            think=(False if args.no_think else None),
            stream=False,
        )
        r_after_warm = source.read()
        checkpoints.append(PhaseCheckpoint(InferencePhase.WARM_UP, "end", r_after_warm))

        # Phases 3 & 4: prefill -> decode separated at exact streaming first-token arrival (TTFT)
        checkpoints.append(PhaseCheckpoint(InferencePhase.PREFILL, "start", r_after_warm))
        first_tok_marked = {"done": False}

        def _on_first_token() -> None:
            if not first_tok_marked["done"]:
                first_tok_marked["done"] = True
                try:
                    checkpoints.append(PhaseCheckpoint(InferencePhase.DECODE, "start", source.read()))
                except Exception:
                    pass

        inf_out = ollama.run(
            model=model_name,
            prompt=probe_task.prompt,
            temperature=args.temperature,
            num_predict=args.num_predict,
            think=(False if args.no_think else None),
            stream=True,
            on_first_token=_on_first_token,
        )
        r_after_decode = source.read()
        checkpoints.append(
            PhaseCheckpoint(
                InferencePhase.DECODE if first_tok_marked["done"] else InferencePhase.PREFILL,
                "end",
                r_after_decode,
            )
        )

        # Phase 5: teardown (keep_alive=0 + power-tail observation)
        checkpoints.append(PhaseCheckpoint(InferencePhase.TEARDOWN, "start", r_after_decode))
        try:
            ollama.unload_model(model_name)
        except Exception:
            pass
        if args.teardown_tail > 0:
            time.sleep(float(args.teardown_tail))
        end_reading = source.read()
        checkpoints.append(PhaseCheckpoint(InferencePhase.TEARDOWN, "end", end_reading))

        if b_workflow is not None:
            session_rec = b_workflow.finish()
            baseline_analysis = session_rec.analysis
            baseline_snap = baseline_analysis.snapshot if baseline_analysis is not None else None

        breakdown = aggregate_phase_breakdown(
            start_reading=start_reading,
            end_reading=end_reading,
            checkpoints=checkpoints,
            baseline=baseline_snap,
            baseline_analysis=baseline_analysis,
            token_counts={
                "prompt_tokens": int(inf_out.get("prompt_tokens") or 0),
                "completion_tokens": int(inf_out.get("completion_tokens") or 0),
            },
            ollama_durations_s={
                "cold_load": float(cold_out.get("load_duration_s") or 0.0),
                "prefill": float(inf_out.get("prompt_eval_duration_s") or 0.0),
                "decode": float(inf_out.get("eval_duration_s") or 0.0),
            },
        )
        amort_curve = {
            str(n): (
                round(val, 6)
                if (val := breakdown.amortized_energy_per_request(n)) is not None
                else None
            )
            for n in AMORTIZATION_NS
        }
        return {
            "recorded_at_utc": _utc_now(),
            "environment_profile": env_profile,
            "model_name": model_name,
            "baseline_protocol": baseline_protocol,
            "prompt_id": probe_task.id,
            "energy_method": getattr(source, "method", "unknown"),
            "energy_domain": getattr(source, "domain", "unknown"),
            "prompt_tokens": int(inf_out.get("prompt_tokens") or 0),
            "completion_tokens": int(inf_out.get("completion_tokens") or 0),
            "teardown_tail_s": float(args.teardown_tail),
            "baseline_power_w": baseline_snap.power_w if baseline_snap is not None else None,
            "amortization_curve": amort_curve,
            "phase_breakdown": breakdown.as_dict(),
        }
    except Exception as exc:
        print(f"  [PHASE-PROBE] Avviso: profilo 5-fasi non riuscito per {model_name} ({exc})")
        return None
    finally:
        if source is not None:
            close_fn = getattr(source, "close", None)
            if callable(close_fn):
                try:
                    close_fn()
                except Exception:
                    pass


def _make_local_source_factory(args: argparse.Namespace) -> Callable[[], EnergySource]:
    env_choice = str(getattr(args, "environment_profile", "auto") or "auto").strip().lower()
    gpu_id = int(getattr(args, "gpu_id", 0) or 0)
    prefer_gpu = env_choice == "colab_gpu_nvml"
    allow_gpu = env_choice in ("auto", "colab_gpu_nvml")
    return lambda: create_energy_source(
        allow_gpu_fallback=allow_gpu,
        prefer_gpu_nvml=prefer_gpu,
        gpu_index=gpu_id,
    )


def _run_local_phase(
    *,
    phase_index: int,
    phase_label: str,
    baseline_protocol: str,
    env_profile: str,
    local_models: list[str],
    tasks: tuple[CleanRoomTaskSpec, ...],
    args: argparse.Namespace,
    stamp: str,
    ollama: OllamaBackend,
    sensor_available: bool,
    sensor_method: str,
    sensor_domain: str,
    sensor_reason: str | None,
    source_factory: Callable[[], EnergySource],
    output_dir: Path,
    metadata: dict[str, Any],
    records: list[dict[str, Any]],
    phase_profiles: list[dict[str, Any]],
) -> None:
    capture_post = baseline_protocol == "baseline-v2"
    use_baseline = baseline_protocol in {"baseline-v2", "baseline-legacy-v1"}

    print(
        f"\n--- [LOCAL EXPERIMENT {phase_index}] Env={env_profile} Baseline={baseline_protocol} "
        f"(capture_post={capture_post}, phases={bool(args.enable_phases)}) ---"
    )
    for model_name in local_models:
        print(f"\n[LOCAL | {env_profile} | {baseline_protocol}] Model: {model_name}")
        target_id = f"local:{model_name}"

        # Capture full 5-phase lifecycle probe once per model during first phase (baseline-v2)
        if phase_index == 1 and sensor_available and args.enable_phases and tasks:
            print("  [PHASE-PROBE] Misura 5 fasi (cold_load/warm_up/prefill/decode/teardown)...", flush=True)
            prof = _measure_model_lifecycle_phases(
                model_name=model_name,
                probe_task=tasks[0],
                ollama=ollama,
                args=args,
                env_profile=env_profile,
                baseline_protocol=baseline_protocol,
                source_factory=source_factory,
            )
            if prof is not None:
                phase_profiles.append(prof)
                bd = prof["phase_breakdown"]
                print(
                    f"  [PHASE-PROBE] cold={_fmt(bd.get('cold_load_energy_j'), 2, 'J')} "
                    f"warm={_fmt(bd.get('warm_up_energy_j'), 2, 'J')} "
                    f"prefill={_fmt(bd.get('prefill_energy_j'), 2, 'J')} "
                    f"decode={_fmt(bd.get('decode_energy_j'), 2, 'J')} "
                    f"teardown={_fmt(bd.get('teardown_energy_j'), 2, 'J')} "
                    f"tel_ok={bd.get('conservation_verified')}"
                )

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
            warmup_cooldown_s = max(float(args.cooldown), float(args.baseline_post_cooldown), 0.0)
            if warmup_cooldown_s > 0:
                print(f"  [PAUSE] Post-warmup cooldown {warmup_cooldown_s:.1f}s (stabilizzazione CPU/GPU)...", flush=True)
                time.sleep(warmup_cooldown_s)

        for task in tasks:
            for rep in range(1, args.runs + 1):
                run_ts = _utc_now()
                run_id = f"thesis-{stamp}-{uuid4().hex[:8]}"
                session_id = f"sess-{uuid4().hex[:8]}"
                outcome_box: dict[str, Any] = {}
                phase_box: dict[str, Any] = {"checkpoints": [], "start": None, "end": None}

                try:
                    if sensor_available:
                        b_factory = (
                            None
                            if not use_baseline
                            else _build_baseline_factory(
                                run_id=run_id,
                                protocol_version=baseline_protocol,
                                capture_post_phase=capture_post,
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
                            workload_id=f"{baseline_protocol}:{model_name}:{task.id}:r{rep}",
                            method=sensor_method,
                            domain=sensor_domain,
                            session_id=session_id,
                            result_id=f"res-{uuid4().hex[:8]}",
                            run_id=run_id,
                            metadata={
                                "environment_profile": env_profile,
                                "experiment_phase": phase_label,
                                "baseline_protocol": baseline_protocol,
                                "prompt_id": task.id,
                                "task_class": task.task_class,
                                "replicate": rep,
                            },
                            configuration={
                                "model": model_name,
                                "baseline_protocol": baseline_protocol,
                                "temperature": args.temperature,
                                "num_predict": args.num_predict,
                            },
                        )

                        shared_source_box: dict[str, EnergySource | None] = {"src": None}

                        def _make_shared_source() -> EnergySource:
                            src = source_factory()
                            shared_source_box["src"] = src
                            return src

                        def _run_ollama_once() -> None:
                            src = shared_source_box["src"]
                            if args.enable_phases and src is not None and src.available:
                                r_start = src.read()
                                phase_box["start"] = r_start
                                phase_box["checkpoints"].append(
                                    PhaseCheckpoint(InferencePhase.PREFILL, "start", r_start)
                                )
                                marked = {"done": False}

                                def _mark_first_tok() -> None:
                                    if not marked["done"]:
                                        marked["done"] = True
                                        try:
                                            phase_box["checkpoints"].append(
                                                PhaseCheckpoint(InferencePhase.DECODE, "start", src.read())
                                            )
                                        except Exception:
                                            pass

                                outcome_box["outcome"] = ollama.run(
                                    model=model_name,
                                    prompt=task.prompt,
                                    temperature=args.temperature,
                                    num_predict=args.num_predict,
                                    think=(False if args.no_think else None),
                                    stream=True,
                                    on_first_token=_mark_first_tok,
                                )
                                r_end = src.read()
                                phase_box["end"] = r_end
                                phase_box["checkpoints"].append(
                                    PhaseCheckpoint(
                                        InferencePhase.DECODE if marked["done"] else InferencePhase.PREFILL,
                                        "end",
                                        r_end,
                                    )
                                )
                            else:
                                outcome_box["outcome"] = ollama.run(
                                    model=model_name,
                                    prompt=task.prompt,
                                    temperature=args.temperature,
                                    num_predict=args.num_predict,
                                    think=(False if args.no_think else None),
                                )

                        runner = MeasurementRunner(
                            observer=_NoopObserver(),
                            source_factory=_make_shared_source,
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
                        energy_basis = (
                            f"incremental_{sensor_domain}" if inc_j is not None else f"gross_{sensor_domain}"
                        )
                        energy_kind = (
                            mres.incremental_energy.kind.value
                            if mres.incremental_energy is not None
                            else (mres.gross_energy.kind.value if mres.gross_energy is not None else "unavailable")
                        )

                        run_phase_dict: dict[str, Any] | None = None
                        if (
                            args.enable_phases
                            and phase_box["start"] is not None
                            and phase_box["end"] is not None
                            and phase_box["checkpoints"]
                        ):
                            run_bd = aggregate_phase_breakdown(
                                start_reading=phase_box["start"],
                                end_reading=phase_box["end"],
                                checkpoints=phase_box["checkpoints"],
                                baseline=mres.baseline,
                                baseline_analysis=b_analysis,
                                token_counts={
                                    "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
                                    "completion_tokens": int(outcome.get("completion_tokens") or 0),
                                },
                                ollama_durations_s={
                                    "prefill": float(outcome.get("prompt_eval_duration_s") or 0.0),
                                    "decode": float(outcome.get("eval_duration_s") or 0.0),
                                },
                            )
                            run_phase_dict = run_bd.as_dict()

                        rec = {
                            "timestamp_utc": run_ts,
                            "environment_profile": env_profile,
                            "experiment_phase": phase_label,
                            "baseline_protocol": baseline_protocol,
                            "target_id": target_id,
                            "target_type": "local_ollama",
                            "cloud_provider": None,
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
                            "ttft_s": float(outcome.get("ttft_s") or 0.0),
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
                            "it_energy_j": None,
                            "cold_load_energy_j": run_phase_dict.get("cold_load_energy_j") if run_phase_dict else None,
                            "warm_up_energy_j": run_phase_dict.get("warm_up_energy_j") if run_phase_dict else None,
                            "prefill_energy_j": run_phase_dict.get("prefill_energy_j") if run_phase_dict else None,
                            "decode_energy_j": run_phase_dict.get("decode_energy_j") if run_phase_dict else None,
                            "teardown_energy_j": run_phase_dict.get("teardown_energy_j") if run_phase_dict else None,
                            "prefill_j_per_input_token": run_phase_dict.get("prefill_j_per_input_token") if run_phase_dict else None,
                            "decode_j_per_output_token": run_phase_dict.get("decode_j_per_output_token") if run_phase_dict else None,
                            "lifecycle_overhead_j": run_phase_dict.get("lifecycle_overhead_j") if run_phase_dict else None,
                            "marginal_inference_energy_j": run_phase_dict.get("marginal_inference_energy_j") if run_phase_dict else None,
                            "conservation_verified": run_phase_dict.get("conservation_verified") if run_phase_dict else None,
                            "conservation_residual_j": run_phase_dict.get("conservation_residual_j") if run_phase_dict else None,
                            "phase_breakdown": run_phase_dict,
                            "uncertainty_j": unc_j,
                            "scenario_envelope_j": None,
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
                            "experiment_phase": phase_label,
                            "baseline_protocol": baseline_protocol,
                            "target_id": target_id,
                            "target_type": "local_ollama",
                            "cloud_provider": None,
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
                            "it_energy_j": None,
                            "prefill_energy_j": None,
                            "decode_energy_j": None,
                            "uncertainty_j": None,
                            "scenario_envelope_j": None,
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
                        f"lat={rec['latency_s']:.2f}s in={rec['prompt_tokens']} out={rec['completion_tokens']} "
                        f"gross={_fmt(rec['gross_energy_j'], 2, 'J')} "
                        f"net={_fmt(rec['net_or_modelled_energy_j'], 2, 'J')} "
                        f"base={_fmt(rec['baseline_power_w'], 2, 'W')} "
                        f"ok={rec['auto_correct']} verdict={rec['quality_verdict']}"
                    )
                except Exception as exc:
                    rec = {
                        "timestamp_utc": run_ts,
                        "experiment_phase": phase_label,
                        "baseline_protocol": baseline_protocol,
                        "target_id": target_id,
                        "target_type": "local_ollama",
                        "cloud_provider": None,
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
                        "it_energy_j": None,
                        "prefill_energy_j": None,
                        "decode_energy_j": None,
                        "uncertainty_j": None,
                        "scenario_envelope_j": None,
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

        _save_outputs(
            output_dir=output_dir,
            stamp=stamp,
            metadata=metadata,
            records=records,
            phase_profiles=phase_profiles,
        )


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    if args.no_baseline:
        args.baseline_mode = "none"
    if args.only_local:
        args.no_cloud = True

    tasks = select_benchmark_tasks(args.suite)
    local_models = _parse_local_models(args.local_models)
    baseline_phases = _resolve_baseline_phases(args.baseline_mode)
    cloud_enabled = not args.no_cloud

    cloud_targets = (
        resolve_cloud_targets(
            requested_provider=args.cloud_provider,
            requested_model=args.cloud_model,
            requested_targets=args.cloud_targets,
            requested_base_url=args.cloud_base_url,
        )
        if cloud_enabled
        else []
    )
    default_cloud_cooldown = (
        4.5
        if any(t.provider == "google_genai" for t in cloud_targets)
        else 2.5
    )
    cloud_cooldown_s = (
        float(args.cloud_cooldown)
        if args.cloud_cooldown is not None
        else default_cloud_cooldown
    )

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    output_dir = Path(args.output_dir).resolve()

    ollama = OllamaBackend(host=args.ollama_host, timeout_s=args.timeout)
    cloud_orch = CloudEnergyOrchestrator()

    print("========================================================================")
    print(" CasualWatt - Thesis Validation Benchmark (MAEF Clean-Room Suite)")
    print("========================================================================")
    print(f"Started UTC   : {_utc_now()}")
    print(f"Host OS       : {platform.system()} {platform.release()} ({platform.machine()})")
    print(f"Python        : {platform.python_version()}")
    print(f"Output Dir    : {output_dir}")
    print(f"Ollama Host   : {ollama._host}")
    print(f"Suite         : {args.suite} ({len(tasks)} tasks) x {args.runs} replicates")
    print(f"Baseline Mode : {args.baseline_mode} -> {baseline_phases}")
    print(f"Local Models  : {', '.join(local_models) if not args.only_cloud else 'SKIPPED (--only-cloud)'}")
    print(
        "Cloud Targets : "
        + (", ".join(f"{t.provider}:{t.model_name}" for t in cloud_targets) if cloud_enabled else "DISABLED")
    )
    print("------------------------------------------------------------------------")

    installed_ollama: set[str] = set()
    if not args.only_cloud:
        try:
            installed_ollama = set(ollama.list_models())
            missing = [m for m in local_models if m not in installed_ollama]
            if missing:
                print(f"[OLLAMA] Attenzione - modelli non trovati localmente: {', '.join(missing)}")
                print("         Esegui 'ollama pull <modello>' se necessario prima della corsa.")
            else:
                print(f"[OLLAMA] Tutti i {len(local_models)} modelli locali risultano presenti.")
        except Exception as exc:
            print(f"[OLLAMA] Impossibile interrogare /api/tags ({exc})")

    # 1. Probe hardware sensors and OS quiescence
    caps = probe_capabilities()
    caps_dict = {k: v.as_dict() for k, v in caps.items()}
    quiescence = EnvironmentQuiescenceProbe().check(mode=ExecutionEnvironmentMode.QUIET_LAB)
    quiescence_dict = quiescence.as_dict()

    sensor_available = False
    sensor_method = "unavailable"
    sensor_domain = "cpu_package"
    sensor_reason = None
    local_source_factory = _make_local_source_factory(args)
    try:
        probe_src = local_source_factory()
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

    resolved_env_profile = (
        args.environment_profile
        if args.environment_profile != "auto"
        else infer_environment_profile(
            {
                "host": {"system": platform.system()},
                "sensor_probe": {
                    "primary_method": sensor_method,
                    "primary_domain": sensor_domain,
                },
            }
        )
    )
    print(f"[ENV   ] environment_profile={resolved_env_profile} phases={bool(args.enable_phases)}")

    metadata: dict[str, Any] = {
        "started_at_utc": _utc_now(),
        "environment_profile": resolved_env_profile,
        "host": {
            "system": platform.system(),
            "release": platform.release(),
            "version": platform.version(),
            "machine": platform.machine(),
            "processor": platform.processor(),
            "python_version": platform.python_version(),
        },
        "config": {
            "environment_profile": resolved_env_profile,
            "enable_phases": bool(args.enable_phases),
            "teardown_tail_s": float(args.teardown_tail),
            "suite": args.suite,
            "runs": args.runs,
            "warmup": args.warmup,
            "num_predict": args.num_predict,
            "cloud_max_tokens": args.cloud_max_tokens,
            "no_think": bool(args.no_think),
            "temperature": args.temperature,
            "ollama_host": ollama._host,
            "local_models": local_models if not args.only_cloud else [],
            "installed_ollama_models": sorted(installed_ollama),
            "cloud_enabled": cloud_enabled,
            "cloud_targets": [
                {
                    "provider": t.provider,
                    "model_name": t.model_name,
                    "endpoint": t.endpoint,
                }
                for t in cloud_targets
            ],
            "cloud_cooldown_s": cloud_cooldown_s,
            "cloud_max_retries": args.cloud_max_retries,
            "ecologits_provider": args.ecologits_provider,
            "ecologits_model": args.ecologits_model,
            "gpu_id": args.gpu_id,
            "electricity_mix_zone": args.zone,
            "baseline_mode": args.baseline_mode,
            "baseline_phases": baseline_phases,
            "baseline_blocks": args.baseline_blocks,
            "baseline_min_duration_s": args.baseline_min_duration,
            "baseline_post_cooldown_s": args.baseline_post_cooldown,
            "baseline_max_cv_percent": args.baseline_max_cv,
            "baseline_max_drift_percent": args.baseline_max_drift,
            "cooldown_s": args.cooldown,
            "phase_cooldown_s": args.phase_cooldown,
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
    phase_profiles: list[dict[str, Any]] = []

    # 2. Local Experiments (1 or 2 identical back-to-back phases for v2 vs v1)
    if not args.only_cloud:
        for p_idx, b_proto in enumerate(baseline_phases, start=1):
            phase_label = f"exp{p_idx}_{b_proto.replace('-', '_')}"
            _run_local_phase(
                phase_index=p_idx,
                phase_label=phase_label,
                baseline_protocol=b_proto,
                env_profile=resolved_env_profile,
                local_models=local_models,
                tasks=tasks,
                args=args,
                stamp=stamp,
                ollama=ollama,
                sensor_available=sensor_available,
                sensor_method=sensor_method,
                sensor_domain=sensor_domain,
                sensor_reason=sensor_reason,
                source_factory=local_source_factory,
                output_dir=output_dir,
                metadata=metadata,
                records=records,
                phase_profiles=phase_profiles,
            )
            if p_idx < len(baseline_phases) and args.phase_cooldown > 0:
                print(
                    f"\n[PAUSE] Raffreddamento CPU {args.phase_cooldown:.1f}s "
                    "prima della fase baseline successiva..."
                )
                time.sleep(args.phase_cooldown)

    # 3. Cloud Models (Groq / OpenRouter / OpenAI / Gemini + Roofline/EcoLogits)
    if cloud_enabled:
        single_cloud = len(cloud_targets) == 1
        for cloud_target in cloud_targets:
            est_provider = (args.ecologits_provider if single_cloud and args.ecologits_provider else cloud_target.provider)
            est_model = (args.ecologits_model if single_cloud and args.ecologits_model else cloud_target.model_name)
            print(
                f"\n--- [CLOUD EXPERIMENT] {cloud_target.provider}:{cloud_target.model_name} "
                f"(estimator={est_provider}/{est_model}) ---"
            )
            target_id = f"cloud:{cloud_target.provider}:{cloud_target.model_name}"
            target_type = f"cloud_{cloud_target.provider}"

            if not cloud_target.api_key:
                print(
                    f"[!] {cloud_target.api_key_env} non trovata nelle variabili d'ambiente: "
                    f"chiamate {cloud_target.provider} saltate."
                )
                print(
                    "    Imposta GROQ_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY o GEMINI_API_KEY "
                    "prima di lanciare lo script."
                )
                for task in tasks:
                    records.append(
                        {
                            "timestamp_utc": _utc_now(),
                            "experiment_phase": "cloud",
                            "baseline_protocol": "not_applicable",
                            "target_id": target_id,
                            "target_type": target_type,
                            "cloud_provider": cloud_target.provider,
                            "model_name": cloud_target.model_name,
                            "prompt_id": task.id,
                            "task_class": task.task_class,
                            "prompt_category": task.category,
                            "replicate": 1,
                            "status": "skipped",
                            "error": f"{cloud_target.api_key_env}_not_set",
                            "latency_s": None,
                            "load_duration_s": None,
                            "prompt_eval_duration_s": None,
                            "eval_duration_s": None,
                            "prompt_tokens": None,
                            "completion_tokens": None,
                            "energy_basis": "unavailable",
                            "energy_kind": "unavailable",
                            "energy_method": "cloud-orchestrator",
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
                            "it_energy_j": None,
                            "prefill_energy_j": None,
                            "decode_energy_j": None,
                            "uncertainty_j": None,
                            "scenario_envelope_j": None,
                            "range_min_j": None,
                            "range_max_j": None,
                            "pue": None,
                            "quality_verdict": "skipped",
                            "quality_raw_status": "SKIPPED",
                            "energy_notes": f"{cloud_target.api_key_env}_not_set",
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
                            api_res = call_real_cloud_api(
                                target=cloud_target,
                                prompt=task.prompt,
                                num_predict=args.cloud_max_tokens,
                                temperature=args.temperature,
                                timeout_s=args.timeout,
                                max_retries=args.cloud_max_retries,
                            )
                            text = str(api_res.get("text") or "")
                            thinking_text = str(api_res.get("thinking") or "")
                            ev = evaluate_task_response(task, text, thinking_text)

                            est_req = CloudEstimationRequest(
                                provider=est_provider,
                                model_name=est_model,
                                prompt_tokens=int(api_res["prompt_tokens"]),
                                completion_tokens=max(1, int(api_res["completion_tokens"])),
                                duration_s=float(api_res["latency_s"]),
                                gpu_id=args.gpu_id,
                                electricity_mix_zone=args.zone,
                            )
                            cloud_est = cloud_orch.estimate(est_req)
                            notes = cloud_est.unavailable_reason or cloud_est.qualification_reason

                            rec = {
                                "timestamp_utc": run_ts,
                                "experiment_phase": "cloud",
                                "baseline_protocol": "not_applicable",
                                "target_id": target_id,
                                "target_type": target_type,
                                "cloud_provider": cloud_target.provider,
                                "model_name": cloud_target.model_name,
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
                                "it_energy_j": cloud_est.it_energy_j,
                                "prefill_energy_j": cloud_est.prefill_energy_j,
                                "decode_energy_j": cloud_est.decode_energy_j,
                                "uncertainty_j": cloud_est.uncertainty_j,
                                "scenario_envelope_j": cloud_est.scenario_envelope_semi_width_j,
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
                                "thinking_text": thinking_text,
                            }
                            records.append(rec)
                            print(
                                f"  [{task.id} r{rep}/{args.runs}] "
                                f"lat={rec['latency_s']:.2f}s in={rec['prompt_tokens']} out={rec['completion_tokens']} "
                                f"cloud_est={_fmt(rec['net_or_modelled_energy_j'], 4, 'J')} "
                                f"tier={cloud_est.tier} ok={rec['auto_correct']}"
                            )
                            if cloud_est.total_energy_j is None and rep == 1:
                                print(f"    [NOTE] Cloud energy unavailable: {notes}")
                        except Exception as exc:
                            rec = {
                                "timestamp_utc": run_ts,
                                "experiment_phase": "cloud",
                                "baseline_protocol": "not_applicable",
                                "target_id": target_id,
                                "target_type": target_type,
                                "cloud_provider": cloud_target.provider,
                                "model_name": cloud_target.model_name,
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
                                "energy_method": "cloud-orchestrator",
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
                                "it_energy_j": None,
                                "prefill_energy_j": None,
                                "decode_energy_j": None,
                                "uncertainty_j": None,
                                "scenario_envelope_j": None,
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

                        if cloud_cooldown_s > 0 and not (task == tasks[-1] and rep == args.runs):
                            time.sleep(cloud_cooldown_s)

            _save_outputs(
                output_dir=output_dir,
                stamp=stamp,
                metadata=metadata,
                records=records,
                phase_profiles=phase_profiles,
            )

    # 4. Final save & summary + automatic Thesis Report Bundle (MD / LaTeX / HTML / Phases CSV)
    metadata["finished_at_utc"] = _utc_now()
    json_path, runs_csv_path, summary_csv_path, comp_csv_path, phases_csv_path = _save_outputs(
        output_dir=output_dir,
        stamp=stamp,
        metadata=metadata,
        records=records,
        phase_profiles=phase_profiles,
    )
    saved_campaign = json.loads(json_path.read_text(encoding="utf-8"))
    report_bundle = write_thesis_report_bundle(
        [saved_campaign],
        output_dir,
        stem=f"thesis_benchmark_{stamp}",
    )

    summaries = _compute_summaries(records)
    comparisons = _compute_baseline_comparison(summaries)

    print("\n========================================================================")
    print(" RIEPILOGO AGGREGATO PER LA TESI (MULTI-AMBIENTE + 5-FASI)")
    print("========================================================================")
    for s in summaries:
        acc_str = _fmt(s["accuracy_percent"], 1, "%") if s["accuracy_percent"] is not None else "n/a"
        l1_str = _fmt(s["l1_compliance_percent"], 1, "%") if s["l1_compliance_percent"] is not None else "n/a"
        print(
            f"- {s['target_id']} [{s['baseline_protocol']}] | ok={s['ok_runs']}/{s['total_runs']} "
            f"| acc={acc_str} | l1={l1_str} "
            f"| lat={_fmt(s['latency_mean_s'], 2, 's')} "
            f"| gross={_fmt(s['gross_energy_mean_j'], 3, 'J')} "
            f"| net/cloud={_fmt(s['net_or_modelled_energy_mean_j'], 3, 'J')} "
            f"| ECPC={_fmt(s['ecpc_verifiable_j'], 3, 'J')}"
        )

    if comparisons:
        print("\n------------------------------------------------------------------------")
        print(" CONFRONTO BASELINE-V2 (PRE/POST) vs BASELINE-LEGACY-V1 (PRE-ONLY)")
        print("------------------------------------------------------------------------")
        for c in comparisons:
            print(
                f"- {c['target_id']} | base_v2={_fmt(c['v2_baseline_power_mean_w'], 2, 'W')} "
                f"vs base_v1={_fmt(c['v1_baseline_power_mean_w'], 2, 'W')} "
                f"| net_v2={_fmt(c['v2_net_energy_mean_j'], 2, 'J')} "
                f"vs net_v1={_fmt(c['v1_net_energy_mean_j'], 2, 'J')} "
                f"| delta={_fmt(c['net_energy_delta_pct'], 2, '%')} "
                f"| valid={c['v2_valid_verdict_runs']}/{c['v1_valid_verdict_runs']}"
            )

    print("\n------------------------------------------------------------------------")
    print(" RISULTATI SALVATI SU DISCO (LOSSLESS + REPORT TESI):")
    print(f"   JSON completo     : {json_path}")
    print(f"   CSV repliche      : {runs_csv_path}")
    print(f"   CSV segmenti fasi : {phases_csv_path}")
    print(f"   CSV riepilogo     : {summary_csv_path}")
    if comp_csv_path is not None:
        print(f"   CSV confronto     : {comp_csv_path}")
    print(f"   Report Markdown   : {report_bundle['markdown']}")
    print(f"   Tabelle LaTeX     : {report_bundle['latex']}")
    print(f"   Report HTML       : {report_bundle['html']}")
    print("========================================================================")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
