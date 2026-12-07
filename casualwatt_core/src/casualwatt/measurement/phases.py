"""Per-phase LLM energy attribution, counter-checkpoint conservation, and per-phase quality gating.

Decomposes a measured session across the 5 physical lifecycle phases:
  - cold_load : disk/RAM -> VRAM weight deserialization and allocation
  - warm_up   : kernel compilation, KV-cache allocation, frequency ramp-up (excluded from marginal ECPC)
  - prefill   : compute-bound parallel prompt evaluation (J/input-token)
  - decode    : memory-bandwidth-bound autoregressive token generation (J/output-token)
  - teardown  : explicit model unload (keep_alive=0) + power-tail observation before baseline_post

Conservation invariant:
  Each phase boundary records a direct cumulative hardware counter snapshot C(t_k).
  Because segments telescope across [start_reading, cp_1, ..., cp_m, end_reading],
  sum(E_gross_k) == E_gross_total and sum(E_inc_k) == E_inc_total up to floating-point epsilon.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from enum import StrEnum
from math import hypot, isfinite
from typing import Any

from ..domain import (
    BaselineAnalysisEvidence,
    BaselineSnapshot,
    EnergyKind,
    EnergyQuantity,
    EnergyReading,
    QualityAssessment,
    RawQualityStatus,
    map_raw_status_to_ui_badge,
)
from ..protocol.gating import (
    IncrementalUncertaintyBudget,
    MetrologicalGateConfig,
    evaluate_quality_gate,
    propagate_dual_incremental_uncertainty,
    propagate_incremental_uncertainty_j,
)

__all__ = [
    "InferencePhase",
    "PhaseCheckpoint",
    "PhaseEnergySegment",
    "PhaseBreakdownSummary",
    "resolve_min_reliable_phase_duration_s",
    "normalize_phase_name",
    "aggregate_phase_breakdown",
]


class InferencePhase(StrEnum):
    """Canonical lifecycle phases for LLM energy measurement."""

    COLD_LOAD = "cold_load"
    WARM_UP = "warm_up"
    PREFILL = "prefill"
    DECODE = "decode"
    TEARDOWN = "teardown"
    UNATTRIBUTED_GAP = "unattributed_gap"


_PHASE_ALIASES: dict[str, InferencePhase] = {
    "cold_load": InferencePhase.COLD_LOAD,
    "cold-load": InferencePhase.COLD_LOAD,
    "coldload": InferencePhase.COLD_LOAD,
    "warm_up": InferencePhase.WARM_UP,
    "warm-up": InferencePhase.WARM_UP,
    "warmup": InferencePhase.WARM_UP,
    "prefill": InferencePhase.PREFILL,
    "prefilling": InferencePhase.PREFILL,
    "prompt_eval": InferencePhase.PREFILL,
    "decode": InferencePhase.DECODE,
    "decoding": InferencePhase.DECODE,
    "eval": InferencePhase.DECODE,
    "teardown": InferencePhase.TEARDOWN,
    "unload": InferencePhase.TEARDOWN,
    "cooldown": InferencePhase.TEARDOWN,
    "unattributed_gap": InferencePhase.UNATTRIBUTED_GAP,
}


def normalize_phase_name(raw: str | InferencePhase) -> InferencePhase:
    """Normalize user/UI phase strings into canonical InferencePhase enum values."""
    if isinstance(raw, InferencePhase):
        return raw
    key = str(raw).strip().lower().replace(" ", "_")
    if key in _PHASE_ALIASES:
        return _PHASE_ALIASES[key]
    raise ValueError(
        f"unsupported inference phase '{raw}'; expected one of "
        f"{sorted(p.value for p in InferencePhase if p is not InferencePhase.UNATTRIBUTED_GAP)}"
    )


def resolve_min_reliable_phase_duration_s(method: str | None, domain: str | None) -> float:
    """Return sensor-dependent minimum phase duration (seconds) for high-confidence attribution.

    - NVIDIA NVML / DCGM cumulative energy counters exhibit optimal accuracy at >= 1.0 s windows.
    - Host RAPL / Windows EMI / AMDGPU hwmon / ADL counters resolve reliably at >= 0.15 s windows.
    - Generic or external meters default conservatively to 0.20 s.
    """
    m = (method or "").lower()
    d = (domain or "").lower()
    if any(k in m or k in d for k in ("nvml", "dcgm", "gpu_nvml")):
        return 1.0
    if any(k in m or k in d for k in ("rapl", "emi", "amdgpu", "hwmon", "adl")):
        return 0.15
    return 0.20


@dataclass(frozen=True, slots=True)
class PhaseCheckpoint:
    """Cumulative hardware counter reading captured at a phase transition."""

    phase: InferencePhase
    event: str  # "start" | "end"
    reading: EnergyReading
    wall_time_utc: str | None = None
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        object.__setattr__(self, "phase", normalize_phase_name(self.phase))
        ev = str(self.event).strip().lower()
        if ev not in {"start", "end"}:
            raise ValueError("checkpoint event must be 'start' or 'end'")
        object.__setattr__(self, "event", ev)
        object.__setattr__(self, "metadata", dict(self.metadata))

    def as_dict(self) -> dict[str, Any]:
        return {
            "phase": self.phase.value,
            "event": self.event,
            "monotonic_s": self.reading.monotonic_s,
            "value_j": self.reading.value_j,
            "counter_id": self.reading.counter_id,
            "method": self.reading.method,
            "domain": self.reading.domain,
            "wall_time_utc": self.wall_time_utc or self.reading.wall_time_utc,
            "metadata": dict(self.metadata),
        }


@dataclass(frozen=True, slots=True)
class PhaseEnergySegment:
    """Metrologically gated energy measurement for one lifecycle phase segment."""

    phase: InferencePhase
    provenance: str  # "measured_counter_checkpoint" | "modelled_timing_split" | "not_applicable"
    start_monotonic_s: float
    end_monotonic_s: float
    duration_s: float
    average_power_w: float | None
    gross_energy_j: float | None
    baseline_energy_j: float | None
    incremental_energy_j: float | None
    share_of_total_gross_pct: float | None
    share_of_total_incremental_pct: float | None
    uncertainty_j: float | None
    uncertainty_budget: IncrementalUncertaintyBudget | None
    quality: QualityAssessment
    min_reliable_duration_s: float
    tokens: int | None = None
    joules_per_token: float | None = None
    gross_joules_per_token: float | None = None
    ollama_reported_duration_s: float | None = None
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "phase": self.phase.value,
            "provenance": self.provenance,
            "start_monotonic_s": self.start_monotonic_s,
            "end_monotonic_s": self.end_monotonic_s,
            "duration_s": round(self.duration_s, 6),
            "average_power_w": (round(self.average_power_w, 4) if self.average_power_w is not None else None),
            "gross_energy_j": (round(self.gross_energy_j, 6) if self.gross_energy_j is not None else None),
            "baseline_energy_j": (round(self.baseline_energy_j, 6) if self.baseline_energy_j is not None else None),
            "incremental_energy_j": (
                round(self.incremental_energy_j, 6) if self.incremental_energy_j is not None else None
            ),
            "share_of_total_gross_pct": (
                round(self.share_of_total_gross_pct, 2) if self.share_of_total_gross_pct is not None else None
            ),
            "share_of_total_incremental_pct": (
                round(self.share_of_total_incremental_pct, 2)
                if self.share_of_total_incremental_pct is not None
                else None
            ),
            "uncertainty_j": (round(self.uncertainty_j, 6) if self.uncertainty_j is not None else None),
            "uncertainty_budget": self.uncertainty_budget.as_dict() if self.uncertainty_budget else None,
            "quality": self.quality.as_dict(),
            "min_reliable_duration_s": self.min_reliable_duration_s,
            "tokens": self.tokens,
            "joules_per_token": (round(self.joules_per_token, 6) if self.joules_per_token is not None else None),
            "gross_joules_per_token": (
                round(self.gross_joules_per_token, 6) if self.gross_joules_per_token is not None else None
            ),
            "ollama_reported_duration_s": (
                round(self.ollama_reported_duration_s, 6) if self.ollama_reported_duration_s is not None else None
            ),
            "metadata": dict(self.metadata),
        }


@dataclass(frozen=True, slots=True)
class PhaseBreakdownSummary:
    """Complete per-phase energy decomposition with conservation audit and derived efficiency metrics."""

    segments: tuple[PhaseEnergySegment, ...]
    total_duration_s: float
    total_gross_energy_j: float
    total_baseline_energy_j: float | None
    total_incremental_energy_j: float | None
    conservation_verified: bool
    conservation_residual_j: float
    prefill_j_per_input_token: float | None
    decode_j_per_output_token: float | None
    cold_load_energy_j: float | None
    warm_up_energy_j: float | None
    prefill_energy_j: float | None
    decode_energy_j: float | None
    teardown_energy_j: float | None
    lifecycle_overhead_j: float | None
    marginal_inference_energy_j: float | None
    checkpoints: tuple[PhaseCheckpoint, ...] = ()

    def amortized_energy_per_request(self, n_requests: int) -> float | None:
        """Compute effective energy per request amortizing cold_load + teardown over N requests.

        warm_up is excluded from steady-state marginal inference energy.
        """
        if n_requests < 1 or self.marginal_inference_energy_j is None:
            return None
        overhead = self.lifecycle_overhead_j or 0.0
        return self.marginal_inference_energy_j + (overhead / float(n_requests))

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": "casualwatt.phase-breakdown/1",
            "segments": [seg.as_dict() for seg in self.segments],
            "total_duration_s": round(self.total_duration_s, 6),
            "total_gross_energy_j": round(self.total_gross_energy_j, 6),
            "total_baseline_energy_j": (
                round(self.total_baseline_energy_j, 6) if self.total_baseline_energy_j is not None else None
            ),
            "total_incremental_energy_j": (
                round(self.total_incremental_energy_j, 6) if self.total_incremental_energy_j is not None else None
            ),
            "conservation_verified": self.conservation_verified,
            "conservation_residual_j": round(self.conservation_residual_j, 12),
            "prefill_j_per_input_token": (
                round(self.prefill_j_per_input_token, 6) if self.prefill_j_per_input_token is not None else None
            ),
            "decode_j_per_output_token": (
                round(self.decode_j_per_output_token, 6) if self.decode_j_per_output_token is not None else None
            ),
            "cold_load_energy_j": (
                round(self.cold_load_energy_j, 6) if self.cold_load_energy_j is not None else None
            ),
            "warm_up_energy_j": (round(self.warm_up_energy_j, 6) if self.warm_up_energy_j is not None else None),
            "prefill_energy_j": (round(self.prefill_energy_j, 6) if self.prefill_energy_j is not None else None),
            "decode_energy_j": (round(self.decode_energy_j, 6) if self.decode_energy_j is not None else None),
            "teardown_energy_j": (round(self.teardown_energy_j, 6) if self.teardown_energy_j is not None else None),
            "lifecycle_overhead_j": (
                round(self.lifecycle_overhead_j, 6) if self.lifecycle_overhead_j is not None else None
            ),
            "marginal_inference_energy_j": (
                round(self.marginal_inference_energy_j, 6) if self.marginal_inference_energy_j is not None else None
            ),
            "checkpoints": [cp.as_dict() for cp in self.checkpoints],
        }


def _evaluate_phase_segment(
    *,
    phase: InferencePhase,
    r_start: EnergyReading,
    r_end: EnergyReading,
    baseline: BaselineSnapshot | None,
    baseline_analysis: BaselineAnalysisEvidence | None,
    total_gross_j: float,
    total_inc_j: float | None,
    gate_config: MetrologicalGateConfig,
    tokens: int | None,
    ollama_duration_s: float | None,
    metadata: Mapping[str, Any],
) -> PhaseEnergySegment:
    duration_s = r_end.monotonic_s - r_start.monotonic_s
    gross_j = r_end.value_j - r_start.value_j
    avg_power_w = (gross_j / duration_s) if duration_s > 0 else None

    identity_ok = (
        r_start.counter_id == r_end.counter_id
        and r_start.method == r_end.method
        and r_start.domain == r_end.domain
    )
    monotonic_ok = r_end.value_j >= r_start.value_j and r_end.monotonic_s > r_start.monotonic_s

    gross_u = (
        hypot(r_start.uncertainty_j, r_end.uncertainty_j)
        if r_start.uncertainty_j is not None and r_end.uncertainty_j is not None
        else None
    )

    baseline_j = (baseline.power_w * duration_s) if (baseline is not None and duration_s > 0) else None
    incremental_j = (gross_j - baseline_j) if baseline_j is not None else None

    inc_u = (
        propagate_incremental_uncertainty_j(
            gross_uncertainty_j=gross_u,
            baseline_uncertainty_w=baseline.uncertainty_w,
            duration_s=duration_s,
        )
        if baseline is not None and duration_s > 0
        else None
    )
    dual_budget = (
        propagate_dual_incremental_uncertainty(
            duration_s=duration_s,
            gross_standard_uncertainty_j=None,
            gross_qualified_for_gum=False,
            baseline_standard_uncertainty_w=baseline.standard_uncertainty_w,
            baseline_qualified_for_gum=baseline.standard_uncertainty_w is not None,
            gross_conservative_bound_j=None,
            baseline_conservative_bound_w=baseline.conservative_bound_w,
            gross_unqualified_uncertainty_j=gross_u,
            independence_assumed=True,
        )
        if baseline is not None and duration_s > 0
        else None
    )

    gross_semantics = "sensor_reported_unqualified" if gross_u is not None else "unavailable"
    gross_q = (
        EnergyQuantity(
            joules=gross_j,
            kind=EnergyKind.MEASURED,
            method=r_end.method,
            domain=r_end.domain,
            uncertainty_j=gross_u,
            uncertainty_semantics=gross_semantics,
            qualified_for_gum=False,
            partial_gross_uncertainty_j=gross_u,
        )
        if duration_s > 0 and monotonic_ok and identity_ok
        else None
    )
    if dual_budget is not None and dual_budget.standard_uncertainty_j is not None:
        inc_semantics = "gum_standard_k1"
    elif inc_u is not None:
        inc_semantics = "combined_unqualified_legacy_rss"
    elif gross_u is None and baseline is not None and baseline.uncertainty_w is not None:
        inc_semantics = "partial_baseline_only"
    elif gross_u is not None and (baseline is None or baseline.uncertainty_w is None):
        inc_semantics = "partial_gross_only"
    else:
        inc_semantics = "unavailable"
    inc_q = (
        EnergyQuantity(
            joules=incremental_j,
            kind=EnergyKind.DERIVED,
            method="gross_minus_session_baseline",
            domain=r_end.domain,
            uncertainty_j=inc_u,
            uncertainty_semantics=inc_semantics,
            coverage_factor_k=1.0 if (dual_budget is not None and dual_budget.standard_uncertainty_j is not None) else None,
            qualified_for_gum=bool(dual_budget is not None and dual_budget.standard_uncertainty_j is not None),
            standard_uncertainty_j=dual_budget.standard_uncertainty_j if dual_budget is not None else None,
            conservative_bound_j=dual_budget.conservative_bound_j if dual_budget is not None else None,
            partial_baseline_standard_uncertainty_j=(
                dual_budget.partial_baseline_standard_uncertainty_j if dual_budget is not None else None
            ),
            partial_baseline_conservative_bound_j=(
                dual_budget.partial_baseline_conservative_bound_j if dual_budget is not None else None
            ),
            partial_gross_uncertainty_j=(
                dual_budget.partial_gross_unqualified_uncertainty_j if dual_budget is not None else None
            ),
        )
        if incremental_j is not None and gross_q is not None
        else None
    )

    base_quality = evaluate_quality_gate(
        gross_energy=gross_q,
        incremental_energy=inc_q,
        baseline=baseline,
        baseline_analysis=baseline_analysis,
        duration_s=duration_s if duration_s > 0 else None,
        device_identity_verified=identity_ok,
        counter_continuity_verified=monotonic_ok,
        config=gate_config,
    )

    min_reliable_s = resolve_min_reliable_phase_duration_s(r_end.method, r_end.domain)
    extra_reasons: list[str] = list(base_quality.reasons)
    raw_status = base_quality.raw_status or RawQualityStatus.UNAVAILABLE

    # Per-phase sensor reliability window check (never masks or clamps short phases like prefill)
    if duration_s > 0 and duration_s < min_reliable_s and raw_status not in {
        RawQualityStatus.INVALID,
        RawQualityStatus.UNAVAILABLE,
    }:
        extra_reasons.append(
            f"phase_duration_below_sensor_reliability_window "
            f"({duration_s * 1000.0:.1f}ms < {min_reliable_s * 1000.0:.0f}ms for {r_end.method})"
        )
        if duration_s < min_reliable_s * 0.25:
            raw_status = RawQualityStatus.INCONCLUSIVE
        elif raw_status is RawQualityStatus.VALID:
            raw_status = RawQualityStatus.QUALIFIED

    # Cross-check streaming TTFT / decode timing against Ollama's server-reported duration when supplied
    if (
        ollama_duration_s is not None
        and isfinite(ollama_duration_s)
        and ollama_duration_s > 0.05
        and duration_s > 0.05
    ):
        rel_diff = abs(duration_s - ollama_duration_s) / max(duration_s, ollama_duration_s)
        abs_diff = abs(duration_s - ollama_duration_s)
        if rel_diff > 0.35 and abs_diff > 0.05:
            extra_reasons.append(
                f"ttft_ollama_timing_mismatch (measured={duration_s:.3f}s vs server={ollama_duration_s:.3f}s)"
            )
            if raw_status is RawQualityStatus.VALID:
                raw_status = RawQualityStatus.QUALIFIED

    final_quality = QualityAssessment(
        verdict=map_raw_status_to_ui_badge(raw_status),
        snr=base_quality.snr,
        drift_percent=base_quality.drift_percent,
        cv_percent=base_quality.cv_percent,
        reasons=tuple(dict.fromkeys(extra_reasons)),
        raw_status=raw_status,
    )

    share_gross = (gross_j / total_gross_j * 100.0) if total_gross_j > 0 else None
    share_inc = (
        (incremental_j / total_inc_j * 100.0)
        if (incremental_j is not None and total_inc_j is not None and abs(total_inc_j) > 1e-9)
        else None
    )

    j_per_tok = (
        (incremental_j / float(tokens))
        if (incremental_j is not None and tokens is not None and tokens > 0)
        else None
    )
    gross_j_per_tok = (
        (gross_j / float(tokens))
        if (tokens is not None and tokens > 0)
        else None
    )

    return PhaseEnergySegment(
        phase=phase,
        provenance="measured_counter_checkpoint",
        start_monotonic_s=r_start.monotonic_s,
        end_monotonic_s=r_end.monotonic_s,
        duration_s=duration_s,
        average_power_w=avg_power_w,
        gross_energy_j=gross_j,
        baseline_energy_j=baseline_j,
        incremental_energy_j=incremental_j,
        share_of_total_gross_pct=share_gross,
        share_of_total_incremental_pct=share_inc,
        uncertainty_j=inc_u,
        uncertainty_budget=dual_budget,
        quality=final_quality,
        min_reliable_duration_s=min_reliable_s,
        tokens=tokens,
        joules_per_token=j_per_tok,
        gross_joules_per_token=gross_j_per_tok,
        ollama_reported_duration_s=ollama_duration_s,
        metadata=dict(metadata),
    )


def aggregate_phase_breakdown(
    *,
    start_reading: EnergyReading,
    end_reading: EnergyReading,
    checkpoints: Sequence[PhaseCheckpoint],
    baseline: BaselineSnapshot | None,
    baseline_analysis: BaselineAnalysisEvidence | None = None,
    gate_config: MetrologicalGateConfig | None = None,
    token_counts: Mapping[str, int] | None = None,
    ollama_durations_s: Mapping[str, float] | None = None,
) -> PhaseBreakdownSummary:
    """Partition [start_reading, end_reading] into telescoping per-phase energy segments.

    Supports both explicit start/end checkpoint pairs and implicit contiguous transitions
    (e.g. marking `decode:start` immediately closes an open `prefill` segment at the exact
    same cumulative counter reading so zero energy is lost or double-counted).
    """
    cfg = gate_config or MetrologicalGateConfig()
    tokens_map = {str(k).lower(): int(v) for k, v in (token_counts or {}).items() if v is not None}
    ollama_map = {
        str(k).lower(): float(v)
        for k, v in (ollama_durations_s or {}).items()
        if v is not None and isfinite(float(v))
    }

    total_duration_s = max(0.0, end_reading.monotonic_s - start_reading.monotonic_s)
    total_gross_j = end_reading.value_j - start_reading.value_j
    total_baseline_j = (baseline.power_w * total_duration_s) if baseline is not None else None
    total_inc_j = (total_gross_j - total_baseline_j) if total_baseline_j is not None else None

    ordered = sorted(checkpoints, key=lambda c: c.reading.monotonic_s)

    raw_spans: list[tuple[InferencePhase, EnergyReading, EnergyReading, dict[str, Any]]] = []
    cursor_reading = start_reading
    active_phase: InferencePhase | None = None
    active_meta: dict[str, Any] = {}

    for cp in ordered:
        cp_reading = cp.reading
        # Clamp strictly within [start_reading, end_reading] timeline
        if cp_reading.monotonic_s < cursor_reading.monotonic_s:
            continue
        if cp_reading.monotonic_s > end_reading.monotonic_s:
            continue

        if cp.event == "start":
            if cp_reading.monotonic_s > cursor_reading.monotonic_s:
                span_phase = active_phase if active_phase is not None else InferencePhase.UNATTRIBUTED_GAP
                raw_spans.append((span_phase, cursor_reading, cp_reading, dict(active_meta)))
            cursor_reading = cp_reading
            active_phase = cp.phase
            active_meta = dict(cp.metadata)
        else:  # event == "end"
            if cp_reading.monotonic_s > cursor_reading.monotonic_s:
                span_phase = active_phase if active_phase is not None else cp.phase
                merged_meta = {**active_meta, **dict(cp.metadata)}
                raw_spans.append((span_phase, cursor_reading, cp_reading, merged_meta))
            cursor_reading = cp_reading
            active_phase = None
            active_meta = {}

    if end_reading.monotonic_s > cursor_reading.monotonic_s:
        tail_phase = active_phase if active_phase is not None else InferencePhase.UNATTRIBUTED_GAP
        raw_spans.append((tail_phase, cursor_reading, end_reading, dict(active_meta)))

    segments: list[PhaseEnergySegment] = []
    for phase, r_start, r_end, meta in raw_spans:
        phase_tokens: int | None = None
        ollama_dur: float | None = None
        if phase is InferencePhase.PREFILL:
            phase_tokens = tokens_map.get("prompt_tokens") or tokens_map.get("prefill")
            ollama_dur = ollama_map.get("prefill") or ollama_map.get("prompt_eval_duration_s")
        elif phase is InferencePhase.DECODE:
            phase_tokens = tokens_map.get("completion_tokens") or tokens_map.get("decode")
            ollama_dur = ollama_map.get("decode") or ollama_map.get("eval_duration_s")
        elif phase is InferencePhase.COLD_LOAD:
            ollama_dur = ollama_map.get("cold_load") or ollama_map.get("load_duration_s")

        if phase_tokens is None and "tokens" in meta and isinstance(meta["tokens"], (int, float)):
            phase_tokens = int(meta["tokens"])
        if ollama_dur is None and "ollama_duration_s" in meta and isinstance(meta["ollama_duration_s"], (int, float)):
            ollama_dur = float(meta["ollama_duration_s"])

        segments.append(
            _evaluate_phase_segment(
                phase=phase,
                r_start=r_start,
                r_end=r_end,
                baseline=baseline,
                baseline_analysis=baseline_analysis,
                total_gross_j=total_gross_j,
                total_inc_j=total_inc_j,
                gate_config=cfg,
                tokens=phase_tokens,
                ollama_duration_s=ollama_dur,
                metadata=meta,
            )
        )

    sum_gross = sum(s.gross_energy_j for s in segments if s.gross_energy_j is not None)
    residual = abs(sum_gross - total_gross_j)
    physically_valid_segments = (
        bool(segments)
        and total_gross_j >= 0.0
        and all(
            s.gross_energy_j is not None
            and isfinite(s.gross_energy_j)
            and s.gross_energy_j >= 0.0
            and s.duration_s >= 0.0
            and s.quality.raw_status is not RawQualityStatus.INVALID
            for s in segments
        )
    )
    conservation_ok = residual <= 1e-6 and physically_valid_segments

    eligible_statuses = {RawQualityStatus.VALID, RawQualityStatus.QUALIFIED}

    def _phase_energy(target: InferencePhase) -> float | None:
        matched = [s for s in segments if s.phase is target]
        if not matched:
            return None
        # Fail-closed: never aggregate INCONCLUSIVE, INVALID, or UNAVAILABLE segments into phase totals
        if not all(s.quality.raw_status in eligible_statuses for s in matched):
            return None
        # Prefer incremental energy when available, else gross energy
        if all(s.incremental_energy_j is not None for s in matched):
            return sum(float(s.incremental_energy_j) for s in matched)
        if all(s.gross_energy_j is not None for s in matched):
            return sum(float(s.gross_energy_j) for s in matched)
        return None

    cold_e = _phase_energy(InferencePhase.COLD_LOAD)
    warm_e = _phase_energy(InferencePhase.WARM_UP)
    prefill_e = _phase_energy(InferencePhase.PREFILL)
    decode_e = _phase_energy(InferencePhase.DECODE)
    teardown_e = _phase_energy(InferencePhase.TEARDOWN)

    def _phase_j_per_token(target: InferencePhase) -> float | None:
        matched = [
            s
            for s in segments
            if s.phase is target
            and s.quality.raw_status in eligible_statuses
            and s.incremental_energy_j is not None
            and s.tokens is not None
            and s.tokens > 0
        ]
        if not matched:
            return None
        total_tok = sum(int(s.tokens) for s in matched if s.tokens is not None)
        if total_tok <= 0:
            return None
        return sum(float(s.incremental_energy_j) for s in matched if s.incremental_energy_j is not None) / float(total_tok)

    prefill_j_tok = _phase_j_per_token(InferencePhase.PREFILL)
    decode_j_tok = _phase_j_per_token(InferencePhase.DECODE)

    overhead_parts = [v for v in (cold_e, teardown_e) if v is not None]
    lifecycle_overhead_j = sum(overhead_parts) if overhead_parts else None

    marginal_parts = [v for v in (prefill_e, decode_e) if v is not None]
    marginal_inference_j = sum(marginal_parts) if marginal_parts else None

    return PhaseBreakdownSummary(
        segments=tuple(segments),
        total_duration_s=total_duration_s,
        total_gross_energy_j=total_gross_j,
        total_baseline_energy_j=total_baseline_j,
        total_incremental_energy_j=total_inc_j,
        conservation_verified=conservation_ok,
        conservation_residual_j=residual,
        prefill_j_per_input_token=prefill_j_tok,
        decode_j_per_output_token=decode_j_tok,
        cold_load_energy_j=cold_e,
        warm_up_energy_j=warm_e,
        prefill_energy_j=prefill_e,
        decode_energy_j=decode_e,
        teardown_energy_j=teardown_e,
        lifecycle_overhead_j=lifecycle_overhead_j,
        marginal_inference_energy_j=marginal_inference_j,
        checkpoints=tuple(ordered),
    )
