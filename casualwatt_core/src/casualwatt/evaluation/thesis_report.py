"""Multi-environment thesis report generator with lossless 5-phase lifecycle persistence.

Supports merging 1..N campaign JSON files captured across:
  - windows_cpu_emi      : Local PC running Windows 11 (CPU Package via Windows EMI)
  - linux_live_cpu_rapl  : Same local PC booted via Linux Live USB (CPU Package via Linux RAPL)
  - colab_gpu_nvml       : Google Colab GPU NVIDIA T4 runtime (GPU via NVIDIA NVML)
  - cloud_api            : Optional cloud API comparison targets

Guarantees:
  1. Zero cross-domain Pareto mixing (strict partitioning by environment, sensor method, domain, baseline).
  2. Automatic same-silicon cross-validation pairing Windows 11 EMI vs Linux Live RAPL.
  3. 100% lossless preservation of 5-phase lifecycle decomposition (cold_load, warm_up, prefill,
     decode, teardown, checkpoints, telescopic conservation residual, amortization E_eff(N)) across
     JSON, granular phases CSV, Markdown, LaTeX (booktabs), and standalone HTML reports.
"""
from __future__ import annotations

import csv
from datetime import datetime, timezone
import html as html_lib
import io
import json
from pathlib import Path
import statistics
from typing import Any, Mapping, Sequence

from .records import wilson_interval

__all__ = [
    "ENVIRONMENT_LABELS_IT",
    "PHASE_SEGMENT_CSV_COLUMNS",
    "AMORTIZATION_NS",
    "infer_environment_profile",
    "extract_phase_segment_rows",
    "export_phase_segments_csv",
    "build_multi_env_thesis_report",
    "render_thesis_markdown",
    "render_thesis_latex",
    "render_thesis_html",
    "write_thesis_report_bundle",
]

AMORTIZATION_NS: tuple[int, ...] = (1, 2, 5, 10, 25, 50, 100)

ENVIRONMENT_LABELS_IT: dict[str, str] = {
    "windows_cpu_emi": "Windows 11 — CPU (Windows EMI)",
    "linux_live_cpu_rapl": "Linux Live USB — CPU (Linux RAPL)",
    "colab_gpu_nvml": "Google Colab — GPU NVIDIA T4 (NVML)",
    "cloud_api": "Cloud API (Modello Analitico / EcoLogits)",
    "unknown": "Ambiente Non Specificato",
}

PHASE_SEGMENT_CSV_COLUMNS: tuple[str, ...] = (
    "campaign_stamp",
    "environment_profile",
    "source_type",
    "model_name",
    "baseline_protocol",
    "prompt_id",
    "replicate",
    "energy_method",
    "energy_domain",
    "phase",
    "provenance",
    "start_monotonic_s",
    "end_monotonic_s",
    "duration_s",
    "average_power_w",
    "gross_energy_j",
    "baseline_energy_j",
    "incremental_energy_j",
    "share_of_total_gross_pct",
    "share_of_total_incremental_pct",
    "uncertainty_j",
    "tokens",
    "joules_per_token",
    "gross_joules_per_token",
    "ollama_reported_duration_s",
    "min_reliable_duration_s",
    "quality_verdict",
    "quality_raw_status",
    "quality_reasons",
    "conservation_verified",
    "conservation_residual_j",
    "lifecycle_overhead_j",
    "marginal_inference_energy_j",
    "amortized_n1_j",
    "amortized_n10_j",
    "amortized_n50_j",
    "amortized_n100_j",
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _to_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if num != num:  # NaN check
        return None
    return num


def _to_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _fmt(val: float | None, digits: int = 3, suffix: str = "") -> str:
    if val is None:
        return "n/a"
    return f"{val:.{digits}f}{suffix}"


_HARDWARE_SENSOR_TOKENS: tuple[str, ...] = ("emi", "rapl", "nvml", "pawnio", "counter")
_FAULT_NOTE_TOKENS: tuple[str, ...] = (
    "phase_duration_below_sensor_reliability_window",
    "snr_below_minimum_threshold",
    "sampling_interval_invalid",
    "baseline_analysis_unavailable",
    "baseline_or_incremental_unavailable",
    "gross_energy_or_duration_unavailable",
    "baseline_unavailable",
    "baseline_not_stable",
    "hardware_energy_sensor_unavailable",
    "negative_incremental",
    "exceeds_hard_limit",
    "interference",
    "anomaly",
    "mismatch",
    "broken",
    "heuristic",
    "modelled",
)


def _resolve_effective_verdict(run: Mapping[str, Any]) -> str:
    """Resolve effective quality verdict with historical compatibility for internal sensors.

    Internal OS hardware counters (EMI, RAPL, NVML, PawnIO) lack factory k=1 GUM
    certificates; older campaign JSONs flagged clean runs (CV<=10%, Drift<=15%) as
    INCONCLUSIVE/QUALIFIED solely due to missing sensor-side GUM uncertainty.
    """
    raw = str(run.get("quality_raw_status") or "").strip().upper()
    verdict = str(run.get("quality_verdict") or "").strip().lower()
    if raw == "VALID" or (not raw and verdict == "valid"):
        return "VALID"
    if raw in {"UNAVAILABLE", "INVALID", "ERROR", "SKIPPED"} or verdict in {
        "unavailable",
        "sensor_unavailable",
        "error",
        "skipped",
    }:
        return raw or verdict.upper()

    target_type = str(run.get("target_type") or "").strip().lower()
    method = str(run.get("energy_method") or "").strip().lower()
    kind = str(run.get("energy_kind") or "").strip().lower()
    if target_type.startswith("cloud") or kind == "modelled":
        return raw or ("QUALIFIED" if verdict == "uncertain" else verdict.upper())
    if not any(tok in method for tok in _HARDWARE_SENSOR_TOKENS):
        return raw or verdict.upper()

    pre_cv = _to_float(run.get("baseline_pre_cv_pct"))
    post_cv = _to_float(run.get("baseline_post_cv_pct"))
    drift = _to_float(run.get("baseline_drift_pct"))
    if (pre_cv is not None and pre_cv > 10.0) or (post_cv is not None and post_cv > 10.0):
        return "INVALID"
    if drift is not None and drift > 15.0:
        return "INVALID"

    stability = str(run.get("baseline_stability") or "").strip().lower()
    if stability and stability != "stable":
        return raw or verdict.upper()

    notes = str(run.get("energy_notes") or "").strip().lower()
    if any(tok in notes for tok in _FAULT_NOTE_TOKENS):
        return raw or verdict.upper()

    net_v = _to_float(run.get("net_or_modelled_energy_j"))
    gross_v = _to_float(run.get("gross_energy_j"))
    baseline_proto = str(run.get("baseline_protocol") or "").strip().lower()
    has_non_negative_energy = (net_v is not None and net_v >= 0.0) or (
        baseline_proto == "no-baseline" and gross_v is not None and gross_v >= 0.0
    )
    if not has_non_negative_energy:
        return raw or verdict.upper()

    return "VALID"


def _resolve_effective_segment_verdict(
    seg: Mapping[str, Any],
    *,
    energy_method: str = "",
) -> str:
    """Resolve effective segment verdict with historical compatibility for measured checkpoints."""
    qual = seg.get("quality") if isinstance(seg.get("quality"), Mapping) else {}
    raw = str(qual.get("raw_status") or "").strip().upper()
    verdict = str(qual.get("verdict") or "").strip().lower()
    if raw == "VALID" or (not raw and verdict == "valid"):
        return "VALID"
    if raw in {"UNAVAILABLE", "INVALID", "ERROR", "SKIPPED"} or verdict in {
        "unavailable",
        "sensor_unavailable",
        "error",
        "skipped",
    }:
        return raw or verdict.upper()

    provenance = str(seg.get("provenance") or "").strip().lower()
    if provenance != "measured_counter_checkpoint":
        return raw or ("QUALIFIED" if verdict == "uncertain" else verdict.upper())

    method = str(energy_method or "").strip().lower()
    if method and (
        "modelled" in method
        or "ecologits" in method
        or "roofline" in method
        or not any(tok in method for tok in _HARDWARE_SENSOR_TOKENS)
    ):
        return raw or verdict.upper()

    cv_pct = _to_float(qual.get("cv_percent"))
    drift_pct = _to_float(qual.get("drift_percent"))
    if (cv_pct is not None and cv_pct > 10.0) or (drift_pct is not None and drift_pct > 15.0):
        return "INVALID"

    dur_s = _to_float(seg.get("duration_s"))
    min_rel_s = _to_float(seg.get("min_reliable_duration_s"))
    if dur_s is not None and min_rel_s is not None and dur_s > 0.0 and dur_s < min_rel_s:
        return raw or verdict.upper()

    reasons = qual.get("reasons")
    reasons_text = (
        "; ".join(str(x).lower() for x in reasons)
        if isinstance(reasons, (list, tuple))
        else str(reasons or "").lower()
    )
    if any(tok in reasons_text for tok in _FAULT_NOTE_TOKENS):
        return raw or verdict.upper()

    inc_j = _to_float(seg.get("incremental_energy_j"))
    gross_j = _to_float(seg.get("gross_energy_j"))
    has_non_negative_energy = (inc_j is not None and inc_j >= 0.0) or (
        inc_j is None and gross_j is not None and gross_j >= 0.0
    )
    if not has_non_negative_energy:
        return raw or verdict.upper()

    return "VALID"


def _resolve_phase_energy_from_run(run: Mapping[str, Any], phase_name: str, field_name: str) -> float | None:
    direct = _to_float(run.get(field_name))
    if direct is not None:
        return direct
    bd = run.get("phase_breakdown")
    if not isinstance(bd, Mapping):
        return None
    segments = bd.get("segments")
    if not isinstance(segments, list):
        return None
    method = str(run.get("energy_method") or "")
    matched = [s for s in segments if isinstance(s, Mapping) and str(s.get("phase") or "") == phase_name]
    if not matched:
        return None
    if not all(_resolve_effective_segment_verdict(s, energy_method=method) in {"VALID", "QUALIFIED"} for s in matched):
        return None
    inc_vals = [_to_float(s.get("incremental_energy_j")) for s in matched]
    if all(v is not None for v in inc_vals):
        return sum(float(v) for v in inc_vals if v is not None)
    gross_vals = [_to_float(s.get("gross_energy_j")) for s in matched]
    if all(v is not None for v in gross_vals):
        return sum(float(v) for v in gross_vals if v is not None)
    return None


def _escape_latex(text: Any) -> str:
    s = str(text if text is not None else "")
    replacements = (
        ("\\", r"\textbackslash{}"),
        ("&", r"\&"),
        ("%", r"\%"),
        ("$", r"\$"),
        ("#", r"\#"),
        ("_", r"\_"),
        ("{", r"\{"),
        ("}", r"\}"),
        ("~", r"\textasciitilde{}"),
        ("^", r"\textasciicircum{}"),
    )
    for src, dst in replacements:
        s = s.replace(src, dst)
    return s


def infer_environment_profile(
    metadata: Mapping[str, Any] | None,
    runs: Sequence[Mapping[str, Any]] | None = None,
) -> str:
    """Resolve canonical environment_profile from explicit tag or host/sensor metadata."""
    meta = metadata or {}
    explicit = str(
        meta.get("environment_profile")
        or (meta.get("config") or {}).get("environment_profile")
        or ""
    ).strip().lower()
    if explicit in {"windows_cpu_emi", "linux_live_cpu_rapl", "colab_gpu_nvml", "cloud_api"}:
        return explicit

    host = meta.get("host") if isinstance(meta.get("host"), Mapping) else {}
    probe = meta.get("sensor_probe") if isinstance(meta.get("sensor_probe"), Mapping) else {}
    sys_name = str(host.get("system") or "").lower()
    method = str(probe.get("primary_method") or probe.get("method") or "").lower()
    domain = str(probe.get("primary_domain") or probe.get("domain") or "").lower()

    if "nvml" in method or "gpu" in domain:
        return "colab_gpu_nvml"
    if "windows" in sys_name or "emi" in method:
        return "windows_cpu_emi"
    if "linux" in sys_name or "rapl" in method:
        return "linux_live_cpu_rapl"

    if runs:
        first_local = next(
            (r for r in runs if str(r.get("target_type") or "") in {"local_ollama", "local"}),
            None,
        )
        if first_local is not None:
            rm = str(first_local.get("energy_method") or "").lower()
            rd = str(first_local.get("energy_domain") or "").lower()
            if "nvml" in rm or "gpu" in rd:
                return "colab_gpu_nvml"
            if "emi" in rm:
                return "windows_cpu_emi"
            if "rapl" in rm:
                return "linux_live_cpu_rapl"
        if all(
            str(r.get("target_type") or "").startswith("cloud")
            or "ecologits" in str(r.get("energy_method") or "").lower()
            or "cloud" in str(r.get("energy_method") or "").lower()
            for r in runs
        ):
            return "cloud_api"

    return "unknown"


def _compute_amortized_curve(
    overhead_j: float | None,
    marginal_j: float | None,
    ns: Sequence[int] = AMORTIZATION_NS,
) -> dict[str, float | None]:
    if marginal_j is None:
        return {str(n): None for n in ns}
    ov = overhead_j or 0.0
    return {str(n): round(marginal_j + (ov / float(n)), 6) for n in ns}


def _extract_segments_from_breakdown(
    *,
    breakdown: Mapping[str, Any],
    campaign_stamp: str,
    env_profile: str,
    source_type: str,
    model_name: str,
    baseline_protocol: str,
    prompt_id: str,
    replicate: int | None,
    energy_method: str,
    energy_domain: str,
) -> list[dict[str, Any]]:
    overhead_j = _to_float(breakdown.get("lifecycle_overhead_j"))
    marginal_j = _to_float(breakdown.get("marginal_inference_energy_j"))
    amort = _compute_amortized_curve(overhead_j, marginal_j, (1, 10, 50, 100))
    cons_ok = breakdown.get("conservation_verified")
    cons_res = _to_float(breakdown.get("conservation_residual_j"))

    rows: list[dict[str, Any]] = []
    segments = breakdown.get("segments")
    if not isinstance(segments, list):
        return rows

    for seg in segments:
        if not isinstance(seg, Mapping):
            continue
        qual = seg.get("quality") if isinstance(seg.get("quality"), Mapping) else {}
        reasons = qual.get("reasons")
        reasons_str = "; ".join(str(x) for x in reasons) if isinstance(reasons, (list, tuple)) else str(reasons or "")
        eff_raw = _resolve_effective_segment_verdict(seg, energy_method=energy_method)
        eff_verdict = (
            "valid"
            if eff_raw == "VALID"
            else (
                "invalid"
                if eff_raw == "INVALID"
                else ("unavailable" if eff_raw in {"UNAVAILABLE", "ERROR", "SKIPPED"} else "uncertain")
            )
        )
        rows.append(
            {
                "campaign_stamp": campaign_stamp,
                "environment_profile": env_profile,
                "source_type": source_type,
                "model_name": model_name,
                "baseline_protocol": baseline_protocol,
                "prompt_id": prompt_id,
                "replicate": replicate if replicate is not None else "",
                "energy_method": energy_method,
                "energy_domain": energy_domain,
                "phase": str(seg.get("phase") or ""),
                "provenance": str(seg.get("provenance") or ""),
                "start_monotonic_s": _to_float(seg.get("start_monotonic_s")),
                "end_monotonic_s": _to_float(seg.get("end_monotonic_s")),
                "duration_s": _to_float(seg.get("duration_s")),
                "average_power_w": _to_float(seg.get("average_power_w")),
                "gross_energy_j": _to_float(seg.get("gross_energy_j")),
                "baseline_energy_j": _to_float(seg.get("baseline_energy_j")),
                "incremental_energy_j": _to_float(seg.get("incremental_energy_j")),
                "share_of_total_gross_pct": _to_float(seg.get("share_of_total_gross_pct")),
                "share_of_total_incremental_pct": _to_float(seg.get("share_of_total_incremental_pct")),
                "uncertainty_j": _to_float(seg.get("uncertainty_j")),
                "tokens": _to_int(seg.get("tokens")),
                "joules_per_token": _to_float(seg.get("joules_per_token")),
                "gross_joules_per_token": _to_float(seg.get("gross_joules_per_token")),
                "ollama_reported_duration_s": _to_float(seg.get("ollama_reported_duration_s")),
                "min_reliable_duration_s": _to_float(seg.get("min_reliable_duration_s")),
                "quality_verdict": eff_verdict,
                "quality_raw_status": eff_raw,
                "quality_reasons": reasons_str,
                "conservation_verified": cons_ok,
                "conservation_residual_j": cons_res,
                "lifecycle_overhead_j": overhead_j,
                "marginal_inference_energy_j": marginal_j,
                "amortized_n1_j": amort["1"],
                "amortized_n10_j": amort["10"],
                "amortized_n50_j": amort["50"],
                "amortized_n100_j": amort["100"],
            }
        )
    return rows


def _normalize_campaign_payload(campaign: Mapping[str, Any]) -> Mapping[str, Any]:
    """Adapt casualwatt.phase2-lifecycle/1.0 payloads into standard campaign shape if needed."""
    if isinstance(campaign.get("runs"), list):
        return campaign
    five_runs = campaign.get("five_phase_runs")
    schema_v = str(campaign.get("schema_version") or "")
    if not isinstance(five_runs, list) and not schema_v.startswith("casualwatt.phase2-lifecycle"):
        return campaign

    host = campaign.get("host") if isinstance(campaign.get("host"), Mapping) else {}
    sp = campaign.get("sensor_probe") if isinstance(campaign.get("sensor_probe"), Mapping) else {}
    qc = campaign.get("quiescence_check") if isinstance(campaign.get("quiescence_check"), Mapping) else {}

    sys_name = str(host.get("system") or "").lower()
    method_name = str(sp.get("method") or "").lower()
    domain_name = str(sp.get("domain") or "").lower()
    if "nvml" in method_name or "gpu" in domain_name:
        env_profile = "colab_gpu_nvml"
    elif "windows" in sys_name or "emi" in method_name:
        env_profile = "windows_cpu_emi"
    elif "linux" in sys_name or "rapl" in method_name:
        env_profile = "linux_live_cpu_rapl"
    else:
        env_profile = "unknown"

    converted_runs: list[dict[str, Any]] = []
    by_model_pre: dict[str, list[float]] = {}
    by_model_dec: dict[str, list[float]] = {}
    by_model_pre_jtok: dict[str, list[float]] = {}
    by_model_dec_jtok: dict[str, list[float]] = {}

    for fp in five_runs if isinstance(five_runs, list) else []:
        if not isinstance(fp, Mapping):
            continue
        model_name = str(fp.get("model_name") or "unknown")
        pb_in = fp.get("phase_breakdown")
        pb: dict[str, Any] = dict(pb_in) if isinstance(pb_in, Mapping) else {}
        segs = pb.get("segments") if isinstance(pb.get("segments"), list) else []

        def _seg_e(target: str) -> float | None:
            for s in segs:
                if isinstance(s, Mapping) and str(s.get("phase") or "").lower() == target:
                    v = _to_float(s.get("incremental_energy_j"))
                    return v if v is not None else _to_float(s.get("gross_energy_j"))
            return None

        cold_e = _to_float(pb.get("cold_load_energy_j"))
        if cold_e is None:
            cold_e = _seg_e("cold_load")
        warm_e = _to_float(pb.get("warm_up_energy_j"))
        if warm_e is None:
            warm_e = _seg_e("warm_up")
        pre_e = _to_float(pb.get("prefill_energy_j"))
        if pre_e is None:
            pre_e = _seg_e("prefill")
        dec_e = _to_float(pb.get("decode_energy_j"))
        if dec_e is None:
            dec_e = _seg_e("decode")
        tear_e = _to_float(pb.get("teardown_energy_j"))
        if tear_e is None:
            tear_e = _seg_e("teardown")

        p_tok = _to_int(fp.get("prompt_tokens"))
        c_tok = _to_int(fp.get("completion_tokens"))
        pre_jtok = _to_float(pb.get("prefill_j_per_input_token"))
        if pre_jtok is None and pre_e is not None and p_tok and p_tok > 0:
            pre_jtok = pre_e / float(p_tok)
        dec_jtok = _to_float(pb.get("decode_j_per_output_token"))
        if dec_jtok is None and dec_e is not None and c_tok and c_tok > 0:
            dec_jtok = dec_e / float(c_tok)

        overhead_e = _to_float(pb.get("lifecycle_overhead_j"))
        if overhead_e is None and (cold_e is not None or tear_e is not None):
            overhead_e = (cold_e or 0.0) + (tear_e or 0.0)
        marg_e = _to_float(pb.get("marginal_inference_energy_j"))
        if marg_e is None and (pre_e is not None or dec_e is not None):
            marg_e = (pre_e or 0.0) + (dec_e or 0.0)

        pb.update(
            {
                "cold_load_energy_j": cold_e,
                "warm_up_energy_j": warm_e,
                "prefill_energy_j": pre_e,
                "decode_energy_j": dec_e,
                "teardown_energy_j": tear_e,
                "prefill_j_per_input_token": pre_jtok,
                "decode_j_per_output_token": dec_jtok,
                "lifecycle_overhead_j": overhead_e,
                "marginal_inference_energy_j": marg_e,
            }
        )

        if pre_e is not None:
            by_model_pre.setdefault(model_name, []).append(pre_e)
        if dec_e is not None:
            by_model_dec.setdefault(model_name, []).append(dec_e)
        if pre_jtok is not None:
            by_model_pre_jtok.setdefault(model_name, []).append(pre_jtok)
        if dec_jtok is not None:
            by_model_dec_jtok.setdefault(model_name, []).append(dec_jtok)

        base = fp.get("baseline") if isinstance(fp.get("baseline"), Mapping) else {}
        stability = str(base.get("stability") or "").lower()
        has_invalid = any(
            isinstance(s, Mapping)
            and isinstance(s.get("quality"), Mapping)
            and str(s["quality"].get("raw_status") or "").upper() == "INVALID"
            for s in segs
        )
        all_valid = bool(segs) and all(
            isinstance(s, Mapping)
            and isinstance(s.get("quality"), Mapping)
            and str(s["quality"].get("raw_status") or "").upper() == "VALID"
            for s in segs
        )
        raw_status = "INVALID" if (stability == "unstable" or has_invalid) else ("VALID" if all_valid else "INCONCLUSIVE")
        verdict = "valid" if raw_status == "VALID" else ("invalid" if raw_status == "INVALID" else "uncertain")

        converted_runs.append(
            {
                "timestamp_utc": fp.get("recorded_at_utc"),
                "environment_profile": env_profile,
                "experiment_phase": "phase2_5phase",
                "baseline_protocol": "baseline-v2",
                "target_id": f"local:{model_name}",
                "target_type": "local_ollama",
                "model_name": model_name,
                "prompt_id": "phase2_lifecycle_5phase",
                "task_class": "phase2_lifecycle",
                "replicate": fp.get("replicate"),
                "status": "ok",
                "latency_s": _to_float(pb.get("total_duration_s")),
                "prompt_tokens": p_tok,
                "completion_tokens": c_tok,
                "energy_method": fp.get("energy_method") or sp.get("method") or "unknown",
                "energy_domain": fp.get("energy_domain") or sp.get("domain") or "unknown",
                "energy_kind": "measured",
                "gross_energy_j": _to_float(pb.get("total_gross_energy_j")),
                "baseline_power_w": _to_float(base.get("power_w")),
                "baseline_pre_cv_pct": _to_float(base.get("pre_cv_pct")),
                "baseline_post_cv_pct": _to_float(base.get("post_cv_pct")),
                "baseline_drift_pct": _to_float(base.get("drift_pct")),
                "baseline_stability": stability or None,
                "baseline_energy_j": _to_float(pb.get("total_baseline_energy_j")),
                "net_or_modelled_energy_j": _to_float(pb.get("total_incremental_energy_j")),
                "cold_load_energy_j": cold_e,
                "warm_up_energy_j": warm_e,
                "prefill_energy_j": pre_e,
                "decode_energy_j": dec_e,
                "teardown_energy_j": tear_e,
                "prefill_j_per_input_token": pre_jtok,
                "decode_j_per_output_token": dec_jtok,
                "lifecycle_overhead_j": overhead_e,
                "marginal_inference_energy_j": marg_e,
                "conservation_verified": pb.get("conservation_verified"),
                "conservation_residual_j": _to_float(pb.get("conservation_residual_j")),
                "phase_breakdown": pb,
                "quality_verdict": verdict,
                "quality_raw_status": raw_status,
            }
        )

    phase_profiles: list[dict[str, Any]] = []
    bursts = campaign.get("amortization_bursts")
    if isinstance(bursts, list):
        for b in bursts:
            if not isinstance(b, Mapping):
                continue
            model_name = str(b.get("model_name") or "unknown")
            cold_obj = b.get("cold_load") if isinstance(b.get("cold_load"), Mapping) else {}
            warm_obj = b.get("warm_up") if isinstance(b.get("warm_up"), Mapping) else {}
            tear_obj = b.get("teardown") if isinstance(b.get("teardown"), Mapping) else {}
            base_obj = b.get("baseline") if isinstance(b.get("baseline"), Mapping) else {}
            curve_obj = b.get("predicted_amortization_curve_j") if isinstance(b.get("predicted_amortization_curve_j"), Mapping) else {}
            def _burst_e(obj: Mapping[str, Any]) -> float | None:
                v = _to_float(obj.get("incremental_energy_j"))
                return v if v is not None else _to_float(obj.get("gross_energy_j"))

            phase_profiles.append(
                {
                    "recorded_at_utc": b.get("recorded_at_utc"),
                    "environment_profile": env_profile,
                    "model_name": model_name,
                    "baseline_protocol": "baseline-v2",
                    "prompt_id": f"amortization_burst_n{b.get('burst_n', 10)}",
                    "energy_method": b.get("energy_method") or sp.get("method") or "unknown",
                    "energy_domain": b.get("energy_domain") or sp.get("domain") or "unknown",
                    "baseline_power_w": _to_float(base_obj.get("power_w")),
                    "amortization_curve": dict(curve_obj),
                    "phase_breakdown": {
                        "schema_version": "casualwatt.phase-breakdown/1",
                        "cold_load_energy_j": _burst_e(cold_obj),
                        "warm_up_energy_j": _burst_e(warm_obj),
                        "prefill_energy_j": statistics.mean(by_model_pre[model_name]) if by_model_pre.get(model_name) else None,
                        "decode_energy_j": statistics.mean(by_model_dec[model_name]) if by_model_dec.get(model_name) else None,
                        "teardown_energy_j": _burst_e(tear_obj),
                        "prefill_j_per_input_token": statistics.mean(by_model_pre_jtok[model_name]) if by_model_pre_jtok.get(model_name) else None,
                        "decode_j_per_output_token": statistics.mean(by_model_dec_jtok[model_name]) if by_model_dec_jtok.get(model_name) else None,
                        "lifecycle_overhead_j": _to_float(b.get("lifecycle_overhead_inc_j")),
                        "marginal_inference_energy_j": _to_float(b.get("marginal_req_mean_inc_j")),
                        "conservation_verified": b.get("conservation_verified"),
                        "conservation_residual_j": _to_float(b.get("conservation_residual_j")),
                    },
                }
            )

    return {
        "schema_version": campaign.get("schema_version") or "casualwatt.phase2-lifecycle/1.0",
        "saved_at_utc": campaign.get("finished_at_utc"),
        "environment_profile": env_profile,
        "metadata": {
            "started_at_utc": campaign.get("started_at_utc"),
            "finished_at_utc": campaign.get("finished_at_utc"),
            "environment_profile": env_profile,
            "host": dict(host),
            "sensor_probe": {
                "primary_available": bool(sp.get("available")),
                "primary_method": sp.get("method") or "unknown",
                "primary_domain": sp.get("domain") or "unknown",
            },
            "quiescence_check": dict(qc),
        },
        "runs": converted_runs,
        "phase_profiles": phase_profiles,
        "baseline_comparison": [],
    }


def extract_phase_segment_rows(campaign: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Extract lossless per-segment rows from both phase_profiles[] and runs[].phase_breakdown."""
    campaign = _normalize_campaign_payload(campaign)
    meta = campaign.get("metadata") if isinstance(campaign.get("metadata"), Mapping) else {}
    runs = campaign.get("runs") if isinstance(campaign.get("runs"), list) else []
    env_profile = infer_environment_profile(meta, runs)
    stamp = str(meta.get("started_at_utc") or campaign.get("saved_at_utc") or "unknown")
    probe = meta.get("sensor_probe") if isinstance(meta.get("sensor_probe"), Mapping) else {}
    default_method = str(probe.get("primary_method") or "unknown")
    default_domain = str(probe.get("primary_domain") or "unknown")

    rows: list[dict[str, Any]] = []

    phase_profiles = campaign.get("phase_profiles")
    if isinstance(phase_profiles, list):
        for prof in phase_profiles:
            if not isinstance(prof, Mapping):
                continue
            bd = prof.get("phase_breakdown")
            if not isinstance(bd, Mapping):
                continue
            rows.extend(
                _extract_segments_from_breakdown(
                    breakdown=bd,
                    campaign_stamp=stamp,
                    env_profile=str(prof.get("environment_profile") or env_profile),
                    source_type="phase_profile",
                    model_name=str(prof.get("model_name") or ""),
                    baseline_protocol=str(prof.get("baseline_protocol") or "baseline-v2"),
                    prompt_id=str(prof.get("prompt_id") or "lifecycle_probe"),
                    replicate=0,
                    energy_method=str(prof.get("energy_method") or default_method),
                    energy_domain=str(prof.get("energy_domain") or default_domain),
                )
            )

    for run in runs:
        if not isinstance(run, Mapping):
            continue
        bd = run.get("phase_breakdown")
        if not isinstance(bd, Mapping):
            continue
        rows.extend(
            _extract_segments_from_breakdown(
                breakdown=bd,
                campaign_stamp=stamp,
                env_profile=str(run.get("environment_profile") or env_profile),
                source_type="measured_run",
                model_name=str(run.get("model_name") or ""),
                baseline_protocol=str(run.get("baseline_protocol") or ""),
                prompt_id=str(run.get("prompt_id") or ""),
                replicate=_to_int(run.get("replicate")),
                energy_method=str(run.get("energy_method") or default_method),
                energy_domain=str(run.get("energy_domain") or default_domain),
            )
        )

    return rows


def export_phase_segments_csv(campaigns: Sequence[Mapping[str, Any]]) -> str:
    """Serialize all phase segments across 1..N campaigns into canonical CSV."""
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=list(PHASE_SEGMENT_CSV_COLUMNS), extrasaction="ignore")
    writer.writeheader()
    for camp in campaigns:
        for row in extract_phase_segment_rows(camp):
            writer.writerow(row)
    return buf.getvalue()


def _safe_mean(values: Sequence[float]) -> float | None:
    return statistics.mean(values) if values else None


def _safe_stdev(values: Sequence[float]) -> float | None:
    if not values:
        return None
    return statistics.stdev(values) if len(values) > 1 else 0.0


def _compute_pareto_for_partition(candidates: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Compute non-dominated frontier on (accuracy_percent MAX, ecpc_verifiable_j MIN)."""
    valid = [
        c
        for c in candidates
        if c.get("accuracy_percent") is not None
        and c.get("ecpc_verifiable_j") is not None
        and float(c["ecpc_verifiable_j"]) > 0
    ]
    out: list[dict[str, Any]] = []
    for cand in valid:
        acc = float(cand["accuracy_percent"])
        ecpc = float(cand["ecpc_verifiable_j"])
        dominated_by: list[str] = []
        for other in valid:
            if other["model_name"] == cand["model_name"] and other["target_id"] == cand["target_id"]:
                continue
            o_acc = float(other["accuracy_percent"])
            o_ecpc = float(other["ecpc_verifiable_j"])
            if o_acc >= acc and o_ecpc <= ecpc and (o_acc > acc or o_ecpc < ecpc):
                dominated_by.append(str(other["model_name"]))
        out.append(
            {
                "target_id": cand["target_id"],
                "model_name": cand["model_name"],
                "accuracy_percent": acc,
                "wilson_ci_low_pct": cand.get("wilson_ci_low_pct"),
                "wilson_ci_high_pct": cand.get("wilson_ci_high_pct"),
                "ecpc_verifiable_j": ecpc,
                "net_or_modelled_energy_mean_j": cand.get("net_or_modelled_energy_mean_j"),
                "is_pareto_optimal": len(dominated_by) == 0,
                "dominated_by": dominated_by,
            }
        )
    out.sort(key=lambda x: (-float(x["accuracy_percent"]), float(x["ecpc_verifiable_j"])))
    return out


def build_multi_env_thesis_report(campaigns: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Merge 1..N campaign JSONs with strict domain partitioning and lossless 5-phase summaries."""
    env_summaries: list[dict[str, Any]] = []
    all_runs: list[dict[str, Any]] = []
    all_phase_profiles: list[dict[str, Any]] = []
    all_baseline_comparisons: list[dict[str, Any]] = []

    for idx, raw_camp in enumerate(campaigns):
        camp = _normalize_campaign_payload(raw_camp)
        meta = camp.get("metadata") if isinstance(camp.get("metadata"), Mapping) else {}
        runs = camp.get("runs") if isinstance(camp.get("runs"), list) else []
        phase_profs = camp.get("phase_profiles") if isinstance(camp.get("phase_profiles"), list) else []
        env_profile = infer_environment_profile(meta, runs)
        host = meta.get("host") if isinstance(meta.get("host"), Mapping) else {}
        probe = meta.get("sensor_probe") if isinstance(meta.get("sensor_probe"), Mapping) else {}
        quiet = meta.get("quiescence_check") if isinstance(meta.get("quiescence_check"), Mapping) else {}

        env_summaries.append(
            {
                "campaign_index": idx + 1,
                "environment_profile": env_profile,
                "environment_label": ENVIRONMENT_LABELS_IT.get(env_profile, env_profile),
                "started_at_utc": meta.get("started_at_utc") or camp.get("saved_at_utc"),
                "finished_at_utc": meta.get("finished_at_utc"),
                "host_os": f"{host.get('system', 'unknown')} {host.get('release', '')}".strip(),
                "host_processor": host.get("processor") or host.get("machine") or "unknown",
                "primary_method": probe.get("primary_method") or "unknown",
                "primary_domain": probe.get("primary_domain") or "unknown",
                "primary_available": bool(probe.get("primary_available")),
                "quiescence_ready": quiet.get("quiet_ready"),
                "total_runs": len(runs),
                "phase_profiles_count": len(phase_profs),
            }
        )

        for r in runs:
            if not isinstance(r, Mapping):
                continue
            r_copy = dict(r)
            r_copy["environment_profile"] = str(r.get("environment_profile") or env_profile)
            all_runs.append(r_copy)

        for p in phase_profs:
            if not isinstance(p, Mapping):
                continue
            p_copy = dict(p)
            p_copy["environment_profile"] = str(p.get("environment_profile") or env_profile)
            bd = p_copy.get("phase_breakdown")
            if isinstance(bd, Mapping) and "amortization_curve" not in p_copy:
                p_copy["amortization_curve"] = _compute_amortized_curve(
                    _to_float(bd.get("lifecycle_overhead_j")),
                    _to_float(bd.get("marginal_inference_energy_j")),
                )
            all_phase_profiles.append(p_copy)

        b_comps = camp.get("baseline_comparison")
        if isinstance(b_comps, list):
            for bc in b_comps:
                if isinstance(bc, Mapping):
                    bc_copy = dict(bc)
                    bc_copy["environment_profile"] = str(bc.get("environment_profile") or env_profile)
                    all_baseline_comparisons.append(bc_copy)

    # Group strictly by (environment_profile, target_id, baseline_protocol, energy_method, energy_domain)
    grouped: dict[tuple[str, str, str, str, str], list[dict[str, Any]]] = {}
    for rec in all_runs:
        key = (
            str(rec.get("environment_profile") or "unknown"),
            str(rec.get("target_id") or rec.get("model_name") or "unknown"),
            str(rec.get("baseline_protocol") or "unknown"),
            str(rec.get("energy_method") or "unknown"),
            str(rec.get("energy_domain") or "unknown"),
        )
        grouped.setdefault(key, []).append(rec)

    partitioned_summaries: list[dict[str, Any]] = []
    for (env_p, tid, b_proto, method, domain), rows in grouped.items():
        ok_rows = [r for r in rows if r.get("status") == "ok"]
        verifiable = [r for r in ok_rows if r.get("auto_correct") is not None]
        correct_rows = [r for r in verifiable if r.get("auto_correct") is True]
        n_verif = len(verifiable)
        n_corr = len(correct_rows)
        acc_pct = (100.0 * n_corr / n_verif) if n_verif > 0 else None
        if n_verif > 0:
            w_low, w_high = wilson_interval(n_corr, n_verif)
            w_low_pct, w_high_pct = round(w_low * 100.0, 2), round(w_high * 100.0, 2)
        else:
            w_low_pct, w_high_pct = None, None

        latencies = [v for r in ok_rows if (v := _to_float(r.get("latency_s"))) is not None]
        comp_tokens = [v for r in ok_rows if (v := _to_float(r.get("completion_tokens"))) is not None]
        gross_j = [v for r in ok_rows if (v := _to_float(r.get("gross_energy_j"))) is not None]
        net_j = [v for r in ok_rows if (v := _to_float(r.get("net_or_modelled_energy_j"))) is not None]
        base_w = [v for r in ok_rows if (v := _to_float(r.get("baseline_power_w"))) is not None]
        drift_pct = [v for r in ok_rows if (v := _to_float(r.get("baseline_drift_pct"))) is not None]
        pre_cv = [v for r in ok_rows if (v := _to_float(r.get("baseline_pre_cv_pct"))) is not None]
        unc_j = [v for r in ok_rows if (v := _to_float(r.get("uncertainty_j"))) is not None]

        # 5-phase columns across runs
        cold_vals = [v for r in ok_rows if (v := _resolve_phase_energy_from_run(r, "cold_load", "cold_load_energy_j")) is not None]
        warm_vals = [v for r in ok_rows if (v := _resolve_phase_energy_from_run(r, "warm_up", "warm_up_energy_j")) is not None]
        prefill_vals = [v for r in ok_rows if (v := _resolve_phase_energy_from_run(r, "prefill", "prefill_energy_j")) is not None]
        decode_vals = [v for r in ok_rows if (v := _resolve_phase_energy_from_run(r, "decode", "decode_energy_j")) is not None]
        teardown_vals = [v for r in ok_rows if (v := _resolve_phase_energy_from_run(r, "teardown", "teardown_energy_j")) is not None]
        prefill_j_tok = [v for r in ok_rows if (v := _to_float(r.get("prefill_j_per_input_token"))) is not None]
        decode_j_tok = [v for r in ok_rows if (v := _to_float(r.get("decode_j_per_output_token"))) is not None]
        cons_flags = [bool(r["conservation_verified"]) for r in ok_rows if r.get("conservation_verified") is not None]

        e_per_tok: list[float] = []
        for r in ok_rows:
            tok = _to_float(r.get("completion_tokens"))
            ev = _to_float(r.get("net_or_modelled_energy_j"))
            if ev is None:
                ev = _to_float(r.get("gross_energy_j"))
            if tok and tok > 0 and ev is not None:
                e_per_tok.append(ev / tok)

        # Homogeneous Dual-ECPC (never mix net and gross on the same batch; ALWAYS expose value with instability warning)
        verif_net_rows = [
            r for r in verifiable if _to_float(r.get("net_or_modelled_energy_j")) is not None
        ]
        verif_gross_rows = [
            r for r in verifiable if _to_float(r.get("gross_energy_j")) is not None
        ]
        n_corr_net = sum(1 for r in verif_net_rows if r.get("auto_correct") is True)
        n_corr_gross = sum(1 for r in verif_gross_rows if r.get("auto_correct") is True)
        net_cov_ratio = (len(verif_net_rows) / n_verif) if n_verif > 0 else None
        n_unstable_net = sum(
            1
            for r in verif_net_rows
            if str(r.get("baseline_stability") or "").strip().lower() in {"unstable", "drifted"}
            or str(r.get("quality_raw_status") or "").strip().upper() in {"INVALID", "UNAVAILABLE"}
        )

        ecpc_net_strict_j = (
            sum(float(_to_float(r.get("net_or_modelled_energy_j")) or 0.0) for r in verif_net_rows) / n_corr
            if (n_verif > 0 and len(verif_net_rows) == n_verif and n_corr > 0 and n_unstable_net == 0)
            else None
        )
        ecpc_net_available_j: float | None = None
        ecpc_net_availability_status: str
        ecpc_instability_warning: str | None = None
        if n_verif == 0 or not verif_net_rows or net_cov_ratio is None:
            ecpc_net_availability_status = "UNAVAILABLE"
        elif n_corr_net == 0:
            ecpc_net_availability_status = "NO_CORRECT_RESPONSES"
        else:
            ecpc_net_available_j = (
                sum(float(_to_float(r.get("net_or_modelled_energy_j")) or 0.0) for r in verif_net_rows)
                / n_corr_net
            )
            cov_pct = round(net_cov_ratio * 100.0, 1)
            if n_unstable_net > 0:
                ecpc_net_availability_status = "UNSTABLE_BASELINE_INCLUDED"
                ecpc_instability_warning = (
                    f"INSTABILE: include {n_unstable_net}/{len(verif_net_rows)} prove con baseline instabile/deriva"
                    + (f" (copertura {cov_pct}%)" if len(verif_net_rows) < n_verif else "")
                )
            elif net_cov_ratio < 0.80:
                ecpc_net_availability_status = "UNSTABLE_LOW_COVERAGE"
                ecpc_instability_warning = (
                    f"INSTABILE: copertura netta parziale {cov_pct}% (< 80%); valore mostrato a fini esplorativi"
                )
            elif len(verif_net_rows) < n_verif:
                ecpc_net_availability_status = "QUALIFIED_PARTIAL"
                ecpc_instability_warning = f"PARZIALE: copertura netta {cov_pct}% ({len(verif_net_rows)}/{n_verif} prove)"
            else:
                ecpc_net_availability_status = "COMPLETE"

        ecpc_gross_j = (
            sum(float(_to_float(r.get("gross_energy_j")) or 0.0) for r in verif_gross_rows) / n_corr_gross
            if (verif_gross_rows and n_corr_gross > 0)
            else None
        )
        # Backward-compatible primary ECPC: homogeneous available net when computed, else homogeneous gross
        ecpc_j = ecpc_net_available_j if ecpc_net_available_j is not None else ecpc_gross_j

        # Separate complementary metric: mean energy of correct responses only (never substituted for ECPC)
        corr_gross_vals = [
            v for r in correct_rows if (v := _to_float(r.get("gross_energy_j"))) is not None
        ]
        corr_net_vals = [
            v for r in correct_rows if (v := _to_float(r.get("net_or_modelled_energy_j"))) is not None
        ]
        mean_e_corr_gross_j = _safe_mean(corr_gross_vals)
        mean_e_corr_net_j = _safe_mean(corr_net_vals)

        valid_runs = sum(1 for r in ok_rows if _resolve_effective_verdict(r) == "VALID")
        valid_rate_pct = (100.0 * valid_runs / len(ok_rows)) if ok_rows else None

        partitioned_summaries.append(
            {
                "environment_profile": env_p,
                "environment_label": ENVIRONMENT_LABELS_IT.get(env_p, env_p),
                "target_id": tid,
                "target_type": rows[0].get("target_type"),
                "model_name": str(rows[0].get("model_name") or tid),
                "baseline_protocol": b_proto,
                "energy_method": method,
                "energy_domain": domain,
                "total_runs": len(rows),
                "ok_runs": len(ok_rows),
                "valid_verdict_runs": valid_runs,
                "valid_rate_pct": valid_rate_pct,
                "verifiable_runs": n_verif,
                "correct_runs": n_corr,
                "accuracy_percent": acc_pct,
                "wilson_ci_low_pct": w_low_pct,
                "wilson_ci_high_pct": w_high_pct,
                "latency_mean_s": _safe_mean(latencies),
                "latency_stdev_s": _safe_stdev(latencies),
                "completion_tokens_mean": _safe_mean(comp_tokens),
                "baseline_power_mean_w": _safe_mean(base_w),
                "baseline_pre_cv_mean_pct": _safe_mean(pre_cv),
                "baseline_drift_mean_pct": _safe_mean(drift_pct),
                "gross_energy_mean_j": _safe_mean(gross_j),
                "gross_energy_stdev_j": _safe_stdev(gross_j),
                "net_or_modelled_energy_mean_j": _safe_mean(net_j),
                "net_or_modelled_energy_stdev_j": _safe_stdev(net_j),
                "uncertainty_mean_j": _safe_mean(unc_j),
                "energy_per_token_mean_j": _safe_mean(e_per_tok),
                "ecpc_verifiable_j": ecpc_j,
                "ecpc_net_strict_j": ecpc_net_strict_j,
                "ecpc_net_available_j": ecpc_net_available_j,
                "ecpc_net_coverage_ratio": round(net_cov_ratio, 4) if net_cov_ratio is not None else None,
                "ecpc_net_availability_status": ecpc_net_availability_status,
                "ecpc_instability_warning": ecpc_instability_warning,
                "unstable_net_runs": n_unstable_net,
                "ecpc_gross_j": ecpc_gross_j,
                "mean_energy_correct_only_gross_j": mean_e_corr_gross_j,
                "mean_energy_correct_only_net_j": mean_e_corr_net_j,
                "cold_load_energy_mean_j": _safe_mean(cold_vals),
                "warm_up_energy_mean_j": _safe_mean(warm_vals),
                "prefill_energy_mean_j": _safe_mean(prefill_vals),
                "decode_energy_mean_j": _safe_mean(decode_vals),
                "teardown_energy_mean_j": _safe_mean(teardown_vals),
                "prefill_j_per_input_token_mean": _safe_mean(prefill_j_tok),
                "decode_j_per_output_token_mean": _safe_mean(decode_j_tok),
                "conservation_all_verified": all(cons_flags) if cons_flags else None,
            }
        )

    # Same-silicon cross-validation: pair windows_cpu_emi vs linux_live_cpu_rapl on (model_name, baseline_protocol)
    emi_index: dict[tuple[str, str], dict[str, Any]] = {}
    rapl_index: dict[tuple[str, str], dict[str, Any]] = {}
    for s in partitioned_summaries:
        pair_key = (str(s["model_name"]), str(s["baseline_protocol"]))
        if s["environment_profile"] == "windows_cpu_emi":
            emi_index[pair_key] = s
        elif s["environment_profile"] == "linux_live_cpu_rapl":
            rapl_index[pair_key] = s

    emi_vs_rapl: list[dict[str, Any]] = []
    for pair_key in sorted(set(emi_index.keys()) & set(rapl_index.keys())):
        e = emi_index[pair_key]
        r = rapl_index[pair_key]

        def _delta(a: float | None, b: float | None) -> float | None:
            return (a - b) if (a is not None and b is not None) else None

        def _delta_pct(a: float | None, b: float | None) -> float | None:
            if a is None or b is None or abs(b) < 1e-12:
                return None
            return ((a - b) / abs(b)) * 100.0

        emi_vs_rapl.append(
            {
                "model_name": pair_key[0],
                "baseline_protocol": pair_key[1],
                "emi_baseline_w": e["baseline_power_mean_w"],
                "rapl_baseline_w": r["baseline_power_mean_w"],
                "baseline_delta_w": _delta(e["baseline_power_mean_w"], r["baseline_power_mean_w"]),
                "baseline_delta_pct": _delta_pct(e["baseline_power_mean_w"], r["baseline_power_mean_w"]),
                "emi_gross_j": e["gross_energy_mean_j"],
                "rapl_gross_j": r["gross_energy_mean_j"],
                "gross_delta_pct": _delta_pct(e["gross_energy_mean_j"], r["gross_energy_mean_j"]),
                "emi_net_j": e["net_or_modelled_energy_mean_j"],
                "rapl_net_j": r["net_or_modelled_energy_mean_j"],
                "net_delta_j": _delta(e["net_or_modelled_energy_mean_j"], r["net_or_modelled_energy_mean_j"]),
                "net_delta_pct": _delta_pct(e["net_or_modelled_energy_mean_j"], r["net_or_modelled_energy_mean_j"]),
                "emi_drift_pct": e["baseline_drift_mean_pct"],
                "rapl_drift_pct": r["baseline_drift_mean_pct"],
                "emi_pre_cv_pct": e["baseline_pre_cv_mean_pct"],
                "rapl_pre_cv_pct": r["baseline_pre_cv_mean_pct"],
                "emi_valid_rate_pct": e["valid_rate_pct"],
                "rapl_valid_rate_pct": r["valid_rate_pct"],
            }
        )

    # Strictly domain-partitioned Pareto frontiers
    pareto_groups: dict[tuple[str, str, str, str], list[dict[str, Any]]] = {}
    for s in partitioned_summaries:
        pkey = (
            str(s["environment_profile"]),
            str(s["energy_method"]),
            str(s["energy_domain"]),
            str(s["baseline_protocol"]),
        )
        pareto_groups.setdefault(pkey, []).append(s)

    pareto_by_partition: list[dict[str, Any]] = []
    for (env_p, method, domain, b_proto), cands in pareto_groups.items():
        pts = _compute_pareto_for_partition(cands)
        if not pts:
            continue
        pareto_by_partition.append(
            {
                "partition_id": f"{env_p}|{method}|{domain}|{b_proto}",
                "environment_profile": env_p,
                "environment_label": ENVIRONMENT_LABELS_IT.get(env_p, env_p),
                "energy_method": method,
                "energy_domain": domain,
                "baseline_protocol": b_proto,
                "candidates": pts,
                "pareto_optimal_models": [p["model_name"] for p in pts if p["is_pareto_optimal"]],
            }
        )

    # Collect lossless phase segment count
    total_phase_segments = sum(len(extract_phase_segment_rows(c)) for c in campaigns)

    return {
        "schema_version": "casualwatt.multi-env-thesis-report/1.0",
        "generated_at_utc": _utc_now(),
        "environments": env_summaries,
        "partitioned_summaries": partitioned_summaries,
        "emi_vs_rapl_cross_validation": emi_vs_rapl,
        "baseline_comparisons": all_baseline_comparisons,
        "phase_profiles": all_phase_profiles,
        "pareto_by_partition": pareto_by_partition,
        "total_runs": len(all_runs),
        "total_phase_segments": total_phase_segments,
    }


def render_thesis_markdown(report: Mapping[str, Any]) -> str:
    """Render publication-ready Italian Markdown report covering all environments and 5-phase metrics."""
    lines: list[str] = [
        "# Report Sperimentale Multi-Ambiente — CasualWatt",
        "",
        f"- **Generato (UTC)**: `{report.get('generated_at_utc', '')}`",
        f"- **Schema**: `{report.get('schema_version', '')}`",
        f"- **Repliche totali**: `{report.get('total_runs', 0)}` | **Segmenti 5-fasi salvati**: `{report.get('total_phase_segments', 0)}`",
        "",
        "> **Nota metrologica sui sensori interni (EMI / RAPL / NVML):** i contatori hardware integrati non dispongono di certificazione di fabbrica ISO/GUM $k=1$; lo stato **Stabile / Valido** (`VALID`) attesta la stabilità operativa della sessione ($\\text{CV} \\le 10\\%$, $\\text{Deriva} \\le 15\\%$, $E_{\\text{inc}} \\ge 0$).",
        "",
        "## 1. Ambienti Sperimentali e Sensori Hardware",
        "",
        "| # | Ambiente | OS / Host | Sensore | Dominio | Quiescenza | Run | Profili 5-Fasi |",
        "|---|---|---|---|---|---:|---:|---:|",
    ]
    for env in report.get("environments") or []:
        q_str = "Pronto" if env.get("quiescence_ready") is True else ("Non pronto" if env.get("quiescence_ready") is False else "n/a")
        lines.append(
            f"| {env.get('campaign_index')} | {env.get('environment_label')} | {env.get('host_os')} | "
            f"`{env.get('primary_method')}` | `{env.get('primary_domain')}` | {q_str} | "
            f"{env.get('total_runs', 0)} | {env.get('phase_profiles_count', 0)} |"
        )

    lines.extend(
        [
            "",
            "## 2. Riepilogo Energetico e Accuratezza (Partizionato per Dominio)",
            "",
            "| Ambiente | Modello | Baseline | Acc. % (Wilson 95% CI) | Latenza (s) | Gross (J) | Net (J) ± u | J/tok | ECPC (J) | Valid % |",
            "|---|---|---|---:|---:|---:|---:|---:|---:|---:|",
        ]
    )
    for s in report.get("partitioned_summaries") or []:
        if s.get("accuracy_percent") is not None:
            ci = f"{_fmt(s['accuracy_percent'], 1)}% [{_fmt(s.get('wilson_ci_low_pct'), 1)}, {_fmt(s.get('wilson_ci_high_pct'), 1)}]"
        else:
            ci = "n/a"
        net_str = _fmt(s.get("net_or_modelled_energy_mean_j"), 3)
        if s.get("uncertainty_mean_j") is not None:
            net_str = f"{net_str} ± {_fmt(s.get('uncertainty_mean_j'), 3)}"
        ecpc_str = _fmt(s.get("ecpc_verifiable_j"), 3)
        if s.get("ecpc_verifiable_j") is not None and s.get("ecpc_instability_warning"):
            ecpc_str = f"{ecpc_str} [INSTABILE]"
        lines.append(
            f"| {s.get('environment_label')} | `{s.get('model_name')}` | `{s.get('baseline_protocol')}` | "
            f"{ci} | {_fmt(s.get('latency_mean_s'), 2)} | {_fmt(s.get('gross_energy_mean_j'), 3)} | "
            f"{net_str} | {_fmt(s.get('energy_per_token_mean_j'), 4)} | {ecpc_str} | "
            f"{_fmt(s.get('valid_rate_pct'), 1)}% |"
        )

    emi_rapl = report.get("emi_vs_rapl_cross_validation") or []
    if emi_rapl:
        lines.extend(
            [
                "",
                "## 3. Cross-Validazione Stesso Silicio: Windows 11 EMI vs Linux Live RAPL",
                "",
                "| Modello | Baseline | P_base EMI (W) | P_base RAPL (W) | Δ P_base (%) | E_inc EMI (J) | E_inc RAPL (J) | Δ E_inc (%) | Drift EMI / RAPL (%) |",
                "|---|---|---:|---:|---:|---:|---:|---:|---:|",
            ]
        )
        for row in emi_rapl:
            lines.append(
                f"| `{row['model_name']}` | `{row['baseline_protocol']}` | {_fmt(row.get('emi_baseline_w'), 2)} | "
                f"{_fmt(row.get('rapl_baseline_w'), 2)} | {_fmt(row.get('baseline_delta_pct'), 2, '%')} | "
                f"{_fmt(row.get('emi_net_j'), 3)} | {_fmt(row.get('rapl_net_j'), 3)} | "
                f"{_fmt(row.get('net_delta_pct'), 2, '%')} | "
                f"{_fmt(row.get('emi_drift_pct'), 2)}% / {_fmt(row.get('rapl_drift_pct'), 2)}% |"
            )

    b_comps = report.get("baseline_comparisons") or []
    if b_comps:
        lines.extend(
            [
                "",
                "## 4. Confronto Protocolli Baseline (`baseline-v2` Pre/Post vs `baseline-legacy-v1` Pre-Only)",
                "",
                "| Ambiente | Modello | P_base v2 (W) | P_base v1 (W) | E_inc v2 (J) | E_inc v1 (J) | Δ E_inc (%) | Drift v2 (%) |",
                "|---|---|---:|---:|---:|---:|---:|---:|",
            ]
        )
        for c in b_comps:
            env_l = ENVIRONMENT_LABELS_IT.get(str(c.get("environment_profile")), str(c.get("environment_profile")))
            lines.append(
                f"| {env_l} | `{c.get('model_name')}` | {_fmt(c.get('v2_baseline_power_mean_w'), 2)} | "
                f"{_fmt(c.get('v1_baseline_power_mean_w'), 2)} | {_fmt(c.get('v2_net_energy_mean_j'), 3)} | "
                f"{_fmt(c.get('v1_net_energy_mean_j'), 3)} | {_fmt(c.get('net_energy_delta_pct'), 2, '%')} | "
                f"{_fmt(c.get('v2_drift_mean_pct'), 2, '%')} |"
            )

    phase_profs = report.get("phase_profiles") or []
    if phase_profs:
        lines.extend(
            [
                "",
                "## 5. Decomposizione Energetica in 5 Fasi e Ammortamento E_eff(N)",
                "",
                "| Ambiente | Modello | Cold Load (J) | Warm-up (J) | Prefill (J) | Decode (J) | Teardown (J) | Prefill J/in-tok | Decode J/out-tok | Residuo Tel. (J) | E_eff(N=1) | E_eff(N=10) | E_eff(N=100) |",
                "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
            ]
        )
        for p in phase_profs:
            bd = p.get("phase_breakdown") or {}
            amort = p.get("amortization_curve") or _compute_amortized_curve(
                _to_float(bd.get("lifecycle_overhead_j")),
                _to_float(bd.get("marginal_inference_energy_j")),
            )
            env_l = ENVIRONMENT_LABELS_IT.get(str(p.get("environment_profile")), str(p.get("environment_profile")))
            res_j = _to_float(bd.get("conservation_residual_j"))
            res_str = f"{res_j:.2e}" if res_j is not None else "n/a"
            lines.append(
                f"| {env_l} | `{p.get('model_name')}` | {_fmt(_to_float(bd.get('cold_load_energy_j')), 3)} | "
                f"{_fmt(_to_float(bd.get('warm_up_energy_j')), 3)} | {_fmt(_to_float(bd.get('prefill_energy_j')), 3)} | "
                f"{_fmt(_to_float(bd.get('decode_energy_j')), 3)} | {_fmt(_to_float(bd.get('teardown_energy_j')), 3)} | "
                f"{_fmt(_to_float(bd.get('prefill_j_per_input_token')), 5)} | {_fmt(_to_float(bd.get('decode_j_per_output_token')), 5)} | "
                f"{res_str} | {_fmt(_to_float(amort.get('1')), 3)} | {_fmt(_to_float(amort.get('10')), 3)} | "
                f"{_fmt(_to_float(amort.get('100')), 3)} |"
            )

    pareto_parts = report.get("pareto_by_partition") or []
    if pareto_parts:
        lines.extend(["", "## 6. Frontiere di Pareto (Strettamente Partizionate per Dominio)", ""])
        for part in pareto_parts:
            opt = ", ".join(f"`{m}`" for m in part.get("pareto_optimal_models") or []) or "nessuno"
            lines.append(
                f"- **{part['environment_label']}** (`{part['energy_method']}` / `{part['energy_domain']}` / "
                f"`{part['baseline_protocol']}`): Frontiera ottima = {opt}"
            )

    lines.append("")
    return "\n".join(lines)


def render_thesis_latex(report: Mapping[str, Any]) -> str:
    """Render ready-to-paste LaTeX booktabs tables in Italian covering all results and 5-phase breakdown."""
    blocks: list[str] = [
        "% Generato automaticamente da CasualWatt — Multi-Environment Thesis Report",
        "% Richiede nel preambolo: \\usepackage{booktabs}",
        "% Nota metrologica: i contatori hardware interni (EMI/RAPL/NVML) non hanno certificazione ISO/GUM k=1;",
        "% lo stato VALID (Stabile / Valido) attesta la stabilita operativa (CV <= 10%, Deriva <= 15%).",
        "",
        "\\begin{table}[htbp]",
        "\\centering",
        "\\caption{Riepilogo sperimentale multi-ambiente partizionato per dominio hardware (accuratezza con IC Wilson al 95\\%, energia lorda e incrementale, ECPC).}",
        "\\label{tab:casualwatt_multi_env_summary}",
        "\\resizebox{\\textwidth}{!}{%",
        "\\begin{tabular}{lllrrrrrr}",
        "\\toprule",
        "Ambiente & Modello & Baseline & Acc. \\% (IC 95\\%) & Lat. (s) & $E_{\\text{gross}}$ (J) & $E_{\\text{inc}} \\pm u$ (J) & ECPC (J) & Valid \\% \\\\",
        "\\midrule",
    ]
    for s in report.get("partitioned_summaries") or []:
        if s.get("accuracy_percent") is not None:
            ci = f"{_fmt(s['accuracy_percent'], 1)} [{_fmt(s.get('wilson_ci_low_pct'), 1)}, {_fmt(s.get('wilson_ci_high_pct'), 1)}]"
        else:
            ci = "n/a"
        net_val = _fmt(s.get("net_or_modelled_energy_mean_j"), 3)
        if s.get("uncertainty_mean_j") is not None:
            net_val = f"${net_val} \\pm {_fmt(s.get('uncertainty_mean_j'), 3)}$"
        ecpc_tex = _fmt(s.get("ecpc_verifiable_j"), 3)
        if s.get("ecpc_verifiable_j") is not None and s.get("ecpc_instability_warning"):
            ecpc_tex = f"{ecpc_tex}$^\\dagger$"
        blocks.append(
            f"{_escape_latex(s.get('environment_label'))} & \\texttt{{{_escape_latex(s.get('model_name'))}}} & "
            f"\\texttt{{{_escape_latex(s.get('baseline_protocol'))}}} & {ci} & "
            f"{_fmt(s.get('latency_mean_s'), 2)} & {_fmt(s.get('gross_energy_mean_j'), 3)} & "
            f"{net_val} & {ecpc_tex} & {_fmt(s.get('valid_rate_pct'), 1)} \\\\"
        )
    blocks.extend(["\\bottomrule", "\\end{tabular}%", "}", "\\end{table}", ""])

    emi_rapl = report.get("emi_vs_rapl_cross_validation") or []
    if emi_rapl:
        blocks.extend(
            [
                "\\begin{table}[htbp]",
                "\\centering",
                "\\caption{Cross-validazione metrologica sullo stesso hardware CPU: Windows 11 EMI contro Linux Live USB RAPL.}",
                "\\label{tab:casualwatt_emi_vs_rapl}",
                "\\resizebox{\\textwidth}{!}{%",
                "\\begin{tabular}{llrrrrrr}",
                "\\toprule",
                "Modello & Baseline & $P_{\\text{base}}$ EMI (W) & $P_{\\text{base}}$ RAPL (W) & $\\Delta P_{\\text{base}}$ (\\%) & $E_{\\text{inc}}$ EMI (J) & $E_{\\text{inc}}$ RAPL (J) & $\\Delta E_{\\text{inc}}$ (\\%) \\\\",
                "\\midrule",
            ]
        )
        for row in emi_rapl:
            blocks.append(
                f"\\texttt{{{_escape_latex(row['model_name'])}}} & \\texttt{{{_escape_latex(row['baseline_protocol'])}}} & "
                f"{_fmt(row.get('emi_baseline_w'), 2)} & {_fmt(row.get('rapl_baseline_w'), 2)} & "
                f"{_fmt(row.get('baseline_delta_pct'), 2)} & {_fmt(row.get('emi_net_j'), 3)} & "
                f"{_fmt(row.get('rapl_net_j'), 3)} & {_fmt(row.get('net_delta_pct'), 2)} \\\\"
            )
        blocks.extend(["\\bottomrule", "\\end{tabular}%", "}", "\\end{table}", ""])

    phase_profs = report.get("phase_profiles") or []
    if phase_profs:
        blocks.extend(
            [
                "\\begin{table}[htbp]",
                "\\centering",
                "\\caption{Decomposizione energetica in 5 fasi del ciclo di vita (checkpoint cumulativi diretti), residuo di conservazione telescopica e costo ammortizzato $E_{\\text{eff}}(N)$.}",
                "\\label{tab:casualwatt_phase_breakdown}",
                "\\resizebox{\\textwidth}{!}{%",
                "\\begin{tabular}{llrrrrrrrrrr}",
                "\\toprule",
                "Ambiente & Modello & Cold (J) & Warm (J) & Prefill (J) & Decode (J) & Tear. (J) & Pref. J/tok & Dec. J/tok & $\\Delta_{\\text{tel}}$ (J) & $E_{\\text{eff}}(1)$ & $E_{\\text{eff}}(100)$ \\\\",
                "\\midrule",
            ]
        )
        for p in phase_profs:
            bd = p.get("phase_breakdown") or {}
            amort = p.get("amortization_curve") or _compute_amortized_curve(
                _to_float(bd.get("lifecycle_overhead_j")),
                _to_float(bd.get("marginal_inference_energy_j")),
            )
            env_l = ENVIRONMENT_LABELS_IT.get(str(p.get("environment_profile")), str(p.get("environment_profile")))
            res_j = _to_float(bd.get("conservation_residual_j"))
            res_str = f"{res_j:.1e}" if res_j is not None else "n/a"
            blocks.append(
                f"{_escape_latex(env_l)} & \\texttt{{{_escape_latex(p.get('model_name'))}}} & "
                f"{_fmt(_to_float(bd.get('cold_load_energy_j')), 3)} & "
                f"{_fmt(_to_float(bd.get('warm_up_energy_j')), 3)} & "
                f"{_fmt(_to_float(bd.get('prefill_energy_j')), 3)} & "
                f"{_fmt(_to_float(bd.get('decode_energy_j')), 3)} & "
                f"{_fmt(_to_float(bd.get('teardown_energy_j')), 3)} & "
                f"{_fmt(_to_float(bd.get('prefill_j_per_input_token')), 5)} & "
                f"{_fmt(_to_float(bd.get('decode_j_per_output_token')), 5)} & "
                f"{res_str} & {_fmt(_to_float(amort.get('1')), 3)} & {_fmt(_to_float(amort.get('100')), 3)} \\\\"
            )
        blocks.extend(["\\bottomrule", "\\end{tabular}%", "}", "\\end{table}", ""])

    return "\n".join(blocks)


def render_thesis_html(report: Mapping[str, Any]) -> str:
    """Render a self-contained HTML thesis report with strict HTML escaping."""
    esc = lambda v: html_lib.escape(str(v if v is not None else ""))

    summary_rows = []
    for s in report.get("partitioned_summaries") or []:
        ci = (
            f"{_fmt(s['accuracy_percent'], 1)}% [{_fmt(s.get('wilson_ci_low_pct'), 1)}, {_fmt(s.get('wilson_ci_high_pct'), 1)}]"
            if s.get("accuracy_percent") is not None
            else "n/a"
        )
        ecpc_html = esc(_fmt(s.get("ecpc_verifiable_j"), 3))
        if s.get("ecpc_verifiable_j") is not None and s.get("ecpc_instability_warning"):
            ecpc_html += f" <span style='color:#b45309;font-weight:600;font-size:0.72rem' title='{esc(s.get('ecpc_instability_warning'))}'>⚠ instabile</span>"
        summary_rows.append(
            "<tr>"
            f"<td>{esc(s.get('environment_label'))}</td>"
            f"<td><code>{esc(s.get('model_name'))}</code></td>"
            f"<td><code>{esc(s.get('baseline_protocol'))}</code></td>"
            f"<td class='num'>{esc(ci)}</td>"
            f"<td class='num'>{esc(_fmt(s.get('latency_mean_s'), 2))}</td>"
            f"<td class='num'>{esc(_fmt(s.get('gross_energy_mean_j'), 3))}</td>"
            f"<td class='num'>{esc(_fmt(s.get('net_or_modelled_energy_mean_j'), 3))}</td>"
            f"<td class='num'>{esc(_fmt(s.get('energy_per_token_mean_j'), 4))}</td>"
            f"<td class='num'>{ecpc_html}</td>"
            f"<td class='num'>{esc(_fmt(s.get('valid_rate_pct'), 1))}%</td>"
            "</tr>"
        )

    phase_rows = []
    for p in report.get("phase_profiles") or []:
        bd = p.get("phase_breakdown") or {}
        amort = p.get("amortization_curve") or _compute_amortized_curve(
            _to_float(bd.get("lifecycle_overhead_j")),
            _to_float(bd.get("marginal_inference_energy_j")),
        )
        env_l = ENVIRONMENT_LABELS_IT.get(str(p.get("environment_profile")), str(p.get("environment_profile")))
        res_j = _to_float(bd.get("conservation_residual_j"))
        res_str = f"{res_j:.2e}" if res_j is not None else "n/a"
        phase_rows.append(
            "<tr>"
            f"<td>{esc(env_l)}</td>"
            f"<td><code>{esc(p.get('model_name'))}</code></td>"
            f"<td class='num'>{esc(_fmt(_to_float(bd.get('cold_load_energy_j')), 3))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(bd.get('warm_up_energy_j')), 3))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(bd.get('prefill_energy_j')), 3))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(bd.get('decode_energy_j')), 3))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(bd.get('teardown_energy_j')), 3))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(bd.get('prefill_j_per_input_token')), 5))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(bd.get('decode_j_per_output_token')), 5))}</td>"
            f"<td class='num'>{esc(res_str)}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(amort.get('1')), 3))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(amort.get('10')), 3))}</td>"
            f"<td class='num'>{esc(_fmt(_to_float(amort.get('100')), 3))}</td>"
            "</tr>"
        )

    emi_rows = []
    for row in report.get("emi_vs_rapl_cross_validation") or []:
        emi_rows.append(
            "<tr>"
            f"<td><code>{esc(row['model_name'])}</code></td>"
            f"<td><code>{esc(row['baseline_protocol'])}</code></td>"
            f"<td class='num'>{esc(_fmt(row.get('emi_baseline_w'), 2))}</td>"
            f"<td class='num'>{esc(_fmt(row.get('rapl_baseline_w'), 2))}</td>"
            f"<td class='num'>{esc(_fmt(row.get('baseline_delta_pct'), 2, '%'))}</td>"
            f"<td class='num'>{esc(_fmt(row.get('emi_net_j'), 3))}</td>"
            f"<td class='num'>{esc(_fmt(row.get('rapl_net_j'), 3))}</td>"
            f"<td class='num'>{esc(_fmt(row.get('net_delta_pct'), 2, '%'))}</td>"
            "</tr>"
        )

    return f"""<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>CasualWatt — Report Sperimentale Multi-Ambiente</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; background: #ffffff; margin: 2rem auto; max-width: 1180px; padding: 0 1.5rem; line-height: 1.5; }}
  h1 {{ font-size: 1.75rem; margin-bottom: 0.25rem; }}
  h2 {{ font-size: 1.15rem; margin-top: 2rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.35rem; }}
  .meta {{ font-size: 0.85rem; color: #475569; margin-bottom: 1.5rem; }}
  table {{ width: 100%; border-collapse: collapse; margin-top: 0.75rem; font-size: 0.82rem; }}
  th, td {{ border: 1px solid #cbd5e1; padding: 0.45rem 0.6rem; text-align: left; }}
  th {{ background: #f8fafc; font-weight: 600; }}
  td.num, th.num {{ text-align: right; font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }}
  code {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8rem; }}
</style>
</head>
<body>
  <h1>CasualWatt — Report Sperimentale Multi-Ambiente</h1>
  <div class="meta">
    Generato (UTC): <code>{esc(report.get("generated_at_utc"))}</code> ·
    Repliche totali: <strong>{esc(report.get("total_runs", 0))}</strong> ·
    Segmenti 5-fasi salvati: <strong>{esc(report.get("total_phase_segments", 0))}</strong>
  </div>
  <div style="border:1px solid #cbd5e1;background:#f8fafc;border-radius:8px;padding:0.75rem 1rem;margin-bottom:1.25rem;font-size:0.84rem;color:#334155;">
    <strong>Nota metrologica sui sensori interni (EMI / RAPL / NVML):</strong> i contatori hardware integrati non dispongono di certificazione di fabbrica ISO/GUM <code>k=1</code>. Lo stato <strong>Stabile / Valido</strong> attesta la stabilità operativa della sessione (<code>CV ≤ 10%</code>, <code>Deriva ≤ 15%</code>, <code>E_inc ≥ 0</code>).
  </div>

  <h2>1. Riepilogo Energetico e Accuratezza (Partizionato per Dominio)</h2>
  <table>
    <thead>
      <tr>
        <th>Ambiente</th><th>Modello</th><th>Baseline</th>
        <th class="num">Acc. % (Wilson 95%)</th><th class="num">Lat. (s)</th>
        <th class="num">Gross (J)</th><th class="num">Net (J)</th>
        <th class="num">J/tok</th><th class="num">ECPC (J)</th><th class="num">Valid %</th>
      </tr>
    </thead>
    <tbody>{''.join(summary_rows) or '<tr><td colspan="10">Nessun dato disponibile</td></tr>'}</tbody>
  </table>

  <h2>2. Cross-Validazione Stesso Silicio (Windows 11 EMI vs Linux Live RAPL)</h2>
  <table>
    <thead>
      <tr>
        <th>Modello</th><th>Baseline</th>
        <th class="num">P_base EMI (W)</th><th class="num">P_base RAPL (W)</th><th class="num">Δ P_base</th>
        <th class="num">E_inc EMI (J)</th><th class="num">E_inc RAPL (J)</th><th class="num">Δ E_inc</th>
      </tr>
    </thead>
    <tbody>{''.join(emi_rows) or '<tr><td colspan="8">Caricare sia Windows 11 EMI sia Linux Live RAPL sullo stesso modello per abilitare il confronto.</td></tr>'}</tbody>
  </table>

  <h2>3. Decomposizione Energetica 5-Fasi e Ammortamento E_eff(N)</h2>
  <table>
    <thead>
      <tr>
        <th>Ambiente</th><th>Modello</th>
        <th class="num">Cold (J)</th><th class="num">Warm (J)</th><th class="num">Prefill (J)</th>
        <th class="num">Decode (J)</th><th class="num">Teardown (J)</th>
        <th class="num">Prefill J/tok</th><th class="num">Decode J/tok</th>
        <th class="num">Residuo (J)</th>
        <th class="num">E_eff(1)</th><th class="num">E_eff(10)</th><th class="num">E_eff(100)</th>
      </tr>
    </thead>
    <tbody>{''.join(phase_rows) or '<tr><td colspan="13">Nessun profilo 5-fasi registrato.</td></tr>'}</tbody>
  </table>
</body>
</html>
"""


def write_thesis_report_bundle(
    campaigns: Sequence[Mapping[str, Any]],
    output_dir: Path,
    stem: str = "thesis_report",
) -> dict[str, Path]:
    """Write merged JSON, lossless phases CSV, Markdown, LaTeX, and standalone HTML report."""
    output_dir.mkdir(parents=True, exist_ok=True)
    report = build_multi_env_thesis_report(campaigns)

    json_path = output_dir / f"{stem}_report.json"
    phases_csv_path = output_dir / f"{stem}_phases.csv"
    md_path = output_dir / f"{stem}_report.md"
    tex_path = output_dir / f"{stem}_tables.tex"
    html_path = output_dir / f"{stem}_report.html"

    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    phases_csv_path.write_text(export_phase_segments_csv(campaigns), encoding="utf-8")
    md_path.write_text(render_thesis_markdown(report), encoding="utf-8")
    tex_path.write_text(render_thesis_latex(report), encoding="utf-8")
    html_path.write_text(render_thesis_html(report), encoding="utf-8")

    return {
        "report_json": json_path,
        "phases_csv": phases_csv_path,
        "markdown": md_path,
        "latex": tex_path,
        "html": html_path,
    }
