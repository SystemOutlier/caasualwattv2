"""Independent task evaluation, paired cluster bootstrap, uncertainty stats, Bayesian BN, and Pareto frontier."""
from __future__ import annotations

from .bayesian_insurance import (
    INSURANCE_CORE_BIF,
    INSURANCE_STATES,
    BayesianEvaluationResult,
    ExperimentalBayesianMode,
    compute_canonical_insurance_queries,
    evaluate_bayesian_prediction,
    exact_bayes_posterior_single_parent,
    exact_forward_marginalization,
)
from .metrology_validation import (
    ALGORITHM_VERSION,
    BASELINE_PROTOCOL_VERSION,
    VALIDATOR_VERSION,
    MetrologicalValidationReport,
    MetrologicalValidationSample,
    compute_relative_error_percent,
    evaluate_metrological_validation,
)
from .paired_statistics import (
    BootstrapInterval,
    PairedComparison,
    PairedTaskObservation,
    compare_paired_candidates,
)
from .pareto import ParetoCandidate, ParetoResult, pareto_frontier
from .records import (
    EvaluationOutcome,
    EvaluationRecord,
    EvaluationSummary,
    summarize_evaluations,
    wilson_interval,
)
from .scoring import ExactMatchScorer, RobustAnswerScorer, ScoreResult
from .uncertainty import (
    SampleStatistics,
    bootstrap_percentile_ci,
    mean_ci_t,
    sample_mean,
    sample_std,
    wilson_ci_proportion,
)

__all__ = [
    "ALGORITHM_VERSION",
    "BASELINE_PROTOCOL_VERSION",
    "BayesianEvaluationResult",
    "BootstrapInterval",
    "EvaluationOutcome",
    "EvaluationRecord",
    "EvaluationSummary",
    "ExactMatchScorer",
    "ExperimentalBayesianMode",
    "INSURANCE_CORE_BIF",
    "INSURANCE_STATES",
    "MetrologicalValidationReport",
    "MetrologicalValidationSample",
    "PairedComparison",
    "PairedTaskObservation",
    "ParetoCandidate",
    "ParetoResult",
    "RobustAnswerScorer",
    "SampleStatistics",
    "ScoreResult",
    "VALIDATOR_VERSION",
    "bootstrap_percentile_ci",
    "compare_paired_candidates",
    "compute_canonical_insurance_queries",
    "compute_relative_error_percent",
    "evaluate_bayesian_prediction",
    "evaluate_metrological_validation",
    "exact_bayes_posterior_single_parent",
    "exact_forward_marginalization",
    "mean_ci_t",
    "pareto_frontier",
    "sample_mean",
    "sample_std",
    "summarize_evaluations",
    "wilson_ci_proportion",
    "wilson_interval",
]
