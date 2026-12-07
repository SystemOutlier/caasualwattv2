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
from .phases import (
    InferencePhase,
    PhaseBreakdownSummary,
    PhaseCheckpoint,
    PhaseEnergySegment,
    aggregate_phase_breakdown,
    normalize_phase_name,
    resolve_min_reliable_phase_duration_s,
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
    "InferencePhase",
    "MeasurementRequest",
    "MeasurementRunner",
    "MeasurementService",
    "PairedExperimentOrchestrator",
    "PhaseBreakdownSummary",
    "PhaseCheckpoint",
    "PhaseEnergySegment",
    "SourceComparison",
    "ValidationRule",
    "aggregate_phase_breakdown",
    "compare_counter_intervals",
    "normalize_phase_name",
    "resolve_min_reliable_phase_duration_s",
]
