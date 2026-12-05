"""Metrological validation protocol, domain-safe aggregation, and leakage-free grouped CV.

Enforces:
- Strict energy domain homogeneity (never aggregates incompatible domains such as
  ``cpu_package``, ``wall_plug``, ``cloud_server``, or ``network``);
- Physical validity of predicted, observed, and interval energies (rejects non-finite,
  negative, zero-predicted, or inverted bounds);
- Nominal coverage-aware interpretation of PICP and MPIW (coverage calibration error,
  relative MPIW %, and calibration verdict);
- Leakage-free grouped K-fold cross-validation across hardware, sessions, models,
  workloads, and experimental configurations;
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
    """Statistical accuracy, bias, and nominal-coverage-aware interval metrics for energy estimators."""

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
) -> RegressionValidationMetrics:
    """Compute MAE, RMSE, MAPE, sMAPE, MedAPE, signed bias, PICP, MPIW, and coverage calibration.

    Rejects:
    - incompatible energy domains (when ``require_homogeneous_domain=True``);
    - non-finite, negative, or non-positive predicted or observed energies;
    - half-specified, negative, zero-upper, or inverted prediction intervals;
    - invalid or conflicting nominal coverage levels (must satisfy ``0 < nominal_coverage < 1``).
    """
    if not observations:
        raise ValueError("At least one PredictionObservation is required")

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
    picp = round(interval_hits / interval_n, 4) if interval_n > 0 else None
    mpiw = round(sum(interval_widths) / interval_n, 6) if interval_n > 0 else None
    rel_mpiw = round(sum(rel_interval_widths) / interval_n, 4) if interval_n > 0 else None

    coverage_error: float | None = None
    if picp is None:
        coverage_assessment = "no_intervals"
    elif resolved_nominal is None:
        coverage_assessment = "nominal_coverage_unspecified"
    else:
        coverage_error = round(picp - resolved_nominal, 4)
        if abs(coverage_error) <= 0.05:
            coverage_assessment = "well_calibrated"
        elif coverage_error < -0.05:
            coverage_assessment = "under_covering"
        else:
            coverage_assessment = "over_conservative"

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
    )


def _build_grouped_folds(
    dataset: Sequence[object],
    n_folds: int,
    group_key_fn: Callable[[object], Hashable],
) -> tuple[list[list[int]], list[Hashable]]:
    """Deterministic greedy balanced GroupKFold with zero group overlap across folds."""
    groups: dict[Hashable, list[int]] = defaultdict(list)
    keys_per_item: list[Hashable] = []
    for idx, item in enumerate(dataset):
        key = group_key_fn(item)
        if key is None:
            raise ValueError(f"Group key cannot be None for dataset index {idx}")
        groups[key].append(idx)
        keys_per_item.append(key)

    if len(groups) < n_folds:
        raise ValueError(
            f"Grouped CV requires at least n_folds ({n_folds}) distinct groups, found {len(groups)}"
        )

    # Sort descending by group size, deterministic tie-break by repr(key)
    ordered_groups = sorted(groups.items(), key=lambda kv: (-len(kv[1]), repr(kv[0])))
    folds: list[list[int]] = [[] for _ in range(n_folds)]
    for _key, indices in ordered_groups:
        target_fold = min(range(n_folds), key=lambda f: len(folds[f]))
        folds[target_fold].extend(indices)

    for f in folds:
        f.sort()
    return folds, keys_per_item


def cross_validate_k_fold(
    model_name: str,
    dataset: Sequence[object],
    *,
    n_folds: int,
    fit_fn: Callable[[list[Any]], Any],
    predict_fn: Callable[[Any, Any], PredictionObservation],
    external_observation_notes: Sequence[str] = (),
    group_key_fn: Callable[[Any], Hashable] | None = None,
    group_by: Sequence[str] | None = None,
    require_grouped: bool = False,
    nominal_coverage: float | None = None,
    independent_hardware_dataset: Sequence[object] | None = None,
    hardware_key_fn: Callable[[Any], Hashable] | None = None,
) -> CalibrationVsGeneralizationReport:
    """Evaluate in-sample calibration vs leakage-free (grouped) internal CV and optional unseen hardware.

    Leakage prevention:
    - If ``group_key_fn`` or ``group_by`` is provided, all items sharing a group key are
      assigned atomically to the same fold (strict GroupKFold).
    - If neither is provided, dataset items are inspected for correlation attributes/keys
      (``hardware_id``, ``session_id``, ``configuration_id``, ``model_id``, ``workload_id``).
      When found, automatic composite grouping is applied so correlated runs cannot leak
      across train/test splits.
    - If ``require_grouped=True`` and no grouping key can be resolved, raises ``ValueError``.
    """
    n = len(dataset)
    if n_folds < 2 or n_folds > n:
        raise ValueError(f"n_folds ({n_folds}) must satisfy 2 <= n_folds <= len(dataset) ({n})")

    resolved_group_fn = group_key_fn
    grouping_strategy = "none"

    if resolved_group_fn is not None:
        grouping_strategy = "custom_group_key_fn"
    elif group_by:
        fields = tuple(group_by)
        grouping_strategy = "group_by:" + "+".join(fields)

        def _by_fields(item: object) -> Hashable:
            vals = tuple(_extract_field(item, f) for f in fields)
            if all(v in (None, "") for v in vals):
                raise ValueError(f"Item {item!r} is missing all requested group_by fields {fields}")
            return vals

        resolved_group_fn = _by_fields
    else:
        detected = _auto_detect_correlation_fields(dataset)
        if detected:
            grouping_strategy = "auto_grouped:" + "+".join(detected)

            def _auto_fn(item: object) -> Hashable:
                return tuple(_extract_field(item, f) for f in detected)

            resolved_group_fn = _auto_fn
        elif require_grouped:
            raise ValueError(
                "Grouped CV required, but neither group_key_fn, group_by, nor correlation metadata "
                f"({_DEFAULT_CORRELATION_FIELDS}) were found on dataset items"
            )

    # 1. In-sample calibration fit
    full_model = fit_fn(list(dataset))
    cal_observations: list[PredictionObservation] = [predict_fn(full_model, item) for item in dataset]
    cal_metrics = evaluate_prediction_metrics(cal_observations, nominal_coverage=nominal_coverage)

    # 2. Internal cross-validation (grouped whenever grouping key is available)
    group_count: int | None = None
    leakage_audit_passed = False
    if resolved_group_fn is not None:
        folds, item_keys = _build_grouped_folds(dataset, n_folds, resolved_group_fn)
        group_count = len(set(item_keys))
        validation_scope = ValidationScope.INTERNAL_GROUPED_CV.value
    else:
        folds = [[] for _ in range(n_folds)]
        for idx in range(n):
            folds[idx % n_folds].append(idx)
        item_keys = []
        validation_scope = ValidationScope.INTERNAL_UNGROUPED_CV.value

    oos_observations: list[PredictionObservation] = []
    for test_indices in folds:
        test_set = set(test_indices)
        train_indices = [i for i in range(n) if i not in test_set]
        if resolved_group_fn is not None:
            train_groups = {item_keys[i] for i in train_indices}
            test_groups = {item_keys[i] for i in test_indices}
            if not train_groups.isdisjoint(test_groups):
                raise RuntimeError("Grouped CV invariant violated: group overlap between train and test")
        train_items = [dataset[i] for i in train_indices]
        fold_model = fit_fn(train_items)
        for idx in test_indices:
            oos_observations.append(predict_fn(fold_model, dataset[idx]))

    if resolved_group_fn is not None:
        leakage_audit_passed = True

    internal_metrics = evaluate_prediction_metrics(oos_observations, nominal_coverage=nominal_coverage)

    # 3. Optional independent unseen-hardware generalization
    hw_metrics: RegressionValidationMetrics | None = None
    hw_gap_mape: float | None = None
    hw_gap_rmse: float | None = None
    notes = list(external_observation_notes)
    if resolved_group_fn is None:
        notes.append(
            "WARNING: ungrouped internal CV performed (no hardware/session/config group key provided); "
            "correlation leakage cannot be ruled out."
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
    group_by: Sequence[str] = ("hardware_id", "session_id", "configuration_id"),
    group_key_fn: Callable[[Any], Hashable] | None = None,
    nominal_coverage: float | None = None,
    external_observation_notes: Sequence[str] = (),
) -> CalibrationVsGeneralizationReport:
    """Explicit grouped K-fold validation preventing session/hardware/configuration leakage."""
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
    internal_group_by: Sequence[str] | None = ("session_id", "configuration_id"),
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
