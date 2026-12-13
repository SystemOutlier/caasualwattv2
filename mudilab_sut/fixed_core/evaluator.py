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


ORACLE_VERSION = "mudilab-oracle/2.3.0"
DEFAULT_TOL = 0.0005
DIRECT_TOL = DEFAULT_TOL  # Strict unified tolerance across C0, Track A, and Track B (zero exceptions)


@dataclass
class EvaluationVerdict:
    label_ok: bool | None
    mapping_ok: bool | None
    tool_ok: bool | None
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
    label_status: str = "PASS"
    mapping_status: str = "PASS"
    tool_status: str = "PASS"
    number_status: str = "FAIL"
    decision_status: str = "NOT_APPLICABLE"
    oracle_version: str = ORACLE_VERSION


def _bool_to_tri_state(val: bool | None) -> str:
    if val is None:
        return "NOT_APPLICABLE"
    return "PASS" if val else "FAIL"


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
        r"\b(not\s+(strongly\s+)?compatible|non\s+(?:e'|è\s+|sono\s+)?(?:fortemente\s+)?compatibil[ei]?|incompatib(?:le|il[ei]?)|conflicting|not\s+coherent|non\s+coerent[ei]?)\b",
        s,
    ):
        return "non_compatibile"
    if re.search(
        r"\b(are\s+compatible|is\s+compatible|strongly\s+compatible|sono\s+compatibil[ei]?|è\s+compatibil[ei]?|e'\s+compatibil[ei]?|compatibil[ei]?|coherent|coerent[ei]?)\b",
        s,
    ):
        return "compatible"
    return None


_NON_PROB_CONTEXT_RE = re.compile(
    r"\b(?:confidence(?:\s+(?:estimate|level|interval|score|bound|rating))?|"
    r"certaint(?:y|ies)|threshold|soglia|tolerance|tolleranza|margin\s+of\s+error|"
    r"significance|alpha|p-value|z-score|ci|"
    r"version|ver\.?|step|section|table|figure|fig\.?|eq\.?|equation|"
    r"line|col|column|char|position|index|offset|code|(?:http|exit)\s+status|status\s*(?:code|[:=])|http|port|errno|exit)\b[^.!?;\n]{0,40}$",
    flags=re.IGNORECASE,
)

_UNIT_RANGE_PROSE_RE = re.compile(
    r"(?:\b(?:in|within|range|interval|between|tra|nel(?:l')?\s*intervallo)\s+)?"
    r"(?:\[\s*0\s*[,;]\s*1\s*\]|\(\s*0\s*[,;]\s*1\s*\)|"
    r"\b(?:between|tra)\s+0\s+(?:and|e)\s+1\b)",
    flags=re.IGNORECASE,
)

_SIGNED_NUM_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9_])"
    r"(?P<sign>[+\-\u2212])?"
    r"(?:"
    r"(?P<pct>\d{1,3}(?:\.\d+)?)\s*%"
    r"|(?P<dec>\d+\.\d+|\.\d+)(?![A-Za-z0-9_%]|\.\d)"
    r"|(?P<bare>[01])(?![A-Za-z0-9_%]|\.\d)"
    r")"
)


def _analyze_probabilities_in_text(text: str) -> dict[str, Any]:
    """Structured extraction of candidate probabilities in [0, 1] with negative/invalid detection
    and filtering of non-probability meta-metrics (e.g., confidence estimates, thresholds) and
    bare domain notation like '[0, 1]'.
    """
    src = strip_thinking_blocks(str(text or ""))
    # Remove domain-range boilerplate like "in [0, 1]" or "between 0 and 1" so 0/1 aren't extracted as point answers
    cleaned = _UNIT_RANGE_PROSE_RE.sub(" ", src)

    explicit_valid: list[float] = []
    bare_valid: list[float] = []
    invalid_negative: list[float] = []
    invalid_out_of_range: list[float] = []
    ignored_meta_numbers: list[float] = []

    for m in _SIGNED_NUM_TOKEN_RE.finditer(cleaned):
        raw_sign = m.group("sign") or ""
        # Ensure '-' immediately following an alphanumeric word without whitespace (e.g. "task-0.5" or "step-1")
        # isn't misread as a negative sign unless separated or after '=' / '(' / whitespace / start.
        is_negative = False
        if raw_sign in ("-", "\u2212"):
            start = m.start()
            prev_ch = cleaned[start - 1] if start > 0 else " "
            if prev_ch not in ("A", "Z") and not prev_ch.isalnum():
                is_negative = True
        sign_mult = -1.0 if is_negative else 1.0

        # Check immediate preceding clause context for non-probability meta-metrics (confidence, threshold, etc.)
        prefix_start = max(0, m.start() - 60)
        prefix = cleaned[prefix_start : m.start()]
        # Restrict prefix to current sentence/clause
        for sep in (".", "!", "?", ";", "\n"):
            idx = prefix.rfind(sep)
            if idx != -1:
                prefix = prefix[idx + 1 :]
        is_meta_metric = bool(_NON_PROB_CONTEXT_RE.search(prefix))

        if m.group("pct") is not None:
            val = sign_mult * (float(m.group("pct")) / 100.0)
            if is_meta_metric:
                ignored_meta_numbers.append(val)
                continue
            if val < 0.0:
                invalid_negative.append(val)
            elif val > 1.0:
                invalid_out_of_range.append(val)
            else:
                explicit_valid.append(val)
        elif m.group("dec") is not None:
            val = sign_mult * float(m.group("dec"))
            if is_meta_metric:
                ignored_meta_numbers.append(val)
                continue
            if val < 0.0:
                invalid_negative.append(val)
            elif val > 1.0:
                invalid_out_of_range.append(val)
            else:
                explicit_valid.append(val)
        elif m.group("bare") is not None:
            val = sign_mult * float(m.group("bare"))
            if is_meta_metric:
                ignored_meta_numbers.append(val)
                continue
            if val < 0.0:
                invalid_negative.append(val)
            else:
                bare_valid.append(val)

    valid = explicit_valid if explicit_valid else bare_valid
    contradictory_invalid = bool(valid and (invalid_negative or invalid_out_of_range))
    return {
        "valid": valid,
        "invalid_negative": invalid_negative,
        "invalid_out_of_range": invalid_out_of_range,
        "ignored_meta_numbers": ignored_meta_numbers,
        "contradictory_invalid": contradictory_invalid,
    }


def extract_probabilities_from_text(text: str) -> list[float]:
    """Extract normalized probability values in [0, 1] from text, supporting both decimals (0.2117)
    and percentages (21.17% -> 0.2117). Strips <think> blocks, rejects negative/out-of-range numbers
    (including contradictory texts mixing valid and invalid probabilities), ignores generic '[0, 1]'
    domain prose, and filters non-probability meta-metrics (such as 'confidence estimate is 0.95').
    """
    analysis = _analyze_probabilities_in_text(text)
    if analysis["invalid_negative"] or analysis["invalid_out_of_range"]:
        return []
    return analysis["valid"]


# Backward-compatible alias
def extract_numbers(text: str) -> list[float]:
    return extract_probabilities_from_text(text)


_EXPLICIT_INTERVAL_RE = re.compile(
    r"(?:"
    r"\[\s*(?P<ba>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))\s*[,;]\s*(?P<bb>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))\s*\]"
    r"|\b(?:between|tra|from|da)\s+(?P<va>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))\s+(?:to|and|e|a)\s+(?P<vb>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))"
    r"|\blower(?:\s+bound)?\s*[:=]\s*(?P<la>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))[^.\n]{0,40}?\bupper(?:\s+bound)?\s*[:=]\s*(?P<lb>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))"
    r")",
    flags=re.IGNORECASE,
)


def _parse_signed_prob_token(tok: str) -> float | None:
    s = tok.strip().replace("\u2212", "-")
    try:
        if s.endswith("%"):
            return float(s[:-1]) / 100.0
        return float(s)
    except ValueError:
        return None


def _analyze_interval_in_text(text: str) -> dict[str, Any]:
    """Extract an explicit counterfactual [lower, upper] interval WITHOUT silently reordering
    inverted bounds or grabbing unrelated trailing prose numbers.
    """
    src = strip_thinking_blocks(str(text or ""))
    matches = list(_EXPLICIT_INTERVAL_RE.finditer(src))

    specific_valid: list[tuple[float, float]] = []
    unit_valid: list[tuple[float, float]] = []
    invalid_inverted: list[tuple[float, float]] = []
    invalid_out_of_range: list[tuple[float, float]] = []

    for m in matches:
        raw_a = m.group("ba") or m.group("va") or m.group("la") or ""
        raw_b = m.group("bb") or m.group("vb") or m.group("lb") or ""
        va = _parse_signed_prob_token(raw_a)
        vb = _parse_signed_prob_token(raw_b)
        if va is None or vb is None:
            continue

        # Skip domain-range boilerplate like "probability in [0, 1]" or "range [0, 1]"
        is_bare_unit = raw_a.strip() == "0" and raw_b.strip() == "1"
        if is_bare_unit:
            prefix = src[max(0, m.start() - 32) : m.start()].lower()
            if re.search(r"\b(?:in|within|range|interval|must\s+be|lies\s+in|nel(?:l')?\s*intervallo)\s*$", prefix):
                continue

        if va < 0.0 or vb < 0.0 or va > 1.0 or vb > 1.0:
            invalid_out_of_range.append((va, vb))
            continue
        if va > vb:
            invalid_inverted.append((va, vb))
            continue
        if is_bare_unit:
            unit_valid.append((va, vb))
        else:
            specific_valid.append((va, vb))

    invalid_all = invalid_inverted + invalid_out_of_range
    if specific_valid and invalid_all:
        return {
            "status": "contradictory",
            "interval": None,
            "valid_intervals": specific_valid,
            "invalid_intervals": invalid_all,
        }
    if invalid_inverted:
        return {"status": "inverted", "interval": invalid_inverted[-1]}
    if invalid_out_of_range:
        return {"status": "out_of_range", "interval": invalid_out_of_range[-1]}
    if specific_valid:
        a0, b0 = specific_valid[0]
        if len(specific_valid) > 1 and any(
            abs(a - a0) > 0.01 or abs(b - b0) > 0.01 for a, b in specific_valid[1:]
        ):
            return {
                "status": "contradictory",
                "interval": None,
                "valid_intervals": specific_valid,
                "invalid_intervals": [],
            }
        return {"status": "ok", "interval": specific_valid[-1]}
    if unit_valid:
        return {"status": "ok", "interval": unit_valid[-1]}

    # Allow a bare two-number response ONLY if the entire stripped text consists solely of two numbers
    bare_pair = re.fullmatch(
        r"\s*(?P<a>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))\s*[,;\s]+\s*(?P<b>[+\-\u2212]?(?:\d{1,3}(?:\.\d+)?%?|\.\d+))\s*",
        src,
    )
    if bare_pair:
        va = _parse_signed_prob_token(bare_pair.group("a"))
        vb = _parse_signed_prob_token(bare_pair.group("b"))
        if va is not None and vb is not None:
            if va < 0.0 or vb < 0.0 or va > 1.0 or vb > 1.0:
                return {"status": "out_of_range", "interval": (va, vb)}
            if va > vb:
                return {"status": "inverted", "interval": (va, vb)}
            return {"status": "ok", "interval": (va, vb)}

    return {"status": "missing", "interval": None}


def extract_interval_from_text(text: str) -> tuple[float, float] | None:
    """Extract a valid counterfactual [lower, upper] interval from explicit interval markup or
    verbal range ('between X and Y'). Returns None for missing, negative, or inverted intervals.
    """
    res = _analyze_interval_in_text(text)
    if res["status"] == "ok":
        return res["interval"]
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
    expected_contrast_state: str | None = None,
    expected_probability: float | None = None,
    expected_lower: float | None = None,
    expected_upper: float | None = None,
    expected_decision: str | None = None,
    predicted_label: str | None = None,
    predicted_input: dict[str, str] | None = None,
    predicted_target_var: str | None = None,
    predicted_target_state: str | None = None,
    predicted_contrast_state: str | None = None,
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
    label_ok: bool | None = None if not require_label else bool(pred_lbl and pred_lbl == exp_lbl)

    # Case-insensitive exact mapping comparison (guard against malformed LLM tool-call argument types)
    exp_in_norm = {str(k).lower(): str(v).lower() for k, v in expected_input.items()}
    pred_in_valid = isinstance(predicted_input, dict)
    pred_in_norm: dict[str, str] = {}
    if pred_in_valid:
        for k, v in predicted_input.items():  # type: ignore[union-attr]
            if isinstance(v, (dict, list)):
                pred_in_valid = False
                break
            pred_in_norm[str(k).lower()] = str(v).lower()
    elif predicted_input is None:
        pred_in_valid = True
    contrast_ok = True
    if expected_contrast_state is not None and str(expected_contrast_state).strip() != "":
        contrast_ok = (
            str(predicted_contrast_state or "").strip().lower()
            == str(expected_contrast_state).strip().lower()
        )
        if require_tool and not contrast_ok:
            notes.append(
                f"counterfactual contrast_state mismatch: expected={expected_contrast_state}, got={predicted_contrast_state}"
            )
    mapping_ok: bool | None = (
        None
        if not require_tool
        else (
            pred_in_valid
            and pred_in_norm == exp_in_norm
            and str(predicted_target_var or "").lower() == expected_target_var.lower()
            and str(predicted_target_state or "").lower() == expected_target_state.lower()
            and contrast_ok
        )
    )

    tool_ok: bool | None = None if not require_tool else bool(tool_invoked and not tool_error)

    number_ok = False
    decision_ok: bool | None = None
    abs_error: float | None = None
    extracted_prob: float | None = predicted_probability
    extracted_lo: float | None = predicted_lower
    extracted_hi: float | None = predicted_upper
    extracted_dec: str | None = None
    tolerance_used = eff_base_tol
    invalid_interval_reason: str | None = None
    invalid_probability_reason: str | None = None
    is_diagnostic_error_text = bool(
        pre_tool_failure_category
        or re.match(r"^\s*(?:Pre-tool validation failed|Runtime error)\s*:", str(predicted_text or ""), flags=re.IGNORECASE)
    )

    if ramo == "counterfactual":
        if extracted_lo is not None and extracted_hi is not None:
            if extracted_lo < 0.0 or extracted_hi < 0.0 or extracted_lo > 1.0 or extracted_hi > 1.0:
                invalid_interval_reason = f"out-of-range counterfactual interval [{extracted_lo:.4f}, {extracted_hi:.4f}]"
                notes.append(invalid_interval_reason)
                extracted_lo = None
                extracted_hi = None
            elif extracted_lo > extracted_hi:
                invalid_interval_reason = f"inverted counterfactual interval: lower ({extracted_lo:.4f}) > upper ({extracted_hi:.4f})"
                notes.append(invalid_interval_reason)
                extracted_lo = None
                extracted_hi = None
        elif not is_diagnostic_error_text:
            parsed_iv = _analyze_interval_in_text(predicted_text)
            if parsed_iv["status"] == "ok" and parsed_iv["interval"] is not None:
                extracted_lo, extracted_hi = parsed_iv["interval"]
            elif parsed_iv["status"] == "contradictory":
                invalid_interval_reason = (
                    f"contradictory/ambiguous counterfactual intervals in output "
                    f"(valid={parsed_iv.get('valid_intervals')}, invalid={parsed_iv.get('invalid_intervals')})"
                )
                notes.append(invalid_interval_reason)
            elif parsed_iv["status"] == "inverted" and parsed_iv["interval"] is not None:
                va, vb = parsed_iv["interval"]
                invalid_interval_reason = f"inverted counterfactual interval: lower ({va:.4f}) > upper ({vb:.4f})"
                notes.append(invalid_interval_reason)
            elif parsed_iv["status"] == "out_of_range" and parsed_iv["interval"] is not None:
                va, vb = parsed_iv["interval"]
                invalid_interval_reason = f"out-of-range counterfactual interval [{va:.4f}, {vb:.4f}]"
                notes.append(invalid_interval_reason)

        if (
            invalid_interval_reason is None
            and extracted_lo is not None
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
        elif invalid_interval_reason is None:
            notes.append("missing counterfactual [lower, upper] interval in output")
    else:
        if extracted_prob is not None:
            if extracted_prob < 0.0 or extracted_prob > 1.0:
                invalid_probability_reason = f"invalid probability outside [0, 1]: {extracted_prob:.6f}"
                notes.append(invalid_probability_reason)
                extracted_prob = None
        elif not is_diagnostic_error_text:
            prob_analysis = _analyze_probabilities_in_text(predicted_text)
            if prob_analysis["contradictory_invalid"]:
                invalid_vals = prob_analysis["invalid_negative"] + prob_analysis["invalid_out_of_range"]
                invalid_probability_reason = (
                    f"contradictory/invalid probabilities in output "
                    f"(valid={prob_analysis['valid']}, invalid={invalid_vals})"
                )
                notes.append(invalid_probability_reason)
            elif prob_analysis["invalid_negative"]:
                bad = prob_analysis["invalid_negative"][-1]
                invalid_probability_reason = f"negative probability rejected: {bad:.6f}"
                notes.append(invalid_probability_reason)
            elif prob_analysis["invalid_out_of_range"]:
                bad = prob_analysis["invalid_out_of_range"][-1]
                invalid_probability_reason = f"probability > 1.0 rejected: {bad:.6f}"
                notes.append(invalid_probability_reason)
            elif prob_analysis["valid"]:
                extracted_prob = prob_analysis["valid"][-1]
                if prob_analysis["ignored_meta_numbers"]:
                    notes.append(
                        f"ignored non-probability meta-metrics in prose: {prob_analysis['ignored_meta_numbers']}"
                    )

        if invalid_probability_reason is None and extracted_prob is not None and expected_probability is not None:
            abs_error = abs(extracted_prob - expected_probability)
            tolerance_used = eff_base_tol
            number_ok = abs_error <= tolerance_used
            if not number_ok:
                notes.append(
                    f"numeric diff={abs_error:.6f} > tol={tolerance_used} "
                    f"(got {extracted_prob:.6f}, expected {expected_probability:.6f})"
                )
        elif invalid_probability_reason is None:
            notes.append("no numeric probability extracted from output")

        if ramo == "coherence":
            exp_dec = normalize_coherence_decision(expected_decision)
            extracted_dec = normalize_coherence_decision(predicted_decision) or (
                None if is_diagnostic_error_text else normalize_coherence_decision(predicted_text)
            )
            if require_tool and extracted_dec is None and extracted_prob is not None:
                extracted_dec = "compatible" if extracted_prob >= 0.60 else "non_compatibile"
            decision_ok = bool(exp_dec is not None and extracted_dec == exp_dec)
            if not decision_ok:
                notes.append(f"coherence decision mismatch: expected={exp_dec}, got={extracted_dec}")

    if require_tool:
        overall_correct = bool(
            (label_ok is not False)
            and (mapping_ok is True)
            and (tool_ok is True)
            and number_ok
            and (decision_ok is not False)
        )
    else:
        # Direct zero-tool baseline is judged strictly on the correctness of its final answer
        overall_correct = bool(number_ok and (decision_ok is not False))

    # Diagnostic failure taxonomy
    if overall_correct:
        failure_category = "none"
    elif invalid_interval_reason is not None:
        failure_category = "direct_invalid_interval" if not require_tool else "invalid_interval"
    elif invalid_probability_reason is not None:
        failure_category = "direct_invalid_probability" if not require_tool else "invalid_probability"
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
    elif label_ok is False:
        failure_category = "label_error"
    elif mapping_ok is False:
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
        label_status=_bool_to_tri_state(label_ok),
        mapping_status=_bool_to_tri_state(mapping_ok),
        tool_status=_bool_to_tri_state(tool_ok),
        number_status=_bool_to_tri_state(number_ok),
        decision_status=_bool_to_tri_state(decision_ok),
        oracle_version=ORACLE_VERSION,
    )


def run_evaluator_golden_audit() -> dict[str, Any]:
    """Self-test suite of 18 adversarial/edge cases verifying CasualWatt's MUDILab evaluator
    has 0 false positives and 0 false negatives across all 4 causal branches, both modes,
    and every audit-identified parser / tri-state edge case.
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
                predicted_text="The evidences are NOT strongly compatible with the target (probability 0.1421).",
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
        {
            "id": "EV-13",
            "title": "Audit P0-1: Negative probability (-0.211749) explicitly rejected (never flipped positive)",
            "expectedCorrect": False,
            "expectedCategory": "direct_invalid_probability",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_text="The probability is -0.211749.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-14",
            "title": "Audit P0-1: Inverted counterfactual interval [0.80, 0.20] flagged invalid_interval (not swapped)",
            "expectedCorrect": False,
            "expectedCategory": "direct_invalid_interval",
            "kwargs": dict(
                ramo="counterfactual",
                expected_label="counterfactual",
                expected_input={"GoodStudent": "True"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_lower=0.2000,
                expected_upper=0.8000,
                predicted_text="The bounds are [0.80, 0.20].",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-15",
            "title": "Audit §4.5: Trailing confidence estimate (0.95) must NOT mask wrong probability (0.2117 vs 0.95)",
            "expectedCorrect": False,
            "expectedCategory": "direct_numeric_hallucination",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.95,
                predicted_text="The probability is 0.2117. The confidence estimate is 0.95.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-16",
            "title": "Audit §4.5: Trailing confidence estimate (0.95) ignored so true probability (0.2117) passes",
            "expectedCorrect": True,
            "expectedCategory": "none",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_text="The probability is 0.2117. The confidence estimate is 0.95.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-17",
            "title": "Audit P0-1: Bare domain notation 'in [0, 1]' without point estimate flagged direct_no_number",
            "expectedCorrect": False,
            "expectedCategory": "direct_no_number",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=1.0,
                predicted_text="Any valid probability must lie in [0, 1], but I do not know the exact value.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-18",
            "title": "Audit P0-2: Direct C0 run emits NOT_APPLICABLE for label/mapping/tool (never false PASS)",
            "expectedCorrect": False,
            "expectedCategory": "direct_no_number",
            "expectedTriState": ("NOT_APPLICABLE", "NOT_APPLICABLE", "NOT_APPLICABLE"),
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_text="Cannot determine.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-19",
            "title": "Audit #2: Contradictory text mixing valid (0.211749) and negative (-0.211749) probability rejected",
            "expectedCorrect": False,
            "expectedCategory": "direct_invalid_probability",
            "kwargs": dict(
                ramo="cond_prob",
                expected_label="backward_reasoning",
                expected_input={"DrivingSkill": "SubStandard"},
                expected_target_var="Age",
                expected_target_state="Adolescent",
                expected_probability=0.211749,
                predicted_text="The probability is 0.211749, but an alternative estimate is -0.211749.",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-20",
            "title": "Audit #2: Contradictory text mixing valid [0.20, 0.80] and inverted [0.80, 0.20] interval rejected",
            "expectedCorrect": False,
            "expectedCategory": "direct_invalid_interval",
            "kwargs": dict(
                ramo="counterfactual",
                expected_label="counterfactual",
                expected_input={"GoodStudent": "True"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_lower=0.2000,
                expected_upper=0.8000,
                predicted_text="The counterfactual bounds are [0.20, 0.80], or alternatively [0.80, 0.20].",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-21",
            "title": "Pre-tool syntax error ('line 0') does not extract 0.0 or fabricate coherence decision",
            "expectedCorrect": False,
            "expectedCategory": "grounding_parse_error",
            "kwargs": dict(
                ramo="coherence",
                expected_label="coherence",
                expected_input={"VehicleYear": "Older", "ThisCarCost": "Thousand"},
                expected_target_var="MedCost",
                expected_target_state="Thousand",
                expected_probability=0.987954,
                expected_decision="compatible",
                predicted_label="coherence",
                predicted_text="Pre-tool validation failed: Unable to parse structured dictionary from output: invalid syntax (<unknown>, line 0)",
                tool_invoked=False,
                pre_tool_failure_category="grounding_parse_error",
                require_tool=True,
                require_label=True,
            ),
        },
        {
            "id": "EV-22",
            "title": "Unified 0.0005 tolerance rejects C0 zero-guess [0, 0] on small counterfactual [0.0008, 0.0014]",
            "expectedCorrect": False,
            "expectedCategory": "direct_numeric_hallucination",
            "kwargs": dict(
                ramo="counterfactual",
                expected_label="counterfactual",
                expected_input={"AntiTheft": "True"},
                expected_target_var="Theft",
                expected_target_state="True",
                expected_lower=0.0008,
                expected_upper=0.0014,
                predicted_text="The probability interval for the counterfactual query is [0, 0].",
                require_tool=False,
                require_label=False,
            ),
        },
        {
            "id": "EV-23",
            "title": "C0 coherence without explicit compatibility label is rejected even with exact probability",
            "expectedCorrect": False,
            "expectedCategory": "direct_coherence_mismatch",
            "kwargs": dict(
                ramo="coherence",
                expected_label="coherence",
                expected_input={"Age": "Senior"},
                expected_target_var="Accident",
                expected_target_state="None",
                expected_probability=0.7200,
                expected_decision="compatible",
                predicted_text="The probability is 0.7200.",
                require_tool=False,
                require_label=False,
            ),
        },
    ]

    results: list[dict[str, Any]] = []
    passed = 0
    for c in cases:
        v = evaluate_prediction(**c["kwargs"])
        tri_ok = True
        if "expectedTriState" in c:
            tri_ok = (v.label_status, v.mapping_status, v.tool_status) == c["expectedTriState"]
        ok = (v.overall_correct == c["expectedCorrect"]) and (v.failure_category == c["expectedCategory"]) and tri_ok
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
            "labelStatus": v.label_status,
            "mappingStatus": v.mapping_status,
            "toolStatus": v.tool_status,
            "absError": v.abs_error,
            "toleranceUsed": v.tolerance_used,
            "oracleVersion": v.oracle_version,
            "notes": v.notes,
        })

    return {
        "total": len(cases),
        "passed": passed,
        "allPassed": passed == len(cases),
        "oracleVersion": ORACLE_VERSION,
        "cases": results,
    }
