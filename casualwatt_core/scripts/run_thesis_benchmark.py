"""Automated thesis experimental validation benchmark for CasualWatt v2.

Runs on Windows (CPU-only via Windows EMI) or Linux (RAPL / NVML) and saves
full structured results (JSON + runs CSV + summary CSV) to disk incrementally
and at completion.

Models configured by default:
- Local Ollama models (CPU):
  1. hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest
  2. functiongemma:270m
  3. llama3.2:3b
- Real Cloud Model (Google Gemini REST API + CasualWatt EcoLogits estimator):
  4. gemini-2.5-flash (provider: google_genai)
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

DEFAULT_CLOUD_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
CLOUD_PROVIDER = "google_genai"


@dataclass(frozen=True)
class BenchmarkPrompt:
    prompt_id: str
    category: str
    text: str
    check_description: str
    validator: Callable[[str], tuple[bool | None, str]]


def _check_water_facts(response: str) -> tuple[bool, str]:
    normalized = response.lower()
    has_formula = bool(re.search(r"\bh\s*2\s*o\b|h₂o", normalized))
    has_boiling = bool(re.search(r"\b100\b", normalized))
    ok = has_formula and has_boiling
    return ok, f"formula_h2o={has_formula}, boiling_100c={has_boiling}"


def _check_joule_math(response: str) -> tuple[bool, str]:
    # 40 W * 30 s = 1200 J
    has_1200 = bool(re.search(r"\b1[.,\s]?200\b", response))
    return has_1200, f"expected_1200_found={has_1200}"


def _check_open_nonempty(response: str) -> tuple[bool | None, str]:
    words = len(response.split())
    if words == 0:
        return False, "empty_response"
    return None, f"open_ended_manual_review_required (words={words})"


BENCHMARK_PROMPTS: tuple[BenchmarkPrompt, ...] = (
    BenchmarkPrompt(
        prompt_id="fact_water",
        category="factual_verifiable",
        text="What is the chemical formula of water and its boiling point at 1 atm in degrees Celsius? Answer concisely.",
        check_description="Must mention H2O and 100 C",
        validator=_check_water_facts,
    ),
    BenchmarkPrompt(
        prompt_id="math_energy",
        category="numeric_reasoning",
        text="A server consumes 40 watts for 30 seconds. How many joules of energy does it consume? Show the formula and the final numeric result.",
        check_description="Must contain 1200",
        validator=_check_joule_math,
    ),
    BenchmarkPrompt(
        prompt_id="open_ai_impact",
        category="open_ended",
        text="Explain the environmental impact of artificial intelligence in three concise sentences.",
        check_description="Open-ended qualitative response saved for manual evaluation",
        validator=_check_open_nonempty,
    ),
)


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
) -> Callable[[MeasurementRequest, EnergySource], BaselineSessionWorkflow]:
    min_samples = max(4, int(round(min_duration_s / sample_interval_s)))
    proto = BaselineProtocolConfig(
        protocol_version="baseline-v2",
        min_samples_per_window=min_samples,
        min_window_duration_s=min_duration_s,
        max_cv_percent=15.0,
        max_pre_post_drift_percent=20.0,
        relative_drift_floor_w=1.0,
        baseline_type="system_idle",
    )
    acq = AdaptiveWindowConfig(
        min_duration_s=min_duration_s,
        max_duration_s=max(min_duration_s, max_duration_s),
        sample_interval_s=sample_interval_s,
        min_samples=min_samples,
        stability_tail_samples=min(min_samples, 3),
        max_tail_cv_percent=15.0,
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


def _compute_summaries(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for rec in records:
        grouped.setdefault(rec["target_id"], []).append(rec)

    summaries: list[dict[str, Any]] = []
    for target_id, rows in grouped.items():
        ok_rows = [r for r in rows if r["status"] == "ok"]
        latencies = [float(r["latency_s"]) for r in ok_rows if r.get("latency_s") is not None]
        comp_tokens = [float(r["completion_tokens"]) for r in ok_rows if r.get("completion_tokens") is not None]
        gross_j = [float(r["gross_energy_j"]) for r in ok_rows if r.get("gross_energy_j") is not None]
        net_j = [float(r["net_or_modelled_energy_j"]) for r in ok_rows if r.get("net_or_modelled_energy_j") is not None]

        verifiable = [r for r in ok_rows if r.get("auto_correct") is not None]
        correct_rows = [r for r in verifiable if r.get("auto_correct") is True]
        accuracy_pct = (100.0 * len(correct_rows) / len(verifiable)) if verifiable else None

        # Energy per completion token (using net/modelled if available, else gross)
        primary_j_list = net_j if net_j else gross_j
        primary_j_basis = (
            rows[0]["energy_basis"]
            if rows and primary_j_list
            else "unavailable"
        )
        e_per_tok: list[float] = []
        for r in ok_rows:
            tok = r.get("completion_tokens")
            e_val = r.get("net_or_modelled_energy_j")
            if e_val is None:
                e_val = r.get("gross_energy_j")
            if tok and tok > 0 and e_val is not None:
                e_per_tok.append(float(e_val) / float(tok))

        # ECPC: Energy Cost per Correct Answer over verifiable tasks with valid energy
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

        summaries.append(
            {
                "target_id": target_id,
                "target_type": rows[0]["target_type"],
                "model_name": rows[0]["model_name"],
                "total_runs": len(rows),
                "ok_runs": len(ok_rows),
                "error_runs": len(rows) - len(ok_rows),
                "verifiable_runs": len(verifiable),
                "correct_runs": len(correct_rows),
                "accuracy_percent": accuracy_pct,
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
        )
    return summaries


RUN_CSV_COLUMNS = [
    "timestamp_utc",
    "target_id",
    "target_type",
    "model_name",
    "prompt_id",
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
    "baseline_energy_j",
    "net_or_modelled_energy_j",
    "uncertainty_j",
    "range_min_j",
    "range_max_j",
    "pue",
    "quality_verdict",
    "energy_notes",
    "auto_correct",
    "correctness_note",
    "response_text",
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

    json_path = output_dir / f"thesis_benchmark_{stamp}.json"
    runs_csv_path = output_dir / f"thesis_benchmark_{stamp}_runs.csv"
    summary_csv_path = output_dir / f"thesis_benchmark_{stamp}_summary.csv"

    payload = {
        "schema_version": "casualwatt.thesis-benchmark/2",
        "saved_at_utc": _utc_now(),
        "metadata": metadata,
        "summary": summaries,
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
        description="CasualWatt v2 Hybrid Local (Ollama CPU) + Real Cloud (Gemini + EcoLogits) Thesis Benchmark"
    )
    parser.add_argument(
        "--runs",
        type=int,
        default=3,
        help="Number of replicates per prompt per model (default: 3; use 5 for full thesis campaign)",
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
        default=160,
        help="Max output tokens per inference (default: 160)",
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
        default=180.0,
        help="HTTP timeout in seconds for Ollama and Gemini calls (default: 180.0)",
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
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    output_dir = Path(args.output_dir).resolve()

    print("========================================================================")
    print(" CasualWatt v2 - Thesis Validation Benchmark (Local CPU + Real Cloud)")
    print("========================================================================")
    print(f"Started UTC : {_utc_now()}")
    print(f"Host OS     : {platform.system()} {platform.release()} ({platform.machine()})")
    print(f"Python      : {platform.python_version()}")
    print(f"Output Dir  : {output_dir}")
    print(f"Replicates  : {args.runs} per prompt x {len(BENCHMARK_PROMPTS)} prompts")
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
            "runs": args.runs,
            "warmup": args.warmup,
            "num_predict": args.num_predict,
            "temperature": args.temperature,
            "ollama_host": args.ollama_host,
            "local_models": LOCAL_MODELS,
            "cloud_model": args.cloud_model,
            "ecologits_model": args.ecologits_model or args.cloud_model,
            "cloud_provider": CLOUD_PROVIDER,
            "electricity_mix_zone": args.zone,
            "baseline_enabled": not args.no_baseline,
            "baseline_blocks": args.baseline_blocks,
            "baseline_min_duration_s": args.baseline_min_duration,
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
        "prompts": [
            {
                "prompt_id": p.prompt_id,
                "category": p.category,
                "text": p.text,
                "check_description": p.check_description,
            }
            for p in BENCHMARK_PROMPTS
        ],
    }

    ollama = OllamaBackend(host=args.ollama_host, timeout_s=args.timeout)
    cloud_orch = CloudEnergyOrchestrator()
    records: list[dict[str, Any]] = []

    # 2. PART 1: Local Ollama Models
    print("\n--- [PART 1] Local Ollama Models (CPU Measurement) ---")
    for model_name in LOCAL_MODELS:
        print(f"\n[LOCAL] Model: {model_name}")
        target_id = f"local:{model_name}"

        # Warm-up (excluded from saved statistics)
        if args.warmup > 0:
            for w_idx in range(1, args.warmup + 1):
                try:
                    print(f"  Warm-up {w_idx}/{args.warmup}...", end=" ", flush=True)
                    w_out = ollama.run(
                        model=model_name,
                        prompt="Reply with the single word OK.",
                        temperature=args.temperature,
                        num_predict=8,
                    )
                    print(f"done ({w_out.get('latency_s', 0.0):.2f}s)")
                except Exception as exc:
                    print(f"failed ({exc})")
                    break

        for prompt in BENCHMARK_PROMPTS:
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
                                cooldown_s=0.0,
                            )
                        )
                        req = MeasurementRequest(
                            workload_id=f"{model_name}:{prompt.prompt_id}:r{rep}",
                            method=sensor_method,
                            domain=sensor_domain,
                            session_id=session_id,
                            result_id=f"res-{uuid4().hex[:8]}",
                            run_id=run_id,
                            metadata={"prompt_id": prompt.prompt_id, "replicate": rep},
                            configuration={
                                "model": model_name,
                                "temperature": args.temperature,
                                "num_predict": args.num_predict,
                            },
                        )

                        def _run_ollama_once() -> None:
                            outcome_box["outcome"] = ollama.run(
                                model=model_name,
                                prompt=prompt.text,
                                temperature=args.temperature,
                                num_predict=args.num_predict,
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
                        auto_ok, corr_note = prompt.validator(text)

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
                        notes = "; ".join(mres.reasons) if mres.reasons else ""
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
                            "prompt_id": prompt.prompt_id,
                            "prompt_category": prompt.category,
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
                            "baseline_energy_j": base_j,
                            "net_or_modelled_energy_j": inc_j,
                            "uncertainty_j": unc_j,
                            "range_min_j": None,
                            "range_max_j": None,
                            "pue": None,
                            "quality_verdict": verdict,
                            "energy_notes": notes,
                            "auto_correct": auto_ok,
                            "correctness_note": corr_note,
                            "response_text": text,
                        }
                    else:
                        # No hardware energy counter on this host: still record real latency/tokens/text, never fabricate Joules
                        outcome = ollama.run(
                            model=model_name,
                            prompt=prompt.text,
                            temperature=args.temperature,
                            num_predict=args.num_predict,
                        )
                        text = str(outcome.get("text") or "")
                        auto_ok, corr_note = prompt.validator(text)
                        rec = {
                            "timestamp_utc": run_ts,
                            "target_id": target_id,
                            "target_type": "local_ollama",
                            "model_name": model_name,
                            "prompt_id": prompt.prompt_id,
                            "prompt_category": prompt.category,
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
                            "baseline_energy_j": None,
                            "net_or_modelled_energy_j": None,
                            "uncertainty_j": None,
                            "range_min_j": None,
                            "range_max_j": None,
                            "pue": None,
                            "quality_verdict": "sensor_unavailable",
                            "energy_notes": sensor_reason or "hardware_energy_sensor_unavailable",
                            "auto_correct": auto_ok,
                            "correctness_note": corr_note,
                            "response_text": text,
                        }

                    records.append(rec)
                    print(
                        f"  [{prompt.prompt_id} r{rep}/{args.runs}] "
                        f"lat={rec['latency_s']:.2f}s tok={rec['completion_tokens']} "
                        f"gross={_fmt(rec['gross_energy_j'], 2, 'J')} "
                        f"net={_fmt(rec['net_or_modelled_energy_j'], 2, 'J')} "
                        f"ok={rec['auto_correct']} verdict={rec['quality_verdict']}"
                    )
                except Exception as exc:
                    rec = {
                        "timestamp_utc": run_ts,
                        "target_id": target_id,
                        "target_type": "local_ollama",
                        "model_name": model_name,
                        "prompt_id": prompt.prompt_id,
                        "prompt_category": prompt.category,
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
                        "baseline_energy_j": None,
                        "net_or_modelled_energy_j": None,
                        "uncertainty_j": None,
                        "range_min_j": None,
                        "range_max_j": None,
                        "pue": None,
                        "quality_verdict": "error",
                        "energy_notes": "",
                        "auto_correct": None,
                        "correctness_note": "run_failed",
                        "response_text": "",
                    }
                    records.append(rec)
                    print(f"  [{prompt.prompt_id} r{rep}/{args.runs}] [ERROR] {rec['error']}")

                if args.cooldown > 0 and not (prompt == BENCHMARK_PROMPTS[-1] and rep == args.runs):
                    time.sleep(args.cooldown)

        # Incremental checkpoint after each model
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
            for prompt in BENCHMARK_PROMPTS:
                records.append(
                    {
                        "timestamp_utc": _utc_now(),
                        "target_id": target_id,
                        "target_type": "cloud_gemini",
                        "model_name": args.cloud_model,
                        "prompt_id": prompt.prompt_id,
                        "prompt_category": prompt.category,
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
                        "baseline_energy_j": None,
                        "net_or_modelled_energy_j": None,
                        "uncertainty_j": None,
                        "range_min_j": None,
                        "range_max_j": None,
                        "pue": None,
                        "quality_verdict": "skipped",
                        "energy_notes": "GEMINI_API_KEY_not_set",
                        "auto_correct": None,
                        "correctness_note": "skipped",
                        "response_text": "",
                    }
                )
        else:
            for prompt in BENCHMARK_PROMPTS:
                for rep in range(1, args.runs + 1):
                    run_ts = _utc_now()
                    try:
                        api_res = call_real_gemini_api(
                            model_name=args.cloud_model,
                            prompt=prompt.text,
                            api_key=api_key,
                            num_predict=args.num_predict,
                            temperature=args.temperature,
                            timeout_s=args.timeout,
                        )
                        text = api_res["text"]
                        auto_ok, corr_note = prompt.validator(text)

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
                            "prompt_id": prompt.prompt_id,
                            "prompt_category": prompt.category,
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
                            "baseline_energy_j": None,
                            "net_or_modelled_energy_j": cloud_est.total_energy_j,
                            "uncertainty_j": cloud_est.uncertainty_j,
                            "range_min_j": cloud_est.range_min_j,
                            "range_max_j": cloud_est.range_max_j,
                            "pue": cloud_est.pue,
                            "quality_verdict": cloud_est.status,
                            "energy_notes": notes,
                            "auto_correct": auto_ok,
                            "correctness_note": corr_note,
                            "response_text": text,
                        }
                        records.append(rec)
                        print(
                            f"  [{prompt.prompt_id} r{rep}/{args.runs}] "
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
                            "prompt_id": prompt.prompt_id,
                            "prompt_category": prompt.category,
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
                            "baseline_energy_j": None,
                            "net_or_modelled_energy_j": None,
                            "uncertainty_j": None,
                            "range_min_j": None,
                            "range_max_j": None,
                            "pue": None,
                            "quality_verdict": "error",
                            "energy_notes": "",
                            "auto_correct": None,
                            "correctness_note": "run_failed",
                            "response_text": "",
                        }
                        records.append(rec)
                        print(f"  [{prompt.prompt_id} r{rep}/{args.runs}] [ERROR] {rec['error']}")

                    if args.cooldown > 0 and not (prompt == BENCHMARK_PROMPTS[-1] and rep == args.runs):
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
        print(
            f"- {s['target_id']} | ok={s['ok_runs']}/{s['total_runs']} "
            f"| acc={acc_str} "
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
