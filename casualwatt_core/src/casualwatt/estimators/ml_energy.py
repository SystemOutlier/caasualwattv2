"""Independent clean-room implementation of ML.ENERGY Benchmark accounting & optimization.

Primary publication:
    Chung et al. (2025), "The ML.ENERGY Benchmark: Toward Automated Inference
    Energy Measurement and Optimization", arXiv:2505.06371v2.

Design separation:
    1. Pure service-aware energy accounting equations:
       - Eq. (1): Batched workload attribution  Energy_request = Energy_batch / B
       - Eq. (2): Iteration-level batching steady-state LLM accounting
       - Sec. 3.4: Steady-state avg power, throughput/W, operational cost & CO2e
    2. Sec. 3.3 Application-aware 2D Time-Energy Pareto frontier & latency-SLA
       configuration recommender (TPOT for streaming chat vs completion time for
       batch/coding/diffusion).
    3. CasualWatt ``EnergyQuantity`` integration preserving domain and attribution
       provenance (zero copied source code, zero redistributed datasets).
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import math
from typing import Iterable, Mapping, Sequence

from ..domain import EnergyKind, EnergyQuantity, finite
from .provenance import ML_ENERGY_METHOD_RECORD, ScientificMethodRecord

__all__ = [
    "ConcurrencySample",
    "LatencyMetricKind",
    "MlEnergyConfigPoint",
    "MlEnergyParetoRecommendation",
    "RequestTokenRecord",
    "SteadyStateAccountingResult",
    "SteadyStateWindow",
    "TokenEmissionEvent",
    "build_time_energy_pareto_frontier",
    "compute_steady_state_llm_accounting",
    "detect_steady_state_window",
    "estimate_batch_diffusion_request_energy_j",
    "recommend_energy_optimal_config",
]


class LatencyMetricKind(StrEnum):
    """Task-aware latency semantics from ML.ENERGY Sec. 3.3."""

    TPOT_STREAMING_S = "tpot_streaming_s"
    COMPLETION_TIME_S = "completion_time_s"


_STREAMING_TASKS = frozenset({"streaming_chat", "interactive_text", "vlm_chat", "chat"})
_COMPLETION_TASKS = frozenset(
    {"coding", "batch_coding", "diffusion_image", "diffusion_video", "offline_batch", "batch"}
)


def estimate_batch_diffusion_request_energy_j(
    batch_energy_j: float, batch_size: int
) -> float:
    """ML.ENERGY Eq. (1): Energy_request = Energy_batch / B."""
    e = finite(batch_energy_j, "batch_energy_j")
    if e < 0.0:
        raise ValueError("batch_energy_j must be non-negative")
    if batch_size <= 0:
        raise ValueError("batch_size must be a positive integer")
    return e / float(batch_size)


@dataclass(frozen=True, slots=True)
class ConcurrencySample:
    """Timestamped active batch occupancy observed on the inference server."""

    timestamp_s: float
    active_batch_size: int

    def __post_init__(self) -> None:
        t = finite(self.timestamp_s, "timestamp_s")
        if self.active_batch_size < 0:
            raise ValueError("active_batch_size must be non-negative")
        object.__setattr__(self, "timestamp_s", t)


@dataclass(frozen=True, slots=True)
class TokenEmissionEvent:
    """Output token generation event emitted by the continuous-batching scheduler."""

    timestamp_s: float
    request_id: str
    tokens_emitted: int = 1

    def __post_init__(self) -> None:
        t = finite(self.timestamp_s, "timestamp_s")
        if not self.request_id.strip():
            raise ValueError("request_id is required")
        if self.tokens_emitted <= 0:
            raise ValueError("tokens_emitted must be positive")
        object.__setattr__(self, "timestamp_s", t)


@dataclass(frozen=True, slots=True)
class RequestTokenRecord:
    """Per-request output token count used for Eq. (2) steady-state attribution."""

    request_id: str
    output_tokens: int
    prompt_tokens: int = 0

    def __post_init__(self) -> None:
        if not self.request_id.strip():
            raise ValueError("request_id is required")
        if self.output_tokens <= 0 or self.prompt_tokens < 0:
            raise ValueError("output_tokens must be > 0 and prompt_tokens >= 0")


@dataclass(frozen=True, slots=True)
class SteadyStateWindow:
    """Batch-saturated steady-state interval excluding ramp-up and ramp-down."""

    start_s: float
    end_s: float
    configured_max_batch_size: int
    saturation_threshold: int

    @property
    def duration_s(self) -> float:
        return self.end_s - self.start_s


def detect_steady_state_window(
    concurrency_samples: Sequence[ConcurrencySample],
    configured_max_batch_size: int,
    *,
    min_saturation_ratio: float = 1.0,
) -> SteadyStateWindow | None:
    """Identify the longest contiguous saturated batch window [t_ss_start, t_ss_end].

    Excludes initial queue ramp-up and final ramp-down (ML.ENERGY Sec. 3.2).
    Returns None (fail-closed) when saturation is never sustained across a
    strictly positive time interval.
    """
    if configured_max_batch_size <= 0:
        raise ValueError("configured_max_batch_size must be positive")
    ratio = finite(min_saturation_ratio, "min_saturation_ratio")
    if not 0.0 < ratio <= 1.0:
        raise ValueError("min_saturation_ratio must be in (0, 1]")
    if len(concurrency_samples) < 2:
        return None

    ordered = sorted(concurrency_samples, key=lambda s: s.timestamp_s)
    threshold = math.ceil(ratio * configured_max_batch_size)

    best_start: float | None = None
    best_end: float | None = None
    best_dur = 0.0

    cur_start: float | None = None
    for idx, sample in enumerate(ordered):
        is_sat = sample.active_batch_size >= threshold
        if is_sat:
            if cur_start is None:
                cur_start = sample.timestamp_s
            if idx == len(ordered) - 1:
                dur = sample.timestamp_s - cur_start
                if dur > best_dur:
                    best_dur = dur
                    best_start = cur_start
                    best_end = sample.timestamp_s
        else:
            if cur_start is not None:
                prev_t = ordered[idx - 1].timestamp_s
                dur = prev_t - cur_start
                if dur > best_dur:
                    best_dur = dur
                    best_start = cur_start
                    best_end = prev_t
                cur_start = None

    if best_start is None or best_end is None or best_dur <= 0.0:
        return None
    return SteadyStateWindow(
        start_s=best_start,
        end_s=best_end,
        configured_max_batch_size=configured_max_batch_size,
        saturation_threshold=threshold,
    )


def _integrate_window_power(
    power_samples: Iterable[tuple[float, float]], start_s: float, end_s: float
) -> float | None:
    ordered = sorted((finite(t, "timestamp_s"), finite(p, "power_w")) for t, p in power_samples)
    if len(ordered) < 2:
        return None
    if any(p < 0.0 for _, p in ordered):
        raise ValueError("Power samples must be non-negative")
    if start_s < ordered[0][0] or end_s > ordered[-1][0] or end_s <= start_s:
        return None

    def interp(t0: float, p0: float, t1: float, p1: float, t: float) -> float:
        return p0 if t1 == t0 else p0 + ((t - t0) / (t1 - t0)) * (p1 - p0)

    pts: list[tuple[float, float]] = []
    for (t0, p0), (t1, p1) in zip(ordered, ordered[1:]):
        if t1 < start_s:
            continue
        if t0 > end_s:
            break
        if t0 <= start_s <= t1 and not pts:
            pts.append((start_s, interp(t0, p0, t1, p1, start_s)))
        if start_s < t1 < end_s:
            pts.append((t1, p1))
        if t0 <= end_s <= t1:
            pts.append((end_s, interp(t0, p0, t1, p1, end_s)))
            break
    if len(pts) < 2:
        return None
    return sum(0.5 * (p0 + p1) * (t1 - t0) for (t0, p0), (t1, p1) in zip(pts, pts[1:]))


@dataclass(frozen=True, slots=True)
class SteadyStateAccountingResult:
    """Results of ML.ENERGY Eq. (2) steady-state LLM energy attribution."""

    window: SteadyStateWindow
    energy_steady_j: float
    tokens_steady: int
    energy_per_output_token_steady_j: float
    mean_request_energy_j: float
    per_request_energy_j: Mapping[str, float]
    avg_steady_power_w: float
    token_throughput_tok_s: float
    token_throughput_per_watt: float | None
    electricity_cost: float | None
    operational_co2e_g: float | None
    energy_domain: str
    method_record: ScientificMethodRecord = ML_ENERGY_METHOD_RECORD

    def to_mean_request_energy_quantity(self) -> EnergyQuantity:
        return EnergyQuantity(
            joules=self.mean_request_energy_j,
            kind=EnergyKind.ATTRIBUTED,
            method="ml-energy-steady-state-eq2",
            domain=self.energy_domain,
            uncertainty_j=None,
            inputs=("power_samples", "concurrency_samples", "token_events", "request_output_tokens"),
            notes=(
                "attributed per-request steady-state energy per arXiv:2505.06371v2 Eq. (2)",
                f"steady_window=[{self.window.start_s:.4f}, {self.window.end_s:.4f}]",
                f"tokens_steady={self.tokens_steady}",
                f"energy_per_output_token_steady_j={self.energy_per_output_token_steady_j}",
                f"avg_steady_power_w={self.avg_steady_power_w}",
            ),
        )


def compute_steady_state_llm_accounting(
    power_samples: Iterable[tuple[float, float]],
    window: SteadyStateWindow,
    token_events: Iterable[TokenEmissionEvent],
    requests: Sequence[RequestTokenRecord],
    *,
    energy_domain: str = "accelerator_gpu",
    electricity_price_per_kwh: float | None = None,
    carbon_intensity_g_per_kwh: float | None = None,
) -> SteadyStateAccountingResult | None:
    """Compute ML.ENERGY Eq. (2) steady-state attribution and Sec. 3.4 derived metrics.

    Returns None (fail-closed) when power coverage is missing, no steady tokens
    were emitted, or ``requests`` is empty.
    """
    if not requests or not energy_domain.strip():
        return None
    e_steady = _integrate_window_power(power_samples, window.start_s, window.end_s)
    if e_steady is None:
        return None
    tokens_steady = sum(
        ev.tokens_emitted
        for ev in token_events
        if window.start_s <= ev.timestamp_s <= window.end_s
    )
    if tokens_steady <= 0:
        return None

    e_per_tok = e_steady / float(tokens_steady)
    mean_out_tokens = sum(r.output_tokens for r in requests) / float(len(requests))
    mean_req_e = e_per_tok * mean_out_tokens
    per_req = {r.request_id: e_per_tok * float(r.output_tokens) for r in requests}

    dt = window.duration_s
    avg_power = e_steady / dt
    tok_s = float(tokens_steady) / dt
    tok_per_w = (tok_s / avg_power) if avg_power > 0.0 else None

    mean_req_kwh = mean_req_e / 3_600_000.0
    cost = (
        mean_req_kwh * finite(electricity_price_per_kwh, "electricity_price_per_kwh")
        if electricity_price_per_kwh is not None
        else None
    )
    co2e = (
        mean_req_kwh * finite(carbon_intensity_g_per_kwh, "carbon_intensity_g_per_kwh")
        if carbon_intensity_g_per_kwh is not None
        else None
    )

    return SteadyStateAccountingResult(
        window=window,
        energy_steady_j=e_steady,
        tokens_steady=tokens_steady,
        energy_per_output_token_steady_j=e_per_tok,
        mean_request_energy_j=mean_req_e,
        per_request_energy_j=per_req,
        avg_steady_power_w=avg_power,
        token_throughput_tok_s=tok_s,
        token_throughput_per_watt=tok_per_w,
        electricity_cost=cost,
        operational_co2e_g=co2e,
        energy_domain=energy_domain,
    )


@dataclass(frozen=True, slots=True)
class MlEnergyConfigPoint:
    """Single swept deployment configuration in Time-Energy optimization space (Sec. 3.3)."""

    config_id: str
    model_id: str
    task_type: str
    energy_domain: str
    energy_per_request_j: float
    completion_time_s: float
    tpot_s: float | None = None
    max_batch_size: int = 1
    tp: int = 1
    pp: int = 1
    gpu_power_limit_w: float | None = None

    def __post_init__(self) -> None:
        for attr in ("config_id", "model_id", "task_type", "energy_domain"):
            if not getattr(self, attr).strip():
                raise ValueError(f"{attr} is required")
        e = finite(self.energy_per_request_j, "energy_per_request_j")
        comp = finite(self.completion_time_s, "completion_time_s")
        if e < 0.0 or comp <= 0.0:
            raise ValueError("energy_per_request_j must be >= 0 and completion_time_s > 0")
        object.__setattr__(self, "energy_per_request_j", e)
        object.__setattr__(self, "completion_time_s", comp)
        if self.tpot_s is not None:
            tpot = finite(self.tpot_s, "tpot_s")
            if tpot <= 0.0:
                raise ValueError("tpot_s must be > 0 when provided")
            object.__setattr__(self, "tpot_s", tpot)
        if self.max_batch_size <= 0 or self.tp <= 0 or self.pp <= 0:
            raise ValueError("max_batch_size, tp, and pp must be positive")


@dataclass(frozen=True, slots=True)
class MlEnergyParetoRecommendation:
    """Time-energy Pareto frontier and SLA-constrained recommendation (Sec. 3.3)."""

    sla_metric: LatencyMetricKind
    target_latency_s: float | None
    recommended: MlEnergyConfigPoint | None
    pareto_frontier: tuple[MlEnergyConfigPoint, ...]


def _resolve_latency_metric(
    task_type: str, sla_metric: LatencyMetricKind | str
) -> LatencyMetricKind:
    if isinstance(sla_metric, LatencyMetricKind):
        return sla_metric
    if sla_metric != "auto":
        return LatencyMetricKind(sla_metric)
    norm = task_type.strip().lower()
    if norm in _STREAMING_TASKS:
        return LatencyMetricKind.TPOT_STREAMING_S
    if norm in _COMPLETION_TASKS:
        return LatencyMetricKind.COMPLETION_TIME_S
    raise ValueError(
        f"Cannot auto-infer SLA latency metric for task_type={task_type!r}; pass explicit LatencyMetricKind"
    )


def _point_latency(pt: MlEnergyConfigPoint, metric: LatencyMetricKind) -> float:
    if metric is LatencyMetricKind.TPOT_STREAMING_S:
        if pt.tpot_s is None:
            raise ValueError(f"Config {pt.config_id!r} missing tpot_s required for streaming SLA")
        return pt.tpot_s
    return pt.completion_time_s


def build_time_energy_pareto_frontier(
    points: Sequence[MlEnergyConfigPoint],
    *,
    sla_metric: LatencyMetricKind | str = "auto",
) -> tuple[LatencyMetricKind, tuple[MlEnergyConfigPoint, ...]]:
    """Construct 2D non-dominated Time-Energy Pareto frontier (ML.ENERGY Sec. 3.3)."""
    if not points:
        raise ValueError("At least one configuration point is required")
    if len({p.config_id for p in points}) != len(points):
        raise ValueError("config_id values must be unique")
    contexts = {(p.model_id, p.task_type, p.energy_domain) for p in points}
    if len(contexts) != 1:
        raise ValueError(
            "Pareto frontier requires homogeneous (model_id, task_type, energy_domain)"
        )
    resolved_metric = _resolve_latency_metric(points[0].task_type, sla_metric)

    def dominates(a: MlEnergyConfigPoint, b: MlEnergyConfigPoint) -> bool:
        la = _point_latency(a, resolved_metric)
        lb = _point_latency(b, resolved_metric)
        no_worse = a.energy_per_request_j <= b.energy_per_request_j and la <= lb
        strictly_better = a.energy_per_request_j < b.energy_per_request_j or la < lb
        return no_worse and strictly_better

    frontier = tuple(
        sorted(
            (
                pt
                for pt in points
                if not any(dominates(other, pt) for other in points if other != pt)
            ),
            key=lambda p: (_point_latency(p, resolved_metric), p.energy_per_request_j, p.config_id),
        )
    )
    return resolved_metric, frontier


def recommend_energy_optimal_config(
    points: Sequence[MlEnergyConfigPoint],
    *,
    target_latency_s: float,
    sla_metric: LatencyMetricKind | str = "auto",
) -> MlEnergyParetoRecommendation:
    """Return min-energy Pareto configuration satisfying latency <= target_latency_s."""
    target = finite(target_latency_s, "target_latency_s")
    if target <= 0.0:
        raise ValueError("target_latency_s must be strictly positive")
    resolved_metric, frontier = build_time_energy_pareto_frontier(points, sla_metric=sla_metric)
    feasible = [pt for pt in frontier if _point_latency(pt, resolved_metric) <= target]
    best = (
        min(
            feasible,
            key=lambda pt: (pt.energy_per_request_j, _point_latency(pt, resolved_metric), pt.config_id),
        )
        if feasible
        else None
    )
    return MlEnergyParetoRecommendation(
        sla_metric=resolved_metric,
        target_latency_s=target,
        recommended=best,
        pareto_frontier=frontier,
    )
