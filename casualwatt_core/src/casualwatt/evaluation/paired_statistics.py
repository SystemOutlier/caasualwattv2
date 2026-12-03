"""Paired, task-clustered bootstrap for candidate energy/quality comparisons."""
from __future__ import annotations

from dataclasses import dataclass
import math
import random
from typing import Iterable


@dataclass(frozen=True, slots=True)
class PairedTaskObservation:
    candidate_id: str
    task_id: str
    replicate_id: str
    correct: bool | None
    energy_j: float
    energy_method: str
    energy_domain: str

    def __post_init__(self) -> None:
        for name in ("candidate_id", "task_id", "replicate_id", "energy_method", "energy_domain"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        if self.correct is not None and not isinstance(self.correct, bool):
            raise ValueError("correct must be bool or None (abstention/unscored attempt)")
        energy = float(self.energy_j)
        if not math.isfinite(energy) or energy < 0:
            raise ValueError("energy_j must be finite and non-negative")
        object.__setattr__(self, "energy_j", energy)


@dataclass(frozen=True, slots=True)
class BootstrapInterval:
    lower: float | None
    upper: float | None
    valid_resamples: int
    total_resamples: int
    undefined_fraction: float
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class PairedComparison:
    candidate_id: str
    reference_id: str
    task_clusters: int
    candidate_accuracy_scored: float | None
    reference_accuracy_scored: float | None
    accuracy_scored_difference: float | None
    accuracy_scored_difference_ci95: BootstrapInterval
    candidate_scoring_coverage: float
    reference_scoring_coverage: float
    scoring_coverage_difference: float
    candidate_accuracy_all_attempts: float | None
    reference_accuracy_all_attempts: float | None
    accuracy_all_attempts_difference: float | None
    accuracy_all_attempts_difference_ci95: BootstrapInterval
    candidate_mean_energy_per_attempt_j: float
    reference_mean_energy_per_attempt_j: float
    mean_energy_difference_j: float
    mean_energy_difference_ci95: BootstrapInterval
    candidate_energy_per_correct_j: float | None
    reference_energy_per_correct_j: float | None
    energy_per_correct_difference_j: float | None
    energy_per_correct_difference_ci95: BootstrapInterval
    seed: int
    resamples: int
    interval_method: str = "percentile_task_cluster_bootstrap_95"


def _metrics(rows: tuple[PairedTaskObservation, ...]) -> dict[str, float | None]:
    attempts = len(rows)
    correct = sum(row.correct is True for row in rows)
    scored = sum(row.correct is not None for row in rows)
    total_energy = sum(row.energy_j for row in rows)
    return {
        "accuracy_scored": correct / scored if scored else None,
        "accuracy_all": correct / attempts if attempts else None,
        "scoring_coverage": scored / attempts if attempts else 0.0,
        "mean_energy": total_energy / attempts if attempts else None,
        "ecpc": total_energy / correct if correct else None,
    }


def compare_paired_candidates(
    observations: Iterable[PairedTaskObservation],
    *,
    candidate_id: str,
    reference_id: str,
    seed: int = 20261202,
    resamples: int = 4000,
    undefined_ecpc_tolerance: float = 0.05,
) -> PairedComparison:
    if candidate_id == reference_id:
        raise ValueError("candidate_id and reference_id must differ")
    if isinstance(resamples, bool) or not isinstance(resamples, int) or resamples < 100:
        raise ValueError("resamples must be an integer >= 100")
    tolerance = float(undefined_ecpc_tolerance)
    if not math.isfinite(tolerance) or not 0.0 <= tolerance < 1.0:
        raise ValueError("undefined_ecpc_tolerance must be in [0, 1)")
    rows = tuple(observations)
    selected = tuple(row for row in rows if row.candidate_id in {candidate_id, reference_id})
    if not selected:
        raise ValueError("no observations for requested candidates")
    if len(selected) != len(rows):
        raise ValueError("observations contain candidates outside the requested pair")
    identities = {(row.energy_method, row.energy_domain) for row in selected}
    if len(identities) != 1:
        raise ValueError("paired candidates must use one energy method and domain")
    keys = [(row.candidate_id, row.task_id, row.replicate_id) for row in selected]
    if len(keys) != len(set(keys)):
        raise ValueError("candidate/task/replicate observations must be unique")

    by_candidate: dict[str, dict[str, dict[str, PairedTaskObservation]]] = {
        candidate_id: {},
        reference_id: {},
    }
    for row in selected:
        by_candidate[row.candidate_id].setdefault(row.task_id, {})[row.replicate_id] = row
    candidate_tasks = by_candidate[candidate_id]
    reference_tasks = by_candidate[reference_id]
    if not candidate_tasks or set(candidate_tasks) != set(reference_tasks):
        raise ValueError("candidates must have exactly the same paired task IDs")
    for task in candidate_tasks:
        if set(candidate_tasks[task]) != set(reference_tasks[task]):
            raise ValueError(f"replicate IDs are not paired for task {task!r}")

    task_ids = tuple(sorted(candidate_tasks))
    candidate_rows = tuple(candidate_tasks[t][r] for t in task_ids for r in sorted(candidate_tasks[t]))
    reference_rows = tuple(reference_tasks[t][r] for t in task_ids for r in sorted(reference_tasks[t]))
    cm, rm = _metrics(candidate_rows), _metrics(reference_rows)

    metric_names = ("accuracy_scored", "accuracy_all", "scoring_coverage", "mean_energy", "ecpc")
    distributions: dict[str, list[float]] = {name: [] for name in metric_names}
    rng = random.Random(seed)
    for _ in range(resamples):
        sampled = [rng.choice(task_ids) for _ in task_ids]
        c_sample = tuple(candidate_tasks[t][r] for t in sampled for r in sorted(candidate_tasks[t]))
        r_sample = tuple(reference_tasks[t][r] for t in sampled for r in sorted(reference_tasks[t]))
        c_boot, r_boot = _metrics(c_sample), _metrics(r_sample)
        for name in metric_names:
            cv, rv = c_boot[name], r_boot[name]
            if cv is None or rv is None:
                continue
            distributions[name].append(cv - rv)

    def interval(name: str) -> BootstrapInterval:
        values = sorted(distributions[name])
        invalid = resamples - len(values)
        fraction = invalid / resamples
        if not values:
            return BootstrapInterval(None, None, 0, resamples, fraction, "no_valid_bootstrap_resamples")
        if fraction > tolerance:
            reason = (
                "undefined_ecpc_resamples_exceed_tolerance"
                if name == "ecpc"
                else "undefined_resamples_exceed_tolerance"
            )
            return BootstrapInterval(None, None, len(values), resamples, fraction, reason)
        lo = values[max(0, math.ceil(0.025 * len(values)) - 1)]
        hi = values[max(0, math.ceil(0.975 * len(values)) - 1)]
        return BootstrapInterval(lo, hi, len(values), resamples, fraction)

    differences = {
        name: (cm[name] - rm[name]) if cm[name] is not None and rm[name] is not None else None
        for name in metric_names
    }
    return PairedComparison(
        candidate_id,
        reference_id,
        len(task_ids),
        cm["accuracy_scored"],
        rm["accuracy_scored"],
        differences["accuracy_scored"],
        interval("accuracy_scored"),
        float(cm["scoring_coverage"]),
        float(rm["scoring_coverage"]),
        float(differences["scoring_coverage"]),
        cm["accuracy_all"],
        rm["accuracy_all"],
        differences["accuracy_all"],
        interval("accuracy_all"),
        float(cm["mean_energy"]),
        float(rm["mean_energy"]),
        float(differences["mean_energy"]),
        interval("mean_energy"),
        cm["ecpc"],
        rm["ecpc"],
        differences["ecpc"],
        interval("ecpc"),
        seed,
        resamples,
    )
