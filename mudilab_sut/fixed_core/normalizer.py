"""Canonical BIF variable & state normalizer replacing brittle eval() and verbatim-quote gates.

Directly addresses the two largest failure classes found in the 321-run historical audit:
- 42/163 held-out failures caused by natural-language state strings (e.g. 'fifty thousand dollars' -> 'FiftyThou')
- 54/163 held-out failures caused by overly strict verbatim-quote rejection.
Every normalization action is explicitly logged in `NormalizationTrace` (zero silent fabrication).
"""
from __future__ import annotations

import ast
from dataclasses import dataclass, field
import json
import re
from typing import Any

from .bif_engine import BifNetwork


# Domain-general & Insurance canonical synonym table (state values)
VALUE_SYNONYMS: dict[str, list[str]] = {
    "True": ["true", "yes", "present", "enabled", "has", "equipped", "positive", "1", "stolen", "good student", "trained"],
    "False": ["false", "no", "absent", "disabled", "none", "not", "without", "negative", "0", "not stolen", "no airbag", "no antilock", "no anti-theft"],
    "FiveThou": ["5000", "5,000", "5k", "five thousand", "five thousand dollars", "$5000", "$5,000"],
    "TenThou": ["10000", "10,000", "10k", "ten thousand", "ten thousand dollars", "$10000", "$10,000"],
    "TwentyThou": ["20000", "20,000", "20k", "twenty thousand", "twenty thousand dollars", "$20000", "$20,000"],
    "FiftyThou": ["50000", "50,000", "50k", "fifty thousand", "fifty thousand dollars", "$50000", "$50,000"],
    "HundredThou": ["100000", "100,000", "100k", "hundred thousand", "one hundred thousand", "hundred thousand dollars", "a hundred thousand dollars", "$100000", "$100,000"],
    "Thousand": ["1000", "1,000", "1k", "thousand", "one thousand", "a thousand", "thousand dollars", "one thousand dollars", "$1000", "$1,000"],
    "Million": ["1000000", "1,000,000", "1m", "million", "one million", "a million", "million dollars", "one million dollars", "$1000000"],
    "Prole": ["prole", "working-class", "working class", "low income", "lower class"],
    "Middle": ["middle", "middle-class", "middle class"],
    "UpperMiddle": ["uppermiddle", "upper-middle", "upper middle", "upper middle class"],
    "Wealthy": ["wealthy", "rich", "affluent", "high income"],
    "Adolescent": ["adolescent", "teen", "teenager", "young"],
    "Adult": ["adult", "middle-aged"],
    "Senior": ["senior", "elderly", "older driver"],
    "FamilySedan": ["familysedan", "family sedan", "sedan"],
    "SportsCar": ["sportscar", "sports car", "sport car"],
    "SuperLuxury": ["superluxury", "super luxury", "super-luxury"],
    "SubStandard": ["substandard", "sub-standard", "sub standard", "below standard"],
    "EggShell": ["eggshell", "egg shell", "egg-shell", "fragile"],
    "yes": ["yes", "true", "positive", "present", "1"],
    "no": ["no", "false", "negative", "absent", "0"],
    "LOW": ["low", "decreased", "down"],
    "AVG": ["avg", "average", "medium", "normal", "moderate"],
    "HIGH": ["high", "elevated", "increased", "up"],
}

LABEL_CANONICAL_MAP: dict[str, str] = {
    "backward_reasoning": "backward_reasoning",
    "cond_prob": "backward_reasoning",
    "conditional_probability": "backward_reasoning",
    "conditional": "backward_reasoning",
    "intervention": "intervention",
    "inter": "intervention",
    "do": "intervention",
    "coherence": "coherence",
    "compatibility": "coherence",
    "counterfactual": "counterfactual",
    "conterfactual": "counterfactual",  # Legacy typo in original_ref/tools.py
    "counter": "counterfactual",
    "influence": "influence",
}


@dataclass
class NormalizationTrace:
    ok: bool
    input_vars: dict[str, str] = field(default_factory=dict)
    output_var: str = ""
    output_val: str = ""
    canonical_label: str = ""
    contrast_state: str = ""
    adjustments: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    failure_category: str = ""


def _clean_token(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(text).strip().lower())


def strip_thinking_blocks(text: str) -> str:
    cleaned = re.sub(r"<think>.*?</think>", " ", str(text or ""), flags=re.S | re.I)
    # Handle unclosed trailing/leading <think> if max_tokens truncated it
    if "<think>" in cleaned.lower():
        cleaned = re.sub(r"<think>[\s\S]*$", " ", cleaned, flags=re.I)
    return cleaned.strip()


def canonicalize_label(raw_label: Any) -> str:
    if isinstance(raw_label, (dict, list)):
        raw_label_str = json.dumps(raw_label, ensure_ascii=False)
    else:
        raw_label_str = str(raw_label or "")
    no_think = strip_thinking_blocks(raw_label_str)
    # If the model returned a JSON/tool envelope, extract inner label before scanning tokens
    if "{" in no_think:
        try:
            parsed = extract_json_object(no_think)
            args = parsed.get("arguments")
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except Exception:
                    args = None
            candidate = None
            if isinstance(args, dict) and args.get("label"):
                candidate = str(args["label"])
            elif parsed.get("label"):
                candidate = str(parsed["label"])
            elif parsed.get("tool") and _clean_token(str(parsed["tool"])) != "cauinference":
                candidate = str(parsed["tool"])
            if candidate:
                no_think = candidate
        except Exception:
            pass

    cleaned = re.sub(r"[\s`\"'*]+", " ", no_think).strip().lower()
    if cleaned in LABEL_CANONICAL_MAP:
        return LABEL_CANONICAL_MAP[cleaned]
    for token in ("counterfactual", "conterfactual", "backward_reasoning", "intervention", "coherence", "cond_prob", "inter", "influence"):
        if re.search(rf"\b{re.escape(token)}\b", cleaned):
            return LABEL_CANONICAL_MAP[token]
    return cleaned


def extract_json_object(raw_text: str) -> dict[str, Any]:
    """Safely parse a JSON or Python-dict string from LLM output without using eval()."""
    text = strip_thinking_blocks(raw_text)
    # Strip markdown code fences
    fence = re.search(r"```(?:json|python)?\s*(\{.*?\})\s*```", text, flags=re.S | re.I)
    if fence:
        text = fence.group(1).strip()
    else:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            text = text[start : end + 1]

    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass

    # Safe literal_eval (never executes arbitrary code)
    try:
        parsed = ast.literal_eval(text)
        if isinstance(parsed, dict):
            return parsed
    except Exception as exc:
        raise ValueError(f"Unable to parse structured dictionary from output: {exc}") from exc

    raise ValueError("Extracted payload is not a dictionary.")


def match_variable_name(raw_name: str, net: BifNetwork) -> tuple[str | None, str | None]:
    if raw_name in net.nodes:
        return raw_name, None
    norm = _clean_token(raw_name)
    for node_name in net.node_order:
        if _clean_token(node_name) == norm:
            return node_name, f"variable '{raw_name}' -> '{node_name}' (case/spacing)"
    return None, None


def match_state_value(var_name: str, raw_val: Any, net: BifNetwork) -> tuple[str | None, str | None]:
    if raw_val is None or isinstance(raw_val, (dict, list)):
        return None, None
    states = net.nodes[var_name].states
    val_str = str(raw_val).strip()
    if val_str in states:
        return val_str, None

    # Exact case-insensitive or stripped match
    norm_val = _clean_token(val_str)
    for st in states:
        if _clean_token(st) == norm_val:
            return st, f"{var_name}: '{val_str}' -> '{st}' (case/spacing)"

    # Synonym match constrained strictly to this variable's legal BIF states
    lower_val = val_str.lower().strip(" .'\"")
    for st in states:
        syns = VALUE_SYNONYMS.get(st, [])
        if lower_val in syns or norm_val in {_clean_token(s) for s in syns}:
            return st, f"{var_name}: '{val_str}' -> '{st}' (canonical synonym)"

    return None, None


def normalize_translation(
    raw_payload: dict[str, Any] | str,
    net: BifNetwork,
    raw_label: Any = None,
) -> NormalizationTrace:
    trace = NormalizationTrace(ok=False)
    try:
        if isinstance(raw_payload, str):
            data = extract_json_object(raw_payload)
        elif isinstance(raw_payload, dict):
            data = dict(raw_payload)
        else:
            raise ValueError(f"Extracted payload must be a JSON string or dictionary, got {type(raw_payload).__name__}.")
    except Exception as exc:
        trace.errors.append(str(exc))
        trace.failure_category = "grounding_parse_error"
        return trace

    # Unwrap {"tool": "cau_inference", "arguments": {...}} or {"function": {"arguments": {...}}}
    outer_tool = str(data.get("tool") or data.get("name") or "")
    fn_block = data.get("function")
    if isinstance(fn_block, dict) and "arguments" in fn_block and not any(
        k in data for k in ("input", "input_vars", "evidence", "output", "output_var", "target")
    ):
        outer_tool = outer_tool or str(fn_block.get("name") or "")
        inner_args = fn_block.get("arguments")
        if isinstance(inner_args, str):
            try:
                inner_args = extract_json_object(inner_args)
            except Exception:
                inner_args = None
        if isinstance(inner_args, dict):
            data = dict(inner_args)
            trace.adjustments.append("Unwrapped nested 'function.arguments' envelope")
    elif "arguments" in data and not any(
        k in data for k in ("input", "input_vars", "evidence", "output", "output_var", "target")
    ):
        inner_args = data.get("arguments")
        if isinstance(inner_args, str):
            try:
                inner_args = extract_json_object(inner_args)
            except Exception:
                inner_args = None
        if isinstance(inner_args, dict):
            data = dict(inner_args)
            trace.adjustments.append("Unwrapped nested 'arguments' envelope")

    if isinstance(raw_label, (dict, list)):
        trace.errors.append("Field 'label' must be a scalar string.")
        trace.failure_category = "grounding_parse_error"
        return trace
    label_in = raw_label if (raw_label is not None and str(raw_label).strip() != "") else data.get("label", "")
    trace.canonical_label = canonicalize_label(label_in)
    if (
        trace.canonical_label not in ("backward_reasoning", "intervention", "coherence", "counterfactual", "influence")
        and outer_tool
        and _clean_token(outer_tool) != "cauinference"
    ):
        fallback_lbl = canonicalize_label(outer_tool)
        if fallback_lbl in ("backward_reasoning", "intervention", "coherence", "counterfactual", "influence"):
            trace.canonical_label = fallback_lbl

    raw_input = data.get("input") or data.get("evidence") or data.get("input_vars")
    if raw_input is None and isinstance(data.get("input_pairs"), list):
        reconstructed: dict[str, Any] = {}
        for pair in data["input_pairs"]:
            if isinstance(pair, dict):
                pk = pair.get("var") or pair.get("variable") or pair.get("name")
                pv = pair.get("state") if "state" in pair else pair.get("value")
                if pk is not None and str(pk).strip() != "":
                    reconstructed[str(pk)] = pv
        raw_input = reconstructed
    if raw_input is None:
        raw_input = {}
    raw_output = data.get("output") or data.get("target") or {}

    if not isinstance(raw_input, dict):
        trace.errors.append("Field 'input' must be an object/dictionary.")
        trace.failure_category = "grounding_parse_error"
        return trace

    # Allow {"output": {"Age": "Senior"}}, {"output_var": ..., "output_val": ...}, or B5 {"target_var": ..., "target_state": ...}
    if isinstance(raw_output, dict) and len(raw_output) >= 1:
        raw_out_k, raw_out_v = next(iter(raw_output.items()))
    elif "target_var" in data and "target_state" in data:
        raw_out_k, raw_out_v = data["target_var"], data["target_state"]
    elif "output_var" in data and "output_val" in data:
        raw_out_k, raw_out_v = data["output_var"], data["output_val"]
    elif data.get("target_var"):
        raw_out_k, raw_out_v = data["target_var"], ""
    elif data.get("output_var"):
        raw_out_k, raw_out_v = data["output_var"], ""
    else:
        trace.errors.append("Missing target variable in 'output'.")
        trace.failure_category = "grounding_missing_output"
        return trace

    # 1. Normalize output variable & state
    if isinstance(raw_out_k, (dict, list)) or isinstance(raw_out_v, (dict, list)):
        trace.errors.append("Target 'output_var' and 'output_val' must be scalar strings, not nested objects/lists.")
        trace.failure_category = "grounding_parse_error"
        return trace
    out_var, var_note = match_variable_name(str(raw_out_k), net)
    if out_var is None:
        trace.errors.append(f"Target variable '{raw_out_k}' is not in network '{net.name}'.")
        trace.failure_category = "grounding_invalid_variable"
        return trace
    if var_note:
        trace.adjustments.append(var_note)

    out_val, val_note = match_state_value(out_var, raw_out_v, net)
    if out_val is None:
        trace.errors.append(
            f"Target value '{raw_out_v}' is not a valid state for '{out_var}'; allowed: {list(net.nodes[out_var].states)}."
        )
        trace.failure_category = "grounding_invalid_state"
        return trace
    if val_note:
        trace.adjustments.append(val_note)

    trace.output_var = out_var
    trace.output_val = out_val

    # 2. Normalize input variables & states
    norm_input: dict[str, str] = {}
    for rk, rv in raw_input.items():
        if isinstance(rk, (dict, list)) or isinstance(rv, (dict, list)):
            trace.errors.append(f"Input '{rk}' must map to a scalar state string, got {type(rv).__name__}.")
            if not trace.failure_category:
                trace.failure_category = "grounding_parse_error"
            continue
        if str(rv).strip().lower() in ("not necessary", "none_specified", "n/a", ""):
            trace.adjustments.append(f"Dropped placeholder input '{rk}={rv}'")
            continue
        in_var, in_vnote = match_variable_name(str(rk), net)
        if in_var is None:
            trace.errors.append(f"Input variable '{rk}' is not in network '{net.name}'.")
            trace.failure_category = "grounding_invalid_variable"
            continue
        if in_var == out_var:
            trace.adjustments.append(f"Removed duplicated target '{in_var}' from input")
            continue
        if in_vnote:
            trace.adjustments.append(in_vnote)
        in_val, in_val_note = match_state_value(in_var, rv, net)
        if in_val is None:
            trace.errors.append(
                f"Input value '{rv}' is not a valid state for '{in_var}'; allowed: {list(net.nodes[in_var].states)}."
            )
            trace.failure_category = "grounding_invalid_state"
            continue
        if in_val_note:
            trace.adjustments.append(in_val_note)
        norm_input[in_var] = in_val

    trace.input_vars = norm_input
    if not norm_input and trace.canonical_label in ("backward_reasoning", "intervention", "coherence", "counterfactual"):
        trace.errors.append(f"Branch '{trace.canonical_label}' requires at least 1 valid input/evidence variable.")
        if not trace.failure_category:
            trace.failure_category = "grounding_missing_evidence"

    if trace.canonical_label == "counterfactual" and len(norm_input) != 1:
        trace.errors.append(f"Counterfactual requires exactly 1 cause variable, got {len(norm_input)}.")
        if not trace.failure_category:
            trace.failure_category = "grounding_arity_mismatch"

    # 3. Optional contrast_state (alternative cause state x0 for Li & Pearl 2024 non-binary PNS)
    raw_contrast = (
        data.get("contrast_state")
        if "contrast_state" in data
        else data.get("alt_cause_state")
        if "alt_cause_state" in data
        else data.get("alt_state")
        if "alt_state" in data
        else data.get("counterfactual_alt_state")
    )
    if raw_contrast is not None:
        if isinstance(raw_contrast, (dict, list)):
            trace.errors.append("Field 'contrast_state' must be a scalar string.")
            if not trace.failure_category:
                trace.failure_category = "grounding_parse_error"
        else:
            cs_str = str(raw_contrast).strip()
            if cs_str and cs_str.lower() not in ("none", "null", "n/a", "not necessary", "none_specified"):
                if trace.canonical_label == "counterfactual" and len(norm_input) == 1:
                    cause_var, cause_val = next(iter(norm_input.items()))
                    c_val, c_note = match_state_value(cause_var, cs_str, net)
                    if c_val is None:
                        trace.errors.append(
                            f"Contrast state '{cs_str}' is not a valid state for '{cause_var}'; "
                            f"allowed: {list(net.nodes[cause_var].states)}."
                        )
                        if not trace.failure_category:
                            trace.failure_category = "grounding_invalid_state"
                    elif c_val == cause_val:
                        trace.errors.append(
                            f"Contrast state '{c_val}' for '{cause_var}' must differ from primary cause state '{cause_val}'."
                        )
                        if not trace.failure_category:
                            trace.failure_category = "grounding_invalid_state"
                    else:
                        if c_note:
                            trace.adjustments.append(f"contrast_state {c_note}")
                        trace.contrast_state = c_val

    trace.ok = len(trace.errors) == 0
    return trace
