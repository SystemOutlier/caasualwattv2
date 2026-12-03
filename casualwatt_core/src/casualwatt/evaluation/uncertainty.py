"""Statistical uncertainty on continuous energy/power samples and proportions (P4.12)."""
from __future__ import annotations

from dataclasses import dataclass
from math import ceil, floor, log, sqrt
from random import Random
from statistics import fmean
from typing import Callable, Optional, Sequence, Union

from .records import wilson_interval

BOOTSTRAP_SEED = 20261104
BOOTSTRAP_RESAMPLES = 2000

_T_DF_NORMAL_CUTOFF = 30
_T_CRIT_95 = {
    1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
    6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
    11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
    16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086,
    21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060,
    26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042,
}


@dataclass(frozen=True, slots=True)
class SampleStatistics:
    method: str
    n: int
    valid: bool
    reason: str
    value: Optional[float]
    ci_lower: Optional[float]
    ci_upper: Optional[float]


def _finite_values(values: Sequence[Optional[Union[int, float]]]) -> list[float]:
    out: list[float] = []
    for v in values:
        if v is None or isinstance(v, bool):
            continue
        try:
            fv = float(v)
        except (TypeError, ValueError, OverflowError):
            continue
        if not (fv != fv or fv in (float("inf"), float("-inf"))):
            out.append(fv)
    return out


def sample_mean(values: Sequence[Optional[Union[int, float]]]) -> Optional[float]:
    finiti = _finite_values(values)
    return fmean(finiti) if finiti else None


def sample_std(values: Sequence[Optional[Union[int, float]]]) -> Optional[float]:
    """Sample standard deviation (ddof=1); None when n < 2 (P4.12)."""
    finiti = _finite_values(values)
    n = len(finiti)
    if n < 2:
        return None
    mean_v = fmean(finiti)
    var = sum((x - mean_v) ** 2 for x in finiti) / (n - 1)
    return sqrt(var)


def _normal_ppf(p: float) -> float:
    if p <= 0.0:
        return -8.0
    if p >= 1.0:
        return 8.0
    a = [
        -3.969683028665376e+01, 2.209460984245205e+02,
        -2.759285104469687e+02, 1.383577518672690e+02,
        -3.066479806614716e+01, 2.506628277459239e+00,
    ]
    b = [
        -5.447609879822406e+01, 1.615858368580409e+02,
        -1.556989798598866e+02, 6.680131188771972e+01,
        -1.328068155288572e+01,
    ]
    c = [
        -7.784894002430293e-03, -3.223964580411365e-01,
        -2.400758277161838e+00, -2.549732539343734e+00,
        4.374664141464968e+00, 2.938163982698783e+00,
    ]
    d = [
        7.784695709041462e-03, 3.224671290700398e-01,
        2.445134137142996e+00, 3.754408661907416e+00,
    ]
    plow = 0.02425
    phigh = 1.0 - plow
    if p < plow:
        q = sqrt(-2.0 * log(p))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    if p <= phigh:
        q = p - 0.5
        r = q * q
        return (
            (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5])
            * q
            / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0)
        )
    q = sqrt(-2.0 * log(1.0 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
        (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
    )


def _t_crit(df: int, confidence: float) -> float:
    if confidence <= 0.0 or confidence >= 1.0 or df <= 0:
        return float("nan")
    if df > _T_DF_NORMAL_CUTOFF:
        return _normal_ppf((1.0 + confidence) / 2.0)
    crit95 = _T_CRIT_95.get(df)
    if crit95 is None:
        return _normal_ppf((1.0 + confidence) / 2.0)
    if abs(confidence - 0.95) < 1e-12:
        return crit95
    z = _normal_ppf((1.0 + confidence) / 2.0)
    z95 = _normal_ppf(0.975)
    return crit95 * (z / z95) if z95 != 0 else crit95


def _percentile(values: list[float], q: float) -> float:
    if not values:
        return float("nan")
    ordered = sorted(values)
    pos = (len(ordered) - 1) * q
    lo = floor(pos)
    hi = ceil(pos)
    if lo == hi:
        return ordered[lo]
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (pos - lo)


def mean_ci_t(
    values: Sequence[Optional[Union[int, float]]],
    confidence: float = 0.95,
) -> SampleStatistics:
    """Student-t CI for continuous samples; invalid for n == 3 per Rule P4.12."""
    method = "mean-ci-t"
    finiti = _finite_values(values)
    n = len(finiti)
    if n == 0:
        return SampleStatistics(method, n, False, "empty_or_nonfinite_sample", None, None, None)
    if n < 2:
        return SampleStatistics(method, n, False, "n_lt_2_cannot_estimate_variance", None, None, None)
    if n == 3:
        return SampleStatistics(
            method,
            n,
            False,
            "n=3: variance CI disabled per Rule P4.12; use semi-range uncertainty budget",
            None,
            None,
            None,
        )
    mean_v = fmean(finiti)
    std_v = sample_std(finiti)
    if std_v is None:
        return SampleStatistics(method, n, False, "std_unavailable", None, None, None)
    crit = _t_crit(n - 1, confidence)
    margin = crit * (std_v / sqrt(n))
    return SampleStatistics(method, n, True, "", mean_v, mean_v - margin, mean_v + margin)


def bootstrap_percentile_ci(
    values: Sequence[Optional[Union[int, float]]],
    statistic: Callable[[Sequence[float]], Optional[float]] = sample_mean,
    n_resamples: int = BOOTSTRAP_RESAMPLES,
    seed: int = BOOTSTRAP_SEED,
    confidence: float = 0.95,
) -> SampleStatistics:
    method = "bootstrap-percentile"
    finiti = _finite_values(values)
    n = len(finiti)
    if n < 2:
        return SampleStatistics(method, n, False, "n_lt_2_bootstrap_unavailable", None, None, None)
    if n_resamples < 1:
        return SampleStatistics(method, n, False, "n_resamples_lt_1", None, None, None)
    point = statistic(finiti)
    if point is None:
        return SampleStatistics(method, n, False, "point_statistic_unavailable", None, None, None)
    rng = Random(seed)
    estimates: list[float] = []
    for _ in range(n_resamples):
        sample = [finiti[rng.randrange(n)] for _ in range(n)]
        est = statistic(sample)
        if est is not None:
            estimates.append(est)
    if len(estimates) < 2:
        return SampleStatistics(method, n, False, "degenerate_bootstrap", None, None, None)
    estimates.sort()
    alpha_tail = (1.0 - confidence) / 2.0
    lo = _percentile(estimates, alpha_tail)
    hi = _percentile(estimates, 1.0 - alpha_tail)
    return SampleStatistics(method, n, True, "", point, lo, hi)


def wilson_ci_proportion(
    successes: int,
    trials: int,
    confidence: float = 0.95,
) -> SampleStatistics:
    method = "wilson-proportion"
    if trials < 1:
        return SampleStatistics(method, trials, False, "trials_lt_1", None, None, None)
    if successes < 0 or successes > trials:
        return SampleStatistics(method, trials, False, "successes_out_of_range", None, None, None)
    bounds = wilson_interval(successes, trials, confidence)
    assert bounds is not None
    return SampleStatistics(method, trials, True, "", successes / trials, bounds[0], bounds[1])
