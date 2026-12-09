"""Unit and integration tests for run_tool_comparison_study.py and OpenRouter EcoLogits fallback."""
from __future__ import annotations

from contextlib import redirect_stdout
import csv
from dataclasses import dataclass
import io
import json
from pathlib import Path
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

_SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from casualwatt.domain import EnergyKind, EnergyReading  # noqa: E402
from casualwatt.estimators import CloudEnergyOrchestrator, EcoloCloudEstimator  # noqa: E402
from casualwatt.ports import EnergySource  # noqa: E402
from casualwatt.protocol import MetrologicalGateConfig  # noqa: E402
from casualwatt.providers.errors import EnergySourceUnavailable  # noqa: E402
from casualwatt.workloads.ollama import OllamaBackend  # noqa: E402
import run_thesis_benchmark as rtb  # noqa: E402
import run_tool_comparison_study as cmp_study  # noqa: E402


class _WallClockPowerSource(EnergySource):
    """Thread-safe synthetic EnergySource synced to real time.monotonic()."""

    method = "emi-counter"
    domain = "cpu_package"
    available = True
    energy_kind = EnergyKind.MEASURED

    def __init__(self, *, power_w: float = 15.0, fail_stale_every: int = 0) -> None:
        self._power_w = float(power_w)
        self._last_t = time.monotonic()
        self._total_j = 100.0
        self._fail_stale_every = fail_stale_every
        self._calls = 0

    def _advance_to(self, now: float) -> None:
        dt = max(0.0, now - self._last_t)
        self._total_j += self._power_w * dt
        self._last_t = now

    def set_power(self, watts: float) -> None:
        self._advance_to(time.monotonic())
        self._power_w = float(watts)

    def read(self) -> EnergyReading:
        self._calls += 1
        if self._fail_stale_every > 0 and self._calls % self._fail_stale_every == 0:
            raise EnergySourceUnavailable("Windows EMI stale/frozen counter sample")
        now = time.monotonic()
        self._advance_to(now)
        return EnergyReading(
            value_j=self._total_j,
            monotonic_s=now,
            counter_id="mock-emi-0",
            method=self.method,
            domain=self.domain,
            uncertainty_j=0.02,
        )


@dataclass
class _FakeRange:
    min: float
    max: float


@dataclass
class _FakeVal:
    value: object


@dataclass
class _FakeImpacts:
    energy: _FakeVal
    pue: _FakeVal | None = None


class TestToolComparisonStudy(unittest.TestCase):
    def test_ecologits_openrouter_canonical_fallback_and_fail_closed(self) -> None:
        calls: list[tuple[str, str, float | None]] = []

        def _fake_llm_impacts(
            *,
            provider: str,
            model_name: str,
            output_token_count: int,
            electricity_mix_zone: str = "WOR",
            request_latency: float | None = None,
        ):
            del electricity_mix_zone
            calls.append((provider, model_name, request_latency))
            if provider == "openai" and model_name == "gpt-4o-mini":
                # Simulate realistic EcoLogits range in kWh (latency increases energy slightly)
                scale = 1.0 + (0.1 * request_latency if request_latency is not None else 0.0)
                lo_kwh = 1e-6 * output_token_count * scale
                hi_kwh = 1.5e-6 * output_token_count * scale
                return _FakeImpacts(energy=_FakeVal(_FakeRange(lo_kwh, hi_kwh)), pue=_FakeVal(1.2))
            return None

        fake_pkg = types.ModuleType("ecologits")
        fake_tracers = types.ModuleType("ecologits.tracers")
        fake_utils = types.ModuleType("ecologits.tracers.utils")
        fake_utils.llm_impacts = _fake_llm_impacts  # type: ignore[attr-defined]

        with mock.patch.dict(
            sys.modules,
            {
                "ecologits": fake_pkg,
                "ecologits.tracers": fake_tracers,
                "ecologits.tracers.utils": fake_utils,
            },
        ):
            est = EcoloCloudEstimator()
            res = est.estimate_detailed(
                provider="openrouter",
                model_name="openai/gpt-4o-mini",
                prompt_tokens=60,
                completion_tokens=100,
                duration_s=2.0,
                electricity_mix_zone="WOR",
            )
            self.assertEqual(res.status, "ok")
            self.assertIsNotNone(res.total_energy_j)
            self.assertGreater(res.total_energy_j or 0.0, 0.0)
            self.assertEqual(res.pue, 1.2)
            self.assertIsNotNone(res.it_energy_j)
            self.assertEqual(calls[0][:2], ("litellm", "openrouter/openai/gpt-4o-mini"))
            self.assertEqual(calls[1][:2], ("openai", "gpt-4o-mini"))

            # Also verifies ":free" routing suffix is stripped cleanly
            res_free = est.estimate_detailed(
                provider="openrouter",
                model_name="openai/gpt-4o-mini:free",
                completion_tokens=50,
                duration_s=1.0,
            )
            self.assertEqual(res_free.status, "ok")

            # Unknown vendor still fails closed
            res_unk = est.estimate_detailed(
                provider="acme_cloud",
                model_name="mystery-1b",
                completion_tokens=50,
            )
            self.assertEqual(res_unk.status, "unsupported")
            self.assertIsNone(res_unk.total_energy_j)

    def test_select_comparison_tasks_suites_and_length_sweep(self) -> None:
        quick_tasks = cmp_study._select_comparison_tasks("quick", length_sweep=False)
        self.assertEqual(len(quick_tasks), 3)

        sweep_tasks = cmp_study._select_comparison_tasks("quick", length_sweep=True)
        self.assertGreaterEqual(len(sweep_tasks), 6)
        self.assertIn("cmp_sweep_short_math", {t.id for t in sweep_tasks})

        full_tasks = cmp_study._select_comparison_tasks("full", length_sweep=False)
        self.assertGreaterEqual(len(full_tasks), 6)

    def test_probe_all_sota_tools_and_missing_cli_binaries(self) -> None:
        args = cmp_study._parse_args(["--probe-only"])
        probes = cmp_study._probe_all_sota_tools(args)
        expected_ids = {
            "casualwatt_v4",
            "codecarbon",
            "energibridge",
            "scaphandre",
            "ecologits",
            "tokenpowerbench",
            "sweetspot_eq5",
            "ml_energy",
            "network_v32",
            "pyjoules",
            "powerapi_smartwatts",
        }
        self.assertEqual(set(probes.keys()), expected_ids)
        self.assertTrue(probes["sweetspot_eq5"].available)
        self.assertTrue(probes["ml_energy"].available)
        self.assertTrue(probes["network_v32"].available)

        eb_missing = cmp_study._probe_energibridge("/nonexistent/path/energibridge")
        self.assertFalse(eb_missing.available)
        sc_missing = cmp_study._probe_scaphandre("/nonexistent/path/scaphandre")
        self.assertFalse(sc_missing.available)

    def test_safe_power_trace_collector_survives_stale_reads(self) -> None:
        src = _WallClockPowerSource(power_w=28.0, fail_stale_every=2)
        collector = cmp_study._SafePowerTraceCollector(src, interval_s=0.025)
        t0 = collector.start()
        self.assertIsNotNone(t0)
        time.sleep(0.18)
        samples, t_max = collector.stop()
        self.assertEqual(collector.errors, [])
        self.assertIsNotNone(t_max)
        self.assertGreaterEqual(len(samples), 2)
        for s in samples:
            self.assertAlmostEqual(s.power_w, 28.0, delta=3.0)

    def test_run_casualwatt_local_with_tokenpowerbench_and_v2_vs_v1_audit(self) -> None:
        task = cmp_study.LENGTH_SWEEP_TASKS[0]
        primary_src = _WallClockPowerSource(power_w=15.0)
        trace_src = _WallClockPowerSource(power_w=15.0)

        class _FakeResp:
            def raise_for_status(self) -> None:
                return None

            def json(self) -> dict:
                return {
                    "response": "3000",
                    "load_duration": 0,
                    "prompt_eval_duration": int(0.08e9),
                    "eval_duration": int(0.16e9),
                    "prompt_eval_count": 42,
                    "eval_count": 12,
                }

        def _poster(url: str, json: dict, timeout: float):  # noqa: ARG001
            primary_src.set_power(48.0)
            trace_src.set_power(48.0)
            time.sleep(0.24)
            primary_src.set_power(15.0)
            trace_src.set_power(15.0)
            return _FakeResp()

        ollama = OllamaBackend(poster=_poster)
        baseline_factory = rtb._build_baseline_factory(
            run_id="unit-cmp",
            protocol_version="baseline-v2",
            capture_post_phase=True,
            blocks=1,
            min_duration_s=0.25,
            max_duration_s=0.6,
            sample_interval_s=0.05,
            cooldown_s=0.0,
            max_cv_percent=50.0,
            max_drift_percent=40.0,
        )
        gate_cfg = MetrologicalGateConfig(
            valid_max_cv_percent=25.0,
            uncertain_max_cv_percent=50.0,
            valid_max_drift_percent=20.0,
            uncertain_max_drift_percent=40.0,
            min_snr_valid=1.5,
        )

        rec = cmp_study._run_casualwatt_local(
            source_factory=lambda: primary_src,
            baseline_factory=baseline_factory,
            ollama=ollama,
            model_name="llama3.2:3b",
            task=task,
            rep=1,
            num_predict=64,
            temperature=0.0,
            no_think=False,
            gate_config=gate_cfg,
            trace_source_factory=lambda: trace_src,
            trace_interval_s=0.04,
            max_cv_percent=50.0,
            max_drift_percent=40.0,
        )
        self.assertEqual(rec["status"], "ok")
        self.assertEqual(rec["verdict"], "valid")
        self.assertTrue(rec["auto_correct"])
        self.assertGreater(rec["gross_energy_j"], rec["net_energy_j"])
        self.assertGreater(rec["net_energy_j"], 0.0)
        self.assertAlmostEqual(rec["baseline_power_w"], 15.0, delta=2.0)
        self.assertIsNotNone(rec["snr"])
        self.assertIsNotNone(rec["tpot_s"])
        self.assertIsNotNone(rec["throughput_tok_s"])

        # TokenPowerBench Eq. (1) live trace integration
        self.assertEqual(rec["tpb_status"], "ok")
        self.assertGreater(rec["tpb_total_j"], 0.0)
        self.assertIsNotNone(rec["tpb_prefill_j"])
        self.assertIsNotNone(rec["tpb_decode_j"])
        self.assertGreater(rec["tpb_peak_power_w"], 30.0)
        self.assertGreater(rec["tpb_edp_j_s"], 0.0)

        # Baseline-v2 vs Baseline-legacy-v1 audit
        aud = rec["baseline_v2_vs_v1"]
        self.assertTrue(aud["audit_available"])
        self.assertTrue(aud["v2_stable"])
        self.assertTrue(aud["v1_would_accept"])
        self.assertFalse(aud["drift_caught_by_v2"])

    def test_parsers_codecarbon_energibridge_scaphandre(self) -> None:
        class _DummyCCData:
            cpu_energy = 1.0e-5  # 36.0 J
            ram_energy = 2.0e-6  # 7.2 J
            gpu_energy = 0.0
            energy_consumed = 1.2e-5  # 43.2 J
            tracking_mode = "machine"
            duration = 1.5
            cpu_power = 24.0
            ram_power = 4.8

        class _DummyTracker:
            final_emissions_data = _DummyCCData()

        cc = cmp_study._extract_codecarbon_metrics(_DummyTracker(), 1.5)
        self.assertAlmostEqual(cc["cpu_energy_j"], 36.0, places=5)
        self.assertAlmostEqual(cc["ram_energy_j"], 7.2, places=5)
        self.assertFalse(cc["blind_zone_zero"])

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            # EnergiBridge stdout summary
            e_j, note = cmp_study._parse_energibridge_output(
                "Energy consumption in joules: 12.345 for 0.8s", tmp_dir / "none.csv"
            )
            self.assertAlmostEqual(e_j or 0.0, 12.345, places=4)
            self.assertEqual(note, "stdout_summary")

            # EnergiBridge CSV cumulative
            csv_cum = tmp_dir / "eb_cum.csv"
            csv_cum.write_text("Time,PACKAGE_ENERGY (J)\n0,100.0\n200,108.5\n", encoding="utf-8")
            e_cum, note_cum = cmp_study._parse_energibridge_output("", csv_cum)
            self.assertAlmostEqual(e_cum or 0.0, 8.5, places=4)
            self.assertTrue(note_cum.startswith("csv_cumulative:"))

            # Scaphandre JSON
            sc_json = tmp_dir / "scaph.json"
            sc_json.write_text(
                json.dumps(
                    [
                        {
                            "host": {"consumption": 20_000_000, "timestamp": 100.0},
                            "consumers": [
                                {"pid": 999, "exe": "ollama.exe", "consumption": 12_000_000},
                                {"pid": 111, "exe": "explorer.exe", "consumption": 1_000_000},
                            ],
                        },
                        {
                            "host": {"consumption": 22_000_000, "timestamp": 100.5},
                            "consumers": [{"pid": 999, "exe": "ollama.exe", "consumption": 14_000_000}],
                        },
                    ]
                ),
                encoding="utf-8",
            )
            host_j, pid_j, n_s = cmp_study._parse_scaphandre_output(sc_json, {42})
            self.assertEqual(n_s, 2.0)
            self.assertAlmostEqual(host_j or 0.0, 20.0 * 0.5 + 22.0 * 0.2, places=4)
            self.assertAlmostEqual(pid_j or 0.0, 12.0 * 0.5 + 14.0 * 0.2, places=4)

    def test_paired_deltas_summary_tpb_and_ml_energy_pareto(self) -> None:
        local_records = [
            {
                "tool": "casualwatt_v4",
                "model_name": "m_fast",
                "prompt_id": "p1",
                "task_class": "numeric",
                "replicate": 1,
                "status": "ok",
                "verdict": "valid",
                "domain": "cpu_package",
                "method": "emi-counter",
                "latency_s": 1.0,
                "ttft_s": 0.2,
                "tpot_s": 0.04,
                "throughput_tok_s": 25.0,
                "prompt_tokens": 50,
                "completion_tokens": 20,
                "gross_energy_j": 30.0,
                "net_energy_j": 18.0,
                "ram_energy_j": None,
                "baseline_power_w": 12.0,
                "baseline_cv_pct": 5.0,
                "baseline_drift_pct": 3.0,
                "snr": 8.0,
                "uncertainty_j": 0.5,
                "conservative_bound_j": 1.2,
                "edp_gross_j_s": 30.0,
                "edp_j_s": 18.0,
                "auto_correct": True,
                "l1_compliant": True,
                "blind_zone_zero": False,
                "tpb_status": "ok",
                "tpb_prefill_j": 8.0,
                "tpb_decode_j": 21.5,
                "tpb_total_j": 29.5,
                "tpb_prefill_pct": 27.1,
                "tpb_decode_pct": 72.9,
                "tpb_avg_power_w": 29.5,
                "tpb_peak_power_w": 36.0,
                "tpb_edp_j_s": 29.5,
                "tpb_prefill_j_per_in_tok": 0.16,
                "tpb_decode_j_per_out_tok": 1.075,
                "tpb_closure_vs_cw_gross_pct": -1.6667,
                "baseline_v2_vs_v1": {
                    "audit_available": True,
                    "v1_baseline_power_w": 11.5,
                    "v2_baseline_power_w": 12.0,
                    "v1_would_accept": True,
                    "v2_stable": True,
                    "drift_caught_by_v2": False,
                    "v2_minus_v1_power_w": 0.5,
                    "v2_minus_v1_net_delta_j": -0.5,
                },
            },
            {
                "tool": "codecarbon_0_5s",
                "model_name": "m_fast",
                "prompt_id": "p1",
                "task_class": "numeric",
                "replicate": 1,
                "status": "ok",
                "verdict": "GROSS_ONLY",
                "domain": "cpu_package+ram_modelled",
                "method": "codecarbon_polling_0.5s",
                "latency_s": 1.0,
                "ttft_s": 0.2,
                "tpot_s": 0.04,
                "throughput_tok_s": 25.0,
                "prompt_tokens": 50,
                "completion_tokens": 20,
                "gross_energy_j": 33.0,
                "net_energy_j": None,
                "ram_energy_j": 6.0,
                "total_with_ram_j": 39.0,
                "edp_gross_j_s": 33.0,
                "edp_j_s": None,
                "auto_correct": True,
                "l1_compliant": True,
                "blind_zone_zero": False,
            },
            {
                "tool": "casualwatt_v4",
                "model_name": "m_slow",
                "prompt_id": "p1",
                "task_class": "numeric",
                "replicate": 1,
                "status": "ok",
                "verdict": "valid",
                "domain": "cpu_package",
                "method": "emi-counter",
                "latency_s": 3.0,
                "ttft_s": 0.5,
                "tpot_s": 0.12,
                "throughput_tok_s": 8.0,
                "prompt_tokens": 50,
                "completion_tokens": 20,
                "gross_energy_j": 90.0,
                "net_energy_j": 54.0,
                "ram_energy_j": None,
                "baseline_power_w": 12.0,
                "baseline_cv_pct": 6.0,
                "baseline_drift_pct": 4.0,
                "snr": 10.0,
                "uncertainty_j": 0.8,
                "conservative_bound_j": 1.8,
                "edp_gross_j_s": 270.0,
                "edp_j_s": 162.0,
                "auto_correct": True,
                "l1_compliant": True,
                "blind_zone_zero": False,
                "tpb_status": "unavailable",
                "baseline_v2_vs_v1": {
                    "audit_available": True,
                    "v1_baseline_power_w": 10.0,
                    "v2_baseline_power_w": 14.0,
                    "v1_would_accept": True,
                    "v2_stable": False,
                    "drift_caught_by_v2": True,
                    "v2_minus_v1_power_w": 4.0,
                    "v2_minus_v1_net_delta_j": -12.0,
                },
            },
        ]

        tpb_rows = cmp_study._extract_tokenpowerbench_records(local_records)
        self.assertEqual(len(tpb_rows), 1)
        self.assertEqual(tpb_rows[0]["tool"], "tokenpowerbench")

        summary = cmp_study._summarize_local(local_records + tpb_rows)
        by_key = {(s["model_name"], s["tool"]): s for s in summary}
        cw_fast = by_key[("m_fast", "casualwatt_v4")]
        self.assertAlmostEqual(cw_fast["ecpc_net_j"], 18.0)
        self.assertAlmostEqual(cw_fast["accuracy_pct"], 100.0)
        self.assertGreater(cw_fast["throughput_per_watt_tok_s_w"], 0.0)

        paired = {p["model_name"]: p for p in cmp_study._compute_paired_local_deltas(local_records)}
        self.assertAlmostEqual(paired["m_fast"]["idle_overhead_mean_pct"], 40.0, places=3)
        self.assertAlmostEqual(paired["m_fast"]["cc05_vs_cw_gross_delta_mean_pct"], 10.0, places=3)
        self.assertAlmostEqual(paired["m_fast"]["cc05_ram_bias_mean_pct"], 20.0, places=3)

        audit = {a["model_name"]: a for a in cmp_study._compute_baseline_v2_vs_v1_audit(local_records)}
        self.assertEqual(audit["m_slow"]["drifts_caught_by_v2"], 1)
        self.assertAlmostEqual(audit["m_slow"]["mean_abs_net_energy_bias_j"], 12.0)

        tpb_sum = cmp_study._summarize_tokenpowerbench(local_records)
        self.assertEqual(len(tpb_sum), 1)
        self.assertAlmostEqual(tpb_sum[0]["tpb_total_energy_mean_j"], 29.5)

        pareto = cmp_study._compute_ml_energy_pareto(local_records, summary)
        self.assertEqual(pareto["cross_model_pareto_frontier_models"], ["m_fast"])

    def test_sweetspot_loocv_deduplication_and_full_rank(self) -> None:
        # 9 rows but only 3 distinct (n_in, n_out) points -> must report insufficient_distinct_points
        dup_rows = [
            {"prompt_tokens": 50, "completion_tokens": 20, "net_energy_j": 10.0 + i * 0.1}
            for i in range(3)
        ] + [
            {"prompt_tokens": 120, "completion_tokens": 40, "net_energy_j": 22.0 + i * 0.1}
            for i in range(3)
        ] + [
            {"prompt_tokens": 240, "completion_tokens": 80, "net_energy_j": 48.0 + i * 0.1}
            for i in range(3)
        ]
        res_dup = cmp_study._evaluate_sweetspot_loocv(dup_rows, "net_energy_j", "dup_test")
        self.assertEqual(res_dup["n_points"], 3)
        self.assertEqual(res_dup["n_observations"], 9)
        self.assertIn("insufficient_distinct_points", res_dup["status"])

        # 8 distinct points obeying exact SweetSpot Eq. (5) law
        pairs = [
            (40, 15),
            (60, 40),
            (100, 20),
            (120, 80),
            (180, 35),
            (220, 110),
            (300, 60),
            (360, 160),
        ]
        full_rows = []
        for n_in, n_out in pairs:
            e_tot = (
                2.5
                + 0.015 * n_in
                + 0.00001 * (n_in**2)
                + 0.08 * n_out
                + 0.00008 * n_in * n_out
                + 0.00012 * (n_out**2)
            )
            full_rows.append({"prompt_tokens": n_in, "completion_tokens": n_out, "net_energy_j": e_tot})

        res_full = cmp_study._evaluate_sweetspot_loocv(full_rows, "net_energy_j", "full_test")
        self.assertEqual(res_full["status"], "ok")
        self.assertEqual(res_full["n_points"], 8)
        self.assertEqual(res_full["loocv_folds"], 8)
        self.assertLess(res_full["in_sample_mape_pct"], 0.5)
        self.assertLess(res_full["loocv_mape_pct"], 0.5)
        self.assertIsNotNone(res_full["eq6_optimal_n_out_at_median_n_in"])

    def test_evaluate_cloud_models_and_summarize_cloud(self) -> None:
        def _fake_eco_backend(model_name, prompt_tokens, completion_tokens, duration_s, provider, zone):  # noqa: ARG001
            if provider == "openai" and model_name == "gpt-4o-mini":
                e_j = (0.04 * completion_tokens) * (1.25 if duration_s is not None else 1.0)
                return {
                    "status": "ok",
                    "energy_j": e_j,
                    "range_min_j": e_j * 0.85,
                    "range_max_j": e_j * 1.15,
                }
            return {"status": "unsupported", "reason": f"unsupported:{provider}/{model_name}"}

        eco_direct = EcoloCloudEstimator(backend=_fake_eco_backend)
        orch = CloudEnergyOrchestrator(ecologits_estimator=eco_direct)
        task = cmp_study.LENGTH_SWEEP_TASKS[0]

        # Open-weight model -> Tier 2 Roofline
        rec_t2 = cmp_study._evaluate_cloud_models(
            target_provider="openrouter",
            target_model="meta-llama/llama-3.1-8b-instruct",
            task=task,
            rep=1,
            api_res={"text": "3000", "prompt_tokens": 50, "completion_tokens": 120, "latency_s": 1.8},
            cloud_orch=orch,
            eco_direct=eco_direct,
            gpu_id="H100_SXM",
            zone="WOR",
            client_cw_gross_j=25.0,
            client_cw_net_j=1.2,
            client_cw_status="VALID",
        )
        self.assertEqual(rec_t2["cw_tier"], "tier_2_roofline_analytical")
        self.assertGreater(rec_t2["cw_cloud_j"], 0.0)
        self.assertGreater(rec_t2["net_carbon_trust_2021_fixed_j"], 0.0)
        self.assertGreater(rec_t2["net_mytton_cpe_10w_j"], 0.0)
        self.assertTrue(rec_t2["auto_correct"])

        # Proprietary model -> Tier 3 EcoLogits + latency bias metric
        rec_t3 = cmp_study._evaluate_cloud_models(
            target_provider="openrouter",
            target_model="openai/gpt-4o-mini",
            task=task,
            rep=2,
            api_res={"text": "3000", "prompt_tokens": 50, "completion_tokens": 100, "latency_s": 2.4},
            cloud_orch=orch,
            eco_direct=eco_direct,
            gpu_id=None,
            zone="WOR",
            client_cc_cpu_j=18.0,
            client_cc_ram_j=4.0,
        )
        self.assertEqual(rec_t3["cw_tier"], "tier_3_ecologits")
        self.assertAlmostEqual(rec_t3["ecologits_with_latency_j"], 5.0, places=4)
        self.assertAlmostEqual(rec_t3["ecologits_no_latency_j"], 4.0, places=4)
        self.assertAlmostEqual(rec_t3["ecologits_latency_bias_pct"], -20.0, places=3)

        # Summarize including an error row
        err_row = {
            "target_id": "openrouter:broken/model",
            "status": "error",
            "error": "HTTP 429",
        }
        summary = {s["target_id"]: s for s in cmp_study._summarize_cloud([rec_t2, rec_t3, err_row])}
        self.assertEqual(summary["openrouter:broken/model"]["ok_runs"], 0)
        self.assertEqual(summary["openrouter:broken/model"]["sample_error"], "HTTP 429")
        self.assertAlmostEqual(summary["openrouter:openai/gpt-4o-mini"]["ecpc_cw_cloud_j"], 5.0, places=4)
        self.assertAlmostEqual(summary["openrouter:openai/gpt-4o-mini"]["ecologits_latency_bias_mean_pct"], -20.0, places=3)

    def test_write_csv_heterogeneous_markdown_and_cli_probe_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            csv_path = tmp_dir / "hetero.csv"
            rows = [
                {"a": 1, "b": 2, "nested": {"x": 1}},
                {"a": 3, "c": 4, "list_col": [1, 2]},
            ]
            cmp_study._write_csv(csv_path, rows)
            with csv_path.open("r", encoding="utf-8") as f:
                read_rows = list(csv.DictReader(f))
            self.assertEqual(len(read_rows), 2)
            self.assertEqual(set(read_rows[0].keys()), {"a", "b", "c"})
            self.assertEqual(read_rows[1]["c"], "4")

            md_path = tmp_dir / "report.md"
            payload = {
                "finished_at_utc": "2026-12-08T16:00:00Z",
                "host": {"system": "Windows", "release": "11", "processor": "x86_64", "python_version": "3.12"},
                "gate_and_baseline_config": {
                    "baseline_blocks": 1,
                    "baseline_min_duration_s": 3.0,
                    "baseline_post_cooldown_s": 3.0,
                    "gate_valid_max_cv_pct": 25.0,
                    "gate_valid_max_drift_pct": 20.0,
                    "baseline_max_cv_pct": 50.0,
                    "baseline_max_drift_pct": 40.0,
                },
                "tool_probes": {
                    "casualwatt_v4": {
                        "tool_id": "casualwatt_v4",
                        "applicable_on_os": True,
                        "available": True,
                        "binary_or_version": "emi-counter:cpu_package",
                        "reason": "ok",
                    }
                },
                "sota_capability_matrix": cmp_study.SOTA_CAPABILITY_MATRIX,
                "local_summary": [],
                "paired_local_deltas": [],
                "baseline_v2_vs_v1_audit": [],
                "tokenpowerbench_phase_summary": [],
                "ml_energy_pareto": {"cross_model_pareto_frontier_models": ["llama3.2:3b"]},
                "sweetspot_checks": [
                    {
                        "group": "local_cw_net:llama3.2:3b",
                        "n_points": 8,
                        "n_observations": 24,
                        "status": "ok",
                        "in_sample_mape_pct": 1.2,
                        "loocv_mape_pct": 2.4,
                        "loocv_median_ape_pct": 1.9,
                        "eq6_optimal_n_out_at_median_n_in": 180.0,
                    }
                ],
                "cloud_summary": [],
            }
            cmp_study._write_markdown_report(path=md_path, payload=payload)
            md_text = md_path.read_text(encoding="utf-8")
            self.assertIn("## 1. Stato Dinamico Tool SOTA", md_text)
            self.assertIn("## 2. Matrice Metodologica Stato dell'Arte", md_text)
            self.assertIn("## 7. Analisi Pareto ML.ENERGY", md_text)
            self.assertIn("## 8. Verifica SweetSpot Eq. (5) & Eq. (6)", md_text)

        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cmp_study.main(["--probe-only"])
        self.assertEqual(rc, 0)
        self.assertIn("CasualWatt V4", buf.getvalue())
        self.assertIn("tokenpowerbench", buf.getvalue())
        self.assertIn("ml_energy", buf.getvalue())

    def test_dual_ecpc_local_summary_thresholds_and_markdown(self) -> None:
        # 14/15 net coverage (93.3% >= 80%) on Model A (8 net-correct + 1 drifted correct)
        # and Model B (6 cheap net-correct + 8 costly wrong + 1 drifted wrong) -> ranking inversion check
        records = []
        # Model A: 14 net rows (8 correct @ 345 J, 6 wrong @ 346 J) + 1 drifted correct (gross 400, net None)
        for i in range(15):
            is_drifted = i == 0
            is_correct = i < 9
            records.append(
                {
                    "tool": "casualwatt_v4",
                    "model_name": "qwen_a",
                    "domain": "cpu_package",
                    "method": "emi-counter",
                    "task_id": f"t{i}",
                    "status": "ok",
                    "verdict": "uncertain" if is_drifted else "valid",
                    "auto_correct": is_correct,
                    "gross_energy_j": 400.0,
                    "net_energy_j": None if is_drifted else (345.0 if is_correct else 346.0),
                    "latency_s": 5.0,
                    "prompt_tokens": 50,
                    "completion_tokens": 100,
                }
            )
        # Model B: 14 net rows (6 cheap correct @ 225 J, 8 costly wrong @ 353 J) + 1 drifted wrong
        for i in range(15):
            is_drifted = i == 0
            is_correct = 1 <= i <= 6
            records.append(
                {
                    "tool": "casualwatt_v4",
                    "model_name": "llama_b",
                    "domain": "cpu_package",
                    "method": "emi-counter",
                    "task_id": f"t{i}",
                    "status": "ok",
                    "verdict": "uncertain" if is_drifted else "valid",
                    "auto_correct": is_correct,
                    "gross_energy_j": 255.0 if is_correct else 400.0,
                    "net_energy_j": None if is_drifted else (225.0 if is_correct else 353.0),
                    "latency_s": 5.0,
                    "prompt_tokens": 50,
                    "completion_tokens": 100,
                }
            )
        # Model C: 11/15 net coverage (73.3% < 80%) -> UNSTABLE_LOW_COVERAGE (value STILL shown + warning)
        for i in range(15):
            records.append(
                {
                    "tool": "casualwatt_v4",
                    "model_name": "low_cov_c",
                    "domain": "cpu_package",
                    "method": "emi-counter",
                    "task_id": f"t{i}",
                    "status": "ok",
                    "verdict": "uncertain" if i < 4 else "valid",
                    "auto_correct": i < 8,
                    "gross_energy_j": 100.0,
                    "net_energy_j": None if i < 4 else 80.0,
                    "latency_s": 3.0,
                    "prompt_tokens": 40,
                    "completion_tokens": 60,
                }
            )
        # Model D: 15/15 net values retained, 1 with unstable baseline -> UNSTABLE_BASELINE_INCLUDED
        for i in range(15):
            records.append(
                {
                    "tool": "casualwatt_v4",
                    "model_name": "unstable_d",
                    "domain": "cpu_package",
                    "method": "emi-counter",
                    "task_id": f"t{i}",
                    "status": "ok",
                    "verdict": "invalid" if i == 0 else "valid",
                    "auto_correct": i < 10,
                    "gross_energy_j": 100.0,
                    "net_energy_j": 75.0,
                    "net_energy_unstable": i == 0,
                    "latency_s": 3.0,
                    "prompt_tokens": 40,
                    "completion_tokens": 60,
                }
            )

        summary = {row["model_name"]: row for row in cmp_study._summarize_local(records)}

        qa = summary["qwen_a"]
        self.assertIsNone(qa["ecpc_net_j"])
        self.assertEqual(qa["ecpc_net_availability_status"], "QUALIFIED_PARTIAL")
        self.assertAlmostEqual(qa["ecpc_net_coverage_pct"], 93.3, places=1)
        self.assertAlmostEqual(qa["ecpc_net_available_j"], (8 * 345.0 + 6 * 346.0) / 8.0, places=3)
        self.assertAlmostEqual(qa["mean_energy_correct_only_net_j"], 345.0, places=3)

        lb = summary["llama_b"]
        self.assertIsNone(lb["ecpc_net_j"])
        self.assertEqual(lb["ecpc_net_availability_status"], "QUALIFIED_PARTIAL")
        self.assertAlmostEqual(lb["ecpc_net_available_j"], (6 * 225.0 + 8 * 353.0) / 6.0, places=3)
        self.assertAlmostEqual(lb["mean_energy_correct_only_net_j"], 225.0, places=3)
        # Ranking inversion proof: E_corr favors llama_b, true ECPC_net_avail favors qwen_a
        self.assertLess(lb["mean_energy_correct_only_net_j"], qa["mean_energy_correct_only_net_j"])
        self.assertLess(qa["ecpc_net_available_j"], lb["ecpc_net_available_j"])

        lc = summary["low_cov_c"]
        self.assertIsNone(lc["ecpc_net_j"])
        # 11 net rows * 80 J / 4 correct in subset (indices 4..7) = 220.0 J
        self.assertAlmostEqual(lc["ecpc_net_available_j"], (11 * 80.0) / 4.0, places=3)
        self.assertEqual(lc["ecpc_net_availability_status"], "UNSTABLE_LOW_COVERAGE")
        self.assertIn("INSTABILE", lc["ecpc_instability_warning"] or "")

        ud = summary["unstable_d"]
        self.assertIsNone(ud["ecpc_net_j"])
        self.assertAlmostEqual(ud["ecpc_net_available_j"], (15 * 75.0) / 10.0, places=3)
        self.assertEqual(ud["ecpc_net_availability_status"], "UNSTABLE_BASELINE_INCLUDED")
        self.assertEqual(ud["unstable_net_runs"], 1)
        self.assertIn("INSTABILE", ud["ecpc_instability_warning"] or "")

        # Markdown rendering includes ECPC Net Avail badge, instability warning tags & E_corr Net column
        with tempfile.TemporaryDirectory() as tmp:
            md_path = Path(tmp) / "dual_ecpc.md"
            cmp_study._write_markdown_report(
                path=md_path,
                payload={
                    "finished_at_utc": "2026-12-08T17:50:35Z",
                    "host": {"system": "Windows", "release": "11", "processor": "x86_64", "python_version": "3.12"},
                    "tool_probes": {},
                    "sota_capability_matrix": [],
                    "local_summary": list(summary.values()),
                    "paired_local_deltas": [],
                    "baseline_v2_vs_v1_audit": [],
                    "tokenpowerbench_phase_summary": [],
                    "ml_energy_pareto": {},
                    "sweetspot_checks": [],
                    "cloud_summary": [],
                },
            )
            md_text = md_path.read_text(encoding="utf-8")
            self.assertIn("ECPC Net Avail (J)", md_text)
            self.assertIn("E_corr Net (J)", md_text)
            self.assertIn("[93.3%]", md_text)
            self.assertIn("[INSTABILE 73.3%]", md_text)
            self.assertIn("75.000 [INSTABILE]", md_text)
            self.assertIn("[INSTABILE baseline]", md_text)


if __name__ == "__main__":
    unittest.main()
