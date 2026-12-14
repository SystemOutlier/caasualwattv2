"""Continuous Structural Causal Model (SCM) engine, anti-memorization perturber, and evaluator.

Implements Pearl's 3-rung causal hierarchy over continuous variables in pure Python stdlib
(zero external dependencies required):
  1. Association (cond_prob / backward_reasoning): exact Gaussian conditional expectation,
     conditional standard deviation, and threshold probability P(Y > tau | E).
  2. Intervention (inter / do(X = x)): structural graph surgery zeroing incoming edges of X,
     clamping X = x with zero exogenous variance.
  3. Coherence (coherence): standardized Mahalanobis / conditional z-score compatibility test
     using exact two-tailed p-value p = erfc(|z| / sqrt(2)) >= 0.05.
  4. Counterfactual (counterfactual): exact Pearl 3-step Abduction-Action-Prediction
     E[Y_{X=x'} | E_factual] using exact posterior noise distribution U | E_factual.

Also supports nonlinear additive-noise SCM equations (e.g. quadratic, saturation/tanh, hinge)
with deterministic fixed-seed Monte Carlo evaluation when all linear-Gaussian assumptions do
not apply.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
import hashlib
import json
import math
import random
import re
from typing import Any

from mudilab_sut.fixed_core.normalizer import strip_thinking_blocks

SCM_ORACLE_VERSION = "ncas-scm-oracle/1.0.0"
DEFAULT_SCM_REL_TOL = 0.015  # 1.5% relative tolerance or abs_tol floor
DEFAULT_SCM_ABS_TOL = 0.05


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _solve_linear_system(a: list[list[float]], b: list[float]) -> list[float]:
    """Solve A x = b using Gaussian elimination with partial pivoting (pure Python stdlib)."""
    n = len(b)
    if n == 0:
        return []
    m = [list(map(float, row)) + [float(b[i])] for i, row in enumerate(a)]
    for col in range(n):
        pivot_row = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot_row][col]) < 1e-12:
            raise ValueError(f"Singular linear system at column {col}")
        if pivot_row != col:
            m[col], m[pivot_row] = m[pivot_row], m[col]
        piv = m[col][col]
        for j in range(col, n + 1):
            m[col][j] /= piv
        for r in range(n):
            if r == col:
                continue
            factor = m[r][col]
            if factor != 0.0:
                for j in range(col, n + 1):
                    m[r][j] -= factor * m[col][j]
    return [m[i][n] for i in range(n)]


def _invert_matrix(a: list[list[float]]) -> list[list[float]]:
    """Invert an n x n matrix using Gauss-Jordan elimination with partial pivoting."""
    n = len(a)
    if n == 0:
        return []
    aug = [
        list(map(float, a[i])) + [1.0 if i == j else 0.0 for j in range(n)]
        for i in range(n)
    ]
    for col in range(n):
        pivot_row = max(range(col, n), key=lambda r: abs(aug[r][col]))
        if abs(aug[pivot_row][col]) < 1e-12:
            raise ValueError(f"Singular matrix at column {col}")
        if pivot_row != col:
            aug[col], aug[pivot_row] = aug[pivot_row], aug[col]
        piv = aug[col][col]
        for j in range(2 * n):
            aug[col][j] /= piv
        for r in range(n):
            if r == col:
                continue
            factor = aug[r][col]
            if factor != 0.0:
                for j in range(2 * n):
                    aug[r][j] -= factor * aug[col][j]
    return [row[n:] for row in aug]


def _mat_vec(a: list[list[float]], x: list[float]) -> list[float]:
    return [sum(a[i][j] * x[j] for j in range(len(x))) for i in range(len(a))]


def _mat_mul(a: list[list[float]], b: list[list[float]]) -> list[list[float]]:
    rows = len(a)
    cols = len(b[0]) if b else 0
    inner = len(b)
    return [
        [sum(a[i][k] * b[k][j] for k in range(inner)) for j in range(cols)]
        for i in range(rows)
    ]


def _transpose(a: list[list[float]]) -> list[list[float]]:
    if not a:
        return []
    return [[a[r][c] for r in range(len(a))] for c in range(len(a[0]))]


@dataclass
class SCMNode:
    name: str
    unit: str
    description: str
    intercept: float
    parents: dict[str, float] = field(default_factory=dict)
    noise_std: float = 1.0
    nonlinear_terms: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "name": self.name,
            "unit": self.unit,
            "description": self.description,
            "intercept": round(self.intercept, 6),
            "parents": {k: round(v, 6) for k, v in self.parents.items()},
            "noise_std": round(self.noise_std, 6),
        }
        if self.nonlinear_terms:
            out["nonlinear_terms"] = list(self.nonlinear_terms)
        return out


@dataclass
class ContinuousSCM:
    scm_id: str
    title: str
    domain: str
    nodes: dict[str, SCMNode]
    topological_order: list[str]
    variant: str = "base"

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "ContinuousSCM":
        nodes_raw = raw.get("nodes") or {}
        if isinstance(nodes_raw, list):
            node_objs = {
                str(n["name"]): SCMNode(
                    name=str(n["name"]),
                    unit=str(n.get("unit") or "unit"),
                    description=str(n.get("description") or ""),
                    intercept=float(n.get("intercept", 0.0)),
                    parents={str(k): float(v) for k, v in (n.get("parents") or {}).items()},
                    noise_std=float(n.get("noise_std", 1.0)),
                    nonlinear_terms=list(n.get("nonlinear_terms") or []),
                )
                for n in nodes_raw
            }
        else:
            node_objs = {
                str(name): SCMNode(
                    name=str(name),
                    unit=str(spec.get("unit") or "unit"),
                    description=str(spec.get("description") or ""),
                    intercept=float(spec.get("intercept", 0.0)),
                    parents={str(k): float(v) for k, v in (spec.get("parents") or {}).items()},
                    noise_std=float(spec.get("noise_std", 1.0)),
                    nonlinear_terms=list(spec.get("nonlinear_terms") or []),
                )
                for name, spec in nodes_raw.items()
            }
        topo = _compute_topological_order(node_objs)
        return cls(
            scm_id=str(raw.get("scm_id") or raw.get("id") or "scm"),
            title=str(raw.get("title") or raw.get("scm_id") or "Continuous SCM"),
            domain=str(raw.get("domain") or "general"),
            nodes=node_objs,
            topological_order=topo,
            variant=str(raw.get("variant") or "base"),
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "scm_id": self.scm_id,
            "title": self.title,
            "domain": self.domain,
            "variant": self.variant,
            "nodes": [self.nodes[n].to_dict() for n in self.topological_order],
        }

    def canonical_sha256(self) -> str:
        payload = json.dumps(self.to_dict(), sort_keys=True, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(payload).hexdigest()

    @property
    def is_linear_gaussian(self) -> bool:
        return all(not node.nonlinear_terms for node in self.nodes.values())

    def describe_compact(self) -> str:
        lines = [
            f"Continuous Structural Causal Model: {self.title} (id={self.scm_id}, variant={self.variant})",
            "Variables & Structural Equations (U_i ~ Normal(0, noise_std^2), mutually independent):",
        ]
        for name in self.topological_order:
            node = self.nodes[name]
            terms = [f"{node.intercept:.4g}"]
            for p, w in node.parents.items():
                sign = "+" if w >= 0 else "-"
                terms.append(f"{sign} {abs(w):.4g}*{p}")
            for nl in node.nonlinear_terms:
                terms.append(f"+ {_format_nl_term(nl)}")
            eq = " ".join(terms)
            lines.append(
                f"  - {name} [{node.unit}]: {name} = {eq} + U_{name}  (std={node.noise_std:.4g}) — {node.description}"
            )
        return "\n".join(lines)

    def intervene(self, do_vars: dict[str, float]) -> "ContinuousSCM":
        """Graph surgery: replace incoming structural equations for intervened variables."""
        new_nodes: dict[str, SCMNode] = {}
        for name, node in self.nodes.items():
            if name in do_vars:
                new_nodes[name] = SCMNode(
                    name=node.name,
                    unit=node.unit,
                    description=node.description,
                    intercept=float(do_vars[name]),
                    parents={},
                    noise_std=0.0,
                    nonlinear_terms=[],
                )
            else:
                new_nodes[name] = SCMNode(
                    name=node.name,
                    unit=node.unit,
                    description=node.description,
                    intercept=node.intercept,
                    parents=dict(node.parents),
                    noise_std=node.noise_std,
                    nonlinear_terms=list(node.nonlinear_terms),
                )
        return ContinuousSCM(
            scm_id=self.scm_id,
            title=self.title,
            domain=self.domain,
            nodes=new_nodes,
            topological_order=list(self.topological_order),
            variant=self.variant,
        )

    def _linear_moments(self) -> tuple[list[float], list[list[float]], list[list[float]], list[float]]:
        """Return (mu, cov, A=(I-W)^-1, variances) for a linear-Gaussian SCM."""
        if not self.is_linear_gaussian:
            raise ValueError("Closed-form linear moments requested on a nonlinear SCM")
        n = len(self.topological_order)
        idx = {name: i for i, name in enumerate(self.topological_order)}
        i_minus_w = [[1.0 if r == c else 0.0 for c in range(n)] for r in range(n)]
        b = [0.0] * n
        variances = [0.0] * n
        for r, name in enumerate(self.topological_order):
            node = self.nodes[name]
            b[r] = float(node.intercept)
            variances[r] = float(node.noise_std) ** 2
            for parent, weight in node.parents.items():
                c = idx[parent]
                i_minus_w[r][c] -= float(weight)
        a = _invert_matrix(i_minus_w)
        mu = _mat_vec(a, b)
        # Sigma = A * diag(variances) * A^T
        a_d = [[a[r][k] * variances[k] for k in range(n)] for r in range(n)]
        cov = _mat_mul(a_d, _transpose(a))
        return mu, cov, a, variances

    def query_conditional(
        self,
        *,
        target_var: str,
        evidence: dict[str, float] | None = None,
        threshold: float | None = None,
        mc_samples: int = 40000,
        seed: int = 42,
    ) -> dict[str, Any]:
        """Compute E[target | evidence], Std[target | evidence], and optional P(target > threshold | evidence)."""
        if target_var not in self.nodes:
            raise ValueError(f"Unknown target variable '{target_var}'")
        ev = {str(k): float(v) for k, v in (evidence or {}).items()}
        for k in ev:
            if k not in self.nodes:
                raise ValueError(f"Unknown evidence variable '{k}'")

        if not self.is_linear_gaussian:
            return self._query_nonlinear_mc(
                target_var=target_var,
                evidence=ev,
                threshold=threshold,
                mc_samples=mc_samples,
                seed=seed,
            )

        mu, cov, _, _ = self._linear_moments()
        idx = {name: i for i, name in enumerate(self.topological_order)}
        t_idx = idx[target_var]

        if target_var in ev:
            mean = float(ev[target_var])
            var = 0.0
        else:
            active_ev = [(k, val) for k, val in ev.items() if cov[idx[k]][idx[k]] > 1e-12]
            # Check deterministic/clamped evidence vars
            for k, val in ev.items():
                ki = idx[k]
                if cov[ki][ki] <= 1e-12 and abs(val - mu[ki]) > 1e-6:
                    raise ValueError(f"Impossible evidence {k}={val} for clamped node with value {mu[ki]}")
            if not active_ev:
                mean = float(mu[t_idx])
                var = max(0.0, float(cov[t_idx][t_idx]))
            else:
                e_indices = [idx[k] for k, _ in active_ev]
                sigma_ee = [[cov[r][c] for c in e_indices] for r in e_indices]
                sigma_ey = [cov[r][t_idx] for r in e_indices]
                diff_e = [val - mu[idx[k]] for k, val in active_ev]
                weights = _solve_linear_system(sigma_ee, sigma_ey)
                mean = mu[t_idx] + sum(weights[j] * diff_e[j] for j in range(len(active_ev)))
                var = max(0.0, cov[t_idx][t_idx] - sum(weights[j] * sigma_ey[j] for j in range(len(active_ev))))

        std = math.sqrt(var)
        prob_gt: float | None = None
        if threshold is not None:
            if std <= 1e-12:
                prob_gt = 1.0 if mean > float(threshold) else 0.0
            else:
                prob_gt = 1.0 - _norm_cdf((float(threshold) - mean) / std)
        return {
            "method": "linear_gaussian_exact",
            "target_var": target_var,
            "unit": self.nodes[target_var].unit,
            "mean": round(mean, 6),
            "std": round(std, 6),
            "variance": round(var, 6),
            "threshold": float(threshold) if threshold is not None else None,
            "prob_above_threshold": round(prob_gt, 6) if prob_gt is not None else None,
        }

    def query_intervention(
        self,
        *,
        target_var: str,
        do_vars: dict[str, float],
        evidence: dict[str, float] | None = None,
        threshold: float | None = None,
        mc_samples: int = 40000,
        seed: int = 42,
    ) -> dict[str, Any]:
        """Compute E[target | do(do_vars), evidence] using graph surgery."""
        if not do_vars:
            raise ValueError("Intervention requires non-empty do_vars")
        for k in do_vars:
            if k not in self.nodes:
                raise ValueError(f"Unknown intervention variable '{k}'")
        mutilated = self.intervene({str(k): float(v) for k, v in do_vars.items()})
        post_ev = {k: float(v) for k, v in (evidence or {}).items() if k not in do_vars}
        res = mutilated.query_conditional(
            target_var=target_var,
            evidence=post_ev,
            threshold=threshold,
            mc_samples=mc_samples,
            seed=seed,
        )
        res["do_vars"] = {str(k): float(v) for k, v in do_vars.items()}
        return res

    def query_coherence(
        self,
        *,
        target_var: str,
        proposed_value: float,
        evidence: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        """Check whether target_var == proposed_value is compatible with evidence under the SCM.

        Uses exact conditional Gaussian z-score and two-tailed predictive p-value:
          p_value = erfc(|z| / sqrt(2))
          decision = 'compatible' if p_value >= 0.05 else 'non_compatibile'
        """
        cond = self.query_conditional(target_var=target_var, evidence=evidence)
        mean = float(cond["mean"])
        std = float(cond["std"])
        val = float(proposed_value)
        if std <= 1e-12:
            diff = abs(val - mean)
            z = 0.0 if diff <= 1e-6 else float("inf")
            p_value = 1.0 if diff <= 1e-6 else 0.0
        else:
            z = abs(val - mean) / std
            p_value = math.erfc(z / math.sqrt(2.0))
        decision = "compatible" if p_value >= 0.05 else "non_compatibile"
        return {
            "method": cond["method"],
            "target_var": target_var,
            "proposed_value": round(val, 6),
            "conditional_mean": round(mean, 6),
            "conditional_std": round(std, 6),
            "z_score": round(z, 6) if math.isfinite(z) else 999.0,
            "p_value": round(p_value, 6),
            "decision": decision,
        }

    def query_counterfactual(
        self,
        *,
        target_var: str,
        factual_evidence: dict[str, float],
        do_vars: dict[str, float],
        threshold: float | None = None,
    ) -> dict[str, Any]:
        """Exact Pearl 3-step Counterfactual (Abduction -> Action -> Prediction) on Linear-Gaussian SCM.

        Also supports additive-noise nonlinear SCMs when all non-noise parents of intermediate nodes
        are observed or recursively propagated from factual evidence using abducted exogenous noises.
        """
        if target_var not in self.nodes:
            raise ValueError(f"Unknown target variable '{target_var}'")
        if not factual_evidence:
            raise ValueError("Counterfactual requires factual_evidence")
        if not do_vars:
            raise ValueError("Counterfactual requires do_vars")
        for k in factual_evidence:
            if k not in self.nodes:
                raise ValueError(f"Unknown factual variable '{k}'")
        for k in do_vars:
            if k not in self.nodes:
                raise ValueError(f"Unknown intervention variable '{k}'")

        if not self.is_linear_gaussian:
            return self._counterfactual_nonlinear_abduction(
                target_var=target_var,
                factual_evidence={str(k): float(v) for k, v in factual_evidence.items()},
                do_vars={str(k): float(v) for k, v in do_vars.items()},
                threshold=threshold,
            )

        n = len(self.topological_order)
        idx = {name: i for i, name in enumerate(self.topological_order)}
        mu, cov, a, variances = self._linear_moments()

        # Step 1: Abduction — compute E[U | E_factual] and Cov(U | E_factual)
        # Cov(U_i, V_e) = variances[i] * A[e, i]
        ev_items = [(k, float(v)) for k, v in factual_evidence.items() if cov[idx[k]][idx[k]] > 1e-12]
        if not ev_items:
            u_post_mean = [0.0] * n
            u_post_cov = [[variances[i] if i == j else 0.0 for j in range(n)] for i in range(n)]
        else:
            e_indices = [idx[k] for k, _ in ev_items]
            sigma_ee = [[cov[r][c] for c in e_indices] for r in e_indices]
            diff_e = [val - mu[idx[k]] for k, val in ev_items]
            # Solve Sigma_EE * alpha = diff_e
            alpha = _solve_linear_system(sigma_ee, diff_e)
            # u_post_mean = D * A_E^T * alpha
            u_post_mean = [
                variances[i] * sum(a[e_idx][i] * alpha[pos] for pos, e_idx in enumerate(e_indices))
                for i in range(n)
            ]
            # Sigma_{U|E} = D - D A_E^T Sigma_EE^{-1} A_E D
            sigma_ee_inv = _invert_matrix(sigma_ee)
            # C_ue[i][pos] = variances[i] * A[e_indices[pos]][i]
            u_post_cov = [[0.0] * n for _ in range(n)]
            for i in range(n):
                for j in range(n):
                    base = variances[i] if i == j else 0.0
                    sub = 0.0
                    for p, ep in enumerate(e_indices):
                        for q, eq in enumerate(e_indices):
                            sub += (variances[i] * a[ep][i]) * sigma_ee_inv[p][q] * (variances[j] * a[eq][j])
                    u_post_cov[i][j] = max(0.0, base - sub) if i == j else (base - sub)

        # Step 2: Action — mutilated graph with do(X = x')
        mutilated = self.intervene({str(k): float(v) for k, v in do_vars.items()})
        mutilated_i_minus_w = [[1.0 if r == c else 0.0 for c in range(n)] for r in range(n)]
        b_prime = [0.0] * n
        clamped = set(do_vars.keys())
        for r, name in enumerate(self.topological_order):
            node = mutilated.nodes[name]
            b_prime[r] = float(node.intercept)
            for parent, weight in node.parents.items():
                mutilated_i_minus_w[r][idx[parent]] -= float(weight)
        a_prime = _invert_matrix(mutilated_i_minus_w)
        mu_prime_zero_u = _mat_vec(a_prime, b_prime)

        # Step 3: Prediction — clamp U_k = 0 for intervened nodes because their structural equation is replaced by X = x'
        t_idx = idx[target_var]
        eff_u_mean = [
            0.0 if self.topological_order[i] in clamped else u_post_mean[i]
            for i in range(n)
        ]
        cf_mean = mu_prime_zero_u[t_idx] + sum(a_prime[t_idx][i] * eff_u_mean[i] for i in range(n))
        cf_var = 0.0
        for i in range(n):
            if self.topological_order[i] in clamped:
                continue
            for j in range(n):
                if self.topological_order[j] in clamped:
                    continue
                cf_var += a_prime[t_idx][i] * u_post_cov[i][j] * a_prime[t_idx][j]
        cf_var = max(0.0, cf_var)
        cf_std = math.sqrt(cf_var)

        prob_gt: float | None = None
        if threshold is not None:
            if cf_std <= 1e-12:
                prob_gt = 1.0 if cf_mean > float(threshold) else 0.0
            else:
                prob_gt = 1.0 - _norm_cdf((float(threshold) - cf_mean) / cf_std)

        return {
            "method": "pearl_abduction_action_prediction_exact",
            "target_var": target_var,
            "unit": self.nodes[target_var].unit,
            "mean": round(cf_mean, 6),
            "std": round(cf_std, 6),
            "variance": round(cf_var, 6),
            "abducted_noises": {
                self.topological_order[i]: round(u_post_mean[i], 6)
                for i in range(n)
                if abs(u_post_mean[i]) > 1e-9
            },
            "threshold": float(threshold) if threshold is not None else None,
            "prob_above_threshold": round(prob_gt, 6) if prob_gt is not None else None,
        }

    def _eval_node_mean(self, node: SCMNode, env: dict[str, float]) -> float:
        val = float(node.intercept)
        for parent, weight in node.parents.items():
            val += float(weight) * float(env[parent])
        for nl in node.nonlinear_terms:
            val += _eval_nl_term(nl, env)
        return val

    def sample_prior(self, *, n_samples: int = 20000, seed: int = 42) -> list[dict[str, float]]:
        """Draw forward ancestral samples from the SCM (useful for MC cross-validation & nonlinear SCMs)."""
        rng = random.Random(seed)
        out: list[dict[str, float]] = []
        for _ in range(n_samples):
            env: dict[str, float] = {}
            for name in self.topological_order:
                node = self.nodes[name]
                det = self._eval_node_mean(node, env)
                u = rng.gauss(0.0, node.noise_std) if node.noise_std > 0 else 0.0
                env[name] = det + u
            out.append(env)
        return out

    def _query_nonlinear_mc(
        self,
        *,
        target_var: str,
        evidence: dict[str, float],
        threshold: float | None,
        mc_samples: int,
        seed: int,
    ) -> dict[str, Any]:
        """Likelihood-weighted forward Monte Carlo for nonlinear additive-Gaussian SCMs."""
        rng = random.Random(seed)
        weights_sum = 0.0
        w_y = 0.0
        w_y2 = 0.0
        w_above = 0.0
        # For each sample: forward sample unobserved nodes, compute exact Gaussian density weight for observed nodes
        for _ in range(mc_samples):
            env: dict[str, float] = {}
            log_w = 0.0
            for name in self.topological_order:
                node = self.nodes[name]
                det = self._eval_node_mean(node, env)
                if name in evidence:
                    obs = evidence[name]
                    if node.noise_std <= 1e-12:
                        if abs(obs - det) > 1e-6:
                            log_w = -1e18
                            break
                    else:
                        z = (obs - det) / node.noise_std
                        log_w += -0.5 * z * z - math.log(node.noise_std)
                    env[name] = obs
                else:
                    u = rng.gauss(0.0, node.noise_std) if node.noise_std > 0 else 0.0
                    env[name] = det + u
            if log_w < -1e12:
                continue
            w = math.exp(max(-700.0, min(50.0, log_w)))
            y = env[target_var]
            weights_sum += w
            w_y += w * y
            w_y2 += w * y * y
            if threshold is not None and y > float(threshold):
                w_above += w
        if weights_sum <= 0.0:
            raise ValueError("Likelihood weighting collapsed on nonlinear SCM evidence")
        mean = w_y / weights_sum
        var = max(0.0, (w_y2 / weights_sum) - mean * mean)
        std = math.sqrt(var)
        prob_gt = (w_above / weights_sum) if threshold is not None else None
        return {
            "method": "nonlinear_likelihood_weighting_mc",
            "target_var": target_var,
            "unit": self.nodes[target_var].unit,
            "mean": round(mean, 5),
            "std": round(std, 5),
            "variance": round(var, 5),
            "threshold": float(threshold) if threshold is not None else None,
            "prob_above_threshold": round(prob_gt, 5) if prob_gt is not None else None,
            "mc_samples": mc_samples,
        }

    def _counterfactual_nonlinear_abduction(
        self,
        *,
        target_var: str,
        factual_evidence: dict[str, float],
        do_vars: dict[str, float],
        threshold: float | None,
        mc_samples: int = 30000,
        seed: int = 42,
    ) -> dict[str, Any]:
        """Abduction-Action-Prediction on nonlinear additive SCMs via seeded importance sampling."""
        rng = random.Random(seed)
        mutilated = self.intervene(do_vars)
        w_sum = 0.0
        w_y = 0.0
        w_y2 = 0.0
        w_above = 0.0
        for _ in range(mc_samples):
            f_env: dict[str, float] = {}
            u_map: dict[str, float] = {}
            log_w = 0.0
            for name in self.topological_order:
                node = self.nodes[name]
                det = self._eval_node_mean(node, f_env)
                if name in factual_evidence:
                    obs = factual_evidence[name]
                    u_val = obs - det
                    if node.noise_std <= 1e-12:
                        if abs(u_val) > 1e-6:
                            log_w = -1e18
                            break
                    else:
                        z = u_val / node.noise_std
                        log_w += -0.5 * z * z - math.log(node.noise_std)
                    f_env[name] = obs
                    u_map[name] = u_val
                else:
                    u_val = rng.gauss(0.0, node.noise_std) if node.noise_std > 0 else 0.0
                    f_env[name] = det + u_val
                    u_map[name] = u_val
            if log_w < -1e12:
                continue
            w = math.exp(max(-700.0, min(50.0, log_w)))
            cf_env: dict[str, float] = {}
            for name in self.topological_order:
                m_node = mutilated.nodes[name]
                if name in do_vars:
                    cf_env[name] = float(do_vars[name])
                else:
                    cf_env[name] = mutilated._eval_node_mean(m_node, cf_env) + u_map[name]
            y = cf_env[target_var]
            w_sum += w
            w_y += w * y
            w_y2 += w * y * y
            if threshold is not None and y > float(threshold):
                w_above += w
        if w_sum <= 0.0:
            raise ValueError("Nonlinear counterfactual importance sampling collapsed")
        mean = w_y / w_sum
        var = max(0.0, (w_y2 / w_sum) - mean * mean)
        std = math.sqrt(var)
        prob_gt = (w_above / w_sum) if threshold is not None else None
        return {
            "method": "nonlinear_abduction_action_prediction_mc",
            "target_var": target_var,
            "unit": self.nodes[target_var].unit,
            "mean": round(mean, 5),
            "std": round(std, 5),
            "variance": round(var, 5),
            "threshold": float(threshold) if threshold is not None else None,
            "prob_above_threshold": round(prob_gt, 5) if prob_gt is not None else None,
        }


def _compute_topological_order(nodes: dict[str, SCMNode]) -> list[str]:
    in_deg = {name: 0 for name in nodes}
    children: dict[str, list[str]] = {name: [] for name in nodes}
    for name, node in nodes.items():
        deps = set(node.parents.keys())
        for nl in node.nonlinear_terms:
            if "var" in nl:
                deps.add(str(nl["var"]))
            if "var1" in nl:
                deps.add(str(nl["var1"]))
            if "var2" in nl:
                deps.add(str(nl["var2"]))
        for p in sorted(deps):
            if p not in nodes:
                raise ValueError(f"Node '{name}' references unknown parent '{p}'")
            if p == name:
                raise ValueError(f"Self-loop detected on node '{name}'")
            in_deg[name] += 1
            children[p].append(name)

    q = deque(sorted(name for name, deg in in_deg.items() if deg == 0))
    order: list[str] = []
    while q:
        curr = q.popleft()
        order.append(curr)
        for nxt in sorted(children[curr]):
            in_deg[nxt] -= 1
            if in_deg[nxt] == 0:
                q.append(nxt)
    if len(order) != len(nodes):
        raise ValueError("Cycle detected in ContinuousSCM graph")
    return order


def _eval_nl_term(nl: dict[str, Any], env: dict[str, float]) -> float:
    kind = str(nl.get("type") or "")
    coef = float(nl.get("coef", 1.0))
    if kind == "square":
        v = float(env[str(nl["var"])])
        center = float(nl.get("center", 0.0))
        return coef * ((v - center) ** 2)
    if kind == "tanh":
        v = float(env[str(nl["var"])])
        scale = float(nl.get("scale", 1.0))
        center = float(nl.get("center", 0.0))
        return coef * math.tanh((v - center) / scale)
    if kind == "hinge":
        v = float(env[str(nl["var"])])
        knot = float(nl.get("knot", 0.0))
        return coef * max(0.0, v - knot)
    if kind == "product":
        v1 = float(env[str(nl["var1"])])
        v2 = float(env[str(nl["var2"])])
        return coef * v1 * v2
    raise ValueError(f"Unsupported nonlinear term type '{kind}'")


def _format_nl_term(nl: dict[str, Any]) -> str:
    kind = str(nl.get("type") or "")
    coef = float(nl.get("coef", 1.0))
    if kind == "square":
        center = float(nl.get("center", 0.0))
        return f"{coef:.4g}*({nl['var']} - {center:.4g})^2" if center != 0 else f"{coef:.4g}*({nl['var']})^2"
    if kind == "tanh":
        return f"{coef:.4g}*tanh(({nl['var']} - {float(nl.get('center', 0.0)):.4g})/{float(nl.get('scale', 1.0)):.4g})"
    if kind == "hinge":
        return f"{coef:.4g}*max(0, {nl['var']} - {float(nl.get('knot', 0.0)):.4g})"
    if kind == "product":
        return f"{coef:.4g}*{nl['var1']}*{nl['var2']}"
    return f"{coef:.4g}*{kind}"


def perturb_scm(scm: ContinuousSCM, *, seed: int = 2026) -> ContinuousSCM:
    """Generate an anti-memorization perturbed SCM variant shifting intercepts, weights, and noise stds."""
    rng = random.Random(seed)
    new_nodes: dict[str, SCMNode] = {}
    for name in scm.topological_order:
        node = scm.nodes[name]
        w_mult = {
            p: round(w * rng.uniform(0.72, 1.32), 4)
            for p, w in node.parents.items()
        }
        # Slight shift to intercept & noise std while staying strictly positive and realistic
        scale_b = max(0.5, abs(node.intercept) * 0.18)
        new_b = round(node.intercept + rng.uniform(-scale_b, scale_b), 4)
        new_std = round(max(0.05, node.noise_std * rng.uniform(0.80, 1.25)), 4)
        new_nl = []
        for nl in node.nonlinear_terms:
            copied = dict(nl)
            copied["coef"] = round(float(nl.get("coef", 1.0)) * rng.uniform(0.78, 1.28), 4)
            new_nl.append(copied)
        new_nodes[name] = SCMNode(
            name=node.name,
            unit=node.unit,
            description=node.description,
            intercept=new_b,
            parents=w_mult,
            noise_std=new_std,
            nonlinear_terms=new_nl,
        )
    return ContinuousSCM(
        scm_id=scm.scm_id,
        title=f"{scm.title} (Perturbed)",
        domain=scm.domain,
        nodes=new_nodes,
        topological_order=list(scm.topological_order),
        variant="perturbed",
    )


def execute_scm_tool(
    scm: ContinuousSCM,
    *,
    label: str,
    input_vars: dict[str, float],
    target_var: str,
    proposed_target_value: float | None = None,
    threshold: float | None = None,
    factual_evidence: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Unified deterministic tool entrypoint matching the 4 Pearl causal branches."""
    norm_label = str(label or "").strip().lower()
    if norm_label in ("cond_prob", "backward_reasoning", "conditional"):
        res = scm.query_conditional(
            target_var=target_var,
            evidence=input_vars,
            threshold=threshold,
        )
        ans = res["prob_above_threshold"] if threshold is not None else res["mean"]
        return {**res, "label": "backward_reasoning", "answer": ans}

    if norm_label in ("inter", "intervention", "do"):
        res = scm.query_intervention(
            target_var=target_var,
            do_vars=input_vars,
            threshold=threshold,
        )
        ans = res["prob_above_threshold"] if threshold is not None else res["mean"]
        return {**res, "label": "intervention", "answer": ans}

    if norm_label == "coherence":
        if proposed_target_value is None:
            raise ValueError("Coherence tool call requires proposed_target_value")
        res = scm.query_coherence(
            target_var=target_var,
            proposed_value=float(proposed_target_value),
            evidence=input_vars,
        )
        return {**res, "label": "coherence", "answer": res["decision"]}

    if norm_label == "counterfactual":
        fact = factual_evidence if factual_evidence else {}
        if not fact:
            raise ValueError("Counterfactual tool call requires factual_evidence")
        res = scm.query_counterfactual(
            target_var=target_var,
            factual_evidence=fact,
            do_vars=input_vars,
            threshold=threshold,
        )
        ans = res["prob_above_threshold"] if threshold is not None else res["mean"]
        return {**res, "label": "counterfactual", "answer": ans}

    raise ValueError(f"Unsupported SCM causal label '{label}'")


def normalize_scm_decision(text: str | None) -> str | None:
    if text is None:
        return None
    s = strip_thinking_blocks(str(text)).strip().lower()
    if s in ("non_compatibile", "not_compatible", "incompatible", "false", "no"):
        return "non_compatibile"
    if s in ("compatible", "compatibile", "true", "yes"):
        return "compatible"
    if re.search(r"\b(not\s+(?:strongly\s+)?compatible|non\s+(?:è|e')\s+compatibil|incompatib|conflicting|outlier)\b", s):
        return "non_compatibile"
    if re.search(r"\b(is\s+compatible|are\s+compatible|compatibil[ei]?|coherent)\b", s):
        return "compatible"
    return None


def extract_continuous_number(text: str | None) -> float | None:
    """Extract the final numerical answer from raw LLM prose (strips <think> blocks)."""
    src = strip_thinking_blocks(str(text or "")).strip()
    if not src:
        return None
    # Prefer explicit answer markers first
    m_ans = re.search(
        r"(?:final\s+answer|answer|expected\s+value|mean|e\[[^\]]+\]|p\([^)]+\)|result)\s*(?:is|=|:)\s*([+\-\u2212]?\d+(?:\.\d+)?)\b",
        src,
        flags=re.IGNORECASE,
    )
    if m_ans:
        return float(m_ans.group(1).replace("\u2212", "-"))
    matches = re.findall(r"(?<![A-Za-z0-9_])([+\-\u2212]?\d+(?:\.\d+)?)(?![A-Za-z0-9_])", src)
    if not matches:
        return None
    return float(matches[-1].replace("\u2212", "-"))


def evaluate_scm_prediction(
    *,
    expected_label: str,
    expected_value: float | None = None,
    expected_decision: str | None = None,
    expected_input: dict[str, float] | None = None,
    expected_factual: dict[str, float] | None = None,
    expected_target_var: str | None = None,
    predicted_label: str | None = None,
    predicted_input: dict[str, float] | None = None,
    predicted_factual: dict[str, float] | None = None,
    predicted_target_var: str | None = None,
    predicted_value: float | None = None,
    predicted_decision: str | None = None,
    raw_response: str | None = None,
    tool_called: bool = True,
    require_tool: bool = True,
    abs_tol: float | None = None,
    rel_tol: float = DEFAULT_SCM_REL_TOL,
) -> dict[str, Any]:
    """Deterministic phase-level evaluator for continuous SCM tasks."""
    notes: list[str] = []
    if require_tool and not tool_called:
        return {
            "label_ok": False,
            "mapping_ok": False,
            "tool_ok": False,
            "number_ok": False,
            "decision_ok": None if expected_decision is None else False,
            "overall_correct": False,
            "failure_category": "tool_not_called",
            "abs_error": None,
            "expected_value": expected_value,
            "extracted_value": None,
            "oracle_version": SCM_ORACLE_VERSION,
            "notes": ["Required SCM causal solver tool was not called."],
        }

    if require_tool:
        label_ok = str(predicted_label or "").strip().lower() == str(expected_label).strip().lower()
        mapping_ok = True
        if expected_target_var and predicted_target_var != expected_target_var:
            mapping_ok = False
            notes.append(f"Target var mismatch: expected '{expected_target_var}', got '{predicted_target_var}'.")
        if expected_input is not None:
            pred_in = predicted_input or {}
            if set(pred_in.keys()) != set(expected_input.keys()):
                mapping_ok = False
                notes.append(f"Input keys mismatch: expected {sorted(expected_input)}, got {sorted(pred_in)}.")
            else:
                for k, ev in expected_input.items():
                    if abs(float(pred_in[k]) - float(ev)) > max(1e-3, abs(ev) * 1e-3):
                        mapping_ok = False
                        notes.append(f"Input value mismatch on {k}: expected {ev}, got {pred_in[k]}.")
        if expected_factual is not None:
            pred_f = predicted_factual or {}
            if set(pred_f.keys()) != set(expected_factual.keys()):
                mapping_ok = False
                notes.append(f"Factual keys mismatch: expected {sorted(expected_factual)}, got {sorted(pred_f)}.")
            else:
                for k, fv in expected_factual.items():
                    if abs(float(pred_f[k]) - float(fv)) > max(1e-3, abs(fv) * 1e-3):
                        mapping_ok = False
                        notes.append(f"Factual value mismatch on {k}: expected {fv}, got {pred_f[k]}.")
    else:
        label_ok = None
        mapping_ok = None

    if expected_label == "coherence":
        pred_dec = normalize_scm_decision(predicted_decision or raw_response)
        dec_ok = pred_dec == expected_decision
        overall = (
            dec_ok
            and (label_ok is not False)
            and (mapping_ok is not False)
            and (tool_called or not require_tool)
        )
        if not overall:
            if label_ok is False:
                fail = "label_error"
            elif mapping_ok is False:
                fail = "mapping_error"
            else:
                fail = "decision_error"
        else:
            fail = "none"
        return {
            "label_ok": label_ok,
            "mapping_ok": mapping_ok,
            "tool_ok": tool_called if require_tool else None,
            "number_ok": dec_ok,
            "decision_ok": dec_ok,
            "overall_correct": overall,
            "failure_category": fail,
            "abs_error": None,
            "expected_value": expected_decision,
            "extracted_value": pred_dec,
            "oracle_version": SCM_ORACLE_VERSION,
            "notes": notes,
        }

    assert expected_value is not None
    ext_val = predicted_value if predicted_value is not None else extract_continuous_number(raw_response)
    if ext_val is None or not math.isfinite(float(ext_val)):
        return {
            "label_ok": label_ok,
            "mapping_ok": mapping_ok,
            "tool_ok": tool_called if require_tool else None,
            "number_ok": False,
            "decision_ok": None,
            "overall_correct": False,
            "failure_category": "label_error" if label_ok is False else ("mapping_error" if mapping_ok is False else "no_number_extracted"),
            "abs_error": None,
            "expected_value": expected_value,
            "extracted_value": None,
            "oracle_version": SCM_ORACLE_VERSION,
            "notes": notes + ["Could not extract finite numeric prediction."],
        }

    abs_err = abs(float(ext_val) - float(expected_value))
    tol = abs_tol if abs_tol is not None else max(DEFAULT_SCM_ABS_TOL, abs(float(expected_value)) * float(rel_tol))
    number_ok = abs_err <= tol
    overall = number_ok and (label_ok is not False) and (mapping_ok is not False) and (tool_called or not require_tool)
    if not overall:
        if label_ok is False:
            fail = "label_error"
        elif mapping_ok is False:
            fail = "mapping_error"
        else:
            fail = "math_error"
    else:
        fail = "none"
    return {
        "label_ok": label_ok,
        "mapping_ok": mapping_ok,
        "tool_ok": tool_called if require_tool else None,
        "number_ok": number_ok,
        "decision_ok": None,
        "overall_correct": overall,
        "failure_category": fail,
        "abs_error": round(abs_err, 6),
        "tolerance_used": round(tol, 6),
        "expected_value": expected_value,
        "extracted_value": float(ext_val),
        "oracle_version": SCM_ORACLE_VERSION,
        "notes": notes,
    }
