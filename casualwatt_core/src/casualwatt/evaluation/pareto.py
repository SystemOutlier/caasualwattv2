"""Pareto frontier for accuracy, coverage, and energy per correct answer (ECPC)."""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Iterable


@dataclass(frozen=True, slots=True)
class ParetoCandidate:
    candidate_id: str
    dataset_id: str
    dataset_revision: str
    split: str
    scorer_id: str
    scorer_version: str
    energy_method: str
    energy_domain: str
    accuracy_scored: float
    coverage: float
    energy_per_correct_answer_j: float
    execution_target: str = "unspecified"

    def __post_init__(self) -> None:
        for name in (
            "candidate_id",
            "dataset_id",
            "dataset_revision",
            "split",
            "scorer_id",
            "scorer_version",
            "energy_method",
            "energy_domain",
            "execution_target",
        ):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        for name in ("accuracy_scored", "coverage", "energy_per_correct_answer_j"):
            value = float(getattr(self, name))
            if not math.isfinite(value):
                raise ValueError(f"{name} must be finite")
            if name in {"accuracy_scored", "coverage"} and not 0.0 <= value <= 1.0:
                raise ValueError(f"{name} must be between zero and one")
            if name == "energy_per_correct_answer_j" and value < 0.0:
                raise ValueError(f"{name} must be non-negative")
            object.__setattr__(self, name, value)
        if self.accuracy_scored == 0.0:
            raise ValueError("energy per correct answer is undefined when accuracy is zero")

    @property
    def context_key(self) -> tuple[str, str, str, str, str, str, str, str]:
        return (
            self.dataset_id,
            self.dataset_revision,
            self.split,
            self.scorer_id,
            self.scorer_version,
            self.energy_method,
            self.energy_domain,
            self.execution_target,
        )


@dataclass(frozen=True, slots=True)
class ParetoResult:
    frontier: tuple[ParetoCandidate, ...]
    excluded_below_minimum_coverage: tuple[ParetoCandidate, ...]
    minimum_coverage: float | None


@dataclass(frozen=True, slots=True)
class ParetoPartitionResult:
    partition_key: tuple[str, str, str, str, str, str, str, str]
    dataset_id: str
    dataset_revision: str
    split: str
    scorer_id: str
    scorer_version: str
    energy_method: str
    energy_domain: str
    execution_target: str
    result: ParetoResult


def pareto_frontier(
    candidates: Iterable[ParetoCandidate], *, minimum_coverage: float | None = None
) -> ParetoResult:
    rows = tuple(candidates)
    if not rows:
        raise ValueError("at least one Pareto candidate is required")
    if len({row.candidate_id for row in rows}) != len(rows):
        raise ValueError("candidate_id values must be unique")
    contexts = {row.context_key for row in rows}
    if len(contexts) != 1:
        raise ValueError(
            "Pareto candidates require a homogeneous dataset, scorer, energy method/domain, and execution_target"
        )
    if minimum_coverage is not None:
        minimum_coverage = float(minimum_coverage)
        if not math.isfinite(minimum_coverage) or not 0.0 <= minimum_coverage <= 1.0:
            raise ValueError("minimum_coverage must be between zero and one")
    eligible = tuple(
        row for row in rows if minimum_coverage is None or row.coverage >= minimum_coverage
    )
    excluded = tuple(row for row in rows if row not in eligible)

    def dominates(a: ParetoCandidate, b: ParetoCandidate) -> bool:
        no_worse = (
            a.energy_per_correct_answer_j <= b.energy_per_correct_answer_j
            and a.accuracy_scored >= b.accuracy_scored
            and a.coverage >= b.coverage
        )
        strictly_better = (
            a.energy_per_correct_answer_j < b.energy_per_correct_answer_j
            or a.accuracy_scored > b.accuracy_scored
            or a.coverage > b.coverage
        )
        return no_worse and strictly_better

    frontier = tuple(
        sorted(
            (
                candidate
                for candidate in eligible
                if not any(dominates(other, candidate) for other in eligible if other != candidate)
            ),
            key=lambda row: (
                row.energy_per_correct_answer_j,
                -row.accuracy_scored,
                -row.coverage,
                row.candidate_id,
            ),
        )
    )
    return ParetoResult(frontier, excluded, minimum_coverage)


def partitioned_pareto_frontiers(
    candidates: Iterable[ParetoCandidate], *, minimum_coverage: float | None = None
) -> tuple[ParetoPartitionResult, ...]:
    """Group heterogeneous candidates into separate homogeneous Pareto frontiers."""
    rows = tuple(candidates)
    if not rows:
        raise ValueError("at least one Pareto candidate is required")
    if len({row.candidate_id for row in rows}) != len(rows):
        raise ValueError("candidate_id values must be unique")

    grouped: dict[tuple[str, str, str, str, str, str, str, str], list[ParetoCandidate]] = {}
    for row in rows:
        grouped.setdefault(row.context_key, []).append(row)

    partitions: list[ParetoPartitionResult] = []
    for key in sorted(grouped):
        group_rows = grouped[key]
        res = pareto_frontier(group_rows, minimum_coverage=minimum_coverage)
        partitions.append(
            ParetoPartitionResult(
                partition_key=key,
                dataset_id=key[0],
                dataset_revision=key[1],
                split=key[2],
                scorer_id=key[3],
                scorer_version=key[4],
                energy_method=key[5],
                energy_domain=key[6],
                execution_target=key[7],
                result=res,
            )
        )
    return tuple(partitions)

