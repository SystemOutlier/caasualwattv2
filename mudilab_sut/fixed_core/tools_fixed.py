"""Clean, bug-free replacement for `original_ref/tools.py` and `original_ref/funtions.py`.

Resolves all 7 documented defects (BUG-01..BUG-07) while preserving a clear tool
contract suitable for both Track A (LLM-invoked tools) and Track B (Python-invoked tools).
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from .bif_engine import BifNetwork, CausalEngine, load_bif_file
from .normalizer import canonicalize_label, normalize_translation

DEFAULT_BIF_PATH = Path(__file__).resolve().parents[1] / "data" / "insurance" / "insurance_grafo.bif"

_ENGINE_CACHE: dict[str, CausalEngine] = {}


def get_engine(bif_path: str | Path | None = None, prefer_pyagrum: bool = True) -> CausalEngine:
    resolved = Path(bif_path) if bif_path else DEFAULT_BIF_PATH
    key = f"{resolved.resolve()}::{prefer_pyagrum}"
    if key not in _ENGINE_CACHE:
        net = load_bif_file(resolved)
        _ENGINE_CACHE[key] = CausalEngine(net, prefer_pyagrum=prefer_pyagrum)
    return _ENGINE_CACHE[key]


def read_graph(bif_path: str | Path | None = None) -> str:
    """Zero-required-arg tool (fixes BUG-02 & BUG-03) returning exact BIF nodes, states, and arcs."""
    engine = get_engine(bif_path)
    return engine.network.describe_compact()


def cau_inference(
    label: str,
    input_vars: dict[str, str] | str | None = None,
    output_var: str | None = None,
    output_val: str | None = None,
    *,
    contrast_state: str | None = None,
    features: dict[str, Any] | str | None = None,
    bif_path: str | Path | None = None,
    network: BifNetwork | None = None,
    prefer_pyagrum: bool = True,
) -> dict[str, Any]:
    """Typed, eval-free causal inference tool (fixes BUG-02..BUG-07).

    Accepts either:
    - Typed Track A/B arguments: `label`, `input_vars`, `output_var`, `output_val`, optional `contrast_state`
    - Legacy dict/JSON `features={"input": {...}, "output": {var: val}}` (parsed safely without `eval`)
    """
    if network is not None:
        net_key = f"sha::{network.sha256}::{prefer_pyagrum}"
        if net_key not in _ENGINE_CACHE:
            _ENGINE_CACHE[net_key] = CausalEngine(network, prefer_pyagrum=prefer_pyagrum)
        engine = _ENGINE_CACHE[net_key]
    else:
        engine = get_engine(bif_path, prefer_pyagrum=prefer_pyagrum)
    net = engine.network

    if features is not None:
        if isinstance(features, dict) and contrast_state and "contrast_state" not in features:
            feat_copy = dict(features)
            feat_copy["contrast_state"] = contrast_state
            norm = normalize_translation(feat_copy, net, raw_label=label)
        else:
            norm = normalize_translation(features, net, raw_label=label)
    elif isinstance(input_vars, str):
        norm = normalize_translation(input_vars, net, raw_label=label)
    else:
        has_out_val = output_val is not None and (isinstance(output_val, (dict, list)) or str(output_val).strip() != "")
        if isinstance(output_var, (dict, list)):
            out_block: Any = {"__invalid_output_var__": output_var}
        elif output_var and has_out_val:
            out_block = {str(output_var): output_val}
        else:
            out_block = {}
        payload: dict[str, Any] = {
            "input": input_vars if input_vars is not None else {},
            "output": out_block,
        }
        if contrast_state is not None:
            payload["contrast_state"] = contrast_state
        norm = normalize_translation(payload, net, raw_label=label)

    canonical_lbl = canonicalize_label(label) or norm.canonical_label
    if not norm.ok:
        return {
            "ok": False,
            "error": "; ".join(norm.errors),
            "failure_category": norm.failure_category,
            "adjustments": norm.adjustments,
            "backend": engine.backend_name,
            "network_sha256": net.sha256,
        }

    in_map = norm.input_vars
    out_v = norm.output_var
    out_s = norm.output_val

    try:
        if canonical_lbl == "backward_reasoning":
            post = engine.posterior(out_v, in_map)
            prob = post[out_s]
            answer = f"The probability of {out_v} is {out_s} given the provided conditions is {prob:.4f}"
            return {
                "ok": True,
                "label": canonical_lbl,
                "probability": prob,
                "posterior": post,
                "answer": answer,
                "normalized_input": in_map,
                "normalized_output": {out_v: out_s},
                "adjustments": norm.adjustments,
                "backend": engine.backend_name,
                "network_sha256": net.sha256,
            }

        if canonical_lbl == "intervention":
            post = engine.intervention(out_v, in_map)
            prob = post[out_s]
            answer = f"The probability of {out_v} equal to {out_s} given the current intervention is {prob:.4f}"
            return {
                "ok": True,
                "label": canonical_lbl,
                "probability": prob,
                "posterior": post,
                "answer": answer,
                "normalized_input": in_map,
                "normalized_output": {out_v: out_s},
                "adjustments": norm.adjustments,
                "backend": engine.backend_name,
                "network_sha256": net.sha256,
            }

        if canonical_lbl == "coherence":
            res = engine.coherence(out_v, out_s, in_map)
            prob = res["probability"]
            if res["compatible"]:
                answer = f"Evidences are compatible with a single {out_v} of {out_s} with a probability of {prob:.4f}"
            else:
                answer = f"Evidences are NOT strongly compatible with a single {out_v} of {out_s} with a probability of {prob:.4f}"
            return {
                "ok": True,
                "label": canonical_lbl,
                "probability": prob,
                "compatible": res["compatible"],
                "decision": res["decision"],
                "answer": answer,
                "normalized_input": in_map,
                "normalized_output": {out_v: out_s},
                "adjustments": norm.adjustments,
                "backend": engine.backend_name,
                "network_sha256": net.sha256,
            }

        if canonical_lbl == "counterfactual":
            cause_var, cause_state = next(iter(in_map.items()))
            alt_state = norm.contrast_state or (contrast_state if contrast_state else None)
            bounds = engine.counterfactual_bounds(
                out_v,
                out_s,
                cause_var,
                cause_state,
                alt_cause_state=alt_state,
            )
            lo, hi = bounds["lower"], bounds["upper"]
            answer = (
                f"The {bounds['estimand']} ({bounds['estimand_formula']}) bounds are "
                f"between {lo:.4f} and {hi:.4f}"
            )
            return {
                "ok": True,
                "label": canonical_lbl,
                "estimand": bounds["estimand"],
                "estimand_formula": bounds["estimand_formula"],
                "lower": lo,
                "upper": hi,
                "bounds": bounds,
                "answer": answer,
                "normalized_input": in_map,
                "normalized_output": {out_v: out_s},
                "normalized_contrast_state": bounds.get("alt_cause_state"),
                "adjustments": norm.adjustments,
                "backend": engine.backend_name,
                "network_sha256": net.sha256,
            }

        if canonical_lbl == "influence":
            arcs = [f"({u} -> {v})" for u, v in net.arcs if u in in_map or v == out_v]
            answer = f"Causal arcs involving the queried variables: {', '.join(arcs) if arcs else 'none'}"
            return {
                "ok": True,
                "label": canonical_lbl,
                "arcs": arcs,
                "answer": answer,
                "normalized_input": in_map,
                "normalized_output": {out_v: out_s},
                "adjustments": norm.adjustments,
                "backend": engine.backend_name,
                "network_sha256": net.sha256,
            }
    except Exception as exc:
        return {
            "ok": False,
            "error": str(exc),
            "failure_category": "tool_runtime_error",
            "normalized_input": in_map,
            "normalized_output": {out_v: out_s},
            "adjustments": norm.adjustments,
            "backend": engine.backend_name,
            "network_sha256": net.sha256,
        }

    return {
        "ok": False,
        "error": f"Unsupported causal label '{label}' (canonical='{canonical_lbl}').",
        "failure_category": "label_error",
        "backend": engine.backend_name,
        "network_sha256": net.sha256,
    }
