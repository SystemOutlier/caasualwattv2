"""Pareto frontier for accuracy, coverage, and energy per correct answer (ECPC).

MAEF v1.0.1 Step 4 Layer Isolation Invariants:
- Verified layers (L2_deterministic, L4_human_adjudicated, verified_L2_L4) and
  L3_semantic_judge NEVER share a single Pareto frontier.
- Uncalibrated L3_semantic_judge candidates are excluded from Pareto frontiers by
  default (``allow_uncalibrated_semantic_frontier=False``).
- Even calibrated L3_semantic_judge candidates form a strictly separate secondary
  frontier (``is_verified_primary_frontier=False``).
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Iterable

_VERIFIED_PARETO_LAYERS: frozenset[str] = frozenset(
    {"L2_deterministic", "L4_human_adjudicated", "verified_L2_L4"}
)
_VALID_PARETO_LAYERS: frozenset[str] = _VERIFIED_PARETO_LAYERS | {"L3_semantic_judge"}
_VALID_CALIBRATION_STATUSES: frozenset[str] = frozenset(
    {"uncalibrated", "calibrated", "calibration_failed", "calibration_expired"}
)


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
    evaluation_layer: str = "L2_deterministic"
    judge_calibration_status: str | None = None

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
            "evaluation_layer",
        ):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        if self.evaluation_layer not in _VALID_PARETO_LAYERS:
            raise ValueError(
                f"evaluation_layer must be one of {sorted(_VALID_PARETO_LAYERS)} (got {self.evaluation_layer!r})"
            )
        if self.evaluation_layer == "L3_semantic_judge":
            cal = self.judge_calibration_status or "uncalibrated"
            if cal not in _VALID_CALIBRATION_STATUSES:
                raise ValueError(
                    f"judge_calibration_status must be one of {sorted(_VALID_CALIBRATION_STATUSES)} (got {cal!r})"
                )
            object.__setattr__(self, "judge_calibration_status", cal)
        else:
            object.__setattr__(self, "judge_calibration_status", None)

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
    def is_verified_primary_layer(self) -> bool:
        return self.evaluation_layer in _VERIFIED_PARETO_LAYERS

    @property
    def context_key(self) -> tuple[str, str, str, str, str, str, str, str, str, str]:
        return (
            self.dataset_id,
            self.dataset_revision,
            self.split,
            self.scorer_id,
            self.scorer_version,
            self.energy_method,
            self.energy_domain,
            self.execution_target,
            self.evaluation_layer,
            self.judge_calibration_status or "n/a",
        )


@dataclass(frozen=True, slots=True)
class ParetoResult:
    frontier: tuple[ParetoCandidate, ...]
    excluded_below_minimum_coverage: tuple[ParetoCandidate, ...]
    minimum_coverage: float | None
    excluded_uncalibrated_semantic: tuple[ParetoCandidate, ...] = ()
    is_verified_primary_frontier: bool = True


@dataclass(frozen=True, slots=True)
class ParetoPartitionResult:
    partition_key: tuple[str, str, str, str, str, str, str, str, str, str]
    dataset_id: str
    dataset_revision: str
    split: str
    scorer_id: str
    scorer_version: str
    energy_method: str
    energy_domain: str
    execution_target: str
    result: ParetoResult
    evaluation_layer: str = "L2_deterministic"
    judge_calibration_status: str | None = None
    is_verified_primary_frontier: bool = True


def pareto_frontier(
    candidates: Iterable[ParetoCandidate],
    *,
    minimum_coverage: float | None = None,
    allow_uncalibrated_semantic_frontier: bool = False,
) -> ParetoResult:
    rows = tuple(candidates)
    if not rows:
        raise ValueError("at least one Pareto candidate is required")
    if len({row.candidate_id for row in rows}) != len(rows):
        raise ValueError("candidate_id values must be unique")
    contexts = {row.context_key for row in rows}
    if len(contexts) != 1:
        raise ValueError(
            "Pareto candidates require a homogeneous dataset, scorer, energy method/domain, execution_target, and evaluation_layer"
        )
    if minimum_coverage is not None:
        minimum_coverage = float(minimum_coverage)
        if not math.isfinite(minimum_coverage) or not 0.0 <= minimum_coverage <= 1.0:
            raise ValueError("minimum_coverage must be between zero and one")

    is_verified = rows[0].is_verified_primary_layer
    uncalibrated_semantic = tuple(
        row
        for row in rows
        if row.evaluation_layer == "L3_semantic_judge"
        and row.judge_calibration_status != "calibrated"
        and not allow_uncalibrated_semantic_frontier
    )
    remaining = tuple(row for row in rows if row not in uncalibrated_semantic)

    eligible = tuple(
        row for row in remaining if minimum_coverage is None or row.coverage >= minimum_coverage
    )
    excluded_cov = tuple(row for row in remaining if row not in eligible)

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
    return ParetoResult(
        frontier=frontier,
        excluded_below_minimum_coverage=excluded_cov,
        minimum_coverage=minimum_coverage,
        excluded_uncalibrated_semantic=uncalibrated_semantic,
        is_verified_primary_frontier=is_verified,
    )


def partitioned_pareto_frontiers(
    candidates: Iterable[ParetoCandidate],
    *,
    minimum_coverage: float | None = None,
    allow_uncalibrated_semantic_frontier: bool = False,
) -> tuple[ParetoPartitionResult, ...]:
    """Group heterogeneous candidates into separate homogeneous, layer-isolated Pareto frontiers."""
    rows = tuple(candidates)
    if not rows:
        raise ValueError("at least one Pareto candidate is required")
    if len({row.candidate_id for row in rows}) != len(rows):
        raise ValueError("candidate_id values must be unique")

    grouped: dict[tuple[str, str, str, str, str, str, str, str, str, str], list[ParetoCandidate]] = {}
    for row in rows:
        grouped.setdefault(row.context_key, []).append(row)

    partitions: list[ParetoPartitionResult] = []
    for key in sorted(grouped):
        group_rows = grouped[key]
        res = pareto_frontier(
            group_rows,
            minimum_coverage=minimum_coverage,
            allow_uncalibrated_semantic_frontier=allow_uncalibrated_semantic_frontier,
        )
        eval_layer = key[8]
        cal_status = None if key[9] == "n/a" else key[9]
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
                evaluation_layer=eval_layer,
                judge_calibration_status=cal_status,
                is_verified_primary_frontier=eval_layer in _VERIFIED_PARETO_LAYERS,
            )
        )
    return tuple(partitions)
