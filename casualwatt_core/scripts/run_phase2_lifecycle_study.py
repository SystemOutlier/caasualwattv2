"""Phase 2 lifecycle study: 5-phase isolation (cold_load/warm_up/prefill/decode/teardown)
and empirical amortization curve verification E_eff(N=1 vs N=10) on local Ollama.

Populates Tables Z.7.1 and Z.7.3 in the thesis documentation without mixing hardware domains.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import platform
import statistics
import sys
import time
from typing import Any, Callable
from uuid import uuid4

# Ensure casualwatt source is importable even without editable install
_ROOT_SRC = Path(__file__).resolve().parent.parent / "src"
if _ROOT_SRC.exists() and str(_ROOT_SRC) not in sys.path:
    sys.path.insert(0, str(_ROOT_SRC))

from casualwatt.domain import BaselineSnapshot, EnergyReading  # noqa: E402
from casualwatt.measurement import (  # noqa: E402
    InferencePhase,
    MeasurementRequest,
    PhaseCheckpoint,
    aggregate_phase_breakdown,
)
from casualwatt.ports import EnergySource  # noqa: E402
from casualwatt.protocol import (  # noqa: E402
    AdaptiveBaselineWindowCollector,
    AdaptiveWindowConfig,
    BaselineProtocolConfig,
    CumulativeCounterPowerSampler,
    EnvironmentQuiescenceProbe,
    ExecutionEnvironmentMode,
    SessionBaselineAnalyzer,
)
from casualwatt.protocol.session import BaselineSessionWorkflow  # noqa: E402
from casualwatt.providers import create_energy_source, probe_capabilities  # noqa: E402
from casualwatt.workloads.ollama import OllamaBackend  # noqa: E402

DEFAULT_PHASE2_MODELS: tuple[str, ...] = (
    "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest",
    "llama3.2:3b",
    "llama3.1:8b",
    "llama3.2:3b-instruct-q4_K_M",
)

_MODEL_ALIASES: dict[str, str] = {
    "qwen3-0.6b-q6_k": "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest",
    "qwen3-0.6b": "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest",
}

# ~260-300 token deterministic prompt so prefill exceeds 150ms reliability threshold on RAPL/EMI
PHASE2_LONG_PROMPT = (
    "You are evaluating telemetry records from an edge compute node executing local language models.\n"
    "Telemetry Context:\n"
    "- Sample 01: timestamp=2026-12-08T00:10:00Z, package_power_w=18.4, temp_c=61, kv_cache_mb=128, queue_depth=1\n"
    "- Sample 02: timestamp=2026-12-08T00:10:01Z, package_power_w=34.2, temp_c=68, kv_cache_mb=192, queue_depth=1\n"
    "- Sample 03: timestamp=2026-12-08T00:10:02Z, package_power_w=36.8, temp_c=71, kv_cache_mb=256, queue_depth=2\n"
    "- Sample 04: timestamp=2026-12-08T00:10:03Z, package_power_w=35.1, temp_c=72, kv_cache_mb=320, queue_depth=1\n"
    "- Sample 05: timestamp=2026-12-08T00:10:04Z, package_power_w=17.9, temp_c=63, kv_cache_mb=0, queue_depth=0\n"
    "Rules:\n"
    "1. Compute the arithmetic mean of package_power_w during active inference (Samples 02, 03, 04).\n"
    "2. Identify the peak kv_cache_mb value.\n"
    "3. Output strictly a single JSON object with numeric keys 'active_mean_power_w' (rounded to 2 decimals) "
    "and 'peak_kv_cache_mb' (integer), followed by one concise sentence explaining why prefill and decode "
    "exhibit different operational intensities under the Roofline model.\n"
)

AMORTIZATION_CHECKPOINTS: tuple[int, ...] = (1, 10, 50, 100)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def resolve_model_tags(requested: list[str], installed: list[str]) -> list[str]:
    """Map shorthand aliases like 'Qwen3-0.6B-Q6_K' to actual installed Ollama tags."""
    installed_lower = {m.lower(): m for m in installed}
    resolved: list[str] = []
    for raw in requested:
        name = raw.strip()
        if not name:
            continue
        if name in installed:
            resolved.append(name)
            continue
        alias = _MODEL_ALIASES.get(name.lower())
        if alias and alias in installed:
            resolved.append(alias)
            continue
        if name.lower() in installed_lower:
            resolved.append(installed_lower[name.lower()])
            continue
        matches = [m for m in installed if name.lower() in m.lower()]
        resolved.append(matches[0] if matches else (alias or name))
    return resolved


def _build_workflow(
    *,
    run_id: str,
    source: EnergySource,
    blocks: int,
    max_blocks: int,
    min_duration_s: float,
    cooldown_s: float,
    max_cv_percent: float,
    max_drift_percent: float,
) -> BaselineSessionWorkflow:
    sample_interval_s = 0.5
    min_samples = max(6, int(round(min_duration_s / sample_interval_s)))
    proto = BaselineProtocolConfig(
        protocol_version="baseline-v2",
        min_samples_per_window=min_samples,
        min_window_duration_s=min_duration_s,
        max_cv_percent=max_cv_percent,
        max_pre_post_drift_percent=max_drift_percent,
    )
    acq = AdaptiveWindowConfig(
        min_duration_s=min_duration_s,
        max_duration_s=min_duration_s + 2.0,
        sample_interval_s=sample_interval_s,
        min_samples=min_samples,
        stability_tail_samples=min(min_samples, 3),
        max_tail_cv_percent=max_cv_percent,
    )
    sampler = CumulativeCounterPowerSampler(source, minimum_interval_s=sample_interval_s)
    collector = AdaptiveBaselineWindowCollector(sampler, acq)
    analyzer = SessionBaselineAnalyzer(proto)
    return BaselineSessionWorkflow(
        session_id=f"phase2-{run_id}",
        profile_id=f"profile-{run_id}",
        method=getattr(source, "method", "unknown"),
        domain=getattr(source, "domain", "unknown"),
        collector=collector,
        analyzer=analyzer,
        blocks_per_phase=blocks,
        max_blocks_per_phase=max(blocks, max_blocks),
        capture_post_phase=True,
        cooldown_s=cooldown_s,
    )


def _baseline_meta(analysis: Any, snap: BaselineSnapshot | None) -> dict[str, Any]:
    if analysis is None or snap is None:
        return {
            "power_w": None,
            "stability": "unavailable",
            "pre_cv_pct": None,
            "post_cv_pct": None,
            "drift_pct": None,
            "pre_median_w": None,
            "post_median_w": None,
        }
    return {
        "power_w": round(float(snap.power_w), 4),
        "stability": str(snap.stability),
        "pre_cv_pct": round(float(analysis.pre_cv_percent), 3) if analysis.pre_cv_percent is not None else None,
        "post_cv_pct": round(float(analysis.post_cv_percent), 3) if analysis.post_cv_percent is not None else None,
        "drift_pct": (
            round(float(analysis.pre_post_drift_percent), 3)
            if analysis.pre_post_drift_percent is not None
            else None
        ),
        "pre_median_w": round(float(analysis.pre_median_w), 4) if analysis.pre_median_w is not None else None,
        "post_median_w": round(float(analysis.post_median_w), 4) if analysis.post_median_w is not None else None,
    }


def measure_five_phase_replicate(
    *,
    model_name: str,
    replicate: int,
    ollama: OllamaBackend,
    source: EnergySource,
    prompt: str,
    num_predict: int,
    teardown_tail_s: float,
    baseline_blocks: int,
    baseline_max_blocks: int,
    baseline_min_duration_s: float,
    baseline_post_cooldown_s: float,
    max_cv_percent: float,
    max_drift_percent: float,
    temperature: float = 0.0,
) -> dict[str, Any]:
    """Run one complete cold-to-teardown 5-phase measurement cycle."""
    # Force model eviction from memory before baseline window opens
    try:
        ollama.unload_model(model_name)
    except Exception:
        pass
    time.sleep(min(2.0, max(0.5, teardown_tail_s)))

    wf = _build_workflow(
        run_id=f"5p-{uuid4().hex[:8]}",
        source=source,
        blocks=baseline_blocks,
        max_blocks=baseline_max_blocks,
        min_duration_s=baseline_min_duration_s,
        cooldown_s=baseline_post_cooldown_s,
        max_cv_percent=max_cv_percent,
        max_drift_percent=max_drift_percent,
    )
    wf.begin()

    checkpoints: list[PhaseCheckpoint] = []
    start_reading = source.read()

    # Phase 1: cold_load
    checkpoints.append(PhaseCheckpoint(InferencePhase.COLD_LOAD, "start", start_reading))
    cold_out = ollama.run(
        model=model_name,
        prompt="Hi",
        temperature=temperature,
        num_predict=1,
        stream=False,
    )
    r_after_cold = source.read()
    checkpoints.append(PhaseCheckpoint(InferencePhase.COLD_LOAD, "end", r_after_cold))

    # Phase 2: warm_up
    checkpoints.append(PhaseCheckpoint(InferencePhase.WARM_UP, "start", r_after_cold))
    ollama.run(
        model=model_name,
        prompt="Reply with OK.",
        temperature=temperature,
        num_predict=8,
        stream=False,
    )
    r_after_warm = source.read()
    checkpoints.append(PhaseCheckpoint(InferencePhase.WARM_UP, "end", r_after_warm))

    # Phases 3 & 4: prefill -> decode split at streaming TTFT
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
        prompt=prompt,
        temperature=temperature,
        num_predict=num_predict,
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

    # Phase 5: teardown (keep_alive=0 + power-tail)
    checkpoints.append(PhaseCheckpoint(InferencePhase.TEARDOWN, "start", r_after_decode))
    try:
        ollama.unload_model(model_name)
    except Exception:
        pass
    if teardown_tail_s > 0:
        time.sleep(teardown_tail_s)
    end_reading = source.read()
    checkpoints.append(PhaseCheckpoint(InferencePhase.TEARDOWN, "end", end_reading))

    session_rec = wf.finish()
    b_analysis = session_rec.analysis
    b_snap = b_analysis.snapshot if b_analysis is not None else None

    breakdown = aggregate_phase_breakdown(
        start_reading=start_reading,
        end_reading=end_reading,
        checkpoints=checkpoints,
        baseline=b_snap,
        baseline_analysis=b_analysis,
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
    amort = {
        str(n): (
            round(v, 6) if (v := breakdown.amortized_energy_per_request(n)) is not None else None
        )
        for n in AMORTIZATION_CHECKPOINTS
    }
    return {
        "recorded_at_utc": _utc_now(),
        "model_name": model_name,
        "replicate": replicate,
        "energy_method": getattr(source, "method", "unknown"),
        "energy_domain": getattr(source, "domain", "unknown"),
        "prompt_tokens": int(inf_out.get("prompt_tokens") or 0),
        "completion_tokens": int(inf_out.get("completion_tokens") or 0),
        "cold_load_server_duration_s": round(float(cold_out.get("load_duration_s") or 0.0), 4),
        "inf_load_server_duration_s": round(float(inf_out.get("load_duration_s") or 0.0), 4),
        "teardown_tail_s": float(teardown_tail_s),
        "baseline": _baseline_meta(b_analysis, b_snap),
        "amortization_curve": amort,
        "phase_breakdown": breakdown.as_dict(),
    }


def measure_amortization_burst(
    *,
    model_name: str,
    burst_n: int,
    ollama: OllamaBackend,
    source: EnergySource,
    prompt: str,
    num_predict: int,
    teardown_tail_s: float,
    baseline_blocks: int,
    baseline_max_blocks: int,
    baseline_min_duration_s: float,
    baseline_post_cooldown_s: float,
    max_cv_percent: float,
    max_drift_percent: float,
    temperature: float = 0.0,
) -> dict[str, Any]:
    """Measure N consecutive warm requests bracketed by cold_load + warm_up and teardown."""
    try:
        ollama.unload_model(model_name)
    except Exception:
        pass
    time.sleep(min(2.0, max(0.5, teardown_tail_s)))

    wf = _build_workflow(
        run_id=f"amort-{uuid4().hex[:8]}",
        source=source,
        blocks=baseline_blocks,
        max_blocks=baseline_max_blocks,
        min_duration_s=baseline_min_duration_s,
        cooldown_s=baseline_post_cooldown_s,
        max_cv_percent=max_cv_percent,
        max_drift_percent=max_drift_percent,
    )
    wf.begin()

    c_start = source.read()
    cold_out = ollama.run(
        model=model_name,
        prompt="Hi",
        temperature=temperature,
        num_predict=1,
        stream=False,
    )
    c_after_cold = source.read()

    ollama.run(
        model=model_name,
        prompt="Reply with OK.",
        temperature=temperature,
        num_predict=8,
        stream=False,
    )
    c_after_warm = source.read()

    requests_telemetry: list[dict[str, Any]] = []
    exact_gross_reqs: list[float] = []
    prev_c = c_after_warm
    for idx in range(1, burst_n + 1):
        out = ollama.run(
            model=model_name,
            prompt=prompt,
            temperature=temperature,
            num_predict=num_predict,
            stream=False,
        )
        cur_c = source.read()
        dt_s = cur_c.monotonic_s - prev_c.monotonic_s
        gross_j = cur_c.value_j - prev_c.value_j
        exact_gross_reqs.append(gross_j)
        requests_telemetry.append(
            {
                "index": idx,
                "duration_s": round(dt_s, 4),
                "gross_energy_j": round(gross_j, 4),
                "prompt_tokens": int(out.get("prompt_tokens") or 0),
                "completion_tokens": int(out.get("completion_tokens") or 0),
                "load_duration_s": round(float(out.get("load_duration_s") or 0.0), 4),
            }
        )
        prev_c = cur_c

    c_before_teardown = prev_c
    try:
        ollama.unload_model(model_name)
    except Exception:
        pass
    if teardown_tail_s > 0:
        time.sleep(teardown_tail_s)
    c_end = source.read()

    session_rec = wf.finish()
    b_analysis = session_rec.analysis
    b_snap = b_analysis.snapshot if b_analysis is not None else None
    p_base = float(b_snap.power_w) if b_snap is not None else None

    def _seg_stats(a: EnergyReading, b: EnergyReading) -> dict[str, Any]:
        dt = b.monotonic_s - a.monotonic_s
        gross = b.value_j - a.value_j
        inc = (gross - p_base * dt) if p_base is not None else None
        return {
            "duration_s": round(dt, 4),
            "gross_energy_j": round(gross, 4),
            "incremental_energy_j": round(inc, 4) if inc is not None else None,
        }

    cold_s = _seg_stats(c_start, c_after_cold)
    warm_s = _seg_stats(c_after_cold, c_after_warm)
    teardown_s = _seg_stats(c_before_teardown, c_end)
    total_s = _seg_stats(c_start, c_end)

    for req_row in requests_telemetry:
        if p_base is not None:
            req_row["incremental_energy_j"] = round(
                req_row["gross_energy_j"] - p_base * req_row["duration_s"],
                4,
            )
        else:
            req_row["incremental_energy_j"] = None

    inc_reqs = [r["incremental_energy_j"] for r in requests_telemetry if r["incremental_energy_j"] is not None]
    sum_inc_reqs = sum(inc_reqs) if len(inc_reqs) == burst_n else None
    sum_exact_gross_reqs = sum(exact_gross_reqs)

    # Conservation check across the entire burst: cold + warm + sum(reqs) + teardown == total
    exact_parts_gross = (
        (c_after_cold.value_j - c_start.value_j)
        + (c_after_warm.value_j - c_after_cold.value_j)
        + sum_exact_gross_reqs
        + (c_end.value_j - c_before_teardown.value_j)
    )
    exact_total_gross = c_end.value_j - c_start.value_j
    cons_residual = abs(exact_parts_gross - exact_total_gross)

    # Compute empirical vs predicted E_eff(N)
    e_overhead_inc = (
        (cold_s["incremental_energy_j"] + teardown_s["incremental_energy_j"])
        if (cold_s["incremental_energy_j"] is not None and teardown_s["incremental_energy_j"] is not None)
        else None
    )
    e_marg_mean_inc = statistics.mean(inc_reqs) if inc_reqs else None
    e_eff_empirical_no_warmup = (
        ((e_overhead_inc + sum_inc_reqs) / burst_n)
        if (e_overhead_inc is not None and sum_inc_reqs is not None and burst_n > 0)
        else None
    )
    e_eff_empirical_with_warmup = (
        (total_s["incremental_energy_j"] / burst_n)
        if (total_s["incremental_energy_j"] is not None and burst_n > 0)
        else None
    )
    predicted_curve = {
        str(n): (
            round(e_marg_mean_inc + (e_overhead_inc / n), 4)
            if (e_marg_mean_inc is not None and e_overhead_inc is not None)
            else None
        )
        for n in AMORTIZATION_CHECKPOINTS
    }

    return {
        "recorded_at_utc": _utc_now(),
        "model_name": model_name,
        "burst_n": burst_n,
        "energy_method": getattr(source, "method", "unknown"),
        "energy_domain": getattr(source, "domain", "unknown"),
        "baseline": _baseline_meta(b_analysis, b_snap),
        "cold_load": {
            **cold_s,
            "ollama_load_duration_s": round(float(cold_out.get("load_duration_s") or 0.0), 4),
        },
        "warm_up": warm_s,
        "teardown": teardown_s,
        "total_session": total_s,
        "conservation_verified": cons_residual <= 1e-4,
        "conservation_residual_j": round(cons_residual, 8),
        "lifecycle_overhead_inc_j": round(e_overhead_inc, 4) if e_overhead_inc is not None else None,
        "marginal_req_mean_inc_j": round(e_marg_mean_inc, 4) if e_marg_mean_inc is not None else None,
        "empirical_e_eff_no_warmup_j": (
            round(e_eff_empirical_no_warmup, 4) if e_eff_empirical_no_warmup is not None else None
        ),
        "empirical_e_eff_with_warmup_j": (
            round(e_eff_empirical_with_warmup, 4) if e_eff_empirical_with_warmup is not None else None
        ),
        "predicted_amortization_curve_j": predicted_curve,
        "requests": requests_telemetry,
    }


def _summarize_model_phase2(
    model_name: str,
    five_phase_runs: list[dict[str, Any]],
    burst: dict[str, Any] | None,
) -> dict[str, Any]:
    phase_buckets: dict[str, list[dict[str, Any]]] = {
        "cold_load": [],
        "warm_up": [],
        "prefill": [],
        "decode": [],
        "teardown": [],
    }
    for run in five_phase_runs:
        for seg in run["phase_breakdown"]["segments"]:
            ph = seg["phase"]
            if ph in phase_buckets:
                phase_buckets[ph].append(seg)

    phase_summary: dict[str, Any] = {}
    for ph, segs in phase_buckets.items():
        if not segs:
            continue
        inc_vals = [float(s["incremental_energy_j"]) for s in segs if s.get("incremental_energy_j") is not None]
        gross_vals = [float(s["gross_energy_j"]) for s in segs if s.get("gross_energy_j") is not None]
        durs = [float(s["duration_s"]) for s in segs]
        verdicts = [str(s["quality"]["raw_status"]) for s in segs]
        phase_summary[ph] = {
            "count": len(segs),
            "verdicts": verdicts,
            "duration_mean_s": round(statistics.mean(durs), 4),
            "gross_mean_j": round(statistics.mean(gross_vals), 4) if gross_vals else None,
            "inc_mean_j": round(statistics.mean(inc_vals), 4) if inc_vals else None,
        }

    overheads = [
        float(r["phase_breakdown"]["lifecycle_overhead_j"])
        for r in five_phase_runs
        if r["phase_breakdown"].get("lifecycle_overhead_j") is not None
    ]
    marginals = [
        float(r["phase_breakdown"]["marginal_inference_energy_j"])
        for r in five_phase_runs
        if r["phase_breakdown"].get("marginal_inference_energy_j") is not None
    ]
    residuals = [
        float(r["phase_breakdown"]["conservation_residual_j"])
        for r in five_phase_runs
        if r["phase_breakdown"].get("conservation_residual_j") is not None
    ]

    return {
        "model_name": model_name,
        "five_phase_replicates": len(five_phase_runs),
        "all_conserved": all(r["phase_breakdown"]["conservation_verified"] for r in five_phase_runs),
        "max_conservation_residual_j": round(max(residuals), 9) if residuals else None,
        "phases": phase_summary,
        "lifecycle_overhead_mean_j": round(statistics.mean(overheads), 4) if overheads else None,
        "marginal_inference_mean_j": round(statistics.mean(marginals), 4) if marginals else None,
        "amortization_burst": {
            "burst_n": burst["burst_n"] if burst else None,
            "overhead_j": burst["lifecycle_overhead_inc_j"] if burst else None,
            "marginal_mean_j": burst["marginal_req_mean_inc_j"] if burst else None,
            "empirical_e_eff_n10_no_warmup_j": burst["empirical_e_eff_no_warmup_j"] if burst else None,
            "predicted_curve_j": burst["predicted_amortization_curve_j"] if burst else None,
            "conservation_verified": burst["conservation_verified"] if burst else None,
        }
        if burst
        else None,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CasualWatt Phase 2: 5-phase & amortization study")
    parser.add_argument(
        "--models",
        default=",".join(DEFAULT_PHASE2_MODELS),
        help="Comma-separated Ollama models",
    )
    parser.add_argument("--replicates", type=int, default=2, help="5-phase replicates per model (default: 2)")
    parser.add_argument("--burst-n", type=int, default=10, help="Warm requests in amortization burst (default: 10)")
    parser.add_argument("--num-predict", type=int, default=256, help="Max output tokens for 5-phase probe (default: 256)")
    parser.add_argument("--burst-num-predict", type=int, default=128, help="Max output tokens per burst request (default: 128)")
    parser.add_argument("--teardown-tail", type=float, default=2.0, help="Power-tail seconds after keep_alive=0 (default: 2.0)")
    parser.add_argument("--baseline-blocks", type=int, default=2, help="Min baseline blocks per phase (default: 2)")
    parser.add_argument("--baseline-max-blocks", type=int, default=5, help="Max adaptive baseline blocks (default: 5)")
    parser.add_argument("--baseline-min-duration", type=float, default=3.0, help="Seconds per baseline block (default: 3.0)")
    parser.add_argument("--baseline-post-cooldown", type=float, default=4.0, help="Seconds before post-baseline (default: 4.0)")
    parser.add_argument("--baseline-max-cv", type=float, default=10.0, help="CV%% threshold (default: 10.0)")
    parser.add_argument("--baseline-max-drift", type=float, default=15.0, help="Drift%% threshold (default: 15.0)")
    parser.add_argument("--skip-burst", action="store_true", help="Run only 5-phase replicates without N-burst")
    parser.add_argument("--output-dir", default="thesis_results", help="Output directory")
    args = parser.parse_args(argv)

    ollama = OllamaBackend(timeout_s=180.0, keep_alive=-1)
    try:
        installed = ollama.list_models()
    except Exception as exc:
        print(f"[ERRORE] Ollama non raggiungibile su {ollama._host}: {exc}")
        return 1

    requested = [m.strip() for m in args.models.split(",") if m.strip()]
    models = resolve_model_tags(requested, installed)
    missing = [m for m in models if m not in installed]
    if missing:
        print(f"[AVVISO] Modelli non presenti in `ollama list`: {missing}")
        models = [m for m in models if m in installed]
    if not models:
        print(f"[ERRORE] Nessuno dei modelli richiesti trovato in `ollama list` ({installed}).")
        return 1

    probe = probe_capabilities()
    caps_dict = {k: v.as_dict() for k, v in probe.items()}
    quiescence = EnvironmentQuiescenceProbe().check(mode=ExecutionEnvironmentMode.QUIET_LAB)
    source = create_energy_source()
    if not source.available:
        print("[ERRORE] Sensore energetico locale non disponibile.")
        return 1

    sensor_method = getattr(source, "method", "unknown")
    sensor_domain = getattr(source, "domain", "unknown")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_json = out_dir / f"phase2_lifecycle_{stamp}.json"

    print(f"=== CasualWatt Phase 2 Lifecycle Study ({len(models)} modelli) ===")
    print(f"Modelli risolti: {models}")
    print(f"Sensore: {sensor_method} ({sensor_domain}) | cpu_busy={quiescence.cpu_busy_percent}% | quiet_ready={quiescence.quiet_ready}")

    payload: dict[str, Any] = {
        "schema_version": "casualwatt.phase2-lifecycle/1.0",
        "started_at_utc": _utc_now(),
        "host": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
            "processor": platform.processor(),
            "python": platform.python_version(),
        },
        "sensor_probe": {
            "method": sensor_method,
            "domain": sensor_domain,
            "available": bool(source.available),
            "capabilities": caps_dict,
        },
        "quiescence_check": quiescence.as_dict(),
        "config": vars(args),
        "models": models,
        "five_phase_runs": [],
        "amortization_bursts": [],
        "model_summaries": [],
    }

    try:
        for model_name in models:
            print(f"\n--- Modello: {model_name} ---")
            model_5p: list[dict[str, Any]] = []
            for rep in range(1, args.replicates + 1):
                print(f"  [5-FASE {rep}/{args.replicates}] unload + cold_load + warm_up + prefill/decode + teardown...", flush=True)
                rec = measure_five_phase_replicate(
                    model_name=model_name,
                    replicate=rep,
                    ollama=ollama,
                    source=source,
                    prompt=PHASE2_LONG_PROMPT,
                    num_predict=args.num_predict,
                    teardown_tail_s=args.teardown_tail,
                    baseline_blocks=args.baseline_blocks,
                    baseline_max_blocks=args.baseline_max_blocks,
                    baseline_min_duration_s=args.baseline_min_duration,
                    baseline_post_cooldown_s=args.baseline_post_cooldown,
                    max_cv_percent=args.baseline_max_cv,
                    max_drift_percent=args.baseline_max_drift,
                )
                model_5p.append(rec)
                payload["five_phase_runs"].append(rec)
                bd = rec["phase_breakdown"]
                binfo = rec["baseline"]
                print(
                    f"    -> base={binfo['power_w']}W ({binfo['stability']}, cv_pre={binfo['pre_cv_pct']}%, drift={binfo['drift_pct']}%) | "
                    f"overhead={bd.get('lifecycle_overhead_j')}J | marg={bd.get('marginal_inference_energy_j')}J | "
                    f"cons={bd.get('conservation_verified')} (r={bd.get('conservation_residual_j')})"
                )

            burst_rec = None
            if not args.skip_burst and args.burst_n >= 2:
                print(f"  [AMMORTAMENTO N={args.burst_n}] cold_load + warm_up + {args.burst_n} req consecutive + teardown...", flush=True)
                burst_rec = measure_amortization_burst(
                    model_name=model_name,
                    burst_n=args.burst_n,
                    ollama=ollama,
                    source=source,
                    prompt=PHASE2_LONG_PROMPT,
                    num_predict=args.burst_num_predict,
                    teardown_tail_s=args.teardown_tail,
                    baseline_blocks=args.baseline_blocks,
                    baseline_max_blocks=args.baseline_max_blocks,
                    baseline_min_duration_s=args.baseline_min_duration,
                    baseline_post_cooldown_s=args.baseline_post_cooldown,
                    max_cv_percent=args.baseline_max_cv,
                    max_drift_percent=args.baseline_max_drift,
                )
                payload["amortization_bursts"].append(burst_rec)
                print(
                    f"    -> base={burst_rec['baseline']['power_w']}W ({burst_rec['baseline']['stability']}) | "
                    f"E_over={burst_rec['lifecycle_overhead_inc_j']}J | E_marg={burst_rec['marginal_req_mean_inc_j']}J | "
                    f"E_eff({args.burst_n}) emp={burst_rec['empirical_e_eff_no_warmup_j']}J vs pred={burst_rec['predicted_amortization_curve_j'].get(str(args.burst_n))}J | "
                    f"cons={burst_rec['conservation_verified']}"
                )

            payload["model_summaries"].append(_summarize_model_phase2(model_name, model_5p, burst_rec))
            payload["finished_at_utc"] = _utc_now()
            out_json.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    finally:
        close_fn = getattr(source, "close", None)
        if callable(close_fn):
            try:
                close_fn()
            except Exception:
                pass

    print(f"\n=== Completato! File salvato in: {out_json} ===")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
