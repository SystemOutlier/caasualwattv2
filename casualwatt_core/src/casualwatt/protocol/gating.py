"""Granular 5-state metrological quality gate with 3-state UI badge mapping and GUM RSS."""
from __future__ import annotations

from dataclasses import dataclass
from math import hypot, isfinite

from ..domain import (
    BaselineAnalysisEvidence,
    BaselineSnapshot,
    EnergyQuantity,
    QualityAssessment,
    QualityVerdict,
    RawQualityStatus,
    map_raw_status_to_ui_badge,
)


@dataclass(frozen=True, slots=True)
class MetrologicalGateConfig:
    """Frozen thresholds per Section 9/11 of Misurazione_Energetica_Software_e_AI.md."""

    valid_max_cv_percent: float = 5.0
    uncertain_max_cv_percent: float = 10.0
    valid_max_drift_percent: float = 5.0
    uncertain_max_drift_percent: float = 15.0
    min_snr_valid: float = 3.0
    min_duration_s: float = 0.01

    def __post_init__(self) -> None:
        if self.valid_max_cv_percent <= 0 or self.uncertain_max_cv_percent < self.valid_max_cv_percent:
            raise ValueError("invalid CV thresholds")
        if self.valid_max_drift_percent <= 0 or self.uncertain_max_drift_percent < self.valid_max_drift_percent:
            raise ValueError("invalid drift thresholds")
        if self.min_snr_valid <= 0:
            raise ValueError("min_snr_valid must be positive")


def propagate_incremental_uncertainty_j(
    *,
    gross_uncertainty_j: float | None,
    baseline_uncertainty_w: float | None,
    duration_s: float,
) -> float | None:
    """Propagate independent gross and baseline uncertainties via GUM RSS."""
    if not isfinite(duration_s) or duration_s <= 0:
        return None
    terms: list[float] = []
    if gross_uncertainty_j is not None and isfinite(gross_uncertainty_j):
        terms.append(abs(float(gross_uncertainty_j)))
    if baseline_uncertainty_w is not None and isfinite(baseline_uncertainty_w):
        terms.append(abs(float(baseline_uncertainty_w)) * duration_s)
    if not terms:
        return None
    if len(terms) == 1:
        return terms[0]
    return hypot(terms[0], terms[1])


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
    config: MetrologicalGateConfig | None = None,
) -> QualityAssessment:
    """Evaluate 5-state raw_status and map to 3-state UI badge (VALID/UNCERTAIN/UNAVAILABLE)."""
    cfg = config or MetrologicalGateConfig()
    reasons: list[str] = []

    if sensor_resolution_violated:
        reasons.append("window_below_sensor_resolution")
        return _assessment(RawQualityStatus.UNAVAILABLE, None, None, None, reasons)

    if gross_energy is None or duration_s is None or duration_s < cfg.min_duration_s:
        reasons.append("gross_energy_or_duration_unavailable")
        return _assessment(RawQualityStatus.UNAVAILABLE, None, None, None, reasons)

    if baseline is None or incremental_energy is None:
        reasons.append("baseline_or_incremental_unavailable")
        return _assessment(RawQualityStatus.UNAVAILABLE, None, None, None, reasons)

    if has_interference:
        reasons.append("severe_interference_or_throttling_detected")
        return _assessment(RawQualityStatus.INVALID, None, None, None, reasons)

    drift = baseline_analysis.pre_post_drift_percent if baseline_analysis else None
    pre_cv = baseline_analysis.pre_cv_percent if baseline_analysis else None
    post_cv = baseline_analysis.post_cv_percent if baseline_analysis else None
    cvs = [v for v in (pre_cv, post_cv) if v is not None]
    max_cv = max(cvs) if cvs else None

    snr: float | None = None
    if incremental_energy.uncertainty_j is not None and incremental_energy.uncertainty_j > 0:
        snr = abs(incremental_energy.joules) / incremental_energy.uncertainty_j

    if incremental_energy.joules < 0:
        reasons.append("negative_incremental_energy_retained_never_clamped")

    if drift is not None and drift > cfg.uncertain_max_drift_percent:
        reasons.append(f"baseline_drift_exceeds_hard_limit ({drift:.2f}% > {cfg.uncertain_max_drift_percent:.1f}%)")
        return _assessment(RawQualityStatus.INVALID, snr, drift, max_cv, reasons)

    if max_cv is not None and max_cv > cfg.uncertain_max_cv_percent:
        reasons.append(f"baseline_cv_exceeds_hard_limit ({max_cv:.2f}% > {cfg.uncertain_max_cv_percent:.1f}%)")
        return _assessment(RawQualityStatus.INVALID, snr, drift, max_cv, reasons)

    if snr is not None and snr < cfg.min_snr_valid:
        reasons.append(f"snr_below_minimum_threshold ({snr:.2f} < {cfg.min_snr_valid:.1f})")
        return _assessment(RawQualityStatus.INCONCLUSIVE, snr, drift, max_cv, reasons)

    inconclusive = False
    qualified = False
    if incremental_energy.joules < 0:
        inconclusive = True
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
