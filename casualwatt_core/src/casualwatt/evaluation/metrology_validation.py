"""Metrological validation protocol, domain-safe aggregation, and leakage-free grouped CV.

Enforces:
- Strict energy domain homogeneity (never aggregates incompatible domains such as
  ``cpu_package``, ``wall_plug``, ``cloud_server``, or ``network``);
- Physical validity of predicted, observed, and interval energies (rejects non-finite,
  negative, zero-predicted, or inverted bounds);
- Nominal coverage-aware interpretation of PICP and MPIW (coverage calibration error,
  relative MPIW %, and calibration verdict);
- Validation-objective-driven grouped K-fold cross-validation via connected components
  (Union-Find) across all requested disjointness constraints (hardware, session, model,
  workload, configuration), never naive tuple concatenation;
- Per-field leakage auditing explicitly distinguishing ``audited_disjoint_fields`` from
  ``overlapping_metadata_fields``;
- Explicit separation of in-sample calibration, internal grouped CV validation, and
  strictly independent-hardware generalization (Leave-One-Hardware-Out or disjoint
  holdout hardware).
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from enum import StrEnum
import math
from typing import Any, Callable, Hashable, Mapping, Sequence

ALGORITHM_VERSION = "casualwatt-core/4.1.0"
BASELINE_PROTOCOL_VERSION = "baseline-v2"
VALIDATOR_VERSION = "deterministic-validator/4.1.0"

_DEFAULT_CORRELATION_FIELDS: tuple[str, ...] = (
    "hardware_id",
    "session_id",
    "configuration_id",
    "model_id",
    "workload_id",
)


class ValidationScope(StrEnum):
    """Explicit epistemic scope of an evaluation result."""

    IN_SAMPLE_CALIBRATION = "in_sample_calibration"
    INTERNAL_GROUPED_CV = "internal_grouped_cv"
    INTERNAL_UNGROUPED_CV = "internal_ungrouped_cv"
    INDEPENDENT_HARDWARE_GENERALIZATION = "independent_hardware_generalization"


class GroupingObjective(StrEnum):
    """Explicit validation-unit disjointness objective for grouped cross-validation."""

    BY_SESSION = "by_session"
    BY_HARDWARE = "by_hardware"
    BY_MODEL = "by_model"
    BY_WORKLOAD = "by_workload"
    BY_CONFIGURATION = "by_configuration"


_OBJECTIVE_TO_FIELDS: dict[GroupingObjective, tuple[str, ...]] = {
    GroupingObjective.BY_SESSION: ("session_id",),
    GroupingObjective.BY_HARDWARE: ("hardware_id",),
    GroupingObjective.BY_MODEL: ("model_id",),
    GroupingObjective.BY_WORKLOAD: ("workload_id",),
    GroupingObjective.BY_CONFIGURATION: ("configuration_id",),
}


def _ensure_real_finite(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a real number, got {type(value).__name__}")
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be finite")
    return val


def _normalize_domain(domain: str) -> str:
    cleaned = (domain or "").strip().lower()
    if not cleaned:
        raise ValueError("Energy domain must be a non-empty string")
    return cleaned


def _extract_field(item: object, field: str) -> Any:
    if isinstance(item, Mapping):
        return item.get(field)
    return getattr(item, field, None)


def _auto_detect_correlation_fields(dataset: Sequence[object]) -> tuple[str, ...]:
    present: list[str] = []
    for field in _DEFAULT_CORRELATION_FIELDS:
        if any(_extract_field(item, field) not in (None, "") for item in dataset):
            present.append(field)
    return tuple(present)


@dataclass(frozen=True)
class MetrologicalValidationSample:
    """Single paired energy comparison between CasualWatt and a calibrated reference wattmeter."""

    run_id: str
    casualwatt_energy_j: float
    reference_wattmeter_j: float
    domain: str = "cpu_package"

    def __post_init__(self) -> None:
        if not (self.run_id or "").strip():
            raise ValueError("run_id is required")
        cw = _ensure_real_finite(self.casualwatt_energy_j, "casualwatt_energy_j")
        ref = _ensure_real_finite(self.reference_wattmeter_j, "reference_wattmeter_j")
        if cw < 0.0:
            raise ValueError("casualwatt_energy_j must be non-negative")
        if ref <= 0.0:
            raise ValueError("reference_wattmeter_j must be strictly positive")
        _normalize_domain(self.domain)


@dataclass(frozen=True)
class MetrologicalValidationReport:
    """Summary metrics comparing CasualWatt energy readings against a physical wattmeter."""

    sample_count: int
    mean_relative_error_percent: float
    max_relative_error_percent: float
    signed_bias_j: float
    rmse_j: float
    algorithm_version: str
    baseline_protocol_version: str
    validator_version: str
    domain: str = "cpu_package"


def compute_relative_error_percent(casualwatt_j: float, reference_j: float) -> float:
    """Compute |E_cw - E_ref| / E_ref * 100. Rejects negative CasualWatt or non-positive reference."""
    cw = _ensure_real_finite(casualwatt_j, "casualwatt_j")
    ref = _ensure_real_finite(reference_j, "reference_j")
    if cw < 0.0:
        raise ValueError("CasualWatt energy must be non-negative")
    if ref <= 0.0:
        raise ValueError("Reference wattmeter energy must be strictly positive")
    return abs(cw - ref) / ref * 100.0


def evaluate_metrological_validation(
    samples: Sequence[MetrologicalValidationSample],
) -> MetrologicalValidationReport:
    """Compute relative error %, signed bias (J), and RMSE (J) on domain-homogeneous wattmeter trials."""
    if not samples:
        raise ValueError("At least one paired wattmeter sample is required")

    domains = {_normalize_domain(s.domain) for s in samples}
    if len(domains) > 1:
        raise ValueError(
            "Cannot aggregate metrological validation samples across incompatible energy domains: "
            + ", ".join(sorted(domains))
        )
    domain = next(iter(domains))

    rel_errors = [
        compute_relative_error_percent(s.casualwatt_energy_j, s.reference_wattmeter_j)
        for s in samples
    ]
    diffs = [s.casualwatt_energy_j - s.reference_wattmeter_j for s in samples]
    n = len(samples)
    signed_bias = sum(diffs) / n
    rmse = math.sqrt(sum(d * d for d in diffs) / n)

    return MetrologicalValidationReport(
        sample_count=n,
        mean_relative_error_percent=round(sum(rel_errors) / n, 4),
        max_relative_error_percent=round(max(rel_errors), 4),
        signed_bias_j=round(signed_bias, 6),
        rmse_j=round(rmse, 6),
        algorithm_version=ALGORITHM_VERSION,
        baseline_protocol_version=BASELINE_PROTOCOL_VERSION,
        validator_version=VALIDATOR_VERSION,
        domain=domain,
    )


@dataclass(frozen=True, slots=True)
class PredictionObservation:
    """Single paired energy prediction vs observed reference measurement (with optional bounds)."""

    sample_id: str
    predicted_j: float
    observed_j: float
    lower_bound_j: float | None = None
    upper_bound_j: float | None = None
    regime_label: str = "in_distribution"
    domain: str = "cloud_server"
    hardware_id: str | None = None
    session_id: str | None = None
    model_id: str | None = None
    workload_id: str | None = None
    configuration_id: str | None = None
    nominal_coverage: float | None = None


@dataclass(frozen=True, slots=True)
class RegressionValidationMetrics:
    """Statistical accuracy, bias, and sample-size-aware interval calibration metrics."""

    n_samples: int
    mae_j: float
    rmse_j: float
    mape_percent: float
    smape_percent: float
    medape_percent: float
    signed_bias_j: float
    interval_sample_count: int
    picp: float | None
    mpiw_j: float | None
    domain: str = "cloud_server"
    nominal_coverage: float | None = None
    coverage_error: float | None = None
    coverage_assessment: str = "no_intervals"
    relative_mpiw_percent: float | None = None
    interval_covered_count: int = 0
    picp_ci_lower: float | None = None
    picp_ci_upper: float | None = None
    picp_ci_confidence: float = 0.95
    picp_binomial_p_value: float | None = None
    observed_coverage_status: str = "no_intervals"
    winkler_score_j: float | None = None
    relative_winkler_score_percent: float | None = None


@dataclass(frozen=True, slots=True)
class CalibrationVsGeneralizationReport:
    """Distinguishes in-sample calibration, internal grouped CV, and independent-hardware generalization."""

    model_name: str
    n_folds: int
    calibration_metrics: RegressionValidationMetrics
    generalization_metrics: RegressionValidationMetrics
    generalization_gap_mape_percent: float
    generalization_gap_rmse_j: float
    external_observation_notes: tuple[str, ...] = ()
    validation_scope: str = ValidationScope.INTERNAL_UNGROUPED_CV.value
    grouping_strategy: str = "none"
    group_count: int | None = None
    leakage_audit_passed: bool = False
    constrained_group_fields: tuple[str, ...] = ()
    audited_disjoint_fields: tuple[str, ...] = ()
    overlapping_metadata_fields: tuple[str, ...] = ()
    nominal_coverage: float | None = None
    internal_validation_metrics: RegressionValidationMetrics | None = None
    independent_hardware_metrics: RegressionValidationMetrics | None = None
    hardware_generalization_gap_mape_percent: float | None = None
    hardware_generalization_gap_rmse_j: float | None = None


@dataclass(frozen=True, slots=True)
class IndependentHardwareGeneralizationReport:
    """Dedicated report separating calibration, internal grouped CV, and unseen-hardware generalization."""

    model_name: str
    train_hardware_ids: tuple[str, ...]
    test_hardware_ids: tuple[str, ...]
    calibration_metrics: RegressionValidationMetrics
    internal_validation_metrics: RegressionValidationMetrics | None
    independent_hardware_metrics: RegressionValidationMetrics
    hardware_generalization_gap_mape_percent: float
    hardware_generalization_gap_rmse_j: float
    validation_scope: str = ValidationScope.INDEPENDENT_HARDWARE_GENERALIZATION.value
    hardware_disjointness_verified: bool = True
    notes: tuple[str, ...] = ()


def _median(values: Sequence[float]) -> float:
    ordered = sorted(values)
    n = len(ordered)
    mid = n // 2
    if n % 2 == 1:
        return ordered[mid]
    return 0.5 * (ordered[mid - 1] + ordered[mid])


def _betacf(a: float, b: float, x: float) -> float:
    """Modified Lentz continued fraction for the regularized incomplete beta function."""
    max_iter = 200
    eps = 3.0e-12
    fpmin = 1.0e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, max_iter + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def _regularized_incomplete_beta(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta function I_x(a, b) using exact log-gamma + Lentz CF."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log(1.0 - x)
    )
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def clopper_pearson_binomial_ci(
    covered: int,
    total: int,
    *,
    confidence: float = 0.95,
) -> tuple[float, float]:
    """Exact two-sided Clopper-Pearson binomial confidence interval for coverage PICP = covered/total."""
    if isinstance(covered, bool) or isinstance(total, bool) or total <= 0 or covered < 0 or covered > total:
        raise ValueError(f"Invalid binomial counts: covered={covered}, total={total}")
    conf = _ensure_real_finite(confidence, "confidence")
    if not (0.0 < conf < 1.0):
        raise ValueError("confidence must satisfy 0 < confidence < 1")

    half_alpha = (1.0 - conf) / 2.0
    if covered == 0:
        lo = 0.0
    elif covered == total:
        lo = half_alpha ** (1.0 / total)
    else:
        a, b = float(covered), float(total - covered + 1)
        left, right = 0.0, 1.0
        for _ in range(80):
            mid = 0.5 * (left + right)
            if _regularized_incomplete_beta(a, b, mid) < half_alpha:
                left = mid
            else:
                right = mid
        lo = 0.5 * (left + right)

    if covered == total:
        hi = 1.0
    elif covered == 0:
        hi = 1.0 - (half_alpha ** (1.0 / total))
    else:
        a, b = float(covered + 1), float(total - covered)
        left, right = 0.0, 1.0
        for _ in range(80):
            mid = 0.5 * (left + right)
            if _regularized_incomplete_beta(a, b, mid) < 1.0 - half_alpha:
                left = mid
            else:
                right = mid
        hi = 0.5 * (left + right)

    return max(0.0, lo), min(1.0, hi)


def _exact_binomial_two_sided_p_value(covered: int, total: int, nominal_p: float) -> float:
    """Central exact two-sided binomial p-value for H0: p = nominal_p (dual to Clopper-Pearson CI)."""
    p_le = 1.0 if covered >= total else _regularized_incomplete_beta(float(total - covered), float(covered + 1), 1.0 - nominal_p)
    p_ge = 1.0 if covered <= 0 else _regularized_incomplete_beta(float(covered), float(total - covered + 1), nominal_p)
    return min(1.0, max(0.0, 2.0 * min(p_le, p_ge)))


def winkler_interval_score(
    lower_j: float,
    upper_j: float,
    observed_j: float,
    *,
    nominal_coverage: float,
) -> float:
    """Strictly proper Winkler / Interval Score (Gneiting & Raftery 2007, Eq. 43; lower is better).

    ``S_alpha(L, U; y) = (U - L) + (2/alpha)*(L - y)*1(y < L) + (2/alpha)*(y - U)*1(y > U)``
    where ``alpha = 1 - nominal_coverage``. Jointly rewards sharpness (small width) and
    penalizes misses proportional to distance outside the interval.
    """
    lo = _ensure_real_finite(lower_j, "lower_j")
    hi = _ensure_real_finite(upper_j, "upper_j")
    y = _ensure_real_finite(observed_j, "observed_j")
    nom = _ensure_real_finite(nominal_coverage, "nominal_coverage")
    if lo > hi:
        raise ValueError("lower_j must be <= upper_j")
    if not (0.0 < nom < 1.0):
        raise ValueError("nominal_coverage must satisfy 0 < nominal_coverage < 1")
    alpha = 1.0 - nom
    score = hi - lo
    if y < lo:
        score += (2.0 / alpha) * (lo - y)
    elif y > hi:
        score += (2.0 / alpha) * (y - hi)
    return score


def partition_observations_by_domain(
    observations: Sequence[PredictionObservation],
) -> dict[str, tuple[PredictionObservation, ...]]:
    """Stratify observations strictly by normalized energy domain without cross-domain mixing."""
    buckets: dict[str, list[PredictionObservation]] = defaultdict(list)
    for obs in observations:
        buckets[_normalize_domain(obs.domain)].append(obs)
    return {k: tuple(v) for k, v in sorted(buckets.items())}


def evaluate_prediction_metrics(
    observations: Sequence[PredictionObservation],
    *,
    nominal_coverage: float | None = None,
    require_homogeneous_domain: bool = True,
    picp_ci_confidence: float = 0.95,
) -> RegressionValidationMetrics:
    """Compute point-error, PICP (with exact Clopper-Pearson binomial CI), MPIW, and Winkler score.

    Separates:
    - **Observed empirical coverage** (`interval_covered_count`, `picp`, `observed_coverage_status`)
    - **Statistical calibration verdict** (`coverage_assessment`), derived from the exact
      Clopper-Pearson binomial CI and its precision (never a fixed sample-size-blind +/-5% threshold):
        * ``"under_covering"``: ``picp_ci_upper < nominal_coverage`` (statistically significant under-coverage)
        * ``"over_conservative"``: ``picp_ci_lower > nominal_coverage`` (statistically significant over-coverage)
        * ``"well_calibrated"``: nominal inside binomial CI AND CI width <= 0.10 (tight precision)
        * ``"consistent_with_nominal_limited_power"``: nominal inside CI AND 0.10 < CI width <= 0.25
        * ``"insufficient_sample_evidence"``: nominal inside CI AND CI width > 0.25 (e.g. 5/5 -> CI [0.48, 1.00])
    - **Joint sharpness & coverage score** (`winkler_score_j`, `relative_winkler_score_percent`).

    Rejects:
    - incompatible energy domains (when ``require_homogeneous_domain=True``);
    - non-finite, negative, or non-positive predicted or observed energies;
    - half-specified, negative, zero-upper, or inverted prediction intervals;
    - invalid or conflicting nominal coverage levels (must satisfy ``0 < nominal_coverage < 1``).
    """
    if not observations:
        raise ValueError("At least one PredictionObservation is required")

    ci_conf = _ensure_real_finite(picp_ci_confidence, "picp_ci_confidence")
    if not (0.0 < ci_conf < 1.0):
        raise ValueError("picp_ci_confidence must satisfy 0 < picp_ci_confidence < 1")

    domains = {_normalize_domain(obs.domain) for obs in observations}
    if require_homogeneous_domain and len(domains) > 1:
        raise ValueError(
            "Cannot aggregate prediction observations across incompatible energy domains: "
            + ", ".join(sorted(domains))
        )
    domain_label = next(iter(domains)) if len(domains) == 1 else "+".join(sorted(domains))

    resolved_nominal = nominal_coverage
    if resolved_nominal is not None:
        resolved_nominal = _ensure_real_finite(resolved_nominal, "nominal_coverage")
        if not (0.0 < resolved_nominal < 1.0):
            raise ValueError("nominal_coverage must satisfy 0 < nominal_coverage < 1")

    obs_nominals: set[float] = set()
    abs_errors: list[float] = []
    sq_errors: list[float] = []
    signed_errors: list[float] = []
    apes: list[float] = []
    smapes: list[float] = []
    interval_hits = 0
    interval_records: list[tuple[float, float, float]] = []  # (lo, hi, actual)
    interval_widths: list[float] = []
    rel_interval_widths: list[float] = []

    for obs in observations:
        pred = _ensure_real_finite(obs.predicted_j, f"predicted_j[{obs.sample_id}]")
        actual = _ensure_real_finite(obs.observed_j, f"observed_j[{obs.sample_id}]")
        if pred <= 0.0:
            raise ValueError(
                f"Predicted energy must be strictly positive (physically valid) in observation {obs.sample_id!r}, got {pred}"
            )
        if actual <= 0.0:
            raise ValueError(
                f"Observed energy must be strictly positive in observation {obs.sample_id!r}, got {actual}"
            )

        err = pred - actual
        abs_err = abs(err)
        abs_errors.append(abs_err)
        sq_errors.append(err * err)
        signed_errors.append(err)
        apes.append((abs_err / actual) * 100.0)
        denom = abs(pred) + abs(actual)
        smapes.append((2.0 * abs_err / denom) * 100.0 if denom > 0.0 else 0.0)

        if (obs.lower_bound_j is None) != (obs.upper_bound_j is None):
            raise ValueError(
                f"Both lower_bound_j and upper_bound_j must be present together in observation {obs.sample_id!r}"
            )
        if obs.lower_bound_j is not None and obs.upper_bound_j is not None:
            lo = _ensure_real_finite(obs.lower_bound_j, f"lower_bound_j[{obs.sample_id}]")
            hi = _ensure_real_finite(obs.upper_bound_j, f"upper_bound_j[{obs.sample_id}]")
            if lo < 0.0 or hi <= 0.0:
                raise ValueError(
                    f"Prediction interval bounds must satisfy lower >= 0 and upper > 0 in observation {obs.sample_id!r}"
                )
            if lo > hi:
                raise ValueError(f"Invalid prediction interval (lo > hi) in observation {obs.sample_id!r}")
            width = hi - lo
            interval_records.append((lo, hi, actual))
            interval_widths.append(width)
            rel_interval_widths.append((width / actual) * 100.0)
            if lo <= actual <= hi:
                interval_hits += 1
            if obs.nominal_coverage is not None:
                nc = _ensure_real_finite(obs.nominal_coverage, f"nominal_coverage[{obs.sample_id}]")
                if not (0.0 < nc < 1.0):
                    raise ValueError(f"nominal_coverage must be in (0, 1) in observation {obs.sample_id!r}")
                obs_nominals.add(round(nc, 6))

    if obs_nominals:
        if len(obs_nominals) > 1:
            raise ValueError(
                "Cannot aggregate intervals with heterogeneous nominal coverage levels: "
                + ", ".join(str(x) for x in sorted(obs_nominals))
            )
        obs_nom = next(iter(obs_nominals))
        if resolved_nominal is not None and abs(resolved_nominal - obs_nom) > 1e-6:
            raise ValueError(
                f"Provided nominal_coverage ({resolved_nominal}) conflicts with observation nominal_coverage ({obs_nom})"
            )
        resolved_nominal = obs_nom

    n = len(observations)
    interval_n = len(interval_widths)
    picp_raw = (interval_hits / interval_n) if interval_n > 0 else None
    picp = round(picp_raw, 4) if picp_raw is not None else None
    mpiw = round(sum(interval_widths) / interval_n, 6) if interval_n > 0 else None
    rel_mpiw = round(sum(rel_interval_widths) / interval_n, 4) if interval_n > 0 else None

    picp_ci_lower: float | None = None
    picp_ci_upper: float | None = None
    picp_p_value: float | None = None
    winkler_mean: float | None = None
    rel_winkler_mean: float | None = None
    coverage_error: float | None = None

    if interval_n > 0:
        ci_lo_raw, ci_hi_raw = clopper_pearson_binomial_ci(interval_hits, interval_n, confidence=ci_conf)
        picp_ci_lower = round(ci_lo_raw, 4)
        picp_ci_upper = round(ci_hi_raw, 4)
    else:
        ci_lo_raw, ci_hi_raw = None, None

    if picp_raw is None:
        observed_coverage_status = "no_intervals"
        coverage_assessment = "no_intervals"
    elif resolved_nominal is None:
        observed_coverage_status = "nominal_coverage_unspecified"
        coverage_assessment = "nominal_coverage_unspecified"
    else:
        assert ci_lo_raw is not None and ci_hi_raw is not None
        raw_err = picp_raw - resolved_nominal
        coverage_error = round(raw_err, 4)

        # 1. Purely descriptive observed empirical coverage vs nominal
        if abs(raw_err) <= 1e-6:
            observed_coverage_status = "at_nominal"
        elif raw_err < 0.0:
            observed_coverage_status = "below_nominal"
        else:
            observed_coverage_status = "above_nominal"

        # 2. Sample-size-aware statistical calibration verdict via exact Clopper-Pearson CI
        p_val_raw = _exact_binomial_two_sided_p_value(interval_hits, interval_n, resolved_nominal)
        picp_p_value = round(p_val_raw, 6) if p_val_raw >= 1e-6 else p_val_raw
        ci_width = ci_hi_raw - ci_lo_raw
        if ci_hi_raw < resolved_nominal:
            coverage_assessment = "under_covering"
        elif ci_lo_raw > resolved_nominal:
            coverage_assessment = "over_conservative"
        elif ci_width <= 0.10:
            coverage_assessment = "well_calibrated"
        elif ci_width <= 0.25:
            coverage_assessment = "consistent_with_nominal_limited_power"
        else:
            coverage_assessment = "insufficient_sample_evidence"

        # 3. Winkler / Interval Score (joint sharpness + miss penalty)
        winkler_scores = [
            winkler_interval_score(lo, hi, actual, nominal_coverage=resolved_nominal)
            for lo, hi, actual in interval_records
        ]
        rel_winkler_scores = [
            (ws / actual) * 100.0
            for ws, (_, _, actual) in zip(winkler_scores, interval_records)
        ]
        winkler_mean = round(sum(winkler_scores) / interval_n, 6)
        rel_winkler_mean = round(sum(rel_winkler_scores) / interval_n, 4)

    return RegressionValidationMetrics(
        n_samples=n,
        mae_j=round(sum(abs_errors) / n, 6),
        rmse_j=round(math.sqrt(sum(sq_errors) / n), 6),
        mape_percent=round(sum(apes) / n, 4),
        smape_percent=round(sum(smapes) / n, 4),
        medape_percent=round(_median(apes), 4),
        signed_bias_j=round(sum(signed_errors) / n, 6),
        interval_sample_count=interval_n,
        picp=picp,
        mpiw_j=mpiw,
        domain=domain_label,
        nominal_coverage=resolved_nominal,
        coverage_error=coverage_error,
        coverage_assessment=coverage_assessment,
        relative_mpiw_percent=rel_mpiw,
        interval_covered_count=interval_hits,
        picp_ci_lower=picp_ci_lower,
        picp_ci_upper=picp_ci_upper,
        picp_ci_confidence=ci_conf,
        picp_binomial_p_value=picp_p_value,
        observed_coverage_status=observed_coverage_status,
        winkler_score_j=winkler_mean,
        relative_winkler_score_percent=rel_winkler_mean,
    )


def _resolve_group_fields(
    group_by: Sequence[str | GroupingObjective] | GroupingObjective | str | None,
) -> tuple[str, ...]:
    """Normalize a GroupingObjective, field name, or sequence of constraints into ordered unique field names."""
    if group_by is None:
        return ()

    raw_items: list[str | GroupingObjective]
    if isinstance(group_by, (GroupingObjective, str)):
        raw_items = [group_by]
    else:
        raw_items = list(group_by)

    if not raw_items:
        raise ValueError("group_by cannot be empty when specified")

    resolved: list[str] = []
    seen: set[str] = set()
    for entry in raw_items:
        if isinstance(entry, GroupingObjective):
            expanded = _OBJECTIVE_TO_FIELDS[entry]
        elif isinstance(entry, str):
            cleaned = entry.strip()
            if not cleaned:
                raise ValueError("group_by field names must be non-empty strings")
            try:
                objective = GroupingObjective(cleaned)
                expanded = _OBJECTIVE_TO_FIELDS[objective]
            except ValueError:
                expanded = (cleaned,)
        else:
            raise ValueError(f"Unsupported group_by entry type: {type(entry).__name__}")

        for field in expanded:
            if field not in seen:
                seen.add(field)
                resolved.append(field)

    return tuple(resolved)


def _build_connected_component_keys(
    dataset: Sequence[object],
    fields: tuple[str, ...],
    *,
    require_all_present: bool = True,
) -> list[int]:
    """Build atomic CV groups as connected components across all shared field relations (Union-Find).

    Unlike composite tuple keys ``(f1, f2, ...)``, connected components guarantee that if
    two rows share ANY constrained field value (e.g., same ``session_id`` OR same
    ``configuration_id``), they—and all transitively connected rows—are placed in the exact
    same component so ZERO overlap can occur on ANY constrained field across folds.
    """
    n = len(dataset)
    parent = list(range(n))
    rank = [0] * n

    def _find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def _union(a: int, b: int) -> None:
        ra, rb = _find(a), _find(b)
        if ra == rb:
            return
        if rank[ra] < rank[rb]:
            parent[ra] = rb
        elif rank[ra] > rank[rb]:
            parent[rb] = ra
        else:
            parent[rb] = ra
            rank[ra] += 1

    for field in fields:
        first_seen: dict[Hashable, int] = {}
        for idx, item in enumerate(dataset):
            val = _extract_field(item, field)
            if val in (None, ""):
                if require_all_present:
                    raise ValueError(
                        f"Item at index {idx} is missing required grouping constraint field {field!r}"
                    )
                continue
            prev_idx = first_seen.get(val)
            if prev_idx is None:
                first_seen[val] = idx
            else:
                _union(prev_idx, idx)

    root_to_cid: dict[int, int] = {}
    keys: list[int] = []
    for idx in range(n):
        root = _find(idx)
        cid = root_to_cid.get(root)
        if cid is None:
            cid = len(root_to_cid)
            root_to_cid[root] = cid
        keys.append(cid)
    return keys


def _build_grouped_folds_from_keys(
    keys_per_item: Sequence[Hashable],
    n_folds: int,
    *,
    constraint_label: str = "",
) -> list[list[int]]:
    """Deterministic greedy balanced GroupKFold from precomputed atomic group keys."""
    groups: dict[Hashable, list[int]] = defaultdict(list)
    for idx, key in enumerate(keys_per_item):
        if key is None:
            raise ValueError(f"Group key cannot be None for dataset index {idx}")
        groups[key].append(idx)

    if len(groups) < n_folds:
        detail = f" under constraints {constraint_label}" if constraint_label else ""
        raise ValueError(
            f"Grouped CV requires at least n_folds ({n_folds}) distinct connected groups{detail}, "
            f"found {len(groups)}. Specify an explicit validation objective via group_by "
            f"(e.g., GroupingObjective.BY_SESSION, BY_HARDWARE, BY_MODEL, BY_WORKLOAD, BY_CONFIGURATION) "
            f"matching the independent units available in the dataset."
        )

    # Sort descending by group size, deterministic tie-break by repr(key)
    ordered_groups = sorted(groups.items(), key=lambda kv: (-len(kv[1]), repr(kv[0])))
    folds: list[list[int]] = [[] for _ in range(n_folds)]
    for _key, indices in ordered_groups:
        target_fold = min(range(n_folds), key=lambda f: len(folds[f]))
        folds[target_fold].extend(indices)

    for f in folds:
        f.sort()
    return folds


def _audit_fold_disjointness(
    dataset: Sequence[object],
    folds: Sequence[Sequence[int]],
    constrained_fields: tuple[str, ...],
) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """Audit every constrained and known metadata field for train/test overlap across all folds.

    Returns ``(audited_disjoint_fields, overlapping_metadata_fields)``.
    Raises ``RuntimeError`` if any field in ``constrained_fields`` leaks between train and test.
    """
    n = len(dataset)
    fields_to_check: list[str] = list(constrained_fields)
    for field in _DEFAULT_CORRELATION_FIELDS:
        if field not in fields_to_check:
            fields_to_check.append(field)

    disjoint_fields: list[str] = []
    overlapping_fields: list[str] = []

    for field in fields_to_check:
        values_per_idx = [_extract_field(item, field) for item in dataset]
        has_any_value = any(v not in (None, "") for v in values_per_idx)
        if not has_any_value:
            continue

        leaked_values: set[str] = set()
        for test_indices in folds:
            test_set = set(test_indices)
            train_vals = {
                values_per_idx[i]
                for i in range(n)
                if i not in test_set and values_per_idx[i] not in (None, "")
            }
            test_vals = {
                values_per_idx[i]
                for i in test_indices
                if values_per_idx[i] not in (None, "")
            }
            overlap = train_vals & test_vals
            if overlap:
                leaked_values.update(str(v) for v in overlap)

        if leaked_values:
            if field in constrained_fields:
                raise RuntimeError(
                    f"Grouped CV invariant violated: constrained field {field!r} leaked across folds "
                    f"(overlapping values: {sorted(leaked_values)})"
                )
            overlapping_fields.append(field)
        else:
            disjoint_fields.append(field)

    return tuple(disjoint_fields), tuple(overlapping_fields)


def cross_validate_k_fold(
    model_name: str,
    dataset: Sequence[object],
    *,
    n_folds: int,
    fit_fn: Callable[[list[Any]], Any],
    predict_fn: Callable[[Any, Any], PredictionObservation],
    external_observation_notes: Sequence[str] = (),
    group_key_fn: Callable[[Any], Hashable] | None = None,
    group_by: Sequence[str | GroupingObjective] | GroupingObjective | str | None = None,
    require_grouped: bool = False,
    nominal_coverage: float | None = None,
    independent_hardware_dataset: Sequence[object] | None = None,
    hardware_key_fn: Callable[[Any], Hashable] | None = None,
) -> CalibrationVsGeneralizationReport:
    """Evaluate in-sample calibration vs leakage-free connected-component grouped CV and optional unseen hardware.

    Leakage prevention:
    - If ``group_by`` is provided (as a ``GroupingObjective``, field name, or sequence of
      field names), rows sharing ANY value on ANY constrained field are merged into the same
      connected component via Union-Find so zero train/test overlap occurs on every
      constrained field simultaneously.
    - If ``group_key_fn`` is provided, rows sharing the returned key are assigned atomically
      to the same fold.
    - If neither is provided, dataset items are inspected for correlation attributes/keys
      (``hardware_id``, ``session_id``, ``configuration_id``, ``model_id``, ``workload_id``).
      When found, connected-component grouping across all detected fields is enforced
      (failing closed if all rows collapse into fewer than ``n_folds`` components so an
      explicit validation objective must be selected).
    - Every run performs a per-field leakage audit reporting both
      ``audited_disjoint_fields`` and ``overlapping_metadata_fields`` so session-level CV
      never silently masquerades as hardware-level or workload-level generalization.
    """
    n = len(dataset)
    if n_folds < 2 or n_folds > n:
        raise ValueError(f"n_folds ({n_folds}) must satisfy 2 <= n_folds <= len(dataset) ({n})")

    if group_key_fn is not None and group_by is not None:
        raise ValueError("Specify either group_key_fn or group_by, not both")

    grouping_strategy = "none"
    constrained_fields: tuple[str, ...] = ()
    item_keys: list[Hashable] = []
    is_grouped = False

    if group_key_fn is not None:
        grouping_strategy = "custom_group_key_fn"
        item_keys = [group_key_fn(item) for item in dataset]
        is_grouped = True
    elif group_by is not None:
        constrained_fields = _resolve_group_fields(group_by)
        grouping_strategy = "connected_components:" + "+".join(constrained_fields)
        item_keys = list(_build_connected_component_keys(dataset, constrained_fields, require_all_present=True))
        is_grouped = True
    else:
        detected = _auto_detect_correlation_fields(dataset)
        if detected:
            constrained_fields = detected
            grouping_strategy = "auto_connected_components:" + "+".join(detected)
            item_keys = list(_build_connected_component_keys(dataset, detected, require_all_present=False))
            is_grouped = True
        elif require_grouped:
            raise ValueError(
                "Grouped CV required, but neither group_key_fn, group_by, nor correlation metadata "
                f"({_DEFAULT_CORRELATION_FIELDS}) were found on dataset items"
            )

    # 1. In-sample calibration fit
    full_model = fit_fn(list(dataset))
    cal_observations: list[PredictionObservation] = [predict_fn(full_model, item) for item in dataset]
    cal_metrics = evaluate_prediction_metrics(cal_observations, nominal_coverage=nominal_coverage)

    # 2. Internal cross-validation (connected-component grouped whenever grouping constraints exist)
    group_count: int | None = None
    leakage_audit_passed = False
    if is_grouped:
        constraint_label = str(constrained_fields) if constrained_fields else "custom_group_key_fn"
        folds = _build_grouped_folds_from_keys(item_keys, n_folds, constraint_label=constraint_label)
        group_count = len(set(item_keys))
        validation_scope = ValidationScope.INTERNAL_GROUPED_CV.value
    else:
        folds = [[] for _ in range(n_folds)]
        for idx in range(n):
            folds[idx % n_folds].append(idx)
        validation_scope = ValidationScope.INTERNAL_UNGROUPED_CV.value

    # Per-field leakage audit across all folds BEFORE model fitting
    audited_disjoint_fields, overlapping_metadata_fields = _audit_fold_disjointness(
        dataset, folds, constrained_fields
    )

    oos_observations: list[PredictionObservation] = []
    for test_indices in folds:
        test_set = set(test_indices)
        train_indices = [i for i in range(n) if i not in test_set]
        if is_grouped:
            train_groups = {item_keys[i] for i in train_indices}
            test_groups = {item_keys[i] for i in test_indices}
            if not train_groups.isdisjoint(test_groups):
                raise RuntimeError("Grouped CV invariant violated: group overlap between train and test")
        train_items = [dataset[i] for i in train_indices]
        fold_model = fit_fn(train_items)
        for idx in test_indices:
            oos_observations.append(predict_fn(fold_model, dataset[idx]))

    if is_grouped:
        leakage_audit_passed = True

    internal_metrics = evaluate_prediction_metrics(oos_observations, nominal_coverage=nominal_coverage)

    # 3. Optional independent unseen-hardware generalization
    hw_metrics: RegressionValidationMetrics | None = None
    hw_gap_mape: float | None = None
    hw_gap_rmse: float | None = None
    notes = list(external_observation_notes)
    if not is_grouped:
        notes.append(
            "WARNING: ungrouped internal CV performed (no hardware/session/config group key provided); "
            "correlation leakage cannot be ruled out."
        )
    elif overlapping_metadata_fields:
        notes.append(
            "NON_CONSTRAINED_METADATA_OVERLAP_ACROSS_FOLDS:"
            + ",".join(overlapping_metadata_fields)
            + " (disjointness verified only on audited_disjoint_fields="
            + ",".join(audited_disjoint_fields)
            + ")."
        )

    if independent_hardware_dataset is not None:
        if not independent_hardware_dataset:
            raise ValueError("independent_hardware_dataset must be non-empty when provided")
        hw_extractor = hardware_key_fn or (lambda item: _extract_field(item, "hardware_id"))
        train_hws = {hw_extractor(item) for item in dataset}
        test_hws = {hw_extractor(item) for item in independent_hardware_dataset}
        if None in train_hws or "" in train_hws or None in test_hws or "" in test_hws:
            raise ValueError("All items must expose non-empty hardware_id (or hardware_key_fn) for hardware generalization")
        overlap = train_hws & test_hws
        if overlap:
            raise ValueError(
                f"Hardware leakage detected between training and independent holdout sets: {sorted(map(str, overlap))}"
            )
        hw_obs = [predict_fn(full_model, item) for item in independent_hardware_dataset]
        hw_metrics = evaluate_prediction_metrics(hw_obs, nominal_coverage=nominal_coverage)
        if hw_metrics.domain != cal_metrics.domain:
            raise ValueError(
                f"Independent hardware holdout domain ({hw_metrics.domain}) differs from calibration domain ({cal_metrics.domain})"
            )
        hw_gap_mape = round(hw_metrics.mape_percent - cal_metrics.mape_percent, 4)
        hw_gap_rmse = round(hw_metrics.rmse_j - cal_metrics.rmse_j, 6)
        validation_scope = ValidationScope.INDEPENDENT_HARDWARE_GENERALIZATION.value

    return CalibrationVsGeneralizationReport(
        model_name=model_name,
        n_folds=n_folds,
        calibration_metrics=cal_metrics,
        generalization_metrics=internal_metrics,
        generalization_gap_mape_percent=round(
            internal_metrics.mape_percent - cal_metrics.mape_percent, 4
        ),
        generalization_gap_rmse_j=round(internal_metrics.rmse_j - cal_metrics.rmse_j, 6),
        external_observation_notes=tuple(notes),
        validation_scope=validation_scope,
        grouping_strategy=grouping_strategy,
        group_count=group_count,
        leakage_audit_passed=leakage_audit_passed,
        constrained_group_fields=constrained_fields,
        audited_disjoint_fields=audited_disjoint_fields,
        overlapping_metadata_fields=overlapping_metadata_fields,
        nominal_coverage=internal_metrics.nominal_coverage,
        internal_validation_metrics=internal_metrics,
        independent_hardware_metrics=hw_metrics,
        hardware_generalization_gap_mape_percent=hw_gap_mape,
        hardware_generalization_gap_rmse_j=hw_gap_rmse,
    )


def cross_validate_grouped(
    model_name: str,
    dataset: Sequence[object],
    *,
    n_folds: int,
    fit_fn: Callable[[list[Any]], Any],
    predict_fn: Callable[[Any, Any], PredictionObservation],
    group_by: Sequence[str | GroupingObjective] | GroupingObjective | str = GroupingObjective.BY_SESSION,
    group_key_fn: Callable[[Any], Hashable] | None = None,
    nominal_coverage: float | None = None,
    external_observation_notes: Sequence[str] = (),
) -> CalibrationVsGeneralizationReport:
    """Explicit objective-driven grouped K-fold validation using connected components.

    Defaults to ``GroupingObjective.BY_SESSION`` (zero session overlap across folds).
    To enforce disjointness across hardware, models, workloads, or multiple dimensions
    simultaneously, pass a ``GroupingObjective`` (e.g. ``GroupingObjective.BY_HARDWARE``)
    or a tuple of field names (e.g. ``("session_id", "configuration_id")``), which merges
    all rows sharing any constrained value into atomic connected components.
    """
    return cross_validate_k_fold(
        model_name,
        dataset,
        n_folds=n_folds,
        fit_fn=fit_fn,
        predict_fn=predict_fn,
        group_by=None if group_key_fn is not None else group_by,
        group_key_fn=group_key_fn,
        require_grouped=True,
        nominal_coverage=nominal_coverage,
        external_observation_notes=external_observation_notes,
    )


def evaluate_independent_hardware_generalization(
    model_name: str,
    train_dataset: Sequence[object],
    holdout_hardware_dataset: Sequence[object],
    *,
    fit_fn: Callable[[list[Any]], Any],
    predict_fn: Callable[[Any, Any], PredictionObservation],
    hardware_key_fn: Callable[[Any], Hashable] | None = None,
    internal_group_by: Sequence[str | GroupingObjective] | GroupingObjective | str | None = (
        "session_id",
        "configuration_id",
    ),
    internal_n_folds: int | None = None,
    nominal_coverage: float | None = None,
    notes: Sequence[str] = (),
) -> IndependentHardwareGeneralizationReport:
    """Evaluate strictly unseen-hardware generalization separately from calibration & internal CV."""
    if not train_dataset or not holdout_hardware_dataset:
        raise ValueError("Both train_dataset and holdout_hardware_dataset must be non-empty")

    hw_fn = hardware_key_fn or (lambda item: _extract_field(item, "hardware_id"))
    train_hws = {hw_fn(item) for item in train_dataset}
    test_hws = {hw_fn(item) for item in holdout_hardware_dataset}
    if any(h in (None, "") for h in train_hws | test_hws):
        raise ValueError("Every item must specify a non-empty hardware identifier")
    overlap = train_hws & test_hws
    if overlap:
        raise ValueError(
            f"Independent hardware generalization requires disjoint hardware sets; overlap: {sorted(map(str, overlap))}"
        )

    full_model = fit_fn(list(train_dataset))
    cal_obs = [predict_fn(full_model, item) for item in train_dataset]
    cal_metrics = evaluate_prediction_metrics(cal_obs, nominal_coverage=nominal_coverage)

    internal_metrics: RegressionValidationMetrics | None = None
    if internal_n_folds is not None:
        internal_rep = cross_validate_k_fold(
            model_name,
            train_dataset,
            n_folds=internal_n_folds,
            fit_fn=fit_fn,
            predict_fn=predict_fn,
            group_by=internal_group_by,
            require_grouped=bool(internal_group_by),
            nominal_coverage=nominal_coverage,
        )
        internal_metrics = internal_rep.internal_validation_metrics

    hw_obs = [predict_fn(full_model, item) for item in holdout_hardware_dataset]
    hw_metrics = evaluate_prediction_metrics(hw_obs, nominal_coverage=nominal_coverage)
    if hw_metrics.domain != cal_metrics.domain:
        raise ValueError(
            f"Domain mismatch between training ({cal_metrics.domain}) and unseen hardware ({hw_metrics.domain})"
        )

    return IndependentHardwareGeneralizationReport(
        model_name=model_name,
        train_hardware_ids=tuple(sorted(map(str, train_hws))),
        test_hardware_ids=tuple(sorted(map(str, test_hws))),
        calibration_metrics=cal_metrics,
        internal_validation_metrics=internal_metrics,
        independent_hardware_metrics=hw_metrics,
        hardware_generalization_gap_mape_percent=round(
            hw_metrics.mape_percent - cal_metrics.mape_percent, 4
        ),
        hardware_generalization_gap_rmse_j=round(hw_metrics.rmse_j - cal_metrics.rmse_j, 6),
        notes=tuple(notes),
    )
