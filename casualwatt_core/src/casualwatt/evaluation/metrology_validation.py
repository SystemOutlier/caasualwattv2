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
