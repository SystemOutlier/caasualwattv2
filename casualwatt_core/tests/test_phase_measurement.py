"""Unit & integration tests for per-phase LLM energy measurement, counter conservation, and Bridge /mark."""
from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.request

from casualwatt.bridge.http_server import BridgeCoordinator, create_bridge_server
from casualwatt.domain import (
    BaselineAnalysisEvidence,
    BaselineSnapshot,
    EnergyReading,
    RawQualityStatus,
    WorkloadUsage,
)
from casualwatt.measurement.experiment import (
    CandidateSpec,
    ExperimentConfig,
    ExperimentTaskSpec,
    PairedExperimentOrchestrator,
)
from casualwatt.measurement.phases import (
    InferencePhase,
    PhaseCheckpoint,
    aggregate_phase_breakdown,
    resolve_min_reliable_phase_duration_s,
)
from casualwatt.protocol.quiescence import EnvironmentQuiescenceProbe, ExecutionEnvironmentMode
from casualwatt.workloads.ollama import OllamaBackend


class _StepCounterSource:
    """Deterministic cumulative counter source advancing at controllable power levels."""

    def __init__(self, method: str = "linux_rapl", domain: str = "cpu_package"):
        self.method = method
        self.domain = domain
        self.counter_id = "pkg-0"
        self._t = 100.0
        self._j = 1000.0
        self.current_power_w = 20.0

    def advance(self, dt_s: float, power_w: float | None = None) -> None:
        p = self.current_power_w if power_w is None else power_w
        self._t += dt_s
        self._j += p * dt_s

    def read(self) -> EnergyReading:
        # Advance slightly on each polling read during baseline sampling so intervals are positive
        self._t += 0.05
        self._j += self.current_power_w * 0.05
        return EnergyReading(
            value_j=self._j,
            monotonic_s=self._t,
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=0.05,
        )

    def close(self) -> None:
        return None


class _FakeObserver:
    def begin(self, workload_id: str):
        return workload_id

    def finish(self, token):
        return WorkloadUsage(workload_cpu_s=0.4, system_busy_cpu_s=0.5, process_identity="pid:1")


class PhaseMeasurementTest(unittest.TestCase):
    def _reading(self, t: float, j: float, *, method: str = "linux_rapl", domain: str = "cpu_package") -> EnergyReading:
        return EnergyReading(
            value_j=j,
            monotonic_s=t,
            method=method,
            domain=domain,
            counter_id="pkg-0",
            uncertainty_j=0.05,
        )

    def _baseline(self, power_w: float = 20.0, *, method: str = "linux_rapl", domain: str = "cpu_package"):
        snap = BaselineSnapshot(
            power_w=power_w,
            method=method,
            domain=domain,
            session_id="sess-1",
            profile_id="prof-1",
            uncertainty_w=0.4,
            stability="stable",
            conservative_bound_w=0.5,
        )
        analysis = BaselineAnalysisEvidence(
            pre_median_w=power_w,
            post_median_w=power_w + 0.1,
            pre_cv_percent=1.2,
            post_cv_percent=1.3,
            pre_post_drift_percent=0.5,
            estimator_standard_error_w=0.2,
            conservative_semi_range_w=0.5,
        )
        return snap, analysis

    def test_five_phase_exact_counter_conservation_and_amortization(self) -> None:
        # Timeline: t=0..2 cold_load (55W), t=2..3 warm_up (45W), t=3..3.5 prefill (90W),
        # t=3.5..7.5 decode (60W), t=7.5..9.5 teardown (28W). Baseline = 20W.
        r0 = self._reading(0.0, 1000.0)
        r1 = self._reading(2.0, 1110.0)   # +110 J gross, +70 J inc
        r2 = self._reading(3.0, 1155.0)   # +45 J gross,  +25 J inc
        r3 = self._reading(3.5, 1200.0)   # +45 J gross,  +35 J inc
        r4 = self._reading(7.5, 1440.0)   # +240 J gross, +160 J inc
        r5 = self._reading(9.5, 1496.0)   # +56 J gross,  +16 J inc

        cps = [
            PhaseCheckpoint(InferencePhase.COLD_LOAD, "start", r0),
            PhaseCheckpoint(InferencePhase.WARM_UP, "start", r1),
            PhaseCheckpoint(InferencePhase.PREFILL, "start", r2),
            PhaseCheckpoint(InferencePhase.DECODE, "start", r3),
            PhaseCheckpoint(InferencePhase.TEARDOWN, "start", r4),
            PhaseCheckpoint(InferencePhase.TEARDOWN, "end", r5),
        ]
        baseline, analysis = self._baseline(20.0)
        summary = aggregate_phase_breakdown(
            start_reading=r0,
            end_reading=r5,
            checkpoints=cps,
            baseline=baseline,
            baseline_analysis=analysis,
            token_counts={"prompt_tokens": 350, "completion_tokens": 160},
            ollama_durations_s={"prefill": 0.48, "decode": 3.95},
        )

        self.assertTrue(summary.conservation_verified)
        self.assertLess(summary.conservation_residual_j, 1e-9)
        self.assertEqual(len(summary.segments), 5)
        self.assertAlmostEqual(summary.total_gross_energy_j, 496.0, places=6)
        self.assertAlmostEqual(summary.total_incremental_energy_j or 0.0, 306.0, places=6)

        # Verify per-phase energies & per-token ratios
        self.assertAlmostEqual(summary.cold_load_energy_j or 0.0, 70.0, places=6)
        self.assertAlmostEqual(summary.warm_up_energy_j or 0.0, 25.0, places=6)
        self.assertAlmostEqual(summary.prefill_energy_j or 0.0, 35.0, places=6)
        self.assertAlmostEqual(summary.decode_energy_j or 0.0, 160.0, places=6)
        self.assertAlmostEqual(summary.teardown_energy_j or 0.0, 16.0, places=6)
        self.assertAlmostEqual(summary.prefill_j_per_input_token or 0.0, 0.1, places=6)
        self.assertAlmostEqual(summary.decode_j_per_output_token or 0.0, 1.0, places=6)

        # Lifecycle overhead = cold_load (70) + teardown (16) = 86 J (warm_up excluded!)
        # Marginal = prefill (35) + decode (160) = 195 J
        self.assertAlmostEqual(summary.lifecycle_overhead_j or 0.0, 86.0, places=6)
        self.assertAlmostEqual(summary.marginal_inference_energy_j or 0.0, 195.0, places=6)
        self.assertAlmostEqual(summary.amortized_energy_per_request(1) or 0.0, 281.0, places=6)
        self.assertAlmostEqual(summary.amortized_energy_per_request(10) or 0.0, 203.6, places=6)
        self.assertAlmostEqual(summary.amortized_energy_per_request(100) or 0.0, 195.86, places=6)

        # All 5 phases above 0.15s RAPL reliability threshold -> VALID
        for seg in summary.segments:
            self.assertEqual(seg.quality.raw_status, RawQualityStatus.VALID)

    def test_short_prefill_below_sensor_window_is_flagged_without_invalidating_decode(self) -> None:
        # 25 ms prefill on RAPL (min reliable = 150 ms, 25% = 37.5 ms) -> INCONCLUSIVE
        # 2.5 s decode -> VALID
        r0 = self._reading(0.0, 100.0)
        r1 = self._reading(0.025, 102.5)  # 25 ms, 100 W, +2.0 J inc
        r2 = self._reading(2.525, 252.5)  # 2.5 s, 60 W, +100 J inc
        baseline, analysis = self._baseline(20.0)

        summary = aggregate_phase_breakdown(
            start_reading=r0,
            end_reading=r2,
            checkpoints=[
                PhaseCheckpoint(InferencePhase.PREFILL, "start", r0),
                PhaseCheckpoint(InferencePhase.DECODE, "start", r1),
                PhaseCheckpoint(InferencePhase.DECODE, "end", r2),
            ],
            baseline=baseline,
            baseline_analysis=analysis,
            token_counts={"prompt_tokens": 12, "completion_tokens": 80},
        )
        prefill_seg = next(s for s in summary.segments if s.phase is InferencePhase.PREFILL)
        decode_seg = next(s for s in summary.segments if s.phase is InferencePhase.DECODE)

        self.assertEqual(prefill_seg.quality.raw_status, RawQualityStatus.INCONCLUSIVE)
        self.assertTrue(
            any("phase_duration_below_sensor_reliability_window" in r for r in prefill_seg.quality.reasons)
        )
        self.assertEqual(decode_seg.quality.raw_status, RawQualityStatus.VALID)
        self.assertTrue(summary.conservation_verified)
        # INCONCLUSIVE prefill segment must be excluded from aggregated prefill_energy_j / per-token ratio
        self.assertIsNone(summary.prefill_energy_j)
        self.assertIsNone(summary.prefill_j_per_input_token)
        self.assertAlmostEqual(summary.decode_energy_j or 0.0, 100.0, places=6)

        # Negative gross segment (counter regression) must fail conservation_verified
        r_bad_end = self._reading(3.0, 200.0)
        bad_summary = aggregate_phase_breakdown(
            start_reading=r0,
            end_reading=r_bad_end,
            checkpoints=[
                PhaseCheckpoint(InferencePhase.DECODE, "start", r0),
                PhaseCheckpoint(InferencePhase.DECODE, "end", r_bad_end),
            ],
            baseline=baseline,
            baseline_analysis=analysis,
        )
        # r0=100, r_bad_end=200 is positive; use regressed end reading < r0 to test negative gross
        r_regressed = self._reading(3.0, 50.0)
        reg_summary = aggregate_phase_breakdown(
            start_reading=r0,
            end_reading=r_regressed,
            checkpoints=[
                PhaseCheckpoint(InferencePhase.DECODE, "start", r0),
                PhaseCheckpoint(InferencePhase.DECODE, "end", r_regressed),
            ],
            baseline=baseline,
            baseline_analysis=analysis,
        )
        self.assertTrue(bad_summary.conservation_verified)
        self.assertFalse(reg_summary.conservation_verified)

    def test_negative_incremental_phase_energy_is_never_clamped_to_zero(self) -> None:
        r0 = self._reading(0.0, 500.0)
        r1 = self._reading(2.0, 530.0)  # 15 W < 20 W baseline => -10 J incremental
        baseline, analysis = self._baseline(20.0)

        summary = aggregate_phase_breakdown(
            start_reading=r0,
            end_reading=r1,
            checkpoints=[
                PhaseCheckpoint(InferencePhase.TEARDOWN, "start", r0),
                PhaseCheckpoint(InferencePhase.TEARDOWN, "end", r1),
            ],
            baseline=baseline,
            baseline_analysis=analysis,
        )
        teardown = summary.segments[0]
        self.assertAlmostEqual(teardown.incremental_energy_j or 0.0, -10.0, places=6)
        self.assertEqual(teardown.quality.raw_status, RawQualityStatus.INCONCLUSIVE)

    def test_nvml_threshold_and_ollama_timing_mismatch(self) -> None:
        self.assertEqual(resolve_min_reliable_phase_duration_s("nvidia_nvml", "gpu_board"), 1.0)
        self.assertEqual(resolve_min_reliable_phase_duration_s("linux_rapl", "cpu_package"), 0.15)

        r0 = self._reading(0.0, 100.0)
        r1 = self._reading(1.0, 180.0)  # measured 1.0s, Ollama server reports 0.25s -> mismatch!
        baseline, analysis = self._baseline(20.0)
        summary = aggregate_phase_breakdown(
            start_reading=r0,
            end_reading=r1,
            checkpoints=[
                PhaseCheckpoint(InferencePhase.PREFILL, "start", r0),
                PhaseCheckpoint(InferencePhase.PREFILL, "end", r1),
            ],
            baseline=baseline,
            baseline_analysis=analysis,
            ollama_durations_s={"prefill": 0.25},
        )
        seg = summary.segments[0]
        self.assertEqual(seg.quality.raw_status, RawQualityStatus.QUALIFIED)
        self.assertTrue(any("ttft_ollama_timing_mismatch" in r for r in seg.quality.reasons))

    def test_http_bridge_mark_and_finish_returns_conserved_phase_breakdown(self) -> None:
        src = _StepCounterSource()
        coord = BridgeCoordinator(
            source_factory=lambda: src,
            clock=lambda: src._t,
            sleeper=lambda _: None,
            quiescence_probe=EnvironmentQuiescenceProbe(),
        )
        server = create_bridge_server("127.0.0.1", 0, coordinator=coord)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            def _post(path: str, payload: dict) -> dict:
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}{path}",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5.0) as resp:
                    return json.loads(resp.read().decode("utf-8"))

            beg = _post(
                "/session/begin",
                {
                    "baseline_blocks": 1,
                    "baseline_max_blocks": 1,
                    "min_samples": 2,
                    "min_duration_s": 0.05,
                    "max_duration_s": 0.2,
                    "sample_interval_s": 0.01,
                    "record_curve": False,
                },
            )
            sid = beg["session_id"]

            src.current_power_w = 85.0
            m1 = _post(f"/session/{sid}/mark", {"phase": "prefill", "event": "start"})
            self.assertEqual(m1["phase"], "prefill")
            src.advance(0.4, 85.0)

            src.current_power_w = 55.0
            m2 = _post(f"/session/{sid}/mark", {"phase": "decode", "event": "start"})
            self.assertEqual(m2["phase"], "decode")
            src.advance(2.0, 55.0)

            src.current_power_w = 24.0
            m3 = _post(f"/session/{sid}/mark", {"phase": "teardown", "event": "start"})
            self.assertEqual(m3["phase"], "teardown")
            src.advance(0.6, 24.0)
            _post(f"/session/{sid}/mark", {"phase": "teardown", "event": "end"})

            src.current_power_w = 20.0
            fin = _post(
                f"/session/{sid}/finish",
                {
                    "token_counts": {"prompt_tokens": 200, "completion_tokens": 100},
                    "ollama_durations_s": {"prefill": 0.4, "decode": 2.0},
                },
            )
            pb = fin.get("phase_breakdown")
            self.assertIsNotNone(pb)
            self.assertTrue(pb["conservation_verified"])
            self.assertLess(pb["conservation_residual_j"], 1e-6)
            phases_present = {s["phase"] for s in pb["segments"]}
            self.assertTrue({"prefill", "decode", "teardown"}.issubset(phases_present))
            self.assertIsNotNone(pb["prefill_j_per_input_token"])
            self.assertIsNotNone(pb["decode_j_per_output_token"])
        finally:
            server.shutdown()
            server.server_close()

    def test_ollama_backend_unload_and_first_token_hook(self) -> None:
        calls: list[dict] = []

        def _fake_post(url: str, *, json: dict, timeout: float):
            calls.append(json)
            return {
                "response": "ok",
                "prompt_eval_count": 10,
                "eval_count": 5,
                "prompt_eval_duration": 100_000_000,
                "eval_duration": 500_000_000,
                "load_duration": 0,
            }

        backend = OllamaBackend(poster=_fake_post)
        first_token_seen = []
        res = backend.run(
            model="llama3:8b",
            prompt="hello",
            stream=True,
            on_first_token=lambda: first_token_seen.append(True),
        )
        self.assertEqual(len(first_token_seen), 1)
        self.assertEqual(res["prompt_tokens"], 10)

        unload = backend.unload_model("llama3:8b")
        self.assertTrue(unload["unloaded"])
        self.assertEqual(calls[-1]["keep_alive"], 0)
        self.assertEqual(calls[-1]["prompt"], "")

    def test_orchestrator_isolated_teardown(self) -> None:
        phases_called: list[str] = []

        def _exec(cand, task, phase: str):
            phases_called.append(phase)
            return {"text": "answer ok", "prompt_tokens": 10, "completion_tokens": 8}

        with tempfile.TemporaryDirectory() as tmpdir:
            orch = PairedExperimentOrchestrator(
                observer=_FakeObserver(),
                source_factory=lambda: _StepCounterSource(),
                workload_executor=_exec,
                sleeper=lambda _: None,
            )
            cfg = ExperimentConfig(
                experiment_id="exp-phases",
                candidates=(CandidateSpec(candidate_id="m1", label="Llama 3 8B", model="llama3:8b"),),
                tasks=(ExperimentTaskSpec(task_id="t1", prompt="hi"),),
                replicates=1,
                warmup_runs=1,
                include_isolated_cold_load=True,
                include_isolated_teardown=True,
                teardown_power_tail_s=0.5,
                output_dir=tmpdir,
            )
            summary = orch.run(cfg)
            self.assertEqual(len(summary.cold_load_results), 1)
            self.assertEqual(len(summary.teardown_results), 1)
            self.assertIn("cold_load", phases_called)
            self.assertIn("warmup", phases_called)
            self.assertIn("teardown", phases_called)


if __name__ == "__main__":
    unittest.main()
