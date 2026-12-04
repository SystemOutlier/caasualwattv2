"""Independent clean-room implementation of the SweetSpot LLM energy model.

Primary publication:
    Cavagna et al. (2026), "SweetSpot: An Analytical Model for Predicting Energy
    Efficiency of LLM Inference", arXiv:2602.05695v2 (CC BY 4.0).

Design separation:
    1. Pure mathematical & analytical complexity model (FLOPs, memory traffic,
       trapezoidal integration, Eqs. 4-6).
    2. Pure-Python calibrated weighted linear / relative least-squares solver
       (Gaussian elimination with partial pivoting, zero external dependencies).
    3. CasualWatt domain adapter emitting ``EnergyQuantity`` with explicit
       parameter provenance and out-of-domain extrapolation warnings.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Iterable, Sequence

from ..domain import EnergyKind, EnergyQuantity, finite
from .provenance import (
    SWEETSPOT_METHOD_RECORD,
    ParameterProvenance,
    ScientificMethodRecord,
)

__all__ = [
    "CalibrationDomain",
    "CalibrationPoint",
    "ComplexityBreakdown",
    "SweetSpotEstimator",
    "SweetSpotFittedModel",
    "SweetSpotFlopsOnlyParams",
    "SweetSpotParams",
    "TransformerArchSpec",
    "compute_complexity_breakdown",
    "decode_flops",
    "decode_memory_ops",
    "fit_sweetspot_model",
    "integrate_trapezoidal_power_energy_j",
    "prefill_flops",
    "prefill_memory_ops",
    "sweetspot_complete_e_tok_j",
    "sweetspot_complete_e_tot_j",
    "sweetspot_complete_tok_per_j",
    "sweetspot_flops_only_e_tok_j",
    "sweetspot_optimal_output_tokens",
]


@dataclass(frozen=True, slots=True)
class TransformerArchSpec:
    """Minimal decoder-only Transformer architectural descriptor (Sec. 4.1-4.2)."""

    n_layers: int
    d_model: int
    n_heads: int
    n_kv_heads: int | None = None
    active_param_fraction: float = 1.0

    def __post_init__(self) -> None:
        if self.n_layers <= 0 or self.d_model <= 0 or self.n_heads <= 0:
            raise ValueError("n_layers, d_model, and n_heads must be positive integers")
        if self.n_kv_heads is not None and (self.n_kv_heads <= 0 or self.n_kv_heads > self.n_heads):
            raise ValueError("n_kv_heads must be in [1, n_heads]")
        frac = finite(self.active_param_fraction, "active_param_fraction")
        if not 0.0 < frac <= 1.0:
            raise ValueError("active_param_fraction must be in (0, 1]")
        object.__setattr__(self, "active_param_fraction", frac)


@dataclass(frozen=True, slots=True)
class ComplexityBreakdown:
    """Theoretical FLOPs and memory operations decomposed by prefill/decode."""

    prefill_flops: float
    decode_flops: float
    prefill_memory_ops: float
    decode_memory_ops: float

    @property
    def total_flops(self) -> float:
        return self.prefill_flops + self.decode_flops

    @property
    def total_memory_ops(self) -> float:
        return self.prefill_memory_ops + self.decode_memory_ops


def prefill_flops(spec: TransformerArchSpec, n_in: int) -> float:
    """SweetSpot Sec. 4.1.1: F_prefill = L * (24 * n_in * d^2 + 4 * n_in^2 * d)."""
    if n_in < 0:
        raise ValueError("n_in must be non-negative")
    if n_in == 0:
        return 0.0
    d = float(spec.d_model)
    L = float(spec.n_layers)
    return L * spec.active_param_fraction * (24.0 * n_in * d * d + 4.0 * (n_in**2) * d)


def decode_flops(spec: TransformerArchSpec, n_in: int, n_out: int) -> float:
    """SweetSpot Sec. 4.1.2: F_decode = L * (24*n_out*d^2 + 4*d*(n_out*n_in + n_out*(n_out-1)/2))."""
    if n_in < 0 or n_out < 0:
        raise ValueError("n_in and n_out must be non-negative")
    if n_out == 0:
        return 0.0
    d = float(spec.d_model)
    L = float(spec.n_layers)
    kv_steps = float(n_out * n_in + (n_out * (n_out - 1)) / 2.0)
    return L * spec.active_param_fraction * (24.0 * n_out * d * d + 4.0 * d * kv_steps)


def prefill_memory_ops(spec: TransformerArchSpec, n_in: int) -> float:
    """SweetSpot Sec. 4.2.1: M_prefill = L * (10*n_in*d + 10*d^2 + 2*n_in^2*n_q)."""
    if n_in < 0:
        raise ValueError("n_in must be non-negative")
    if n_in == 0:
        return 0.0
    d = float(spec.d_model)
    L = float(spec.n_layers)
    nq = float(spec.n_heads)
    return L * spec.active_param_fraction * (10.0 * n_in * d + 10.0 * d * d + 2.0 * (n_in**2) * nq)


def decode_memory_ops(spec: TransformerArchSpec, n_in: int, n_out: int) -> float:
    """SweetSpot Sec. 4.2.2: M_decode = L * (7*d*n_out + 10*d^2*n_out + (n_q+d)*(n_in*n_out + n_out*(n_out-1)/2))."""
    if n_in < 0 or n_out < 0:
        raise ValueError("n_in and n_out must be non-negative")
    if n_out == 0:
        return 0.0
    d = float(spec.d_model)
    L = float(spec.n_layers)
    nq = float(spec.n_heads)
    kv_steps = float(n_in * n_out + (n_out * (n_out - 1)) / 2.0)
    return L * spec.active_param_fraction * (7.0 * d * n_out + 10.0 * d * d * n_out + (nq + d) * kv_steps)


def compute_complexity_breakdown(
    spec: TransformerArchSpec, n_in: int, n_out: int
) -> ComplexityBreakdown:
    """Compute full FLOPs + memory traffic breakdown for (n_in, n_out)."""
    return ComplexityBreakdown(
        prefill_flops=prefill_flops(spec, n_in),
        decode_flops=decode_flops(spec, n_in, n_out),
        prefill_memory_ops=prefill_memory_ops(spec, n_in),
        decode_memory_ops=decode_memory_ops(spec, n_in, n_out),
    )


def integrate_trapezoidal_power_energy_j(
    samples: Iterable[tuple[float, float]],
) -> float:
    """SweetSpot Sec. 5.1.3 trapezoidal integration over (timestamp_s, power_w)."""
    ordered = sorted((finite(t, "timestamp_s"), finite(p, "power_w")) for t, p in samples)
    if len(ordered) < 2:
        raise ValueError("At least two power samples are required for trapezoidal integration")
    total_j = 0.0
    for (t0, p0), (t1, p1) in zip(ordered, ordered[1:]):
        dt = t1 - t0
        if dt < 0:
            raise ValueError("Timestamps must be non-decreasing")
        if p0 < 0 or p1 < 0:
            raise ValueError("Power samples must be non-negative")
        total_j += 0.5 * (p0 + p1) * dt
    return total_j


@dataclass(frozen=True, slots=True)
class SweetSpotFlopsOnlyParams:
    """Eq. (4): 5-parameter FLOPs-only analytical model (theta_0..theta_4)."""

    theta0: float
    theta1: float
    theta2: float
    theta3: float
    theta4: float
    provenance: ParameterProvenance | None = None

    def __post_init__(self) -> None:
        for idx in range(5):
            object.__setattr__(self, f"theta{idx}", finite(getattr(self, f"theta{idx}"), f"theta{idx}"))


def sweetspot_flops_only_e_tok_j(
    params: SweetSpotFlopsOnlyParams, n_in: int, n_out: int
) -> float:
    """Eq. (4): E_tok = theta_0 + theta_1*n_in^2/n_out + theta_2*n_in + theta_3*n_in/n_out + theta_4*n_out."""
    if n_in < 0 or n_out <= 0:
        raise ValueError("n_in must be >= 0 and n_out must be > 0")
    x = float(n_in)
    y = float(n_out)
    return (
        params.theta0
        + params.theta1 * (x * x) / y
        + params.theta2 * x
        + params.theta3 * x / y
        + params.theta4 * y
    )


@dataclass(frozen=True, slots=True)
class SweetSpotParams:
    """Eq. (5): Complete 6-parameter SweetSpot model (FLOPs + memory traffic)."""

    theta0: float
    theta1: float
    theta2: float
    theta3: float
    theta4: float
    theta5: float
    provenance: ParameterProvenance | None = None

    def __post_init__(self) -> None:
        for idx in range(6):
            object.__setattr__(self, f"theta{idx}", finite(getattr(self, f"theta{idx}"), f"theta{idx}"))


def sweetspot_complete_e_tot_j(params: SweetSpotParams, n_in: int, n_out: int) -> float:
    """Eq. (5) total energy [J]:
    E_tot(n_in, n_out) = theta_0*n_out + theta_1*n_in^2 + theta_2*n_out*n_in
                         + theta_3*n_in + theta_4*n_out^2 + theta_5
    """
    if n_in < 0 or n_out <= 0:
        raise ValueError("n_in must be >= 0 and n_out must be > 0")
    x = float(n_in)
    y = float(n_out)
    return (
        params.theta0 * y
        + params.theta1 * (x * x)
        + params.theta2 * y * x
        + params.theta3 * x
        + params.theta4 * (y * y)
        + params.theta5
    )


def sweetspot_complete_e_tok_j(params: SweetSpotParams, n_in: int, n_out: int) -> float:
    """Eq. (5) energy per output token [J/tok] = E_tot(n_in, n_out) / n_out."""
    return sweetspot_complete_e_tot_j(params, n_in, n_out) / float(n_out)


def sweetspot_complete_tok_per_j(params: SweetSpotParams, n_in: int, n_out: int) -> float | None:
    """Sec. 5.1.3 energy efficiency [tok/J] = 1 / E_tok (None if E_tok <= 0)."""
    e_tok = sweetspot_complete_e_tok_j(params, n_in, n_out)
    if e_tok <= 0.0:
        return None
    return 1.0 / e_tok


def sweetspot_optimal_output_tokens(params: SweetSpotParams, n_in: int) -> float | None:
    """Eq. (6) analytical optimal output sequence length n_out*(n_in):
        n_out*(n_in) = sqrt((theta_1 * n_in^2 + theta_3 * n_in + theta_5) / theta_4)

    Returns None when theta_4 <= 0 or numerator <= 0 (meaning E_tok has no finite
    interior stationary point / decreases monotonically over positive n_out).
    """
    if n_in < 0:
        raise ValueError("n_in must be non-negative")
    if params.theta4 <= 0.0:
        return None
    x = float(n_in)
    numerator = params.theta1 * (x * x) + params.theta3 * x + params.theta5
    if numerator <= 0.0:
        return None
    return math.sqrt(numerator / params.theta4)


@dataclass(frozen=True, slots=True)
class CalibrationPoint:
    """Observed calibration trace aggregated at a (n_in, n_out) operating point."""

    n_in: int
    n_out: int
    observed_total_energy_j: float

    def __post_init__(self) -> None:
        if self.n_in < 0 or self.n_out <= 0:
            raise ValueError("n_in must be >= 0 and n_out must be > 0")
        e = finite(self.observed_total_energy_j, "observed_total_energy_j")
        if e <= 0.0:
            raise ValueError("observed_total_energy_j must be strictly positive")
        object.__setattr__(self, "observed_total_energy_j", e)

    @property
    def observed_e_tok_j(self) -> float:
        return self.observed_total_energy_j / float(self.n_out)


@dataclass(frozen=True, slots=True)
class CalibrationDomain:
    """Valid calibration envelope observed during parameter fitting."""

    n_in_min: int
    n_in_max: int
    n_out_min: int
    n_out_max: int

    def contains(self, n_in: int, n_out: int) -> bool:
        return (
            self.n_in_min <= n_in <= self.n_in_max
            and self.n_out_min <= n_out <= self.n_out_max
        )


@dataclass(frozen=True, slots=True)
class SweetSpotFittedModel:
    """Calibrated SweetSpot Eq. (5) model with fit diagnostics & domain limits."""

    params: SweetSpotParams
    domain: CalibrationDomain
    objective: str
    n_points: int
    mape_percent: float
    smape_percent: float
    rmse_e_tok_j: float
    method_record: ScientificMethodRecord = SWEETSPOT_METHOD_RECORD


def _solve_linear_system(matrix: list[list[float]], rhs: list[float]) -> list[float]:
    """Pure-Python Gaussian elimination with partial pivoting."""
    n = len(rhs)
    aug = [row[:] + [rhs[i]] for i, row in enumerate(matrix)]
    for col in range(n):
        pivot_row = max(range(col, n), key=lambda r: abs(aug[r][col]))
        if abs(aug[pivot_row][col]) < 1e-18:
            raise ValueError("Design matrix is singular or ill-conditioned; provide richer (n_in, n_out) grid")
        aug[col], aug[pivot_row] = aug[pivot_row], aug[col]
        pivot = aug[col][col]
        for j in range(col, n + 1):
            aug[col][j] /= pivot
        for r in range(n):
            if r != col and aug[r][col] != 0.0:
                factor = aug[r][col]
                for j in range(col, n + 1):
                    aug[r][j] -= factor * aug[col][j]
    return [aug[i][n] for i in range(n)]


def fit_sweetspot_model(
    points: Sequence[CalibrationPoint],
    *,
    objective: str = "relative_e_tok",
    ridge_lambda: float = 0.0,
    provenance: ParameterProvenance | None = None,
) -> SweetSpotFittedModel:
    """Fit SweetSpot Eq. (5) theta_0..theta_5 using pure-Python weighted least squares.

    Objectives supported:
        - ``"relative_e_tok"``: minimizes sum((E_tok_hat - E_tok)/E_tok)^2, matching
          non-linear relative least squares / MAPE optimization on per-token energy.
        - ``"relative_e_tot"``: minimizes sum((E_tot_hat - E_tot)/E_tot)^2.
        - ``"absolute_e_tok"``: minimizes sum((E_tok_hat - E_tok)^2).
    """
    pts = tuple(points)
    if len(pts) < 6:
        raise ValueError("At least 6 distinct (n_in, n_out) calibration points are required for Eq. (5)")
    reg = finite(ridge_lambda, "ridge_lambda")
    if reg < 0.0:
        raise ValueError("ridge_lambda must be non-negative")
    if objective not in {"relative_e_tok", "relative_e_tot", "absolute_e_tok"}:
        raise ValueError(f"Unsupported objective: {objective!r}")

    # Build normal equations X^T X theta = X^T y
    xtx = [[0.0] * 6 for _ in range(6)]
    xty = [0.0] * 6

    for pt in pts:
        x = float(pt.n_in)
        y = float(pt.n_out)
        if objective == "relative_e_tot":
            basis = [y, x * x, x * y, x, y * y, 1.0]
            target = pt.observed_total_energy_j
            inv_scale = 1.0 / target
            row = [b * inv_scale for b in basis]
            rhs_val = 1.0
        else:
            basis = [1.0, (x * x) / y, x, x / y, y, 1.0 / y]
            target = pt.observed_e_tok_j
            if objective == "relative_e_tok":
                inv_scale = 1.0 / target
                row = [b * inv_scale for b in basis]
                rhs_val = 1.0
            else:
                row = basis
                rhs_val = target

        for i in range(6):
            xty[i] += row[i] * rhs_val
            for j in range(6):
                xtx[i][j] += row[i] * row[j]

    if reg > 0.0:
        for i in range(6):
            xtx[i][i] += reg

    theta = _solve_linear_system(xtx, xty)

    prov = provenance or ParameterProvenance(
        parameter_set_id="user-calibrated-sweetspot",
        source_type="user_calibrated",
        calibration_scope=(
            f"n_in=[{min(p.n_in for p in pts)},{max(p.n_in for p in pts)}], "
            f"n_out=[{min(p.n_out for p in pts)},{max(p.n_out for p in pts)}], "
            f"n={len(pts)}"
        ),
    )
    params = SweetSpotParams(
        theta0=theta[0],
        theta1=theta[1],
        theta2=theta[2],
        theta3=theta[3],
        theta4=theta[4],
        theta5=theta[5],
        provenance=prov,
    )

    abs_pct_errors: list[float] = []
    smape_terms: list[float] = []
    sq_errors: list[float] = []
    for pt in pts:
        obs = pt.observed_e_tok_j
        pred = sweetspot_complete_e_tok_j(params, pt.n_in, pt.n_out)
        err = pred - obs
        sq_errors.append(err * err)
        abs_pct_errors.append(abs(err) / obs * 100.0)
        denom = abs(pred) + abs(obs)
        smape_terms.append((2.0 * abs(err) / denom * 100.0) if denom > 0 else 0.0)

    domain = CalibrationDomain(
        n_in_min=min(p.n_in for p in pts),
        n_in_max=max(p.n_in for p in pts),
        n_out_min=min(p.n_out for p in pts),
        n_out_max=max(p.n_out for p in pts),
    )
    return SweetSpotFittedModel(
        params=params,
        domain=domain,
        objective=objective,
        n_points=len(pts),
        mape_percent=sum(abs_pct_errors) / len(pts),
        smape_percent=sum(smape_terms) / len(pts),
        rmse_e_tok_j=math.sqrt(sum(sq_errors) / len(pts)),
    )


class SweetSpotEstimator:
    """CasualWatt cloud-server adapter wrapping a calibrated SweetSpot model."""

    method = "sweetspot-eq5-calibrated"
    domain = "cloud_server"

    def __init__(self, fitted_model: SweetSpotFittedModel, *, pue: float = 1.0) -> None:
        pue_val = finite(pue, "pue")
        if pue_val < 1.0:
            raise ValueError("pue must be >= 1.0")
        self._model = fitted_model
        self._pue = pue_val

    @property
    def fitted_model(self) -> SweetSpotFittedModel:
        return self._model

    def estimate(self, *, n_in: int, n_out: int) -> EnergyQuantity | None:
        """Predict server-boundary total inference energy [J], or None if invalid/non-positive."""
        if n_in < 0 or n_out <= 0:
            return None
        e_it_j = sweetspot_complete_e_tot_j(self._model.params, n_in, n_out)
        if not math.isfinite(e_it_j) or e_it_j <= 0.0:
            return None
        total_j = e_it_j * self._pue
        in_domain = self._model.domain.contains(n_in, n_out)
        n_star = sweetspot_optimal_output_tokens(self._model.params, n_in)
        prov = self._model.params.provenance
        notes = [
            "modelled calibrated SweetSpot Eq. (5) estimate (NOT a physical measurement)",
            f"calibration_mape_percent={self._model.mape_percent:.4f}",
            f"pue={self._pue}",
            f"it_energy_j={e_it_j}",
            f"in_calibration_domain={in_domain}",
        ]
        if prov is not None:
            notes.append(f"parameter_provenance={prov.source_type}:{prov.parameter_set_id}")
        if not in_domain:
            notes.append("WARNING:EXTRAPOLATION_OUTSIDE_CALIBRATION_DOMAIN")
        if n_star is not None:
            notes.append(f"optimal_output_tokens_eq6={n_star:.2f}")
        return EnergyQuantity(
            joules=total_j,
            kind=EnergyKind.MODELLED,
            method=self.method,
            domain=self.domain,
            uncertainty_j=None,
            qualified_for_gum=False,
            inputs=("n_in", "n_out", "calibrated_theta_0_to_5", "pue"),
            notes=tuple(notes),
        )
