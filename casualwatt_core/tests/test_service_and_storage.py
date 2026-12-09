"""Tests for attribution, MeasurementService, CounterInterval comparison, and hash-chained storage."""
from __future__ import annotations

from pathlib import Path
import tempfile
import unittest

from casualwatt.attribution import (
    ProcInfo,
    ProcessTreeSnapshot,
    ProcessTreeUsageObserver,
    WorkerProc,
    allocate_by_cpu_busy_time,
    build_process_tree,
)
from casualwatt.domain import BaselineSnapshot, EnergyReading, MeasurementStatus, QualityVerdict
from casualwatt.measurement import (
    CounterInterval,
    MeasurementRequest,
    MeasurementService,
    compare_counter_intervals,
)
from casualwatt.protocol.acquisition import AdaptiveBaselineWindowCollector, AdaptiveWindowConfig, CumulativeCounterPowerSampler
from casualwatt.protocol.baseline import BaselineProtocolConfig, SessionBaselineAnalyzer
from casualwatt.protocol.session import BaselineSessionWorkflow
from casualwatt.storage import CanonicalRunStore, RunManifest


class _FakeBaselineProvider:
    def current(self, *, session_id: str, method: str, domain: str) -> BaselineSnapshot | None:
        return None


class _MockSource:
    method = "mock-emi"
    domain = "cpu_package"
    counter_id = "pkg0"

    def __init__(self, power_fn) -> None:
        self.t = 0.0
        self.e = 0.0
        self._power_fn = power_fn

    def advance(self, dt: float, watts: float) -> None:
        self.t += dt
        self.e += dt * watts

    def read(self) -> EnergyReading:
        return EnergyReading(
            value_j=self.e,
            monotonic_s=self.t,
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=0.2,
            wall_time_utc="2026-12-03T12:00:00Z",
        )


class ServiceAndStorageTests(unittest.TestCase):
    def test_process_tree_disappeared_blocks_attribution(self) -> None:
        procs = [
            ProcInfo(10, 1, "root", 100.0),
            ProcInfo(11, 10, "worker", 101.0),
        ]
        tree = build_process_tree(procs, WorkerProc(10, 100.0, "root"))
        self.assertEqual([w.pid for w in tree], [10, 11])

        snapshots = iter([
            ProcessTreeSnapshot("10:100.0", 2.0, 10.0, True, "test", ("10:100.0", "11:101.0")),
            ProcessTreeSnapshot("10:100.0", 3.0, 14.0, True, "test", ("10:100.0",)),
        ])
        obs = ProcessTreeUsageObserver(lambda _wid: next(snapshots))
        token = obs.begin("w1")
        usage = obs.finish(token)
        reasons: list[str] = []
        attr = allocate_by_cpu_busy_time(None, usage, reasons)
        self.assertIsNone(attr)
        self.assertEqual(usage.status.value, "process_tree_incomplete")

    def test_measurement_service_and_canonical_run_store_replay(self) -> None:
        phase = {"mode": "idle"}

        class _Clock:
            def __init__(self, src: _MockSource) -> None:
                self.src = src

            def monotonic(self) -> float:
                return self.src.t

            def sleep(self, sec: float) -> None:
                watts = 10.0 if phase["mode"] == "idle" else 40.0
                self.src.advance(max(sec, 0.05), watts)

        src = _MockSource(None)
        clk = _Clock(src)
        sampler = CumulativeCounterPowerSampler(src, minimum_interval_s=0.2, sleeper=clk.sleep)
        collector = AdaptiveBaselineWindowCollector(
            sampler,
            AdaptiveWindowConfig(
                min_duration_s=0.6,
                max_duration_s=1.5,
                sample_interval_s=0.2,
                min_samples=3,
                stability_tail_samples=2,
            ),
            clock=clk.monotonic,
            sleeper=clk.sleep,
        )
        analyzer = SessionBaselineAnalyzer(
            BaselineProtocolConfig(min_samples_per_window=3, min_window_duration_s=0.6)
        )
        workflow = BaselineSessionWorkflow(
            session_id="s1",
            profile_id="p1",
            method="mock-emi",
            domain="cpu_package",
            collector=collector,
            analyzer=analyzer,
            blocks_per_phase=3,
            max_blocks_per_phase=3,
            sleeper=clk.sleep,
        )

        snapshots = iter([
            ProcessTreeSnapshot("10:1.0", 1.0, 10.0, True, "test", ("10:1.0",)),
            ProcessTreeSnapshot("10:1.0", 3.0, 14.0, True, "test", ("10:1.0",)),
        ])
        service = MeasurementService(
            src,
            _FakeBaselineProvider(),
            ProcessTreeUsageObserver(lambda _w: next(snapshots)),
        )
        req = MeasurementRequest(
            workload_id="w1",
            method="mock-emi",
            domain="cpu_package",
            session_id="s1",
            result_id="res1",
            run_id="run1",
        )

        def workload() -> None:
            phase["mode"] = "work"
            src.advance(2.0, 40.0)
            phase["mode"] = "idle"

        res = service.execute(req, workload, baseline_session=workflow)
        self.assertEqual(res.status, MeasurementStatus.COMPLETE)
        assert res.gross_energy and res.incremental_energy and res.quality and res.attribution
        self.assertAlmostEqual(res.gross_energy.joules, 80.0, places=5)
        self.assertAlmostEqual(res.incremental_energy.joules, 60.0, places=5)
        self.assertEqual(res.quality.verdict, QualityVerdict.VALID)
        self.assertAlmostEqual(res.attribution.share, 0.5, places=6)

        with tempfile.TemporaryDirectory() as tmp:
            store = CanonicalRunStore(tmp)
            store.create_run(
                RunManifest(
                    run_id="run1",
                    experiment_id="exp1",
                    protocol_version="casualwatt-v2",
                    created_at_utc="2026-12-03T12:00:00Z",
                    software_commit="test",
                    host_fingerprint="fp",
                    platform="Mock",
                    platform_version="1",
                    source={"method": "mock-emi", "domain": "cpu_package", "counter_id": "pkg0"},
                )
            )
            store.append_result(res)
            replay = store.replay_measurement("run1", "res1")
            self.assertTrue(all(replay["matches_recorded"].values()))
            csv_data = store.export_csv("run1")
            self.assertIn("res1", csv_data)
            self.assertIn("edp_j_s,ed2p_j_s2", csv_data)
            self.assertIn(",160.0,320.0,", csv_data)

    def test_compare_counter_intervals(self) -> None:
        a0 = EnergyReading(10.0, 1.0, "windows-emi", "cpu_package", "pkg0", 0.1)
        a1 = EnergyReading(30.0, 3.0, "windows-emi", "cpu_package", "pkg0", 0.1)
        b0 = EnergyReading(5.0, 1.0, "windows-pawnio", "cpu_package", "msr0", 0.2)
        b1 = EnergyReading(24.0, 3.0, "windows-pawnio", "cpu_package", "msr0", 0.2)
        cmp = compare_counter_intervals(
            CounterInterval(a0, a1, "cpu_socket_0"),
            CounterInterval(b0, b1, "cpu_socket_0"),
        )
        self.assertAlmostEqual(cmp.signed_difference_j, 1.0, places=9)

    def test_measurement_service_retains_unstable_baseline_energy_with_warning_and_replays(self) -> None:
        phase = {"mode": "pre_idle"}

        class _DriftingClock:
            def __init__(self, src: _MockSource) -> None:
                self.src = src

            def monotonic(self) -> float:
                return self.src.t

            def sleep(self, sec: float) -> None:
                # 10 W pre-idle -> 28 W post-idle creates massive pre/post drift (> 90%) -> unstable baseline
                watts = 10.0 if phase["mode"] == "pre_idle" else (45.0 if phase["mode"] == "work" else 28.0)
                self.src.advance(max(sec, 0.05), watts)

        src = _MockSource(None)
        clk = _DriftingClock(src)
        sampler = CumulativeCounterPowerSampler(src, minimum_interval_s=0.2, sleeper=clk.sleep)
        collector = AdaptiveBaselineWindowCollector(
            sampler,
            AdaptiveWindowConfig(
                min_duration_s=0.6,
                max_duration_s=1.5,
                sample_interval_s=0.2,
                min_samples=3,
                stability_tail_samples=2,
            ),
            clock=clk.monotonic,
            sleeper=clk.sleep,
        )
        analyzer = SessionBaselineAnalyzer(
            BaselineProtocolConfig(min_samples_per_window=3, min_window_duration_s=0.6)
        )
        workflow = BaselineSessionWorkflow(
            session_id="s-drift",
            profile_id="p-drift",
            method="mock-emi",
            domain="cpu_package",
            collector=collector,
            analyzer=analyzer,
            blocks_per_phase=3,
            max_blocks_per_phase=3,
            sleeper=clk.sleep,
        )
        service = MeasurementService(src, _FakeBaselineProvider(), None)
        req = MeasurementRequest(
            workload_id="w-drift",
            method="mock-emi",
            domain="cpu_package",
            session_id="s-drift",
            result_id="res-drift",
            run_id="run-drift",
        )

        def workload() -> None:
            phase["mode"] = "work"
            src.advance(2.0, 45.0)
            phase["mode"] = "post_idle"

        res = service.execute(req, workload, baseline_session=workflow)
        assert res.gross_energy and res.baseline_energy and res.incremental_energy and res.baseline and res.quality
        self.assertEqual(res.baseline.stability, "unstable")
        self.assertAlmostEqual(res.gross_energy.joules, 90.0, places=5)
        self.assertGreater(res.baseline_energy.joules, 0.0)
        self.assertAlmostEqual(
            res.incremental_energy.joules,
            res.gross_energy.joules - res.baseline_energy.joules,
            places=5,
        )
        self.assertIn("baseline_not_stable", res.reasons)
        self.assertIn("incremental_energy_computed_from_unstable_baseline", res.reasons)
        self.assertNotEqual(res.quality.verdict, QualityVerdict.VALID)

        with tempfile.TemporaryDirectory() as tmp:
            store = CanonicalRunStore(tmp)
            store.create_run(
                RunManifest(
                    run_id="run-drift",
                    experiment_id="exp-drift",
                    protocol_version="casualwatt-v2",
                    created_at_utc="2026-12-08T12:00:00Z",
                    software_commit="test",
                    host_fingerprint="fp",
                    platform="Mock",
                    platform_version="1",
                    source={"method": "mock-emi", "domain": "cpu_package", "counter_id": "pkg0"},
                )
            )
            store.append_result(res)
            replay = store.replay_measurement("run-drift", "res-drift")
            self.assertTrue(all(replay["matches_recorded"].values()))

    def test_casualwatt_core_excludes_mudilab_and_pyagrum(self) -> None:
        src_root = Path(__file__).resolve().parents[1] / "src"
        for py_file in src_root.rglob("*.py"):
            content = py_file.read_text(encoding="utf-8").lower()
            self.assertNotIn("mudilab", content, f"unexpected mudilab ref in {py_file}")
            self.assertNotIn("pyagrum", content, f"unexpected pyagrum ref in {py_file}")


if __name__ == "__main__":
    unittest.main()
