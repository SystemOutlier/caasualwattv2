"""Independent clean-room implementation of TokenPowerBench energy accounting.

Primary publication:
    Niu et al. (2025 / AAAI '26), "TokenPowerBench: Benchmarking the Power
    Consumption of LLM Inference", arXiv:2512.03024v1.

IP & License Hygiene:
    The companion GitHub repository ``chenxuniu/TokenPowerBench`` does not carry
    a verifiable open-source license (``license=None``). Accordingly, zero source
    code or dataset files from that repository were inspected, copied, or
    redistributed. Every function below is an original implementation derived
    strictly from the published mathematical specification in Sections 3-4 of
    arXiv:2512.03024v1:
      - Eq. (1): Temporal decomposition  E_total = E_Prefill + E_Decode
      - Eq. (2): Spatial decomposition   E_total = E_GPU + E_CPU + E_DRAM + E_Others
      - Multi-level measurement boundaries (Accelerator / Node / Facility)
      - Phase-aligned trapezoidal integration, EDP, and multi-GPU power imbalance
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import math
import statistics
from typing import Iterable, Mapping, Sequence

from ..domain import EnergyKind, EnergyQuantity, finite
from .provenance import TOKENPOWERBENCH_METHOD_RECORD, ScientificMethodRecord

__all__ = [
    "BenchmarkScenarioRun",
    "DevicePowerImbalance",
    "InferencePhaseWindow",
    "PowerTraceSample",
    "SpatialEnergyBreakdown",
    "TelemetryLevel",
    "TokenPowerBenchReport",
    "align_phase_power_trace",
    "compute_device_power_imbalance",
    "summarize_sensitivity_sweep",
]


class TelemetryLevel(StrEnum):
    """Three-level instrumentation hierarchy (TokenPowerBench Conclusion / Sec. 3)."""

    LEVEL1_ACCELERATOR = "level1_accelerator"  # NVML / DCGM GPU-only telemetry
    LEVEL2_NODE = "level2_node"  # CPU/DRAM RAPL + full-node IPMI
    LEVEL3_FACILITY = "level3_facility"  # Rack PDU wall-plug telemetry


@dataclass(frozen=True, slots=True)
class PowerTraceSample:
    """Timestamped instantaneous power sample [s, W]."""

    timestamp_s: float
    power_w: float
    device_id: str = "gpu:0"

    def __post_init__(self) -> None:
        t = finite(self.timestamp_s, "timestamp_s")
        p = finite(self.power_w, "power_w")
        if p < 0.0:
            raise ValueError("power_w must be non-negative")
        if not self.device_id.strip():
            raise ValueError("device_id is required")
        object.__setattr__(self, "timestamp_s", t)
        object.__setattr__(self, "power_w", p)


@dataclass(frozen=True, slots=True)
class InferencePhaseWindow:
    """Phase timestamps for a single isolated LLM inference execution."""

    prefill_start_s: float
    first_token_s: float
    decode_end_s: float
    prompt_tokens: int
    output_tokens: int

    def __post_init__(self) -> None:
        t0 = finite(self.prefill_start_s, "prefill_start_s")
        t1 = finite(self.first_token_s, "first_token_s")
        t2 = finite(self.decode_end_s, "decode_end_s")
        if not (t0 <= t1 <= t2):
            raise ValueError("Timestamps must satisfy prefill_start_s <= first_token_s <= decode_end_s")
        if t2 == t0:
            raise ValueError("Total inference duration must be strictly positive")
        if self.prompt_tokens < 0 or self.output_tokens <= 0:
            raise ValueError("prompt_tokens must be >= 0 and output_tokens must be > 0")
        object.__setattr__(self, "prefill_start_s", t0)
        object.__setattr__(self, "first_token_s", t1)
        object.__setattr__(self, "decode_end_s", t2)

    @property
    def ttft_s(self) -> float:
        return self.first_token_s - self.prefill_start_s

    @property
    def decode_duration_s(self) -> float:
        return self.decode_end_s - self.first_token_s

    @property
    def total_duration_s(self) -> float:
        return self.decode_end_s - self.prefill_start_s


@dataclass(frozen=True, slots=True)
class SpatialEnergyBreakdown:
    """TokenPowerBench Eq. (2): E_total = E_GPU + E_CPU + E_DRAM + E_Others."""

    gpu_j: float
    cpu_j: float | None = None
    dram_j: float | None = None
    node_wall_j: float | None = None
    facility_pdu_j: float | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "gpu_j", self._non_negative(self.gpu_j, "gpu_j"))
        for attr in ("cpu_j", "dram_j", "node_wall_j", "facility_pdu_j"):
            val = getattr(self, attr)
            if val is not None:
                object.__setattr__(self, attr, self._non_negative(val, attr))

        component_sum = self.gpu_j + (self.cpu_j or 0.0) + (self.dram_j or 0.0)
        if self.node_wall_j is not None and self.node_wall_j + 1e-6 < component_sum:
            raise ValueError(
                "node_wall_j cannot be smaller than the sum of measured GPU+CPU+DRAM components"
            )
        if (
            self.facility_pdu_j is not None
            and self.node_wall_j is not None
            and self.facility_pdu_j + 1e-6 < self.node_wall_j
        ):
            raise ValueError("facility_pdu_j cannot be smaller than node_wall_j")

    @staticmethod
    def _non_negative(val: float, name: str) -> float:
        v = finite(val, name)
        if v < 0.0:
            raise ValueError(f"{name} must be non-negative")
        return v

    @property
    def level(self) -> TelemetryLevel:
        if self.facility_pdu_j is not None:
            return TelemetryLevel.LEVEL3_FACILITY
        if self.node_wall_j is not None or self.cpu_j is not None or self.dram_j is not None:
            return TelemetryLevel.LEVEL2_NODE
        return TelemetryLevel.LEVEL1_ACCELERATOR

    @property
    def others_j(self) -> float | None:
        """Residual node power (NIC, fans, PSU losses, VRM) per Eq. (2)."""
        if self.node_wall_j is None:
            return None
        component_sum = self.gpu_j + (self.cpu_j or 0.0) + (self.dram_j or 0.0)
        diff = self.node_wall_j - component_sum
        return 0.0 if -1e-6 <= diff < 0.0 else diff

    @property
    def reference_total_j(self) -> float:
        if self.facility_pdu_j is not None:
            return self.facility_pdu_j
        if self.node_wall_j is not None:
            return self.node_wall_j
        return self.gpu_j + (self.cpu_j or 0.0) + (self.dram_j or 0.0)

    def component_shares(self) -> dict[str, float]:
        """Return fractional shares over the non-overlapping spatial denominator."""
        denom = self.node_wall_j if self.node_wall_j is not None else (
            self.gpu_j + (self.cpu_j or 0.0) + (self.dram_j or 0.0)
        )
        if denom <= 0.0:
            return {}
        shares: dict[str, float] = {"gpu": self.gpu_j / denom}
        if self.cpu_j is not None:
            shares["cpu"] = self.cpu_j / denom
        if self.dram_j is not None:
            shares["dram"] = self.dram_j / denom
        if self.others_j is not None:
            shares["others"] = self.others_j / denom
        return shares

    def to_measured_components(
        self,
        *,
        kind: EnergyKind = EnergyKind.MEASURED,
        method_prefix: str = "tokenpowerbench",
    ) -> tuple[EnergyQuantity, ...]:
        """Emit directly instrumented GPU/CPU/DRAM ``EnergyQuantity`` items (homogeneous kind)."""
        out: list[EnergyQuantity] = [
            EnergyQuantity(
                joules=self.gpu_j,
                kind=kind,
                method=f"{method_prefix}-spatial-gpu",
                domain="accelerator_gpu",
                inputs=("nvml_or_dcgm",),
            )
        ]
        if self.cpu_j is not None:
            out.append(
                EnergyQuantity(
                    joules=self.cpu_j,
                    kind=kind,
                    method=f"{method_prefix}-spatial-cpu",
                    domain="host_cpu",
                    inputs=("rapl",),
                )
            )
        if self.dram_j is not None:
            out.append(
                EnergyQuantity(
                    joules=self.dram_j,
                    kind=kind,
                    method=f"{method_prefix}-spatial-dram",
                    domain="host_dram",
                    inputs=("rapl",),
                )
            )
        return tuple(out)

    def to_derived_full_partition(
        self,
        *,
        method_prefix: str = "tokenpowerbench",
    ) -> tuple[EnergyQuantity, ...]:
        """Emit complete homogeneous ``EnergyKind.DERIVED`` spatial partition including residual E_Others."""
        out = list(
            self.to_measured_components(
                kind=EnergyKind.DERIVED, method_prefix=method_prefix
            )
        )
        if self.others_j is not None:
            out.append(
                EnergyQuantity(
                    joules=self.others_j,
                    kind=EnergyKind.DERIVED,
                    method=f"{method_prefix}-spatial-residual",
                    domain="node_residual_others",
                    inputs=("node_wall_j", "gpu_j", "cpu_j", "dram_j"),
                    notes=("residual E_Others = E_node_wall - (E_GPU + E_CPU + E_DRAM)",),
                )
            )
        return tuple(out)

    def to_non_overlapping_quantities(
        self,
        *,
        include_residual: bool = False,
        kind: EnergyKind = EnergyKind.MEASURED,
        method_prefix: str = "tokenpowerbench",
    ) -> tuple[EnergyQuantity, ...]:
        """Compatibility wrapper preserving CasualWatt homogeneous-kind summation rules."""
        if include_residual:
            return self.to_derived_full_partition(method_prefix=method_prefix)
        return self.to_measured_components(kind=kind, method_prefix=method_prefix)


def _interpolate_power(t0: float, p0: float, t1: float, p1: float, t: float) -> float:
    if t1 == t0:
        return p0
    alpha = (t - t0) / (t1 - t0)
    return p0 + alpha * (p1 - p0)


def _integrate_subinterval(
    ordered: Sequence[tuple[float, float]], start_s: float, end_s: float
) -> tuple[float, float, float]:
    """Integrate trapezoidal power over [start_s, end_s] returning (energy_j, avg_w, peak_w)."""
    if end_s < start_s:
        raise ValueError("end_s must be >= start_s")
    if end_s == start_s:
        return 0.0, 0.0, 0.0
    if start_s < ordered[0][0] or end_s > ordered[-1][0]:
        raise ValueError("Power trace does not cover the requested phase window")

    # Build clipped samples exactly spanning [start_s, end_s] via linear boundary interpolation
    pts: list[tuple[float, float]] = []
    for i in range(len(ordered) - 1):
        t0, p0 = ordered[i]
        t1, p1 = ordered[i + 1]
        if t1 < start_s:
            continue
        if t0 > end_s:
            break
        if t0 <= start_s <= t1 and not pts:
            pts.append((start_s, _interpolate_power(t0, p0, t1, p1, start_s)))
        if start_s < t1 < end_s:
            pts.append((t1, p1))
        if t0 <= end_s <= t1:
            pts.append((end_s, _interpolate_power(t0, p0, t1, p1, end_s)))
            break

    if len(pts) < 2:
        raise ValueError("Insufficient samples covering [start_s, end_s]")

    energy_j = 0.0
    peak_w = max(p for _, p in pts)
    for (a_t, a_p), (b_t, b_p) in zip(pts, pts[1:]):
        energy_j += 0.5 * (a_p + b_p) * (b_t - a_t)
    avg_w = energy_j / (end_s - start_s)
    return energy_j, avg_w, peak_w


@dataclass(frozen=True, slots=True)
class TokenPowerBenchReport:
    """Phase-aligned temporal energy report per TokenPowerBench Sec. 3-4."""

    prefill_energy_j: float
    decode_energy_j: float
    total_energy_j: float
    energy_per_output_token_j: float
    decode_energy_per_output_token_j: float
    prefill_energy_per_prompt_token_j: float | None
    energy_per_response_j: float
    ttft_s: float
    decode_duration_s: float
    total_duration_s: float
    avg_power_w: float
    peak_power_w: float
    edp_j_s: float
    domain: str
    method_record: ScientificMethodRecord = TOKENPOWERBENCH_METHOD_RECORD

    def to_energy_quantity(self, *, kind: EnergyKind = EnergyKind.DERIVED) -> EnergyQuantity:
        return EnergyQuantity(
            joules=self.total_energy_j,
            kind=kind,
            method="tokenpowerbench-phase-aligned",
            domain=self.domain,
            uncertainty_j=None,
            inputs=("power_trace_samples", "prefill_start_s", "first_token_s", "decode_end_s"),
            notes=(
                "phase-aligned trapezoidal integration per arXiv:2512.03024v1 Eq. (1)",
                f"prefill_energy_j={self.prefill_energy_j}",
                f"decode_energy_j={self.decode_energy_j}",
                f"energy_per_output_token_j={self.energy_per_output_token_j}",
                f"edp_j_s={self.edp_j_s}",
            ),
        )


def align_phase_power_trace(
    samples: Iterable[PowerTraceSample],
    window: InferencePhaseWindow,
    *,
    domain: str = "accelerator_gpu",
) -> TokenPowerBenchReport | None:
    """Align power trace to [prefill_start, first_token, decode_end] (Eq. 1).

    Returns None (fail-closed) when trace coverage is missing, empty, or does
    not fully span [prefill_start_s, decode_end_s].
    """
    ordered = sorted((s.timestamp_s, s.power_w) for s in samples)
    if len(ordered) < 2:
        return None
    for (t0, _), (t1, _) in zip(ordered, ordered[1:]):
        if t1 < t0:
            return None
    if window.prefill_start_s < ordered[0][0] or window.decode_end_s > ordered[-1][0]:
        return None

    e_prefill, _, peak_pre = _integrate_subinterval(
        ordered, window.prefill_start_s, window.first_token_s
    )
    e_decode, _, peak_dec = _integrate_subinterval(
        ordered, window.first_token_s, window.decode_end_s
    )
    e_total = e_prefill + e_decode
    total_dt = window.total_duration_s
    avg_power = e_total / total_dt
    peak_power = max(peak_pre, peak_dec)
    e_per_out_tok = e_total / float(window.output_tokens)
    decode_e_per_out_tok = e_decode / float(window.output_tokens)
    prefill_e_per_in_tok = (
        e_prefill / float(window.prompt_tokens) if window.prompt_tokens > 0 else None
    )
    return TokenPowerBenchReport(
        prefill_energy_j=e_prefill,
        decode_energy_j=e_decode,
        total_energy_j=e_total,
        energy_per_output_token_j=e_per_out_tok,
        decode_energy_per_output_token_j=decode_e_per_out_tok,
        prefill_energy_per_prompt_token_j=prefill_e_per_in_tok,
        energy_per_response_j=e_total,
        ttft_s=window.ttft_s,
        decode_duration_s=window.decode_duration_s,
        total_duration_s=total_dt,
        avg_power_w=avg_power,
        peak_power_w=peak_power,
        edp_j_s=e_total * total_dt,
        domain=domain,
    )


@dataclass(frozen=True, slots=True)
class DevicePowerImbalance:
    """Cluster/multi-GPU power or energy imbalance metrics for TP/PP runs."""

    device_count: int
    min_value: float
    max_value: float
    mean_value: float
    std_dev: float
    coefficient_of_variation: float
    max_to_min_ratio: float | None
    imbalance_percent: float | None
    jain_fairness_index: float


def compute_device_power_imbalance(
    per_device_values: Mapping[str, float],
) -> DevicePowerImbalance:
    """Quantify multi-GPU / multi-node power imbalance (TokenPowerBench Sec. 3 & 5)."""
    if len(per_device_values) < 2:
        raise ValueError("At least two devices are required to compute multi-device imbalance")
    vals = [finite(v, f"device[{k}]") for k, v in per_device_values.items()]
    if any(v < 0.0 for v in vals):
        raise ValueError("Per-device values must be non-negative")
    min_v = min(vals)
    max_v = max(vals)
    mean_v = statistics.fmean(vals)
    std_v = statistics.pstdev(vals)
    cv = (std_v / mean_v) if mean_v > 0.0 else 0.0
    ratio = (max_v / min_v) if min_v > 0.0 else None
    imb_pct = ((max_v - min_v) / max_v * 100.0) if max_v > 0.0 else None
    sq_sum = sum(v * v for v in vals)
    jain = ((sum(vals) ** 2) / (len(vals) * sq_sum)) if sq_sum > 0.0 else 1.0
    return DevicePowerImbalance(
        device_count=len(vals),
        min_value=min_v,
        max_value=max_v,
        mean_value=mean_v,
        std_dev=std_v,
        coefficient_of_variation=cv,
        max_to_min_ratio=ratio,
        imbalance_percent=imb_pct,
        jain_fairness_index=jain,
    )


@dataclass(frozen=True, slots=True)
class BenchmarkScenarioRun:
    """Normalized run descriptor for TokenPowerBench parameter sensitivity comparison."""

    run_id: str
    model_name: str
    architecture_class: str  # 'dense' or 'moe'
    engine: str
    batch_size: int
    context_length: int
    tp: int
    pp: int
    quantization: str
    energy_per_output_token_j: float
    throughput_tok_s: float
    energy_domain: str


def summarize_sensitivity_sweep(
    runs: Sequence[BenchmarkScenarioRun],
) -> dict[str, object]:
    """Compare efficiency across identical-domain TokenPowerBench sweep configurations."""
    if not runs:
        raise ValueError("At least one BenchmarkScenarioRun is required")
    domains = {r.energy_domain for r in runs}
    if len(domains) != 1:
        raise ValueError("Sensitivity comparison requires a homogeneous energy_domain")

    sorted_by_efficiency = sorted(runs, key=lambda r: r.energy_per_output_token_j)
    best = sorted_by_efficiency[0]
    worst = sorted_by_efficiency[-1]
    spread_ratio = (
        worst.energy_per_output_token_j / best.energy_per_output_token_j
        if best.energy_per_output_token_j > 0
        else None
    )
    return {
        "energy_domain": best.energy_domain,
        "run_count": len(runs),
        "best_run_id": best.run_id,
        "best_e_tok_j": best.energy_per_output_token_j,
        "worst_run_id": worst.run_id,
        "worst_e_tok_j": worst.energy_per_output_token_j,
        "max_to_min_e_tok_ratio": spread_ratio,
        "architectures": sorted({r.architecture_class for r in runs}),
        "quantizations": sorted({r.quantization for r in runs}),
        "parallelism_topologies": sorted({f"TP{r.tp}-PP{r.pp}" for r in runs}),
    }
