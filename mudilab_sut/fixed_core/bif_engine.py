"""Dual-backend exact causal inference engine on standard BIF Bayesian Networks.

Supports:
1. Native `pyagrum` backend when installed on the host.
2. Zero-dependency exact Variable Elimination + structural `do()` graph mutilation
   + Tian-Pearl counterfactual bounds directly on `.bif` files (exact match with pyAgrum).
"""
from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
from itertools import product
import math
from pathlib import Path
import random
import re
from typing import Any

try:
    import pyagrum as _gum  # type: ignore[import-not-found]
    HAS_PYAGRUM = True
except Exception:
    _gum = None
    HAS_PYAGRUM = False


@dataclass(frozen=True)
class BifNode:
    name: str
    states: tuple[str, ...]
    parents: tuple[str, ...]
    # Flattened CPT table in row-major order over (parent_0, ..., parent_{k-1}, self_state)
    cpt: dict[tuple[str, ...], tuple[float, ...]]


@dataclass
class BifNetwork:
    name: str
    nodes: dict[str, BifNode]
    node_order: list[str]
    sha256: str
    source_path: str | None = None

    @property
    def arcs(self) -> list[tuple[str, str]]:
        out: list[tuple[str, str]] = []
        for child in self.node_order:
            for parent in self.nodes[child].parents:
                out.append((parent, child))
        return out

    def describe_compact(self) -> str:
        lines = [f"Network: {self.name} ({len(self.node_order)} nodes, {len(self.arcs)} arcs)"]
        for idx, n in enumerate(self.node_order):
            node = self.nodes[n]
            p_str = f" <- [{', '.join(node.parents)}]" if node.parents else ""
            lines.append(f"{idx}. {n}: {', '.join(node.states)}{p_str}")
        return "\n".join(lines)


@dataclass
class NetworkCertification:
    network_name: str
    sha256: str
    node_count: int
    arc_count: int
    is_acyclic: bool
    cpt_valid: bool
    status: str  # "CERTIFIED" | "NEEDS_REVIEW"
    issues: list[str] = field(default_factory=list)
    engine_backend: str = "exact_ve"


def _strip_comments(text: str) -> str:
    text = re.sub(r"//[^\n]*", "", text)
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return text


def parse_bif_text(text: str, source_path: str | None = None) -> BifNetwork:
    raw_bytes = text.replace("\r\n", "\n").encode("utf-8")
    sha256 = hashlib.sha256(raw_bytes).hexdigest()
    cleaned = _strip_comments(text)

    net_match = re.search(r"\bnetwork\s+([^\s{]+)", cleaned)
    net_name = net_match.group(1) if net_match else "unknown"

    node_order: list[str] = []
    states_map: dict[str, tuple[str, ...]] = {}
    var_pattern = re.compile(
        r"\bvariable\s+([^\s{]+)\s*\{[^}]*?type\s+discrete\s*\[\s*\d+\s*\]\s*\{([^}]+)\}\s*;",
        re.S,
    )
    for m in var_pattern.finditer(cleaned):
        vname = m.group(1).strip().strip('"')
        raw_states = [s.strip().strip('"') for s in m.group(2).split(",") if s.strip()]
        node_order.append(vname)
        states_map[vname] = tuple(raw_states)

    parents_map: dict[str, tuple[str, ...]] = {n: () for n in node_order}
    cpt_map: dict[str, dict[tuple[str, ...], tuple[float, ...]]] = {n: {} for n in node_order}

    prob_pattern = re.compile(r"\bprobability\s*\(\s*([^)]+?)\s*\)\s*\{([^}]*)\}", re.S)
    for m in prob_pattern.finditer(cleaned):
        header = m.group(1).strip()
        body = m.group(2).strip()
        if "|" in header:
            child_part, parents_part = header.split("|", 1)
            child = child_part.strip().strip('"')
            parents = tuple(p.strip().strip('"') for p in parents_part.split(",") if p.strip())
        else:
            child = header.strip().strip('"')
            parents = ()

        if child not in states_map:
            continue
        parents_map[child] = parents
        n_states = len(states_map[child])
        table: dict[tuple[str, ...], tuple[float, ...]] = {}

        if not parents:
            tbl_match = re.search(r"\btable\s+([^;]+);", body, re.S)
            if tbl_match:
                vals = [float(x) for x in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", tbl_match.group(1))]
                table[()] = tuple(vals[:n_states])
        else:
            default_vals: tuple[float, ...] | None = None
            def_match = re.search(r"\bdefault\s+([^;]+);", body, re.S)
            if def_match:
                vals = [float(x) for x in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", def_match.group(1))]
                default_vals = tuple(vals[:n_states])

            # Check if flat `table ...;` syntax is used for conditional distribution
            tbl_match = re.search(r"\btable\s+([^;]+);", body, re.S)
            if tbl_match and "(" not in body:
                all_vals = [float(x) for x in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", tbl_match.group(1))]
                parent_combos = list(product(*(states_map[p] for p in parents)))
                for idx, combo in enumerate(parent_combos):
                    start = idx * n_states
                    table[combo] = tuple(all_vals[start : start + n_states])
            else:
                row_pattern = re.compile(r"\(\s*([^)]+?)\s*\)\s*([^;]+);")
                for rm in row_pattern.finditer(body):
                    pvals = tuple(x.strip().strip('"') for x in rm.group(1).split(",") if x.strip())
                    probs = tuple(float(x) for x in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", rm.group(2)))
                    table[pvals] = probs[:n_states]

            if default_vals is not None:
                for combo in product(*(states_map[p] for p in parents)):
                    if combo not in table:
                        table[combo] = default_vals

        cpt_map[child] = table

    nodes = {
        n: BifNode(name=n, states=states_map[n], parents=parents_map[n], cpt=cpt_map[n])
        for n in node_order
    }
    return BifNetwork(
        name=net_name,
        nodes=nodes,
        node_order=node_order,
        sha256=sha256,
        source_path=source_path,
    )


_BIF_FILE_CACHE: dict[tuple[str, int, int], BifNetwork] = {}


def load_bif_file(path: str | Path) -> BifNetwork:
    p = Path(path).resolve()
    st = p.stat()
    cache_key = (str(p), st.st_mtime_ns, st.st_size)
    cached = _BIF_FILE_CACHE.get(cache_key)
    if cached is not None:
        return cached
    raw = p.read_bytes()
    canonical_raw = raw.replace(b"\r\n", b"\n")
    text = canonical_raw.decode("utf-8", errors="replace")
    net = parse_bif_text(text, source_path=str(p))
    # Preserve cross-platform LF-canonical file byte hash (identical on Linux/macOS/Windows)
    net.sha256 = hashlib.sha256(canonical_raw).hexdigest()
    _BIF_FILE_CACHE[cache_key] = net
    return net


def certify_bif_network(net: BifNetwork, tol: float = 1e-4) -> NetworkCertification:
    issues: list[str] = []

    # 1. DAG acyclicity check (Kahn's topological sort)
    indegree = {n: 0 for n in net.node_order}
    children: dict[str, list[str]] = {n: [] for n in net.node_order}
    for child in net.node_order:
        for p in net.nodes[child].parents:
            if p not in net.nodes:
                issues.append(f"Parent '{p}' of '{child}' is not declared in variables.")
            else:
                indegree[child] += 1
                children[p].append(child)

    queue = [n for n, d in indegree.items() if d == 0]
    visited = 0
    while queue:
        u = queue.pop(0)
        visited += 1
        for v in children[u]:
            indegree[v] -= 1
            if indegree[v] == 0:
                queue.append(v)
    is_acyclic = visited == len(net.node_order)
    if not is_acyclic:
        issues.append("Graph contains a directed cycle (not a valid DAG).")

    # 2. CPT completeness & simplex sum-to-1 check
    cpt_valid = True
    for n in net.node_order:
        node = net.nodes[n]
        if len(node.states) < 2:
            cpt_valid = False
            issues.append(f"Variable '{n}' has fewer than 2 discrete states.")
            continue
        expected_combos = list(product(*(net.nodes[p].states for p in node.parents))) if node.parents else [()]
        for combo in expected_combos:
            row = node.cpt.get(combo)
            if row is None or len(row) != len(node.states):
                cpt_valid = False
                issues.append(f"Missing or incomplete CPT row for '{n}' | {combo}.")
                break
            if any(v < -1e-9 or v > 1.0 + 1e-9 or math.isnan(v) for v in row):
                cpt_valid = False
                issues.append(f"Out-of-range probability in '{n}' | {combo}: {row}.")
                break
            s = sum(row)
            if abs(s - 1.0) > tol:
                cpt_valid = False
                issues.append(f"CPT row sum != 1 for '{n}' | {combo}: sum={s:.6f}.")
                break

    status = "CERTIFIED" if (is_acyclic and cpt_valid and not issues and len(net.node_order) > 0) else "NEEDS_REVIEW"
    return NetworkCertification(
        network_name=net.name,
        sha256=net.sha256,
        node_count=len(net.node_order),
        arc_count=len(net.arcs),
        is_acyclic=is_acyclic,
        cpt_valid=cpt_valid,
        status=status,
        issues=issues,
        engine_backend="pyagrum" if HAS_PYAGRUM else "exact_ve",
    )


def certify_bif_file(path: str | Path) -> tuple[BifNetwork, NetworkCertification]:
    net = load_bif_file(path)
    return net, certify_bif_network(net)


def serialize_bif(net: BifNetwork) -> str:
    lines: list[str] = [f"network {net.name} {{", "}"]
    for n in net.node_order:
        node = net.nodes[n]
        states_str = ", ".join(node.states)
        lines.append(f"variable {n} {{")
        lines.append(f"  type discrete [ {len(node.states)} ] {{ {states_str} }};")
        lines.append("}")
    for n in net.node_order:
        node = net.nodes[n]
        if not node.parents:
            row = node.cpt[()]
            probs = ", ".join(f"{v:.8f}" for v in row)
            lines.append(f"probability ( {n} ) {{")
            lines.append(f"  table {probs};")
            lines.append("}")
        else:
            p_str = ", ".join(node.parents)
            lines.append(f"probability ( {n} | {p_str} ) {{")
            for combo in product(*(net.nodes[p].states for p in node.parents)):
                row = node.cpt[combo]
                c_str = ", ".join(combo)
                probs = ", ".join(f"{v:.8f}" for v in row)
                lines.append(f"  ({c_str}) {probs};")
            lines.append("}")
    return "\n".join(lines) + "\n"


def perturb_bif_network(net: BifNetwork, seed: int = 7) -> BifNetwork:
    """Create an anti-memorization perturbed BIF keeping DAG structure with Dirichlet(1) CPTs."""
    rng = random.Random(seed)
    new_nodes: dict[str, BifNode] = {}
    for n in net.node_order:
        node = net.nodes[n]
        k = len(node.states)
        new_cpt: dict[tuple[str, ...], tuple[float, ...]] = {}
        combos = list(product(*(net.nodes[p].states for p in node.parents))) if node.parents else [()]
        for combo in combos:
            raw = [-math.log(max(rng.random(), 1e-12)) for _ in range(k)]
            total = sum(raw)
            norm = [round(v / total, 8) for v in raw]
            # Fix rounding drift on largest element
            diff = round(1.0 - sum(norm), 8)
            max_i = max(range(k), key=lambda idx: norm[idx])
            norm[max_i] = round(norm[max_i] + diff, 8)
            new_cpt[combo] = tuple(norm)
        new_nodes[n] = BifNode(name=n, states=node.states, parents=node.parents, cpt=new_cpt)

    perturbed = BifNetwork(
        name=f"{net.name}_perturbed_seed{seed}",
        nodes=new_nodes,
        node_order=list(net.node_order),
        sha256="",
    )
    text = serialize_bif(perturbed)
    return parse_bif_text(text)


# ---------------------------------------------------------------------------
# Pure-Python Exact Variable Elimination (Factor operations)
# ---------------------------------------------------------------------------

class _Factor:
    __slots__ = ("variables", "card", "values")

    def __init__(self, variables: tuple[str, ...], card: tuple[int, ...], values: list[float]) -> None:
        self.variables = variables
        self.card = card
        self.values = values

    def restrict(self, var: str, state_idx: int) -> "_Factor":
        if var not in self.variables:
            return self
        pos = self.variables.index(var)
        new_vars = self.variables[:pos] + self.variables[pos + 1 :]
        new_card = self.card[:pos] + self.card[pos + 1 :]
        stride = 1
        for c in self.card[pos + 1 :]:
            stride *= c
        block = stride * self.card[pos]
        new_vals: list[float] = []
        for base in range(0, len(self.values), block):
            start = base + state_idx * stride
            new_vals.extend(self.values[start : start + stride])
        return _Factor(new_vars, new_card, new_vals)

    def sum_out(self, var: str) -> "_Factor":
        if var not in self.variables:
            return self
        pos = self.variables.index(var)
        new_vars = self.variables[:pos] + self.variables[pos + 1 :]
        new_card = self.card[:pos] + self.card[pos + 1 :]
        stride = 1
        for c in self.card[pos + 1 :]:
            stride *= c
        dim = self.card[pos]
        block = stride * dim
        new_vals: list[float] = []
        for base in range(0, len(self.values), block):
            for offset in range(stride):
                acc = 0.0
                idx = base + offset
                for _ in range(dim):
                    acc += self.values[idx]
                    idx += stride
                new_vals.append(acc)
        return _Factor(new_vars, new_card, new_vals)

    @staticmethod
    def multiply(a: "_Factor", b: "_Factor") -> "_Factor":
        if not a.variables:
            s = a.values[0]
            return _Factor(b.variables, b.card, [v * s for v in b.values])
        if not b.variables:
            s = b.values[0]
            return _Factor(a.variables, a.card, [v * s for v in a.values])

        out_vars = list(a.variables)
        out_card = list(a.card)
        b_map: list[int] = []
        for vb, cb in zip(b.variables, b.card):
            if vb in out_vars:
                b_map.append(out_vars.index(vb))
            else:
                b_map.append(len(out_vars))
                out_vars.append(vb)
                out_card.append(cb)

        n_out = len(out_vars)
        total = 1
        for c in out_card:
            total *= c

        a_strides = [1] * len(a.variables)
        for i in range(len(a.variables) - 2, -1, -1):
            a_strides[i] = a_strides[i + 1] * a.card[i + 1]

        b_strides = [1] * len(b.variables)
        for i in range(len(b.variables) - 2, -1, -1):
            b_strides[i] = b_strides[i + 1] * b.card[i + 1]

        out_strides = [1] * n_out
        for i in range(n_out - 2, -1, -1):
            out_strides[i] = out_strides[i + 1] * out_card[i + 1]

        # Precompute stride contributions in a and b for each output axis
        axis_a_stride = [0] * n_out
        for i in range(len(a.variables)):
            axis_a_stride[i] = a_strides[i]
        axis_b_stride = [0] * n_out
        for i, out_ax in enumerate(b_map):
            axis_b_stride[out_ax] = b_strides[i]

        vals = [0.0] * total
        a_vals = a.values
        b_vals = b.values

        # Odometer iteration avoids division/modulo in inner loop
        coords = [0] * n_out
        idx_a = 0
        idx_b = 0
        for flat in range(total):
            vals[flat] = a_vals[idx_a] * b_vals[idx_b]
            for ax in range(n_out - 1, -1, -1):
                coords[ax] += 1
                idx_a += axis_a_stride[ax]
                idx_b += axis_b_stride[ax]
                if coords[ax] < out_card[ax]:
                    break
                coords[ax] = 0
                idx_a -= out_card[ax] * axis_a_stride[ax]
                idx_b -= out_card[ax] * axis_b_stride[ax]

        return _Factor(tuple(out_vars), tuple(out_card), vals)


def _ancestors_of(net: BifNetwork, seeds: set[str]) -> set[str]:
    visited: set[str] = set()
    stack = list(seeds)
    while stack:
        v = stack.pop()
        if v in visited or v not in net.nodes:
            continue
        visited.add(v)
        for p in net.nodes[v].parents:
            if p not in visited:
                stack.append(p)
    return visited


def _node_to_factor(net: BifNetwork, node_name: str) -> _Factor:
    node = net.nodes[node_name]
    variables = node.parents + (node_name,)
    card = tuple(len(net.nodes[v].states) for v in variables)
    values: list[float] = []
    if not node.parents:
        values.extend(node.cpt[()])
    else:
        for combo in product(*(net.nodes[p].states for p in node.parents)):
            values.extend(node.cpt[combo])
    return _Factor(variables, card, values)


def _ve_posterior(
    net: BifNetwork,
    query_vars: list[str],
    evidence: dict[str, str],
) -> tuple[dict[tuple[str, ...], float], float]:
    """Exact Variable Elimination returning (joint_posterior_dict, p_evidence)."""
    for q in query_vars:
        if q not in net.nodes:
            raise KeyError(f"Unknown query variable '{q}' in network '{net.name}'.")
    ev_idx: dict[str, int] = {}
    for k, v in evidence.items():
        if k not in net.nodes:
            raise KeyError(f"Unknown evidence variable '{k}' in network '{net.name}'.")
        states = net.nodes[k].states
        if v not in states:
            raise ValueError(f"Invalid state '{v}' for variable '{k}'; allowed: {list(states)}.")
        ev_idx[k] = states.index(v)

    # Barren-node pruning: only ancestors of query U evidence affect posterior
    relevant = _ancestors_of(net, set(query_vars) | set(evidence.keys()))

    factors: list[_Factor] = []
    for n in relevant:
        f = _node_to_factor(net, n)
        for ev_var, s_idx in ev_idx.items():
            if ev_var in f.variables:
                f = f.restrict(ev_var, s_idx)
        factors.append(f)

    # Eliminate hidden variables using min-fill / min-product-size heuristic
    hidden = [v for v in relevant if v not in query_vars and v not in ev_idx]
    while hidden:
        best_var = None
        best_cost = None
        for v in hidden:
            involving = [f for f in factors if v in f.variables]
            scope: dict[str, int] = {}
            for f in involving:
                for fv, fc in zip(f.variables, f.card):
                    scope[fv] = fc
            cost = 1
            for c in scope.values():
                cost *= c
            if best_cost is None or cost < best_cost:
                best_cost = cost
                best_var = v

        assert best_var is not None
        hidden.remove(best_var)
        involving = [f for f in factors if best_var in f.variables]
        factors = [f for f in factors if best_var not in f.variables]
        if not involving:
            continue
        prod_f = involving[0]
        for nxt in involving[1:]:
            prod_f = _Factor.multiply(prod_f, nxt)
        summed = prod_f.sum_out(best_var)
        factors.append(summed)

    if not factors:
        joint = _Factor((), (), [1.0])
    else:
        joint = factors[0]
        for nxt in factors[1:]:
            joint = _Factor.multiply(joint, nxt)

    # Include any query variables that were fixed by evidence
    for q in query_vars:
        if q not in joint.variables and q in ev_idx:
            states = net.nodes[q].states
            one_hot = [1.0 if i == ev_idx[q] else 0.0 for i in range(len(states))]
            joint = _Factor.multiply(joint, _Factor((q,), (len(states),), one_hot))

    # Reorder axes to match query_vars
    z = sum(joint.values)
    if z <= 0.0:
        raise ValueError(f"Zero probability evidence (impossible/inconsistent evidence): {evidence}")

    dist: dict[tuple[str, ...], float] = {}
    q_states = [net.nodes[q].states for q in query_vars]
    axis_pos = [joint.variables.index(q) for q in query_vars]
    j_strides = [1] * len(joint.variables)
    for i in range(len(joint.variables) - 2, -1, -1):
        j_strides[i] = j_strides[i + 1] * joint.card[i + 1]

    for idx_tuple in product(*(range(len(s)) for s in q_states)):
        flat = 0
        for q_i, state_i in enumerate(idx_tuple):
            flat += state_i * j_strides[axis_pos[q_i]]
        label_tuple = tuple(q_states[q_i][state_i] for q_i, state_i in enumerate(idx_tuple))
        dist[label_tuple] = joint.values[flat] / z

    return dist, z


def _mutilate_for_do(net: BifNetwork, interventions: dict[str, str]) -> BifNetwork:
    """Pearl structural surgery G_{\\bar{X}}: remove incoming arcs to X and set point-mass CPT."""
    new_nodes: dict[str, BifNode] = {}
    for n in net.node_order:
        node = net.nodes[n]
        if n in interventions:
            val = interventions[n]
            if val not in node.states:
                raise ValueError(f"Invalid intervention state '{val}' for '{n}'; allowed: {list(node.states)}.")
            point = tuple(1.0 if s == val else 0.0 for s in node.states)
            new_nodes[n] = BifNode(name=n, states=node.states, parents=(), cpt={(): point})
        else:
            new_nodes[n] = node
    return BifNetwork(
        name=f"{net.name}_do",
        nodes=new_nodes,
        node_order=list(net.node_order),
        sha256=net.sha256,
        source_path=net.source_path,
    )


class CausalEngine:
    """Unified exact causal engine with optional native pyAgrum acceleration."""

    COHERENCE_THRESHOLD = 0.60

    def __init__(self, network: BifNetwork, prefer_pyagrum: bool = True) -> None:
        self.network = network
        self.use_pyagrum = bool(prefer_pyagrum and HAS_PYAGRUM and network.source_path)
        self._gum_bn: Any = None
        if self.use_pyagrum and _gum is not None and network.source_path:
            try:
                self._gum_bn = _gum.loadBN(network.source_path)
            except Exception:
                self.use_pyagrum = False

    @property
    def backend_name(self) -> str:
        return "pyagrum" if self.use_pyagrum else "exact_ve"

    def posterior(self, target: str, evidence: dict[str, str]) -> dict[str, float]:
        if self.use_pyagrum and _gum is not None and self._gum_bn is not None:
            ie = _gum.LazyPropagation(self._gum_bn)
            if evidence:
                ie.setEvidence(evidence)
            ie.makeInference()
            post = ie.posterior(target)
            labels = self._gum_bn.variable(target).labels()
            return {lbl: float(post[i]) for i, lbl in enumerate(labels)}

        dist, _ = _ve_posterior(self.network, [target], evidence)
        return {k[0]: v for k, v in dist.items()}

    def joint_distribution(self, variables: list[str], evidence: dict[str, str] | None = None) -> dict[tuple[str, ...], float]:
        dist, _ = _ve_posterior(self.network, variables, evidence or {})
        return dist

    def intervention(self, target: str, interventions: dict[str, str], evidence: dict[str, str] | None = None) -> dict[str, float]:
        if not interventions:
            raise ValueError("Intervention requires at least one treated variable.")
        # Structural do-mutilation works identically in both pyAgrum and Exact-VE
        mutilated = _mutilate_for_do(self.network, interventions)
        # Keep evidence disjoint from intervened variables (do takes precedence)
        obs = {k: v for k, v in (evidence or {}).items() if k not in interventions}
        dist, _ = _ve_posterior(mutilated, [target], obs)
        return {k[0]: v for k, v in dist.items()}

    def coherence(self, target: str, target_state: str, evidence: dict[str, str], threshold: float = COHERENCE_THRESHOLD) -> dict[str, Any]:
        if not evidence:
            raise ValueError("Coherence check requires at least one evidence variable.")
        try:
            post = self.posterior(target, evidence)
            if target_state not in post:
                raise ValueError(f"Invalid target state '{target_state}' for '{target}'.")
            prob = float(post[target_state])
            if math.isnan(prob):
                prob = 0.0
                compatible = False
                invalid_evidence = True
            else:
                compatible = prob >= threshold
                invalid_evidence = False
        except Exception as exc:
            msg = str(exc).lower()
            if (
                "zero probability evidence" in msg
                or "impossible evidence" in msg
                or "probability 0" in msg
                or "inconsistent evidence" in msg
            ):
                prob = 0.0
                compatible = False
                invalid_evidence = True
            else:
                raise
        return {
            "probability": prob,
            "compatible": compatible,
            "decision": "compatible" if compatible else "non_compatibile",
            "threshold": threshold,
            "invalid_evidence": invalid_evidence,
        }

    def pns_bounds(
        self,
        target: str,
        target_state: str,
        cause: str,
        cause_state: str,
        *,
        alt_cause_state: str | None = None,
        allow_one_vs_rest: bool = False,
    ) -> dict[str, Any]:
        """Sharp observational + interventional bounds on the Probability of Necessity
        and Sufficiency (PNS):

        1. Binary treatment (|dom(X)| == 2) — Tian & Pearl (2000, Theorem 1 / Eq. 17):
               PNS(x1, x0; y) = P(Y_{x1} = y, Y_{x0} != y)
           where x1 = `cause_state` and x0 = unique alternative state (or explicit `alt_cause_state`).

        2. Non-binary treatment (|dom(X)| > 2) with explicit `alt_cause_state` x0 —
           Li & Pearl (2024, AAAI-24, arXiv:2208.09568) sharp pairwise contrast bounds:
               PNS(x1, x0; y) = P(Y_{x1} = y, Y_{x0} != y)
           Let p_oth = P(X not in {x1, x0}) = 1 - P(X=x1) - P(X=x0). Then:
               LB = max(0,
                        P(y_{x1}) - P(y_{x0}),
                        P(x1, y) + P(x0, y) - P(y_{x0}),
                        P(y_{x1}) - P(x1, y) - P(x0, y) - p_oth)
               UB = min(P(y_{x1}),
                        1 - P(y_{x0}),
                        P(x1, y) + P(x0, y') + p_oth,
                        P(y_{x1}) - P(y_{x0}) + P(x1, y') + P(x0, y) + p_oth)
           When |dom(X)| == 2 (p_oth = 0), this reduces identically to Tian & Pearl (2000) Eq. 17.

        3. Fail-closed policy: When |dom(X)| > 2 and `alt_cause_state` is omitted, raises ValueError
           unless `allow_one_vs_rest=True` is explicitly passed (which computes the one-vs-rest
           collapsed estimand `PNS_one_vs_rest`).

        NOTE: PNS is an unconditional joint counterfactual probability and does NOT condition
        on factual observations (X=x', Y=y'). For conditional counterfactuals
        P(Y_{x*} = y* | X = x, Y = y), call `conditional_counterfactual_bounds(...)`.
        """
        node_x = self.network.nodes.get(cause)
        if node_x is None:
            raise KeyError(f"Unknown cause variable '{cause}'.")
        if cause_state not in node_x.states:
            raise ValueError(f"Invalid cause state '{cause_state}' for '{cause}'.")
        node_y = self.network.nodes.get(target)
        if node_y is None:
            raise KeyError(f"Unknown target variable '{target}'.")
        if target_state not in node_y.states:
            raise ValueError(f"Invalid target state '{target_state}' for '{target}'.")

        other_states = [s for s in node_x.states if s != cause_state]
        if not other_states:
            raise ValueError(f"Cause '{cause}' must have at least 2 states.")

        is_binary = len(node_x.states) == 2

        if alt_cause_state is not None:
            if alt_cause_state not in node_x.states:
                raise ValueError(
                    f"Invalid alt_cause_state '{alt_cause_state}' for '{cause}'; allowed: {list(node_x.states)}."
                )
            if alt_cause_state == cause_state:
                raise ValueError(
                    f"alt_cause_state ('{alt_cause_state}') must differ from cause_state ('{cause_state}') for '{cause}'."
                )
        elif is_binary:
            alt_cause_state = other_states[0]
        elif not allow_one_vs_rest:
            raise ValueError(
                f"Non-binary cause variable '{cause}' has {len(node_x.states)} states {list(node_x.states)}. "
                f"Explicit 'alt_cause_state' is required for Li & Pearl (2024) pairwise PNS(x1, x0; y) "
                f"(or pass allow_one_vs_rest=True for explicit one-vs-rest collapse)."
            )

        # Observational joint P(X, Y)
        joint_xy = self.joint_distribution([cause, target])
        p_x_marg = {s: sum(joint_xy[(s, ys)] for ys in node_y.states) for s in node_x.states}
        p_yx1 = self.intervention(target, {cause: cause_state})[target_state]
        p_x1_y = joint_xy[(cause_state, target_state)]
        p_x1_noy = p_x_marg[cause_state] - p_x1_y

        # Explicit pairwise contrast: binary Tian-Pearl (2000) or non-binary Li & Pearl (2024)
        if alt_cause_state is not None:
            p_yx0 = self.intervention(target, {cause: alt_cause_state})[target_state]
            p_x0_y = joint_xy[(alt_cause_state, target_state)]
            p_x0_noy = p_x_marg[alt_cause_state] - p_x0_y
            p_other_x = sum(
                p_x_marg[s]
                for s in node_x.states
                if s not in (cause_state, alt_cause_state)
            )
            p_y_pair = p_x1_y + p_x0_y
            p_y_total = sum(joint_xy[(s, target_state)] for s in node_x.states)

            lower = max(
                0.0,
                p_yx1 - p_yx0,
                p_y_pair - p_yx0,
                p_yx1 - p_y_pair - p_other_x,
            )
            upper = min(
                p_yx1,
                1.0 - p_yx0,
                p_x1_y + p_x0_noy + p_other_x,
                p_yx1 - p_yx0 + p_x1_noy + p_x0_y + p_other_x,
            )
            lower = max(0.0, min(1.0, lower))
            upper = max(lower, min(1.0, upper))

            if is_binary:
                estimand = "PNS"
                formula = "P(Y_x = y, Y_{x'} = y')"
                ref = "Tian & Pearl (2000), Theorem 1 / Eq. 17"
            else:
                estimand = "PNS_nonbinary_pairwise"
                formula = "P(Y_{x1} = y, Y_{x0} != y)"
                ref = "Li & Pearl (2024), AAAI-24 (arXiv:2208.09568)"

            return {
                "lower": lower,
                "upper": upper,
                "estimand": estimand,
                "estimand_formula": formula,
                "reference": ref,
                "cause": cause,
                "cause_state": cause_state,
                "alt_cause_state": alt_cause_state,
                "is_binary_cause": is_binary,
                "p_yx": p_yx1,
                "p_y_nox": p_yx0,
                "p_yx1": p_yx1,
                "p_yx0": p_yx0,
                "p_y": p_y_total,
                "p_xy": p_x1_y,
                "p_x_noy": p_x1_noy,
                "p_nox_y": p_x0_y,
                "p_nox_noy": p_x0_noy,
                "p_other_x": p_other_x,
            }

        # Explicit opt-in one-vs-rest collapsed contrast for non-binary cause
        p_not_x = sum(p_x_marg[s] for s in other_states)
        if p_not_x <= 0.0:
            p_y_nox = 0.0
        else:
            p_y_nox = sum(
                (p_x_marg[s] / p_not_x) * self.intervention(target, {cause: s})[target_state]
                for s in other_states
            )

        p_nox_y = sum(joint_xy[(s, target_state)] for s in other_states)
        p_y = p_x1_y + p_nox_y
        p_nox_noy = p_not_x - p_nox_y

        lower = max(
            0.0,
            p_yx1 - p_y_nox,
            p_y - p_y_nox,
            p_yx1 - p_y,
        )
        upper = min(
            p_yx1,
            1.0 - p_y_nox,
            p_x1_y + p_nox_noy,
            p_yx1 - p_y_nox + p_x1_noy + p_nox_y,
        )
        lower = max(0.0, min(1.0, lower))
        upper = max(lower, min(1.0, upper))
        return {
            "lower": lower,
            "upper": upper,
            "estimand": "PNS_one_vs_rest",
            "estimand_formula": "P(Y_x = y, Y_{X != x} != y)",
            "reference": "Tian & Pearl (2000), Theorem 1 / Eq. 17 (one-vs-rest collapse)",
            "cause": cause,
            "cause_state": cause_state,
            "alt_cause_state": None,
            "is_binary_cause": False,
            "p_yx": p_yx1,
            "p_y_nox": p_y_nox,
            "p_y": p_y,
            "p_xy": p_x1_y,
            "p_x_noy": p_x1_noy,
            "p_nox_y": p_nox_y,
            "p_nox_noy": p_nox_noy,
        }

    def conditional_counterfactual_bounds(
        self,
        target: str,
        target_state: str,
        cause: str,
        counterfactual_cause_state: str,
        factual_cause_state: str,
        factual_target_state: str,
    ) -> dict[str, Any]:
        """Tian-Pearl (2000, Theorem 2 / Eqs. 24-25 generalized) sharp observational + interventional
        bounds on the conditional counterfactual probability:

            P(Y_{x*} = y* | X = x, Y = y)

        where:
          - x* = `counterfactual_cause_state`
          - y* = `target_state`
          - x  = `factual_cause_state` (observed factual cause)
          - y  = `factual_target_state` (observed factual outcome)

        Special cases:
          - PN (Probability of Necessity): x* = x', y* = y', factual (X=x, Y=y)
          - PS (Probability of Sufficiency): x* = x, y* = y, factual (X=x', Y=y')
          - Consistency: x* = x -> exact 1.0 if y* == y else 0.0
        """
        node_x = self.network.nodes.get(cause)
        if node_x is None:
            raise KeyError(f"Unknown cause variable '{cause}'.")
        for st in (counterfactual_cause_state, factual_cause_state):
            if st not in node_x.states:
                raise ValueError(f"Invalid cause state '{st}' for '{cause}'.")
        node_y = self.network.nodes.get(target)
        if node_y is None:
            raise KeyError(f"Unknown target variable '{target}'.")
        for st in (target_state, factual_target_state):
            if st not in node_y.states:
                raise ValueError(f"Invalid target state '{st}' for '{target}'.")

        joint_xy = self.joint_distribution([cause, target])
        p_factual = joint_xy[(factual_cause_state, factual_target_state)]
        if p_factual <= 0.0:
            raise ValueError(
                f"Zero-probability factual observation P({cause}={factual_cause_state}, {target}={factual_target_state}) = 0."
            )

        if counterfactual_cause_state == factual_cause_state:
            exact = 1.0 if target_state == factual_target_state else 0.0
            return {
                "lower": exact,
                "upper": exact,
                "estimand": "conditional_counterfactual",
                "estimand_formula": "P(Y_{x*} = y* | X = x, Y = y) [consistency: x* = x]",
                "reference": "Pearl (2009), Consistency Axiom",
                "p_factual": p_factual,
            }

        p_do_xstar_ystar = self.intervention(target, {cause: counterfactual_cause_state})[target_state]
        p_xstar_ystar = joint_xy[(counterfactual_cause_state, target_state)]
        p_x_not_y = sum(
            joint_xy[(factual_cause_state, ys)]
            for ys in node_y.states
            if ys != factual_target_state
        )
        p_other_x = sum(
            joint_xy[(xs, ys)]
            for xs in node_x.states
            if xs not in (factual_cause_state, counterfactual_cause_state)
            for ys in node_y.states
        )

        # Exact partition identity:
        #   P(Y_{x*} = y*, X != x*) = P(Y_{x*} = y*) - P(X = x*, Y = y*)
        #   = P(Y_{x*} = y*, X = x, Y = y) + P(Y_{x*} = y*, X = x, Y != y) + P(Y_{x*} = y*, X not in {x, x*})
        mass_non_xstar = p_do_xstar_ystar - p_xstar_ystar
        u_lower = max(0.0, mass_non_xstar - p_x_not_y - p_other_x)
        u_upper = min(p_factual, mass_non_xstar)

        lower = max(0.0, min(1.0, u_lower / p_factual))
        upper = max(lower, min(1.0, u_upper / p_factual))
        return {
            "lower": lower,
            "upper": upper,
            "estimand": "conditional_counterfactual",
            "estimand_formula": "P(Y_{x*} = y* | X = x, Y = y)",
            "reference": "Tian & Pearl (2000), Theorem 2 / Eqs. 24-25",
            "p_factual": p_factual,
            "p_do_xstar_ystar": p_do_xstar_ystar,
            "p_xstar_ystar": p_xstar_ystar,
        }

    def counterfactual_bounds(
        self,
        target: str,
        target_state: str,
        cause: str,
        cause_state: str,
        *,
        alt_cause_state: str | None = None,
        allow_one_vs_rest: bool = False,
        factual_cause_state: str | None = None,
        factual_target_state: str | None = None,
    ) -> dict[str, Any]:
        """Compute sharp counterfactual bounds with explicit estimand dispatch:

        - When `factual_cause_state` and `factual_target_state` are omitted: computes **PNS**
          via `pns_bounds(...)`:
          - Binary cause (|dom(X)| == 2): Tian & Pearl (2000) Eq. 17 (`estimand='PNS'`).
          - Non-binary cause (|dom(X)| > 2) with explicit `alt_cause_state`: Li & Pearl (2024)
            AAAI-24 pairwise contrast `P(Y_{x1}=y, Y_{x0}!=y)` (`estimand='PNS_nonbinary_pairwise'`).
          - Non-binary cause without `alt_cause_state`: fail-closed ValueError unless
            `allow_one_vs_rest=True`.
        - When both `factual_cause_state` and `factual_target_state` are provided: computes the
          **conditional counterfactual** `P(Y_{x*} = y* | X = x, Y = y)` via
          `conditional_counterfactual_bounds(...)` (Tian & Pearl 2000, Eqs. 24-25).
        """
        if (factual_cause_state is None) != (factual_target_state is None):
            raise ValueError(
                "Both factual_cause_state and factual_target_state must be supplied together for conditional counterfactual bounds."
            )
        if factual_cause_state is not None and factual_target_state is not None:
            return self.conditional_counterfactual_bounds(
                target=target,
                target_state=target_state,
                cause=cause,
                counterfactual_cause_state=cause_state,
                factual_cause_state=factual_cause_state,
                factual_target_state=factual_target_state,
            )
        return self.pns_bounds(
            target=target,
            target_state=target_state,
            cause=cause,
            cause_state=cause_state,
            alt_cause_state=alt_cause_state,
            allow_one_vs_rest=allow_one_vs_rest,
        )
