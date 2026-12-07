"""Pure, immutable domain types and capability descriptors for CasualWatt v2.

Zero OS, hardware, runtime, HTTP, or benchmark tool dependencies.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
import math
from typing import Any, Mapping


class EnergyKind(StrEnum):
    MEASURED = "measured"
    DERIVED = "derived"
    ATTRIBUTED = "attributed"
    MODELLED = "modelled"
    EXTERNAL_REFERENCE = "external_reference"


class MeasurementStatus(StrEnum):
    COMPLETE = "complete"
    INCOMPLETE = "incomplete"
    INVALID = "invalid"
    WORKLOAD_FAILED = "workload_failed"


class QualityVerdict(StrEnum):
    """Fail-closed 3-state UI badge verdict (VALID / UNCERTAIN / UNAVAILABLE)."""

    VALID = "valid"
    UNCERTAIN = "uncertain"
    UNAVAILABLE = "unavailable"


class RawQualityStatus(StrEnum):
    """Granular 5-state core metrological quality status preserved in JSON and CSV."""

    VALID = "VALID"
    QUALIFIED = "QUALIFIED"
    INCONCLUSIVE = "INCONCLUSIVE"
    INVALID = "INVALID"
    UNAVAILABLE = "UNAVAILABLE"


def map_raw_status_to_ui_badge(raw_status: RawQualityStatus | str) -> QualityVerdict:
    """Map 5 granular Python core states deterministically to 3 Web UI badges."""
    normalized = RawQualityStatus(str(raw_status).upper())
    if normalized is RawQualityStatus.VALID:
        return QualityVerdict.VALID
    if normalized in {
        RawQualityStatus.QUALIFIED,
        RawQualityStatus.INCONCLUSIVE,
        RawQualityStatus.INVALID,
    }:
        return QualityVerdict.UNCERTAIN
    return QualityVerdict.UNAVAILABLE


class WorkloadUsageStatus(StrEnum):
    OBSERVED = "observed"
    PROCESS_TERMINATED = "process_terminated"
    PROCESS_TREE_INCOMPLETE = "process_tree_incomplete"
    PROCESS_STATE_UNAVAILABLE = "process_state_unavailable"
    IDENTITY_UNAVAILABLE = "identity_unavailable"
    IDENTITY_CHANGED = "identity_changed"
    PROVENANCE_CHANGED = "provenance_changed"
    CPU_TIME_UNAVAILABLE = "cpu_time_unavailable"
    CPU_TIME_NONMONOTONIC = "cpu_time_nonmonotonic"


def finite(value: float, name: str) -> float:
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite")
    return result


@dataclass(frozen=True, slots=True)
class CapabilityDescriptor:
    """Declares what a provider can genuinely measure, never assumed by OS name."""

    method: str
    domain: str
    available: bool
    unit: str = "unknown"
    resolution: float | None = None
    provenance: str = "unknown"
    limits: tuple[str, ...] = ()
    reason: str | None = None

    def __post_init__(self) -> None:
        if not self.method.strip() or not self.domain.strip():
            raise ValueError("method and domain are required")
        if not self.available and not (self.reason or "").strip():
            object.__setattr__(self, "reason", "unavailable")

    def as_dict(self) -> dict[str, Any]:
        return {
            "method": self.method,
            "domain": self.domain,
            "available": self.available,
            "unit": self.unit,
            "resolution": self.resolution,
            "provenance": self.provenance,
            "limits": list(self.limits),
            "reason": self.reason,
        }


def build_capability_matrix(providers: dict[str, object]) -> dict[str, CapabilityDescriptor]:
    """Interrogate providers without masking errors as zeros."""
    matrix: dict[str, CapabilityDescriptor] = {}
    for name, provider in providers.items():
        caps = getattr(provider, "capabilities", None)
        if callable(caps):
            try:
                matrix[name] = caps()
                continue
            except Exception as exc:
                matrix[name] = CapabilityDescriptor(
                    method=getattr(provider, "method", name),
                    domain=getattr(provider, "domain", "unknown"),
                    available=False,
                    provenance="capability_error",
                    reason=f"{type(exc).__name__}: {exc}",
                )
                continue
        matrix[name] = CapabilityDescriptor(
            method=getattr(provider, "method", name),
            domain=getattr(provider, "domain", "unknown"),
            available=bool(getattr(provider, "available", False)),
            provenance="attribute_derived",
        )
    return matrix


@dataclass(frozen=True, slots=True)
class EnergyQuantity:
    joules: float
    kind: EnergyKind
    method: str
    domain: str
    uncertainty_j: float | None = None
    inputs: tuple[str, ...] = ()
    notes: tuple[str, ...] = ()
    uncertainty_semantics: str | None = None
    coverage_factor_k: float | None = None
    qualified_for_gum: bool = False
    standard_uncertainty_j: float | None = None
    conservative_bound_j: float | None = None
    partial_baseline_standard_uncertainty_j: float | None = None
    partial_baseline_conservative_bound_j: float | None = None
    partial_gross_uncertainty_j: float | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "joules", finite(self.joules, "joules"))
        for attr in (
            "uncertainty_j",
            "coverage_factor_k",
            "standard_uncertainty_j",
            "conservative_bound_j",
            "partial_baseline_standard_uncertainty_j",
            "partial_baseline_conservative_bound_j",
            "partial_gross_uncertainty_j",
        ):
            raw = getattr(self, attr)
            if raw is not None:
                u = finite(raw, attr)
                if u < 0:
                    raise ValueError(f"{attr} must be non-negative")
                object.__setattr__(self, attr, u)
        if not self.method.strip() or not self.domain.strip():
            raise ValueError("method and domain are required")


_SUBDOMAIN_CONTAINERS: dict[str, frozenset[str]] = {
    "psys": frozenset({"cpu_package", "cpu_core", "cpu_uncore", "pp0", "pp1", "dram", "igpu"}),
    "platform": frozenset({"cpu_package", "cpu_core", "cpu_uncore", "pp0", "pp1", "dram", "igpu"}),
    "cpu_package": frozenset({"cpu_core", "cpu_uncore", "pp0", "pp1", "igpu"}),
}


def sum_non_overlapping_energies(
    quantities: tuple[EnergyQuantity, ...] | list[EnergyQuantity],
    *,
    hardware_topology: str = "discrete",
) -> EnergyQuantity:
    """Sum measured energy quantities only when their hardware domains are strictly disjoint.

    Rejects duplicate domains, nested RAPL/EMI sub-domains (e.g. cpu_package + pp0/pp1/core),
    and cpu_package + gpu_board on integrated/APU topologies where GPU sits inside package power.
    """
    if not quantities:
        raise ValueError("at least one EnergyQuantity is required")
    seen_domains: set[str] = set()
    kinds: set[EnergyKind] = set()
    for qty in quantities:
        d = qty.domain.strip().lower()
        kinds.add(qty.kind)
        if d in seen_domains:
            raise ValueError(f"duplicate energy domain cannot be summed: {d}")
        seen_domains.add(d)

    if len(kinds) > 1:
        raise ValueError("cannot sum quantities with different EnergyKind provenances")

    for parent, children in _SUBDOMAIN_CONTAINERS.items():
        if parent in seen_domains:
            overlap = seen_domains & children
            if overlap:
                raise ValueError(
                    f"overlapping energy domains cannot be summed: {parent} already includes {sorted(overlap)}"
                )

    if hardware_topology.strip().lower() in {"apu", "integrated", "unified"}:
        if "cpu_package" in seen_domains and seen_domains & {"gpu_board", "gpu", "gpu_apu"}:
            raise ValueError(
                "overlapping domains on APU/integrated topology: cpu_package already includes GPU power"
            )

    total_j = sum(q.joules for q in quantities)
    uncertainties = [q.uncertainty_j for q in quantities]
    total_u = (
        math.hypot(*[float(u) for u in uncertainties])
        if all(u is not None for u in uncertainties)
        else None
    )
    return EnergyQuantity(
        joules=total_j,
        kind=next(iter(kinds)),
        method="+".join(dict.fromkeys(q.method for q in quantities)),
        domain="+".join(sorted(seen_domains)),
        uncertainty_j=total_u,
        inputs=tuple(f"{q.method}:{q.domain}" for q in quantities),
        notes=(f"non_overlapping_topology={hardware_topology}",),
    )


@dataclass(frozen=True, slots=True)
class EnergyReading:
    value_j: float
    monotonic_s: float
    method: str
    domain: str
    counter_id: str
    uncertainty_j: float | None = None
    raw_value: float | None = None
    raw_unit: str | None = None
    backend_version: str | None = None
    wall_time_utc: str | None = None

    def __post_init__(self) -> None:
        for name in ("value_j", "monotonic_s"):
            object.__setattr__(self, name, finite(getattr(self, name), name))
        if self.uncertainty_j is not None:
            u = finite(self.uncertainty_j, "uncertainty_j")
            if u < 0:
                raise ValueError("uncertainty_j must be non-negative")
            object.__setattr__(self, "uncertainty_j", u)
        if self.raw_value is not None:
            object.__setattr__(self, "raw_value", finite(self.raw_value, "raw_value"))
        if self.wall_time_utc is not None:
            value = self.wall_time_utc.strip()
            try:
                parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError as exc:
                raise ValueError("wall_time_utc must be an ISO-8601 timestamp") from exc
            if parsed.tzinfo is None or parsed.utcoffset() is None:
                raise ValueError("wall_time_utc must include a UTC offset")
            if parsed.utcoffset().total_seconds() != 0:
                raise ValueError("wall_time_utc must be expressed in UTC")
            object.__setattr__(self, "wall_time_utc", value)
        if not all(v.strip() for v in (self.method, self.domain, self.counter_id)):
            raise ValueError("method, domain and counter_id are required")


@dataclass(frozen=True, slots=True)
class TimeInterval:
    start_monotonic_s: float
    end_monotonic_s: float

    def __post_init__(self) -> None:
        start = finite(self.start_monotonic_s, "start_monotonic_s")
        end = finite(self.end_monotonic_s, "end_monotonic_s")
        if end <= start:
            raise ValueError("interval duration must be positive")
        object.__setattr__(self, "start_monotonic_s", start)
        object.__setattr__(self, "end_monotonic_s", end)

    @property
    def duration_s(self) -> float:
        return self.end_monotonic_s - self.start_monotonic_s


@dataclass(frozen=True, slots=True)
class BaselineSnapshot:
    power_w: float
    method: str
    domain: str
    session_id: str
    profile_id: str
    uncertainty_w: float | None = None
    stability: str = "not_evaluated"
    protocol_version: str = "baseline-v2"
    baseline_type: str = "system_idle"  # "system_idle" | "resident_floor"
    standard_uncertainty_w: float | None = None
    standard_uncertainty_reason: str = "autocorrelation_unverified_iid_mad_se_not_gum_qualified"
    conservative_bound_w: float | None = None
    uncertainty_semantics: str = "conservative_bound_p412"
    estimator_se_autocorrelation_accounted: bool = False

    def __post_init__(self) -> None:
        p = finite(self.power_w, "power_w")
        if p < 0:
            raise ValueError("baseline power must be non-negative")
        object.__setattr__(self, "power_w", p)
        for attr in ("uncertainty_w", "standard_uncertainty_w", "conservative_bound_w"):
            raw = getattr(self, attr)
            if raw is not None:
                u = finite(raw, attr)
                if u < 0:
                    raise ValueError(f"{attr} must be non-negative")
                object.__setattr__(self, attr, u)
        if not all(v.strip() for v in (
            self.method, self.domain, self.session_id, self.profile_id, self.protocol_version
        )):
            raise ValueError("baseline identity fields are required")


@dataclass(frozen=True, slots=True)
class BaselineSample:
    monotonic_s: float
    power_w: float
    counter_start: EnergyReading | None = None
    counter_end: EnergyReading | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "monotonic_s", finite(self.monotonic_s, "monotonic_s"))
        power = finite(self.power_w, "power_w")
        if power < 0:
            raise ValueError("power_w must be non-negative")
        object.__setattr__(self, "power_w", power)
        if (self.counter_start is None) != (self.counter_end is None):
            raise ValueError("counter interval readings must both be present or absent")
        if self.counter_start is not None:
            if (
                self.counter_start.counter_id,
                self.counter_start.method,
                self.counter_start.domain,
            ) != (
                self.counter_end.counter_id,
                self.counter_end.method,
                self.counter_end.domain,
            ):
                raise ValueError("counter interval identity changed")
            if self.counter_end.monotonic_s <= self.counter_start.monotonic_s:
                raise ValueError("counter interval timestamps must increase")
            if self.counter_end.value_j < self.counter_start.value_j:
                raise ValueError("counter interval energy must not decrease")


@dataclass(frozen=True, slots=True)
class BaselineWindowEvidence:
    window_id: str
    start_monotonic_s: float | None
    end_monotonic_s: float | None
    acquisition_status: str
    samples: tuple[BaselineSample, ...]
    tail_cv_percent: float | None = None
    reasons: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not self.window_id.strip() or not self.acquisition_status.strip():
            raise ValueError("window_id and acquisition_status are required")
        if (self.start_monotonic_s is None) != (self.end_monotonic_s is None):
            raise ValueError("window bounds must both be present or both absent")
        if self.start_monotonic_s is None:
            if self.acquisition_status != "failed" or self.samples:
                raise ValueError("missing window bounds are allowed only for a sampleless failure")
        else:
            start = finite(self.start_monotonic_s, "start_monotonic_s")
            end = finite(self.end_monotonic_s, "end_monotonic_s")
            if end < start:
                raise ValueError("window bounds must be ordered around samples")
            if any(s.monotonic_s < start or s.monotonic_s > end for s in self.samples):
                raise ValueError("baseline sample lies outside window bounds")
            object.__setattr__(self, "start_monotonic_s", start)
            object.__setattr__(self, "end_monotonic_s", end)
        if any(b.monotonic_s <= a.monotonic_s for a, b in zip(self.samples, self.samples[1:])):
            raise ValueError("baseline sample timestamps must be strictly increasing")
        if not self.samples and self.acquisition_status != "failed":
            raise ValueError("empty window evidence requires failed acquisition status")
        if self.tail_cv_percent is not None:
            cv = finite(self.tail_cv_percent, "tail_cv_percent")
            if cv < 0:
                raise ValueError("tail_cv_percent must be non-negative")
            object.__setattr__(self, "tail_cv_percent", cv)


@dataclass(frozen=True, slots=True)
class BaselineAnalysisEvidence:
    pre_median_w: float | None
    post_median_w: float | None
    pre_cv_percent: float | None
    post_cv_percent: float | None
    pre_post_drift_percent: float | None
    estimator_standard_error_w: float | None
    conservative_semi_range_w: float | None = None
    reasons: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        for name in (
            "pre_median_w",
            "post_median_w",
            "pre_cv_percent",
            "post_cv_percent",
            "pre_post_drift_percent",
            "estimator_standard_error_w",
            "conservative_semi_range_w",
        ):
            value = getattr(self, name)
            if value is not None:
                value = finite(value, name)
                if value < 0:
                    raise ValueError(f"{name} must be non-negative")
                object.__setattr__(self, name, value)


@dataclass(frozen=True, slots=True)
class BaselineSessionEvidence:
    session_id: str
    profile_id: str
    pre_window: BaselineWindowEvidence
    post_window: BaselineWindowEvidence
    analysis: BaselineAnalysisEvidence | None
    protocol_config: Mapping[str, Any] | None = None
    acquisition_config: Mapping[str, Any] | None = None
    pre_windows: tuple[BaselineWindowEvidence, ...] = ()
    post_windows: tuple[BaselineWindowEvidence, ...] = ()

    def __post_init__(self) -> None:
        if not self.session_id.strip() or not self.profile_id.strip():
            raise ValueError("baseline session_id and profile_id are required")
        if self.pre_window.window_id == self.post_window.window_id:
            raise ValueError("baseline pre and post windows need distinct IDs")
        if (
            self.pre_window.end_monotonic_s is not None
            and self.post_window.start_monotonic_s is not None
            and self.post_window.start_monotonic_s < self.pre_window.end_monotonic_s
        ):
            raise ValueError("baseline post window overlaps pre window")
        pre_windows = self.pre_windows or (self.pre_window,)
        post_windows = self.post_windows or (self.post_window,)
        for label, windows in (("pre", pre_windows), ("post", post_windows)):
            if not windows:
                raise ValueError(f"baseline {label} phase requires at least one window")
            if len({window.window_id for window in windows}) != len(windows):
                raise ValueError(f"baseline {label} window IDs must be unique")
            if any(
                left.end_monotonic_s is not None
                and right.start_monotonic_s is not None
                and right.start_monotonic_s < left.end_monotonic_s
                for left, right in zip(windows, windows[1:])
            ):
                raise ValueError(f"baseline {label} windows overlap")
        all_ids = [window.window_id for window in pre_windows + post_windows]
        if len(set(all_ids)) != len(all_ids):
            raise ValueError("all baseline window IDs must be unique")
        if (
            pre_windows[-1].end_monotonic_s is not None
            and post_windows[0].start_monotonic_s is not None
            and post_windows[0].start_monotonic_s < pre_windows[-1].end_monotonic_s
        ):
            raise ValueError("baseline post blocks overlap pre blocks")
        object.__setattr__(self, "pre_windows", tuple(pre_windows))
        object.__setattr__(self, "post_windows", tuple(post_windows))


@dataclass(frozen=True, slots=True)
class WorkloadUsage:
    workload_cpu_s: float | None
    system_busy_cpu_s: float | None
    process_identity: str | None = None
    provenance: str = "process_tree_observation"
    status: WorkloadUsageStatus = WorkloadUsageStatus.OBSERVED
    reasons: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        object.__setattr__(self, "status", WorkloadUsageStatus(self.status))
        if not self.provenance.strip():
            raise ValueError("workload usage provenance is required")
        if self.process_identity is not None and not self.process_identity.strip():
            raise ValueError("process_identity must be non-empty when supplied")
        for name in ("workload_cpu_s", "system_busy_cpu_s"):
            value = getattr(self, name)
            if value is not None:
                value = finite(value, name)
                if value < 0:
                    raise ValueError(f"{name} must be non-negative")
                object.__setattr__(self, name, value)


@dataclass(frozen=True, slots=True)
class Attribution:
    energy: EnergyQuantity
    share: float
    basis: str
    assumption: str

    def __post_init__(self) -> None:
        share = finite(self.share, "share")
        if not 0 <= share <= 1:
            raise ValueError("share must be within [0, 1]")
        if self.energy.kind is not EnergyKind.ATTRIBUTED:
            raise ValueError("attribution energy must have kind=attributed")
        object.__setattr__(self, "share", share)


@dataclass(frozen=True, slots=True)
class QualityAssessment:
    """Explicit 3-state UI verdict paired with 5-state granular raw_status."""

    verdict: QualityVerdict
    snr: float | None
    drift_percent: float | None
    cv_percent: float | None
    reasons: tuple[str, ...] = ()
    raw_status: RawQualityStatus | None = None

    def __post_init__(self) -> None:
        if self.raw_status is None:
            inferred = (
                RawQualityStatus.VALID
                if self.verdict is QualityVerdict.VALID
                else (
                    RawQualityStatus.QUALIFIED
                    if self.verdict is QualityVerdict.UNCERTAIN
                    else RawQualityStatus.UNAVAILABLE
                )
            )
            object.__setattr__(self, "raw_status", inferred)
        else:
            object.__setattr__(self, "raw_status", RawQualityStatus(str(self.raw_status).upper()))

    def as_dict(self) -> dict[str, Any]:
        raw = self.raw_status or RawQualityStatus.UNAVAILABLE
        return {
            "verdict": self.verdict.value,
            "ui_badge": self.verdict.value,
            "raw_status": raw.value,
            "snr": self.snr,
            "drift_percent": self.drift_percent,
            "cv_percent": self.cv_percent,
            "reasons": list(self.reasons),
        }


@dataclass(frozen=True, slots=True)
class MeasurementResult:
    result_id: str
    interval: TimeInterval | None
    status: MeasurementStatus
    gross_energy: EnergyQuantity | None
    baseline_energy: EnergyQuantity | None
    incremental_energy: EnergyQuantity | None
    attribution: Attribution | None
    baseline: BaselineSnapshot | None
    start_reading: EnergyReading | None
    end_reading: EnergyReading | None
    workload_usage: WorkloadUsage | None
    reasons: tuple[str, ...] = ()
    workload_error: str | None = None
    metadata: Mapping[str, Any] = field(default_factory=dict)
    baseline_session: BaselineSessionEvidence | None = None
    quality: QualityAssessment | None = None
    errors: Mapping[str, str] = field(default_factory=dict)
    session_id: str | None = None
    workload_id: str | None = None
    method: str | None = None
    domain: str | None = None
    run_id: str | None = None
    protocol_version: str | None = None
    configuration: Mapping[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        def q(x: EnergyQuantity | None):
            if x is None:
                return None
            return {
                "joules": x.joules,
                "kind": x.kind.value,
                "method": x.method,
                "domain": x.domain,
                "uncertainty_j": x.uncertainty_j,
                "uncertainty_semantics": x.uncertainty_semantics,
                "coverage_factor_k": x.coverage_factor_k,
                "qualified_for_gum": x.qualified_for_gum,
                "standard_uncertainty_j": x.standard_uncertainty_j,
                "conservative_bound_j": x.conservative_bound_j,
                "partial_baseline_standard_uncertainty_j": x.partial_baseline_standard_uncertainty_j,
                "partial_baseline_conservative_bound_j": x.partial_baseline_conservative_bound_j,
                "partial_gross_uncertainty_j": x.partial_gross_uncertainty_j,
                "inputs": list(x.inputs),
                "notes": list(x.notes),
            }

        interval = None if self.interval is None else {
            "start_monotonic_s": self.interval.start_monotonic_s,
            "end_monotonic_s": self.interval.end_monotonic_s,
            "duration_s": self.interval.duration_s,
        }

        def reading(x: EnergyReading | None):
            if x is None:
                return None
            return {
                "value_j": x.value_j,
                "monotonic_s": x.monotonic_s,
                "method": x.method,
                "domain": x.domain,
                "counter_id": x.counter_id,
                "uncertainty_j": x.uncertainty_j,
                "raw_value": x.raw_value,
                "raw_unit": x.raw_unit,
                "backend_version": x.backend_version,
                "wall_time_utc": x.wall_time_utc,
            }

        def baseline_window(x: BaselineWindowEvidence | None):
            if x is None:
                return None
            return {
                "window_id": x.window_id,
                "start_monotonic_s": x.start_monotonic_s,
                "end_monotonic_s": x.end_monotonic_s,
                "acquisition_status": x.acquisition_status,
                "tail_cv_percent": x.tail_cv_percent,
                "samples": [
                    {
                        "monotonic_s": s.monotonic_s,
                        "power_w": s.power_w,
                        "counter_start": reading(s.counter_start),
                        "counter_end": reading(s.counter_end),
                    }
                    for s in x.samples
                ],
                "reasons": list(x.reasons),
            }

        baseline_session = None
        if self.baseline_session is not None:
            b = self.baseline_session
            a = b.analysis
            baseline_session = {
                "session_id": b.session_id,
                "profile_id": b.profile_id,
                "protocol_config": dict(b.protocol_config) if b.protocol_config is not None else None,
                "acquisition_config": dict(b.acquisition_config) if b.acquisition_config is not None else None,
                "pre_window": baseline_window(b.pre_window),
                "post_window": baseline_window(b.post_window),
                "pre_windows": [baseline_window(x) for x in b.pre_windows],
                "post_windows": [baseline_window(x) for x in b.post_windows],
                "analysis": None if a is None else {
                    "pre_median_w": a.pre_median_w,
                    "post_median_w": a.post_median_w,
                    "pre_cv_percent": a.pre_cv_percent,
                    "post_cv_percent": a.post_cv_percent,
                    "pre_post_drift_percent": a.pre_post_drift_percent,
                    "estimator_standard_error_w": a.estimator_standard_error_w,
                    "conservative_semi_range_w": a.conservative_semi_range_w,
                    "reasons": list(a.reasons),
                },
            }

        return {
            "result_id": self.result_id,
            "session_id": self.session_id,
            "workload_id": self.workload_id,
            "method": self.method,
            "domain": self.domain,
            "run_id": self.run_id,
            "protocol_version": self.protocol_version,
            "configuration": dict(self.configuration),
            "status": self.status.value,
            "quality": None if self.quality is None else self.quality.as_dict(),
            "interval": interval,
            "gross_energy": q(self.gross_energy),
            "baseline_energy": q(self.baseline_energy),
            "incremental_energy": q(self.incremental_energy),
            "attribution": None if self.attribution is None else {
                "energy": q(self.attribution.energy),
                "share": self.attribution.share,
                "basis": self.attribution.basis,
                "assumption": self.attribution.assumption,
            },
            "baseline": None if self.baseline is None else {
                "power_w": self.baseline.power_w,
                "method": self.baseline.method,
                "domain": self.baseline.domain,
                "session_id": self.baseline.session_id,
                "profile_id": self.baseline.profile_id,
                "uncertainty_w": self.baseline.uncertainty_w,
                "standard_uncertainty_w": self.baseline.standard_uncertainty_w,
                "standard_uncertainty_reason": self.baseline.standard_uncertainty_reason,
                "conservative_bound_w": self.baseline.conservative_bound_w,
                "uncertainty_semantics": self.baseline.uncertainty_semantics,
                "estimator_se_autocorrelation_accounted": self.baseline.estimator_se_autocorrelation_accounted,
                "stability": self.baseline.stability,
                "protocol_version": self.baseline.protocol_version,
                "baseline_type": self.baseline.baseline_type,
            },
            "start_reading": reading(self.start_reading),
            "end_reading": reading(self.end_reading),
            "workload_usage": None if self.workload_usage is None else {
                "workload_cpu_s": self.workload_usage.workload_cpu_s,
                "system_busy_cpu_s": self.workload_usage.system_busy_cpu_s,
                "process_identity": self.workload_usage.process_identity,
                "provenance": self.workload_usage.provenance,
                "status": self.workload_usage.status.value,
                "reasons": list(self.workload_usage.reasons),
            },
            "baseline_session": baseline_session,
            "reasons": list(self.reasons),
            "workload_error": self.workload_error,
            "errors": dict(self.errors),
            "metadata": dict(self.metadata),
        }
