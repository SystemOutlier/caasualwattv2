"""Core measurement orchestration, runner, paired experiments, and counter-interval cross-validation."""
from __future__ import annotations

from .experiment import (
    CandidateSpec,
    ExperimentConfig,
    ExperimentSummary,
    ExperimentTaskSpec,
    PairedExperimentOrchestrator,
    ValidationRule,
)
from .runner import MeasurementRunner
from .service import MeasurementRequest, MeasurementService
from .validation import CounterInterval, SourceComparison, compare_counter_intervals

__all__ = [
    "CandidateSpec",
    "CounterInterval",
    "ExperimentConfig",
    "ExperimentSummary",
    "ExperimentTaskSpec",
    "MeasurementRequest",
    "MeasurementRunner",
    "MeasurementService",
    "PairedExperimentOrchestrator",
    "SourceComparison",
    "ValidationRule",
    "compare_counter_intervals",
]
