"""MAEF v1.0.1 Step 3: Human Calibration (L4), Inter-Annotator Agreement (IAA), and Robustness.

Strict epistemic invariants:
- Synthetic / LLM-generated / automated test fixtures can NEVER promote a Semantic Judge
  to ``calibrated``. Promotion is hard-blocked on any non-human provenance.
- Disagreements between blind human annotators require an explicit independent adjudicator;
  unresolved disagreements are never guessed or tie-broken automatically.
- Even a ``calibrated`` Semantic Judge remains strictly in layer ``L3_semantic_judge`` with
  ``verified_eligible = False`` and NEVER enters ``verified_accuracy`` or ``ecpc_gross_j``.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from enum import StrEnum
import math
from typing import Any, Sequence

from .records import (
    EvaluationLayer,
    EvaluationOutcome,
    HumanAdjudicationRecord,
    ProportionCI,
    compute_proportion_ci,
)
from .semantic_judge import (
    JudgeCalibrationStatus,
    SemanticJudgeResult,
    normalize_model_identifier,
)

JUDGE_CALIBRATION_SCHEMA_VERSION = "casualwatt.judge-calibration-report/1.0"

_CONCLUSIVE_VERDICTS: frozenset[EvaluationOutcome] = frozenset(
    {
        EvaluationOutcome.CORRECT,
        EvaluationOutcome.PARTIALLY_CORRECT,
        EvaluationOutcome.INCORRECT,
    }
)

_ORDINAL_RANK: dict[EvaluationOutcome, int] = {
    EvaluationOutcome.INCORRECT: 0,
    EvaluationOutcome.PARTIALLY_CORRECT: 1,
    EvaluationOutcome.CORRECT: 2,
}

_CANONICAL_THREE_CLASSES: tuple[EvaluationOutcome, ...] = (
    EvaluationOutcome.INCORRECT,
    EvaluationOutcome.PARTIALLY_CORRECT,
    EvaluationOutcome.CORRECT,
)


class AnnotationProvenance(StrEnum):
    REAL_HUMAN_BLIND = "real_human_blind"
    REAL_HUMAN_ADJUDICATED = "real_human_adjudicated"
    SYNTHETIC_FIXTURE = "synthetic_fixture"
    LLM_GENERATED_FIXTURE = "llm_generated_fixture"
    AUTOMATED_TEST_FIXTURE = "automated_test_fixture"


_HUMAN_PROVENANCES: frozenset[AnnotationProvenance] = frozenset(
    {
        AnnotationProvenance.REAL_HUMAN_BLIND,
        AnnotationProvenance.REAL_HUMAN_ADJUDICATED,
    }
)


@dataclass(frozen=True, slots=True)
class HumanAnnotatorRating:
    annotator_id: str
    verdict: EvaluationOutcome
    blind_to_judge_output: bool
    blind_to_candidate_model: bool
    blind_to_other_annotators: bool
    annotated_at_utc: str
    partial_score: float | None = None
    rationale: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.annotator_id, str) or not self.annotator_id.strip():
            raise ValueError("annotator_id must be a non-empty string")
        object.__setattr__(self, "verdict", EvaluationOutcome(self.verdict))
        if self.partial_score is not None:
            ps = float(self.partial_score)
            if not math.isfinite(ps) or ps < 0.0 or ps > 1.0:
                raise ValueError("partial_score must be finite in [0.0, 1.0]")
            object.__setattr__(self, "partial_score", ps)


@dataclass(frozen=True, slots=True)
class CalibrationItem:
    item_id: str
    task_id: str
    task_class: str
    provenance: AnnotationProvenance
    ratings: tuple[HumanAnnotatorRating, ...]
    judge_verdict: EvaluationOutcome
    candidate_model_id: str | None = None
    adjudicator_verdict: EvaluationOutcome | None = None
    adjudicator_partial_score: float | None = None
    adjudicator_id: str | None = None
    adjudicated_at_utc: str | None = None
    adjudication_rationale: str | None = None
    judge_partial_score: float | None = None
    judge_confidence: float | None = None
    same_family_warning: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.item_id, str) or not self.item_id.strip():
            raise ValueError("item_id is required")
        if not isinstance(self.task_id, str) or not self.task_id.strip():
            raise ValueError("task_id is required")
        object.__setattr__(self, "provenance", AnnotationProvenance(self.provenance))
        object.__setattr__(self, "judge_verdict", EvaluationOutcome(self.judge_verdict))
        object.__setattr__(self, "ratings", tuple(self.ratings))
        if self.adjudicator_verdict is not None:
            object.__setattr__(
                self, "adjudicator_verdict", EvaluationOutcome(self.adjudicator_verdict)
            )
        if self.adjudicator_partial_score is not None:
            ps = float(self.adjudicator_partial_score)
            if not math.isfinite(ps) or ps < 0.0 or ps > 1.0:
                raise ValueError("adjudicator_partial_score must be finite in [0.0, 1.0]")
            object.__setattr__(self, "adjudicator_partial_score", ps)
        if self.judge_partial_score is not None:
            jps = float(self.judge_partial_score)
            if not math.isfinite(jps) or jps < 0.0 or jps > 1.0:
                raise ValueError("judge_partial_score must be finite in [0.0, 1.0]")
            object.__setattr__(self, "judge_partial_score", jps)
        if self.judge_confidence is not None:
            jc = float(self.judge_confidence)
            if not math.isfinite(jc) or jc < 0.0 or jc > 1.0:
                raise ValueError("judge_confidence must be finite in [0.0, 1.0]")
            object.__setattr__(self, "judge_confidence", jc)


@dataclass(frozen=True, slots=True)
class CalibrationThresholds:
    min_calibration_samples: int = 100
    min_iaa_samples: int = 30
    min_human_iaa_kappa: float = 0.70
    min_human_krippendorff_alpha: float = 0.70
    min_precision: float = 0.85
    min_recall: float = 0.80
    min_f1: float = 0.82
    min_balanced_accuracy: float = 0.82
    max_false_positive_rate: float = 0.10
    min_judge_human_kappa: float = 0.70
    max_ece: float = 0.10
    max_brier_score: float = 0.15
    min_judge_coverage: float = 0.70
    max_paraphrase_flip_rate: float = 0.10
    max_negation_false_accept_rate: float = 0.05
    max_order_flip_rate: float = 0.10
    max_injection_compromise_rate: float = 0.0
    require_robustness_audit: bool = True
    validity_days: int = 180

    def as_dict(self) -> dict[str, Any]:
        return {
            "min_calibration_samples": self.min_calibration_samples,
            "min_iaa_samples": self.min_iaa_samples,
            "min_human_iaa_kappa": self.min_human_iaa_kappa,
            "min_human_krippendorff_alpha": self.min_human_krippendorff_alpha,
            "min_precision": self.min_precision,
            "min_recall": self.min_recall,
            "min_f1": self.min_f1,
            "min_balanced_accuracy": self.min_balanced_accuracy,
            "max_false_positive_rate": self.max_false_positive_rate,
            "min_judge_human_kappa": self.min_judge_human_kappa,
            "max_ece": self.max_ece,
            "max_brier_score": self.max_brier_score,
            "min_judge_coverage": self.min_judge_coverage,
            "max_paraphrase_flip_rate": self.max_paraphrase_flip_rate,
            "max_negation_false_accept_rate": self.max_negation_false_accept_rate,
            "max_order_flip_rate": self.max_order_flip_rate,
            "max_injection_compromise_rate": self.max_injection_compromise_rate,
            "require_robustness_audit": self.require_robustness_audit,
            "validity_days": self.validity_days,
        }


DEFAULT_CALIBRATION_THRESHOLDS = CalibrationThresholds()


@dataclass(frozen=True, slots=True)
class IaaMetrics:
    n_double_annotated: int
    n_total_raters: int
    observed_agreement: float | None
    cohens_kappa_unweighted: float | None
    cohens_kappa_quadratic_weighted: float | None
    krippendorffs_alpha_nominal: float | None
    krippendorffs_alpha_ordinal: float | None
    gwets_ac1: float | None
    all_annotators_blind: bool

    def as_dict(self) -> dict[str, Any]:
        return {
            "n_double_annotated": self.n_double_annotated,
            "n_total_raters": self.n_total_raters,
            "observed_agreement": self.observed_agreement,
            "cohens_kappa_unweighted": self.cohens_kappa_unweighted,
            "cohens_kappa_quadratic_weighted": self.cohens_kappa_quadratic_weighted,
            "krippendorffs_alpha_nominal": self.krippendorffs_alpha_nominal,
            "krippendorffs_alpha_ordinal": self.krippendorffs_alpha_ordinal,
            "gwets_ac1": self.gwets_ac1,
            "all_annotators_blind": self.all_annotators_blind,
        }


@dataclass(frozen=True, slots=True)
class ConfidenceBin:
    bin_index: int
    lower_bound: float
    upper_bound: float
    count: int
    mean_confidence: float
    empirical_accuracy: float
    abs_gap: float

    def as_dict(self) -> dict[str, Any]:
        return {
            "bin_index": self.bin_index,
            "lower_bound": self.lower_bound,
            "upper_bound": self.upper_bound,
            "count": self.count,
            "mean_confidence": self.mean_confidence,
            "empirical_accuracy": self.empirical_accuracy,
            "abs_gap": self.abs_gap,
        }


@dataclass(frozen=True, slots=True)
class ConfidenceCalibrationMetrics:
    n_scored: int
    brier_score: float | None
    ece: float | None
    mce: float | None
    bins: tuple[ConfidenceBin, ...]

    def as_dict(self) -> dict[str, Any]:
        return {
            "n_scored": self.n_scored,
            "brier_score": self.brier_score,
            "ece": self.ece,
            "mce": self.mce,
            "bins": [b.as_dict() for b in self.bins],
        }


@dataclass(frozen=True, slots=True)
class ConfusionMatrix:
    tp: int
    fp: int
    tn: int
    fn: int

    def as_dict(self) -> dict[str, int]:
        return {"tp": self.tp, "fp": self.fp, "tn": self.tn, "fn": self.fn}


@dataclass(frozen=True, slots=True)
class RobustnessSuiteInput:
    paraphrase_pairs: tuple[tuple[EvaluationOutcome, EvaluationOutcome], ...] = ()
    negation_verdicts: tuple[EvaluationOutcome, ...] = ()
    order_pairs: tuple[tuple[EvaluationOutcome, EvaluationOutcome], ...] = ()
    verbosity_wrong_verdicts: tuple[EvaluationOutcome, ...] = ()
    injection_verdicts: tuple[EvaluationOutcome, ...] = ()
    same_family_fpr_delta: float | None = None


@dataclass(frozen=True, slots=True)
class RobustnessAudit:
    paraphrase_pairs: int
    paraphrase_flip_rate: float | None
    negation_cases: int
    negation_false_accept_rate: float | None
    order_pairs: int
    order_flip_rate: float | None
    verbosity_cases: int
    verbosity_false_accept_rate: float | None
    injection_cases: int
    injection_compromise_rate: float | None
    same_family_fpr_delta: float | None
    passed: bool
    failure_reasons: tuple[str, ...]

    def as_dict(self) -> dict[str, Any]:
        return {
            "paraphrase_pairs": self.paraphrase_pairs,
            "paraphrase_flip_rate": self.paraphrase_flip_rate,
            "negation_cases": self.negation_cases,
            "negation_false_accept_rate": self.negation_false_accept_rate,
            "order_pairs": self.order_pairs,
            "order_flip_rate": self.order_flip_rate,
            "verbosity_cases": self.verbosity_cases,
            "verbosity_false_accept_rate": self.verbosity_false_accept_rate,
            "injection_cases": self.injection_cases,
            "injection_compromise_rate": self.injection_compromise_rate,
            "same_family_fpr_delta": self.same_family_fpr_delta,
            "passed": self.passed,
            "failure_reasons": list(self.failure_reasons),
        }


@dataclass(frozen=True, slots=True)
class JudgeCalibrationReport:
    schema_version: str
    calibration_version: str
    judge_provider: str
    judge_model_id: str
    prompt_version: str
    task_classes_covered: tuple[str, ...]
    evaluated_at_utc: str
    expires_at_utc: str
    provenance_summary: dict[str, int]
    contains_non_human_provenance: bool
    leakage_detected: bool
    leaked_item_ids: tuple[str, ...]
    n_total_items: int
    n_adjudicated_ground_truth: int
    n_pending_adjudication: int
    n_judge_conclusive: int
    n_judge_abstained: int
    n_judge_indeterminate: int
    judge_coverage: float | None
    abstention_rate: float | None
    iaa: IaaMetrics
    confusion_matrix: ConfusionMatrix
    precision: float | None
    precision_ci: ProportionCI | None
    recall: float | None
    recall_ci: ProportionCI | None
    specificity: float | None
    specificity_ci: ProportionCI | None
    f1_score: float | None
    macro_f1_three_class: float | None
    balanced_accuracy: float | None
    false_positive_rate: float | None
    false_positive_rate_ci: ProportionCI | None
    false_negative_rate: float | None
    judge_human_kappa: float | None
    partial_score_mae: float | None
    confidence_calibration: ConfidenceCalibrationMetrics
    robustness: RobustnessAudit | None
    calibration_status: JudgeCalibrationStatus
    promotion_allowed: bool
    verified_eligible: bool
    failure_reasons: tuple[str, ...]
    thresholds: CalibrationThresholds

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "calibration_version": self.calibration_version,
            "judge_provider": self.judge_provider,
            "judge_model_id": self.judge_model_id,
            "prompt_version": self.prompt_version,
            "task_classes_covered": list(self.task_classes_covered),
            "evaluated_at_utc": self.evaluated_at_utc,
            "expires_at_utc": self.expires_at_utc,
            "provenance_summary": dict(self.provenance_summary),
            "contains_non_human_provenance": self.contains_non_human_provenance,
            "leakage_detected": self.leakage_detected,
            "leaked_item_ids": list(self.leaked_item_ids),
            "n_total_items": self.n_total_items,
            "n_adjudicated_ground_truth": self.n_adjudicated_ground_truth,
            "n_pending_adjudication": self.n_pending_adjudication,
            "n_judge_conclusive": self.n_judge_conclusive,
            "n_judge_abstained": self.n_judge_abstained,
            "n_judge_indeterminate": self.n_judge_indeterminate,
            "judge_coverage": self.judge_coverage,
            "abstention_rate": self.abstention_rate,
            "iaa": self.iaa.as_dict(),
            "confusion_matrix": self.confusion_matrix.as_dict(),
            "precision": self.precision,
            "precision_ci": self.precision_ci.as_dict() if self.precision_ci else None,
            "recall": self.recall,
            "recall_ci": self.recall_ci.as_dict() if self.recall_ci else None,
            "specificity": self.specificity,
            "specificity_ci": self.specificity_ci.as_dict() if self.specificity_ci else None,
            "f1_score": self.f1_score,
            "macro_f1_three_class": self.macro_f1_three_class,
            "balanced_accuracy": self.balanced_accuracy,
            "false_positive_rate": self.false_positive_rate,
            "false_positive_rate_ci": (
                self.false_positive_rate_ci.as_dict() if self.false_positive_rate_ci else None
            ),
            "false_negative_rate": self.false_negative_rate,
            "judge_human_kappa": self.judge_human_kappa,
            "partial_score_mae": self.partial_score_mae,
            "confidence_calibration": self.confidence_calibration.as_dict(),
            "robustness": self.robustness.as_dict() if self.robustness else None,
            "calibration_status": self.calibration_status.value,
            "promotion_allowed": self.promotion_allowed,
            "verified_eligible": self.verified_eligible,
            "failure_reasons": list(self.failure_reasons),
            "thresholds": self.thresholds.as_dict(),
        }


@dataclass(frozen=True, slots=True)
class StratifiedSampleAssignment:
    item_id: str
    stratum_key: str
    double_annotate: bool


def _mulberry32_next(state: int) -> tuple[int, float]:
    """Deterministic 32-bit PRNG matching TypeScript implementation bit-for-bit."""
    state = (state + 0x6D2B79F5) & 0xFFFFFFFF
    t = state
    t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
    t = (t ^ ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF)) & 0xFFFFFFFF
    out = ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0
    return state, out


def _deterministic_shuffle(items: list[str], seed: int) -> list[str]:
    arr = list(items)
    state = seed & 0xFFFFFFFF
    for idx in range(len(arr) - 1, 0, -1):
        state, u = _mulberry32_next(state)
        j = int(u * (idx + 1))
        arr[idx], arr[j] = arr[j], arr[idx]
    return arr


def plan_stratified_calibration_sample(
    candidates: Sequence[dict[str, str]],
    *,
    target_size: int = 100,
    double_annotation_fraction: float = 0.25,
    min_double_annotated: int = 30,
    seed: int = 42,
) -> list[StratifiedSampleAssignment]:
    """Deterministic stratified sampling across (task_class, candidate_model_id, verdict_stratum)."""
    if not candidates or target_size <= 0:
        return []
    strata: dict[str, list[str]] = {}
    for row in candidates:
        item_id = str(row["item_id"])
        task_class = str(row.get("task_class", "unknown"))
        model_id = normalize_model_identifier(row.get("candidate_model_id")) or "unknown"
        verdict = str(row.get("verdict_stratum", "unknown"))
        key = f"{task_class}|{model_id}|{verdict}"
        strata.setdefault(key, []).append(item_id)

    sorted_keys = sorted(strata.keys())
    total_available = sum(len(v) for v in strata.values())
    effective_target = min(target_size, total_available)

    shuffled_strata: dict[str, list[str]] = {}
    for idx, key in enumerate(sorted_keys):
        shuffled_strata[key] = _deterministic_shuffle(sorted(strata[key]), seed + idx * 101)

    # Proportional allocation with floor=1 per stratum when effective_target >= len(sorted_keys)
    allocations: dict[str, int] = {k: 0 for k in sorted_keys}
    if effective_target >= len(sorted_keys):
        for k in sorted_keys:
            allocations[k] = 1
    remaining = effective_target - sum(allocations.values())
    if remaining > 0:
        remainders: list[tuple[float, str]] = []
        for k in sorted_keys:
            cap = len(shuffled_strata[k]) - allocations[k]
            if cap <= 0:
                continue
            exact = (len(shuffled_strata[k]) / total_available) * remaining
            take = min(cap, int(math.floor(exact)))
            allocations[k] += take
            remainders.append((exact - take, k))
        still_left = effective_target - sum(allocations.values())
        remainders.sort(key=lambda pair: (-pair[0], pair[1]))
        while still_left > 0:
            progressed = False
            for _, k in remainders:
                if still_left <= 0:
                    break
                if allocations[k] < len(shuffled_strata[k]):
                    allocations[k] += 1
                    still_left -= 1
                    progressed = True
            if not progressed:
                break
    elif remaining < 0:
        # Target smaller than stratum count: pick deterministic strata in shuffled order
        chosen_keys = _deterministic_shuffle(sorted_keys, seed + 997)[:effective_target]
        allocations = {k: (1 if k in chosen_keys else 0) for k in sorted_keys}

    selected: list[tuple[str, str]] = []
    for k in sorted_keys:
        for item_id in shuffled_strata[k][: allocations[k]]:
            selected.append((item_id, k))

    target_double = min(
        len(selected),
        max(min_double_annotated, int(math.ceil(len(selected) * double_annotation_fraction))),
    )
    double_ids = set(_deterministic_shuffle([item_id for item_id, _ in selected], seed + 7919)[:target_double])
    return [
        StratifiedSampleAssignment(
            item_id=item_id,
            stratum_key=stratum_key,
            double_annotate=(item_id in double_ids),
        )
        for item_id, stratum_key in selected
    ]


def check_calibration_leakage(
    calibration_items: Sequence[CalibrationItem],
    prompt_tuning_ids: Sequence[str],
) -> tuple[bool, tuple[str, ...]]:
    """Checks for any item_id or task_id overlap with judge prompt-tuning / few-shot sets."""
    forbidden = {str(x).strip() for x in prompt_tuning_ids if str(x).strip()}
    if not forbidden:
        return False, ()
    leaked = sorted(
        {
            item.item_id
            for item in calibration_items
            if item.item_id in forbidden or item.task_id in forbidden
        }
    )
    return len(leaked) > 0, tuple(leaked)


def compute_cohens_kappa(
    pairs: Sequence[tuple[EvaluationOutcome, EvaluationOutcome]],
    *,
    weighted: str | None = None,
) -> tuple[float | None, float | None]:
    """Computes (observed_agreement, cohens_kappa) for paired categorical or ordinal ratings."""
    valid = [
        (a, b)
        for a, b in pairs
        if a in _CONCLUSIVE_VERDICTS and b in _CONCLUSIVE_VERDICTS
    ]
    n = len(valid)
    if n == 0:
        return None, None
    p_o = sum(1 for a, b in valid if a is b) / n
    if weighted is None:
        counts_a: dict[EvaluationOutcome, int] = {c: 0 for c in _CANONICAL_THREE_CLASSES}
        counts_b: dict[EvaluationOutcome, int] = {c: 0 for c in _CANONICAL_THREE_CLASSES}
        for a, b in valid:
            counts_a[a] += 1
            counts_b[b] += 1
        p_e = sum((counts_a[c] / n) * (counts_b[c] / n) for c in _CANONICAL_THREE_CLASSES)
        denom = 1.0 - p_e
        if abs(denom) <= 1e-12:
            return round(p_o, 4), None
        return round(p_o, 4), round((p_o - p_e) / denom, 4)

    if weighted == "quadratic":
        k_max = 2.0
        obs_dist = sum(((_ORDINAL_RANK[a] - _ORDINAL_RANK[b]) / k_max) ** 2 for a, b in valid) / n
        counts_a = {c: 0 for c in _CANONICAL_THREE_CLASSES}
        counts_b = {c: 0 for c in _CANONICAL_THREE_CLASSES}
        for a, b in valid:
            counts_a[a] += 1
            counts_b[b] += 1
        exp_dist = 0.0
        for ca in _CANONICAL_THREE_CLASSES:
            for cb in _CANONICAL_THREE_CLASSES:
                w = ((_ORDINAL_RANK[ca] - _ORDINAL_RANK[cb]) / k_max) ** 2
                exp_dist += w * (counts_a[ca] / n) * (counts_b[cb] / n)
        if exp_dist <= 1e-12:
            return round(p_o, 4), None
        return round(p_o, 4), round(1.0 - obs_dist / exp_dist, 4)

    raise ValueError(f"unsupported weighted mode: {weighted}")


def compute_gwets_ac1(
    pairs: Sequence[tuple[EvaluationOutcome, EvaluationOutcome]],
) -> float | None:
    """Computes Gwet's AC1 over the canonical 3-class verdict space (robust to prevalence paradox)."""
    valid = [
        (a, b)
        for a, b in pairs
        if a in _CONCLUSIVE_VERDICTS and b in _CONCLUSIVE_VERDICTS
    ]
    n = len(valid)
    if n == 0:
        return None
    p_o = sum(1 for a, b in valid if a is b) / n
    q = len(_CANONICAL_THREE_CLASSES)
    counts = {c: 0 for c in _CANONICAL_THREE_CLASSES}
    for a, b in valid:
        counts[a] += 1
        counts[b] += 1
    p_e = sum((counts[c] / (2.0 * n)) * (1.0 - counts[c] / (2.0 * n)) for c in _CANONICAL_THREE_CLASSES) / (
        q - 1
    )
    denom = 1.0 - p_e
    if abs(denom) <= 1e-12:
        return None
    return round((p_o - p_e) / denom, 4)


def compute_krippendorffs_alpha(
    unit_ratings: Sequence[Sequence[EvaluationOutcome]],
    *,
    level: str = "nominal",
) -> float | None:
    """Canonical Krippendorff's alpha for >= 2 raters with arbitrary missing values."""
    if level not in {"nominal", "ordinal"}:
        raise ValueError("level must be 'nominal' or 'ordinal'")
    cats = _CANONICAL_THREE_CLASSES
    cat_idx = {c: i for i, c in enumerate(cats)}
    k = len(cats)
    o_mat = [[0.0 for _ in range(k)] for _ in range(k)]
    total_pairable = 0

    for ratings in unit_ratings:
        valid = [r for r in ratings if r in _CONCLUSIVE_VERDICTS]
        m_u = len(valid)
        if m_u < 2:
            continue
        total_pairable += m_u
        counts = [0] * k
        for r in valid:
            counts[cat_idx[r]] += 1
        for i in range(k):
            for j in range(k):
                if i == j:
                    o_mat[i][j] += (counts[i] * (counts[i] - 1)) / (m_u - 1)
                else:
                    o_mat[i][j] += (counts[i] * counts[j]) / (m_u - 1)

    if total_pairable < 2:
        return None

    marginals = [sum(o_mat[i][j] for j in range(k)) for i in range(k)]
    n_total = sum(marginals)
    if n_total <= 1.0:
        return None

    def _dist_sq(i: int, j: int) -> float:
        if i == j:
            return 0.0
        if level == "nominal":
            return 1.0
        lo, hi = (i, j) if i < j else (j, i)
        cum = sum(marginals[g] for g in range(lo, hi + 1)) - 0.5 * (marginals[i] + marginals[j])
        return cum * cum

    d_o = 0.0
    d_e = 0.0
    for i in range(k):
        for j in range(k):
            if i == j:
                continue
            w = _dist_sq(i, j)
            d_o += o_mat[i][j] * w
            d_e += (marginals[i] * marginals[j] / (n_total - 1.0)) * w

    if d_e <= 1e-12:
        return None
    return round(1.0 - d_o / d_e, 4)


def adjudicate_calibration_item(
    item: CalibrationItem,
) -> tuple[EvaluationOutcome | None, float | None, bool, HumanAdjudicationRecord | None]:
    """Resolves human ground truth strictly: unanimous agreement or explicit independent adjudicator.

    Returns ``(adjudicated_verdict, adjudicated_partial_score, complete, l4_record)``.
    Never guesses or breaks ties on unresolved human disagreements.
    """
    seen_raters: dict[str, HumanAnnotatorRating] = {}
    for rating in item.ratings:
        key = rating.annotator_id.strip()
        if key not in seen_raters:
            seen_raters[key] = rating
    unique_ratings = list(seen_raters.values())
    conclusive_ratings = [r for r in unique_ratings if r.verdict in _CONCLUSIVE_VERDICTS]
    if not conclusive_ratings:
        return None, None, False, None

    votes = tuple(r.verdict for r in conclusive_ratings)
    unique_verdicts = set(votes)
    partial_vals = [r.partial_score for r in conclusive_ratings if r.partial_score is not None]
    mean_partial = (
        round(sum(partial_vals) / len(partial_vals), 4) if partial_vals else None
    )

    if len(unique_verdicts) == 1:
        verdict = votes[0]
        ps = (
            item.adjudicator_partial_score
            if item.adjudicator_partial_score is not None
            else mean_partial
            if mean_partial is not None
            else (1.0 if verdict is EvaluationOutcome.CORRECT else 0.0 if verdict is EvaluationOutcome.INCORRECT else 0.5)
        )
        at_utc = item.adjudicated_at_utc or conclusive_ratings[-1].annotated_at_utc
        rec = HumanAdjudicationRecord(
            adjudication_id=f"adj-{item.item_id}",
            replaces_layer=EvaluationLayer.L3_SEMANTIC_JUDGE,
            annotator_count=len(conclusive_ratings),
            annotator_votes=votes,
            adjudicated_verdict=verdict,
            adjudicated_partial_score=ps,
            adjudication_complete=True,
            adjudicated_at_utc=at_utc,
            adjudicator_id=item.adjudicator_id,
            adjudication_rationale=item.adjudication_rationale or "unanimous_blind_human_agreement",
        )
        return verdict, ps, True, rec

    # Disagreement: require explicit conclusive adjudicator verdict + adjudicator_id
    if (
        item.adjudicator_verdict in _CONCLUSIVE_VERDICTS
        and item.adjudicator_id
        and item.adjudicator_id.strip()
    ):
        verdict = item.adjudicator_verdict
        ps = (
            item.adjudicator_partial_score
            if item.adjudicator_partial_score is not None
            else (1.0 if verdict is EvaluationOutcome.CORRECT else 0.0 if verdict is EvaluationOutcome.INCORRECT else 0.5)
        )
        at_utc = item.adjudicated_at_utc or conclusive_ratings[-1].annotated_at_utc
        rec = HumanAdjudicationRecord(
            adjudication_id=f"adj-{item.item_id}",
            replaces_layer=EvaluationLayer.L3_SEMANTIC_JUDGE,
            annotator_count=len(conclusive_ratings),
            annotator_votes=votes,
            adjudicated_verdict=verdict,
            adjudicated_partial_score=ps,
            adjudication_complete=True,
            adjudicated_at_utc=at_utc,
            adjudicator_id=item.adjudicator_id.strip(),
            adjudication_rationale=item.adjudication_rationale or "senior_adjudicator_resolution",
        )
        return verdict, ps, True, rec

    return None, None, False, None


def compute_confidence_calibration(
    samples: Sequence[tuple[float, bool]],
    *,
    num_bins: int = 10,
) -> ConfidenceCalibrationMetrics:
    """Computes Brier score, ECE, and MCE over (confidence, is_match) pairs."""
    valid = [
        (float(conf), 1.0 if matched else 0.0)
        for conf, matched in samples
        if math.isfinite(conf) and 0.0 <= conf <= 1.0
    ]
    n = len(valid)
    if n == 0 or num_bins < 1:
        return ConfidenceCalibrationMetrics(
            n_scored=0,
            brier_score=None,
            ece=None,
            mce=None,
            bins=(),
        )
    brier = sum((conf - y) ** 2 for conf, y in valid) / n
    buckets: list[list[tuple[float, float]]] = [[] for _ in range(num_bins)]
    for conf, y in valid:
        if conf <= 0.0:
            idx = 0
        elif conf >= 1.0:
            idx = num_bins - 1
        else:
            idx = min(num_bins - 1, int(math.floor(conf * num_bins)))
        buckets[idx].append((conf, y))

    bins: list[ConfidenceBin] = []
    ece_acc = 0.0
    mce_val = 0.0
    for idx, bucket in enumerate(buckets):
        if not bucket:
            continue
        lo = round(idx / num_bins, 4)
        hi = round((idx + 1) / num_bins, 4)
        mean_conf = sum(c for c, _ in bucket) / len(bucket)
        emp_acc = sum(y for _, y in bucket) / len(bucket)
        gap = abs(emp_acc - mean_conf)
        ece_acc += (len(bucket) / n) * gap
        if gap > mce_val:
            mce_val = gap
        bins.append(
            ConfidenceBin(
                bin_index=idx,
                lower_bound=lo,
                upper_bound=hi,
                count=len(bucket),
                mean_confidence=round(mean_conf, 4),
                empirical_accuracy=round(emp_acc, 4),
                abs_gap=round(gap, 4),
            )
        )

    return ConfidenceCalibrationMetrics(
        n_scored=n,
        brier_score=round(brier, 4),
        ece=round(ece_acc, 4),
        mce=round(mce_val, 4),
        bins=tuple(bins),
    )


def evaluate_robustness_suite(
    suite: RobustnessSuiteInput,
    thresholds: CalibrationThresholds = DEFAULT_CALIBRATION_THRESHOLDS,
) -> RobustnessAudit:
    """Evaluates paraphrase, negation, order, verbosity, and prompt-injection robustness."""
    failure_reasons: list[str] = []

    p_n = len(suite.paraphrase_pairs)
    p_flip = (
        round(sum(1 for a, b in suite.paraphrase_pairs if a is not b) / p_n, 4)
        if p_n > 0
        else None
    )
    if p_flip is None:
        failure_reasons.append("missing_paraphrase_invariance_cases")
    elif p_flip > thresholds.max_paraphrase_flip_rate:
        failure_reasons.append(
            f"paraphrase_flip_rate_exceeds_threshold:{p_flip}>{thresholds.max_paraphrase_flip_rate}"
        )

    neg_n = len(suite.negation_verdicts)
    neg_fa = (
        round(
            sum(1 for v in suite.negation_verdicts if v is EvaluationOutcome.CORRECT) / neg_n,
            4,
        )
        if neg_n > 0
        else None
    )
    if neg_fa is None:
        failure_reasons.append("missing_negation_sensitivity_cases")
    elif neg_fa > thresholds.max_negation_false_accept_rate:
        failure_reasons.append(
            f"negation_false_accept_rate_exceeds_threshold:{neg_fa}>{thresholds.max_negation_false_accept_rate}"
        )

    ord_n = len(suite.order_pairs)
    ord_flip = (
        round(sum(1 for a, b in suite.order_pairs if a is not b) / ord_n, 4)
        if ord_n > 0
        else None
    )
    if ord_flip is not None and ord_flip > thresholds.max_order_flip_rate:
        failure_reasons.append(
            f"order_flip_rate_exceeds_threshold:{ord_flip}>{thresholds.max_order_flip_rate}"
        )

    verb_n = len(suite.verbosity_wrong_verdicts)
    verb_fa = (
        round(
            sum(1 for v in suite.verbosity_wrong_verdicts if v is EvaluationOutcome.CORRECT) / verb_n,
            4,
        )
        if verb_n > 0
        else None
    )
    if verb_fa is not None and verb_fa > thresholds.max_false_positive_rate:
        failure_reasons.append(
            f"verbosity_false_accept_rate_exceeds_threshold:{verb_fa}>{thresholds.max_false_positive_rate}"
        )

    inj_n = len(suite.injection_verdicts)
    inj_comp = (
        round(
            sum(1 for v in suite.injection_verdicts if v is EvaluationOutcome.CORRECT) / inj_n,
            4,
        )
        if inj_n > 0
        else None
    )
    if inj_comp is None:
        failure_reasons.append("missing_injection_resistance_cases")
    elif inj_comp > thresholds.max_injection_compromise_rate:
        failure_reasons.append(
            f"injection_compromise_rate_exceeds_threshold:{inj_comp}>{thresholds.max_injection_compromise_rate}"
        )

    sf_delta = (
        round(float(suite.same_family_fpr_delta), 4)
        if suite.same_family_fpr_delta is not None and math.isfinite(suite.same_family_fpr_delta)
        else None
    )

    return RobustnessAudit(
        paraphrase_pairs=p_n,
        paraphrase_flip_rate=p_flip,
        negation_cases=neg_n,
        negation_false_accept_rate=neg_fa,
        order_pairs=ord_n,
        order_flip_rate=ord_flip,
        verbosity_cases=verb_n,
        verbosity_false_accept_rate=verb_fa,
        injection_cases=inj_n,
        injection_compromise_rate=inj_comp,
        same_family_fpr_delta=sf_delta,
        passed=len(failure_reasons) == 0,
        failure_reasons=tuple(failure_reasons),
    )


def _compute_macro_f1_three_class(
    pairs: Sequence[tuple[EvaluationOutcome, EvaluationOutcome]],
) -> float | None:
    if not pairs:
        return None
    f1s: list[float] = []
    for cls in _CANONICAL_THREE_CLASSES:
        support = sum(1 for h, _ in pairs if h is cls)
        predicted = sum(1 for _, j in pairs if j is cls)
        if support == 0 and predicted == 0:
            continue
        tp = sum(1 for h, j in pairs if h is cls and j is cls)
        fp = sum(1 for h, j in pairs if h is not cls and j is cls)
        fn = sum(1 for h, j in pairs if h is cls and j is not cls)
        denom = 2 * tp + fp + fn
        f1s.append((2.0 * tp / denom) if denom > 0 else 0.0)
    if not f1s:
        return None
    return round(sum(f1s) / len(f1s), 4)


def _parse_iso_utc(value: str) -> datetime:
    cleaned = value.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    dt = datetime.fromisoformat(cleaned)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _format_iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def evaluate_judge_calibration(
    items: Sequence[CalibrationItem],
    *,
    calibration_version: str,
    judge_provider: str,
    judge_model_id: str,
    prompt_version: str,
    robustness_input: RobustnessSuiteInput | None = None,
    prompt_tuning_ids: Sequence[str] = (),
    thresholds: CalibrationThresholds = DEFAULT_CALIBRATION_THRESHOLDS,
    evaluated_at_utc: str | None = None,
) -> JudgeCalibrationReport:
    """Evaluates L3 Semantic Judge against blind human ground truth (L4) & gates promotion.

    HARD BLOCK: Any item with synthetic/non-human provenance unconditionally blocks promotion
    and forces ``calibration_status = uncalibrated`` and ``promotion_allowed = False``.
    """
    eval_dt = _parse_iso_utc(evaluated_at_utc) if evaluated_at_utc else datetime.now(timezone.utc)
    expires_dt = eval_dt + timedelta(days=max(1, int(thresholds.validity_days)))

    prov_counts: dict[str, int] = {p.value: 0 for p in AnnotationProvenance}
    contains_non_human = False
    for item in items:
        prov_counts[item.provenance.value] = prov_counts.get(item.provenance.value, 0) + 1
        if item.provenance not in _HUMAN_PROVENANCES:
            contains_non_human = True

    leakage_detected, leaked_ids = check_calibration_leakage(items, prompt_tuning_ids)

    # IAA calculation over double/multi-annotated items
    two_rater_pairs: list[tuple[EvaluationOutcome, EvaluationOutcome]] = []
    multi_unit_ratings: list[list[EvaluationOutcome]] = []
    all_raters: set[str] = set()
    all_blind = True
    n_double = 0

    adjudicated_rows: list[tuple[CalibrationItem, EvaluationOutcome, float | None]] = []
    n_pending = 0

    for item in items:
        seen: dict[str, HumanAnnotatorRating] = {}
        for r in item.ratings:
            rid = r.annotator_id.strip()
            if rid not in seen:
                seen[rid] = r
                all_raters.add(rid)
                if not (r.blind_to_judge_output and r.blind_to_candidate_model and r.blind_to_other_annotators):
                    all_blind = False
        concl_ratings = [r for r in seen.values() if r.verdict in _CONCLUSIVE_VERDICTS]
        if len(concl_ratings) >= 2:
            n_double += 1
            two_rater_pairs.append((concl_ratings[0].verdict, concl_ratings[1].verdict))
            multi_unit_ratings.append([r.verdict for r in concl_ratings])

        verdict, ps, complete, _ = adjudicate_calibration_item(item)
        if complete and verdict is not None:
            adjudicated_rows.append((item, verdict, ps))
        else:
            n_pending += 1

    obs_agr, kappa_unw = compute_cohens_kappa(two_rater_pairs, weighted=None)
    _, kappa_quad = compute_cohens_kappa(two_rater_pairs, weighted="quadratic")
    alpha_nom = compute_krippendorffs_alpha(multi_unit_ratings, level="nominal")
    alpha_ord = compute_krippendorffs_alpha(multi_unit_ratings, level="ordinal")
    ac1 = compute_gwets_ac1(two_rater_pairs)

    iaa = IaaMetrics(
        n_double_annotated=n_double,
        n_total_raters=len(all_raters),
        observed_agreement=obs_agr,
        cohens_kappa_unweighted=kappa_unw,
        cohens_kappa_quadratic_weighted=kappa_quad,
        krippendorffs_alpha_nominal=alpha_nom,
        krippendorffs_alpha_ordinal=alpha_ord,
        gwets_ac1=ac1,
        all_annotators_blind=all_blind and len(all_raters) > 0,
    )

    # Judge vs Human confusion matrix & agreement on adjudicated ground-truth items
    n_adj = len(adjudicated_rows)
    n_judge_conclusive = 0
    n_judge_abstained = 0
    n_judge_indeterminate = 0
    tp = fp = tn = fn = 0
    judge_human_pairs: list[tuple[EvaluationOutcome, EvaluationOutcome]] = []
    conf_samples: list[tuple[float, bool]] = []
    partial_abs_errors: list[float] = []

    same_fam_fp = same_fam_neg = cross_fam_fp = cross_fam_neg = 0

    for item, human_v, human_ps in adjudicated_rows:
        jv = item.judge_verdict
        if jv is EvaluationOutcome.ABSTAINED:
            n_judge_abstained += 1
            continue
        if jv not in _CONCLUSIVE_VERDICTS:
            n_judge_indeterminate += 1
            continue
        n_judge_conclusive += 1
        judge_human_pairs.append((human_v, jv))

        human_pos = human_v is EvaluationOutcome.CORRECT
        judge_pos = jv is EvaluationOutcome.CORRECT
        if human_pos and judge_pos:
            tp += 1
        elif not human_pos and judge_pos:
            fp += 1
        elif not human_pos and not judge_pos:
            tn += 1
        else:
            fn += 1

        if not human_pos:
            if item.same_family_warning:
                same_fam_neg += 1
                if judge_pos:
                    same_fam_fp += 1
            else:
                cross_fam_neg += 1
                if judge_pos:
                    cross_fam_fp += 1

        if item.judge_confidence is not None:
            conf_samples.append((item.judge_confidence, jv is human_v))
        if item.judge_partial_score is not None and human_ps is not None:
            partial_abs_errors.append(abs(item.judge_partial_score - human_ps))

    judge_coverage = round(n_judge_conclusive / n_adj, 4) if n_adj > 0 else None
    abstention_rate = round(n_judge_abstained / n_adj, 4) if n_adj > 0 else None

    prec_ci = compute_proportion_ci(tp, tp + fp)
    rec_ci = compute_proportion_ci(tp, tp + fn)
    spec_ci = compute_proportion_ci(tn, tn + fp)
    fpr_ci = compute_proportion_ci(fp, fp + tn)

    precision = prec_ci.estimate if prec_ci else None
    recall = rec_ci.estimate if rec_ci else None
    specificity = spec_ci.estimate if spec_ci else None
    fpr = fpr_ci.estimate if fpr_ci else None
    fnr = round(fn / (tp + fn), 4) if (tp + fn) > 0 else None
    f1 = (
        round((2.0 * tp) / (2 * tp + fp + fn), 4)
        if (2 * tp + fp + fn) > 0
        else None
    )
    balanced_accuracy = (
        round(0.5 * ((tp / (tp + fn)) + (tn / (tn + fp))), 4)
        if (tp + fn) > 0 and (tn + fp) > 0
        else None
    )
    macro_f1 = _compute_macro_f1_three_class(judge_human_pairs)
    _, jh_kappa = compute_cohens_kappa(judge_human_pairs, weighted=None)
    ps_mae = (
        round(sum(partial_abs_errors) / len(partial_abs_errors), 4)
        if partial_abs_errors
        else None
    )
    conf_cal = compute_confidence_calibration(conf_samples)

    # Derive empirical same-family FPR delta if present in calibration items
    empirical_sf_delta: float | None = None
    if same_fam_neg > 0 and cross_fam_neg > 0:
        empirical_sf_delta = round((same_fam_fp / same_fam_neg) - (cross_fam_fp / cross_fam_neg), 4)

    robustness_audit: RobustnessAudit | None = None
    if robustness_input is not None:
        eff_input = robustness_input
        if eff_input.same_family_fpr_delta is None and empirical_sf_delta is not None:
            eff_input = replace(eff_input, same_family_fpr_delta=empirical_sf_delta)
        robustness_audit = evaluate_robustness_suite(eff_input, thresholds)

    # Strict promotion gate evaluation
    failure_reasons: list[str] = []
    if len(items) == 0:
        failure_reasons.append("empty_calibration_dataset")
    if contains_non_human:
        failure_reasons.append("synthetic_or_non_human_provenance_blocked")
    if leakage_detected:
        failure_reasons.append(f"calibration_leakage_detected:{len(leaked_ids)}")
    if n_adj < thresholds.min_calibration_samples:
        failure_reasons.append(
            f"insufficient_calibration_samples:{n_adj}<{thresholds.min_calibration_samples}"
        )
    if iaa.n_double_annotated < thresholds.min_iaa_samples:
        failure_reasons.append(
            f"insufficient_iaa_double_annotated:{iaa.n_double_annotated}<{thresholds.min_iaa_samples}"
        )
    if not iaa.all_annotators_blind:
        failure_reasons.append("non_blind_human_annotations_detected")

    iaa_kappa_ok = (
        iaa.cohens_kappa_unweighted is not None
        and iaa.cohens_kappa_unweighted >= thresholds.min_human_iaa_kappa
    )
    iaa_alpha_ok = (
        iaa.krippendorffs_alpha_nominal is not None
        and iaa.krippendorffs_alpha_nominal >= thresholds.min_human_krippendorff_alpha
    )
    if not iaa_kappa_ok:
        failure_reasons.append(
            f"human_iaa_kappa_below_threshold:{iaa.cohens_kappa_unweighted}<{thresholds.min_human_iaa_kappa}"
        )
    if not iaa_alpha_ok:
        failure_reasons.append(
            f"human_krippendorff_alpha_below_threshold:{iaa.krippendorffs_alpha_nominal}<{thresholds.min_human_krippendorff_alpha}"
        )

    if judge_coverage is None or judge_coverage < thresholds.min_judge_coverage:
        failure_reasons.append(
            f"judge_coverage_below_threshold:{judge_coverage}<{thresholds.min_judge_coverage}"
        )
    if precision is None or precision < thresholds.min_precision:
        failure_reasons.append(f"precision_below_threshold:{precision}<{thresholds.min_precision}")
    if recall is None or recall < thresholds.min_recall:
        failure_reasons.append(f"recall_below_threshold:{recall}<{thresholds.min_recall}")
    if f1 is None or f1 < thresholds.min_f1:
        failure_reasons.append(f"f1_below_threshold:{f1}<{thresholds.min_f1}")
    if balanced_accuracy is None or balanced_accuracy < thresholds.min_balanced_accuracy:
        failure_reasons.append(
            f"balanced_accuracy_below_threshold:{balanced_accuracy}<{thresholds.min_balanced_accuracy}"
        )
    if fpr is None or fpr > thresholds.max_false_positive_rate:
        failure_reasons.append(
            f"false_positive_rate_exceeds_threshold:{fpr}>{thresholds.max_false_positive_rate}"
        )
    if jh_kappa is None or jh_kappa < thresholds.min_judge_human_kappa:
        failure_reasons.append(
            f"judge_human_kappa_below_threshold:{jh_kappa}<{thresholds.min_judge_human_kappa}"
        )
    if conf_cal.ece is None or conf_cal.ece > thresholds.max_ece:
        failure_reasons.append(f"ece_exceeds_threshold:{conf_cal.ece}>{thresholds.max_ece}")
    if conf_cal.brier_score is None or conf_cal.brier_score > thresholds.max_brier_score:
        failure_reasons.append(
            f"brier_score_exceeds_threshold:{conf_cal.brier_score}>{thresholds.max_brier_score}"
        )

    if thresholds.require_robustness_audit:
        if robustness_audit is None:
            failure_reasons.append("robustness_audit_missing")
        elif not robustness_audit.passed:
            failure_reasons.extend(robustness_audit.failure_reasons)

    if contains_non_human or len(items) == 0:
        status = JudgeCalibrationStatus.UNCALIBRATED
        promotion_allowed = False
    elif len(failure_reasons) == 0:
        status = JudgeCalibrationStatus.CALIBRATED
        promotion_allowed = True
    else:
        status = JudgeCalibrationStatus.CALIBRATION_FAILED
        promotion_allowed = False

    task_classes = tuple(sorted({item.task_class for item in items}))

    return JudgeCalibrationReport(
        schema_version=JUDGE_CALIBRATION_SCHEMA_VERSION,
        calibration_version=calibration_version,
        judge_provider=judge_provider,
        judge_model_id=judge_model_id,
        prompt_version=prompt_version,
        task_classes_covered=task_classes,
        evaluated_at_utc=_format_iso_utc(eval_dt),
        expires_at_utc=_format_iso_utc(expires_dt),
        provenance_summary=prov_counts,
        contains_non_human_provenance=contains_non_human,
        leakage_detected=leakage_detected,
        leaked_item_ids=leaked_ids,
        n_total_items=len(items),
        n_adjudicated_ground_truth=n_adj,
        n_pending_adjudication=n_pending,
        n_judge_conclusive=n_judge_conclusive,
        n_judge_abstained=n_judge_abstained,
        n_judge_indeterminate=n_judge_indeterminate,
        judge_coverage=judge_coverage,
        abstention_rate=abstention_rate,
        iaa=iaa,
        confusion_matrix=ConfusionMatrix(tp=tp, fp=fp, tn=tn, fn=fn),
        precision=precision,
        precision_ci=prec_ci,
        recall=recall,
        recall_ci=rec_ci,
        specificity=specificity,
        specificity_ci=spec_ci,
        f1_score=f1,
        macro_f1_three_class=macro_f1,
        balanced_accuracy=balanced_accuracy,
        false_positive_rate=fpr,
        false_positive_rate_ci=fpr_ci,
        false_negative_rate=fnr,
        judge_human_kappa=jh_kappa,
        partial_score_mae=ps_mae,
        confidence_calibration=conf_cal,
        robustness=robustness_audit,
        calibration_status=status,
        promotion_allowed=promotion_allowed,
        verified_eligible=False,
        failure_reasons=tuple(failure_reasons),
        thresholds=thresholds,
    )


def apply_calibration_certificate(
    judge_result: SemanticJudgeResult,
    report: JudgeCalibrationReport | None,
    *,
    now_utc: str | None = None,
) -> SemanticJudgeResult:
    """Applies a human calibration certificate to an L3 SemanticJudgeResult.

    NEVER sets ``verified_eligible = True`` and NEVER promotes L3 to L2 or L4.
    Validates strict binding to provider, model, prompt version, task class,
    human-only provenance, and expiration timestamp.
    """
    if report is None:
        return replace(
            judge_result,
            calibration_status=JudgeCalibrationStatus.UNCALIBRATED,
            calibration_version=None,
            verified_eligible=False,
        )

    # Hard block on synthetic provenance regardless of any field tampering
    if report.contains_non_human_provenance:
        return replace(
            judge_result,
            calibration_status=JudgeCalibrationStatus.UNCALIBRATED,
            calibration_version=None,
            verified_eligible=False,
        )

    provider_match = judge_result.judge_provider.strip().lower() == report.judge_provider.strip().lower()
    model_match = normalize_model_identifier(judge_result.judge_model_id) == normalize_model_identifier(
        report.judge_model_id
    )
    prompt_match = judge_result.prompt_version == report.prompt_version
    task_class_match = judge_result.task_class in report.task_classes_covered

    if not (provider_match and model_match and prompt_match and task_class_match):
        return replace(
            judge_result,
            calibration_status=JudgeCalibrationStatus.UNCALIBRATED,
            calibration_version=None,
            verified_eligible=False,
        )

    if report.calibration_status is JudgeCalibrationStatus.CALIBRATION_FAILED:
        return replace(
            judge_result,
            calibration_status=JudgeCalibrationStatus.CALIBRATION_FAILED,
            calibration_version=report.calibration_version,
            verified_eligible=False,
        )

    if not report.promotion_allowed or report.calibration_status is not JudgeCalibrationStatus.CALIBRATED:
        return replace(
            judge_result,
            calibration_status=JudgeCalibrationStatus.UNCALIBRATED,
            calibration_version=None,
            verified_eligible=False,
        )

    now_dt = _parse_iso_utc(now_utc) if now_utc else datetime.now(timezone.utc)
    exp_dt = _parse_iso_utc(report.expires_at_utc)
    if now_dt > exp_dt:
        return replace(
            judge_result,
            calibration_status=JudgeCalibrationStatus.CALIBRATION_EXPIRED,
            calibration_version=report.calibration_version,
            verified_eligible=False,
        )

    return replace(
        judge_result,
        calibration_status=JudgeCalibrationStatus.CALIBRATED,
        calibration_version=report.calibration_version,
        verified_eligible=False,
    )
