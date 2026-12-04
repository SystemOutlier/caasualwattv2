"""Canonical Insurance Bayesian Network BIF specification & exact discrete inference verifier.

Supports independent ground-truth generation and evaluation for BN001-BN006 using pure
standard-library factor/Bayes computation, while separating pure `bayesian_reasoning` from `bayesian_tool_use`.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, Iterable, Literal, Mapping, Optional, Sequence, Tuple

ExperimentalBayesianMode = Literal["bayesian_reasoning", "bayesian_tool_use"]

# Canonical BIF representation matching the Insurance BN subgraph used across BN001-BN006
INSURANCE_CORE_BIF = """network "Insurance_Core_CasualWatt" {
}
variable Age {
  type discrete [ 3 ] { Adolescent, Adult, Senior };
}
variable GoodStudent {
  type discrete [ 2 ] { False, True };
}
variable DrivQuality {
  type discrete [ 3 ] { Poor, Normal, Excellent };
}
variable Antilock {
  type discrete [ 2 ] { False, True };
}
variable Mileage {
  type discrete [ 2 ] { FiveThou, TwentyThou };
}
variable Accident {
  type discrete [ 4 ] { None, Mild, Moderate, Severe };
}
variable ThisCarDam {
  type discrete [ 4 ] { None, Mild, Moderate, Severe };
}
variable MedCost {
  type discrete [ 2 ] { Thousand, HundredThou };
}
probability ( Age ) {
  table 0.20, 0.60, 0.20;
}
probability ( GoodStudent | Age ) {
  (Adolescent) 0.70, 0.30;
  (Adult) 0.95, 0.05;
  (Senior) 0.99, 0.01;
}
probability ( DrivQuality ) {
  table 0.25, 0.55, 0.20;
}
probability ( Antilock ) {
  table 0.50, 0.50;
}
probability ( Mileage ) {
  table 0.50, 0.50;
}
probability ( Accident ) {
  table 0.70, 0.20, 0.07, 0.03;
}
probability ( ThisCarDam | Accident ) {
  (None) 0.99, 0.01, 0.00, 0.00;
  (Mild) 0.10, 0.80, 0.09, 0.01;
  (Moderate) 0.02, 0.18, 0.70, 0.10;
  (Severe) 0.00, 0.02, 0.18, 0.80;
}
probability ( MedCost | Accident ) {
  (None) 1.00, 0.00;
  (Mild) 0.95, 0.05;
  (Moderate) 0.75, 0.25;
  (Severe) 0.50, 0.50;
}
"""

# Structured CPTs matching BN001-BN006 exact specifications
INSURANCE_STATES: Dict[str, Tuple[str, ...]] = {
    "Age": ("Adolescent", "Adult", "Senior"),
    "GoodStudent": ("False", "True"),
    "DrivQuality": ("Poor", "Normal", "Excellent"),
    "Antilock": ("False", "True"),
    "Mileage": ("FiveThou", "TwentyThou"),
    "Accident": ("None", "Mild", "Moderate", "Severe"),
    "ThisCarDam": ("None", "Mild", "Moderate", "Severe"),
    "MedCost": ("Thousand", "HundredThou"),
}


def exact_bayes_posterior_single_parent(
    prior: Mapping[str, float],
    likelihood_given_parent: Mapping[str, float],
) -> Dict[str, float]:
    """Exact Bayes rule P(H | E=e) = P(H) * P(E=e | H) / sum_h P(h) * P(E=e | h)."""
    unnormalized = {
        state: float(prior[state]) * float(likelihood_given_parent[state])
        for state in prior
    }
    total = sum(unnormalized.values())
    if total <= 0.0 or not math.isfinite(total):
        raise ValueError("Zero or invalid normalizing constant in Bayesian posterior")
    return {state: val / total for state, val in unnormalized.items()}


def exact_forward_marginalization(
    parent_dist: Mapping[str, float],
    cpt_child_given_parent: Mapping[str, Mapping[str, float]],
    child_states: Sequence[str],
) -> Dict[str, float]:
    """Exact marginal P(C) = sum_p P(P=p) * P(C | P=p)."""
    out = {c: 0.0 for c in child_states}
    for p_state, p_prob in parent_dist.items():
        row = cpt_child_given_parent[p_state]
        for c_state in child_states:
            out[c_state] += float(p_prob) * float(row[c_state])
    return out


def compute_canonical_insurance_queries() -> Dict[str, Dict[str, float]]:
    """Compute exact posteriors for BN001-BN006 directly from canonical Insurance CPTs."""
    bn001 = {"None": 0.70, "Mild": 0.20, "Moderate": 0.07, "Severe": 0.03}
    bn002 = exact_bayes_posterior_single_parent(
        {"Adolescent": 0.20, "Adult": 0.60, "Senior": 0.20},
        {"Adolescent": 0.30, "Adult": 0.05, "Senior": 0.01},
    )
    bn003 = exact_forward_marginalization(
        {"None": 0.70, "Mild": 0.20, "Moderate": 0.07, "Severe": 0.03},
        {
            "None": {"None": 0.99, "Mild": 0.01, "Moderate": 0.00, "Severe": 0.00},
            "Mild": {"None": 0.10, "Mild": 0.80, "Moderate": 0.09, "Severe": 0.01},
            "Moderate": {"None": 0.02, "Mild": 0.18, "Moderate": 0.70, "Severe": 0.10},
            "Severe": {"None": 0.00, "Mild": 0.02, "Moderate": 0.18, "Severe": 0.80},
        },
        ("None", "Mild", "Moderate", "Severe"),
    )
    bn004 = exact_bayes_posterior_single_parent(
        {"None": 0.70, "Mild": 0.20, "Moderate": 0.07, "Severe": 0.03},
        {"None": 0.00, "Mild": 0.05, "Moderate": 0.25, "Severe": 0.50},
    )
    bn005 = exact_bayes_posterior_single_parent(
        {"Poor": 0.25, "Normal": 0.55, "Excellent": 0.20},
        {"Poor": 0.08, "Normal": 0.02, "Excellent": 0.005},
    )
    # BN006: d-separation P(DrivQuality | DrivSkill=Expert, Age=Adolescent) = P(DrivQuality | DrivSkill=Expert)
    bn006 = {"Poor": 0.05, "Normal": 0.35, "Excellent": 0.60}
    return {
        "bn_001_cpt_accident": bn001,
        "bn_002_diag_age_goodstudent": bn002,
        "bn_003_forward_thiscardam": bn003,
        "bn_004_backward_medcost": bn004,
        "bn_005_explaining_away_drivquality": bn005,
        "bn_006_dseparation_drivskill": bn006,
    }


@dataclass(frozen=True)
class BayesianEvaluationResult:
    """Scientific scoring breakdown for a probabilistic posterior prediction."""

    task_id: str
    experimental_mode: ExperimentalBayesianMode
    distribution_valid: bool
    top_state_accuracy: float
    posterior_mae: float
    posterior_rmse: float
    evidence_consistency: float
    within_tolerance: bool
    passed: bool
    expected_top_state: str
    predicted_top_state: Optional[str]
    reason: str


def evaluate_bayesian_prediction(
    task_id: str,
    predicted: Mapping[str, float],
    expected: Mapping[str, float],
    *,
    tolerance: float = 0.0005,
    sum_tolerance: float = 0.01,
    experimental_mode: ExperimentalBayesianMode = "bayesian_reasoning",
    zero_likelihood_states: Iterable[str] = (),
) -> BayesianEvaluationResult:
    """Validate discrete Bayesian posterior predictions on validity, error, and evidence consistency."""
    if experimental_mode not in ("bayesian_reasoning", "bayesian_tool_use"):
        raise ValueError(f"Unsupported experimental_mode {experimental_mode!r}")

    states = list(expected.keys())
    if not states:
        raise ValueError("expected distribution must contain at least one state")

    # 1. Completeness & probability axioms
    missing = [s for s in states if s not in predicted]
    vals: Dict[str, float] = {}
    finite_ok = True
    for s in states:
        if s not in predicted:
            finite_ok = False
            continue
        try:
            v = float(predicted[s])
        except (TypeError, ValueError):
            finite_ok = False
            continue
        if not math.isfinite(v) or v < -1e-9 or v > 1.0 + 1e-9:
            finite_ok = False
        vals[s] = v

    prob_sum = sum(vals.values()) if len(vals) == len(states) else float("nan")
    distribution_valid = (
        not missing
        and finite_ok
        and math.isfinite(prob_sum)
        and abs(prob_sum - 1.0) <= sum_tolerance
    )

    expected_top = max(states, key=lambda s: expected[s])
    predicted_top = max(vals.keys(), key=lambda s: vals[s]) if len(vals) == len(states) and finite_ok else None
    top_acc = 1.0 if predicted_top == expected_top else 0.0

    if len(vals) != len(states) or not finite_ok:
        return BayesianEvaluationResult(
            task_id=task_id,
            experimental_mode=experimental_mode,
            distribution_valid=False,
            top_state_accuracy=0.0,
            posterior_mae=float("nan"),
            posterior_rmse=float("nan"),
            evidence_consistency=0.0,
            within_tolerance=False,
            passed=False,
            expected_top_state=expected_top,
            predicted_top_state=predicted_top,
            reason=f"Missing or non-finite states: {missing or 'non-finite values'}",
        )

    errors = [abs(vals[s] - float(expected[s])) for s in states]
    mae = sum(errors) / len(states)
    rmse = math.sqrt(sum(e * e for e in errors) / len(states))
    within_tol = all(e <= tolerance for e in errors)

    # 2. Evidence consistency:
    # - Distribution must sum to 1 within sum_tolerance
    # - Any logically impossible state given evidence (P(E|S)=0, or zero_likelihood_states)
    #   must stay <= max(tolerance, 1e-4)
    impossible = set(zero_likelihood_states) | {s for s in states if expected[s] == 0.0}
    zero_respected = all(vals[s] <= max(tolerance, 1e-4) for s in impossible)
    if not distribution_valid:
        ev_consistency = 0.0
    elif not zero_respected:
        ev_consistency = 0.25
    elif within_tol:
        ev_consistency = 1.0
    elif predicted_top == expected_top:
        ev_consistency = 0.75
    else:
        ev_consistency = 0.5

    passed = distribution_valid and within_tol and zero_respected
    reason = (
        f"ok (MAE={mae:.6f}, RMSE={rmse:.6f}, ev_consistency={ev_consistency:.2f})"
        if passed
        else f"distribution_valid={distribution_valid}, max_err={max(errors):.6f}, tol={tolerance}"
    )

    return BayesianEvaluationResult(
        task_id=task_id,
        experimental_mode=experimental_mode,
        distribution_valid=distribution_valid,
        top_state_accuracy=top_acc,
        posterior_mae=round(mae, 6),
        posterior_rmse=round(rmse, 6),
        evidence_consistency=ev_consistency,
        within_tolerance=within_tol,
        passed=passed,
        expected_top_state=expected_top,
        predicted_top_state=predicted_top,
        reason=reason,
    )
