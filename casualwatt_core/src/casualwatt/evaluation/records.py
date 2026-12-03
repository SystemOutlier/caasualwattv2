"""Independent workload evaluation records and ID-only energy joins."""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import math
from typing import Any, Iterable

from ..domain import MeasurementResult, MeasurementStatus


class EvaluationOutcome(StrEnum):
    CORRECT = "correct"
    INCORRECT = "incorrect"
    ABSTAINED = "abstained"
    EXCLUDED = "excluded"


def wilson_interval(
    successes: int, trials: int, confidence: float = 0.95
) -> tuple[float, float] | None:
    """Two-sided Wilson score interval for a binomial proportion."""
    if trials <= 0 or successes < 0 or successes > trials:
        return None
    z = 1.959963984540054 if abs(confidence - 0.95) < 1e-12 else 1.959963984540054
    proportion = successes / trials
    denominator = 1.0 + z * z / trials
    center = (proportion + z * z / (2.0 * trials)) / denominator
    half_width = (z / denominator) * math.sqrt(
        proportion * (1.0 - proportion) / trials + z * z / (4.0 * trials * trials)
    )
    return max(0.0, center - half_width), min(1.0, center + half_width)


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
        if self.score is not None:
            value = float(self.score)
            if not math.isfinite(value):
                raise ValueError("score must be finite")
            if not self.score_unit or not self.score_unit.strip():
                raise ValueError("score_unit is required when score is supplied")
            object.__setattr__(self, "score", value)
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

    def as_dict(self) -> dict[str, Any]:
        return {name: getattr(self, name) for name in self.__dataclass_fields__}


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
    abstained = sum(row.outcome is EvaluationOutcome.ABSTAINED for row in rows)
    excluded = sum(row.outcome is EvaluationOutcome.EXCLUDED for row in rows)
    scored_count = correct + incorrect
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
    )
