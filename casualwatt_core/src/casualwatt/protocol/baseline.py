"""Session-matched pre/post block baseline analysis (v2 + legacy P1.3 profile).

Combines the immutable pre/post block analyzer from architecture/rebuild-v2 with:
- Bartlett/Newey-West autocorrelation-adjusted robust median standard error
  (accounting for asymptotic median efficiency sqrt(pi/2) and effective sample
  size n_eff, plus quantization/MAD-collapse safeguard);
- True relative pre/post drift evaluation that never dilutes relative drift on
  low-power (< 1 W) baselines;
- Strict consistency between within-window CV, between-block CV, and overall
  stability verdicts;
- Enclosing conservative bounds around the baseline estimate for small block
  counts (Rule P4.12 for n <= 3 blocks per phase) and GUM Type B drift
  propagation.
"""
from __future__ import annotations

from dataclasses import dataclass
from math import isfinite, pi, sqrt
from statistics import median, stdev
from typing import Sequence

from ..domain import BaselineSnapshot, EnergyReading

_MEDIAN_EFFICIENCY_FACTOR = sqrt(pi / 2.0)  # ~1.2533141373 for Gaussian asymptotic median SE
_MAD_NORMAL_CONSISTENCY = 1.4826
_MIN_SAMPLES_FOR_ACF = 6


@dataclass(frozen=True, slots=True)
class PowerObservation:
    monotonic_s: float
    power_w: float
    counter_start: EnergyReading | None = None
    counter_end: EnergyReading | None = None
    timestamp_utc: str | None = None
    requested_interval_s: float | None = None

    def __post_init__(self) -> None:
        if not isfinite(float(self.monotonic_s)):
            raise ValueError("monotonic_s must be finite")
        if not isfinite(float(self.power_w)) or self.power_w < 0:
            raise ValueError("power_w must be finite and non-negative")
        if (self.counter_start is None) != (self.counter_end is None):
            raise ValueError("counter interval readings must both be present or absent")
        if self.counter_start is not None:
            if (
                self.counter_start.counter_id,
                self.counter_start.method,
                self.counter_start.domain,
            ) != (
                self.counter_end.counter_id,
                self.counter_end.method,
                self.counter_end.domain,
            ):
                raise ValueError("counter interval identity changed")
            if self.counter_end.monotonic_s <= self.counter_start.monotonic_s:
                raise ValueError("counter interval timestamps must increase")
            if self.counter_end.value_j < self.counter_start.value_j:
                raise ValueError("counter interval energy must not decrease")

    @property
    def actual_interval_s(self) -> float | None:
        if self.counter_start is None or self.counter_end is None:
            return None
        return self.counter_end.monotonic_s - self.counter_start.monotonic_s


@dataclass(frozen=True, slots=True)
class BaselineWindow:
    window_id: str
    start_monotonic_s: float
    end_monotonic_s: float
    observations: tuple[PowerObservation, ...]

    def __post_init__(self) -> None:
        if not self.window_id.strip():
            raise ValueError("window_id is required")
        start, end = float(self.start_monotonic_s), float(self.end_monotonic_s)
        if not isfinite(start) or not isfinite(end) or end <= start:
            raise ValueError("window bounds must be finite and ordered")
        if not self.observations:
            raise ValueError("window must contain observations")
        times = [o.monotonic_s for o in self.observations]
        if any(t < start or t > end for t in times):
            raise ValueError("observation lies outside window bounds")
        if any(b <= a for a, b in zip(times, times[1:])):
            raise ValueError("observation timestamps must be strictly increasing")

    @property
    def duration_s(self) -> float:
        return self.end_monotonic_s - self.start_monotonic_s

    @property
    def powers_w(self) -> tuple[float, ...]:
        return tuple(o.power_w for o in self.observations)


@dataclass(frozen=True, slots=True)
class BaselineProtocolConfig:
    protocol_version: str = "baseline-v2"
    min_samples_per_window: int = 6
    min_window_duration_s: float = 3.0
    max_cv_percent: float = 10.0
    max_pre_post_drift_percent: float = 15.0
    # Low-power diagnostic threshold (W). Never used to deflate true relative drift %.
    relative_drift_floor_w: float = 1e-3
    baseline_type: str = "system_idle"  # "system_idle" | "resident_floor"
    max_absolute_drift_w: float | None = None

    def __post_init__(self) -> None:
        if not self.protocol_version.strip():
            raise ValueError("protocol_version is required")
        if isinstance(self.min_samples_per_window, bool) or self.min_samples_per_window < 2:
            raise ValueError("min_samples_per_window must be at least 2")
        for name in (
            "min_window_duration_s",
            "max_cv_percent",
            "max_pre_post_drift_percent",
            "relative_drift_floor_w",
        ):
            value = float(getattr(self, name))
            if not isfinite(value) or value < 0:
                raise ValueError(f"{name} must be finite and non-negative")
        if self.min_window_duration_s <= 0 or self.relative_drift_floor_w <= 0:
            raise ValueError("duration and relative drift floor must be positive")
        if self.max_absolute_drift_w is not None:
            max_abs = float(self.max_absolute_drift_w)
            if not isfinite(max_abs) or max_abs <= 0:
                raise ValueError("max_absolute_drift_w must be finite and positive when provided")
        if self.baseline_type not in {"system_idle", "resident_floor"}:
            raise ValueError("baseline_type must be 'system_idle' or 'resident_floor'")


@dataclass(frozen=True, slots=True)
class _WindowStats:
    center_w: float
    within_cv_percent: float | None
    robust_se_w: float
    within_semi_range_w: float
    lag1_autocorrelation: float | None
    autocorrelation_inflation: float
    effective_sample_size: float
    acf_verified: bool
    mad_collapsed_with_variance: bool


@dataclass(frozen=True, slots=True)
class BaselineAnalysis:
    snapshot: BaselineSnapshot
    pre_median_w: float | None
    post_median_w: float | None
    pre_cv_percent: float | None
    post_cv_percent: float | None
    pre_post_drift_percent: float | None
    estimator_standard_error_w: float | None
    conservative_semi_range_w: float | None
    reasons: tuple[str, ...]
    pre_within_cv_max_percent: float | None = None
    pre_between_cv_percent: float | None = None
    post_within_cv_max_percent: float | None = None
    post_between_cv_percent: float | None = None
    pre_post_drift_absolute_w: float | None = None
    max_lag1_autocorrelation: float | None = None
    min_effective_sample_size: float | None = None
    autocorrelation_accounted: bool = False


def _bartlett_autocorrelation(values: Sequence[float]) -> tuple[float | None, float, float, bool]:
    """Estimate lag-1 ACF and Bartlett/Newey-West variance inflation factor.

    Returns ``(lag1_rho, inflation_factor, n_eff, acf_verified)``.
    Conservatively clamps ``inflation_factor >= 1.0`` so noisy negative finite-sample
    autocorrelations never deflate the standard error below the i.i.d. baseline.
    """
    n = len(values)
    if n < _MIN_SAMPLES_FOR_ACF:
        return None, 1.0, float(max(1, n)), False

    mean_v = sum(values) / n
    centered = [v - mean_v for v in values]
    denom = sum(c * c for c in centered)
    if denom <= 1e-18:
        # Constant / quantized signal: autocorrelation structure cannot be identified
        return None, 1.0, float(n), False

    max_lag = max(1, min(n // 3, int(4.0 * ((n / 100.0) ** (2.0 / 9.0))) + 1, n - 2))
    rho1: float | None = None
    weighted_sum = 0.0
    for lag in range(1, max_lag + 1):
        num = sum(centered[i] * centered[i + lag] for i in range(n - lag))
        rho_k = max(-1.0, min(1.0, num / denom))
        if lag == 1:
            rho1 = rho_k
        bartlett_weight = 1.0 - (lag / (max_lag + 1.0))
        weighted_sum += bartlett_weight * rho_k

    # Conservative clamp >= 1.0 prevents finite-sample anti-persistence bias from understating SE
    inflation = max(1.0, 1.0 + 2.0 * weighted_sum)
    n_eff = max(1.0, float(n) / inflation)
    return rho1, inflation, n_eff, True


class SessionBaselineAnalyzer:
    """Analyze pre-only (legacy P1.3) or bracketed pre/post (v2) baseline windows."""

    def __init__(self, config: BaselineProtocolConfig):
        self.config = config

    @staticmethod
    def _window_statistics(window: BaselineWindow) -> _WindowStats:
        values = window.powers_w
        n = len(values)
        mean_w = sum(values) / n
        sd_w = stdev(values) if n >= 2 else 0.0
        cv = (sd_w / mean_w * 100.0) if mean_w > 0.0 else None
        center = median(values)
        mad = median(tuple(abs(v - center) for v in values))
        mad_collapsed = (mad == 0.0 and sd_w > 0.0)
        scale_sigma = sd_w if mad_collapsed else (_MAD_NORMAL_CONSISTENCY * mad)

        rho1, inflation, n_eff, acf_verified = _bartlett_autocorrelation(values)
        robust_se = _MEDIAN_EFFICIENCY_FACTOR * scale_sigma / sqrt(n_eff)
        within_sr = (max(values) - min(values)) / 2.0
        return _WindowStats(
            center_w=center,
            within_cv_percent=cv,
            robust_se_w=robust_se,
            within_semi_range_w=within_sr,
            lag1_autocorrelation=rho1,
            autocorrelation_inflation=inflation,
            effective_sample_size=n_eff,
            acf_verified=acf_verified,
            mad_collapsed_with_variance=mad_collapsed,
        )

    @classmethod
    def _statistics(cls, window: BaselineWindow) -> tuple[float, float | None, float]:
        """Legacy 3-tuple accessor ``(center_w, within_cv_percent, robust_se_w)``."""
        ws = cls._window_statistics(window)
        return ws.center_w, ws.within_cv_percent, ws.robust_se_w

    def _summarize_phase(
        self,
        label: str,
        windows: tuple[BaselineWindow, ...],
        reasons: list[str],
    ) -> dict[str, object]:
        cfg = self.config
        centers: list[float] = []
        within_cvs: list[float | None] = []
        standard_errors: list[float] = []
        within_semi_ranges: list[float] = []
        lag1_rhos: list[float] = []
        n_effs: list[float] = []
        all_windows_acf_verified = True
        sufficient = True
        within_stable = True

        for index, window in enumerate(windows):
            if len(window.observations) < cfg.min_samples_per_window:
                sufficient = False
                reasons.append(f"{label}_block_{index}_insufficient_samples")
            if window.duration_s < cfg.min_window_duration_s:
                sufficient = False
                reasons.append(f"{label}_block_{index}_insufficient_duration")
            ws = self._window_statistics(window)
            centers.append(ws.center_w)
            within_cvs.append(ws.within_cv_percent)
            standard_errors.append(ws.robust_se_w)
            within_semi_ranges.append(ws.within_semi_range_w)
            n_effs.append(ws.effective_sample_size)
            if ws.lag1_autocorrelation is not None:
                lag1_rhos.append(ws.lag1_autocorrelation)
            if not ws.acf_verified:
                all_windows_acf_verified = False
            if ws.mad_collapsed_with_variance:
                reasons.append(f"{label}_block_{index}_mad_zero_fallback_to_sample_stdev")
            if ws.within_cv_percent is None or ws.within_cv_percent > cfg.max_cv_percent:
                within_stable = False
                reasons.append(
                    f"{label}_block_{index}_within_window_variability_exceeds_limit_or_undefined"
                )

        phase_center = median(centers)
        within_cv_max = (
            max(cv for cv in within_cvs if cv is not None)
            if all(cv is not None for cv in within_cvs)
            else None
        )
        within_sr_max = max(within_semi_ranges)

        if len(centers) == 1:
            between_cv: float | None = None
            governing_cv = within_cv_max
            phase_se = standard_errors[0]
            phase_semi_range = within_sr_max
            between_stable = True
        else:
            mean_c = sum(centers) / len(centers)
            between_sd = stdev(centers)
            between_cv = (between_sd / mean_c * 100.0) if mean_c > 0.0 else None
            between_stable = between_cv is not None and between_cv <= cfg.max_cv_percent
            if not between_stable:
                reasons.append(f"{label}_between_block_variability_exceeds_limit_or_undefined")

            if within_cv_max is not None and between_cv is not None:
                governing_cv = max(within_cv_max, between_cv)
            else:
                governing_cv = None

            between_mad = median(tuple(abs(x - phase_center) for x in centers))
            between_scale = (
                between_sd
                if (between_mad == 0.0 and between_sd > 0.0)
                else _MAD_NORMAL_CONSISTENCY * between_mad
            )
            _, _, block_n_eff, _ = _bartlett_autocorrelation(centers)
            between_se = _MEDIAN_EFFICIENCY_FACTOR * between_scale / sqrt(block_n_eff)
            within_se = sqrt(sum(se * se for se in standard_errors)) / len(standard_errors)
            phase_se = sqrt(between_se * between_se + within_se * within_se)

            between_sr = max(abs(x - phase_center) for x in centers)
            phase_semi_range = max(between_sr, within_sr_max)

        phase_stable = within_stable and between_stable
        return {
            "center": phase_center,
            "centers": tuple(centers),
            "governing_cv": governing_cv,
            "within_cv_max": within_cv_max,
            "between_cv": between_cv,
            "se": phase_se,
            "semi_range": phase_semi_range,
            "within_sr_max": within_sr_max,
            "sufficient": sufficient,
            "stable": phase_stable,
            "all_windows_acf_verified": all_windows_acf_verified,
            "lag1_rhos": tuple(lag1_rhos),
            "n_effs": tuple(n_effs),
        }

    def analyze(
        self,
        *,
        pre: BaselineWindow,
        post: BaselineWindow,
        method: str,
        domain: str,
        session_id: str,
        profile_id: str,
    ) -> BaselineAnalysis:
        return self.analyze_blocks(
            pre=(pre,),
            post=(post,),
            method=method,
            domain=domain,
            session_id=session_id,
            profile_id=profile_id,
        )

    def analyze_pre_only(
        self,
        *,
        pre: tuple[BaselineWindow, ...],
        method: str,
        domain: str,
        session_id: str,
        profile_id: str,
    ) -> BaselineAnalysis:
        """Historical P1.3 baseline (median of pre-run blocks + enclosing semi-range)."""
        if not pre:
            raise ValueError("pre phase requires at least one block")
        if not all(v.strip() for v in (method, domain, session_id, profile_id)):
            raise ValueError("method, domain, session_id and profile_id are required")
        cfg = self.config
        reasons: list[str] = ["legacy_pre_only_no_post_drift_check"]
        summary = self._summarize_phase("pre", pre, reasons)

        pre_center = float(summary["center"])  # type: ignore[arg-type]
        phase_cv = summary["governing_cv"]
        phase_se = float(summary["se"])  # type: ignore[arg-type]
        semi_range = float(summary["semi_range"])  # type: ignore[arg-type]
        enough = bool(summary["sufficient"])
        stable = bool(summary["stable"])
        all_acf = bool(summary["all_windows_acf_verified"])
        lag1_rhos = tuple(summary["lag1_rhos"])  # type: ignore[arg-type]
        n_effs = tuple(summary["n_effs"])  # type: ignore[arg-type]

        stability = "insufficient_data" if not enough else "stable" if stable else "unstable"
        small_blocks = len(pre) <= 3
        acf_accounted = all_acf and (not small_blocks)
        conservative_bound = max(phase_se, semi_range)

        if small_blocks or not acf_accounted or stability != "stable":
            effective_u = conservative_bound
            std_u = None
            std_reason = (
                "autocorrelation_unverified_iid_mad_se_not_gum_qualified"
                if not all_acf
                else (
                    "small_sample_blocks_le_3_p412_conservative_bound_only"
                    if small_blocks
                    else "legacy_pre_only_or_unstable_not_gum_qualified"
                )
            )
            u_sem = "conservative_bound_p412"
        else:
            # Pre-only lacks post-workload drift verification, so never promote to GUM k=1
            effective_u = conservative_bound
            std_u = None
            std_reason = "legacy_pre_only_lacks_post_drift_verification"
            u_sem = "conservative_bound_p412"

        snapshot = BaselineSnapshot(
            power_w=pre_center,
            method=method,
            domain=domain,
            session_id=session_id,
            profile_id=profile_id,
            uncertainty_w=effective_u,
            stability=stability,
            protocol_version=cfg.protocol_version,
            baseline_type=cfg.baseline_type,
            standard_uncertainty_w=std_u,
            standard_uncertainty_reason=std_reason,
            conservative_bound_w=conservative_bound,
            uncertainty_semantics=u_sem,
            estimator_se_autocorrelation_accounted=acf_accounted,
        )
        return BaselineAnalysis(
            snapshot=snapshot,
            pre_median_w=pre_center,
            post_median_w=None,
            pre_cv_percent=phase_cv,  # type: ignore[arg-type]
            post_cv_percent=None,
            pre_post_drift_percent=None,
            estimator_standard_error_w=phase_se,
            conservative_semi_range_w=semi_range,
            reasons=tuple(reasons),
            pre_within_cv_max_percent=summary["within_cv_max"],  # type: ignore[arg-type]
            pre_between_cv_percent=summary["between_cv"],  # type: ignore[arg-type]
            post_within_cv_max_percent=None,
            post_between_cv_percent=None,
            pre_post_drift_absolute_w=None,
            max_lag1_autocorrelation=max(lag1_rhos) if lag1_rhos else None,
            min_effective_sample_size=min(n_effs) if n_effs else None,
            autocorrelation_accounted=acf_accounted,
        )

    def analyze_blocks(
        self,
        *,
        pre: tuple[BaselineWindow, ...],
        post: tuple[BaselineWindow, ...],
        method: str,
        domain: str,
        session_id: str,
        profile_id: str,
    ) -> BaselineAnalysis:
        """Analyze repeated, non-overlapping pre/post windows without discarding blocks."""
        if not pre or not post:
            raise ValueError("both baseline phases require at least one block")
        if not all(v.strip() for v in (method, domain, session_id, profile_id)):
            raise ValueError("method, domain, session_id and profile_id are required")
        blocks = tuple(pre) + tuple(post)
        if len({window.window_id for window in blocks}) != len(blocks):
            raise ValueError("all baseline blocks must have distinct IDs")
        for phase in (pre, post):
            if any(right.start_monotonic_s < left.end_monotonic_s for left, right in zip(phase, phase[1:])):
                raise ValueError("baseline blocks within a phase must not overlap")
        if post[0].start_monotonic_s < pre[-1].end_monotonic_s:
            raise ValueError("post-workload baseline blocks overlap pre-workload blocks")

        cfg = self.config
        reasons: list[str] = []

        pre_s = self._summarize_phase("pre", pre, reasons)
        post_s = self._summarize_phase("post", post, reasons)

        pre_center = float(pre_s["center"])  # type: ignore[arg-type]
        post_center = float(post_s["center"])  # type: ignore[arg-type]
        pre_centers: tuple[float, ...] = pre_s["centers"]  # type: ignore[assignment]
        post_centers: tuple[float, ...] = post_s["centers"]  # type: ignore[assignment]
        pre_se = float(pre_s["se"])  # type: ignore[arg-type]
        post_se = float(post_s["se"])  # type: ignore[arg-type]
        pre_within_sr = float(pre_s["within_sr_max"])  # type: ignore[arg-type]
        post_within_sr = float(post_s["within_sr_max"])  # type: ignore[arg-type]

        estimate = (pre_center + post_center) / 2.0
        abs_drift_w = abs(post_center - pre_center)

        # True relative drift: NEVER deflate with a 1 W denominator on low-power baselines
        if estimate > 0.0:
            drift_pct: float | None = (abs_drift_w / estimate) * 100.0
            if estimate < cfg.relative_drift_floor_w:
                reasons.append("low_power_baseline_true_relative_drift_applied")
            drift_ok = drift_pct <= cfg.max_pre_post_drift_percent
        else:
            # Both medians are zero: zero absolute change -> 0% drift (still checked by CV=None)
            drift_pct = 0.0 if abs_drift_w == 0.0 else None
            drift_ok = abs_drift_w == 0.0
            reasons.append("zero_baseline_power_relative_drift_undefined_or_degenerate")

        if cfg.max_absolute_drift_w is not None and abs_drift_w > cfg.max_absolute_drift_w:
            drift_ok = False
            reasons.append("pre_post_absolute_drift_exceeds_limit")
        if not drift_ok and "pre_post_drift_exceeds_limit" not in reasons:
            reasons.append("pre_post_drift_exceeds_limit")

        enough = bool(pre_s["sufficient"]) and bool(post_s["sufficient"])
        stable = bool(pre_s["stable"]) and bool(post_s["stable"]) and drift_ok
        stability = "insufficient_data" if not enough else "stable" if stable else "unstable"

        # Combined estimator SE: pre/post average SE + GUM Type B rectangular drift component
        drift_type_b_se = abs_drift_w / (2.0 * sqrt(3.0))
        standard_error = sqrt(0.25 * (pre_se * pre_se + post_se * post_se) + drift_type_b_se * drift_type_b_se)

        # Enclosing conservative semi-range around `estimate` covering every block median and
        # within-window half-span (never smaller than half the pre-post drift).
        all_centers = pre_centers + post_centers
        max_center_dev = max(abs(c - estimate) for c in all_centers)
        conservative_semi_range = max(max_center_dev, pre_within_sr, post_within_sr, abs_drift_w / 2.0)

        all_windows_acf_verified = bool(pre_s["all_windows_acf_verified"]) and bool(post_s["all_windows_acf_verified"])
        small_blocks = len(pre) <= 3 or len(post) <= 3
        acf_accounted = all_windows_acf_verified and (not small_blocks)

        lag1_rhos = tuple(pre_s["lag1_rhos"]) + tuple(post_s["lag1_rhos"])  # type: ignore[operator]
        n_effs = tuple(pre_s["n_effs"]) + tuple(post_s["n_effs"])  # type: ignore[operator]

        conservative_bound = max(standard_error, conservative_semi_range)

        # Rule P4.12: for n <= 3 blocks per phase, never pretend variance estimate beats conservative bound
        if small_blocks:
            effective_uncertainty = conservative_bound
            std_uncertainty_w: float | None = None
            std_reason = (
                "autocorrelation_unverified_iid_mad_se_not_gum_qualified"
                if not all_windows_acf_verified
                else "small_sample_blocks_le_3_p412_conservative_bound_only"
            )
            u_semantics = "conservative_bound_p412"
        elif acf_accounted and stability == "stable":
            effective_uncertainty = standard_error
            std_uncertainty_w = standard_error
            std_reason = "bartlett_autocorrelation_adjusted_mad_median_se_with_drift_type_b"
            u_semantics = "gum_standard_k1"
        else:
            effective_uncertainty = conservative_bound
            std_uncertainty_w = None
            std_reason = (
                "autocorrelation_unverified_iid_mad_se_not_gum_qualified"
                if not all_windows_acf_verified
                else "baseline_not_stable_not_gum_qualified"
            )
            u_semantics = "conservative_bound_p412"

        snapshot = BaselineSnapshot(
            power_w=estimate,
            method=method,
            domain=domain,
            session_id=session_id,
            profile_id=profile_id,
            uncertainty_w=effective_uncertainty,
            stability=stability,
            protocol_version=cfg.protocol_version,
            baseline_type=cfg.baseline_type,
            standard_uncertainty_w=std_uncertainty_w,
            standard_uncertainty_reason=std_reason,
            conservative_bound_w=conservative_bound,
            uncertainty_semantics=u_semantics,
            estimator_se_autocorrelation_accounted=acf_accounted,
        )
        return BaselineAnalysis(
            snapshot=snapshot,
            pre_median_w=pre_center,
            post_median_w=post_center,
            pre_cv_percent=pre_s["governing_cv"],  # type: ignore[arg-type]
            post_cv_percent=post_s["governing_cv"],  # type: ignore[arg-type]
            pre_post_drift_percent=drift_pct,
            estimator_standard_error_w=standard_error,
            conservative_semi_range_w=conservative_semi_range,
            reasons=tuple(reasons),
            pre_within_cv_max_percent=pre_s["within_cv_max"],  # type: ignore[arg-type]
            pre_between_cv_percent=pre_s["between_cv"],  # type: ignore[arg-type]
            post_within_cv_max_percent=post_s["within_cv_max"],  # type: ignore[arg-type]
            post_between_cv_percent=post_s["between_cv"],  # type: ignore[arg-type]
            pre_post_drift_absolute_w=abs_drift_w,
            max_lag1_autocorrelation=max(lag1_rhos) if lag1_rhos else None,
            min_effective_sample_size=min(n_effs) if n_effs else None,
            autocorrelation_accounted=acf_accounted,
        )

    def phase_is_stable(self, windows: tuple[BaselineWindow, ...]) -> bool:
        """Bounded extension termination criterion within one phase."""
        if not windows:
            return False
        scratch_reasons: list[str] = []
        summary = self._summarize_phase("check", windows, scratch_reasons)
        return bool(summary["sufficient"]) and bool(summary["stable"])


def compare_baseline_protocols(
    *,
    pre: tuple[BaselineWindow, ...],
    post: tuple[BaselineWindow, ...],
    method: str,
    domain: str,
    session_id: str,
    profile_id: str,
    baseline_type: str = "system_idle",
    v2_config: BaselineProtocolConfig | None = None,
    legacy_config: BaselineProtocolConfig | None = None,
) -> dict[str, object]:
    """Compare bracketed pre/post baseline-v2 against legacy pre-only baseline-legacy-v1."""
    v2_cfg = v2_config or BaselineProtocolConfig(protocol_version="baseline-v2", baseline_type=baseline_type)
    v1_cfg = legacy_config or BaselineProtocolConfig(protocol_version="baseline-legacy-v1", baseline_type=baseline_type)
    v2 = SessionBaselineAnalyzer(v2_cfg).analyze_blocks(
        pre=pre,
        post=post,
        method=method,
        domain=domain,
        session_id=session_id,
        profile_id=profile_id,
    )
    v1 = SessionBaselineAnalyzer(v1_cfg).analyze_pre_only(
        pre=pre,
        method=method,
        domain=domain,
        session_id=session_id,
        profile_id=profile_id,
    )
    return {
        "session_id": session_id,
        "method": method,
        "domain": domain,
        "baseline_type": baseline_type,
        "v2_power_w": v2.snapshot.power_w,
        "v1_power_w": v1.snapshot.power_w,
        "power_delta_w": v2.snapshot.power_w - v1.snapshot.power_w,
        "v2_stability": v2.snapshot.stability,
        "v1_stability": v1.snapshot.stability,
        "v2_uncertainty_w": v2.snapshot.uncertainty_w,
        "v1_uncertainty_w": v1.snapshot.uncertainty_w,
        "pre_post_drift_percent": v2.pre_post_drift_percent,
        "pre_post_drift_absolute_w": v2.pre_post_drift_absolute_w,
        "v2_reasons": list(v2.reasons),
        "v1_reasons": list(v1.reasons),
    }
