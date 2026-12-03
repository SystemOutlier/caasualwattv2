"""Ex-post baseline statistical diagnostics & transient detection (from main-integration).

Pure analysis primitives (never triggers hardware sampling). Preserves
BaselineStatistics, ExtendedBaselineAnalyzer (9-window reference / transient drift),
and iqr_filter for research diagnostics and pilot comparisons.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import math
from statistics import median as _median
from typing import List, Optional, Tuple


def _is_finite(value) -> bool:
    try:
        return math.isfinite(float(value))
    except (TypeError, ValueError):
        return False


def _compute_iqr(values: List[float]) -> float:
    if not values:
        return 0.0
    sorted_vals = sorted(values)
    n = len(sorted_vals)
    if n < 2:
        return 0.0
    q1_idx = n // 4
    q1 = (sorted_vals[q1_idx - 1] + sorted_vals[q1_idx]) / 2.0 if n % 4 == 0 else sorted_vals[q1_idx]
    q3_idx = 3 * n // 4
    q3 = (sorted_vals[q3_idx - 1] + sorted_vals[q3_idx]) / 2.0 if n % 4 == 0 else sorted_vals[q3_idx]
    return q3 - q1


def compute_half_split_drift(values: List[float]) -> Tuple[float, float, float]:
    """Temporal drift between first half and second half medians [W]."""
    if len(values) < 2:
        return 0.0, values[0] if values else 0.0, 0.0
    mid = len(values) // 2
    first_median = _median(values[:mid])
    second_median = _median(values[mid:])
    return abs(second_median - first_median), first_median, second_median


def iqr_filter(values: List[float], k: float = 1.5) -> List[float]:
    if len(values) < 2:
        return list(values)
    sorted_vals = sorted(values)
    n = len(sorted_vals)
    q1_idx = n // 4
    q1 = (sorted_vals[q1_idx - 1] + sorted_vals[q1_idx]) / 2.0 if n % 4 == 0 else sorted_vals[q1_idx]
    q3_idx = 3 * n // 4
    q3 = (sorted_vals[q3_idx - 1] + sorted_vals[q3_idx]) / 2.0 if n % 4 == 0 else sorted_vals[q3_idx]
    iqr = q3 - q1
    if iqr <= 0.0:
        return list(values)
    lower = q1 - k * iqr
    upper = q3 + k * iqr
    return [v for v in values if lower <= v <= upper]


@dataclass(frozen=True)
class BaselineStatistics:
    window_count: int
    power_mean_w: float
    power_std_w: float
    cv_pct: float
    power_median_w: float
    power_iqr_w: float
    duration_s: float
    cpu_utilization_avg: Optional[float]
    stability_status: str
    notes: List[str] = field(default_factory=list)

    @classmethod
    def from_power_windows(
        cls,
        powers: List[Tuple[float, float]],
        cpu_samples: Optional[List[Tuple[float, float]]] = None,
        cv_max_pct: float = 10.0,
    ) -> BaselineStatistics:
        notes: List[str] = []
        valid_powers: List[Tuple[float, float]] = []
        for power_w, dt_s in powers:
            if not _is_finite(power_w) or not _is_finite(dt_s) or dt_s <= 0 or power_w < 0:
                notes.append(f"discarded invalid window ({power_w}, {dt_s})")
                continue
            valid_powers.append((float(power_w), float(dt_s)))
        if not valid_powers:
            return cls(0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, None, "not_evaluated", notes or ["no valid windows"])
        vals = [p for p, _ in valid_powers]
        duration_s = sum(dt for _, dt in valid_powers)
        n = len(vals)
        mean_w = sum(vals) / n
        if mean_w == 0.0:
            return cls(n, 0.0, 0.0, 0.0, 0.0, 0.0, duration_s, None, "insufficient_data", notes + ["mean power = 0 W"])
        std_w = 0.0 if n < 2 else math.sqrt(sum((p - mean_w) ** 2 for p in vals) / (n - 1))
        cv_pct = (std_w / mean_w) * 100.0
        cpu_avg = None
        if cpu_samples:
            valid_cpu = [(c, dt) for c, dt in cpu_samples if dt > 0]
            total_dt = sum(dt for _, dt in valid_cpu)
            if total_dt > 0:
                cpu_avg = sum(c * dt for c, dt in valid_cpu) / total_dt
        status = "insufficient_data" if n < 2 else ("unstable" if cv_pct > cv_max_pct else "stable")
        return cls(
            window_count=n,
            power_mean_w=round(mean_w, 4),
            power_std_w=round(std_w, 4),
            cv_pct=round(cv_pct, 4),
            power_median_w=round(_median(vals), 4),
            power_iqr_w=round(_compute_iqr(vals), 4),
            duration_s=round(duration_s, 4),
            cpu_utilization_avg=round(cpu_avg, 4) if cpu_avg is not None else None,
            stability_status=status,
            notes=notes,
        )


@dataclass(frozen=True)
class ExtendedBaselineResult:
    official_median_w: float
    extended_median_w: float
    window_count: int
    official_window_count: int
    power_mean_w: float
    power_std_w: float
    cv_pct: float
    power_iqr_w: float
    power_min_w: float
    power_max_w: float
    drift_w: float
    first_half_median_w: float
    second_half_median_w: float
    stability_status: str
    transient_detected: bool
    notes: List[str] = field(default_factory=list)


class ExtendedBaselineAnalyzer:
    """Ex-post transient & multi-window baseline analyzer (default 3..9 windows)."""

    def __init__(
        self,
        official_count: int = 3,
        max_windows: int = 9,
        cv_max_pct: float = 10.0,
        transient_threshold_w: float = 1.0,
    ) -> None:
        self.official_count = official_count
        self.max_windows = max_windows
        self.cv_max_pct = cv_max_pct
        self.transient_threshold_w = transient_threshold_w

    def analyze(self, powers: List[Tuple[float, float]]) -> ExtendedBaselineResult:
        notes: List[str] = []
        valid: List[Tuple[float, float]] = []
        for power_w, dt_s in powers:
            if not _is_finite(power_w) or not _is_finite(dt_s) or dt_s <= 0 or power_w < 0:
                notes.append(f"discarded invalid window ({power_w}, {dt_s})")
                continue
            valid.append((float(power_w), float(dt_s)))
        if len(valid) > self.max_windows:
            notes.append(f"truncated excess windows to {self.max_windows}")
            valid = valid[: self.max_windows]
        if not valid:
            return ExtendedBaselineResult(
                0.0, 0.0, 0, self.official_count, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
                "not_evaluated", False, notes or ["no valid windows"],
            )
        vals = [p for p, _ in valid]
        n = len(vals)
        official_median = _median(vals[: self.official_count])
        mean_w = sum(vals) / n
        if mean_w == 0.0:
            return ExtendedBaselineResult(
                round(official_median, 4), 0.0, n, self.official_count,
                0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
                "insufficient_data", False, notes + ["mean power = 0 W"],
            )
        std_w = 0.0 if n < 2 else math.sqrt(sum((p - mean_w) ** 2 for p in vals) / (n - 1))
        cv_pct = (std_w / mean_w) * 100.0
        drift_w, h1, h2 = compute_half_split_drift(vals)
        transient = cv_pct <= self.cv_max_pct and drift_w > self.transient_threshold_w
        if n < 2:
            status = "insufficient_data"
        elif transient:
            status = "transient"
        elif cv_pct > self.cv_max_pct:
            status = "unstable"
        else:
            status = "stable"
        return ExtendedBaselineResult(
            official_median_w=round(official_median, 4),
            extended_median_w=round(_median(vals), 4),
            window_count=n,
            official_window_count=self.official_count,
            power_mean_w=round(mean_w, 4),
            power_std_w=round(std_w, 4),
            cv_pct=round(cv_pct, 4),
            power_iqr_w=round(_compute_iqr(vals), 4),
            power_min_w=round(min(vals), 4),
            power_max_w=round(max(vals), 4),
            drift_w=round(drift_w, 4),
            first_half_median_w=round(h1, 4),
            second_half_median_w=round(h2, 4),
            stability_status=status,
            transient_detected=transient,
            notes=notes,
        )
