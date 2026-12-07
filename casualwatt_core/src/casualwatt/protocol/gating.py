"""Granular 5-state metrological quality gate with 3-state UI badge mapping and GUM RSS."""
from __future__ import annotations

from dataclasses import dataclass
from math import hypot, isfinite, sqrt

from ..domain import (
    BaselineAnalysisEvidence,
    BaselineSnapshot,
    EnergyKind,
    EnergyQuantity,
    QualityAssessment,
    RawQualityStatus,
    map_raw_status_to_ui_badge,
)


@dataclass(frozen=True, slots=True)
class MetrologicalGateConfig:
    """Frozen operational stability & fail-closed quality gate thresholds."""

    valid_max_cv_percent: float = 10.0
    uncertain_max_cv_percent: float = 10.0
    valid_max_drift_percent: float = 15.0
    uncertain_max_drift_percent: float = 15.0
    min_snr_valid: float = 3.0
    min_duration_s: float = 0.01

    def __post_init__(self) -> None:
        for name in (
            "valid_max_cv_percent",
            "uncertain_max_cv_percent",
            "valid_max_drift_percent",
            "uncertain_max_drift_percent",
            "min_snr_valid",
            "min_duration_s",
        ):
            val = float(getattr(self, name))
            if not isfinite(val):
                raise ValueError(f"{name} must be finite")
        if self.valid_max_cv_percent <= 0 or self.uncertain_max_cv_percent < self.valid_max_cv_percent:
            raise ValueError("invalid CV thresholds")
        if self.valid_max_drift_percent <= 0 or self.uncertain_max_drift_percent < self.valid_max_drift_percent:
            raise ValueError("invalid drift thresholds")
        if self.min_snr_valid <= 0:
            raise ValueError("min_snr_valid must be positive")
        if self.min_duration_s <= 0:
            raise ValueError("min_duration_s must be positive")


def rectangular_semi_range_to_standard_u(
    half_width: float,
    *,
    documented_distribution: str,
) -> float:
    """Convert a documented rectangular semi-range a to GUM Type B standard uncertainty a / sqrt(3).

    Never infer rectangularity automatically from P4.12 small-sample conservative semi-ranges
    (which are worst-case envelopes rather than documented rectangular distributions).
    """
    if documented_distribution != "rectangular":
        raise ValueError("a/sqrt(3) conversion is only valid when documented_distribution == 'rectangular'")
    val = float(half_width)
    if not isfinite(val) or val < 0:
        raise ValueError("half_width must be finite and non-negative")
    return val / sqrt(3.0)


@dataclass(frozen=True, slots=True)
class IncrementalUncertaintyBudget:
    """Dual uncertainty budget keeping GUM standard (k=1) and prudential P4.12 bounds strictly separate.

    Invariant: if either gross or baseline component is missing or unqualified, the corresponding
    total (standard_uncertainty_j or conservative_bound_j) MUST be None. Available single components
    are retained strictly in explicitly named partial fields and never promoted to totals.
    """

    standard_uncertainty_j: float | None
    conservative_bound_j: float | None
    partial_baseline_standard_uncertainty_j: float | None
    partial_baseline_conservative_bound_j: float | None
    partial_gross_standard_uncertainty_j: float | None
    partial_gross_conservative_bound_j: float | None
    partial_gross_unqualified_uncertainty_j: float | None
    independence_assumed: bool
    gum_propagation_method: str
    bound_propagation_method: str
    reasons: tuple[str, ...] = ()

    def as_dict(self) -> dict[str, object]:
        return {
            "standard_uncertainty_j": self.standard_uncertainty_j,
            "conservative_bound_j": self.conservative_bound_j,
            "partial_baseline_standard_uncertainty_j": self.partial_baseline_standard_uncertainty_j,
            "partial_baseline_conservative_bound_j": self.partial_baseline_conservative_bound_j,
            "partial_gross_standard_uncertainty_j": self.partial_gross_standard_uncertainty_j,
            "partial_gross_conservative_bound_j": self.partial_gross_conservative_bound_j,
            "partial_gross_unqualified_uncertainty_j": self.partial_gross_unqualified_uncertainty_j,
            "independence_assumed": self.independence_assumed,
            "gum_propagation_method": self.gum_propagation_method,
            "bound_propagation_method": self.bound_propagation_method,
            "reasons": list(self.reasons),
        }


def propagate_dual_incremental_uncertainty(
    *,
    duration_s: float,
    gross_standard_uncertainty_j: float | None = None,
    gross_qualified_for_gum: bool = False,
    baseline_standard_uncertainty_w: float | None = None,
    baseline_qualified_for_gum: bool = False,
    gross_conservative_bound_j: float | None = None,
    baseline_conservative_bound_w: float | None = None,
    gross_unqualified_uncertainty_j: float | None = None,
    independence_assumed: bool = True,
) -> IncrementalUncertaintyBudget:
    """Propagate incremental energy uncertainty in two strictly separate channels.

    1. GUM standard channel (k=1): RSS sqrt(u_gross^2 + (dt * u_base)^2) ONLY when BOTH
       gross and baseline components are GUM-qualified (k=1) AND independence_assumed is True.
       Otherwise total standard_uncertainty_j is None.
    2. Conservative bound channel (P4.12): prudential linear sum B_gross + dt * B_base ONLY
       when BOTH gross and baseline bounds are supplied (no independence or distribution assumed).
       Otherwise total conservative_bound_j is None.
    Available single components are preserved exclusively in named partial fields.
    """
    reasons: list[str] = []
    if not isfinite(duration_s) or duration_s <= 0:
        return IncrementalUncertaintyBudget(
            standard_uncertainty_j=None,
            conservative_bound_j=None,
            partial_baseline_standard_uncertainty_j=None,
            partial_baseline_conservative_bound_j=None,
            partial_gross_standard_uncertainty_j=None,
            partial_gross_conservative_bound_j=None,
            partial_gross_unqualified_uncertainty_j=None,
            independence_assumed=independence_assumed,
            gum_propagation_method="unavailable_invalid_duration",
            bound_propagation_method="unavailable_invalid_duration",
            reasons=("invalid_non_positive_duration",),
        )

    def _clean(val: float | None) -> float | None:
        if val is None:
            return None
        f = float(val)
        return abs(f) if isfinite(f) else None

    g_std = _clean(gross_standard_uncertainty_j) if gross_qualified_for_gum else None
    b_std_w = _clean(baseline_standard_uncertainty_w) if baseline_qualified_for_gum else None
    p_b_std = (b_std_w * duration_s) if b_std_w is not None else None

    g_bnd = _clean(gross_conservative_bound_j)
    b_bnd_w = _clean(baseline_conservative_bound_w)
    p_b_bnd = (b_bnd_w * duration_s) if b_bnd_w is not None else None

    g_unq = _clean(gross_unqualified_uncertainty_j)
    if g_unq is None and gross_standard_uncertainty_j is not None and not gross_qualified_for_gum:
        g_unq = _clean(gross_standard_uncertainty_j)

    # Channel 1: GUM standard (k=1) RSS — strictly requires BOTH qualified components + independence
    if g_std is not None and p_b_std is not None and independence_assumed:
        total_std = hypot(g_std, p_b_std)
        gum_method = "gum_rss_k1_independent"
    else:
        total_std = None
        gum_method = "unavailable_partial_or_unqualified"
        if g_std is None:
            reasons.append("gross_uncertainty_missing_or_unqualified_for_gum")
        if p_b_std is None:
            reasons.append("baseline_standard_uncertainty_missing_or_unqualified_for_gum")
        if not independence_assumed:
            reasons.append("independence_not_assumed_covariance_required")

    # Channel 2: Conservative bound — prudential linear worst-case sum, requires BOTH bounds
    if g_bnd is not None and p_b_bnd is not None:
        total_bnd = g_bnd + p_b_bnd
        bound_method = "prudential_linear_sum_no_independence_assumed"
    else:
        total_bnd = None
        bound_method = "unavailable_missing_component_bound"
        if g_bnd is None:
            reasons.append("gross_conservative_bound_unavailable")
        if p_b_bnd is None:
            reasons.append("baseline_conservative_bound_unavailable")

    return IncrementalUncertaintyBudget(
        standard_uncertainty_j=total_std,
        conservative_bound_j=total_bnd,
        partial_baseline_standard_uncertainty_j=p_b_std,
        partial_baseline_conservative_bound_j=p_b_bnd,
        partial_gross_standard_uncertainty_j=g_std,
        partial_gross_conservative_bound_j=g_bnd,
        partial_gross_unqualified_uncertainty_j=g_unq,
        independence_assumed=independence_assumed,
        gum_propagation_method=gum_method,
        bound_propagation_method=bound_method,
        reasons=tuple(reasons),
    )


def propagate_incremental_uncertainty_j(
    *,
    gross_uncertainty_j: float | None,
    baseline_uncertainty_w: float | None,
    duration_s: float,
) -> float | None:
    """Combined scalar RSS propagator requiring BOTH gross and baseline uncertainty components.

    Fail-closed invariant: never silently promote a single partial component (baseline-only or
    gross-only) to a total incremental uncertainty. Partial components belong exclusively in the
    dedicated partial fields of ``IncrementalUncertaintyBudget``.
    """
    if not isfinite(duration_s) or duration_s <= 0:
        return None
    if gross_uncertainty_j is None or baseline_uncertainty_w is None:
        return None
    g = float(gross_uncertainty_j)
    b = float(baseline_uncertainty_w)
    if not (isfinite(g) and isfinite(b)):
        return None
    return hypot(abs(g), abs(b) * duration_s)


def _assessment(
    raw_status: RawQualityStatus,
    snr: float | None,
    drift: float | None,
    max_cv: float | None,
    reasons: list[str],
) -> QualityAssessment:
    return QualityAssessment(
        verdict=map_raw_status_to_ui_badge(raw_status),
        snr=snr,
        drift_percent=drift,
        cv_percent=max_cv,
        reasons=tuple(reasons),
        raw_status=raw_status,
    )


def evaluate_quality_gate(
    *,
    gross_energy: EnergyQuantity | None,
    incremental_energy: EnergyQuantity | None,
    baseline: BaselineSnapshot | None,
    baseline_analysis: BaselineAnalysisEvidence | None,
    duration_s: float | None,
    has_interference: bool = False,
    uses_heuristic_fallback: bool = False,
    sensor_resolution_violated: bool = False,
    device_identity_verified: bool = True,
    counter_continuity_verified: bool = True,
    domain_consistent: bool = True,
    unit_verified: bool = True,
    sample_interval_valid: bool = True,
    anomaly_detected: bool = False,
    config: MetrologicalGateConfig | None = None,
) -> QualityAssessment:
    """Evaluate 5-state raw_status and map to 3-state UI badge (VALID/UNCERTAIN/UNAVAILABLE).

    Non-bypassable fail-closed rules:
    - An estimated/modelled reading, an anomalous sensor window, or an unverified
      device/counter/domain/unit pair can NEVER return RawQualityStatus.VALID.
    - Missing baseline stability evidence (baseline_analysis is None or both drift and CV
      are unavailable) can NEVER return RawQualityStatus.VALID.
    - GUM-qualified instruments (qualified_for_gum=True) missing complete uncertainty propagation
      fail closed to INCONCLUSIVE; internal uncalibrated hardware counters (qualified_for_gum=False)
      are gated on session baseline stability (CV <= 10%, Drift <= 15%), sampling integrity, and
      non-negative incremental energy.
    """
    cfg = config or MetrologicalGateConfig()
    reasons: list[str] = []

    if sensor_resolution_violated:
        reasons.append("window_below_sensor_resolution")
        return _assessment(RawQualityStatus.UNAVAILABLE, None, None, None, reasons)

    if gross_energy is None or duration_s is None or not isfinite(duration_s) or duration_s < cfg.min_duration_s:
        reasons.append("gross_energy_or_duration_unavailable")
        return _assessment(RawQualityStatus.UNAVAILABLE, None, None, None, reasons)

    if not device_identity_verified:
        reasons.append("device_identity_unverified_or_changed")
    if not counter_continuity_verified:
        reasons.append("counter_continuity_broken")
    if not domain_consistent:
        reasons.append("energy_domain_inconsistent")
    if not unit_verified:
        reasons.append("sensor_unit_unverified_or_mismatched")
    if anomaly_detected:
        reasons.append("measurement_anomaly_detected")

    if (
        not device_identity_verified
        or not counter_continuity_verified
        or not domain_consistent
        or not unit_verified
        or anomaly_detected
    ):
        return _assessment(RawQualityStatus.INVALID, None, None, None, reasons)

    if baseline is None or incremental_energy is None:
        reasons.append("baseline_or_incremental_unavailable")
        return _assessment(RawQualityStatus.UNAVAILABLE, None, None, None, reasons)

    if baseline.domain != gross_energy.domain or incremental_energy.domain != gross_energy.domain:
        reasons.append("cross_domain_baseline_or_incremental_mismatch")
        return _assessment(RawQualityStatus.INVALID, None, None, None, reasons)

    if has_interference:
        reasons.append("severe_interference_or_throttling_detected")
        return _assessment(RawQualityStatus.INVALID, None, None, None, reasons)

    drift = baseline_analysis.pre_post_drift_percent if baseline_analysis else None
    pre_cv = baseline_analysis.pre_cv_percent if baseline_analysis else None
    post_cv = baseline_analysis.post_cv_percent if baseline_analysis else None
    cvs = [v for v in (pre_cv, post_cv) if v is not None]
    max_cv = max(cvs) if cvs else None

    inc_sem = (incremental_energy.uncertainty_semantics or "").strip().lower()
    uncertainty_is_partial_or_unavailable = inc_sem in {
        "unavailable",
        "partial_baseline_only",
        "partial_gross_only",
        "partial_only",
    }

    snr: float | None = None
    if (
        not uncertainty_is_partial_or_unavailable
        and incremental_energy.uncertainty_j is not None
        and isfinite(incremental_energy.uncertainty_j)
        and incremental_energy.uncertainty_j > 0
    ):
        snr = abs(incremental_energy.joules) / incremental_energy.uncertainty_j

    if incremental_energy.joules < 0:
        reasons.append("negative_incremental_energy_retained_never_clamped")

    if drift is not None and drift > cfg.uncertain_max_drift_percent:
        reasons.append(f"baseline_drift_exceeds_hard_limit ({drift:.2f}% > {cfg.uncertain_max_drift_percent:.1f}%)")
        return _assessment(RawQualityStatus.INVALID, snr, drift, max_cv, reasons)

    if max_cv is not None and max_cv > cfg.uncertain_max_cv_percent:
        reasons.append(f"baseline_cv_exceeds_hard_limit ({max_cv:.2f}% > {cfg.uncertain_max_cv_percent:.1f}%)")
        return _assessment(RawQualityStatus.INVALID, snr, drift, max_cv, reasons)

    if not sample_interval_valid:
        reasons.append("sampling_interval_invalid")
        return _assessment(RawQualityStatus.INCONCLUSIVE, snr, drift, max_cv, reasons)

    if snr is not None and snr < cfg.min_snr_valid:
        reasons.append(f"snr_below_minimum_threshold ({snr:.2f} < {cfg.min_snr_valid:.1f})")
        return _assessment(RawQualityStatus.INCONCLUSIVE, snr, drift, max_cv, reasons)

    is_internal_uncalibrated_sensor = (
        gross_energy.kind is EnergyKind.MEASURED
        and incremental_energy.kind is not EnergyKind.MODELLED
        and not gross_energy.qualified_for_gum
    )
    inconclusive = False
    qualified = False
    if baseline_analysis is None or (drift is None and max_cv is None):
        inconclusive = True
        reasons.append("baseline_analysis_unavailable")
    if snr is None and not is_internal_uncalibrated_sensor:
        inconclusive = True
        reasons.append("incremental_uncertainty_unavailable_or_partial")
    if incremental_energy.joules < 0:
        inconclusive = True
    if gross_energy.kind is EnergyKind.MODELLED or incremental_energy.kind is EnergyKind.MODELLED:
        qualified = True
        reasons.append("modelled_or_estimated_energy_not_direct_measurement")
    if baseline.stability != "stable":
        qualified = True
        reasons.append(f"baseline_stability={baseline.stability}")
    if drift is not None and drift > cfg.valid_max_drift_percent:
        qualified = True
        reasons.append(f"moderate_baseline_drift ({drift:.2f}% in ({cfg.valid_max_drift_percent:.1f}%, {cfg.uncertain_max_drift_percent:.1f}%])")
    if max_cv is not None and max_cv > cfg.valid_max_cv_percent:
        qualified = True
        reasons.append(f"moderate_baseline_cv ({max_cv:.2f}% in ({cfg.valid_max_cv_percent:.1f}%, {cfg.uncertain_max_cv_percent:.1f}%])")
    if uses_heuristic_fallback:
        qualified = True
        reasons.append("heuristic_or_static_fallback_included")

    if inconclusive:
        raw_status = RawQualityStatus.INCONCLUSIVE
    elif qualified:
        raw_status = RawQualityStatus.QUALIFIED
    else:
        raw_status = RawQualityStatus.VALID

    return _assessment(raw_status, snr, drift, max_cv, reasons)
