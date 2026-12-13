"""Paired, task-clustered bootstrap, exact McNemar test, partial score & layer isolation."""
from __future__ import annotations

from dataclasses import dataclass
import math
import random
from typing import Iterable

VALID_PAIRED_EVALUATION_LAYERS: frozenset[str] = frozenset(
    {
        "L2_deterministic",
        "L4_human_adjudicated",
        "verified_L2_L4",
        "L3_semantic_judge",
    }
)
VERIFIED_PAIRED_EVALUATION_LAYERS: frozenset[str] = frozenset(
    {
        "L2_deterministic",
        "L4_human_adjudicated",
        "verified_L2_L4",
    }
)
VALID_JUDGE_CALIBRATION_STATUSES: frozenset[str] = frozenset(
    {
        "uncalibrated",
        "calibrated",
        "calibration_failed",
        "calibration_expired",
    }
)


@dataclass(frozen=True, slots=True)
class PairedTaskObservation:
    candidate_id: str
    task_id: str
    replicate_id: str
    correct: bool | None
    energy_j: float
    energy_method: str
    energy_domain: str
    evaluation_layer: str = "L2_deterministic"
    judge_calibration_status: str | None = None
    partial_score: float | None = None
    allow_signed_energy: bool = False

    def __post_init__(self) -> None:
        for name in ("candidate_id", "task_id", "replicate_id", "energy_method", "energy_domain"):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        if self.correct is not None and not isinstance(self.correct, bool):
            raise ValueError("correct must be bool or None (abstention/unscored attempt)")
        energy = float(self.energy_j)
        if not math.isfinite(energy) or (energy < 0 and not self.allow_signed_energy):
            raise ValueError("energy_j must be finite and non-negative (unless allow_signed_energy=True)")
        object.__setattr__(self, "energy_j", energy)
        if self.evaluation_layer not in VALID_PAIRED_EVALUATION_LAYERS:
            raise ValueError(
                f"evaluation_layer must be one of {sorted(VALID_PAIRED_EVALUATION_LAYERS)}"
            )
        if self.evaluation_layer == "L3_semantic_judge":
            status = self.judge_calibration_status or "uncalibrated"
            if status not in VALID_JUDGE_CALIBRATION_STATUSES:
                raise ValueError(
                    f"judge_calibration_status must be one of {sorted(VALID_JUDGE_CALIBRATION_STATUSES)}"
                )
            object.__setattr__(self, "judge_calibration_status", status)
        elif self.judge_calibration_status is not None:
            if self.judge_calibration_status not in VALID_JUDGE_CALIBRATION_STATUSES:
                raise ValueError(
                    f"judge_calibration_status must be one of {sorted(VALID_JUDGE_CALIBRATION_STATUSES)}"
                )
        if self.partial_score is not None:
            ps = float(self.partial_score)
            if not math.isfinite(ps) or not 0.0 <= ps <= 1.0:
                raise ValueError("partial_score must be finite and in [0.0, 1.0]")
            object.__setattr__(self, "partial_score", ps)


@dataclass(frozen=True, slots=True)
class BootstrapInterval:
    lower: float | None
    upper: float | None
    valid_resamples: int
    total_resamples: int
    undefined_fraction: float
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class McNemarExactResult:
    n_paired_scored: int
    n_both_correct: int
    n_candidate_only_correct: int
    n_reference_only_correct: int
    n_both_incorrect: int
    discordant_pairs: int
    exact_p_value: float | None
    mid_p_value: float | None
    odds_ratio: float | None
    odds_ratio_undefined_reason: str | None
    has_repeated_replicates: bool
    unit_of_analysis: str = "paired_task_replicate"
    is_confirmatory: bool = True
    suppression_reason: str | None = None
    note: str | None = None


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
    # MAEF v1.0.1 Step 5 extensions
    evaluation_layer: str = "L2_deterministic"
    judge_calibration_status: str | None = None
    is_verified_comparison: bool = True
    mcnemar_exact: McNemarExactResult | None = None
    primary_confirmatory_method: str = "task_cluster_bootstrap_and_exact_mcnemar"
    candidate_mean_partial_score: float | None = None
    reference_mean_partial_score: float | None = None
    partial_score_difference: float | None = None
    partial_score_difference_ci95: BootstrapInterval | None = None


def _log_binom_pmf_half(n: int, k: int) -> float:
    return (
        math.lgamma(n + 1)
        - math.lgamma(k + 1)
        - math.lgamma(n - k + 1)
        - n * math.log(2.0)
    )


def compute_exact_mcnemar_test(
    candidate_rows: tuple[PairedTaskObservation, ...],
    reference_rows: tuple[PairedTaskObservation, ...],
    *,
    has_repeated_replicates: bool = False,
) -> McNemarExactResult:
    """Exact two-sided binomial McNemar test over paired scored outcomes.

    Confirmatory p-values are computed ONLY when each task contributes a single
    independent paired observation (`has_repeated_replicates=False`). When
    multiple replicates per task are present, observations are clustered and
    violate McNemar's independence assumption: p-values and odds ratios are
    suppressed (`None`, `is_confirmatory=False`) so task-cluster bootstrap is
    enforced as the primary confirmatory inference.
    """
    if len(candidate_rows) != len(reference_rows):
        raise ValueError("candidate_rows and reference_rows must have equal length")

    a = 0  # both correct
    b = 0  # candidate correct, reference incorrect
    c = 0  # candidate incorrect, reference correct
    d = 0  # both incorrect
    for c_row, r_row in zip(candidate_rows, reference_rows):
        if c_row.correct is None or r_row.correct is None:
            continue
        if c_row.correct and r_row.correct:
            a += 1
        elif c_row.correct and not r_row.correct:
            b += 1
        elif not c_row.correct and r_row.correct:
            c += 1
        else:
            d += 1

    n_paired_scored = a + b + c + d
    discordant = b + c
    note_parts: list[str] = []
    if has_repeated_replicates:
        note_parts.append("multiple_replicates_per_task_use_cluster_bootstrap_as_primary")

    if n_paired_scored == 0:
        note_parts.append("no_paired_scored_observations")
        return McNemarExactResult(
            n_paired_scored=0,
            n_both_correct=0,
            n_candidate_only_correct=0,
            n_reference_only_correct=0,
            n_both_incorrect=0,
            discordant_pairs=0,
            exact_p_value=None,
            mid_p_value=None,
            odds_ratio=None,
            odds_ratio_undefined_reason="no_paired_scored_observations",
            has_repeated_replicates=has_repeated_replicates,
            is_confirmatory=False,
            suppression_reason="no_paired_scored_observations",
            note=";".join(note_parts),
        )

    if has_repeated_replicates:
        return McNemarExactResult(
            n_paired_scored=n_paired_scored,
            n_both_correct=a,
            n_candidate_only_correct=b,
            n_reference_only_correct=c,
            n_both_incorrect=d,
            discordant_pairs=discordant,
            exact_p_value=None,
            mid_p_value=None,
            odds_ratio=None,
            odds_ratio_undefined_reason="suppressed_due_to_repeated_replicates_per_task",
            has_repeated_replicates=True,
            is_confirmatory=False,
            suppression_reason="multiple_replicates_per_task_violate_independence_use_task_cluster_bootstrap",
            note=";".join(note_parts),
        )

    if discordant == 0:
        note_parts.append("no_discordant_pairs")
        return McNemarExactResult(
            n_paired_scored=n_paired_scored,
            n_both_correct=a,
            n_candidate_only_correct=0,
            n_reference_only_correct=0,
            n_both_incorrect=d,
            discordant_pairs=0,
            exact_p_value=1.0,
            mid_p_value=1.0,
            odds_ratio=None,
            odds_ratio_undefined_reason="no_discordant_pairs",
            has_repeated_replicates=False,
            is_confirmatory=True,
            suppression_reason=None,
            note=";".join(note_parts),
        )

    k = min(b, c)
    lower_tail = sum(math.exp(_log_binom_pmf_half(discordant, i)) for i in range(k + 1))
    exact_p = min(1.0, 2.0 * lower_tail)
    if b == c:
        mid_p = 1.0
    else:
        strict_tail = sum(math.exp(_log_binom_pmf_half(discordant, i)) for i in range(k))
        pmf_k = math.exp(_log_binom_pmf_half(discordant, k))
        mid_p = min(1.0, 2.0 * strict_tail + pmf_k)

    if c > 0:
        odds_ratio: float | None = b / c
        or_reason: str | None = None
    else:
        odds_ratio = None
        or_reason = "zero_reference_only_discordant_pairs"

    return McNemarExactResult(
        n_paired_scored=n_paired_scored,
        n_both_correct=a,
        n_candidate_only_correct=b,
        n_reference_only_correct=c,
        n_both_incorrect=d,
        discordant_pairs=discordant,
        exact_p_value=exact_p,
        mid_p_value=mid_p,
        odds_ratio=odds_ratio,
        odds_ratio_undefined_reason=or_reason,
        has_repeated_replicates=False,
        is_confirmatory=True,
        suppression_reason=None,
        note=";".join(note_parts) if note_parts else None,
    )


def _metrics(rows: tuple[PairedTaskObservation, ...]) -> dict[str, float | None]:
    attempts = len(rows)
    correct = sum(row.correct is True for row in rows)
    scored = sum(row.correct is not None for row in rows)
    total_energy = sum(row.energy_j for row in rows)
    partial_values = [row.partial_score for row in rows if row.partial_score is not None]
    return {
        "accuracy_scored": correct / scored if scored else None,
        "accuracy_all": correct / attempts if attempts else None,
        "scoring_coverage": scored / attempts if attempts else 0.0,
        "mean_energy": total_energy / attempts if attempts else None,
        "ecpc": total_energy / correct if correct else None,
        "partial_score": (sum(partial_values) / len(partial_values)) if partial_values else None,
    }


def compare_paired_candidates(
    observations: Iterable[PairedTaskObservation],
    *,
    candidate_id: str,
    reference_id: str,
    seed: int = 20261202,
    resamples: int = 4000,
    undefined_ecpc_tolerance: float = 0.05,
    allow_uncalibrated_semantic: bool = False,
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

    # MAEF Step 5: strict evaluation_layer and judge_calibration_status isolation
    layer_identities = {(row.evaluation_layer, row.judge_calibration_status) for row in selected}
    if len(layer_identities) != 1:
        raise ValueError(
            "paired candidates must share one evaluation_layer and judge_calibration_status "
            "(cannot mix L2/L4 verified layers with L3 semantic judge or different calibration states)"
        )
    evaluation_layer, judge_calibration_status = next(iter(layer_identities))
    if (
        evaluation_layer == "L3_semantic_judge"
        and judge_calibration_status != "calibrated"
        and not allow_uncalibrated_semantic
    ):
        raise ValueError(
            "uncalibrated L3_semantic_judge paired comparisons are blocked by default; "
            "pass allow_uncalibrated_semantic=True for exploratory non-verified analysis"
        )
    is_verified_comparison = evaluation_layer in VERIFIED_PAIRED_EVALUATION_LAYERS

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
    has_repeated_replicates = any(len(candidate_tasks[t]) > 1 for t in task_ids)
    candidate_rows = tuple(candidate_tasks[t][r] for t in task_ids for r in sorted(candidate_tasks[t]))
    reference_rows = tuple(reference_tasks[t][r] for t in task_ids for r in sorted(reference_tasks[t]))
    cm, rm = _metrics(candidate_rows), _metrics(reference_rows)

    mcnemar_exact = compute_exact_mcnemar_test(
        candidate_rows,
        reference_rows,
        has_repeated_replicates=has_repeated_replicates,
    )

    metric_names = (
        "accuracy_scored",
        "accuracy_all",
        "scoring_coverage",
        "mean_energy",
        "ecpc",
        "partial_score",
    )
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
        candidate_id=candidate_id,
        reference_id=reference_id,
        task_clusters=len(task_ids),
        candidate_accuracy_scored=cm["accuracy_scored"],
        reference_accuracy_scored=rm["accuracy_scored"],
        accuracy_scored_difference=differences["accuracy_scored"],
        accuracy_scored_difference_ci95=interval("accuracy_scored"),
        candidate_scoring_coverage=float(cm["scoring_coverage"]),
        reference_scoring_coverage=float(rm["scoring_coverage"]),
        scoring_coverage_difference=float(differences["scoring_coverage"]),
        candidate_accuracy_all_attempts=cm["accuracy_all"],
        reference_accuracy_all_attempts=rm["accuracy_all"],
        accuracy_all_attempts_difference=differences["accuracy_all"],
        accuracy_all_attempts_difference_ci95=interval("accuracy_all"),
        candidate_mean_energy_per_attempt_j=float(cm["mean_energy"]),
        reference_mean_energy_per_attempt_j=float(rm["mean_energy"]),
        mean_energy_difference_j=float(differences["mean_energy"]),
        mean_energy_difference_ci95=interval("mean_energy"),
        candidate_energy_per_correct_j=cm["ecpc"],
        reference_energy_per_correct_j=rm["ecpc"],
        energy_per_correct_difference_j=differences["ecpc"],
        energy_per_correct_difference_ci95=interval("ecpc"),
        seed=seed,
        resamples=resamples,
        evaluation_layer=evaluation_layer,
        judge_calibration_status=judge_calibration_status,
        is_verified_comparison=is_verified_comparison,
        mcnemar_exact=mcnemar_exact,
        primary_confirmatory_method=(
            "task_cluster_bootstrap"
            if mcnemar_exact.has_repeated_replicates
            else "task_cluster_bootstrap_and_exact_mcnemar"
        ),
        candidate_mean_partial_score=cm["partial_score"],
        reference_mean_partial_score=rm["partial_score"],
        partial_score_difference=differences["partial_score"],
        partial_score_difference_ci95=interval("partial_score"),
    )
