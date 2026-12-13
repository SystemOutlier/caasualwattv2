"""Independent 4-engine oracle certifier for NCAS / MUDILab Bayesian Network benchmarks.

Eliminates circular self-certification ("Exact-VE certifying Exact-VE") by cross-checking
every benchmark task (Asia 24, Sachs 24, and Insurance 161) across up to four genuinely
independent computational engines:

1. `exact_ve` (Internal): Variable Elimination engine in `bif_engine.CausalEngine`.
2. `full_joint_enum` (Independent, zero external dependencies): Direct full-joint state-space
   enumeration over all assignments in Prod_i |dom(X_i)| (2^8 = 256 states for Asia,
   3^11 = 177,147 states for Sachs) with independent structural do-surgery AND an exact
   pure-Python 2-phase Simplex LP solver over the 12 counterfactual response-type variables
   certifying Tian & Pearl (2000) and Li & Pearl (2024) non-binary pairwise PNS bounds.
3. `pgmpy` (Independent third-party Python library): `BIFReader` + `VariableElimination`
   + native graph edge surgery + `TabularCPD` point-mass replacement + Simplex LP bounds.
4. `pyagrum` (Independent third-party C++/Python library): `loadBN` + `LazyPropagation`
   + native arc erasure + CPT point-mass replacement + Simplex LP bounds.

CLI usage:
    PYTHONPATH=. python3 -m mudilab_sut.fixed_core.independent_certifier
    PYTHONPATH=. python3 -m mudilab_sut.fixed_core.independent_certifier --require-external
"""
from __future__ import annotations

import argparse
import csv
import hashlib
from itertools import product
import json
import math
from pathlib import Path
import sys
from typing import Any

from .bif_engine import BifNetwork, CausalEngine, load_bif_file

DATA_ROOT = Path(__file__).resolve().parents[1] / "data"


# ---------------------------------------------------------------------------
# Independent Pure-Python 2-Phase Simplex LP Solver for Li & Pearl (2024) PNS
# ---------------------------------------------------------------------------

def _simplex_minimize(c: list[float], A_eq: list[list[float]], b_eq: list[float]) -> float:
    """Solve min c^T x subject to A_eq x = b_eq, x >= 0 via exact 2-phase Simplex (Bland's rule)."""
    m = len(A_eq)
    n = len(c)
    A = [row[:] for row in A_eq]
    b = list(b_eq)
    for i in range(m):
        if b[i] < 0.0:
            A[i] = [-v for v in A[i]]
            b[i] = -b[i]

    def _pivot(tab: list[list[float]], basis: list[int], row: int, col: int) -> None:
        piv = tab[row][col]
        inv = 1.0 / piv
        tab[row] = [v * inv for v in tab[row]]
        for r in range(len(tab)):
            if r == row:
                continue
            factor = tab[r][col]
            if abs(factor) > 1e-15:
                tr = tab[r]
                trow = tab[row]
                tab[r] = [tr[j] - factor * trow[j] for j in range(len(tr))]
        basis[row] = col

    def _run_simplex(tab: list[list[float]], basis: list[int], n_cols: int) -> bool:
        for _ in range(5000):
            obj = tab[-1]
            enter = -1
            for j in range(n_cols):
                if obj[j] < -1e-11:
                    enter = j
                    break
            if enter == -1:
                return True
            leave = -1
            best_ratio = float("inf")
            for i in range(m):
                a_ie = tab[i][enter]
                if a_ie > 1e-12:
                    ratio = tab[i][-1] / a_ie
                    if ratio < best_ratio - 1e-13 or (
                        abs(ratio - best_ratio) <= 1e-13 and (leave == -1 or basis[i] < basis[leave])
                    ):
                        best_ratio = ratio
                        leave = i
            if leave == -1:
                return False
            _pivot(tab, basis, leave, enter)
        return False

    # Phase 1: artificial variables n .. n+m-1
    n_tot = n + m
    tab1: list[list[float]] = []
    for i in range(m):
        row = A[i][:] + [1.0 if j == i else 0.0 for j in range(m)] + [b[i]]
        tab1.append(row)
    obj1 = [0.0] * n + [1.0] * m + [0.0]
    for i in range(m):
        for j in range(n_tot + 1):
            obj1[j] -= tab1[i][j]
    tab1.append(obj1)
    basis = [n + i for i in range(m)]
    if not _run_simplex(tab1, basis, n_tot):
        raise RuntimeError("Simplex Phase 1 failed to converge.")
    if abs(tab1[-1][-1]) > 1e-7:
        raise ValueError(f"Infeasible counterfactual LP polytope (Phase 1 residual={-tab1[-1][-1]:.3e}).")

    # Drive any artificial variables out of basis
    for i in range(m):
        if basis[i] >= n:
            for j in range(n):
                if abs(tab1[i][j]) > 1e-10:
                    _pivot(tab1, basis, i, j)
                    break

    # Phase 2: drop artificial columns and optimize original objective c
    active_rows = [i for i in range(m) if basis[i] < n]
    m2 = len(active_rows)
    tab2: list[list[float]] = []
    basis2: list[int] = []
    for i in active_rows:
        tab2.append(tab1[i][:n] + [tab1[i][-1]])
        basis2.append(basis[i])
    obj2 = c[:] + [0.0]
    for r_idx, bcol in enumerate(basis2):
        cb = c[bcol]
        if abs(cb) > 1e-15:
            for j in range(n + 1):
                obj2[j] -= cb * tab2[r_idx][j]
    tab2.append(obj2)

    m = m2
    if not _run_simplex(tab2, basis2, n):
        raise RuntimeError("Simplex Phase 2 failed to converge.")
    return -tab2[-1][-1]


def solve_li_pearl_pns_lp(
    *,
    p_x1_y: float,
    p_x1_noy: float,
    p_x0_y: float,
    p_x0_noy: float,
    p_other_x: float,
    p_yx1: float,
    p_yx0: float,
) -> tuple[float, float]:
    """Independently compute exact sharp [LB, UB] for PNS(x1, x0; y) = P(Y_{x1}=y, Y_{x0}!=y)
    by solving the 12-variable counterfactual response-type Linear Program:

        q_{ij}^{(s)} = P(Y_{x1}=i, Y_{x0}=j, X=s)  for i,j in {0,1}, s in {x1, x0, oth}

    subject to observational consistency (5 equalities) and interventional consistency
    (2 equalities: P(Y_{x1}=1) = p_yx1 and P(Y_{x0}=1) = p_yx0).
    """
    # Variable index mapping: s in {0: x1, 1: x0, 2: oth}, i in {0, 1}, j in {0, 1}
    def idx(s: int, i: int, j: int) -> int:
        return s * 4 + i * 2 + j

    A: list[list[float]] = []
    b: list[float] = []

    def add_eq(vars_list: list[int], rhs: float) -> None:
        row = [0.0] * 12
        for v in vars_list:
            row[v] = 1.0
        A.append(row)
        b.append(max(0.0, float(rhs)))

    # Observational consistency constraints
    add_eq([idx(0, 1, 0), idx(0, 1, 1)], p_x1_y)
    add_eq([idx(0, 0, 0), idx(0, 0, 1)], p_x1_noy)
    add_eq([idx(1, 0, 1), idx(1, 1, 1)], p_x0_y)
    add_eq([idx(1, 0, 0), idx(1, 1, 0)], p_x0_noy)
    add_eq([idx(2, 0, 0), idx(2, 0, 1), idx(2, 1, 0), idx(2, 1, 1)], p_other_x)

    # Interventional consistency constraints
    add_eq([idx(s, 1, j) for s in (0, 1, 2) for j in (0, 1)], p_yx1)
    add_eq([idx(s, i, 1) for s in (0, 1, 2) for i in (0, 1)], p_yx0)

    # Objective: PNS = sum_s q_{1,0}^{(s)} = P(Y_{x1}=1, Y_{x0}=0)
    c_min = [0.0] * 12
    for s in (0, 1, 2):
        c_min[idx(s, 1, 0)] = 1.0
    c_max = [-v for v in c_min]

    lb = _simplex_minimize(c_min, A, b)
    ub = -_simplex_minimize(c_max, A, b)
    lb = max(0.0, min(1.0, lb))
    ub = max(lb, min(1.0, ub))
    return lb, ub


# ---------------------------------------------------------------------------
# Engine 2: Independent Full-Joint Brute-Force Enumeration Engine (Zero Deps)
# ---------------------------------------------------------------------------

class FullJointEnumerationEngine:
    """Completely independent brute-force exact inference over the full joint state space.

    Feasible and fast for small/medium networks (Asia: 2^8 = 256 states; Sachs: 3^11 = 177,147 states).
    Does NOT share any variable-elimination or graph-mutilation code with `bif_engine.CausalEngine`.
    """

    def __init__(self, network: BifNetwork, max_joint_states: int = 300_000) -> None:
        self.network = network
        total = 1
        for n in network.node_order:
            total *= len(network.nodes[n].states)
        if total > max_joint_states:
            raise ValueError(
                f"Full-joint enumeration space {total:,} exceeds limit {max_joint_states:,} for '{network.name}'."
            )
        self.total_states = total
        self._node_names = list(network.node_order)
        self._node_idx = {n: i for i, n in enumerate(self._node_names)}
        self._states = [list(network.nodes[n].states) for n in self._node_names]
        self._state_to_idx = [
            {st: si for si, st in enumerate(sts)} for sts in self._states
        ]
        # Pre-index CPTs as integer tuples for fast inner loop
        self._parent_indices: list[tuple[int, ...]] = []
        self._cpt_int: list[dict[tuple[int, ...], tuple[float, ...]]] = []
        for i, n in enumerate(self._node_names):
            node = network.nodes[n]
            p_idxs = tuple(self._node_idx[p] for p in node.parents)
            self._parent_indices.append(p_idxs)
            cmap: dict[tuple[int, ...], tuple[float, ...]] = {}
            for p_labels, probs in node.cpt.items():
                p_key = tuple(
                    self._state_to_idx[p_idxs[k]][p_labels[k]] for k in range(len(p_idxs))
                )
                cmap[p_key] = probs
            self._cpt_int.append(cmap)

        self._joint_cache: dict[tuple[tuple[str, str], ...], list[float]] = {}

    def _compute_joint(self, interventions: dict[str, str] | None = None) -> list[float]:
        """Enumerate all Prod_i |dom(X_i)| assignments in canonical order with optional do-surgery."""
        key = tuple(sorted((interventions or {}).items()))
        if key in self._joint_cache:
            return self._joint_cache[key]

        do_idx_map: dict[int, int] = {
            self._node_idx[k]: self._state_to_idx[self._node_idx[k]][v]
            for k, v in (interventions or {}).items()
        }
        n_vars = len(self._node_names)
        ranges = [
            (do_idx_map[i],) if i in do_idx_map else tuple(range(len(self._states[i])))
            for i in range(n_vars)
        ]

        # Flat strides for full space (intervened states outside do get 0.0)
        cards = [len(s) for s in self._states]
        strides = [1] * n_vars
        for i in range(n_vars - 2, -1, -1):
            strides[i] = strides[i + 1] * cards[i + 1]

        joint = [0.0] * self.total_states
        parent_indices = self._parent_indices
        cpt_int = self._cpt_int

        for assign in product(*ranges):
            p = 1.0
            for vi in range(n_vars):
                if vi in do_idx_map:
                    continue
                p_idxs = parent_indices[vi]
                if not p_idxs:
                    p *= cpt_int[vi][()][assign[vi]]
                else:
                    p_key = tuple(assign[pi] for pi in p_idxs)
                    p *= cpt_int[vi][p_key][assign[vi]]
                if p == 0.0:
                    break
            if p > 0.0:
                flat = 0
                for vi in range(n_vars):
                    flat += assign[vi] * strides[vi]
                joint[flat] = p

        self._joint_cache[key] = joint
        return joint

    def _marginalize(
        self,
        joint: list[float],
        query_vars: list[str],
        evidence: dict[str, str] | None = None,
    ) -> dict[tuple[str, ...], float]:
        n_vars = len(self._node_names)
        cards = [len(s) for s in self._states]
        strides = [1] * n_vars
        for i in range(n_vars - 2, -1, -1):
            strides[i] = strides[i + 1] * cards[i + 1]

        ev_map = {
            self._node_idx[k]: self._state_to_idx[self._node_idx[k]][v]
            for k, v in (evidence or {}).items()
        }
        q_idxs = [self._node_idx[q] for q in query_vars]
        ranges = [
            (ev_map[i],) if i in ev_map else tuple(range(cards[i]))
            for i in range(n_vars)
        ]

        acc: dict[tuple[int, ...], float] = {}
        total_mass = 0.0
        for assign in product(*ranges):
            flat = 0
            for vi in range(n_vars):
                flat += assign[vi] * strides[vi]
            val = joint[flat]
            if val == 0.0:
                continue
            q_key = tuple(assign[qi] for qi in q_idxs)
            acc[q_key] = acc.get(q_key, 0.0) + val
            total_mass += val

        if total_mass <= 0.0:
            raise ValueError(f"Zero-probability evidence in full-joint enumeration: {evidence}")

        out: dict[tuple[str, ...], float] = {}
        for idx_tup in product(*(range(cards[qi]) for qi in q_idxs)):
            lbl_tup = tuple(self._states[q_idxs[k]][idx_tup[k]] for k in range(len(q_idxs)))
            out[lbl_tup] = acc.get(idx_tup, 0.0) / total_mass
        return out

    def posterior(self, target: str, evidence: dict[str, str]) -> dict[str, float]:
        joint = self._compute_joint(None)
        dist = self._marginalize(joint, [target], evidence)
        return {k[0]: v for k, v in dist.items()}

    def intervention(self, target: str, interventions: dict[str, str]) -> dict[str, float]:
        joint_do = self._compute_joint(interventions)
        dist = self._marginalize(joint_do, [target], None)
        return {k[0]: v for k, v in dist.items()}

    def pns_bounds(
        self,
        target: str,
        target_state: str,
        cause: str,
        cause_state: str,
        alt_cause_state: str | None = None,
    ) -> tuple[float, float]:
        node_x = self.network.nodes[cause]
        node_y = self.network.nodes[target]
        if alt_cause_state is None:
            if len(node_x.states) != 2:
                raise ValueError(f"alt_cause_state required for non-binary cause '{cause}'")
            alt_cause_state = [s for s in node_x.states if s != cause_state][0]

        joint_obs = self._compute_joint(None)
        j_xy = self._marginalize(joint_obs, [cause, target], None)
        p_x1_y = j_xy[(cause_state, target_state)]
        p_x1_noy = sum(j_xy[(cause_state, ys)] for ys in node_y.states if ys != target_state)
        p_x0_y = j_xy[(alt_cause_state, target_state)]
        p_x0_noy = sum(j_xy[(alt_cause_state, ys)] for ys in node_y.states if ys != target_state)
        p_other_x = sum(
            j_xy[(xs, ys)]
            for xs in node_x.states
            if xs not in (cause_state, alt_cause_state)
            for ys in node_y.states
        )
        p_yx1 = self.intervention(target, {cause: cause_state})[target_state]
        p_yx0 = self.intervention(target, {cause: alt_cause_state})[target_state]
        return solve_li_pearl_pns_lp(
            p_x1_y=p_x1_y,
            p_x1_noy=p_x1_noy,
            p_x0_y=p_x0_y,
            p_x0_noy=p_x0_noy,
            p_other_x=p_other_x,
            p_yx1=p_yx1,
            p_yx0=p_yx0,
        )


# ---------------------------------------------------------------------------
# Engine 3: Independent pgmpy Adapter (Optional External Library)
# ---------------------------------------------------------------------------

def _try_import_pgmpy() -> dict[str, Any] | None:
    try:
        from pgmpy.readwrite import BIFReader  # type: ignore
        from pgmpy.inference import VariableElimination  # type: ignore
        from pgmpy.factors.discrete import TabularCPD  # type: ignore
        return {
            "BIFReader": BIFReader,
            "VariableElimination": VariableElimination,
            "TabularCPD": TabularCPD,
        }
    except Exception:
        return None


class PgmpyOracleEngine:
    """Independent third-party oracle backed by pgmpy BIFReader + VariableElimination."""

    def __init__(self, bif_path: Path, pgmpy_mods: dict[str, Any]) -> None:
        self._BIFReader = pgmpy_mods["BIFReader"]
        self._VariableElimination = pgmpy_mods["VariableElimination"]
        self._TabularCPD = pgmpy_mods["TabularCPD"]
        self.model = self._BIFReader(str(bif_path)).get_model()
        self.ve = self._VariableElimination(self.model)

    def _state_names(self, var: str) -> list[str]:
        cpd = self.model.get_cpds(var)
        return [str(s) for s in cpd.state_names[var]]

    def posterior(self, target: str, evidence: dict[str, str]) -> dict[str, float]:
        q = self.ve.query(variables=[target], evidence=evidence or None, show_progress=False)
        states = [str(s) for s in q.state_names[target]]
        return {st: float(q.get_value(**{target: st})) for st in states}

    def joint_xy(self, cause: str, target: str) -> dict[tuple[str, str], float]:
        q = self.ve.query(variables=[cause, target], show_progress=False)
        c_states = [str(s) for s in q.state_names[cause]]
        t_states = [str(s) for s in q.state_names[target]]
        out: dict[tuple[str, str], float] = {}
        for cs in c_states:
            for ts in t_states:
                out[(cs, ts)] = float(q.get_value(**{cause: cs, target: ts}))
        return out

    def intervention(self, target: str, interventions: dict[str, str]) -> dict[str, float]:
        m = self.model.copy()
        for var, val in interventions.items():
            for parent in list(m.get_parents(var)):
                m.remove_edge(parent, var)
            old_cpd = m.get_cpds(var)
            states = [str(s) for s in old_cpd.state_names[var]]
            m.remove_cpds(old_cpd)
            values = [[1.0 if s == val else 0.0] for s in states]
            new_cpd = self._TabularCPD(
                variable=var,
                variable_card=len(states),
                values=values,
                state_names={var: states},
            )
            m.add_cpds(new_cpd)
        ve_do = self._VariableElimination(m)
        q = ve_do.query(variables=[target], show_progress=False)
        states = [str(s) for s in q.state_names[target]]
        return {st: float(q.get_value(**{target: st})) for st in states}

    def pns_bounds(
        self,
        target: str,
        target_state: str,
        cause: str,
        cause_state: str,
        alt_cause_state: str | None = None,
    ) -> tuple[float, float]:
        x_states = self._state_names(cause)
        y_states = self._state_names(target)
        if alt_cause_state is None:
            if len(x_states) != 2:
                raise ValueError(f"alt_cause_state required for non-binary cause '{cause}'")
            alt_cause_state = [s for s in x_states if s != cause_state][0]
        j_xy = self.joint_xy(cause, target)
        p_x1_y = j_xy[(cause_state, target_state)]
        p_x1_noy = sum(j_xy[(cause_state, ys)] for ys in y_states if ys != target_state)
        p_x0_y = j_xy[(alt_cause_state, target_state)]
        p_x0_noy = sum(j_xy[(alt_cause_state, ys)] for ys in y_states if ys != target_state)
        p_other_x = sum(
            j_xy[(xs, ys)]
            for xs in x_states
            if xs not in (cause_state, alt_cause_state)
            for ys in y_states
        )
        p_yx1 = self.intervention(target, {cause: cause_state})[target_state]
        p_yx0 = self.intervention(target, {cause: alt_cause_state})[target_state]
        return solve_li_pearl_pns_lp(
            p_x1_y=p_x1_y,
            p_x1_noy=p_x1_noy,
            p_x0_y=p_x0_y,
            p_x0_noy=p_x0_noy,
            p_other_x=p_other_x,
            p_yx1=p_yx1,
            p_yx0=p_yx0,
        )


# ---------------------------------------------------------------------------
# Engine 4: Independent pyAgrum Adapter (Optional External Library)
# ---------------------------------------------------------------------------

def _try_import_pyagrum() -> Any | None:
    try:
        import pyagrum as gum  # type: ignore[import-not-found]
        return gum
    except Exception:
        try:
            import pyAgrum as gum  # type: ignore[import-not-found]
            return gum
        except Exception:
            return None


class PyAgrumOracleEngine:
    """Independent third-party oracle backed by pyAgrum C++ LazyPropagation."""

    def __init__(self, bif_path: Path, gum: Any) -> None:
        self._gum = gum
        self.bn = gum.loadBN(str(bif_path))

    def _state_names(self, var: str) -> list[str]:
        return list(self.bn.variable(var).labels())

    def posterior(self, target: str, evidence: dict[str, str]) -> dict[str, float]:
        ie = self._gum.LazyPropagation(self.bn)
        if evidence:
            ie.setEvidence(evidence)
        ie.makeInference()
        post = ie.posterior(target)
        labels = self._state_names(target)
        return {lbl: float(post[i]) for i, lbl in enumerate(labels)}

    def joint_xy(self, cause: str, target: str) -> dict[tuple[str, str], float]:
        ie = self._gum.LazyPropagation(self.bn)
        ie.addJointTarget({cause, target})
        ie.makeInference()
        jp = ie.jointPosterior({cause, target})
        c_states = self._state_names(cause)
        t_states = self._state_names(target)
        out: dict[tuple[str, str], float] = {}
        inst = self._gum.Instantiation(jp)
        for cs in c_states:
            for ts in t_states:
                inst.chgVal(cause, cs)
                inst.chgVal(target, ts)
                out[(cs, ts)] = float(jp.get(inst))
        return out

    def intervention(self, target: str, interventions: dict[str, str]) -> dict[str, float]:
        bn_do = self._gum.BayesNet(self.bn)
        for var, val in interventions.items():
            vid = bn_do.idFromName(var)
            for pid in list(bn_do.parents(vid)):
                bn_do.eraseArc(pid, vid)
            labels = list(bn_do.variable(vid).labels())
            bn_do.cpt(vid).fillWith([1.0 if lbl == val else 0.0 for lbl in labels])
        ie = self._gum.LazyPropagation(bn_do)
        ie.makeInference()
        post = ie.posterior(target)
        labels = list(bn_do.variable(target).labels())
        return {lbl: float(post[i]) for i, lbl in enumerate(labels)}

    def pns_bounds(
        self,
        target: str,
        target_state: str,
        cause: str,
        cause_state: str,
        alt_cause_state: str | None = None,
    ) -> tuple[float, float]:
        x_states = self._state_names(cause)
        y_states = self._state_names(target)
        if alt_cause_state is None:
            if len(x_states) != 2:
                raise ValueError(f"alt_cause_state required for non-binary cause '{cause}'")
            alt_cause_state = [s for s in x_states if s != cause_state][0]
        j_xy = self.joint_xy(cause, target)
        p_x1_y = j_xy[(cause_state, target_state)]
        p_x1_noy = sum(j_xy[(cause_state, ys)] for ys in y_states if ys != target_state)
        p_x0_y = j_xy[(alt_cause_state, target_state)]
        p_x0_noy = sum(j_xy[(alt_cause_state, ys)] for ys in y_states if ys != target_state)
        p_other_x = sum(
            j_xy[(xs, ys)]
            for xs in x_states
            if xs not in (cause_state, alt_cause_state)
            for ys in y_states
        )
        p_yx1 = self.intervention(target, {cause: cause_state})[target_state]
        p_yx0 = self.intervention(target, {cause: alt_cause_state})[target_state]
        return solve_li_pearl_pns_lp(
            p_x1_y=p_x1_y,
            p_x1_noy=p_x1_noy,
            p_x0_y=p_x0_y,
            p_x0_noy=p_x0_noy,
            p_other_x=p_other_x,
            p_yx1=p_yx1,
            p_yx0=p_yx0,
        )


# ---------------------------------------------------------------------------
# Suite Certification Orchestrator
# ---------------------------------------------------------------------------

def _eval_task_on_engine(engine: Any, engine_name: str, task: dict[str, Any]) -> dict[str, Any]:
    ramo = task["ramo"]
    tvar = task["target_variable"]
    tstate = task["target_state"]
    ev = task.get("evidence") or {}
    interv = task.get("intervention") or {}
    contrast = task.get("contrast_state") or None

    if ramo == "cond_prob":
        prob = float(engine.posterior(tvar, ev)[tstate])
        return {"probability": prob}
    if ramo == "inter":
        prob = float(engine.intervention(tvar, interv)[tstate])
        return {"probability": prob}
    if ramo == "coherence":
        prob = float(engine.posterior(tvar, ev)[tstate])
        dec = "compatible" if prob >= CausalEngine.COHERENCE_THRESHOLD else "non_compatibile"
        return {"probability": prob, "decision": dec}
    if ramo == "counterfactual":
        cause_map = interv or ev
        ck, cv = next(iter(cause_map.items()))
        if engine_name == "exact_ve":
            b = engine.counterfactual_bounds(tvar, tstate, ck, cv, alt_cause_state=contrast)
            return {"lower": float(b["lower"]), "upper": float(b["upper"])}
        lo, hi = engine.pns_bounds(tvar, tstate, ck, cv, alt_cause_state=contrast)
        return {"lower": float(lo), "upper": float(hi)}
    raise ValueError(f"Unsupported ramo '{ramo}'")


def _compare_to_expected(got: dict[str, Any], task: dict[str, Any], tol: float) -> tuple[float, str | None]:
    ramo = task["ramo"]
    if ramo == "counterfactual":
        exp_lo = float(task["expected_lower"])
        exp_hi = float(task["expected_upper"])
        err = max(abs(got["lower"] - exp_lo), abs(got["upper"] - exp_hi))
        if err > tol:
            return err, f"bounds [{got['lower']:.6f}, {got['upper']:.6f}] vs [{exp_lo:.6f}, {exp_hi:.6f}] (err={err:.3e})"
        return err, None
    exp_p = float(task["expected_probability"])
    err = abs(got["probability"] - exp_p)
    if ramo == "coherence" and got.get("decision") != task.get("expected_decision"):
        return err, f"decision {got.get('decision')} != {task.get('expected_decision')}"
    if err > tol:
        return err, f"prob {got['probability']:.6f} vs {exp_p:.6f} (err={err:.3e})"
    return err, None


def _load_suite_records(suite_id: str) -> tuple[Path, Path, list[dict[str, Any]], float]:
    if suite_id == "asia_bnlearn":
        bn_dir = DATA_ROOT / "bnlearn"
        doc = json.loads((bn_dir / "asia_benchmark.json").read_text(encoding="utf-8"))
        return bn_dir / "asia.bif", bn_dir / "asia_perturbed.bif", doc["tasks"], 1e-6
    if suite_id == "sachs_bnlearn":
        bn_dir = DATA_ROOT / "bnlearn"
        doc = json.loads((bn_dir / "sachs_benchmark.json").read_text(encoding="utf-8"))
        return bn_dir / "sachs.bif", bn_dir / "sachs_perturbed.bif", doc["tasks"], 1e-6
    if suite_id == "insurance_161":
        ins_dir = DATA_ROOT / "insurance"
        tasks: list[dict[str, Any]] = []
        with open(ins_dir / "benchmark_161.csv", "r", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                tasks.append({
                    "task_id": row["task_id"],
                    "ramo": row["ramo"],
                    "evidence": json.loads(row["evidence_json"]) if row["evidence_json"] else {},
                    "intervention": json.loads(row["intervention_json"]) if row["intervention_json"] else {},
                    "contrast_state": (row.get("contrast_state") or "").strip() or None,
                    "target_variable": row["target_variable"],
                    "target_state": row["target_state"],
                    "expected_probability": float(row["expected_probability"]) if row["expected_probability"] else None,
                    "expected_lower": float(row["expected_lower"]) if row["expected_lower"] else None,
                    "expected_upper": float(row["expected_upper"]) if row["expected_upper"] else None,
                    "expected_decision": row["expected_decision"] or None,
                    "network_variant": "perturbed" if "perturbato" in row["rete"] else "base",
                })
        # Insurance CSV rounds counterfactual bounds to 4 decimals (half-ULP = 5e-5)
        return ins_dir / "insurance_grafo.bif", ins_dir / "insurance_grafo_perturbato.bif", tasks, 5.1e-5
    raise ValueError(f"Unknown suite_id '{suite_id}'")


def certify_suite_independently(
    suite_id: str,
    *,
    tol: float | None = None,
    include_full_joint: bool = True,
    require_external: bool = False,
) -> dict[str, Any]:
    """Cross-verify every task in a suite across all available independent engines."""
    base_bif, pert_bif, tasks, default_tol = _load_suite_records(suite_id)
    eff_tol = default_tol if tol is None else tol

    base_net = load_bif_file(base_bif)
    pert_net = load_bif_file(pert_bif)

    engines_base: dict[str, Any] = {
        "exact_ve": CausalEngine(base_net, prefer_pyagrum=False),
    }
    engines_pert: dict[str, Any] = {
        "exact_ve": CausalEngine(pert_net, prefer_pyagrum=False),
    }

    if include_full_joint:
        try:
            engines_base["full_joint_enum"] = FullJointEnumerationEngine(base_net)
            engines_pert["full_joint_enum"] = FullJointEnumerationEngine(pert_net)
        except ValueError:
            # Expected for 27-node Insurance (> 10^12 joint states); always active for Asia (256) and Sachs (177,147)
            pass

    pgmpy_mods = _try_import_pgmpy()
    if pgmpy_mods is not None:
        engines_base["pgmpy"] = PgmpyOracleEngine(base_bif, pgmpy_mods)
        engines_pert["pgmpy"] = PgmpyOracleEngine(pert_bif, pgmpy_mods)
    elif require_external:
        raise RuntimeError("External engine 'pgmpy' is required (--require-external) but not installed.")

    gum = _try_import_pyagrum()
    if gum is not None:
        engines_base["pyagrum"] = PyAgrumOracleEngine(base_bif, gum)
        engines_pert["pyagrum"] = PyAgrumOracleEngine(pert_bif, gum)
    elif require_external:
        raise RuntimeError(
            "External engine 'pyagrum' (pyAgrum) is required (--require-external) but not installed."
        )

    engine_names = list(engines_base.keys())
    per_engine_max_err: dict[str, float] = {e: 0.0 for e in engine_names}
    per_engine_mismatches: dict[str, list[dict[str, Any]]] = {e: [] for e in engine_names}
    pairwise_max_diff: dict[str, float] = {}

    for task in tasks:
        variant = task.get("network_variant", "base")
        eng_map = engines_pert if variant == "perturbed" else engines_base
        outputs: dict[str, dict[str, Any]] = {}
        task_tol = eff_tol if task["ramo"] == "counterfactual" else min(eff_tol, 1e-6)

        for ename, eng in eng_map.items():
            res = _eval_task_on_engine(eng, ename, task)
            outputs[ename] = res
            err, reason = _compare_to_expected(res, task, task_tol)
            if err > per_engine_max_err[ename]:
                per_engine_max_err[ename] = err
            if reason is not None:
                per_engine_mismatches[ename].append({
                    "task_id": task["task_id"],
                    "ramo": task["ramo"],
                    "reason": reason,
                })

        # Direct engine-to-engine agreement (stricter than CSV rounding: 1e-8)
        for i in range(len(engine_names)):
            for j in range(i + 1, len(engine_names)):
                ea, eb = engine_names[i], engine_names[j]
                oa, ob = outputs[ea], outputs[eb]
                if task["ramo"] == "counterfactual":
                    diff = max(abs(oa["lower"] - ob["lower"]), abs(oa["upper"] - ob["upper"]))
                else:
                    diff = abs(oa["probability"] - ob["probability"])
                pair_key = f"{ea}__vs__{eb}"
                if diff > pairwise_max_diff.get(pair_key, 0.0):
                    pairwise_max_diff[pair_key] = diff
                if diff > 1e-7:
                    per_engine_mismatches[eb].append({
                        "task_id": task["task_id"],
                        "ramo": task["ramo"],
                        "reason": f"cross-engine divergence {ea} vs {eb}: {diff:.3e}",
                    })

    all_ok = all(len(v) == 0 for v in per_engine_mismatches.values())
    return {
        "suite_id": suite_id,
        "tasks_checked": len(tasks),
        "engines_verified": engine_names,
        "external_engines_available": {
            "pgmpy": pgmpy_mods is not None,
            "pyagrum": gum is not None,
        },
        "base_bif_sha256": base_net.sha256,
        "perturbed_bif_sha256": pert_net.sha256,
        "per_engine_max_abs_error": per_engine_max_err,
        "pairwise_engine_max_diff": pairwise_max_diff,
        "mismatches": per_engine_mismatches,
        "certified": all_ok,
    }


def verify_bnlearn_manifest() -> dict[str, Any]:
    """Verify SHA-256 integrity of mudilab_sut/data/bnlearn/manifest.json."""
    bn_dir = DATA_ROOT / "bnlearn"
    manifest_path = bn_dir / "manifest.json"
    if not manifest_path.exists():
        return {"ok": False, "error": "bnlearn/manifest.json not found"}
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    mismatches: list[str] = []
    for fname, meta in manifest.get("files", {}).items():
        fpath = bn_dir / fname
        if not fpath.exists():
            mismatches.append(f"missing:{fname}")
            continue
        actual = hashlib.sha256(fpath.read_bytes()).hexdigest()
        if actual != meta.get("sha256"):
            mismatches.append(f"sha256_mismatch:{fname}")
    return {
        "ok": len(mismatches) == 0,
        "schema_version": manifest.get("schema_version"),
        "pns_nonbinary_policy": manifest.get("pns_nonbinary_policy"),
        "checked_files": len(manifest.get("files", {})),
        "mismatches": mismatches,
    }


def certify_all_suites(
    suites: list[str] | None = None,
    *,
    require_external: bool = False,
) -> dict[str, Any]:
    target_suites = suites or ["asia_bnlearn", "sachs_bnlearn", "insurance_161"]
    reports = {
        sid: certify_suite_independently(sid, require_external=require_external)
        for sid in target_suites
    }
    manifest_check = verify_bnlearn_manifest()
    all_certified = manifest_check["ok"] and all(r["certified"] for r in reports.values())
    return {
        "all_certified": all_certified,
        "require_external": require_external,
        "bnlearn_manifest": manifest_check,
        "suites": reports,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Independent 4-engine oracle certifier for NCAS Bayesian Network suites."
    )
    parser.add_argument(
        "--suites",
        nargs="+",
        default=["asia_bnlearn", "sachs_bnlearn", "insurance_161"],
        help="Suites to certify (default: asia_bnlearn sachs_bnlearn insurance_161)",
    )
    parser.add_argument(
        "--require-external",
        action="store_true",
        help="Fail closed if pgmpy or pyAgrum are not installed.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Print full JSON report to stdout.",
    )
    args = parser.parse_args(argv)

    summary = certify_all_suites(args.suites, require_external=args.require_external)
    if args.json:
        print(json.dumps(summary, indent=2))
    else:
        print(f"bnlearn manifest: {'OK' if summary['bnlearn_manifest']['ok'] else 'FAILED'} "
              f"({summary['bnlearn_manifest'].get('checked_files', 0)} files)")
        for sid, rep in summary["suites"].items():
            engines = ", ".join(rep["engines_verified"])
            max_pair = max(rep["pairwise_engine_max_diff"].values(), default=0.0)
            status = "CERTIFIED" if rep["certified"] else "FAILED"
            print(
                f"  [{status}] {sid}: {rep['tasks_checked']} tasks | engines=[{engines}] | "
                f"max_cross_engine_diff={max_pair:.3e}"
            )
            if not rep["certified"]:
                for ename, errs in rep["mismatches"].items():
                    if errs:
                        print(f"    {ename} mismatches ({len(errs)}): {errs[:3]}")
    return 0 if summary["all_certified"] else 1


if __name__ == "__main__":
    sys.exit(main())
