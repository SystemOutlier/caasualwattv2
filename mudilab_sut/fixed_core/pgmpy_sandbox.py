"""Safe AST-validated Python code-generation sandbox for Track B4 (`B4_py_pgmpy_codegen`).

Supports all 4 Pearl causal inference branches (`cond_prob`, `inter`, `coherence`, `counterfactual`)
on certified `.bif` networks by:
1. Extracting clean Python source from raw LLM outputs (stripping `<think>` and Markdown fences).
2. Enforcing a strict static AST allowlist before any execution.
3. Executing in an isolated timed subprocess with strict `.bif` path confinement (preventing
   reading base instead of perturbed networks or arbitrary filesystem access).
4. Detecting native `pgmpy` when installed, or automatically providing an API-compatible in-process
   `pgmpy` shim backed by `CausalEngine` (`exact_ve`), alongside `mudilab_pgmpy_helper`.
"""
from __future__ import annotations

import ast
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from typing import Any

from .bif_engine import load_bif_file
from .normalizer import canonicalize_label, strip_thinking_blocks

ALLOWED_MODULES = frozenset({
    "pgmpy",
    "pgmpy.readwrite",
    "pgmpy.inference",
    "mudilab_pgmpy_helper",
    "math",
    "json",
})

FORBIDDEN_BUILTINS = frozenset({
    "eval",
    "exec",
    "compile",
    "__import__",
    "open",
    "input",
    "getattr",
    "setattr",
    "delattr",
    "globals",
    "locals",
    "vars",
    "dir",
    "breakpoint",
    "exit",
    "quit",
    "memoryview",
    "type",
})

FORBIDDEN_NAMES = frozenset({
    "__builtins__",
    "__loader__",
    "__spec__",
    "__file__",
    "__package__",
    "__cached__",
})

FORBIDDEN_ATTRS = frozenset({
    "gi_frame",
    "gi_code",
    "cr_frame",
    "cr_code",
    "ag_frame",
    "f_locals",
    "f_globals",
    "f_builtins",
    "f_back",
    "func_globals",
    "func_code",
})

_CODE_FENCE_RE = re.compile(r"```(?:python|py)?\s*\n([\s\S]*?)```", flags=re.IGNORECASE)
_RESULT_SENTINEL = "<<<MUDILAB_B4_JSON>>>"


def extract_python_code_from_llm(raw_text: str) -> str:
    """Strip `<think>` blocks and extract Python source from Markdown fences if present."""
    clean = strip_thinking_blocks(str(raw_text or "")).strip()
    if not clean:
        return ""

    fences = _CODE_FENCE_RE.findall(clean)
    if fences:
        # Prefer the longest non-empty fenced block
        non_empty = [f.strip() for f in fences if f.strip()]
        if non_empty:
            return max(non_empty, key=len)

    # Strip unclosed leading fence if LLM hit token limit before closing ```
    unclosed = re.match(r"^```(?:python|py)?\s*\n([\s\S]+)$", clean, flags=re.IGNORECASE)
    if unclosed:
        return unclosed.group(1).strip()

    # If leading prose precedes first `import` / `from` / `#`, trim obvious preamble lines
    lines = clean.splitlines()
    for idx, line in enumerate(lines):
        stripped = line.strip()
        if (
            stripped.startswith("from ")
            or stripped.startswith("import ")
            or stripped.startswith("#")
        ):
            return "\n".join(lines[idx:]).strip()
    return clean


def validate_b4_python_ast(code: str) -> tuple[bool, str | None, str | None]:
    """Validate LLM-generated Python script against a strict safety AST allowlist."""
    src = (code or "").strip()
    if not src:
        return False, "codegen_syntax_error", "Generated Python script is empty."

    try:
        tree = ast.parse(src, filename="<b4_generated>", mode="exec")
    except SyntaxError as exc:
        return False, "codegen_syntax_error", f"SyntaxError at line {exc.lineno}: {exc.msg}"

    if not tree.body:
        return False, "codegen_syntax_error", "Generated Python script has no executable statements."

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name not in ALLOWED_MODULES:
                    return (
                        False,
                        "codegen_security_rejected",
                        f"Disallowed import '{alias.name}'. Allowed modules: {sorted(ALLOWED_MODULES)}.",
                    )
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if node.level != 0 or mod not in ALLOWED_MODULES:
                return (
                    False,
                    "codegen_security_rejected",
                    f"Disallowed import-from module '{mod}'. Allowed modules: {sorted(ALLOWED_MODULES)}.",
                )
            for alias in node.names:
                if alias.name == "*":
                    return False, "codegen_security_rejected", "Wildcard 'import *' is not allowed."
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("__") or node.attr in FORBIDDEN_ATTRS:
                return (
                    False,
                    "codegen_security_rejected",
                    f"Disallowed attribute access '.{node.attr}' in sandbox.",
                )
        elif isinstance(node, ast.Name):
            if node.id in FORBIDDEN_NAMES:
                return (
                    False,
                    "codegen_security_rejected",
                    f"Disallowed identifier '{node.id}' in sandbox.",
                )
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_BUILTINS:
                return (
                    False,
                    "codegen_security_rejected",
                    f"Disallowed builtin call '{node.func.id}()' in sandbox.",
                )

    return True, None, None


_SANDBOX_CHILD_RUNNER = r'''
import builtins as _bi
import io as _io
import json as _json
import math as _math
import os as _os
import sys as _sys
import types as _types

_REPO_ROOT = _os.environ["MUDILAB_REPO_ROOT"]
_BIF_PATH = _os.environ["MUDILAB_SANDBOX_BIF_PATH"]
_USER_CODE = _os.environ["MUDILAB_SANDBOX_CODE"]
_SENTINEL = "<<<MUDILAB_B4_JSON>>>"

if _REPO_ROOT not in _sys.path:
    _sys.path.insert(0, _REPO_ROOT)

from mudilab_sut.fixed_core.bif_engine import CausalEngine, load_bif_file

_net = load_bif_file(_BIF_PATH)
_eng = CausalEngine(_net, prefer_pyagrum=False)

_CAPTURED = {
    "label": None,
    "input_vars": None,
    "target_var": None,
    "target_state": None,
    "probability": None,
    "lower": None,
    "upper": None,
    "decision": None,
    "answer": None,
    "last_query": None,
}


def _record_result(
    *,
    label=None,
    input_vars=None,
    target_var=None,
    target_state=None,
    probability=None,
    lower=None,
    upper=None,
    decision=None,
    answer=None,
    contrast_state=None,
):
    if label is not None:
        _CAPTURED["label"] = str(label)
    if isinstance(input_vars, dict):
        _CAPTURED["input_vars"] = {str(k): str(v) for k, v in input_vars.items()}
    if target_var is not None:
        _CAPTURED["target_var"] = str(target_var)
    if target_state is not None:
        _CAPTURED["target_state"] = str(target_state)
    if contrast_state is not None:
        _CAPTURED["contrast_state"] = str(contrast_state)
    if probability is not None:
        _CAPTURED["probability"] = float(probability)
    if lower is not None:
        _CAPTURED["lower"] = float(lower)
    if upper is not None:
        _CAPTURED["upper"] = float(upper)
    if decision is not None:
        _CAPTURED["decision"] = str(decision)
    if answer is not None:
        _CAPTURED["answer"] = str(answer)


class _CompatDiscreteFactor:
    def __init__(self, variables, state_names, values, mode="cond_prob", input_vars=None):
        self.variables = list(variables)
        self.state_names = {v: list(state_names[v]) for v in self.variables}
        self.values = list(values)
        self._mode = mode
        self._input_vars = dict(input_vars or {})

    def get_value(self, **kwargs):
        if len(self.variables) != 1:
            raise ValueError("get_value expects single-variable query factor")
        v = self.variables[0]
        st = kwargs.get(v)
        idx = self.state_names[v].index(st)
        val = float(self.values[idx])
        _record_result(
            label="intervention" if self._mode == "intervention" else "backward_reasoning",
            input_vars=self._input_vars,
            target_var=v,
            target_state=st,
            probability=val,
        )
        return val

    def __str__(self):
        if len(self.variables) != 1:
            return str(self.values)
        v = self.variables[0]
        lines = [f"+{'-'*28}+{'-'*12}+", f"| {v:<26} |   phi({v}) |", f"+{'-'*28}+{'-'*12}+"]
        for st, val in zip(self.state_names[v], self.values):
            lines.append(f"| {f'{v}({st})':<26} | {val:10.6f} |")
        lines.append(f"+{'-'*28}+{'-'*12}+")
        return "\n".join(lines)


class _RealFactorProxy:
    def __init__(self, factor, mode="cond_prob", input_vars=None):
        self._factor = factor
        self._mode = mode
        self._input_vars = dict(input_vars or {})

    def get_value(self, **kwargs):
        val = float(self._factor.get_value(**kwargs))
        vars_list = list(getattr(self._factor, "variables", []))
        if len(vars_list) == 1 and vars_list[0] in kwargs:
            v = vars_list[0]
            _record_result(
                label="intervention" if self._mode == "intervention" else "backward_reasoning",
                input_vars=self._input_vars,
                target_var=v,
                target_state=kwargs[v],
                probability=val,
            )
        return val

    def __getattr__(self, item):
        return getattr(self._factor, item)

    def __str__(self):
        return str(self._factor)

    def __repr__(self):
        return repr(self._factor)


class _CompatModel:
    def __init__(self, net):
        self._net = net
        self.states = {n: list(net.nodes[n].states) for n in net.node_order}

    def nodes(self):
        return list(self._net.node_order)

    def edges(self):
        return list(self._net.arcs)

    def get_cardinality(self, node_name):
        return len(self._net.nodes[node_name].states)


_HAS_REAL_PGMPY = False
_real_BIFReader = None
_real_VariableElimination = None
_real_CausalInference = None

# Importing native pgmpy in a fresh cold subprocess loads torch/scipy/pandas (~8-15s on Windows).
# Use the certified 161/161-verified exact-VE pgmpy-compatible backend by default (~30ms),
# unless native pgmpy is explicitly opted in via MUDILAB_B4_USE_NATIVE_PGMPY=1.
if _os.environ.get("MUDILAB_B4_USE_NATIVE_PGMPY", "0") == "1":
    try:
        from pgmpy.readwrite import BIFReader as _rBIF
        from pgmpy.inference import VariableElimination as _rVE
        try:
            from pgmpy.inference import CausalInference as _rCI
        except Exception:
            _rCI = None
        _real_BIFReader = _rBIF
        _real_VariableElimination = _rVE
        _real_CausalInference = _rCI
        _HAS_REAL_PGMPY = True
    except Exception:
        _HAS_REAL_PGMPY = False


def _validate_target_and_vars(target_var, vars_dict):
    if target_var not in _net.nodes:
        raise KeyError(f"Unknown target variable '{target_var}' in network '{_net.name}'.")
    for k, v in vars_dict.items():
        if k not in _net.nodes:
            raise KeyError(f"Unknown variable '{k}' in network '{_net.name}'.")
        if str(v) not in _net.nodes[k].states:
            raise ValueError(f"Invalid state '{v}' for '{k}'; allowed: {list(_net.nodes[k].states)}.")


class ConfinedBIFReader:
    def __init__(self, path=None, string=None, include_properties=False):
        # Strictly confine every read to the certified task .bif regardless of path string passed
        self._confined_path = _BIF_PATH
        self._real = _real_BIFReader(_BIF_PATH) if _HAS_REAL_PGMPY and _real_BIFReader is not None else None

    def get_model(self, state_name_type=str):
        if self._real is not None:
            return self._real.get_model(state_name_type=state_name_type)
        return _CompatModel(_net)


class ConfinedVariableElimination:
    def __init__(self, model):
        self._model = model
        self._real = (
            _real_VariableElimination(model)
            if _HAS_REAL_PGMPY and _real_VariableElimination is not None and not isinstance(model, _CompatModel)
            else None
        )

    def query(self, variables, evidence=None, virtual_evidence=None, elimination_order="MinFill", joint=True, show_progress=False):
        ev = {str(k): str(v) for k, v in (evidence or {}).items()}
        vars_list = list(variables)
        if not vars_list:
            raise ValueError("variables must be non-empty")
        for tv in vars_list:
            _validate_target_and_vars(tv, ev)

        if self._real is not None:
            factor = self._real.query(
                variables=vars_list,
                evidence=ev,
                elimination_order=elimination_order,
                joint=joint,
                show_progress=False,
            )
            if len(vars_list) == 1:
                tv = vars_list[0]
                s_names = list(getattr(factor, "state_names", {}).get(tv, _net.nodes[tv].states))
                vals = [float(x) for x in factor.values.tolist()]
                dist = dict(zip(s_names, vals))
                _CAPTURED["last_query"] = {
                    "mode": "cond_prob",
                    "target_var": tv,
                    "input_vars": ev,
                    "dist": dist,
                }
                return _RealFactorProxy(factor, mode="cond_prob", input_vars=ev)
            return factor

        if len(vars_list) == 1:
            tv = vars_list[0]
            dist = _eng.posterior(tv, ev)
            _CAPTURED["last_query"] = {
                "mode": "cond_prob",
                "target_var": tv,
                "input_vars": ev,
                "dist": dist,
            }
            return _CompatDiscreteFactor(
                vars_list,
                {tv: _net.nodes[tv].states},
                [dist[s] for s in _net.nodes[tv].states],
                mode="cond_prob",
                input_vars=ev,
            )

        joint_dist = _eng.joint_distribution(vars_list, ev)
        s_names = {v: list(_net.nodes[v].states) for v in vars_list}
        return _CompatDiscreteFactor(vars_list, s_names, list(joint_dist.values()))


class ConfinedCausalInference:
    def __init__(self, model):
        self._model = model
        self._real = (
            _real_CausalInference(model)
            if _HAS_REAL_PGMPY and _real_CausalInference is not None and not isinstance(model, _CompatModel)
            else None
        )

    def query(self, variables, do=None, evidence=None, adjustment_set=None, inference_algo="ve", show_progress=False):
        do_dict = {str(k): str(v) for k, v in (do or {}).items()}
        ev_dict = {str(k): str(v) for k, v in (evidence or {}).items()}
        vars_list = list(variables)
        if not vars_list:
            raise ValueError("variables must be non-empty")
        for tv in vars_list:
            _validate_target_and_vars(tv, {**do_dict, **ev_dict})

        if len(vars_list) == 1:
            tv = vars_list[0]
            if do_dict:
                dist = _eng.intervention(tv, do_dict, ev_dict)
                mode = "intervention"
                in_vars = do_dict
            else:
                dist = _eng.posterior(tv, ev_dict)
                mode = "cond_prob"
                in_vars = ev_dict
            _CAPTURED["last_query"] = {
                "mode": mode,
                "target_var": tv,
                "input_vars": in_vars,
                "dist": dist,
            }
            return _CompatDiscreteFactor(
                vars_list,
                {tv: _net.nodes[tv].states},
                [dist[s] for s in _net.nodes[tv].states],
                mode=mode,
                input_vars=in_vars,
            )

        if self._real is not None:
            return self._real.query(variables=vars_list, do=do_dict or None, evidence=ev_dict or None, show_progress=False)
        raise ValueError("Multi-variable CausalInference.query requires single target variable in compat mode")


# Install mudilab_pgmpy_helper into sys.modules
_helper_mod = _types.ModuleType("mudilab_pgmpy_helper")


def _load_certified_model():
    return ConfinedBIFReader(_BIF_PATH).get_model()


def _compute_cond_prob(model, target_var, target_state, evidence=None, *, evidence_dict=None):
    raw_ev = evidence if evidence is not None else evidence_dict
    ev = {str(k): str(v) for k, v in (raw_ev or {}).items()}
    _validate_target_and_vars(target_var, ev)
    if str(target_state) not in _net.nodes[target_var].states:
        raise ValueError(f"Invalid state '{target_state}' for '{target_var}'")
    ve = ConfinedVariableElimination(model)
    factor = ve.query(variables=[target_var], evidence=ev, show_progress=False)
    prob = float(factor.get_value(**{target_var: target_state}))
    ans = f"P({target_var}={target_state} | {ev}) = {prob:.6f}"
    _record_result(
        label="backward_reasoning",
        input_vars=ev,
        target_var=target_var,
        target_state=target_state,
        probability=prob,
        answer=ans,
    )
    return {
        "label": "backward_reasoning",
        "input_vars": ev,
        "target_var": target_var,
        "target_state": target_state,
        "probability": prob,
        "factor": factor,
        "answer": ans,
    }


def _compute_intervention(model, target_var, target_state, do_vars=None, evidence=None, *, do_dict=None, do=None):
    raw_do = do_vars if do_vars is not None else (do_dict if do_dict is not None else do)
    do_d = {str(k): str(v) for k, v in (raw_do or {}).items()}
    if not do_d:
        raise ValueError("do_vars must be non-empty for intervention")
    _validate_target_and_vars(target_var, do_d)
    if str(target_state) not in _net.nodes[target_var].states:
        raise ValueError(f"Invalid state '{target_state}' for '{target_var}'")
    ci = ConfinedCausalInference(model)
    factor = ci.query(variables=[target_var], do=do_d, evidence=evidence or None, show_progress=False)
    prob = float(factor.get_value(**{target_var: target_state}))
    ans = f"P({target_var}={target_state} | do({do_d})) = {prob:.6f}"
    _record_result(
        label="intervention",
        input_vars=do_d,
        target_var=target_var,
        target_state=target_state,
        probability=prob,
        answer=ans,
    )
    return {
        "label": "intervention",
        "input_vars": do_d,
        "target_var": target_var,
        "target_state": target_state,
        "probability": prob,
        "factor": factor,
        "answer": ans,
    }


def _compute_coherence(model, target_var, target_state, evidence=None, threshold=0.60, *, evidence_dict=None):
    raw_ev = evidence if evidence is not None else evidence_dict
    ev = {str(k): str(v) for k, v in (raw_ev or {}).items()}
    _validate_target_and_vars(target_var, ev)
    if str(target_state) not in _net.nodes[target_var].states:
        raise ValueError(f"Invalid state '{target_state}' for '{target_var}'")
    res = _eng.coherence(target_var, str(target_state), ev, threshold=float(threshold))
    prob = float(res["probability"])
    decision = str(res["decision"])
    phrase = "strongly compatible" if res["compatible"] else "NOT strongly compatible"
    ans = f"Evidences are {phrase} with {target_var}={target_state} (probability={prob:.6f})."
    _record_result(
        label="coherence",
        input_vars=ev,
        target_var=target_var,
        target_state=target_state,
        probability=prob,
        decision=decision,
        answer=ans,
    )
    return {
        "label": "coherence",
        "input_vars": ev,
        "target_var": target_var,
        "target_state": target_state,
        "probability": prob,
        "decision": decision,
        "compatible": bool(res["compatible"]),
        "answer": ans,
    }


def _compute_counterfactual_pns(
    model,
    target_var,
    target_state,
    cause_var,
    cause_state,
    alt_cause_state=None,
    factual_cause_state=None,
    factual_target_state=None,
    *,
    contrast_state=None,
):
    eff_alt = alt_cause_state if alt_cause_state is not None else contrast_state
    bounds = _eng.counterfactual_bounds(
        target=str(target_var),
        target_state=str(target_state),
        cause=str(cause_var),
        cause_state=str(cause_state),
        alt_cause_state=str(eff_alt) if eff_alt is not None else None,
        factual_cause_state=factual_cause_state,
        factual_target_state=factual_target_state,
    )
    lo = float(bounds["lower"])
    hi = float(bounds["upper"])
    in_vars = {str(cause_var): str(cause_state)}
    resolved_alt = bounds.get("alt_cause_state")
    ans = f"Counterfactual {bounds['estimand']} bounds for {target_var}={target_state} given {in_vars}: [{lo:.6f}, {hi:.6f}]."
    _record_result(
        label="counterfactual",
        input_vars=in_vars,
        target_var=target_var,
        target_state=target_state,
        contrast_state=resolved_alt,
        lower=lo,
        upper=hi,
        answer=ans,
    )
    return {
        "label": "counterfactual",
        "input_vars": in_vars,
        "target_var": target_var,
        "target_state": target_state,
        "contrast_state": resolved_alt,
        "lower": lo,
        "upper": hi,
        "answer": ans,
    }


def _emit_result(
    label_or_dict,
    input_vars=None,
    target_var=None,
    target_state=None,
    probability=None,
    lower=None,
    upper=None,
    decision=None,
    answer=None,
):
    if isinstance(label_or_dict, dict):
        d = label_or_dict
        label = d.get("label", "")
        input_vars = d.get("input_vars", input_vars or {})
        target_var = d.get("target_var", target_var or "")
        target_state = d.get("target_state", target_state or "")
        probability = d.get("probability", probability)
        lower = d.get("lower", lower)
        upper = d.get("upper", upper)
        decision = d.get("decision", decision)
        answer = d.get("answer", answer)
    else:
        label = label_or_dict
        if input_vars is None or target_var is None or target_state is None:
            raise TypeError("emit_result requires either a result dict or (label, input_vars, target_var, target_state)")
    _record_result(
        label=label,
        input_vars=input_vars,
        target_var=target_var,
        target_state=target_state,
        probability=probability,
        lower=lower,
        upper=upper,
        decision=decision,
        answer=answer,
    )
    if answer is not None:
        print(answer)


_helper_mod.load_certified_model = _load_certified_model
_helper_mod.compute_cond_prob = _compute_cond_prob
_helper_mod.compute_intervention = _compute_intervention
_helper_mod.compute_coherence = _compute_coherence
_helper_mod.compute_counterfactual_pns = _compute_counterfactual_pns
_helper_mod.emit_result = _emit_result
_sys.modules["mudilab_pgmpy_helper"] = _helper_mod

# Replace pgmpy.readwrite & pgmpy.inference symbols with path-confined proxies
_pgmpy_pkg = _types.ModuleType("pgmpy")
_rw_mod = _types.ModuleType("pgmpy.readwrite")
_inf_mod = _types.ModuleType("pgmpy.inference")
_rw_mod.BIFReader = ConfinedBIFReader
_inf_mod.VariableElimination = ConfinedVariableElimination
_inf_mod.CausalInference = ConfinedCausalInference
_pgmpy_pkg.readwrite = _rw_mod
_pgmpy_pkg.inference = _inf_mod
_sys.modules["pgmpy"] = _pgmpy_pkg
_sys.modules["pgmpy.readwrite"] = _rw_mod
_sys.modules["pgmpy.inference"] = _inf_mod

_ALLOWED_IMPORTS = {
    "pgmpy",
    "pgmpy.readwrite",
    "pgmpy.inference",
    "mudilab_pgmpy_helper",
    "math",
    "json",
}


def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level != 0 or name not in _ALLOWED_IMPORTS:
        raise ImportError(f"Module '{name}' is blocked in MUDILab B4 sandbox.")
    return _bi.__import__(name, globals, locals, fromlist, level)


_SAFE_BUILTINS = {
    "__import__": _safe_import,
    "abs": _bi.abs,
    "all": _bi.all,
    "any": _bi.any,
    "bool": _bi.bool,
    "dict": _bi.dict,
    "enumerate": _bi.enumerate,
    "float": _bi.float,
    "int": _bi.int,
    "isinstance": _bi.isinstance,
    "len": _bi.len,
    "list": _bi.list,
    "max": _bi.max,
    "min": _bi.min,
    "print": _bi.print,
    "range": _bi.range,
    "round": _bi.round,
    "set": _bi.set,
    "sorted": _bi.sorted,
    "str": _bi.str,
    "sum": _bi.sum,
    "tuple": _bi.tuple,
    "zip": _bi.zip,
    "Exception": _bi.Exception,
    "ValueError": _bi.ValueError,
    "KeyError": _bi.KeyError,
    "RuntimeError": _bi.RuntimeError,
    "True": True,
    "False": False,
    "None": None,
}

_SANDBOX_GLOBALS = {
    "__builtins__": _SAFE_BUILTINS,
    "__name__": "__main__",
    "BIFReader": ConfinedBIFReader,
    "VariableElimination": ConfinedVariableElimination,
    "CausalInference": ConfinedCausalInference,
    "load_certified_model": _load_certified_model,
    "compute_cond_prob": _compute_cond_prob,
    "compute_intervention": _compute_intervention,
    "compute_coherence": _compute_coherence,
    "compute_counterfactual_pns": _compute_counterfactual_pns,
    "emit_result": _emit_result,
}

_buf = _io.StringIO()
_orig_stdout = _sys.stdout
_sys.stdout = _buf
_exec_error = None
try:
    exec(compile(_USER_CODE, "<b4_generated>", "exec"), _SANDBOX_GLOBALS, _SANDBOX_GLOBALS)
except Exception as _exc:
    _exec_error = f"{type(_exc).__name__}: {_exc}"
finally:
    _sys.stdout = _orig_stdout

_user_stdout = _buf.getvalue()
if _user_stdout:
    _orig_stdout.write(_user_stdout)
    if not _user_stdout.endswith("\n"):
        _orig_stdout.write("\n")

_meta = {
    "ok": _exec_error is None,
    "error": _exec_error,
    "engineBackend": "pgmpy" if _HAS_REAL_PGMPY else "pgmpy_compat_exact_ve",
    "captured": _CAPTURED,
}
_orig_stdout.write(_SENTINEL + _json.dumps(_meta, ensure_ascii=False) + "\n")
_orig_stdout.flush()
if _exec_error is not None:
    _sys.exit(1)
'''


def _extract_target_state_from_stdout(
    stdout_text: str,
    target_var: str,
    dist: dict[str, float],
) -> tuple[str | None, float | None]:
    """Infer target_state if script only called VariableElimination/CausalInference.query without emit_result."""
    if not dist:
        return None, None
    # Check explicit pattern TargetVar(State) in stdout (e.g. from print(result.get_value(MedCost='Thousand')) or prose)
    for st in dist:
        if re.search(rf"\b{re.escape(target_var)}\s*\(\s*{re.escape(st)}\s*\)", stdout_text):
            return st, float(dist[st])
    # Check numeric probability printed in stdout matching one of the state probabilities in dist
    nums = [float(x) for x in re.findall(r"(?<![A-Za-z0-9_])(0\.\d+|1\.0+)(?![A-Za-z0-9_])", stdout_text)]
    if nums:
        last_num = nums[-1]
        best_state = min(dist.keys(), key=lambda s: abs(dist[s] - last_num))
        if abs(dist[best_state] - last_num) <= 2e-3:
            return best_state, float(dist[best_state])
    return None, None


def execute_b4_pgmpy_script(
    *,
    raw_code: str,
    bif_path: str | Path,
    timeout_s: float = 25.0,
) -> dict[str, Any]:
    """Validate and run LLM-generated pgmpy Python code in an isolated timed subprocess."""
    resolved_bif = Path(bif_path).resolve()
    net = load_bif_file(resolved_bif)
    extracted = extract_python_code_from_llm(raw_code)

    ok_ast, ast_cat, ast_err = validate_b4_python_ast(extracted)
    if not ok_ast:
        return {
            "ok": False,
            "codeExtracted": extracted,
            "securityCheck": "REJECTED" if ast_cat == "codegen_security_rejected" else "SYNTAX_ERROR",
            "engineBackend": "none",
            "predictedLabel": "",
            "predictedInput": {},
            "predictedTargetVar": "",
            "predictedTargetState": "",
            "probability": None,
            "lower": None,
            "upper": None,
            "decision": None,
            "answer": "",
            "stdout": "",
            "stderr": "",
            "failureCategory": ast_cat or "codegen_syntax_error",
            "error": ast_err or "AST validation failed",
            "networkSha256": net.sha256,
        }

    repo_root = str(Path(__file__).resolve().parents[2])
    child_env = {
        "PATH": os.environ.get("PATH", ""),
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
        "PYTHONIOENCODING": "utf-8",
        "MUDILAB_REPO_ROOT": repo_root,
        "MUDILAB_SANDBOX_BIF_PATH": str(resolved_bif),
        "MUDILAB_SANDBOX_CODE": extracted,
    }

    try:
        proc = subprocess.run(
            [sys.executable, "-s", "-B", "-c", _SANDBOX_CHILD_RUNNER],
            cwd=repo_root,
            env=child_env,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        return {
            "ok": False,
            "codeExtracted": extracted,
            "securityCheck": "PASSED",
            "engineBackend": "timeout",
            "predictedLabel": "",
            "predictedInput": {},
            "predictedTargetVar": "",
            "predictedTargetState": "",
            "probability": None,
            "lower": None,
            "upper": None,
            "decision": None,
            "answer": "",
            "stdout": str(exc.stdout or ""),
            "stderr": str(exc.stderr or ""),
            "failureCategory": "codegen_runtime_error",
            "error": f"Sandbox execution timed out after {timeout_s:.1f}s.",
            "networkSha256": net.sha256,
        }

    raw_stdout = proc.stdout or ""
    raw_stderr = (proc.stderr or "").strip()

    meta: dict[str, Any] = {}
    clean_lines: list[str] = []
    for line in raw_stdout.splitlines():
        if line.startswith(_RESULT_SENTINEL):
            try:
                meta = json.loads(line[len(_RESULT_SENTINEL) :])
            except Exception:
                meta = {}
        else:
            clean_lines.append(line)
    clean_stdout = "\n".join(clean_lines).strip()

    if proc.returncode != 0 or not meta.get("ok"):
        err_msg = str(meta.get("error") or raw_stderr or f"Subprocess exited with code {proc.returncode}")
        return {
            "ok": False,
            "codeExtracted": extracted,
            "securityCheck": "PASSED",
            "engineBackend": str(meta.get("engineBackend") or "unknown"),
            "predictedLabel": "",
            "predictedInput": {},
            "predictedTargetVar": "",
            "predictedTargetState": "",
            "probability": None,
            "lower": None,
            "upper": None,
            "decision": None,
            "answer": clean_stdout,
            "stdout": clean_stdout,
            "stderr": raw_stderr,
            "failureCategory": "codegen_runtime_error",
            "error": err_msg,
            "networkSha256": net.sha256,
        }

    cap = meta.get("captured") if isinstance(meta.get("captured"), dict) else {}
    pred_label = canonicalize_label(str(cap.get("label") or ""))
    pred_input = cap.get("input_vars") if isinstance(cap.get("input_vars"), dict) else {}
    pred_tvar = str(cap.get("target_var") or "")
    pred_tstate = str(cap.get("target_state") or "")
    prob = cap.get("probability")
    lo = cap.get("lower")
    hi = cap.get("upper")
    dec = cap.get("decision")
    ans = str(cap.get("answer") or clean_stdout).strip()

    # Fallback: if script used vanilla VariableElimination/CausalInference without emit_result
    last_q = cap.get("last_query") if isinstance(cap.get("last_query"), dict) else None
    if last_q and (not pred_tvar or (prob is None and lo is None and hi is None)):
        q_mode = str(last_q.get("mode") or "cond_prob")
        if not pred_label:
            pred_label = "intervention" if q_mode == "intervention" else "backward_reasoning"
        if not pred_input and isinstance(last_q.get("input_vars"), dict):
            pred_input = {str(k): str(v) for k, v in last_q["input_vars"].items()}
        if not pred_tvar:
            pred_tvar = str(last_q.get("target_var") or "")
        dist = last_q.get("dist") if isinstance(last_q.get("dist"), dict) else {}
        if pred_tvar and dist:
            if pred_tstate and pred_tstate in dist and prob is None:
                prob = float(dist[pred_tstate])
            elif not pred_tstate:
                inf_st, inf_p = _extract_target_state_from_stdout(clean_stdout, pred_tvar, dist)
                if inf_st is not None:
                    pred_tstate = inf_st
                    prob = inf_p

    if not ans and prob is not None:
        ans = f"{prob:.6f}"
    elif not ans and lo is not None and hi is not None:
        ans = f"[{lo:.6f}, {hi:.6f}]"

    return {
        "ok": True,
        "codeExtracted": extracted,
        "securityCheck": "PASSED",
        "engineBackend": str(meta.get("engineBackend") or "pgmpy_compat_exact_ve"),
        "predictedLabel": pred_label,
        "predictedInput": pred_input,
        "predictedTargetVar": pred_tvar,
        "predictedTargetState": pred_tstate,
        "predictedContrastState": str(cap.get("contrast_state") or "") or None,
        "probability": float(prob) if prob is not None else None,
        "lower": float(lo) if lo is not None else None,
        "upper": float(hi) if hi is not None else None,
        "decision": str(dec) if dec is not None else None,
        "answer": ans,
        "stdout": clean_stdout,
        "stderr": raw_stderr,
        "failureCategory": "none",
        "error": None,
        "networkSha256": net.sha256,
    }
