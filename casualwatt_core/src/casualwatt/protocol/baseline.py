"""Session-matched pre/post block baseline analysis (v2 + legacy P1.3 profile).

Combines the immutable pre/post block analyzer from architecture/rebuild-v2
with conservative small-sample semi-range uncertainty (P4.12 for n=3) and
resident-floor counterfactual tagging.
"""
from __future__ import annotations

from dataclasses import dataclass
from math import isfinite, sqrt
from statistics import median, stdev

from ..domain import BaselineSnapshot, EnergyReading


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
    relative_drift_floor_w: float = 1.0
    baseline_type: str = "system_idle"  # "system_idle" | "resident_floor"

    def __post_init__(self) -> None:
        if not self.protocol_version.strip():
            raise ValueError("protocol_version is required")
        if self.min_samples_per_window < 2:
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
        if self.baseline_type not in {"system_idle", "resident_floor"}:
            raise ValueError("baseline_type must be 'system_idle' or 'resident_floor'")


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


class SessionBaselineAnalyzer:
    """Analyze pre-only (legacy P1.3) or bracketed pre/post (v2) baseline windows."""

    def __init__(self, config: BaselineProtocolConfig):
        self.config = config

    @staticmethod
    def _statistics(window: BaselineWindow) -> tuple[float, float | None, float]:
        values = window.powers_w
        mean_w = sum(values) / len(values)
        cv = (stdev(values) / mean_w * 100.0) if mean_w > 0 else None
        center = median(values)
        mad = median(tuple(abs(v - center) for v in values))
        robust_se = 1.4826 * mad / sqrt(len(values))
        return center, cv, robust_se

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
        """Historical P1.3 baseline (median of pre-run blocks + semi-range)."""
        if not pre:
            raise ValueError("pre phase requires at least one block")
        if not all(v.strip() for v in (method, domain, session_id, profile_id)):
            raise ValueError("method, domain, session_id and profile_id are required")
        cfg = self.config
        reasons: list[str] = ["legacy_pre_only_no_post_drift_check"]
        centers: list[float] = []
        within_cvs: list[float | None] = []
        standard_errors: list[float] = []
        enough = True
        within_stable = True
        for index, window in enumerate(pre):
            if len(window.observations) < cfg.min_samples_per_window:
                enough = False
                reasons.append(f"pre_block_{index}_insufficient_samples")
            if window.duration_s < cfg.min_window_duration_s:
                enough = False
                reasons.append(f"pre_block_{index}_insufficient_duration")
            center, within_cv, robust_se = self._statistics(window)
            centers.append(center)
            within_cvs.append(within_cv)
            standard_errors.append(robust_se)
            if within_cv is None or within_cv > cfg.max_cv_percent:
                within_stable = False
                reasons.append(f"pre_block_{index}_within_window_variability_exceeds_limit_or_undefined")
        pre_center = median(centers)
        if len(centers) == 1:
            phase_cv = within_cvs[0]
            phase_se = standard_errors[0]
            semi_range = (max(pre[0].powers_w) - min(pre[0].powers_w)) / 2.0
        else:
            phase_cv = stdev(centers) / (sum(centers) / len(centers)) * 100.0 if sum(centers) > 0 else None
            between_se = 1.4826 * median(tuple(abs(x - pre_center) for x in centers)) / sqrt(len(centers))
            within_se = sqrt(sum(x * x for x in standard_errors)) / len(standard_errors)
            phase_se = sqrt(between_se * between_se + within_se * within_se)
            semi_range = (max(centers) - min(centers)) / 2.0
        if phase_cv is None or phase_cv > cfg.max_cv_percent:
            reasons.append("pre_between_block_variability_exceeds_limit_or_undefined")
        stable = within_stable and phase_cv is not None and phase_cv <= cfg.max_cv_percent
        stability = "insufficient_data" if not enough else "stable" if stable else "unstable"
        effective_u = max(phase_se, semi_range) if len(centers) <= 3 else phase_se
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
            standard_uncertainty_w=None,
            standard_uncertainty_reason="autocorrelation_unverified_iid_mad_se_not_gum_qualified",
            conservative_bound_w=semi_range,
            uncertainty_semantics="conservative_bound_p412" if len(centers) <= 3 else "iid_mad_se_uncorrected",
            estimator_se_autocorrelation_accounted=False,
        )
        return BaselineAnalysis(
            snapshot=snapshot,
            pre_median_w=pre_center,
            post_median_w=None,
            pre_cv_percent=phase_cv,
            post_cv_percent=None,
            pre_post_drift_percent=None,
            estimator_standard_error_w=phase_se,
            conservative_semi_range_w=semi_range,
            reasons=tuple(reasons),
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

        def summarize_phase(label: str, windows: tuple[BaselineWindow, ...]):
            centers, standard_errors, within_cvs = [], [], []
            sufficient = True
            within_stable = True
            for index, window in enumerate(windows):
                if len(window.observations) < cfg.min_samples_per_window:
                    sufficient = False
                    reasons.append(f"{label}_block_{index}_insufficient_samples")
                if window.duration_s < cfg.min_window_duration_s:
                    sufficient = False
                    reasons.append(f"{label}_block_{index}_insufficient_duration")
                center, within_cv, robust_se = self._statistics(window)
                centers.append(center)
                standard_errors.append(robust_se)
                within_cvs.append(within_cv)
                if within_cv is None or within_cv > cfg.max_cv_percent:
                    within_stable = False
                    reasons.append(f"{label}_block_{index}_within_window_variability_exceeds_limit_or_undefined")
            phase_center = median(centers)
            if len(centers) == 1:
                phase_cv = within_cvs[0]
                phase_se = standard_errors[0]
                semi_range = (max(windows[0].powers_w) - min(windows[0].powers_w)) / 2.0
            else:
                phase_cv = (
                    stdev(centers) / (sum(centers) / len(centers)) * 100.0
                    if sum(centers) > 0
                    else None
                )
                between_se = (
                    1.4826 * median(tuple(abs(x - phase_center) for x in centers)) / sqrt(len(centers))
                )
                within_se = sqrt(sum(x * x for x in standard_errors)) / len(standard_errors)
                phase_se = sqrt(between_se * between_se + within_se * within_se)
                semi_range = (max(centers) - min(centers)) / 2.0
            if phase_cv is None or phase_cv > cfg.max_cv_percent:
                reasons.append(f"{label}_between_block_variability_exceeds_limit_or_undefined")
            return (
                phase_center,
                phase_cv,
                phase_se,
                semi_range,
                sufficient,
                within_stable and phase_cv is not None and phase_cv <= cfg.max_cv_percent,
            )

        pre_center, pre_cv, pre_se, pre_sr, pre_enough, pre_stable = summarize_phase("pre", pre)
        post_center, post_cv, post_se, post_sr, post_enough, post_stable = summarize_phase("post", post)
        drift_denominator = max(abs((pre_center + post_center) / 2.0), cfg.relative_drift_floor_w)
        drift_pct = abs(post_center - pre_center) / drift_denominator * 100.0
        drift_ok = drift_pct <= cfg.max_pre_post_drift_percent
        if not drift_ok:
            reasons.append("pre_post_drift_exceeds_limit")
        enough = pre_enough and post_enough
        stable = pre_stable and post_stable and drift_ok
        stability = "insufficient_data" if not enough else "stable" if stable else "unstable"
        estimate = (pre_center + post_center) / 2.0
        standard_error = sqrt(pre_se ** 2 + post_se ** 2) / 2.0
        conservative_semi_range = max(pre_sr, post_sr, abs(post_center - pre_center) / 2.0)
        # Rule P4.12: for n <= 3 blocks per phase, never pretend variance estimate beats semi-range
        effective_uncertainty = (
            max(standard_error, conservative_semi_range)
            if (len(pre) <= 3 or len(post) <= 3)
            else standard_error
        )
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
            standard_uncertainty_w=None,
            standard_uncertainty_reason="autocorrelation_unverified_iid_mad_se_not_gum_qualified",
            conservative_bound_w=conservative_semi_range,
            uncertainty_semantics=(
                "conservative_bound_p412"
                if (len(pre) <= 3 or len(post) <= 3)
                else "iid_mad_se_uncorrected"
            ),
            estimator_se_autocorrelation_accounted=False,
        )
        return BaselineAnalysis(
            snapshot=snapshot,
            pre_median_w=pre_center,
            post_median_w=post_center,
            pre_cv_percent=pre_cv,
            post_cv_percent=post_cv,
            pre_post_drift_percent=drift_pct,
            estimator_standard_error_w=standard_error,
            conservative_semi_range_w=conservative_semi_range,
            reasons=tuple(reasons),
        )

    def phase_is_stable(self, windows: tuple[BaselineWindow, ...]) -> bool:
        """Bounded extension termination criterion within one phase."""
        if not windows:
            return False
        cfg = self.config
        if any(
            len(window.observations) < cfg.min_samples_per_window
            or window.duration_s < cfg.min_window_duration_s
            or self._statistics(window)[1] is None
            or self._statistics(window)[1] > cfg.max_cv_percent
            for window in windows
        ):
            return False
        centers = [self._statistics(window)[0] for window in windows]
        if len(centers) == 1:
            cv = self._statistics(windows[0])[1]
        else:
            mean = sum(centers) / len(centers)
            cv = stdev(centers) / mean * 100.0 if mean > 0 else None
        return cv is not None and cv <= cfg.max_cv_percent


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
        "v2_reasons": list(v2.reasons),
        "v1_reasons": list(v1.reasons),
    }
