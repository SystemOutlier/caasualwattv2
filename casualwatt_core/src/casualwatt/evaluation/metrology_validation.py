"""Metrological validation protocol against an external reference wattmeter & provenance constants."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Sequence

ALGORITHM_VERSION = "casualwatt-core/3.1.0"
BASELINE_PROTOCOL_VERSION = "baseline-v2"
VALIDATOR_VERSION = "deterministic-validator/3.1.0"


@dataclass(frozen=True)
class MetrologicalValidationSample:
    """Single paired energy comparison between CasualWatt and a calibrated reference wattmeter."""

    run_id: str
    casualwatt_energy_j: float
    reference_wattmeter_j: float
    domain: str = "cpu_package"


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


def compute_relative_error_percent(casualwatt_j: float, reference_j: float) -> float:
    """Compute |E_cw - E_ref| / E_ref * 100. Rejects non-positive reference readings."""
    if not math.isfinite(casualwatt_j) or not math.isfinite(reference_j):
        raise ValueError("Energy values must be finite numbers")
    if reference_j <= 0.0:
        raise ValueError("Reference wattmeter energy must be strictly positive")
    return abs(casualwatt_j - reference_j) / reference_j * 100.0


def evaluate_metrological_validation(
    samples: Sequence[MetrologicalValidationSample],
) -> MetrologicalValidationReport:
    """Compute relative error %, signed bias (J), and RMSE (J) across paired wattmeter trials."""
    if not samples:
        raise ValueError("At least one paired wattmeter sample is required")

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


@dataclass(frozen=True, slots=True)
class RegressionValidationMetrics:
    """Statistical accuracy, bias, and prediction-interval metrics for energy estimators."""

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


@dataclass(frozen=True, slots=True)
class CalibrationVsGeneralizationReport:
    """Distinguishes in-sample calibration error from strictly out-of-sample generalization error."""

    model_name: str
    n_folds: int
    calibration_metrics: RegressionValidationMetrics
    generalization_metrics: RegressionValidationMetrics
    generalization_gap_mape_percent: float
    generalization_gap_rmse_j: float
    external_observation_notes: tuple[str, ...] = ()


def _median(values: Sequence[float]) -> float:
    ordered = sorted(values)
    n = len(ordered)
    mid = n // 2
    if n % 2 == 1:
        return ordered[mid]
    return 0.5 * (ordered[mid - 1] + ordered[mid])


def evaluate_prediction_metrics(
    observations: Sequence[PredictionObservation],
) -> RegressionValidationMetrics:
    """Compute MAE, RMSE, MAPE, sMAPE, MedAPE, signed bias, PICP, and MPIW.

    Note: ``picp`` (Prediction Interval Coverage Probability) and ``mpiw_j``
    (Mean Prediction Interval Width) are computed exclusively across samples
    that carry valid ``lower_bound_j <= upper_bound_j`` intervals, remaining
    ``None`` when no prediction intervals are provided.
    """
    if not observations:
        raise ValueError("At least one PredictionObservation is required")

    abs_errors: list[float] = []
    sq_errors: list[float] = []
    signed_errors: list[float] = []
    apes: list[float] = []
    smapes: list[float] = []
    interval_hits = 0
    interval_widths: list[float] = []

    for obs in observations:
        if not math.isfinite(obs.predicted_j) or not math.isfinite(obs.observed_j):
            raise ValueError(f"Non-finite energy value in observation {obs.sample_id!r}")
        if obs.observed_j <= 0.0:
            raise ValueError(f"Observed energy must be strictly positive in observation {obs.sample_id!r}")

        err = obs.predicted_j - obs.observed_j
        abs_err = abs(err)
        abs_errors.append(abs_err)
        sq_errors.append(err * err)
        signed_errors.append(err)
        apes.append((abs_err / obs.observed_j) * 100.0)
        denom = abs(obs.predicted_j) + abs(obs.observed_j)
        smapes.append((2.0 * abs_err / denom) * 100.0 if denom > 0.0 else 0.0)

        if obs.lower_bound_j is not None and obs.upper_bound_j is not None:
            if not math.isfinite(obs.lower_bound_j) or not math.isfinite(obs.upper_bound_j):
                raise ValueError(f"Non-finite prediction interval in observation {obs.sample_id!r}")
            if obs.lower_bound_j > obs.upper_bound_j:
                raise ValueError(f"Invalid prediction interval (lo > hi) in observation {obs.sample_id!r}")
            interval_widths.append(obs.upper_bound_j - obs.lower_bound_j)
            if obs.lower_bound_j <= obs.observed_j <= obs.upper_bound_j:
                interval_hits += 1

    n = len(observations)
    interval_n = len(interval_widths)
    return RegressionValidationMetrics(
        n_samples=n,
        mae_j=round(sum(abs_errors) / n, 6),
        rmse_j=round(math.sqrt(sum(sq_errors) / n), 6),
        mape_percent=round(sum(apes) / n, 4),
        smape_percent=round(sum(smapes) / n, 4),
        medape_percent=round(_median(apes), 4),
        signed_bias_j=round(sum(signed_errors) / n, 6),
        interval_sample_count=interval_n,
        picp=round(interval_hits / interval_n, 4) if interval_n > 0 else None,
        mpiw_j=round(sum(interval_widths) / interval_n, 6) if interval_n > 0 else None,
    )


def cross_validate_k_fold(
    model_name: str,
    dataset: Sequence[object],
    *,
    n_folds: int,
    fit_fn: object,
    predict_fn: object,
    external_observation_notes: Sequence[str] = (),
) -> CalibrationVsGeneralizationReport:
    """Evaluate in-sample calibration error vs K-fold out-of-sample generalization error.

    ``fit_fn(train_items)`` returns a fitted model object.
    ``predict_fn(fitted_model, item)`` returns a ``PredictionObservation``.
    """
    n = len(dataset)
    if n_folds < 2 or n_folds > n:
        raise ValueError(f"n_folds ({n_folds}) must satisfy 2 <= n_folds <= len(dataset) ({n})")

    # Full in-sample calibration fit
    full_model = fit_fn(list(dataset))  # type: ignore[operator]
    cal_observations: list[PredictionObservation] = [
        predict_fn(full_model, item) for item in dataset  # type: ignore[operator]
    ]
    cal_metrics = evaluate_prediction_metrics(cal_observations)

    # Deterministic fold partitioning preserving order diversity via stride
    folds: list[list[int]] = [[] for _ in range(n_folds)]
    for idx in range(n):
        folds[idx % n_folds].append(idx)

    oos_observations: list[PredictionObservation] = []
    for test_indices in folds:
        test_set = set(test_indices)
        train_items = [dataset[i] for i in range(n) if i not in test_set]
        fold_model = fit_fn(train_items)  # type: ignore[operator]
        for idx in test_indices:
            oos_observations.append(predict_fn(fold_model, dataset[idx]))  # type: ignore[operator]

    gen_metrics = evaluate_prediction_metrics(oos_observations)

    return CalibrationVsGeneralizationReport(
        model_name=model_name,
        n_folds=n_folds,
        calibration_metrics=cal_metrics,
        generalization_metrics=gen_metrics,
        generalization_gap_mape_percent=round(
            gen_metrics.mape_percent - cal_metrics.mape_percent, 4
        ),
        generalization_gap_rmse_j=round(gen_metrics.rmse_j - cal_metrics.rmse_j, 6),
        external_observation_notes=tuple(external_observation_notes),
    )

