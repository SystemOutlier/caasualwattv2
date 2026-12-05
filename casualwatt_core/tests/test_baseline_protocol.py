"""Tests for pre/post baseline session workflow, P4.12 semi-range, diagnostics, and quiescence."""
from __future__ import annotations

import unittest

from casualwatt.protocol.acquisition import AdaptiveBaselineWindowCollector, AdaptiveWindowConfig
from casualwatt.protocol.baseline import (
    BaselineProtocolConfig,
    BaselineWindow,
    PowerObservation,
    SessionBaselineAnalyzer,
)
from casualwatt.protocol.diagnostics import ExtendedBaselineAnalyzer, iqr_filter
from casualwatt.protocol.quiescence import EnvironmentQuiescenceProbe, ExecutionEnvironmentMode
from casualwatt.protocol.session import BaselineSessionWorkflow


class _FakeClock:
    def __init__(self) -> None:
        self.t = 100.0

    def monotonic(self) -> float:
        return self.t

    def sleep(self, seconds: float) -> None:
        self.t += max(0.0, seconds)


def _window(wid: str, start: float, powers: list[float]) -> BaselineWindow:
    obs = tuple(PowerObservation(start + 0.5 * (i + 1), p) for i, p in enumerate(powers))
    return BaselineWindow(wid, start, start + 0.5 * (len(powers) + 1), obs)


class BaselineProtocolTests(unittest.TestCase):
    def test_bracketed_pre_post_enforces_p412_conservative_semi_range_for_n3(self) -> None:
        cfg = BaselineProtocolConfig(
            min_samples_per_window=4,
            min_window_duration_s=1.0,
            max_cv_percent=10.0,
            max_pre_post_drift_percent=15.0,
            baseline_type="resident_floor",
        )
        analyzer = SessionBaselineAnalyzer(cfg)
        pre = (
            _window("pre1", 0.0, [20.0, 20.0, 20.0, 20.0]),
            _window("pre2", 5.0, [20.2, 20.2, 20.2, 20.2]),
            _window("pre3", 10.0, [20.4, 20.4, 20.4, 20.4]),
        )
        post = (
            _window("post1", 30.0, [21.0, 21.0, 21.0, 21.0]),
            _window("post2", 35.0, [21.0, 21.0, 21.0, 21.0]),
            _window("post3", 40.0, [21.0, 21.0, 21.0, 21.0]),
        )
        res = analyzer.analyze_blocks(
            pre=pre,
            post=post,
            method="windows-emi",
            domain="cpu_package",
            session_id="sess1",
            profile_id="prof1",
        )
        self.assertEqual(res.snapshot.stability, "stable")
        self.assertEqual(res.snapshot.baseline_type, "resident_floor")
        self.assertAlmostEqual(res.pre_median_w or 0.0, 20.2, places=6)
        self.assertAlmostEqual(res.post_median_w or 0.0, 21.0, places=6)
        # Estimate = (20.2 + 21.0)/2 = 20.6 W; enclosing conservative bound covers pre1=20.0 W (|20.0-20.6|=0.60 W)
        self.assertAlmostEqual(res.conservative_semi_range_w or 0.0, 0.6, places=6)
        self.assertGreaterEqual(res.snapshot.uncertainty_w or 0.0, 0.6)
        # Rev. 3 autocorrelation audit: 4 constant samples -> ACF unverified -> standard_uncertainty_w MUST be None
        self.assertIsNone(res.snapshot.standard_uncertainty_w)
        self.assertEqual(
            res.snapshot.standard_uncertainty_reason,
            "autocorrelation_unverified_iid_mad_se_not_gum_qualified",
        )
        self.assertFalse(res.snapshot.estimator_se_autocorrelation_accounted)
        self.assertAlmostEqual(res.snapshot.conservative_bound_w or 0.0, res.snapshot.uncertainty_w or 0.0, places=9)
        self.assertEqual(res.snapshot.uncertainty_semantics, "conservative_bound_p412")

    def test_autocorrelation_inflates_se_and_reduces_effective_sample_size(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=8, min_window_duration_s=1.0, max_cv_percent=15.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        # Strongly positively autocorrelated drift-like ripple vs rapid alternating series with identical sorted values
        ar_vals = [10.0, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 11.0, 11.1]
        alt_vals = [10.0, 11.1, 10.1, 11.0, 10.2, 10.9, 10.3, 10.8, 10.4, 10.7, 10.5, 10.6]
        ws_ar = analyzer._window_statistics(_window("ar", 0.0, ar_vals))
        ws_alt = analyzer._window_statistics(_window("alt", 20.0, alt_vals))
        self.assertTrue(ws_ar.acf_verified)
        self.assertTrue(ws_alt.acf_verified)
        self.assertGreater(ws_ar.lag1_autocorrelation or 0.0, 0.5)
        self.assertLess(ws_ar.effective_sample_size, len(ar_vals))
        self.assertGreater(ws_ar.robust_se_w, ws_alt.robust_se_w)

    def test_low_power_baseline_true_relative_drift_not_diluted_by_1w_floor(self) -> None:
        cfg = BaselineProtocolConfig(
            min_samples_per_window=4,
            min_window_duration_s=1.0,
            max_cv_percent=10.0,
            max_pre_post_drift_percent=15.0,
            relative_drift_floor_w=1.0,  # Even if caller passes 1.0 W, true relative drift must NOT be diluted
        )
        analyzer = SessionBaselineAnalyzer(cfg)
        pre = (_window("pre1", 0.0, [0.20, 0.20, 0.20, 0.20]),)
        post = (_window("post1", 10.0, [0.32, 0.32, 0.32, 0.32]),)
        res = analyzer.analyze_blocks(
            pre=pre,
            post=post,
            method="low-power-rail",
            domain="dram",
            session_id="sess-low",
            profile_id="prof-low",
        )
        # True relative drift = |0.32 - 0.20| / 0.26 * 100 = 46.1538% > 15%
        self.assertAlmostEqual(res.pre_post_drift_percent or 0.0, (0.12 / 0.26) * 100.0, places=4)
        self.assertAlmostEqual(res.pre_post_drift_absolute_w or 0.0, 0.12, places=6)
        self.assertEqual(res.snapshot.stability, "unstable")
        self.assertIn("pre_post_drift_exceeds_limit", res.reasons)
        self.assertIn("low_power_baseline_true_relative_drift_applied", res.reasons)

    def test_within_window_variability_coherent_with_governing_cv_and_bounds(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=4, min_window_duration_s=1.0, max_cv_percent=10.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        # Identical block medians (20.0 W), so between-block CV is 0%, but huge within-window swing [15, 25] W
        noisy = [15.0, 20.0, 20.0, 25.0]
        pre = (_window("p1", 0.0, noisy), _window("p2", 5.0, noisy), _window("p3", 10.0, noisy))
        post = (_window("q1", 20.0, noisy), _window("q2", 25.0, noisy), _window("q3", 30.0, noisy))
        res = analyzer.analyze_blocks(
            pre=pre,
            post=post,
            method="linux-rapl",
            domain="cpu_package",
            session_id="sess-noisy",
            profile_id="prof-noisy",
        )
        self.assertEqual(res.snapshot.stability, "unstable")
        self.assertAlmostEqual(res.pre_between_cv_percent or 0.0, 0.0, places=6)
        self.assertGreater(res.pre_within_cv_max_percent or 0.0, 15.0)
        # Governing pre_cv_percent must reflect the worst-case within-window CV, never hide it behind 0% between-block CV
        self.assertAlmostEqual(res.pre_cv_percent or 0.0, res.pre_within_cv_max_percent or 0.0, places=6)
        # Enclosing conservative semi-range must capture within-window half-span (5.0 W), not collapse to 0.0 W
        self.assertGreaterEqual(res.conservative_semi_range_w or 0.0, 5.0)

    def test_four_stable_blocks_with_verified_acf_enable_gum_standard_uncertainty(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=6, min_window_duration_s=1.0, max_cv_percent=10.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        pre = tuple(
            _window(f"pre{i}", i * 10.0, [20.0, 20.2, 19.9, 20.1, 20.3, 19.8, 20.0, 20.2])
            for i in range(4)
        )
        post = tuple(
            _window(f"post{i}", 60.0 + i * 10.0, [20.4, 20.6, 20.3, 20.5, 20.7, 20.2, 20.4, 20.6])
            for i in range(4)
        )
        res = analyzer.analyze_blocks(
            pre=pre,
            post=post,
            method="linux-rapl",
            domain="cpu_package",
            session_id="sess-n4",
            profile_id="prof-n4",
        )
        self.assertEqual(res.snapshot.stability, "stable")
        self.assertTrue(res.autocorrelation_accounted)
        self.assertTrue(res.snapshot.estimator_se_autocorrelation_accounted)
        self.assertIsNotNone(res.snapshot.standard_uncertainty_w)
        self.assertEqual(res.snapshot.uncertainty_semantics, "gum_standard_k1")
        # Type B drift component = 0.4 / (2*sqrt(3)) ~= 0.11547 W must be reflected in standard_uncertainty_w
        self.assertGreater(res.snapshot.standard_uncertainty_w or 0.0, 0.11)

    def test_session_workflow_adaptive_blocks_stop_when_stable(self) -> None:
        clk = _FakeClock()

        def sampler() -> float:
            clk.t += 0.25
            return 14.5

        acq_cfg = AdaptiveWindowConfig(
            min_duration_s=1.0,
            max_duration_s=4.0,
            sample_interval_s=0.25,
            min_samples=3,
            stability_tail_samples=2,
            max_tail_cv_percent=5.0,
        )
        collector = AdaptiveBaselineWindowCollector(
            sampler, acq_cfg, clock=clk.monotonic, sleeper=clk.sleep
        )
        analyzer = SessionBaselineAnalyzer(
            BaselineProtocolConfig(min_samples_per_window=3, min_window_duration_s=1.0)
        )
        wf = BaselineSessionWorkflow(
            session_id="s-adap",
            profile_id="p-adap",
            method="linux-rapl",
            domain="cpu_package",
            collector=collector,
            analyzer=analyzer,
            blocks_per_phase=3,
            max_blocks_per_phase=6,
            sleeper=clk.sleep,
        )
        wf.begin()
        clk.t += 2.0  # simulated workload window
        res = wf.finish()
        self.assertEqual(len(res.pre_acquisitions), 3)
        self.assertEqual(len(res.post_acquisitions), 3)
        self.assertIsNotNone(res.analysis)
        assert res.analysis is not None
        self.assertEqual(res.analysis.snapshot.stability, "stable")

    def test_iqr_filter_and_extended_diagnostics(self) -> None:
        clean = iqr_filter([10.0, 10.1, 9.9, 10.0, 25.0, 10.2])
        self.assertEqual(len(clean), 5)
        self.assertNotIn(25.0, clean)
        ext = ExtendedBaselineAnalyzer().analyze([(10.0, 1.0), (10.1, 1.0), (9.9, 1.0), (10.0, 1.0), (10.2, 1.0), (9.8, 1.0)])
        self.assertEqual(ext.window_count, 6)
        self.assertAlmostEqual(ext.official_median_w, 10.0, places=1)

    def test_quiescence_probe_runs_non_destructively(self) -> None:
        report = EnvironmentQuiescenceProbe().check(
            mode=ExecutionEnvironmentMode.REAL_WORLD, sample_cpu_s=0.05
        )
        self.assertEqual(report.mode, ExecutionEnvironmentMode.REAL_WORLD)
        self.assertTrue(bool(report.os_name))

    def test_compare_baseline_protocols_detects_thermal_drift_missed_by_legacy_v1(self) -> None:
        from casualwatt.protocol.baseline import compare_baseline_protocols

        cfg_v2 = BaselineProtocolConfig(
            protocol_version="baseline-v2",
            min_samples_per_window=4,
            min_window_duration_s=1.0,
            max_pre_post_drift_percent=15.0,
        )
        cfg_v1 = BaselineProtocolConfig(
            protocol_version="baseline-legacy-v1",
            min_samples_per_window=4,
            min_window_duration_s=1.0,
        )
        pre = (_window("pre1", 0.0, [10.0, 10.0, 10.0, 10.0]),)
        post = (_window("post1", 20.0, [13.5, 13.5, 13.5, 13.5]),)  # +29.8% thermal drift
        cmp = compare_baseline_protocols(
            pre=pre,
            post=post,
            method="linux-rapl",
            domain="cpu_package",
            session_id="sess-cmp",
            profile_id="prof-cmp",
            v2_config=cfg_v2,
            legacy_config=cfg_v1,
        )
        self.assertEqual(cmp["v1_stability"], "stable")  # blind to post drift
        self.assertEqual(cmp["v2_stability"], "unstable")  # catches thermal drift
        self.assertGreater(cmp["power_delta_w"], 1.5)


if __name__ == "__main__":
    unittest.main()
