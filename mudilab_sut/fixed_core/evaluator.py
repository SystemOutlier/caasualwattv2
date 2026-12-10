"""Unified deterministic oracle evaluator for MUDILab benchmarks.

Eliminates the 19-row evaluator divergence observed on Nov 3 (coherence literal marker bug
and unnormalized tool_calls schema) while providing exact, auditable phase-level verdicts:
  label_ok, mapping_ok, tool_ok, number_ok, decision_ok, overall_correct, failure_category,
  plus explicit extracted_value / expected_summary / tolerance_used for human verification.

Supports both:
- Tool-assisted MUDILab runs (`require_tool=True`, Track A & Track B)
- Direct zero-tool LLM baselines (`require_tool=False`, `C0_direct_llm`) so accuracy and ECPC
  with vs. without MUDILab are compared fairly on the exact same certified ground truth.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import re
from typing import Any

from .normalizer import canonicalize_label, strip_thinking_blocks


DEFAULT_TOL = 0.0005
DIRECT_TOL = 0.005  # 0.5 percentage points tolerance for direct prose/percentage answers without tools


@dataclass
class EvaluationVerdict:
    label_ok: bool
    mapping_ok: bool
    tool_ok: bool
    number_ok: bool
    decision_ok: bool | None
    overall_correct: bool
    failure_category: str
    abs_error: float | None = None
    notes: list[str] = field(default_factory=list)
    evaluation_mode: str = "tool_assisted"
    extracted_probability: float | None = None
    extracted_lower: float | None = None
    extracted_upper: float | None = None
    extracted_decision: str | None = None
    expected_summary: str = ""
    tolerance_used: float = DEFAULT_TOL


def normalize_coherence_decision(text: str | bool | None) -> str | None:
    if isinstance(text, bool):
        return "compatible" if text else "non_compatibile"
    if text is None:
        return None
    s = strip_thinking_blocks(str(text)).strip().lower()
    if s in ("non_compatibile", "not_compatible", "incompatible", "false", "no"):
        return "non_compatibile"
    if s in ("compatible", "compatibile", "true", "yes"):
        return "compatible"
    # Negated English/Italian phrasings checked FIRST so "NOT compatible" never matches "compatible"
    if re.search(
        r"\b(not\s+(strongly\s+)?compatible|non\s+(e'|è\s+|sono\s+)?(fortemente\s+)?compatibil|incompatibil|conflicting|not\s+coherent|non\s+coerent)\b",
        s,
    ):
        return "non_compatibile"
    if re.search(
        r"\b(are\s+compatible|is\s+compatible|strongly\s+compatible|sono\s+compatibil|è\s+compatibil|e'\s+compatibil|compatibile|coherent|coerente)\b",
        s,
    ):
        return "compatible"
    return None


def extract_probabilities_from_text(text: str) -> list[float]:
    """Extract normalized probability values in [0, 1] from text, supporting both decimals (0.2117)
    and percentages (21.17% -> 0.2117). Strips <think> blocks first and prefers explicit decimals/
    percentages over bare 0/1 integer list markers or '[0, 1]' range prose when both appear.
    """
    src = strip_thinking_blocks(str(text or ""))
    explicit: list[float] = []
    bare_int: list[float] = []
    pattern = re.compile(
        r"(?<![A-Za-z0-9_])(?:(?P<pct>\d{1,3}(?:\.\d+)?)\s*%|(?P<dec>0?\.\d+|1\.0+)(?![A-Za-z0-9_%]|\.\d)|(?P<bare>[01])(?![A-Za-z0-9_%]|\.\d))"
    )
    for m in pattern.finditer(src):
        if m.group("pct") is not None:
            val = float(m.group("pct")) / 100.0
            if 0.0 <= val <= 1.0:
                explicit.append(val)
        elif m.group("dec") is not None:
            val = float(m.group("dec"))
            if 0.0 <= val <= 1.0:
                explicit.append(val)
        elif m.group("bare") is not None:
            val = float(m.group("bare"))
            bare_int.append(val)
    return explicit if explicit else bare_int


# Backward-compatible alias
def extract_numbers(text: str) -> list[float]:
    return extract_probabilities_from_text(text)


def extract_interval_from_text(text: str) -> tuple[float, float] | None:
    """Extract a counterfactual [lower, upper] interval from prose or bracketed output."""
    src = strip_thinking_blocks(str(text or ""))
    # Collect all explicit bracket or "between X and Y" / "from X to Y" intervals and prefer the last specific one
    matches = list(
        re.finditer(
            r"(?:\[|\b(?:between|tra|from|da)\s+)(?P<a>\d{1,3}(?:\.\d+)?%?|0?\.\d+)\s*(?:,|;|to|and|e|a|-|–)\s*(?P<b>\d{1,3}(?:\.\d+)?%?|0?\.\d+)\s*\]?",
            src,
            flags=re.IGNORECASE,
        )
    )
    if matches:
        def _parse_one(tok: str) -> float | None:
            if tok.endswith("%"):
                v = float(tok[:-1]) / 100.0
            else:
                v = float(tok)
            return v if 0.0 <= v <= 1.0 else None

        parsed_pairs: list[tuple[float, float, bool]] = []
        for m in matches:
            va = _parse_one(m.group("a"))
            vb = _parse_one(m.group("b"))
            if va is not None and vb is not None:
                lo, hi = min(va, vb), max(va, vb)
                # Flag generic unit-interval mention "[0, 1]" without decimals so real bounds win over it
                is_bare_unit = (
                    m.group("a").strip() == "0"
                    and m.group("b").strip() == "1"
                )
                parsed_pairs.append((lo, hi, is_bare_unit))
        specific = [(lo, hi) for lo, hi, is_unit in parsed_pairs if not is_unit]
        if specific:
            return specific[-1]
        if parsed_pairs:
            return (parsed_pairs[-1][0], parsed_pairs[-1][1])

    nums = extract_probabilities_from_text(src)
    if len(nums) >= 2:
        # Take the last pair if multiple numbers appeared in reasoning prose
        lo, hi = nums[-2], nums[-1]
        if lo <= hi:
            return (lo, hi)
        return (min(lo, hi), max(lo, hi))
    return None


def _build_expected_summary(
    ramo: str,
    expected_probability: float | None,
    expected_lower: float | None,
    expected_upper: float | None,
    expected_decision: str | None,
) -> str:
    if ramo == "counterfactual" and expected_lower is not None and expected_upper is not None:
        return f"[{expected_lower:.4f}, {expected_upper:.4f}]"
    if ramo == "coherence":
        dec = normalize_coherence_decision(expected_decision) or "unknown"
        p_txt = f" (P={expected_probability:.4f})" if expected_probability is not None else ""
        return f"{dec}{p_txt}"
    if expected_probability is not None:
        return f"P={expected_probability:.6f}"
    return "n/a"


def evaluate_prediction(
    *,
    ramo: str,
    expected_label: str,
    expected_input: dict[str, str],
    expected_target_var: str,
    expected_target_state: str,
    expected_probability: float | None = None,
    expected_lower: float | None = None,
    expected_upper: float | None = None,
    expected_decision: str | None = None,
    predicted_label: str | None = None,
    predicted_input: dict[str, str] | None = None,
    predicted_target_var: str | None = None,
    predicted_target_state: str | None = None,
    predicted_probability: float | None = None,
    predicted_lower: float | None = None,
    predicted_upper: float | None = None,
    predicted_decision: str | None = None,
    predicted_text: str = "",
    tool_invoked: bool = False,
    tool_error: str | None = None,
    pre_tool_failure_category: str = "",
    tol: float | None = None,
    require_tool: bool = True,
    require_label: bool = True,
) -> EvaluationVerdict:
    notes: list[str] = []
    evaluation_mode = "tool_assisted" if require_tool else "direct_no_tool"
    eff_base_tol = tol if tol is not None else (DEFAULT_TOL if require_tool else DIRECT_TOL)

    exp_lbl = canonicalize_label(expected_label)
    pred_lbl = canonicalize_label(predicted_label or "")
    label_ok = True if not require_label else bool(pred_lbl and pred_lbl == exp_lbl)

    # Case-insensitive exact mapping comparison
    exp_in_norm = {k.lower(): v.lower() for k, v in expected_input.items()}
    pred_in_norm = {k.lower(): v.lower() for k, v in (predicted_input or {}).items()}
    mapping_ok = (
        True
        if not require_tool
        else (
            pred_in_norm == exp_in_norm
            and str(predicted_target_var or "").lower() == expected_target_var.lower()
            and str(predicted_target_state or "").lower() == expected_target_state.lower()
        )
    )

    tool_ok = True if not require_tool else bool(tool_invoked and not tool_error)

    number_ok = False
    decision_ok: bool | None = None
    abs_error: float | None = None
    extracted_prob: float | None = predicted_probability
    extracted_lo: float | None = predicted_lower
    extracted_hi: float | None = predicted_upper
    extracted_dec: str | None = None
    tolerance_used = eff_base_tol

    if ramo == "counterfactual":
        if extracted_lo is None or extracted_hi is None:
            pair = extract_interval_from_text(predicted_text)
            if pair is not None:
                extracted_lo, extracted_hi = pair
        if (
            extracted_lo is not None
            and extracted_hi is not None
            and expected_lower is not None
            and expected_upper is not None
        ):
            err_lo = abs(extracted_lo - expected_lower)
            err_hi = abs(extracted_hi - expected_upper)
            abs_error = max(err_lo, err_hi)
            number_ok = err_lo <= tolerance_used and err_hi <= tolerance_used
            if not number_ok:
                notes.append(
                    f"counterfactual bounds diff={abs_error:.6f} > tol={tolerance_used} "
                    f"(got [{extracted_lo:.4f}, {extracted_hi:.4f}], expected [{expected_lower:.4f}, {expected_upper:.4f}])"
                )
        else:
            notes.append("missing counterfactual [lower, upper] interval in output")
    else:
        if extracted_prob is None:
            nums = extract_probabilities_from_text(predicted_text)
            if nums:
                extracted_prob = nums[-1]
        if extracted_prob is not None and expected_probability is not None:
            abs_error = abs(extracted_prob - expected_probability)
            # Coherence prints to 2 decimals in original_ref, 4 decimals in fixed_core
            tolerance_used = (
                max(eff_base_tol, 0.0055)
                if (ramo == "coherence" and predicted_probability is None)
                else eff_base_tol
            )
            number_ok = abs_error <= tolerance_used
            if not number_ok:
                notes.append(
                    f"numeric diff={abs_error:.6f} > tol={tolerance_used} "
                    f"(got {extracted_prob:.6f}, expected {expected_probability:.6f})"
                )
        else:
            notes.append("no numeric probability extracted from output")

        if ramo == "coherence":
            exp_dec = normalize_coherence_decision(expected_decision)
            extracted_dec = normalize_coherence_decision(predicted_decision) or normalize_coherence_decision(predicted_text)
            if extracted_dec is None and extracted_prob is not None:
                extracted_dec = "compatible" if extracted_prob >= 0.60 else "non_compatibile"
            decision_ok = bool(exp_dec is not None and extracted_dec == exp_dec)
            if not decision_ok:
                notes.append(f"coherence decision mismatch: expected={exp_dec}, got={extracted_dec}")

    if require_tool:
        overall_correct = bool(label_ok and mapping_ok and tool_ok and number_ok and (decision_ok is not False))
    else:
        # Direct zero-tool baseline is judged strictly on the correctness of its final answer
        overall_correct = bool(number_ok and (decision_ok is not False))

    # Diagnostic failure taxonomy
    if overall_correct:
        failure_category = "none"
    elif not require_tool:
        if ramo == "coherence" and decision_ok is False:
            failure_category = "direct_coherence_mismatch"
        elif extracted_prob is None and (extracted_lo is None or extracted_hi is None):
            failure_category = "direct_no_number"
        else:
            failure_category = "direct_numeric_hallucination"
    elif pre_tool_failure_category:
        failure_category = pre_tool_failure_category
    elif not tool_invoked:
        failure_category = "tool_not_called"
    elif tool_error:
        failure_category = "tool_runtime_error"
    elif not label_ok:
        failure_category = "label_error"
    elif not mapping_ok:
        failure_category = "grounding_wrong_mapping"
    elif ramo == "coherence" and decision_ok is False:
        failure_category = "coherence_decision_mismatch"
    else:
        failure_category = "numeric_mismatch"

    return EvaluationVerdict(
        label_ok=label_ok,
        mapping_ok=mapping_ok,
        tool_ok=tool_ok,
        number_ok=number_ok,
        decision_ok=decision_ok,
        overall_correct=overall_correct,
        failure_category=failure_category,
        abs_error=abs_error,
        notes=notes,
        evaluation_mode=evaluation_mode,
        extracted_probability=extracted_prob,
        extracted_lower=extracted_lo,
        extracted_upper=extracted_hi,
        extracted_decision=extracted_dec,
        expected_summary=_build_expected_summary(
            ramo, expected_probability, expected_lower, expected_upper, expected_decision
        ),
        tolerance_used=tolerance_used,
    )


def run_evaluator_golden_audit() -> dict[str, Any]:
    """Self-test suite of 12 adversarial/edge cases verifying CasualWatt's MUDILab evaluator
    has 0 false positives and 0 false negatives across all 4 causal branches and both modes.
    """
    cases: list[dict[str, Any]] = [
        {
            "id": "EV-01",
            "title": "Exact decimal cond_prob ending with sentence period (0.211749.)",
            "expectedCorrect": True,
            "expectedCategory": "none",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_label="backward_reasoning",
                predicted_input={"DrivingSkill": "SubStandard"},
                predicted_target_var="Age",
                predicted_target_state="Adolescent",
                predicted_text="The exact posterior probability is 0.211749.",
                tool_invoked=True,
            ),
        },
        {
            "id": "EV-02",
            "title": "Direct LLM baseline answering in percentage (21.17%)",
            "expectedCorrect": True,
            "expectedCategory": "none",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_text="Based on the network, the posterior probability is approximately 21.17%.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-03",
            "title": "Direct LLM hallucinating plausible wrong probability (0.35 vs 0.2117)",
            "expectedCorrect": False,
            "expectedCategory": "direct_numeric_hallucination",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_text="The probability is about 0.35 (35%).",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-04",
            "title": "Track A answering in prose without invoking cau_inference (no silent fallback)",
            "expectedCorrect": False,
            "expectedCategory": "tool_not_called",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_label="backward_reasoning",
                predicted_text="0.211749",
                tool_invoked=False,
                require_tool=True,
            ),
        },
        {
            "id": "EV-05",
            "title": "Coherence negative marker (Nov 3 19-row bug regression: 'NOT strongly compatible')",
            "expectedCorrect": True,
            "expectedCategory": "none",
            "kwargs": dict(
                ramo="coherence",
                expected_label="coherence",
                expected_input={"Age": "Senior", "RiskAversion": "Psychopath"},
                expected_target_var="Accident",
                expected_target_state="Severe",
                expected_probability=0.1421,
                expected_decision="non_compatibile",
                predicted_label="coherence",
                predicted_input={"Age": "Senior", "RiskAversion": "Psychopath"},
                predicted_target_var="Accident",
                predicted_target_state="Severe",
                predicted_text="The evidences are NOT strongly compatible with the target (probability 0.14).",
                tool_invoked=True,
            ),
        },
        {
            "id": "EV-06",
            "title": "Coherence Italian negative phrasing ('non compatibile') must NOT match 'compatibile'",
            "expectedCorrect": True,
            "expectedCategory": "none",
            "kwargs": dict(
                ramo="coherence",
                expected_label="coherence",
                expected_input={"Age": "Senior"},
                expected_target_var="Accident",
                expected_target_state="Severe",
                expected_probability=0.1421,
                expected_decision="non_compatibile",
                predicted_text="Le evidenze sono non compatibili con lo stato target (0.142).",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-07",
            "title": "Coherence right number but flipped decision ('compatible' when expected non_compatibile)",
            "expectedCorrect": False,
            "expectedCategory": "coherence_decision_mismatch",
            "kwargs": dict(
                ramo="coherence",
                expected_label="coherence",
                expected_input={"Age": "Senior"},
                expected_target_var="Accident",
                expected_target_state="Severe",
                expected_probability=0.1421,
                expected_decision="non_compatibile",
                predicted_label="coherence",
                predicted_input={"Age": "Senior"},
                predicted_target_var="Accident",
                predicted_target_state="Severe",
                predicted_probability=0.1421,
                predicted_text="The evidences are strongly compatible (0.1421).",
                tool_invoked=True,
            ),
        },
        {
            "id": "EV-08",
            "title": "Counterfactual Tian-Pearl bounds exact match within 4-dec tolerance",
            "expectedCorrect": True,
            "expectedCategory": "none",
            "kwargs": dict(
                ramo="counterfactual",
                expected_label="counterfactual",
                expected_input={"GoodStudent": "True"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_lower=0.1234,
                expected_upper=0.5678,
                predicted_label="counterfactual",
                predicted_input={"GoodStudent": "True"},
                predicted_target_var="Accident",
                predicted_target_state="None",
                predicted_lower=0.1235,
                predicted_upper=0.5677,
                tool_invoked=True,
            ),
        },
        {
            "id": "EV-09",
            "title": "Counterfactual prose interval extraction ('between 12.3% and 56.8%') in direct mode",
            "expectedCorrect": True,
            "expectedCategory": "none",
            "kwargs": dict(
                ramo="counterfactual",
                expected_label="counterfactual",
                expected_input={"GoodStudent": "True"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_lower=0.1234,
                expected_upper=0.5678,
                predicted_text="The counterfactual probability lies between 12.3% and 56.8%.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-10",
            "title": "Counterfactual out-of-tolerance bounds rejected cleanly",
            "expectedCorrect": False,
            "expectedCategory": "numeric_mismatch",
            "kwargs": dict(
                ramo="counterfactual",
                expected_label="counterfactual",
                expected_input={"GoodStudent": "True"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_lower=0.1234,
                expected_upper=0.5678,
                predicted_label="counterfactual",
                predicted_input={"GoodStudent": "True"},
                predicted_target_var="Accident",
                predicted_target_state="None",
                predicted_lower=0.1234,
                predicted_upper=0.6100,
                tool_invoked=True,
            ),
        },
        {
            "id": "EV-11",
            "title": "Intervention wrong mapping caught as grounding_wrong_mapping",
            "expectedCorrect": False,
            "expectedCategory": "grounding_wrong_mapping",
            "kwargs": dict(
                ramo="inter",
                expected_label="intervention",
                expected_input={"Antilock": "True"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_probability=0.7312,
                predicted_label="intervention",
                predicted_input={"Airbag": "True"},
                predicted_target_var="Accident",
                predicted_target_state="None",
                predicted_probability=0.6900,
                tool_invoked=True,
            ),
        },
        {
            "id": "EV-12",
            "title": "Direct LLM refusing / giving text without any number flagged as direct_no_number",
            "expectedCorrect": False,
            "expectedCategory": "direct_no_number",
            "kwargs": dict(
                ramo="inter",
                expected_label="intervention",
                expected_input={"Antilock": "True"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_probability=0.7312,
                predicted_text="I cannot compute exact Bayesian Network interventions without access to the CPT tables.",
                require_tool=False,
                require_label=False,
            ),
        },
    ]

    results: list[dict[str, Any]] = []
    passed = 0
    for c in cases:
        v = evaluate_prediction(**c["kwargs"])
        ok = (v.overall_correct == c["expectedCorrect"]) and (v.failure_category == c["expectedCategory"])
        if ok:
            passed += 1
        results.append({
            "id": c["id"],
            "title": c["title"],
            "passed": ok,
            "expectedCorrect": c["expectedCorrect"],
            "actualCorrect": v.overall_correct,
            "expectedCategory": c["expectedCategory"],
            "actualCategory": v.failure_category,
            "evaluationMode": v.evaluation_mode,
            "expectedSummary": v.expected_summary,
            "extractedProbability": v.extracted_probability,
            "extractedLower": v.extracted_lower,
            "extractedUpper": v.extracted_upper,
            "extractedDecision": v.extracted_decision,
            "absError": v.abs_error,
            "toleranceUsed": v.tolerance_used,
            "notes": v.notes,
        })

    return {
        "total": len(cases),
        "passed": passed,
        "allPassed": passed == len(cases),
        "cases": results,
    }
