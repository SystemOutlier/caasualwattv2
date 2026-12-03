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
        # Semi-range = |21.0 - 20.2| / 2 = 0.40 W; must be >= estimator SE
        self.assertAlmostEqual(res.conservative_semi_range_w or 0.0, 0.4, places=6)
        self.assertGreaterEqual(res.snapshot.uncertainty_w or 0.0, 0.4)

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


if __name__ == "__main__":
    unittest.main()
