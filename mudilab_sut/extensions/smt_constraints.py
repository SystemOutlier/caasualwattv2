"""Symbolic SMT / Constraint Satisfaction & Optimization solver (pure-stdlib exact + optional Z3).

Supports quantifier-free linear arithmetic over integers (QF_LIA), booleans (Bool),
and continuous reals (QF_LRA) with disjunctive boolean connectives (`and`, `or`, `xor`,
`not`, `implies`, `all_different`, `ite`), feasibility checking (`check_sat`), model synthesis
(`find_model`), assignment verification (`verify_assignment`), and Constraint Optimization
(`optimize`: minimize / maximize linear objectives).

Zero required external dependencies:
- When `z3-solver` is installed and `backend="auto"|"z3"`, solves via Z3 C++ bindings.
- Otherwise (default in minimal containers), uses `solve_constraints_stdlib`:
  * Exact bounds-propagating branch-and-bound / MRV backtracking for QF_LIA + Bool.
  * Exact 2-phase Simplex over disjunctive DPLL branches for QF_LRA (continuous reals).
- Every candidate solution is independently checked by `verify_model_against_constraints`
  so zero unverified solver outputs can ever pass silently.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import json
import math
import re
from typing import Any

from mudilab_sut.fixed_core.normalizer import strip_thinking_blocks

try:
    import z3  # type: ignore
    HAS_Z3 = True
except Exception:
    z3 = None
    HAS_Z3 = False

SMT_ORACLE_VERSION = "ncas-smt-oracle/1.0.0"
_EPS = 1e-7


@dataclass
class SMTVariable:
    name: str
    var_type: str  # "int" | "bool" | "real"
    min_val: float | None = None
    max_val: float | None = None
    unit: str = ""
    description: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "type": self.var_type,
            "min": self.min_val,
            "max": self.max_val,
            "unit": self.unit,
            "description": self.description,
        }


@dataclass
class ConstraintProblem:
    problem_id: str
    title: str
    domain: str
    query_type: str  # "check_sat" | "find_model" | "optimize" | "verify_assignment"
    variables: dict[str, SMTVariable]
    constraints: list[dict[str, Any]]
    objective: dict[str, Any] | None = None
    candidate_assignment: dict[str, Any] | None = None
    variant: str = "base"

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "ConstraintProblem":
        vars_raw = raw.get("variables") or {}
        var_objs: dict[str, SMTVariable] = {}
        if isinstance(vars_raw, list):
            for v in vars_raw:
                name = str(v["name"])
                vtype = str(v.get("type") or v.get("var_type") or "int").lower()
                var_objs[name] = SMTVariable(
                    name=name,
                    var_type=vtype,
                    min_val=None if v.get("min") is None else float(v["min"]),
                    max_val=None if v.get("max") is None else float(v["max"]),
                    unit=str(v.get("unit") or ""),
                    description=str(v.get("description") or ""),
                )
        else:
            for name, v in vars_raw.items():
                vtype = str(v.get("type") or v.get("var_type") or "int").lower()
                var_objs[str(name)] = SMTVariable(
                    name=str(name),
                    var_type=vtype,
                    min_val=None if v.get("min") is None else float(v["min"]),
                    max_val=None if v.get("max") is None else float(v["max"]),
                    unit=str(v.get("unit") or ""),
                    description=str(v.get("description") or ""),
                )
        return cls(
            problem_id=str(raw.get("problem_id") or raw.get("id") or "smt_problem"),
            title=str(raw.get("title") or raw.get("problem_id") or "SMT Problem"),
            domain=str(raw.get("domain") or "symbolic"),
            query_type=str(raw.get("query_type") or "check_sat"),
            variables=var_objs,
            constraints=list(raw.get("constraints") or []),
            objective=raw.get("objective"),
            candidate_assignment=raw.get("candidate_assignment"),
            variant=str(raw.get("variant") or "base"),
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "problem_id": self.problem_id,
            "title": self.title,
            "domain": self.domain,
            "variant": self.variant,
            "query_type": self.query_type,
            "variables": [v.to_dict() for v in self.variables.values()],
            "constraints": self.constraints,
            "objective": self.objective,
            "candidate_assignment": self.candidate_assignment,
        }

    def canonical_sha256(self) -> str:
        payload = json.dumps(self.to_dict(), sort_keys=True, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(payload).hexdigest()

    def describe_compact(self) -> str:
        lines = [
            f"Symbolic Constraint System: {self.title} (id={self.problem_id}, variant={self.variant})",
            f"Query Type: {self.query_type}",
            "Variables & Domains:",
        ]
        for v in self.variables.values():
            if v.var_type == "bool":
                dom = "bool in {false, true}"
            else:
                lo = "-inf" if v.min_val is None else f"{v.min_val:g}"
                hi = "+inf" if v.max_val is None else f"{v.max_val:g}"
                dom = f"{v.var_type} in [{lo}, {hi}]"
            unit_txt = f" [{v.unit}]" if v.unit else ""
            desc_txt = f" — {v.description}" if v.description else ""
            lines.append(f"  - {v.name}{unit_txt}: {dom}{desc_txt}")
        lines.append("Constraints:")
        for idx, c in enumerate(self.constraints, start=1):
            lines.append(f"  C{idx}: {format_constraint_human(c)}")
        if self.objective:
            lines.append(
                f"Objective: {self.objective.get('sense', 'minimize')} {format_expr_human(self.objective.get('expr'))}"
            )
        if self.candidate_assignment:
            lines.append(f"Candidate Assignment: {json.dumps(self.candidate_assignment, sort_keys=True)}")
        return "\n".join(lines)

    def to_smtlib2(self) -> str:
        has_real = any(v.var_type == "real" for v in self.variables.values())
        has_int = any(v.var_type == "int" for v in self.variables.values())
        logic = "QF_LIRA" if (has_real and has_int) else ("QF_LRA" if has_real else "QF_LIA")
        out = [f"(set-logic {logic})"]
        for v in self.variables.values():
            sort = "Bool" if v.var_type == "bool" else ("Real" if v.var_type == "real" else "Int")
            out.append(f"(declare-const {v.name} {sort})")
            if v.var_type != "bool":
                if v.min_val is not None:
                    out.append(f"(assert (>= {v.name} {_smt_num(v.min_val, v.var_type)}))")
                if v.max_val is not None:
                    out.append(f"(assert (<= {v.name} {_smt_num(v.max_val, v.var_type)}))")
        for c in self.constraints:
            out.append(f"(assert {_constraint_to_smtlib(c, self.variables)})")
        if self.objective:
            sense = str(self.objective.get("sense") or "minimize").lower()
            out.append(f"({sense} {_expr_to_smtlib(self.objective.get('expr'), self.variables)})")
        out.append("(check-sat)")
        return "\n".join(out)


def _smt_num(val: float, vtype: str = "int") -> str:
    if vtype == "int" and abs(val - round(val)) < 1e-9:
        iv = int(round(val))
        return f"(- {abs(iv)})" if iv < 0 else str(iv)
    fv = float(val)
    if fv < 0:
        return f"(- {abs(fv):g})"
    return f"{fv:g}"


def _expr_to_smtlib(expr: Any, variables: dict[str, SMTVariable]) -> str:
    if isinstance(expr, bool):
        return "true" if expr else "false"
    if isinstance(expr, (int, float)):
        return _smt_num(float(expr), "real" if isinstance(expr, float) and not float(expr).is_integer() else "int")
    if isinstance(expr, str):
        return expr
    if isinstance(expr, dict):
        if "var" in expr:
            return str(expr["var"])
        if "const" in expr and "linear" not in expr and "op" not in expr:
            return _smt_num(float(expr["const"]))
        if "linear" in expr:
            terms: list[str] = []
            for vname, coef in (expr.get("linear") or {}).items():
                c = float(coef)
                if abs(c) < 1e-12:
                    continue
                if abs(c - 1.0) < 1e-12:
                    terms.append(str(vname))
                else:
                    terms.append(f"(* {_smt_num(c)} {vname})")
            c0 = float(expr.get("const", 0.0))
            if abs(c0) >= 1e-12 or not terms:
                terms.append(_smt_num(c0))
            return terms[0] if len(terms) == 1 else f"(+ {' '.join(terms)})"
        op = str(expr.get("op") or "")
        args = expr.get("args") or []
        if op == "ite":
            return f"(ite {_constraint_to_smtlib(args[0], variables)} {_expr_to_smtlib(args[1], variables)} {_expr_to_smtlib(args[2], variables)})"
        if op in ("+", "-", "*"):
            rendered = " ".join(_expr_to_smtlib(a, variables) for a in args)
            return f"({op} {rendered})"
    raise ValueError(f"Unsupported expression in SMT-LIB export: {expr!r}")


def _constraint_to_smtlib(c: Any, variables: dict[str, SMTVariable]) -> str:
    if isinstance(c, bool):
        return "true" if c else "false"
    if isinstance(c, str):
        return c
    op = str(c.get("op") or "").lower()
    if op in ("<=", "<", ">=", ">", "==", "!="):
        lhs = _expr_to_smtlib(c["lhs"], variables)
        rhs = _expr_to_smtlib(c["rhs"], variables)
        if op == "==":
            return f"(= {lhs} {rhs})"
        if op == "!=":
            return f"(distinct {lhs} {rhs})"
        return f"({op} {lhs} {rhs})"
    if op in ("and", "or", "xor"):
        parts = " ".join(_constraint_to_smtlib(a, variables) for a in (c.get("args") or []))
        return f"({op} {parts})"
    if op == "not":
        return f"(not {_constraint_to_smtlib(c['arg'], variables)})"
    if op == "implies":
        return f"(=> {_constraint_to_smtlib(c['if'], variables)} {_constraint_to_smtlib(c['then'], variables)})"
    if op == "all_different":
        vs = " ".join(str(v) for v in (c.get("vars") or []))
        return f"(distinct {vs})"
    raise ValueError(f"Unsupported constraint in SMT-LIB export: {c!r}")


def format_expr_human(expr: Any) -> str:
    if isinstance(expr, bool):
        return "true" if expr else "false"
    if isinstance(expr, (int, float)):
        return f"{expr:g}"
    if isinstance(expr, str):
        return expr
    if isinstance(expr, dict):
        if "var" in expr:
            return str(expr["var"])
        if "const" in expr and "linear" not in expr and "op" not in expr:
            return f"{float(expr['const']):g}"
        if "linear" in expr:
            parts: list[str] = []
            for vname, coef in (expr.get("linear") or {}).items():
                c = float(coef)
                if abs(c) < 1e-12:
                    continue
                if abs(c - 1.0) < 1e-12:
                    parts.append(str(vname))
                elif abs(c + 1.0) < 1e-12:
                    parts.append(f"-{vname}")
                else:
                    parts.append(f"{c:g}*{vname}")
            c0 = float(expr.get("const", 0.0))
            if abs(c0) >= 1e-12 or not parts:
                parts.append(f"{c0:g}")
            return " + ".join(parts).replace("+ -", "- ")
        op = str(expr.get("op") or "")
        args = expr.get("args") or []
        if op == "ite":
            return f"(IF {format_constraint_human(args[0])} THEN {format_expr_human(args[1])} ELSE {format_expr_human(args[2])})"
        if op in ("+", "-", "*"):
            return "(" + f" {op} ".join(format_expr_human(a) for a in args) + ")"
    return str(expr)


def format_constraint_human(c: Any) -> str:
    if isinstance(c, bool):
        return "true" if c else "false"
    if isinstance(c, str):
        return f"{c} == true"
    op = str(c.get("op") or "").lower()
    if op in ("<=", "<", ">=", ">", "==", "!="):
        return f"{format_expr_human(c['lhs'])} {op} {format_expr_human(c['rhs'])}"
    if op in ("and", "or", "xor"):
        joiner = f" {op.upper()} "
        return "(" + joiner.join(format_constraint_human(a) for a in (c.get("args") or [])) + ")"
    if op == "not":
        return f"NOT ({format_constraint_human(c['arg'])})"
    if op == "implies":
        return f"({format_constraint_human(c['if'])}) => ({format_constraint_human(c['then'])})"
    if op == "all_different":
        return f"ALL_DIFFERENT({', '.join(str(v) for v in (c.get('vars') or []))})"
    return str(c)


# ---------------------------------------------------------------------------
# Concrete evaluation & Formal Post-Solver Verifier
# ---------------------------------------------------------------------------

def eval_expr(expr: Any, assignment: dict[str, Any]) -> float:
    if isinstance(expr, bool):
        return 1.0 if expr else 0.0
    if isinstance(expr, (int, float)):
        return float(expr)
    if isinstance(expr, str):
        val = assignment[expr]
        return 1.0 if isinstance(val, bool) and val else (0.0 if isinstance(val, bool) else float(val))
    if isinstance(expr, dict):
        if "var" in expr:
            val = assignment[str(expr["var"])]
            return 1.0 if isinstance(val, bool) and val else (0.0 if isinstance(val, bool) else float(val))
        if "const" in expr and "linear" not in expr and "op" not in expr:
            return float(expr["const"])
        if "linear" in expr:
            tot = float(expr.get("const", 0.0))
            for vname, coef in (expr.get("linear") or {}).items():
                val = assignment[str(vname)]
                num = 1.0 if isinstance(val, bool) and val else (0.0 if isinstance(val, bool) else float(val))
                tot += float(coef) * num
            return tot
        op = str(expr.get("op") or "")
        args = expr.get("args") or []
        if op == "+":
            return sum(eval_expr(a, assignment) for a in args)
        if op == "-":
            if len(args) == 1:
                return -eval_expr(args[0], assignment)
            res = eval_expr(args[0], assignment)
            for a in args[1:]:
                res -= eval_expr(a, assignment)
            return res
        if op == "*":
            prod = 1.0
            for a in args:
                prod *= eval_expr(a, assignment)
            return prod
        if op == "ite":
            return eval_expr(args[1], assignment) if eval_constraint(args[0], assignment) else eval_expr(args[2], assignment)
    raise ValueError(f"Unsupported expression: {expr!r}")


def eval_constraint(c: Any, assignment: dict[str, Any]) -> bool:
    if isinstance(c, bool):
        return c
    if isinstance(c, str):
        return bool(assignment[c])
    op = str(c.get("op") or "").lower()
    if op == "<=":
        return eval_expr(c["lhs"], assignment) <= eval_expr(c["rhs"], assignment) + _EPS
    if op == "<":
        return eval_expr(c["lhs"], assignment) < eval_expr(c["rhs"], assignment) - _EPS
    if op == ">=":
        return eval_expr(c["lhs"], assignment) >= eval_expr(c["rhs"], assignment) - _EPS
    if op == ">":
        return eval_expr(c["lhs"], assignment) > eval_expr(c["rhs"], assignment) + _EPS
    if op == "==":
        return abs(eval_expr(c["lhs"], assignment) - eval_expr(c["rhs"], assignment)) <= _EPS
    if op == "!=":
        return abs(eval_expr(c["lhs"], assignment) - eval_expr(c["rhs"], assignment)) > _EPS
    if op == "and":
        return all(eval_constraint(a, assignment) for a in (c.get("args") or []))
    if op == "or":
        return any(eval_constraint(a, assignment) for a in (c.get("args") or []))
    if op == "xor":
        trues = sum(1 for a in (c.get("args") or []) if eval_constraint(a, assignment))
        return (trues % 2) == 1
    if op == "not":
        return not eval_constraint(c["arg"], assignment)
    if op == "implies":
        return (not eval_constraint(c["if"], assignment)) or eval_constraint(c["then"], assignment)
    if op == "all_different":
        vals = [eval_expr(v, assignment) for v in (c.get("vars") or [])]
        for i in range(len(vals)):
            for j in range(i + 1, len(vals)):
                if abs(vals[i] - vals[j]) <= _EPS:
                    return False
        return True
    raise ValueError(f"Unsupported constraint: {c!r}")


def verify_model_against_constraints(
    problem: ConstraintProblem,
    assignment: dict[str, Any] | None,
) -> dict[str, Any]:
    """Independent formal verifier checking variable domains + all constraints."""
    if not isinstance(assignment, dict):
        return {"valid": False, "violated_constraints": ["missing_model"], "domain_errors": ["missing_model"]}
    domain_errors: list[str] = []
    normalized: dict[str, Any] = {}
    for name, var in problem.variables.items():
        if name not in assignment:
            domain_errors.append(f"Missing variable '{name}'")
            continue
        raw_v = assignment[name]
        if var.var_type == "bool":
            if isinstance(raw_v, bool):
                normalized[name] = raw_v
            elif isinstance(raw_v, (int, float)) and raw_v in (0, 1):
                normalized[name] = bool(raw_v)
            elif isinstance(raw_v, str) and raw_v.strip().lower() in ("true", "false"):
                normalized[name] = raw_v.strip().lower() == "true"
            else:
                domain_errors.append(f"Variable '{name}' expected bool, got {raw_v!r}")
        elif var.var_type == "int":
            try:
                fv = float(raw_v)
            except Exception:
                domain_errors.append(f"Variable '{name}' expected int, got {raw_v!r}")
                continue
            if abs(fv - round(fv)) > 1e-6:
                domain_errors.append(f"Variable '{name}' must be integer, got {fv}")
                continue
            iv = int(round(fv))
            if var.min_val is not None and iv < var.min_val - 1e-6:
                domain_errors.append(f"'{name}'={iv} < min {var.min_val}")
            if var.max_val is not None and iv > var.max_val + 1e-6:
                domain_errors.append(f"'{name}'={iv} > max {var.max_val}")
            normalized[name] = iv
        else:
            try:
                fv = float(raw_v)
            except Exception:
                domain_errors.append(f"Variable '{name}' expected real, got {raw_v!r}")
                continue
            if not math.isfinite(fv):
                domain_errors.append(f"Variable '{name}' is non-finite")
                continue
            if var.min_val is not None and fv < var.min_val - 1e-6:
                domain_errors.append(f"'{name}'={fv} < min {var.min_val}")
            if var.max_val is not None and fv > var.max_val + 1e-6:
                domain_errors.append(f"'{name}'={fv} > max {var.max_val}")
            normalized[name] = fv

    if domain_errors:
        return {"valid": False, "violated_constraints": [], "domain_errors": domain_errors}

    violated: list[str] = []
    for idx, c in enumerate(problem.constraints, start=1):
        if not eval_constraint(c, normalized):
            violated.append(f"C{idx}: {format_constraint_human(c)}")
    return {
        "valid": len(violated) == 0,
        "violated_constraints": violated,
        "domain_errors": [],
        "normalized_model": normalized,
    }


# ---------------------------------------------------------------------------
# Pure-Stdlib Exact QF_LIA/Bool Branch-and-Bound + QF_LRA Simplex Solver
# ---------------------------------------------------------------------------

def _expr_bounds(expr: Any, domains: dict[str, tuple[float, float]]) -> tuple[float, float]:
    if isinstance(expr, bool):
        v = 1.0 if expr else 0.0
        return (v, v)
    if isinstance(expr, (int, float)):
        return (float(expr), float(expr))
    if isinstance(expr, str):
        return domains[expr]
    if isinstance(expr, dict):
        if "var" in expr:
            return domains[str(expr["var"])]
        if "const" in expr and "linear" not in expr and "op" not in expr:
            c = float(expr["const"])
            return (c, c)
        if "linear" in expr:
            lo = float(expr.get("const", 0.0))
            hi = lo
            for vname, coef in (expr.get("linear") or {}).items():
                c = float(coef)
                vlo, vhi = domains[str(vname)]
                if c >= 0:
                    lo += c * vlo
                    hi += c * vhi
                else:
                    lo += c * vhi
                    hi += c * vlo
            return (lo, hi)
        op = str(expr.get("op") or "")
        args = expr.get("args") or []
        if op == "+":
            bnds = [_expr_bounds(a, domains) for a in args]
            return (sum(b[0] for b in bnds), sum(b[1] for b in bnds))
        if op == "-":
            if len(args) == 1:
                a, b = _expr_bounds(args[0], domains)
                return (-b, -a)
            lo, hi = _expr_bounds(args[0], domains)
            for a in args[1:]:
                alo, ahi = _expr_bounds(a, domains)
                lo -= ahi
                hi -= alo
            return (lo, hi)
        if op == "*":
            lo, hi = _expr_bounds(args[0], domains)
            for a in args[1:]:
                alo, ahi = _expr_bounds(a, domains)
                cand = [lo * alo, lo * ahi, hi * alo, hi * ahi]
                lo, hi = min(cand), max(cand)
            return (lo, hi)
        if op == "ite":
            l1, h1 = _expr_bounds(args[1], domains)
            l2, h2 = _expr_bounds(args[2], domains)
            return (min(l1, l2), max(h1, h2))
    return (-1e12, 1e12)


def _constraint_feasibility_status(c: Any, domains: dict[str, tuple[float, float]]) -> str:
    """Three-valued interval evaluation: 'TRUE' | 'FALSE' | 'UNKNOWN'."""
    if isinstance(c, bool):
        return "TRUE" if c else "FALSE"
    if isinstance(c, str):
        lo, hi = domains[c]
        if lo > 0.5:
            return "TRUE"
        if hi < 0.5:
            return "FALSE"
        return "UNKNOWN"
    op = str(c.get("op") or "").lower()
    if op in ("<=", "<", ">=", ">", "==", "!="):
        l_lo, l_hi = _expr_bounds(c["lhs"], domains)
        r_lo, r_hi = _expr_bounds(c["rhs"], domains)
        d_lo = l_lo - r_hi
        d_hi = l_hi - r_lo
        if op == "<=":
            if d_hi <= _EPS:
                return "TRUE"
            if d_lo > _EPS:
                return "FALSE"
            return "UNKNOWN"
        if op == "<":
            if d_hi < -_EPS:
                return "TRUE"
            if d_lo >= -_EPS:
                return "FALSE"
            return "UNKNOWN"
        if op == ">=":
            if d_lo >= -_EPS:
                return "TRUE"
            if d_hi < -_EPS:
                return "FALSE"
            return "UNKNOWN"
        if op == ">":
            if d_lo > _EPS:
                return "TRUE"
            if d_hi <= _EPS:
                return "FALSE"
            return "UNKNOWN"
        if op == "==":
            if abs(d_lo) <= _EPS and abs(d_hi) <= _EPS:
                return "TRUE"
            if d_lo > _EPS or d_hi < -_EPS:
                return "FALSE"
            return "UNKNOWN"
        if op == "!=":
            if d_lo > _EPS or d_hi < -_EPS:
                return "TRUE"
            if abs(d_lo) <= _EPS and abs(d_hi) <= _EPS:
                return "FALSE"
            return "UNKNOWN"
    if op == "and":
        statuses = [_constraint_feasibility_status(a, domains) for a in (c.get("args") or [])]
        if "FALSE" in statuses:
            return "FALSE"
        if all(s == "TRUE" for s in statuses):
            return "TRUE"
        return "UNKNOWN"
    if op == "or":
        statuses = [_constraint_feasibility_status(a, domains) for a in (c.get("args") or [])]
        if "TRUE" in statuses:
            return "TRUE"
        if all(s == "FALSE" for s in statuses):
            return "FALSE"
        return "UNKNOWN"
    if op == "not":
        s = _constraint_feasibility_status(c["arg"], domains)
        return "FALSE" if s == "TRUE" else ("TRUE" if s == "FALSE" else "UNKNOWN")
    if op == "implies":
        s_if = _constraint_feasibility_status(c["if"], domains)
        s_th = _constraint_feasibility_status(c["then"], domains)
        if s_if == "FALSE" or s_th == "TRUE":
            return "TRUE"
        if s_if == "TRUE" and s_th == "FALSE":
            return "FALSE"
        return "UNKNOWN"
    if op == "xor":
        statuses = [_constraint_feasibility_status(a, domains) for a in (c.get("args") or [])]
        if all(s in ("TRUE", "FALSE") for s in statuses):
            return "TRUE" if (sum(1 for s in statuses if s == "TRUE") % 2 == 1) else "FALSE"
        return "UNKNOWN"
    if op == "all_different":
        fixed_vals: list[float] = []
        all_fixed = True
        for v in (c.get("vars") or []):
            vlo, vhi = domains[str(v)]
            if abs(vlo - vhi) <= _EPS:
                for fv in fixed_vals:
                    if abs(fv - vlo) <= _EPS:
                        return "FALSE"
                fixed_vals.append(vlo)
            else:
                all_fixed = False
        return "TRUE" if all_fixed else "UNKNOWN"
    return "UNKNOWN"


def _propagate_linear_bounds(
    constraints: list[Any],
    domains: dict[str, tuple[float, float]],
    var_types: dict[str, str],
) -> bool:
    """Bounds propagation for atomic linear inequalities; returns False if contradiction detected."""
    def _flatten_conjunction(cs: list[Any]) -> list[Any]:
        flat: list[Any] = []
        for item in cs:
            if isinstance(item, dict) and str(item.get("op") or "").lower() == "and":
                flat.extend(_flatten_conjunction(item.get("args") or []))
            else:
                flat.append(item)
        return flat

    atoms = _flatten_conjunction(constraints)

    def _to_linear(expr: Any) -> tuple[dict[str, float], float] | None:
        if isinstance(expr, bool):
            return ({}, 1.0 if expr else 0.0)
        if isinstance(expr, (int, float)):
            return ({}, float(expr))
        if isinstance(expr, str):
            return ({expr: 1.0}, 0.0)
        if isinstance(expr, dict):
            if "var" in expr:
                return ({str(expr["var"]): 1.0}, 0.0)
            if "const" in expr and "linear" not in expr and "op" not in expr:
                return ({}, float(expr["const"]))
            if "linear" in expr:
                return ({str(k): float(v) for k, v in (expr.get("linear") or {}).items()}, float(expr.get("const", 0.0)))
            op = str(expr.get("op") or "")
            args = expr.get("args") or []
            if op == "+":
                coeffs: dict[str, float] = {}
                c0 = 0.0
                for a in args:
                    sub = _to_linear(a)
                    if sub is None:
                        return None
                    for k, v in sub[0].items():
                        coeffs[k] = coeffs.get(k, 0.0) + v
                    c0 += sub[1]
                return (coeffs, c0)
            if op == "-":
                if len(args) == 1:
                    sub = _to_linear(args[0])
                    if sub is None:
                        return None
                    return ({k: -v for k, v in sub[0].items()}, -sub[1])
                sub0 = _to_linear(args[0])
                if sub0 is None:
                    return None
                coeffs = dict(sub0[0])
                c0 = sub0[1]
                for a in args[1:]:
                    sub = _to_linear(a)
                    if sub is None:
                        return None
                    for k, v in sub[0].items():
                        coeffs[k] = coeffs.get(k, 0.0) - v
                    c0 -= sub[1]
                return (coeffs, c0)
            if op == "*" and len(args) == 2:
                s0, s1 = _to_linear(args[0]), _to_linear(args[1])
                if s0 and not s0[0] and s1:
                    k = s0[1]
                    return ({vn: cv * k for vn, cv in s1[0].items()}, s1[1] * k)
                if s1 and not s1[0] and s0:
                    k = s1[1]
                    return ({vn: cv * k for vn, cv in s0[0].items()}, s0[1] * k)
        return None

    lin_ineqs: list[tuple[dict[str, float], float]] = []  # sum(a_i x_i) <= rhs
    for atom in atoms:
        if not isinstance(atom, dict):
            continue
        op = str(atom.get("op") or "").lower()
        if op not in ("<=", "<", ">=", ">", "=="):
            continue
        l_lin = _to_linear(atom["lhs"])
        r_lin = _to_linear(atom["rhs"])
        if l_lin is None or r_lin is None:
            continue
        coeffs = dict(l_lin[0])
        for k, v in r_lin[0].items():
            coeffs[k] = coeffs.get(k, 0.0) - v
        rhs = r_lin[1] - l_lin[1]  # coeffs * x <= rhs  (or == / >= / < / >)
        coeffs = {k: v for k, v in coeffs.items() if abs(v) > 1e-12}
        all_int = all(var_types.get(k) in ("int", "bool") and abs(v - round(v)) < 1e-9 for k, v in coeffs.items())
        if op == "<=":
            lin_ineqs.append((coeffs, rhs))
        elif op == "<":
            if all_int and abs(rhs - round(rhs)) < 1e-9:
                lin_ineqs.append((coeffs, rhs - 1.0))
            else:
                lin_ineqs.append((coeffs, rhs - 1e-6))
        elif op == ">=":
            lin_ineqs.append(({k: -v for k, v in coeffs.items()}, -rhs))
        elif op == ">":
            inv = {k: -v for k, v in coeffs.items()}
            if all_int and abs(rhs - round(rhs)) < 1e-9:
                lin_ineqs.append((inv, -rhs - 1.0))
            else:
                lin_ineqs.append((inv, -rhs - 1e-6))
        elif op == "==":
            lin_ineqs.append((coeffs, rhs))
            lin_ineqs.append(({k: -v for k, v in coeffs.items()}, -rhs))

    for _ in range(12):
        changed = False
        for coeffs, rhs in lin_ineqs:
            if not coeffs:
                if 0.0 > rhs + _EPS:
                    return False
                continue
            for target_v, a_t in coeffs.items():
                rest_min = 0.0
                for other_v, a_o in coeffs.items():
                    if other_v == target_v:
                        continue
                    olo, ohi = domains[other_v]
                    rest_min += a_o * (olo if a_o >= 0 else ohi)
                rem = rhs - rest_min
                lo, hi = domains[target_v]
                if a_t > 0:
                    new_hi = rem / a_t
                    if var_types.get(target_v) in ("int", "bool"):
                        new_hi = float(math.floor(new_hi + 1e-9))
                    if new_hi < hi - 1e-9:
                        hi = new_hi
                        changed = True
                else:
                    new_lo = rem / a_t
                    if var_types.get(target_v) in ("int", "bool"):
                        new_lo = float(math.ceil(new_lo - 1e-9))
                    if new_lo > lo + 1e-9:
                        lo = new_lo
                        changed = True
                if lo > hi + 1e-9:
                    return False
                domains[target_v] = (lo, hi)
        if not changed:
            break
    return True


def _solve_discrete_exact(problem: ConstraintProblem) -> dict[str, Any]:
    """Exact branch-and-bound + constraint propagation for int/bool ConstraintProblem."""
    domains: dict[str, tuple[float, float]] = {}
    var_types: dict[str, str] = {}
    for name, v in problem.variables.items():
        var_types[name] = v.var_type
        if v.var_type == "bool":
            domains[name] = (0.0, 1.0)
        else:
            lo = -200.0 if v.min_val is None else float(math.ceil(v.min_val - 1e-9))
            hi = 200.0 if v.max_val is None else float(math.floor(v.max_val + 1e-9))
            if lo > hi:
                return {"status": "UNSAT", "model": None, "objective_value": None, "nodes_explored": 0}
            domains[name] = (lo, hi)

    if not _propagate_linear_bounds(problem.constraints, domains, var_types):
        return {"status": "UNSAT", "model": None, "objective_value": None, "nodes_explored": 0}

    obj_spec = problem.objective if problem.query_type == "optimize" and problem.objective else None
    obj_sense = str(obj_spec.get("sense", "minimize")).lower() if obj_spec else None
    obj_expr = obj_spec.get("expr") if obj_spec else None

    best_model: dict[str, Any] | None = None
    best_obj: float | None = None
    nodes_explored = 0

    def _search(cur_dom: dict[str, tuple[float, float]]) -> bool:
        nonlocal best_model, best_obj, nodes_explored
        nodes_explored += 1

        # Eager constraint feasibility check on current partial domains
        for c in problem.constraints:
            if _constraint_feasibility_status(c, cur_dom) == "FALSE":
                return False

        # Branch-and-bound pruning for optimization
        if obj_expr is not None and best_obj is not None:
            olo, ohi = _expr_bounds(obj_expr, cur_dom)
            if obj_sense == "minimize" and olo >= best_obj - 1e-9:
                return False
            if obj_sense == "maximize" and ohi <= best_obj + 1e-9:
                return False

        # Select unassigned variable via MRV (Minimum Remaining Values)
        unassigned = [
            (int(round(cur_dom[n][1] - cur_dom[n][0])), n)
            for n in cur_dom
            if abs(cur_dom[n][1] - cur_dom[n][0]) > 1e-6
        ]
        if not unassigned:
            cand: dict[str, Any] = {}
            for n, (lo, _) in cur_dom.items():
                iv = int(round(lo))
                cand[n] = bool(iv) if var_types[n] == "bool" else iv
            if all(eval_constraint(c, cand) for c in problem.constraints):
                if obj_expr is not None:
                    val = eval_expr(obj_expr, cand)
                    if (
                        best_obj is None
                        or (obj_sense == "minimize" and val < best_obj - 1e-9)
                        or (obj_sense == "maximize" and val > best_obj + 1e-9)
                    ):
                        best_obj = val
                        best_model = cand
                    return False  # continue search for strictly better optimum
                best_model = cand
                return True
            return False

        unassigned.sort()
        _, var_name = unassigned[0]
        lo_i = int(round(cur_dom[var_name][0]))
        hi_i = int(round(cur_dom[var_name][1]))

        # Order candidates heuristically when optimizing
        vals = list(range(lo_i, hi_i + 1))
        if obj_expr is not None and obj_sense == "maximize":
            vals.reverse()

        for val in vals:
            nxt_dom = dict(cur_dom)
            nxt_dom[var_name] = (float(val), float(val))
            if not _propagate_linear_bounds(problem.constraints, nxt_dom, var_types):
                continue
            done = _search(nxt_dom)
            if done and obj_expr is None:
                return True
        return False

    _search(domains)
    if best_model is None:
        return {"status": "UNSAT", "model": None, "objective_value": None, "nodes_explored": nodes_explored}
    return {
        "status": "SAT",
        "model": best_model,
        "objective_value": round(best_obj, 6) if best_obj is not None else None,
        "nodes_explored": nodes_explored,
    }


# ---------------------------------------------------------------------------
# Pure-Stdlib 2-Phase Simplex for Continuous Real (QF_LRA) Systems
# ---------------------------------------------------------------------------

def _simplex_minimize(
    c_vec: list[float],
    a_le: list[list[float]],
    b_le: list[float],
) -> tuple[bool, list[float] | None, float | None]:
    """Solve min c^T x subject to A x <= b, x >= 0 via 2-phase tableau simplex.

    Pure Python stdlib exact implementation for small/medium QF_LRA problems.
    Returns (feasible, x_opt, obj_opt).
    """
    n_vars = len(c_vec)
    m_rows = len(a_le)
    if m_rows == 0:
        # Unconstrained x >= 0
        for c in c_vec:
            if c < -1e-9:
                return (True, [0.0] * n_vars, float("-inf"))
        return (True, [0.0] * n_vars, 0.0)

    # Convert each row i: if b_le[i] >= 0, add slack s_i >= 0 (basic);
    # if b_le[i] < 0, negate row -> (-a_i) x - s_i + a_art_i = -b_i > 0, with artificial var.
    # Columns: [x_0..x_{n-1}, slacks_0..slacks_{m-1}, artificials...]
    art_indices: list[int] = []
    art_rows: list[int] = []
    basis: list[int] = []
    n_slacks = m_rows

    # Count artificial vars first
    for i in range(m_rows):
        if b_le[i] < -1e-11:
            art_rows.append(i)
    n_art = len(art_rows)
    total_cols = n_vars + n_slacks + n_art

    tableau: list[list[float]] = []
    art_ptr = 0
    for i in range(m_rows):
        row = [0.0] * (total_cols + 1)
        if b_le[i] >= -1e-11:
            for j in range(n_vars):
                row[j] = float(a_le[i][j])
            row[n_vars + i] = 1.0  # +slack
            row[-1] = max(0.0, float(b_le[i]))
            basis.append(n_vars + i)
        else:
            for j in range(n_vars):
                row[j] = -float(a_le[i][j])
            row[n_vars + i] = -1.0  # -surplus
            art_col = n_vars + n_slacks + art_ptr
            row[art_col] = 1.0
            row[-1] = -float(b_le[i])
            basis.append(art_col)
            art_indices.append(art_col)
            art_ptr += 1
        tableau.append(row)

    def _pivot(tab: list[list[float]], bas: list[int], obj_row: list[float], max_iters: int = 2000) -> bool:
        cols_no_rhs = len(obj_row) - 1
        for _ in range(max_iters):
            # Bland's rule: first column with negative reduced cost
            entering = -1
            for j in range(cols_no_rhs):
                if obj_row[j] < -1e-9:
                    entering = j
                    break
            if entering == -1:
                return True  # Optimal
            # Ratio test (Bland's rule for leaving tie-break)
            leaving = -1
            best_ratio = float("inf")
            for r in range(len(tab)):
                col_v = tab[r][entering]
                if col_v > 1e-10:
                    ratio = tab[r][-1] / col_v
                    if ratio < best_ratio - 1e-11 or (
                        abs(ratio - best_ratio) <= 1e-11 and bas[r] < bas[leaving]
                    ):
                        best_ratio = ratio
                        leaving = r
            if leaving == -1:
                return False  # Unbounded
            piv = tab[leaving][entering]
            for j in range(cols_no_rhs + 1):
                tab[leaving][j] /= piv
            for r in range(len(tab)):
                if r != leaving and abs(tab[r][entering]) > 1e-12:
                    factor = tab[r][entering]
                    for j in range(cols_no_rhs + 1):
                        tab[r][j] -= factor * tab[leaving][j]
            if abs(obj_row[entering]) > 1e-12:
                factor = obj_row[entering]
                for j in range(cols_no_rhs + 1):
                    obj_row[j] -= factor * tab[leaving][j]
            bas[leaving] = entering
        return True

    # Phase I if artificial variables exist
    if n_art > 0:
        phase1_obj = [0.0] * (total_cols + 1)
        for ac in art_indices:
            phase1_obj[ac] = 1.0
        for r, bcol in enumerate(basis):
            if bcol in art_indices:
                for j in range(total_cols + 1):
                    phase1_obj[j] -= tableau[r][j]
        _pivot(tableau, basis, phase1_obj)
        # Optimal value of sum(artificials) is -phase1_obj[-1]
        sum_art = -phase1_obj[-1]
        if sum_art > 1e-6:
            return (False, None, None)

        # Pivot out any degenerate artificial variables still in basis if possible
        for r, bcol in enumerate(list(basis)):
            if bcol in art_indices:
                for j in range(n_vars + n_slacks):
                    if abs(tableau[r][j]) > 1e-9:
                        piv = tableau[r][j]
                        for c in range(total_cols + 1):
                            tableau[r][c] /= piv
                        for r2 in range(m_rows):
                            if r2 != r and abs(tableau[r2][j]) > 1e-12:
                                f = tableau[r2][j]
                                for c in range(total_cols + 1):
                                    tableau[r2][c] -= f * tableau[r][c]
                        basis[r] = j
                        break

        # Drop artificial columns
        keep_cols = n_vars + n_slacks
        tableau = [row[:keep_cols] + [row[-1]] for row in tableau]
    else:
        keep_cols = n_vars + n_slacks

    # Phase II
    phase2_obj = [0.0] * (keep_cols + 1)
    for j in range(n_vars):
        phase2_obj[j] = float(c_vec[j])
    for r, bcol in enumerate(basis):
        if bcol < keep_cols and abs(phase2_obj[bcol]) > 1e-12:
            factor = phase2_obj[bcol]
            for j in range(keep_cols + 1):
                phase2_obj[j] -= factor * tableau[r][j]

    bounded = _pivot(tableau, basis, phase2_obj)
    if not bounded:
        return (True, None, None)

    sol = [0.0] * n_vars
    for r, bcol in enumerate(basis):
        if bcol < n_vars:
            sol[bcol] = max(0.0, tableau[r][-1])
    opt_val = -phase2_obj[-1]
    return (True, sol, opt_val)


def _solve_real_exact(problem: ConstraintProblem) -> dict[str, Any]:
    """Solve continuous linear constraint problem (QF_LRA) via DPLL branch enumeration + 2-phase Simplex."""
    var_names = list(problem.variables.keys())
    # Split each variable x = x_pos - x_neg (x_pos, x_neg >= 0) so unrestricted reals work cleanly
    n_orig = len(var_names)
    v_idx = {name: i for i, name in enumerate(var_names)}

    def _to_linear(expr: Any) -> tuple[dict[str, float], float]:
        if isinstance(expr, (int, float)):
            return ({}, float(expr))
        if isinstance(expr, str):
            return ({expr: 1.0}, 0.0)
        if isinstance(expr, dict):
            if "var" in expr:
                return ({str(expr["var"]): 1.0}, 0.0)
            if "const" in expr and "linear" not in expr and "op" not in expr:
                return ({}, float(expr["const"]))
            if "linear" in expr:
                return ({str(k): float(v) for k, v in (expr.get("linear") or {}).items()}, float(expr.get("const", 0.0)))
            op = str(expr.get("op") or "")
            args = expr.get("args") or []
            if op == "+":
                out_c: dict[str, float] = {}
                c0 = 0.0
                for a in args:
                    sc, sc0 = _to_linear(a)
                    for k, v in sc.items():
                        out_c[k] = out_c.get(k, 0.0) + v
                    c0 += sc0
                return (out_c, c0)
            if op == "-":
                sc0_map, c0 = _to_linear(args[0])
                out_c = dict(sc0_map)
                for a in args[1:]:
                    sc, scv = _to_linear(a)
                    for k, v in sc.items():
                        out_c[k] = out_c.get(k, 0.0) - v
                    c0 -= scv
                return (out_c, c0)
            if op == "*" and len(args) == 2:
                s0, s1 = _to_linear(args[0]), _to_linear(args[1])
                if not s0[0]:
                    return ({k: v * s0[1] for k, v in s1[0].items()}, s1[1] * s0[1])
                if not s1[0]:
                    return ({k: v * s1[1] for k, v in s0[0].items()}, s0[1] * s1[1])
        raise ValueError(f"Non-linear expression in QF_LRA solver: {expr!r}")

    def _flatten_conjunctions(cs: list[Any]) -> list[list[Any]]:
        """Expand boolean OR / IMPLIES / XOR into disjunctive linear leaf branches."""
        branches: list[list[Any]] = [[]]
        for c in cs:
            op = str(c.get("op") or "").lower() if isinstance(c, dict) else ""
            if op == "and":
                sub = _flatten_conjunctions(c.get("args") or [])
                branches = [b + s for b in branches for s in sub]
            elif op == "or":
                alt_branches: list[list[Any]] = []
                for arg in c.get("args") or []:
                    for sb in _flatten_conjunctions([arg]):
                        alt_branches.extend(b + sb for b in branches)
                branches = alt_branches
            elif op == "implies":
                neg_if = {"op": "not", "arg": c["if"]}
                b1 = _flatten_conjunctions([neg_if])
                b2 = _flatten_conjunctions([c["then"]])
                alt = b1 + b2
                branches = [b + s for b in branches for s in alt]
            elif op == "not":
                arg = c["arg"]
                if isinstance(arg, dict) and str(arg.get("op") or "") in ("<=", "<", ">=", ">"):
                    inv_map = {"<=": ">", "<": ">=", ">=": "<", ">": "<="}
                    flipped = {"op": inv_map[arg["op"]], "lhs": arg["lhs"], "rhs": arg["rhs"]}
                    branches = [b + [flipped] for b in branches]
                else:
                    raise ValueError(f"Unsupported negated constraint in QF_LRA: {c!r}")
            else:
                branches = [b + [c] for b in branches]
        return branches

    # Variable shift: use explicit min_val when given; otherwise split x = x+ - x-
    has_shift = {
        name: (problem.variables[name].min_val is not None)
        for name in var_names
    }
    col_map: list[tuple[str, float]] = []
    orig_to_cols: dict[str, list[tuple[int, float]]] = {}
    shifts: dict[str, float] = {}
    for name in var_names:
        v = problem.variables[name]
        if v.min_val is not None:
            shifts[name] = float(v.min_val)
            idx = len(col_map)
            col_map.append((name, 1.0))
            orig_to_cols[name] = [(idx, 1.0)]
        else:
            shifts[name] = 0.0
            i_pos = len(col_map)
            col_map.append((name, 1.0))
            i_neg = len(col_map)
            col_map.append((name, -1.0))
            orig_to_cols[name] = [(i_pos, 1.0), (i_neg, -1.0)]

    n_cols = len(col_map)

    base_rows: list[tuple[list[float], float]] = []
    for name in var_names:
        v = problem.variables[name]
        if v.max_val is not None:
            row = [0.0] * n_cols
            for ci, sgn in orig_to_cols[name]:
                row[ci] += sgn
            base_rows.append((row, float(v.max_val) - shifts[name]))

    obj_spec = problem.objective if problem.query_type == "optimize" and problem.objective else None
    obj_sense = str(obj_spec.get("sense", "minimize")).lower() if obj_spec else "minimize"
    c_vec = [0.0] * n_cols
    obj_const = 0.0
    if obj_spec and obj_spec.get("expr") is not None:
        oc, oc0 = _to_linear(obj_spec["expr"])
        obj_const = oc0
        for name, coef in oc.items():
            obj_const += coef * shifts[name]
            eff = coef if obj_sense == "minimize" else -coef
            for ci, sgn in orig_to_cols[name]:
                c_vec[ci] += eff * sgn

    branches = _flatten_conjunctions(problem.constraints)
    best_model: dict[str, float] | None = None
    best_obj: float | None = None

    for branch in branches:
        a_le = [list(r) for r, _ in base_rows]
        b_le = [rhs for _, rhs in base_rows]
        ok_branch = True
        for atom in branch:
            op = str(atom.get("op") or "").lower()
            lc, lc0 = _to_linear(atom["lhs"])
            rc, rc0 = _to_linear(atom["rhs"])
            coeffs: dict[str, float] = dict(lc)
            for k, v in rc.items():
                coeffs[k] = coeffs.get(k, 0.0) - v
            rhs = (rc0 - lc0) - sum(coeffs.get(name, 0.0) * shifts[name] for name in coeffs)
            row = [0.0] * n_cols
            for name, coef in coeffs.items():
                for ci, sgn in orig_to_cols[name]:
                    row[ci] += coef * sgn
            if op in ("<=", "<"):
                adj = rhs - (1e-5 if op == "<" else 0.0)
                a_le.append(row)
                b_le.append(adj)
            elif op in (">=", ">"):
                adj = -rhs - (1e-5 if op == ">" else 0.0)
                a_le.append([-x for x in row])
                b_le.append(adj)
            elif op == "==":
                a_le.append(row)
                b_le.append(rhs)
                a_le.append([-x for x in row])
                b_le.append(-rhs)
            else:
                ok_branch = False
                break
        if not ok_branch:
            continue

        feasible, sol_cols, raw_opt = _simplex_minimize(c_vec, a_le, b_le)
        if not feasible or sol_cols is None:
            continue
        model: dict[str, float] = {}
        for name in var_names:
            val = shifts[name] + sum(sgn * sol_cols[ci] for ci, sgn in orig_to_cols[name])
            model[name] = round(val, 6)
        if obj_spec and raw_opt is not None:
            actual_obj = (-raw_opt if obj_sense == "maximize" else raw_opt) + (
                obj_const if obj_sense == "minimize" else obj_const
            )
            # Re-evaluate objective directly for exact consistency
            actual_obj = eval_expr(obj_spec["expr"], model)
            if (
                best_obj is None
                or (obj_sense == "minimize" and actual_obj < best_obj - 1e-7)
                or (obj_sense == "maximize" and actual_obj > best_obj + 1e-7)
            ):
                best_obj = actual_obj
                best_model = model
        else:
            best_model = model
            break

    if best_model is None:
        return {"status": "UNSAT", "model": None, "objective_value": None, "nodes_explored": len(branches)}
    return {
        "status": "SAT",
        "model": best_model,
        "objective_value": round(best_obj, 6) if best_obj is not None else None,
        "nodes_explored": len(branches),
    }


def _solve_with_z3_backend(problem: ConstraintProblem) -> dict[str, Any]:
    if not HAS_Z3 or z3 is None:
        raise RuntimeError("z3-solver is not installed")
    zvars: dict[str, Any] = {}
    for name, v in problem.variables.items():
        if v.var_type == "bool":
            zvars[name] = z3.Bool(name)
        elif v.var_type == "real":
            zvars[name] = z3.Real(name)
        else:
            zvars[name] = z3.Int(name)

    def _conv_expr(e: Any) -> Any:
        if isinstance(e, bool):
            return z3.If(z3.BoolVal(e), 1, 0)
        if isinstance(e, (int, float)):
            return e
        if isinstance(e, str):
            zv = zvars[e]
            return z3.If(zv, 1, 0) if problem.variables[e].var_type == "bool" else zv
        if isinstance(e, dict):
            if "var" in e:
                vn = str(e["var"])
                zv = zvars[vn]
                return z3.If(zv, 1, 0) if problem.variables[vn].var_type == "bool" else zv
            if "const" in e and "linear" not in e and "op" not in e:
                return float(e["const"])
            if "linear" in e:
                acc: Any = float(e.get("const", 0.0))
                for k, c in (e.get("linear") or {}).items():
                    acc = acc + float(c) * _conv_expr(str(k))
                return acc
            op = str(e.get("op") or "")
            args = e.get("args") or []
            if op == "+":
                return z3.Sum([_conv_expr(a) for a in args])
            if op == "-":
                if len(args) == 1:
                    return -_conv_expr(args[0])
                res = _conv_expr(args[0])
                for a in args[1:]:
                    res = res - _conv_expr(a)
                return res
            if op == "*":
                res = _conv_expr(args[0])
                for a in args[1:]:
                    res = res * _conv_expr(a)
                return res
            if op == "ite":
                return z3.If(_conv_cons(args[0]), _conv_expr(args[1]), _conv_expr(args[2]))
        raise ValueError(f"Unsupported expression for Z3: {e!r}")

    def _conv_cons(c: Any) -> Any:
        if isinstance(c, bool):
            return z3.BoolVal(c)
        if isinstance(c, str):
            return zvars[c]
        op = str(c.get("op") or "").lower()
        if op == "<=":
            return _conv_expr(c["lhs"]) <= _conv_expr(c["rhs"])
        if op == "<":
            return _conv_expr(c["lhs"]) < _conv_expr(c["rhs"])
        if op == ">=":
            return _conv_expr(c["lhs"]) >= _conv_expr(c["rhs"])
        if op == ">":
            return _conv_expr(c["lhs"]) > _conv_expr(c["rhs"])
        if op == "==":
            return _conv_expr(c["lhs"]) == _conv_expr(c["rhs"])
        if op == "!=":
            return _conv_expr(c["lhs"]) != _conv_expr(c["rhs"])
        if op == "and":
            return z3.And([_conv_cons(a) for a in (c.get("args") or [])])
        if op == "or":
            return z3.Or([_conv_cons(a) for a in (c.get("args") or [])])
        if op == "xor":
            args = [_conv_cons(a) for a in (c.get("args") or [])]
            acc = args[0]
            for a in args[1:]:
                acc = z3.Xor(acc, a)
            return acc
        if op == "not":
            return z3.Not(_conv_cons(c["arg"]))
        if op == "implies":
            return z3.Implies(_conv_cons(c["if"]), _conv_cons(c["then"]))
        if op == "all_different":
            return z3.Distinct([zvars[str(v)] for v in (c.get("vars") or [])])
        raise ValueError(f"Unsupported constraint for Z3: {c!r}")

    use_opt = problem.query_type == "optimize" and problem.objective is not None
    solver = z3.Optimize() if use_opt else z3.Solver()
    for name, v in problem.variables.items():
        if v.var_type != "bool":
            if v.min_val is not None:
                solver.add(zvars[name] >= (int(round(v.min_val)) if v.var_type == "int" else v.min_val))
            if v.max_val is not None:
                solver.add(zvars[name] <= (int(round(v.max_val)) if v.var_type == "int" else v.max_val))
    for c in problem.constraints:
        solver.add(_conv_cons(c))
    if use_opt and problem.objective is not None:
        sense = str(problem.objective.get("sense", "minimize")).lower()
        obj_expr = _conv_expr(problem.objective["expr"])
        if sense == "maximize":
            solver.maximize(obj_expr)
        else:
            solver.minimize(obj_expr)

    res = solver.check()
    if res != z3.sat:
        return {"status": "UNSAT", "model": None, "objective_value": None, "backend": "z3"}
    mdl = solver.model()
    py_model: dict[str, Any] = {}
    for name, v in problem.variables.items():
        val = mdl.evaluate(zvars[name], model_completion=True)
        if v.var_type == "bool":
            py_model[name] = z3.is_true(val)
        elif v.var_type == "int":
            py_model[name] = int(val.as_long())
        else:
            py_model[name] = float(val.as_fraction())
    obj_val = eval_expr(problem.objective["expr"], py_model) if use_opt and problem.objective else None
    return {
        "status": "SAT",
        "model": py_model,
        "objective_value": round(obj_val, 6) if obj_val is not None else None,
        "backend": "z3",
    }


def solve_constraint_problem(
    problem: ConstraintProblem,
    *,
    backend: str = "auto",
) -> dict[str, Any]:
    """Solve a ConstraintProblem and formally verify the solution before returning."""
    if problem.query_type == "verify_assignment":
        chk = verify_model_against_constraints(problem, problem.candidate_assignment)
        return {
            "query_type": "verify_assignment",
            "status": "SAT" if chk["valid"] else "UNSAT",
            "decision": "VALID_SAT" if chk["valid"] else "INVALID_UNSAT",
            "model": chk.get("normalized_model") if chk["valid"] else problem.candidate_assignment,
            "objective_value": (
                round(eval_expr(problem.objective["expr"], chk["normalized_model"]), 6)
                if chk["valid"] and problem.objective
                else None
            ),
            "verified_by_solver": True,
            "violated_constraints": chk["violated_constraints"],
            "domain_errors": chk["domain_errors"],
            "backend": "formal_verifier",
            "smtlib2": problem.to_smtlib2(),
        }

    chosen_backend = "z3" if (backend in ("auto", "z3") and HAS_Z3) else "stdlib_smt_exact"
    if backend == "z3" and not HAS_Z3:
        chosen_backend = "stdlib_smt_exact"

    if chosen_backend == "z3":
        raw_res = _solve_with_z3_backend(problem)
    else:
        has_real = any(v.var_type == "real" for v in problem.variables.values())
        if has_real:
            raw_res = _solve_real_exact(problem)
        else:
            raw_res = _solve_discrete_exact(problem)
        raw_res["backend"] = "stdlib_smt_exact"

    status = raw_res["status"]
    model = raw_res["model"]
    verified = True
    violated: list[str] = []
    domain_errors: list[str] = []
    if status == "SAT":
        chk = verify_model_against_constraints(problem, model)
        verified = bool(chk["valid"])
        violated = chk["violated_constraints"]
        domain_errors = chk["domain_errors"]
        if verified and chk.get("normalized_model") is not None:
            model = chk["normalized_model"]
        else:
            raise RuntimeError(f"Internal SMT solver produced invalid model: {chk}")

    return {
        "query_type": problem.query_type,
        "status": status,
        "decision": status,
        "model": model,
        "objective_value": raw_res.get("objective_value"),
        "verified_by_solver": verified,
        "violated_constraints": violated,
        "domain_errors": domain_errors,
        "backend": raw_res["backend"],
        "nodes_explored": raw_res.get("nodes_explored"),
        "smtlib2": problem.to_smtlib2(),
    }


def _rename_expr(expr: Any, rename_map: dict[str, str], scale: float = 1.0) -> Any:
    if isinstance(expr, bool):
        return expr
    if isinstance(expr, (int, float)):
        v = expr * scale
        return int(round(v)) if isinstance(expr, int) and abs(scale - round(scale)) < 1e-9 else round(v, 6)
    if isinstance(expr, str):
        return rename_map.get(expr, expr)
    if isinstance(expr, dict):
        if "var" in expr:
            return {"var": rename_map.get(str(expr["var"]), str(expr["var"]))}
        if "const" in expr and "linear" not in expr and "op" not in expr:
            v = float(expr["const"]) * scale
            return {"const": int(round(v)) if abs(v - round(v)) < 1e-9 else round(v, 6)}
        if "linear" in expr:
            c0 = float(expr.get("const", 0.0)) * scale
            return {
                "linear": {rename_map.get(str(k), str(k)): coef for k, coef in (expr.get("linear") or {}).items()},
                "const": int(round(c0)) if abs(c0 - round(c0)) < 1e-9 else round(c0, 6),
            }
        op = str(expr.get("op") or "")
        args = expr.get("args") or []
        if op == "ite":
            return {
                "op": "ite",
                "args": [
                    _rename_constraint(args[0], rename_map, scale),
                    _rename_expr(args[1], rename_map, scale),
                    _rename_expr(args[2], rename_map, scale),
                ],
            }
        return {"op": op, "args": [_rename_expr(a, rename_map, scale) for a in args]}
    return expr


def _rename_constraint(c: Any, rename_map: dict[str, str], scale: float = 1.0) -> Any:
    if isinstance(c, bool):
        return c
    if isinstance(c, str):
        return rename_map.get(c, c)
    op = str(c.get("op") or "").lower()
    if op in ("<=", "<", ">=", ">", "==", "!="):
        return {
            "op": op,
            "lhs": _rename_expr(c["lhs"], rename_map, scale),
            "rhs": _rename_expr(c["rhs"], rename_map, scale),
        }
    if op in ("and", "or", "xor"):
        return {"op": op, "args": [_rename_constraint(a, rename_map, scale) for a in (c.get("args") or [])]}
    if op == "not":
        return {"op": "not", "arg": _rename_constraint(c["arg"], rename_map, scale)}
    if op == "implies":
        return {
            "op": "implies",
            "if": _rename_constraint(c["if"], rename_map, scale),
            "then": _rename_constraint(c["then"], rename_map, scale),
        }
    if op == "all_different":
        return {"op": "all_different", "vars": [rename_map.get(str(v), str(v)) for v in (c.get("vars") or [])]}
    return c


def create_isomorphic_smt_variant(
    problem: ConstraintProblem,
    *,
    scale_constants: int = 1,
    prefix: str = "sym",
) -> tuple[ConstraintProblem, dict[str, str]]:
    """Build an anti-memorization alpha-renamed (and optionally integer-scaled) isomorphic SMT copy.

    Re-renames every variable deterministically (`sym_a`, `sym_b`, ...) and scales non-boolean
    domains/constants by `scale_constants` when `all variables are numeric or scale == 1`.
    """
    rename_map: dict[str, str] = {}
    letters = "abcdefghijkmnpqrstuvwxyz"
    for idx, name in enumerate(problem.variables.keys()):
        suffix = letters[idx] if idx < len(letters) else f"v{idx}"
        rename_map[name] = f"{prefix}_{suffix}"

    can_scale = scale_constants > 1 and all(v.var_type != "bool" for v in problem.variables.values())
    eff_scale = float(scale_constants if can_scale else 1)

    new_vars: dict[str, SMTVariable] = {}
    for orig_name, v in problem.variables.items():
        new_name = rename_map[orig_name]
        new_vars[new_name] = SMTVariable(
            name=new_name,
            var_type=v.var_type,
            min_val=None if v.min_val is None else (v.min_val if v.var_type == "bool" else v.min_val * eff_scale),
            max_val=None if v.max_val is None else (v.max_val if v.var_type == "bool" else v.max_val * eff_scale),
            unit=v.unit,
            description=v.description,
        )

    new_constraints = [_rename_constraint(c, rename_map, eff_scale) for c in problem.constraints]
    new_obj = None
    if problem.objective:
        new_obj = {
            "sense": problem.objective.get("sense", "minimize"),
            "expr": _rename_expr(problem.objective.get("expr"), rename_map, eff_scale),
        }
    new_cand = None
    if problem.candidate_assignment:
        new_cand = {}
        for k, val in problem.candidate_assignment.items():
            nk = rename_map.get(k, k)
            if isinstance(val, bool) or problem.variables[k].var_type == "bool":
                new_cand[nk] = bool(val)
            elif problem.variables[k].var_type == "int":
                new_cand[nk] = int(round(float(val) * eff_scale))
            else:
                new_cand[nk] = float(val) * eff_scale

    iso = ConstraintProblem(
        problem_id=f"{problem.problem_id}_iso",
        title=f"{problem.title} (Isomorphic)",
        domain=problem.domain,
        query_type=problem.query_type,
        variables=new_vars,
        constraints=new_constraints,
        objective=new_obj,
        candidate_assignment=new_cand,
        variant="isomorphic",
    )
    return iso, rename_map


def parse_direct_smt_response(raw_text: str | None) -> dict[str, Any]:
    """Parse C0 direct LLM free-text / JSON response for an SMT task."""
    src = strip_thinking_blocks(str(raw_text or "")).strip()
    if not src:
        return {"status": None, "model": None, "objective_value": None}

    # Try JSON object embedded in response first
    json_match = re.search(r"\{[\s\S]*\}", src)
    parsed_json: dict[str, Any] | None = None
    if json_match:
        try:
            obj = json.loads(json_match.group(0))
            if isinstance(obj, dict):
                parsed_json = obj
        except Exception:
            parsed_json = None

    status: str | None = None
    model: dict[str, Any] | None = None
    obj_val: float | None = None

    if parsed_json:
        raw_st = str(parsed_json.get("status") or parsed_json.get("decision") or "").strip().upper()
        if raw_st in ("UNSAT", "INVALID_UNSAT", "INFEASIBLE", "FALSE"):
            status = "UNSAT"
        elif raw_st in ("SAT", "VALID_SAT", "FEASIBLE", "TRUE"):
            status = "SAT"
        if isinstance(parsed_json.get("model"), dict):
            model = parsed_json["model"]
        elif isinstance(parsed_json.get("assignment"), dict):
            model = parsed_json["assignment"]
        if parsed_json.get("objective_value") is not None:
            try:
                obj_val = float(parsed_json["objective_value"])
            except Exception:
                obj_val = None

    if status is None:
        up = src.upper()
        if re.search(r"\b(INVALID_UNSAT|UNSATISFIABLE|UNSAT|INFEASIBLE|NO\s+SOLUTION|VIOLATED|INVALID)\b", up):
            status = "UNSAT"
        elif re.search(r"\b(VALID_SAT|SATISFIABLE|SAT|FEASIBLE|VALID)\b", up):
            status = "SAT"

    if model is None:
        # Look for simple key=value pairs like "x = 3, y = 4" or "a: true"
        pairs = re.findall(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|:)\s*(true|false|[+\-]?\d+(?:\.\d+)?)\b", src, flags=re.IGNORECASE)
        if pairs:
            cand: dict[str, Any] = {}
            for k, v in pairs:
                if k.lower() in ("status", "decision", "objective", "objective_value", "answer", "result"):
                    continue
                vl = v.lower()
                if vl == "true":
                    cand[k] = True
                elif vl == "false":
                    cand[k] = False
                elif "." in vl:
                    cand[k] = float(vl)
                else:
                    cand[k] = int(vl)
            if cand:
                model = cand

    if obj_val is None:
        m_obj = re.search(
            r"(?:objective(?:\s+value)?|min(?:imum)?|max(?:imum)?|total\s+cost|value|result)\s*(?:is|=|:)\s*([+\-]?\d+(?:\.\d+)?)\b",
            src,
            flags=re.IGNORECASE,
        )
        if m_obj:
            obj_val = float(m_obj.group(1))

    return {"status": status, "model": model, "objective_value": obj_val}


def evaluate_smt_prediction(
    *,
    problem: ConstraintProblem,
    expected_status: str,
    expected_objective: float | None = None,
    predicted_status: str | None = None,
    predicted_model: dict[str, Any] | None = None,
    predicted_objective: float | None = None,
    predicted_problem_spec: dict[str, Any] | None = None,
    raw_response: str | None = None,
    tool_called: bool = True,
    require_tool: bool = True,
) -> dict[str, Any]:
    """Deterministic formal evaluator for SMT / constraint problems."""
    notes: list[str] = []
    if require_tool and not tool_called:
        return {
            "status_ok": False,
            "mapping_ok": False,
            "tool_ok": False,
            "model_ok": False,
            "objective_ok": None if expected_objective is None else False,
            "overall_correct": False,
            "failure_category": "tool_not_called",
            "expected_status": expected_status,
            "extracted_status": None,
            "oracle_version": SMT_ORACLE_VERSION,
            "notes": ["Required SMT solver tool was not called."],
        }

    if predicted_status is None and raw_response:
        parsed = parse_direct_smt_response(raw_response)
        predicted_status = parsed["status"]
        if predicted_model is None:
            predicted_model = parsed["model"]
        if predicted_objective is None:
            predicted_objective = parsed["objective_value"]

    norm_pred_st = str(predicted_status or "").strip().upper()
    if norm_pred_st in ("VALID_SAT", "FEASIBLE"):
        norm_pred_st = "SAT"
    elif norm_pred_st in ("INVALID_UNSAT", "INFEASIBLE"):
        norm_pred_st = "UNSAT"

    status_ok = norm_pred_st == expected_status.upper()

    mapping_ok: bool | None = None
    if require_tool:
        mapping_ok = True
        if predicted_problem_spec is not None:
            pred_vars = {
                str(v.get("name"))
                for v in (predicted_problem_spec.get("variables") or [])
                if isinstance(v, dict) and v.get("name")
            }
            gt_vars = set(problem.variables.keys())
            if pred_vars != gt_vars:
                mapping_ok = False
                notes.append(f"Variable set mismatch: expected {sorted(gt_vars)}, got {sorted(pred_vars)}.")
            pred_qt = str(predicted_problem_spec.get("query_type") or "")
            if pred_qt and pred_qt != problem.query_type:
                # In SMT-LIB2, check_sat and find_model invoke the identical satisfiability
                # solver and both return a full model verified against GT constraints below.
                sat_family = {"check_sat", "find_model"}
                compatible_sat_qt = (
                    pred_qt in sat_family
                    and problem.query_type in sat_family
                    and (
                        expected_status.upper() == "UNSAT"
                        or problem.query_type == "check_sat"
                        or predicted_model is not None
                    )
                )
                if not compatible_sat_qt:
                    mapping_ok = False
                    notes.append(f"Query type mismatch: expected '{problem.query_type}', got '{pred_qt}'.")

    # Independent formal verification of any predicted assignment against GT constraints!
    model_ok: bool | None = None
    if expected_status.upper() == "SAT" and problem.query_type in ("find_model", "optimize"):
        if predicted_model is None:
            model_ok = False
            notes.append("No model/assignment provided for SAT task.")
        else:
            chk = verify_model_against_constraints(problem, predicted_model)
            model_ok = bool(chk["valid"])
            if not model_ok:
                notes.append(
                    f"Model violates GT constraints/domains: {chk['domain_errors'] + chk['violated_constraints']}"
                )

    obj_ok: bool | None = None
    if expected_status.upper() == "SAT" and problem.query_type == "optimize" and expected_objective is not None:
        if model_ok and predicted_model is not None and problem.objective is not None:
            actual_obj = eval_expr(problem.objective["expr"], predicted_model)
            obj_ok = abs(actual_obj - float(expected_objective)) <= max(1e-4, abs(float(expected_objective)) * 1e-4)
            if not obj_ok:
                notes.append(f"Suboptimal objective: expected {expected_objective}, got {actual_obj}.")
        elif predicted_objective is not None:
            obj_ok = abs(float(predicted_objective) - float(expected_objective)) <= max(1e-4, abs(float(expected_objective)) * 1e-4)
            if not obj_ok:
                notes.append(f"Objective value mismatch: expected {expected_objective}, got {predicted_objective}.")
        else:
            obj_ok = False
            notes.append("Missing optimal objective value.")

    overall = (
        status_ok
        and (mapping_ok is not False)
        and (model_ok is not False)
        and (obj_ok is not False)
        and (tool_called or not require_tool)
    )
    if overall:
        fail = "none"
    elif mapping_ok is False:
        fail = "formalization_mapping_error"
    elif not status_ok:
        fail = "sat_unsat_error"
    elif model_ok is False:
        fail = "constraint_violation_error"
    elif obj_ok is False:
        fail = "suboptimal_objective_error"
    else:
        fail = "verification_error"

    return {
        "status_ok": status_ok,
        "mapping_ok": mapping_ok,
        "tool_ok": tool_called if require_tool else None,
        "model_ok": model_ok,
        "objective_ok": obj_ok,
        "overall_correct": overall,
        "failure_category": fail,
        "expected_status": expected_status.upper(),
        "extracted_status": norm_pred_st or None,
        "expected_objective": expected_objective,
        "extracted_objective": predicted_objective,
        "oracle_version": SMT_ORACLE_VERSION,
        "notes": notes,
    }
