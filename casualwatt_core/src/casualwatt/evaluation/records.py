"""Independent workload evaluation records and ID-only energy joins."""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import math
from typing import Any, Iterable

from ..domain import MeasurementResult, MeasurementStatus
from .metrology_validation import clopper_pearson_binomial_ci


class EvaluationOutcome(StrEnum):
    CORRECT = "correct"
    INCORRECT = "incorrect"
    PARTIALLY_CORRECT = "partially_correct"
    ABSTAINED = "abstained"
    UNVERIFIED = "unverified"
    INDETERMINATE = "indeterminate"
    NOT_APPLICABLE = "not_applicable"
    EXCLUDED = "excluded"


class EvaluationLayer(StrEnum):
    L2_DETERMINISTIC = "L2_deterministic"
    L3_SEMANTIC_JUDGE = "L3_semantic_judge"
    L4_HUMAN_ADJUDICATED = "L4_human_adjudicated"
    NONE = "none"


class ExecutionStatus(StrEnum):
    COMPLETED = "completed"
    OPERATIONAL_FAILURE = "operational_failure"


class ComplianceStatus(StrEnum):
    COMPLIANT = "compliant"
    NON_COMPLIANT = "non_compliant"
    NOT_APPLICABLE = "not_applicable"
    UNAVAILABLE = "unavailable"


class IncrementalSignalStatus(StrEnum):
    ABOVE_NOISE_FLOOR = "above_noise_floor"
    BELOW_NOISE_FLOOR = "below_noise_floor"
    NEGATIVE_SUBTRACTION_OBSERVED = "negative_subtraction_observed"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True, slots=True)
class ConstraintResult:
    constraint_id: str
    constraint_type: str
    passed: bool
    observed_value: str | int | float | None
    expected_spec: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "constraint_id": self.constraint_id,
            "constraint_type": self.constraint_type,
            "passed": self.passed,
            "observed_value": self.observed_value,
            "expected_spec": self.expected_spec,
        }


@dataclass(frozen=True, slots=True)
class ComplianceDetails:
    passed_constraints: int
    failed_constraints: int
    total_constraints: int
    constraint_results: tuple[ConstraintResult, ...] = ()

    def __post_init__(self) -> None:
        if (
            self.passed_constraints < 0
            or self.failed_constraints < 0
            or self.total_constraints < 0
            or self.passed_constraints + self.failed_constraints != self.total_constraints
        ):
            raise ValueError("compliance constraint counts must be non-negative and sum to total_constraints")

    def as_dict(self) -> dict[str, Any]:
        return {
            "passed_constraints": self.passed_constraints,
            "failed_constraints": self.failed_constraints,
            "total_constraints": self.total_constraints,
            "constraint_results": [item.as_dict() for item in self.constraint_results],
        }


@dataclass(frozen=True, slots=True)
class ProportionCI:
    estimate: float
    low: float
    high: float
    successes: int
    trials: int
    confidence: float
    method: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "estimate": self.estimate,
            "low": self.low,
            "high": self.high,
            "successes": self.successes,
            "trials": self.trials,
            "confidence": self.confidence,
            "method": self.method,
        }


@dataclass(frozen=True, slots=True)
class IncrementalEnergySignal:
    incremental_energy_j: float | None
    incremental_energy_uncertainty_j: float | None
    incremental_below_noise_floor: bool
    incremental_signal_status: IncrementalSignalStatus

    def as_dict(self) -> dict[str, Any]:
        return {
            "incremental_energy_j": self.incremental_energy_j,
            "incremental_energy_uncertainty_j": self.incremental_energy_uncertainty_j,
            "incremental_below_noise_floor": self.incremental_below_noise_floor,
            "incremental_signal_status": self.incremental_signal_status.value,
        }


@dataclass(frozen=True, slots=True)
class HumanAdjudicationRecord:
    adjudication_id: str
    replaces_layer: EvaluationLayer
    annotator_count: int
    annotator_votes: tuple[EvaluationOutcome, ...]
    adjudicated_verdict: EvaluationOutcome
    adjudicated_partial_score: float | None
    adjudication_complete: bool
    adjudicated_at_utc: str
    adjudicator_id: str | None = None
    adjudication_rationale: str | None = None

    def __post_init__(self) -> None:
        object.__setattr__(self, "replaces_layer", EvaluationLayer(self.replaces_layer))
        object.__setattr__(self, "adjudicated_verdict", EvaluationOutcome(self.adjudicated_verdict))
        object.__setattr__(
            self,
            "annotator_votes",
            tuple(EvaluationOutcome(vote) for vote in self.annotator_votes),
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "adjudication_id": self.adjudication_id,
            "replaces_layer": self.replaces_layer.value,
            "annotator_count": self.annotator_count,
            "annotator_votes": [v.value for v in self.annotator_votes],
            "adjudicated_verdict": self.adjudicated_verdict.value,
            "adjudicated_partial_score": self.adjudicated_partial_score,
            "adjudication_complete": self.adjudication_complete,
            "adjudicated_at_utc": self.adjudicated_at_utc,
            "adjudicator_id": self.adjudicator_id,
            "adjudication_rationale": self.adjudication_rationale,
        }


def wilson_interval(
    successes: int, trials: int, confidence: float = 0.95
) -> tuple[float, float] | None:
    """Two-sided Wilson score interval for a binomial proportion (None when trials <= 0)."""
    if (
        trials <= 0
        or successes < 0
        or successes > trials
        or not math.isfinite(confidence)
        or not (0.0 < confidence < 1.0)
    ):
        return None
    from statistics import NormalDist

    z = NormalDist().inv_cdf(0.5 + confidence / 2.0)
    proportion = successes / trials
    denominator = 1.0 + z * z / trials
    center = (proportion + z * z / (2.0 * trials)) / denominator
    half_width = (z / denominator) * math.sqrt(
        proportion * (1.0 - proportion) / trials + z * z / (4.0 * trials * trials)
    )
    return max(0.0, center - half_width), min(1.0, center + half_width)


def compute_proportion_ci(
    successes: int,
    trials: int,
    *,
    confidence: float = 0.95,
    force_exact: bool = False,
) -> ProportionCI | None:
    """MAEF v1.0.1 Section 2.2 CI selector with strict zero-denominator guard.

    Uses exact Clopper-Pearson when ``force_exact`` is True, ``trials < 30``,
    or extreme proportions (k=0, k=n, p<0.05, p>0.95); Wilson score otherwise.
    """
    if trials <= 0 or successes < 0 or successes > trials or not (0.0 < confidence < 1.0):
        return None
    p_hat = successes / trials
    use_exact = (
        force_exact
        or trials < 30
        or successes == 0
        or successes == trials
        or p_hat < 0.05
        or p_hat > 0.95
    )
    if use_exact:
        low, high = clopper_pearson_binomial_ci(successes, trials, confidence=confidence)
        method = "clopper_pearson"
    else:
        interval = wilson_interval(successes, trials, confidence=confidence)
        if interval is None:
            return None
        low, high = interval
        method = "wilson"
    return ProportionCI(
        estimate=round(p_hat, 4),
        low=round(low, 4),
        high=round(high, 4),
        successes=successes,
        trials=trials,
        confidence=confidence,
        method=method,
    )


def classify_incremental_energy_signal(
    gross_energy_j: float | None,
    incremental_energy_j: float | None,
    incremental_uncertainty_j: float | None = None,
) -> IncrementalEnergySignal:
    """MAEF v1.0.1 Section 2.3 signed incremental energy classification.

    Never clamps negative incremental energy to zero; distinguishes negative
    subtraction observations from physically invalid negative gross energy.
    """
    u = (
        round(float(incremental_uncertainty_j), 4)
        if incremental_uncertainty_j is not None
        and math.isfinite(incremental_uncertainty_j)
        and incremental_uncertainty_j >= 0.0
        else None
    )
    if (
        incremental_energy_j is None
        or not math.isfinite(incremental_energy_j)
        or (gross_energy_j is not None and (not math.isfinite(gross_energy_j) or gross_energy_j < 0.0))
    ):
        return IncrementalEnergySignal(
            incremental_energy_j=None,
            incremental_energy_uncertainty_j=u,
            incremental_below_noise_floor=False,
            incremental_signal_status=IncrementalSignalStatus.UNAVAILABLE,
        )
    signed_val = round(float(incremental_energy_j), 4)
    if signed_val <= 0.0:
        return IncrementalEnergySignal(
            incremental_energy_j=signed_val,
            incremental_energy_uncertainty_j=u,
            incremental_below_noise_floor=True,
            incremental_signal_status=IncrementalSignalStatus.NEGATIVE_SUBTRACTION_OBSERVED,
        )
    if u is not None and signed_val < 2.0 * u:
        return IncrementalEnergySignal(
            incremental_energy_j=signed_val,
            incremental_energy_uncertainty_j=u,
            incremental_below_noise_floor=True,
            incremental_signal_status=IncrementalSignalStatus.BELOW_NOISE_FLOOR,
        )
    return IncrementalEnergySignal(
        incremental_energy_j=signed_val,
        incremental_energy_uncertainty_j=u,
        incremental_below_noise_floor=False,
        incremental_signal_status=IncrementalSignalStatus.ABOVE_NOISE_FLOOR,
    )


@dataclass(frozen=True, slots=True)
class EvaluationRecord:
    evaluation_id: str
    experiment_id: str
    run_id: str
    workload_id: str
    task_id: str
    dataset_id: str
    dataset_revision: str
    split: str
    scorer_id: str
    scorer_version: str
    outcome: EvaluationOutcome
    raw_output_artifact_id: str
    score: float | None = None
    score_unit: str | None = None
    exclusion_reason: str | None = None
    adjudication_artifact_ids: tuple[str, ...] = ()
    schema_version: str = "casualwatt.evaluation-record/1"
    evaluation_layer: EvaluationLayer = EvaluationLayer.L2_DETERMINISTIC
    execution_status: ExecutionStatus = ExecutionStatus.COMPLETED
    partial_score: float | None = None
    compliance_status: ComplianceStatus = ComplianceStatus.NOT_APPLICABLE
    compliance_details: ComplianceDetails | None = None
    origin_l2_outcome: EvaluationOutcome | None = None
    origin_l3_outcome: EvaluationOutcome | None = None
    human_adjudication: HumanAdjudicationRecord | None = None
    output_tokens: int | None = None
    judge_energy_j: float | None = None
    judge_energy_method: str | None = None
    judge_energy_domain: str | None = None

    def __post_init__(self) -> None:
        for name in (
            "evaluation_id",
            "experiment_id",
            "run_id",
            "workload_id",
            "task_id",
            "dataset_id",
            "dataset_revision",
            "split",
            "scorer_id",
            "scorer_version",
            "raw_output_artifact_id",
            "schema_version",
        ):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        object.__setattr__(self, "outcome", EvaluationOutcome(self.outcome))
        object.__setattr__(self, "evaluation_layer", EvaluationLayer(self.evaluation_layer))
        object.__setattr__(self, "execution_status", ExecutionStatus(self.execution_status))
        object.__setattr__(self, "compliance_status", ComplianceStatus(self.compliance_status))
        if self.origin_l2_outcome is not None:
            object.__setattr__(self, "origin_l2_outcome", EvaluationOutcome(self.origin_l2_outcome))
        if self.origin_l3_outcome is not None:
            object.__setattr__(self, "origin_l3_outcome", EvaluationOutcome(self.origin_l3_outcome))
        if self.score is not None:
            value = float(self.score)
            if not math.isfinite(value):
                raise ValueError("score must be finite")
            if not self.score_unit or not self.score_unit.strip():
                raise ValueError("score_unit is required when score is supplied")
            object.__setattr__(self, "score", value)
        if self.partial_score is not None:
            ps = float(self.partial_score)
            if not math.isfinite(ps) or ps < 0.0 or ps > 1.0:
                raise ValueError("partial_score must be finite in [0.0, 1.0]")
            object.__setattr__(self, "partial_score", ps)
        if self.judge_energy_j is not None:
            je = float(self.judge_energy_j)
            if not math.isfinite(je) or je < 0.0:
                raise ValueError("judge_energy_j must be finite and non-negative")
            object.__setattr__(self, "judge_energy_j", je)
        if self.outcome is EvaluationOutcome.EXCLUDED:
            if not self.exclusion_reason or not self.exclusion_reason.strip():
                raise ValueError("excluded evaluations require an exclusion_reason")
        elif self.exclusion_reason is not None:
            raise ValueError("exclusion_reason is only valid for excluded evaluations")
        if any(not value.strip() for value in self.adjudication_artifact_ids):
            raise ValueError("adjudication artifact IDs must be non-empty")

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "evaluation_id": self.evaluation_id,
            "experiment_id": self.experiment_id,
            "run_id": self.run_id,
            "workload_id": self.workload_id,
            "task_id": self.task_id,
            "dataset_id": self.dataset_id,
            "dataset_revision": self.dataset_revision,
            "split": self.split,
            "scorer_id": self.scorer_id,
            "scorer_version": self.scorer_version,
            "outcome": self.outcome.value,
            "evaluation_layer": self.evaluation_layer.value,
            "execution_status": self.execution_status.value,
            "partial_score": self.partial_score,
            "compliance_status": self.compliance_status.value,
            "compliance_details": self.compliance_details.as_dict() if self.compliance_details else None,
            "origin_l2_outcome": self.origin_l2_outcome.value if self.origin_l2_outcome else None,
            "origin_l3_outcome": self.origin_l3_outcome.value if self.origin_l3_outcome else None,
            "human_adjudication": self.human_adjudication.as_dict() if self.human_adjudication else None,
            "output_tokens": self.output_tokens,
            "judge_energy_j": self.judge_energy_j,
            "judge_energy_method": self.judge_energy_method,
            "judge_energy_domain": self.judge_energy_domain,
            "raw_output_artifact_id": self.raw_output_artifact_id,
            "score": self.score,
            "score_unit": self.score_unit,
            "exclusion_reason": self.exclusion_reason,
            "adjudication_artifact_ids": list(self.adjudication_artifact_ids),
        }


@dataclass(frozen=True, slots=True)
class EvaluationSummary:
    dataset_id: str
    dataset_revision: str
    split: str
    scorer_id: str
    scorer_version: str
    correct_count: int
    incorrect_count: int
    abstained_count: int
    excluded_count: int
    accuracy_scored: float | None
    accuracy_scored_wilson_95: tuple[float, float] | None
    accuracy_all_attempts: float | None
    accuracy_all_attempts_wilson_95: tuple[float, float] | None
    energy_basis: str
    energy_domain: str | None
    energy_method: str | None
    energy_coverage_count: int
    energy_eligible_count: int
    total_energy_j: float | None
    energy_per_request_j: float | None
    energy_per_correct_answer_j: float | None
    energy_reason: str | None
    partially_correct_count: int = 0

    def as_dict(self) -> dict[str, Any]:
        return {name: getattr(self, name) for name in self.__dataclass_fields__}


@dataclass(frozen=True, slots=True)
class MaefEvaluationSummary:
    schema_version: str
    # Quality Partition (strictly independent of energy MeasurementStatus)
    n_total_attempts: int
    n_operational_failures: int
    n_executed_attempts: int
    n_not_applicable: int
    n_evaluable_all: int
    n_evaluable_executed: int
    n_quality_conclusive_l2: int
    n_quality_conclusive_l4: int
    n_quality_conclusive_l3: int
    n_quality_non_conclusive: int
    n_correct_l2: int
    n_correct_l4: int
    n_correct_l3: int
    n_partially_correct_l2: int
    n_partially_correct_l4: int
    n_partially_correct_l3: int
    n_compliant: int
    n_compliance_applicable: int
    passed_constraints_total: int
    total_constraints_total: int
    # Energy Partition (strictly independent of qualitative verdicts)
    n_energy_eligible: int
    n_energy_ineligible: int
    n_joint_verified_and_energy_eligible: int
    energy_completeness_ratio: float | None
    n_missing_energy_attempts: int
    # Accuracy & Coverage Metrics (None whenever denominator == 0)
    deterministic_accuracy: float | None
    deterministic_accuracy_ci: ProportionCI | None
    human_adjudicated_accuracy: float | None
    human_adjudicated_accuracy_ci: ProportionCI | None
    verified_accuracy: float | None
    verified_accuracy_ci: ProportionCI | None
    verified_accuracy_aggregation_protocol: str
    verified_accuracy_ineligibility_reason: str | None
    semantic_accuracy: float | None
    semantic_accuracy_ci: ProportionCI | None
    partial_correctness_mean_verified: float | None
    partial_correctness_mean_semantic: float | None
    operational_failure_rate: float | None
    all_attempt_success_rate: float | None
    all_attempt_success_rate_ci: ProportionCI | None
    executed_attempt_success_rate: float | None
    executed_attempt_success_rate_ci: ProportionCI | None
    scoring_coverage_verified: float | None
    scoring_coverage_verified_all: float | None
    scoring_coverage_with_semantic: float | None
    structural_compliance_rate: float | None
    constraint_pass_rate: float | None
    # Energy Metrics (homogeneous fail-closed)
    energy_method: str | None
    energy_domain: str | None
    energy_aggregation_reason: str | None
    total_gross_energy_j: float | None
    total_incremental_energy_j: float | None
    total_incremental_uncertainty_j: float | None
    incremental_below_noise_floor: bool
    incremental_signal_status: IncrementalSignalStatus
    mean_energy_per_attempt_j: float | None
    ecpc_gross_j: float | None
    ecpc_incremental_j: float | None
    energy_per_output_token_correct_responses_j: float | None
    # Step 4: Strictly isolated Judge energy (opt-in system total never alters candidate ECPC)
    n_judge_energy_measured: int = 0
    total_isolated_judge_energy_j: float | None = None
    mean_isolated_judge_energy_j: float | None = None
    judge_energy_method: str | None = None
    judge_energy_domain: str | None = None
    judge_energy_isolated_from_candidate: bool = True
    include_judge_energy_in_system_total: bool = False
    total_system_energy_with_judge_j: float | None = None
    system_energy_aggregation_reason: str | None = None
    # Dual-ECPC (Strict 100% preserved above + Always-Visible Homogeneous Available/Unstable Subset) & Correct-Only Mean
    ecpc_gross_available_j: float | None = None
    ecpc_incremental_available_j: float | None = None
    ecpc_incremental_coverage_ratio: float | None = None
    ecpc_incremental_availability_status: str | None = None
    ecpc_incremental_min_coverage_threshold: float = 0.80
    ecpc_instability_warning: str | None = None
    mean_energy_correct_only_gross_j: float | None = None
    mean_energy_correct_only_incremental_j: float | None = None

    def as_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for name in self.__dataclass_fields__:
            val = getattr(self, name)
            if hasattr(val, "as_dict"):
                out[name] = val.as_dict()
            elif isinstance(val, StrEnum):
                out[name] = val.value
            else:
                out[name] = val
        return out


def _resolve_active_record_evaluation(
    row: EvaluationRecord,
) -> tuple[EvaluationLayer, EvaluationOutcome, float | None]:
    if row.human_adjudication is not None and row.human_adjudication.adjudication_complete:
        v = row.human_adjudication.adjudicated_verdict
        ps = row.human_adjudication.adjudicated_partial_score
        if ps is None:
            ps = 1.0 if v is EvaluationOutcome.CORRECT else 0.0 if v is EvaluationOutcome.INCORRECT else None
        return EvaluationLayer.L4_HUMAN_ADJUDICATED, v, ps
    v = row.outcome
    conclusive = v in {
        EvaluationOutcome.CORRECT,
        EvaluationOutcome.INCORRECT,
        EvaluationOutcome.PARTIALLY_CORRECT,
    }
    layer = row.evaluation_layer
    if not conclusive and layer is EvaluationLayer.L2_DETERMINISTIC:
        layer = EvaluationLayer.NONE
    ps = row.partial_score
    if ps is None:
        ps = 1.0 if v is EvaluationOutcome.CORRECT else 0.0 if v is EvaluationOutcome.INCORRECT else None
    return layer, v, ps


def summarize_maef_evaluations(
    evaluations: Iterable[EvaluationRecord],
    measurements: Iterable[MeasurementResult],
    *,
    operational_failures: int = 0,
    aggregation_protocol: str = "unweighted_union_l4_precedence",
    include_judge_energy_in_system_total: bool = False,
    min_partial_ecpc_coverage: float = 0.80,
) -> MaefEvaluationSummary:
    """MAEF v1.0.1 L5 summary with completely independent quality and energy partitions.

    Parity contract with TypeScript ``computeMaefBatchSummary()``.
    """
    rows = tuple(evaluations)
    if len({row.evaluation_id for row in rows}) != len(rows):
        raise ValueError("evaluation_id values must be unique")

    measurement_by_workload: dict[tuple[str, str], MeasurementResult] = {}
    for measurement in measurements:
        if not measurement.run_id or not measurement.workload_id:
            continue
        key = (measurement.run_id, measurement.workload_id)
        if key in measurement_by_workload:
            raise ValueError(f"multiple measurement records for {key}")
        measurement_by_workload[key] = measurement

    n_op_failures = max(0, int(operational_failures))
    n_executed = 0
    n_not_applicable = 0
    n_concl_l2 = n_concl_l4 = n_concl_l3 = n_non_concl = 0
    n_corr_l2 = n_corr_l4 = n_corr_l3 = 0
    n_part_l2 = n_part_l4 = n_part_l3 = 0
    n_compliant = n_compliance_applicable = 0
    passed_constraints_total = total_constraints_total = 0
    ps_sum_verified = 0.0
    ps_count_verified = 0
    ps_sum_semantic = 0.0
    ps_count_semantic = 0

    n_energy_eligible = 0
    n_joint_verified_and_energy = 0
    eligible_gross_quantities = []
    eligible_gross_rows: list[tuple[EvaluationRecord, MeasurementResult]] = []
    eligible_inc_quantities = []
    eligible_inc_rows: list[tuple[EvaluationRecord, MeasurementResult]] = []
    verified_correct_rows: list[tuple[EvaluationRecord, MeasurementResult | None]] = []

    for row in rows:
        measurement = measurement_by_workload.get((row.run_id, row.workload_id))
        gross_q = (
            measurement.gross_energy
            if measurement is not None and measurement.status is MeasurementStatus.COMPLETE
            else None
        )
        energy_eligible = (
            gross_q is not None
            and math.isfinite(gross_q.joules)
            and gross_q.joules >= 0.0
        )
        if energy_eligible and gross_q is not None:
            n_energy_eligible += 1
            eligible_gross_quantities.append(gross_q)
            if measurement is not None:
                eligible_gross_rows.append((row, measurement))
            if (
                measurement is not None
                and measurement.incremental_energy is not None
                and math.isfinite(measurement.incremental_energy.joules)
            ):
                eligible_inc_quantities.append(measurement.incremental_energy)
                eligible_inc_rows.append((row, measurement))

        if row.execution_status is ExecutionStatus.OPERATIONAL_FAILURE:
            n_op_failures += 1
            continue

        n_executed += 1

        if row.compliance_status in {ComplianceStatus.COMPLIANT, ComplianceStatus.NON_COMPLIANT}:
            n_compliance_applicable += 1
            if row.compliance_status is ComplianceStatus.COMPLIANT:
                n_compliant += 1
        if row.compliance_details is not None and row.compliance_details.total_constraints > 0:
            passed_constraints_total += row.compliance_details.passed_constraints
            total_constraints_total += row.compliance_details.total_constraints

        layer, verdict, ps = _resolve_active_record_evaluation(row)
        if verdict is EvaluationOutcome.NOT_APPLICABLE:
            n_not_applicable += 1
            continue

        is_conclusive = verdict in {
            EvaluationOutcome.CORRECT,
            EvaluationOutcome.INCORRECT,
            EvaluationOutcome.PARTIALLY_CORRECT,
        }
        if not is_conclusive or layer is EvaluationLayer.NONE:
            n_non_concl += 1
            continue

        if layer is EvaluationLayer.L2_DETERMINISTIC:
            n_concl_l2 += 1
            if verdict is EvaluationOutcome.CORRECT:
                n_corr_l2 += 1
                verified_correct_rows.append((row, measurement))
            elif verdict is EvaluationOutcome.PARTIALLY_CORRECT:
                n_part_l2 += 1
            if ps is not None:
                ps_sum_verified += ps
                ps_count_verified += 1
            if energy_eligible:
                n_joint_verified_and_energy += 1
        elif layer is EvaluationLayer.L4_HUMAN_ADJUDICATED:
            n_concl_l4 += 1
            if verdict is EvaluationOutcome.CORRECT:
                n_corr_l4 += 1
                verified_correct_rows.append((row, measurement))
            elif verdict is EvaluationOutcome.PARTIALLY_CORRECT:
                n_part_l4 += 1
            if ps is not None:
                ps_sum_verified += ps
                ps_count_verified += 1
            if energy_eligible:
                n_joint_verified_and_energy += 1
        elif layer is EvaluationLayer.L3_SEMANTIC_JUDGE:
            n_concl_l3 += 1
            if verdict is EvaluationOutcome.CORRECT:
                n_corr_l3 += 1
            elif verdict is EvaluationOutcome.PARTIALLY_CORRECT:
                n_part_l3 += 1
            if ps is not None:
                ps_sum_semantic += ps
                ps_count_semantic += 1

    n_total = n_executed + n_op_failures
    n_evaluable_all = max(0, n_total - n_not_applicable)
    n_evaluable_executed = max(0, n_executed - n_not_applicable)
    n_concl_verified = n_concl_l2 + n_concl_l4
    n_corr_verified = n_corr_l2 + n_corr_l4

    det_ci = compute_proportion_ci(n_corr_l2, n_concl_l2)
    human_ci = compute_proportion_ci(n_corr_l4, n_concl_l4)
    verified_ci = compute_proportion_ci(n_corr_verified, n_concl_verified)
    semantic_ci = compute_proportion_ci(n_corr_l3, n_concl_l3)
    all_att_ci = compute_proportion_ci(n_corr_verified, n_evaluable_all)
    exec_att_ci = compute_proportion_ci(n_corr_verified, n_evaluable_executed)

    n_energy_ineligible = max(0, n_total - n_energy_eligible)
    completeness_ratio = round(n_energy_eligible / n_total, 4) if n_total > 0 else None

    identities = {(q.method, q.domain) for q in eligible_gross_quantities}
    energy_method = next(iter(identities))[0] if len(identities) == 1 else None
    energy_domain = next(iter(identities))[1] if len(identities) == 1 else None

    total_gross_j: float | None = None
    total_inc_j: float | None = None
    total_inc_unc_j: float | None = None
    mean_energy_per_attempt_j: float | None = None
    energy_reason: str | None = None

    if n_total == 0:
        energy_reason = "no_energy_eligible_evaluations"
    elif len(identities) > 1:
        energy_reason = "mixed_energy_method_or_domain"
    else:
        if eligible_gross_quantities:
            eligible_gross_sum = sum(q.joules for q in eligible_gross_quantities)
            mean_energy_per_attempt_j = round(eligible_gross_sum / len(eligible_gross_quantities), 3)
        if n_energy_eligible != n_total:
            energy_reason = (
                "operational_failures_present_incomplete_energy"
                if operational_failures > 0 and n_energy_eligible == len(rows)
                else "measurement_missing_or_selected_energy_unavailable"
            )
        else:
            total_gross_j = round(sum(q.joules for q in eligible_gross_quantities), 3)
            if len(eligible_inc_quantities) == n_total:
                total_inc_j = round(sum(q.joules for q in eligible_inc_quantities), 3)
                unc_vals = [
                    q.uncertainty_j
                    for q in eligible_inc_quantities
                    if q.uncertainty_j is not None
                    and math.isfinite(q.uncertainty_j)
                    and q.uncertainty_j >= 0.0
                ]
                if len(unc_vals) == n_total:
                    total_inc_unc_j = round(math.sqrt(sum(u * u for u in unc_vals)), 4)

    n_unstable_inc_rows = sum(
        1
        for _, m in eligible_inc_rows
        if (m.baseline is not None and m.baseline.stability != "stable")
        or (
            m.quality is not None
            and m.quality.raw_status is not None
            and m.quality.raw_status.value in {"INVALID", "UNAVAILABLE"}
        )
    )

    ecpc_gross_j = (
        round(total_gross_j / n_corr_verified, 3)
        if completeness_ratio == 1.0 and total_gross_j is not None and n_corr_verified > 0
        else None
    )
    ecpc_inc_j = (
        round(total_inc_j / n_corr_verified, 3)
        if completeness_ratio == 1.0
        and total_inc_j is not None
        and n_corr_verified > 0
        and n_unstable_inc_rows == 0
        else None
    )

    # Always-visible Gross ECPC on homogeneous available gross subset
    ecpc_gross_avail_j: float | None = None
    if eligible_gross_rows and len(identities) == 1:
        n_corr_in_gross_subset = 0
        for r_gr, _ in eligible_gross_rows:
            if r_gr.execution_status is ExecutionStatus.OPERATIONAL_FAILURE:
                continue
            l_gr, v_gr, _ = _resolve_active_record_evaluation(r_gr)
            if (
                l_gr in {EvaluationLayer.L2_DETERMINISTIC, EvaluationLayer.L4_HUMAN_ADJUDICATED}
                and v_gr is EvaluationOutcome.CORRECT
            ):
                n_corr_in_gross_subset += 1
        if n_corr_in_gross_subset > 0:
            gross_sub_sum = sum(
                m.gross_energy.joules
                for _, m in eligible_gross_rows
                if m.gross_energy is not None
            )
            ecpc_gross_avail_j = round(gross_sub_sum / n_corr_in_gross_subset, 3)

    # Dual-ECPC Available/Unstable Subset: ALWAYS compute & expose numeric value when homogeneous data
    # and >= 1 verified correct response exist, paired with explicit instability status and warning.
    ecpc_inc_avail_j: float | None = None
    ecpc_inc_cov_ratio: float | None = None
    ecpc_inc_avail_status: str | None = None
    ecpc_instability_warning: str | None = None
    inc_identities = {
        (m.incremental_energy.method, m.incremental_energy.domain)
        for _, m in eligible_inc_rows
        if m.incremental_energy is not None
    }
    if n_total == 0 or not eligible_inc_rows:
        ecpc_inc_avail_status = "UNAVAILABLE"
    elif len(inc_identities) > 1:
        ecpc_inc_avail_status = "MIXED_DOMAIN"
    else:
        ecpc_inc_cov_ratio = round(len(eligible_inc_rows) / n_total, 4)
        n_corr_in_inc_subset = 0
        for r_inc, _ in eligible_inc_rows:
            if r_inc.execution_status is ExecutionStatus.OPERATIONAL_FAILURE:
                continue
            l_inc, v_inc, _ = _resolve_active_record_evaluation(r_inc)
            if (
                l_inc in {EvaluationLayer.L2_DETERMINISTIC, EvaluationLayer.L4_HUMAN_ADJUDICATED}
                and v_inc is EvaluationOutcome.CORRECT
            ):
                n_corr_in_inc_subset += 1
        if n_corr_in_inc_subset == 0:
            ecpc_inc_avail_status = "NO_CORRECT_RESPONSES"
        else:
            inc_sub_sum = sum(
                m.incremental_energy.joules
                for _, m in eligible_inc_rows
                if m.incremental_energy is not None
            )
            ecpc_inc_avail_j = round(inc_sub_sum / n_corr_in_inc_subset, 3)
            cov_pct = round(ecpc_inc_cov_ratio * 100.0, 1)
            if n_unstable_inc_rows > 0:
                ecpc_inc_avail_status = "UNSTABLE_BASELINE_INCLUDED"
                ecpc_instability_warning = (
                    f"INSTABILE: include {n_unstable_inc_rows}/{len(eligible_inc_rows)} prove con baseline instabile/deriva"
                    + (f" (copertura {cov_pct}%)" if len(eligible_inc_rows) < n_total else "")
                )
            elif ecpc_inc_cov_ratio < float(min_partial_ecpc_coverage):
                ecpc_inc_avail_status = "UNSTABLE_LOW_COVERAGE"
                ecpc_instability_warning = (
                    f"INSTABILE: copertura netta parziale {cov_pct}% (< {min_partial_ecpc_coverage * 100:.0f}%); "
                    "valore mostrato a fini esplorativi"
                )
            elif len(eligible_inc_rows) < n_total:
                ecpc_inc_avail_status = "QUALIFIED_PARTIAL"
                ecpc_instability_warning = (
                    f"PARZIALE: copertura netta {cov_pct}% ({len(eligible_inc_rows)}/{n_total} prove)"
                )
            else:
                ecpc_inc_avail_status = "COMPLETE"

    # Energy per output token & complementary mean energy restricted strictly to verified correct responses C_verified
    e_tok_out_corr: float | None = None
    mean_e_corr_gross_j: float | None = None
    mean_e_corr_inc_j: float | None = None
    if verified_correct_rows:
        corr_gross = []
        corr_inc = []
        corr_tokens = 0
        corr_identities = set()
        corr_inc_identities = set()
        all_corr_valid = True
        for row, meas in verified_correct_rows:
            gq = (
                meas.gross_energy
                if meas is not None and meas.status is MeasurementStatus.COMPLETE
                else None
            )
            if gq is None or not math.isfinite(gq.joules) or gq.joules < 0.0:
                all_corr_valid = False
            else:
                corr_identities.add((gq.method, gq.domain))
                corr_gross.append(gq.joules)
                if row.output_tokens is not None and row.output_tokens > 0:
                    corr_tokens += row.output_tokens
            iq = (
                meas.incremental_energy
                if meas is not None and meas.status is MeasurementStatus.COMPLETE
                else None
            )
            if iq is not None and math.isfinite(iq.joules):
                corr_inc_identities.add((iq.method, iq.domain))
                corr_inc.append(iq.joules)
        if all_corr_valid and len(corr_identities) == 1 and corr_tokens > 0:
            e_tok_out_corr = round(sum(corr_gross) / corr_tokens, 4)
        if corr_gross and len(corr_identities) == 1:
            mean_e_corr_gross_j = round(sum(corr_gross) / len(corr_gross), 3)
        if corr_inc and len(corr_inc_identities) == 1:
            mean_e_corr_inc_j = round(sum(corr_inc) / len(corr_inc), 3)

    inc_signal = classify_incremental_energy_signal(
        total_gross_j,
        total_inc_j,
        total_inc_unc_j,
    )

    # Step 4: Strictly isolated judge_energy_j aggregation (never alters candidate totals or ECPC)
    judge_energy_vals: list[float] = []
    judge_identities: set[tuple[str | None, str | None]] = set()
    for row in rows:
        if row.judge_energy_j is not None and math.isfinite(row.judge_energy_j) and row.judge_energy_j >= 0.0:
            judge_energy_vals.append(float(row.judge_energy_j))
            judge_identities.add((row.judge_energy_method, row.judge_energy_domain))

    n_judge_measured = len(judge_energy_vals)
    judge_homogeneous = len(judge_identities) == 1
    judge_e_method = next(iter(judge_identities))[0] if judge_homogeneous else None
    judge_e_domain = next(iter(judge_identities))[1] if judge_homogeneous else None
    total_iso_judge_j = (
        round(sum(judge_energy_vals), 6) if n_judge_measured > 0 and judge_homogeneous else None
    )
    mean_iso_judge_j = (
        round(sum(judge_energy_vals) / n_judge_measured, 6)
        if n_judge_measured > 0 and judge_homogeneous
        else None
    )

    total_system_with_judge_j: float | None = None
    system_energy_reason: str | None = None
    if not include_judge_energy_in_system_total:
        system_energy_reason = "opt_in_disabled"
    elif n_judge_measured == 0:
        system_energy_reason = "judge_energy_unavailable"
    elif not judge_homogeneous:
        system_energy_reason = "mixed_judge_energy_method_or_domain"
    elif total_gross_j is None:
        system_energy_reason = "candidate_energy_incomplete"
    elif (
        judge_e_method is None
        or judge_e_domain is None
        or energy_method is None
        or energy_domain is None
        or judge_e_method != energy_method
        or judge_e_domain != energy_domain
    ):
        system_energy_reason = "heterogeneous_candidate_vs_judge_energy_domain_or_method"
    else:
        total_system_with_judge_j = round(total_gross_j + total_iso_judge_j, 3)
        system_energy_reason = None

    return MaefEvaluationSummary(
        schema_version="casualwatt.maef-summary/1.0",
        n_total_attempts=n_total,
        n_operational_failures=n_op_failures,
        n_executed_attempts=n_executed,
        n_not_applicable=n_not_applicable,
        n_evaluable_all=n_evaluable_all,
        n_evaluable_executed=n_evaluable_executed,
        n_quality_conclusive_l2=n_concl_l2,
        n_quality_conclusive_l4=n_concl_l4,
        n_quality_conclusive_l3=n_concl_l3,
        n_quality_non_conclusive=n_non_concl,
        n_correct_l2=n_corr_l2,
        n_correct_l4=n_corr_l4,
        n_correct_l3=n_corr_l3,
        n_partially_correct_l2=n_part_l2,
        n_partially_correct_l4=n_part_l4,
        n_partially_correct_l3=n_part_l3,
        n_compliant=n_compliant,
        n_compliance_applicable=n_compliance_applicable,
        passed_constraints_total=passed_constraints_total,
        total_constraints_total=total_constraints_total,
        n_energy_eligible=n_energy_eligible,
        n_energy_ineligible=n_energy_ineligible,
        n_joint_verified_and_energy_eligible=n_joint_verified_and_energy,
        energy_completeness_ratio=completeness_ratio,
        n_missing_energy_attempts=n_energy_ineligible,
        deterministic_accuracy=det_ci.estimate if det_ci else None,
        deterministic_accuracy_ci=det_ci,
        human_adjudicated_accuracy=human_ci.estimate if human_ci else None,
        human_adjudicated_accuracy_ci=human_ci,
        verified_accuracy=verified_ci.estimate if verified_ci else None,
        verified_accuracy_ci=verified_ci,
        verified_accuracy_aggregation_protocol=aggregation_protocol,
        verified_accuracy_ineligibility_reason=(
            "no_conclusive_l2_or_l4_evaluations" if n_concl_verified == 0 else None
        ),
        semantic_accuracy=semantic_ci.estimate if semantic_ci else None,
        semantic_accuracy_ci=semantic_ci,
        partial_correctness_mean_verified=(
            round(ps_sum_verified / ps_count_verified, 4) if ps_count_verified > 0 else None
        ),
        partial_correctness_mean_semantic=(
            round(ps_sum_semantic / ps_count_semantic, 4) if ps_count_semantic > 0 else None
        ),
        operational_failure_rate=round(n_op_failures / n_total, 4) if n_total > 0 else None,
        all_attempt_success_rate=all_att_ci.estimate if all_att_ci else None,
        all_attempt_success_rate_ci=all_att_ci,
        executed_attempt_success_rate=exec_att_ci.estimate if exec_att_ci else None,
        executed_attempt_success_rate_ci=exec_att_ci,
        scoring_coverage_verified=(
            round(n_concl_verified / n_evaluable_executed, 4) if n_evaluable_executed > 0 else None
        ),
        scoring_coverage_verified_all=(
            round(n_concl_verified / n_evaluable_all, 4) if n_evaluable_all > 0 else None
        ),
        scoring_coverage_with_semantic=(
            round((n_concl_verified + n_concl_l3) / n_evaluable_executed, 4)
            if n_evaluable_executed > 0
            else None
        ),
        structural_compliance_rate=(
            round(n_compliant / n_compliance_applicable, 4) if n_compliance_applicable > 0 else None
        ),
        constraint_pass_rate=(
            round(passed_constraints_total / total_constraints_total, 4)
            if total_constraints_total > 0
            else None
        ),
        energy_method=energy_method,
        energy_domain=energy_domain,
        energy_aggregation_reason=energy_reason,
        total_gross_energy_j=total_gross_j,
        total_incremental_energy_j=total_inc_j,
        total_incremental_uncertainty_j=total_inc_unc_j,
        incremental_below_noise_floor=inc_signal.incremental_below_noise_floor,
        incremental_signal_status=inc_signal.incremental_signal_status,
        mean_energy_per_attempt_j=mean_energy_per_attempt_j,
        ecpc_gross_j=ecpc_gross_j,
        ecpc_incremental_j=ecpc_inc_j,
        energy_per_output_token_correct_responses_j=e_tok_out_corr,
        n_judge_energy_measured=n_judge_measured,
        total_isolated_judge_energy_j=total_iso_judge_j,
        mean_isolated_judge_energy_j=mean_iso_judge_j,
        judge_energy_method=judge_e_method,
        judge_energy_domain=judge_e_domain,
        judge_energy_isolated_from_candidate=True,
        include_judge_energy_in_system_total=bool(include_judge_energy_in_system_total),
        total_system_energy_with_judge_j=total_system_with_judge_j,
        system_energy_aggregation_reason=system_energy_reason,
        ecpc_gross_available_j=ecpc_gross_avail_j,
        ecpc_incremental_available_j=ecpc_inc_avail_j,
        ecpc_incremental_coverage_ratio=ecpc_inc_cov_ratio,
        ecpc_incremental_availability_status=ecpc_inc_avail_status,
        ecpc_incremental_min_coverage_threshold=float(min_partial_ecpc_coverage),
        ecpc_instability_warning=ecpc_instability_warning,
        mean_energy_correct_only_gross_j=mean_e_corr_gross_j,
        mean_energy_correct_only_incremental_j=mean_e_corr_inc_j,
    )


def summarize_evaluations(
    evaluations: Iterable[EvaluationRecord],
    measurements: Iterable[MeasurementResult],
    *,
    energy_basis: str,
) -> EvaluationSummary:
    """Summarize declared outcomes and join energy only by run/workload IDs."""
    if energy_basis not in {"gross_energy", "incremental_energy"}:
        raise ValueError("energy_basis must be gross_energy or incremental_energy")
    rows = tuple(evaluations)
    if not rows:
        raise ValueError("at least one evaluation record is required")
    if len({row.evaluation_id for row in rows}) != len(rows):
        raise ValueError("evaluation_id values must be unique")
    context = {(r.dataset_id, r.dataset_revision, r.split, r.scorer_id, r.scorer_version) for r in rows}
    if len(context) != 1:
        raise ValueError("summaries require one dataset revision, split and scorer version")

    measurement_by_workload: dict[tuple[str, str], MeasurementResult] = {}
    for measurement in measurements:
        if not measurement.run_id or not measurement.workload_id:
            continue
        key = (measurement.run_id, measurement.workload_id)
        if key in measurement_by_workload:
            raise ValueError(f"multiple measurement records for {key}")
        measurement_by_workload[key] = measurement

    correct = sum(row.outcome is EvaluationOutcome.CORRECT for row in rows)
    incorrect = sum(row.outcome is EvaluationOutcome.INCORRECT for row in rows)
    partially_correct = sum(row.outcome is EvaluationOutcome.PARTIALLY_CORRECT for row in rows)
    abstained = sum(row.outcome is EvaluationOutcome.ABSTAINED for row in rows)
    excluded = sum(row.outcome is EvaluationOutcome.EXCLUDED for row in rows)
    scored_count = correct + incorrect + partially_correct
    attempted_count = scored_count + abstained
    accuracy_scored = correct / scored_count if scored_count else None
    accuracy_all = correct / attempted_count if attempted_count else None
    accuracy_scored_interval = wilson_interval(correct, scored_count)
    accuracy_all_interval = wilson_interval(correct, attempted_count)

    included = tuple(row for row in rows if row.outcome is not EvaluationOutcome.EXCLUDED)
    quantities = []
    for row in included:
        measurement = measurement_by_workload.get((row.run_id, row.workload_id))
        quantity = (
            getattr(measurement, energy_basis, None)
            if measurement is not None and measurement.status is MeasurementStatus.COMPLETE
            else None
        )
        quantities.append(quantity)
    available = tuple(quantity for quantity in quantities if quantity is not None)
    identities = {(quantity.method, quantity.domain) for quantity in available}
    coverage = len(available)
    domain = next(iter(identities))[1] if len(identities) == 1 else None
    method = next(iter(identities))[0] if len(identities) == 1 else None
    energy_reason = None
    total_energy = energy_per_request = energy_per_correct = None
    if len(identities) > 1:
        energy_reason = "mixed_energy_method_or_domain"
    elif coverage != len(included):
        energy_reason = "measurement_missing_or_selected_energy_unavailable"
    elif not included:
        energy_reason = "no_energy_eligible_evaluations"
    else:
        total_energy = sum(quantity.joules for quantity in quantities)
        energy_per_request = total_energy / len(included)
        if correct:
            energy_per_correct = total_energy / correct
        else:
            energy_reason = "no_correct_answers"

    dataset_id, revision, split, scorer, scorer_version = next(iter(context))
    return EvaluationSummary(
        dataset_id,
        revision,
        split,
        scorer,
        scorer_version,
        correct,
        incorrect,
        abstained,
        excluded,
        accuracy_scored,
        accuracy_scored_interval,
        accuracy_all,
        accuracy_all_interval,
        energy_basis,
        domain,
        method,
        coverage,
        len(included),
        total_energy,
        energy_per_request,
        energy_per_correct,
        energy_reason,
        partially_correct,
    )
