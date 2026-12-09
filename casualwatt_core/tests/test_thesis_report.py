"""Unit & integration tests for multi-environment thesis reporting and lossless 5-phase persistence."""
from __future__ import annotations

import argparse
import csv
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

from casualwatt.cli import main as cli_main
from casualwatt.domain import (
    BaselineAnalysisEvidence,
    BaselineSnapshot,
    EnergyReading,
)
from casualwatt.evaluation.thesis_report import (
    PHASE_SEGMENT_CSV_COLUMNS,
    build_multi_env_thesis_report,
    export_phase_segments_csv,
    extract_phase_segment_rows,
    infer_environment_profile,
    render_thesis_html,
    render_thesis_latex,
    render_thesis_markdown,
    write_thesis_report_bundle,
)
from casualwatt.measurement.phases import (
    InferencePhase,
    PhaseCheckpoint,
    aggregate_phase_breakdown,
)


def _load_benchmark_script_module():
    script_path = Path(__file__).resolve().parents[1] / "scripts" / "run_thesis_benchmark.py"
    spec = importlib.util.spec_from_file_location("run_thesis_benchmark_testmod", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _make_five_phase_summary(
    *,
    method: str = "linux_rapl",
    domain: str = "cpu_package",
    baseline_w: float = 20.0,
    scale: float = 1.0,
):
    def rd(t: float, j: float) -> EnergyReading:
        return EnergyReading(
            value_j=j,
            monotonic_s=t,
            method=method,
            domain=domain,
            counter_id="pkg-0",
            uncertainty_j=0.05,
        )

    # Timeline with scale factor so EMI vs RAPL vs NVML can have distinct realistic energies
    j0 = 1000.0
    j1 = j0 + (2.0 * baseline_w + 70.0 * scale)   # cold_load (2.0s)
    j2 = j1 + (1.0 * baseline_w + 25.0 * scale)   # warm_up   (1.0s)
    j3 = j2 + (0.5 * baseline_w + 35.0 * scale)   # prefill   (0.5s)
    j4 = j3 + (4.0 * baseline_w + 160.0 * scale)  # decode    (4.0s)
    j5 = j4 + (2.0 * baseline_w + 16.0 * scale)   # teardown  (2.0s)

    r0, r1, r2, r3, r4, r5 = (
        rd(0.0, j0),
        rd(2.0, j1),
        rd(3.0, j2),
        rd(3.5, j3),
        rd(7.5, j4),
        rd(9.5, j5),
    )
    checkpoints = [
        PhaseCheckpoint(InferencePhase.COLD_LOAD, "start", r0),
        PhaseCheckpoint(InferencePhase.COLD_LOAD, "end", r1),
        PhaseCheckpoint(InferencePhase.WARM_UP, "start", r1),
        PhaseCheckpoint(InferencePhase.WARM_UP, "end", r2),
        PhaseCheckpoint(InferencePhase.PREFILL, "start", r2),
        PhaseCheckpoint(InferencePhase.DECODE, "start", r3),
        PhaseCheckpoint(InferencePhase.DECODE, "end", r4),
        PhaseCheckpoint(InferencePhase.TEARDOWN, "start", r4),
        PhaseCheckpoint(InferencePhase.TEARDOWN, "end", r5),
    ]
    snap = BaselineSnapshot(
        power_w=baseline_w,
        method=method,
        domain=domain,
        session_id="sess-test",
        profile_id="prof-test",
        uncertainty_w=0.35,
        stability="stable",
        conservative_bound_w=0.45,
    )
    analysis = BaselineAnalysisEvidence(
        pre_median_w=baseline_w,
        post_median_w=baseline_w + 0.1,
        pre_cv_percent=1.1,
        post_cv_percent=1.2,
        pre_post_drift_percent=0.5,
        estimator_standard_error_w=0.18,
        conservative_semi_range_w=0.45,
    )
    return aggregate_phase_breakdown(
        start_reading=r0,
        end_reading=r5,
        checkpoints=checkpoints,
        baseline=snap,
        baseline_analysis=analysis,
        token_counts={"prompt_tokens": 350, "completion_tokens": 160},
        ollama_durations_s={"cold_load": 1.9, "prefill": 0.48, "decode": 3.95},
    )


def _build_synthetic_campaign(
    *,
    env_profile: str,
    energy_method: str,
    energy_domain: str,
    baseline_w: float,
    scale: float,
    model_name: str = "qwen3:1.7b",
    correct_flags: tuple[bool, ...] = (True, True, True, False),
    stamp: str = "20261207_120000",
) -> dict:
    summary = _make_five_phase_summary(
        method=energy_method,
        domain=energy_domain,
        baseline_w=baseline_w,
        scale=scale,
    )
    bd = summary.as_dict()
    runs = []
    for idx, is_corr in enumerate(correct_flags, start=1):
        runs.append(
            {
                "environment_profile": env_profile,
                "target_id": f"local:{model_name}",
                "target_type": "local",
                "model_name": model_name,
                "baseline_protocol": "baseline-v2",
                "prompt_id": f"task_{idx:02d}",
                "replicate": 1,
                "status": "ok",
                "quality_verdict": "valid",
                "auto_correct": is_corr,
                "latency_s": 4.5 / scale if scale > 0 else 4.5,
                "prompt_tokens": 350,
                "completion_tokens": 160,
                "energy_method": energy_method,
                "energy_domain": energy_domain,
                "baseline_power_w": baseline_w,
                "baseline_pre_cv_pct": 1.1,
                "baseline_drift_pct": 0.5,
                "gross_energy_j": round(4.5 * baseline_w + 195.0 * scale, 6),
                "net_or_modelled_energy_j": round(195.0 * scale, 6),
                "uncertainty_j": 1.25,
                "cold_load_energy_j": bd["cold_load_energy_j"],
                "warm_up_energy_j": bd["warm_up_energy_j"],
                "prefill_energy_j": bd["prefill_energy_j"],
                "decode_energy_j": bd["decode_energy_j"],
                "teardown_energy_j": bd["teardown_energy_j"],
                "prefill_j_per_input_token": bd["prefill_j_per_input_token"],
                "decode_j_per_output_token": bd["decode_j_per_output_token"],
                "lifecycle_overhead_j": bd["lifecycle_overhead_j"],
                "marginal_inference_energy_j": bd["marginal_inference_energy_j"],
                "conservation_verified": bd["conservation_verified"],
                "conservation_residual_j": bd["conservation_residual_j"],
                "phase_breakdown": bd,
            }
        )
    return {
        "schema_version": "2.3",
        "metadata": {
            "campaign_stamp": stamp,
            "environment_profile": env_profile,
            "sensor_probe": {
                "method": energy_method,
                "domain": energy_domain,
            },
        },
        "phase_profiles": [
            {
                "environment_profile": env_profile,
                "model_name": model_name,
                "baseline_protocol": "baseline-v2",
                "probe_task_id": "task_01",
                "energy_method": energy_method,
                "energy_domain": energy_domain,
                "phase_breakdown": bd,
            }
        ],
        "runs": runs,
    }


class ThesisReportTests(unittest.TestCase):
    def test_infer_environment_profile_all_three_targets(self) -> None:
        self.assertEqual(
            infer_environment_profile({"environment_profile": "windows_cpu_emi"}),
            "windows_cpu_emi",
        )
        self.assertEqual(
            infer_environment_profile(
                {"host": {"system": "Windows"}, "sensor_probe": {"method": "windows_emi"}}
            ),
            "windows_cpu_emi",
        )
        self.assertEqual(
            infer_environment_profile(
                {"host": {"system": "Linux"}, "sensor_probe": {"method": "linux_rapl"}}
            ),
            "linux_live_cpu_rapl",
        )
        self.assertEqual(
            infer_environment_profile(
                {"host": {"system": "Linux"}, "sensor_probe": {"method": "nvml_windowed"}}
            ),
            "colab_gpu_nvml",
        )
        self.assertEqual(
            infer_environment_profile({}, [{"energy_method": "ecologits_modelled"}]),
            "cloud_api",
        )

    def test_lossless_five_phase_segment_extraction_and_csv(self) -> None:
        camp = _build_synthetic_campaign(
            env_profile="linux_live_cpu_rapl",
            energy_method="linux_rapl",
            energy_domain="cpu_package",
            baseline_w=20.0,
            scale=1.0,
            correct_flags=(True, False),
        )
        rows = extract_phase_segment_rows(camp)
        # 1 phase_profile * 5 segments + 2 runs * 5 segments = 15 segment rows
        self.assertEqual(len(rows), 15)

        profile_rows = [r for r in rows if r["source_type"] == "phase_profile"]
        self.assertEqual(
            [r["phase"] for r in profile_rows],
            ["cold_load", "warm_up", "prefill", "decode", "teardown"],
        )

        by_phase = {r["phase"]: r for r in profile_rows}
        self.assertAlmostEqual(by_phase["cold_load"]["incremental_energy_j"], 70.0, places=6)
        self.assertAlmostEqual(by_phase["warm_up"]["incremental_energy_j"], 25.0, places=6)
        self.assertAlmostEqual(by_phase["prefill"]["incremental_energy_j"], 35.0, places=6)
        self.assertAlmostEqual(by_phase["decode"]["incremental_energy_j"], 160.0, places=6)
        self.assertAlmostEqual(by_phase["teardown"]["incremental_energy_j"], 16.0, places=6)
        self.assertAlmostEqual(by_phase["prefill"]["joules_per_token"], 0.1, places=6)
        self.assertAlmostEqual(by_phase["decode"]["joules_per_token"], 1.0, places=6)
        self.assertTrue(by_phase["decode"]["conservation_verified"])
        self.assertLess(by_phase["decode"]["conservation_residual_j"], 1e-9)
        self.assertAlmostEqual(by_phase["decode"]["lifecycle_overhead_j"], 86.0, places=6)
        self.assertAlmostEqual(by_phase["decode"]["marginal_inference_energy_j"], 195.0, places=6)
        self.assertAlmostEqual(by_phase["decode"]["amortized_n1_j"], 281.0, places=6)
        self.assertAlmostEqual(by_phase["decode"]["amortized_n10_j"], 203.6, places=6)
        self.assertAlmostEqual(by_phase["decode"]["amortized_n100_j"], 195.86, places=6)

        csv_text = export_phase_segments_csv([camp])
        parsed = list(csv.DictReader(io.StringIO(csv_text)))
        self.assertEqual(tuple(parsed[0].keys()), PHASE_SEGMENT_CSV_COLUMNS)
        self.assertEqual(len(parsed), 15)
        self.assertEqual(parsed[0]["environment_profile"], "linux_live_cpu_rapl")
        self.assertAlmostEqual(float(parsed[0]["amortized_n1_j"]), 281.0, places=4)

    def test_multi_env_merge_cross_validation_pareto_and_renders(self) -> None:
        win_camp = _build_synthetic_campaign(
            env_profile="windows_cpu_emi",
            energy_method="windows_emi",
            energy_domain="cpu_package",
            baseline_w=21.0,
            scale=1.05,
            model_name="qwen3:1.7b",
            correct_flags=(True, True, True, False),
            stamp="20261207_100000",
        )
        linux_camp = _build_synthetic_campaign(
            env_profile="linux_live_cpu_rapl",
            energy_method="linux_rapl",
            energy_domain="cpu_package",
            baseline_w=20.0,
            scale=1.0,
            model_name="qwen3:1.7b",
            correct_flags=(True, True, True, False),
            stamp="20261207_110000",
        )
        colab_camp = _build_synthetic_campaign(
            env_profile="colab_gpu_nvml",
            energy_method="nvml_windowed",
            energy_domain="gpu_device",
            baseline_w=12.0,
            scale=0.35,
            model_name="qwen3:1.7b",
            correct_flags=(True, True, True, True),
            stamp="20261207_120000",
        )
        # Add an XSS/LaTeX-special-character model name in a second model to verify escaping
        special_camp = _build_synthetic_campaign(
            env_profile="colab_gpu_nvml",
            energy_method="nvml_windowed",
            energy_domain="gpu_device",
            baseline_w=12.0,
            scale=0.55,
            model_name="llama_3.2&<script>alert(1)</script>",
            correct_flags=(True, False, True, False),
            stamp="20261207_120500",
        )

        report = build_multi_env_thesis_report([win_camp, linux_camp, colab_camp, special_camp])
        self.assertEqual(report["total_runs"], 16)
        self.assertEqual(len(report["partitioned_summaries"]), 4)

        # Wilson CI 95% on 3/4 = 75%
        win_summary = next(
            s for s in report["partitioned_summaries"] if s["environment_profile"] == "windows_cpu_emi"
        )
        self.assertAlmostEqual(win_summary["accuracy_percent"], 75.0, places=3)
        self.assertIsNotNone(win_summary["wilson_ci_low_pct"])
        self.assertIsNotNone(win_summary["wilson_ci_high_pct"])
        self.assertLess(win_summary["wilson_ci_low_pct"], 75.0)
        self.assertGreater(win_summary["wilson_ci_high_pct"], 75.0)

        # Same-silicon EMI vs RAPL cross-validation
        cv = report["emi_vs_rapl_cross_validation"]
        self.assertEqual(len(cv), 1)
        pair = cv[0]
        self.assertEqual(pair["model_name"], "qwen3:1.7b")
        self.assertAlmostEqual(pair["emi_baseline_w"], 21.0, places=4)
        self.assertAlmostEqual(pair["rapl_baseline_w"], 20.0, places=4)
        self.assertAlmostEqual(pair["baseline_delta_pct"], 5.0, places=4)
        self.assertAlmostEqual(pair["net_delta_pct"], 5.0, places=4)

        # Strict Pareto partitioning: 3 distinct domains (EMI, RAPL, NVML) never mixed
        partitions = report["pareto_by_partition"]
        self.assertEqual(len(partitions), 3)
        env_set = {p["environment_profile"] for p in partitions}
        self.assertEqual(env_set, {"windows_cpu_emi", "linux_live_cpu_rapl", "colab_gpu_nvml"})
        colab_part = next(p for p in partitions if p["environment_profile"] == "colab_gpu_nvml")
        self.assertEqual(len(colab_part["candidates"]), 2)
        qwen_pt = next(pt for pt in colab_part["candidates"] if pt["model_name"] == "qwen3:1.7b")
        self.assertTrue(qwen_pt["is_pareto_optimal"])

        # Markdown, LaTeX, HTML rendering
        md = render_thesis_markdown(report)
        self.assertIn("Windows 11 — CPU (Windows EMI)", md)
        self.assertIn("Linux Live USB — CPU (Linux RAPL)", md)
        self.assertIn("Google Colab — GPU NVIDIA T4 (NVML)", md)
        self.assertIn("E_eff(N=100)", md)

        tex = render_thesis_latex(report)
        self.assertIn(r"\toprule", tex)
        self.assertIn(r"\midrule", tex)
        self.assertIn(r"\bottomrule", tex)
        self.assertIn(r"\label{tab:casualwatt_phase_breakdown}", tex)
        self.assertIn(r"llama\_3.2\&", tex)

        html = render_thesis_html(report)
        self.assertNotIn("<script>alert(1)</script>", html)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", html)

        # Bundle writer & CLI subcommand
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            w_path = tmp / "win.json"
            l_path = tmp / "linux.json"
            c_path = tmp / "colab.json"
            w_path.write_text(json.dumps(win_camp), encoding="utf-8")
            l_path.write_text(json.dumps(linux_camp), encoding="utf-8")
            c_path.write_text(json.dumps(colab_camp), encoding="utf-8")

            bundle = write_thesis_report_bundle(
                [win_camp, linux_camp, colab_camp], tmp / "bundle_out", stem="multi"
            )
            for key in ("report_json", "phases_csv", "markdown", "latex", "html"):
                self.assertTrue(bundle[key].exists(), f"Missing bundle artifact: {key}")

            cli_out = tmp / "cli_out"
            rc = cli_main(
                [
                    "thesis-report",
                    str(w_path),
                    str(l_path),
                    str(c_path),
                    "--output-dir",
                    str(cli_out),
                    "--stem",
                    "cli_thesis",
                ]
            )
            self.assertEqual(rc, 0)
            self.assertTrue((cli_out / "cli_thesis_phases.csv").exists())
            self.assertTrue((cli_out / "cli_thesis_tables.tex").exists())

    def test_benchmark_runner_lifecycle_and_save_outputs_lossless(self) -> None:
        bench = _load_benchmark_script_module()

        class _MockSource:
            available = True
            method = "linux_rapl"
            domain = "cpu_package"
            counter_id = "pkg-0"

            def __init__(self):
                self._t = 10.0
                self._j = 500.0
                self._p = 20.0

            def read(self) -> EnergyReading:
                self._t += 0.35
                self._j += self._p * 0.35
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

        mock_source = _MockSource()

        class _MockOllama:
            def __init__(self):
                self.unloaded: list[str] = []

            def unload_model(self, model: str) -> None:
                self.unloaded.append(model)
                mock_source._p = 22.0

            def run(
                self,
                *,
                model: str,
                prompt: str,
                temperature: float,
                num_predict: int,
                think=None,
                stream: bool = False,
                on_first_token=None,
            ) -> dict:
                mock_source._p = 55.0
                mock_source.read()
                if stream and on_first_token is not None:
                    mock_source._p = 75.0
                    on_first_token()
                    mock_source._p = 62.0
                    mock_source.read()
                return {
                    "response": "42",
                    "prompt_tokens": 24,
                    "completion_tokens": 12,
                    "load_duration_s": 0.35,
                    "prompt_eval_duration_s": 0.35,
                    "eval_duration_s": 0.70,
                }

        args = argparse.Namespace(
            teardown_tail=0.0,
            temperature=0.0,
            num_predict=64,
            no_think=True,
            baseline_blocks=2,
            baseline_min_duration=0.1,
            baseline_post_cooldown=0.0,
            baseline_max_cv=25.0,
            baseline_max_drift=25.0,
        )
        probe_task = bench.select_benchmark_tasks("quick")[0]
        mock_ollama = _MockOllama()
        profile = bench._measure_model_lifecycle_phases(
            model_name="qwen3:1.7b",
            probe_task=probe_task,
            ollama=mock_ollama,
            args=args,
            env_profile="linux_live_cpu_rapl",
            baseline_protocol="no-baseline",
            source_factory=lambda: mock_source,
        )
        self.assertIsNotNone(profile)
        assert profile is not None
        self.assertGreaterEqual(len(mock_ollama.unloaded), 2)
        bd = profile["phase_breakdown"]
        self.assertTrue(bd["conservation_verified"])
        self.assertEqual(
            [s["phase"] for s in bd["segments"]],
            ["cold_load", "warm_up", "prefill", "decode", "teardown"],
        )

        # Verify _save_outputs writes JSON, runs CSV (with locked 6-column network tail), and phases CSV
        run_rec = {
            "environment_profile": "linux_live_cpu_rapl",
            "target_id": "local:qwen3:1.7b",
            "target_type": "local",
            "model_name": "qwen3:1.7b",
            "baseline_protocol": "no-baseline",
            "prompt_id": probe_task.id,
            "task_class": probe_task.task_class,
            "prompt_category": probe_task.category,
            "replicate": 1,
            "status": "ok",
            "quality_verdict": "valid",
            "auto_correct": True,
            "latency_s": 1.05,
            "prompt_tokens": 24,
            "completion_tokens": 12,
            "energy_method": "linux_rapl",
            "energy_domain": "cpu_package",
            "gross_energy_j": bd["total_gross_energy_j"],
            "net_or_modelled_energy_j": bd["total_gross_energy_j"],
            "cold_load_energy_j": bd["cold_load_energy_j"],
            "warm_up_energy_j": bd["warm_up_energy_j"],
            "prefill_energy_j": bd["prefill_energy_j"],
            "decode_energy_j": bd["decode_energy_j"],
            "teardown_energy_j": bd["teardown_energy_j"],
            "prefill_j_per_input_token": bd["prefill_j_per_input_token"],
            "decode_j_per_output_token": bd["decode_j_per_output_token"],
            "lifecycle_overhead_j": bd["lifecycle_overhead_j"],
            "marginal_inference_energy_j": bd["marginal_inference_energy_j"],
            "conservation_verified": bd["conservation_verified"],
            "conservation_residual_j": bd["conservation_residual_j"],
            "phase_breakdown": bd,
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            out_dir = Path(tmpdir)
            json_path, csv_path, summary_csv_path, _comp_csv_path, phases_csv_path = bench._save_outputs(
                output_dir=out_dir,
                stamp="20261207_test",
                metadata={"environment_profile": "linux_live_cpu_rapl", "campaign_stamp": "20261207_test"},
                records=[run_rec],
                phase_profiles=[profile],
            )
            self.assertTrue(json_path.exists())
            self.assertTrue(csv_path.exists())
            self.assertTrue(summary_csv_path.exists())
            self.assertTrue(phases_csv_path.exists())

            saved_json = json.loads(json_path.read_text(encoding="utf-8"))
            self.assertEqual(saved_json["schema_version"], "casualwatt.thesis-benchmark/2.3")
            self.assertEqual(len(saved_json["phase_profiles"]), 1)
            self.assertIn("phase_breakdown", saved_json["runs"][0])

            with csv_path.open("r", encoding="utf-8") as fh:
                reader = csv.DictReader(fh)
                fieldnames = list(reader.fieldnames or [])
                self.assertIn("cold_load_energy_j", fieldnames)
                self.assertIn("lifecycle_overhead_j", fieldnames)
                self.assertIn("conservation_residual_j", fieldnames)

            with phases_csv_path.open("r", encoding="utf-8") as fh:
                phase_rows = list(csv.DictReader(fh))
                self.assertEqual(len(phase_rows), 10)  # 5 profile segments + 5 run segments

    def test_historical_uncalibrated_sensor_compatibility_counts_healthy_runs_as_valid(self) -> None:
        camp = _build_synthetic_campaign(
            env_profile="windows_cpu_emi",
            energy_method="windows-emi",
            energy_domain="cpu_package",
            baseline_w=18.0,
            scale=1.0,
            correct_flags=(True, True, True),
        )
        # Simulate older campaign JSON where healthy run was marked INCONCLUSIVE due to missing GUM k=1
        camp["runs"][0]["quality_verdict"] = "uncertain"
        camp["runs"][0]["quality_raw_status"] = "INCONCLUSIVE"
        camp["runs"][0]["baseline_pre_cv_pct"] = 4.2
        camp["runs"][0]["baseline_drift_pct"] = 6.5
        camp["runs"][0]["energy_notes"] = "incremental_uncertainty_unavailable_or_partial"

        # Second run genuinely exceeded drift (>15%) -> must remain non-valid
        camp["runs"][1]["quality_verdict"] = "uncertain"
        camp["runs"][1]["quality_raw_status"] = "INCONCLUSIVE"
        camp["runs"][1]["baseline_pre_cv_pct"] = 3.0
        camp["runs"][1]["baseline_drift_pct"] = 18.0
        camp["runs"][1]["energy_notes"] = ""

        # Third run had a real reliability fault -> must remain non-valid
        camp["runs"][2]["quality_verdict"] = "uncertain"
        camp["runs"][2]["quality_raw_status"] = "INCONCLUSIVE"
        camp["runs"][2]["baseline_pre_cv_pct"] = 2.0
        camp["runs"][2]["baseline_drift_pct"] = 2.0
        camp["runs"][2]["energy_notes"] = "phase_duration_below_sensor_reliability_window (20ms < 150ms)"

        report = build_multi_env_thesis_report([camp])
        summary = report["partitioned_summaries"][0]
        self.assertEqual(summary["valid_verdict_runs"], 1)
        self.assertAlmostEqual(summary["valid_rate_pct"], 100.0 / 3.0, places=3)

    def test_historical_phase_segment_compatibility_resolves_reliable_decode_valid(self) -> None:
        camp = {
            "schema_version": "casualwatt.thesis-benchmark/2.3",
            "metadata": {
                "environment_profile": "colab_gpu_nvml",
                "sensor_probe": {"primary_method": "nvml-energy", "primary_domain": "gpu_board"},
            },
            "runs": [
                {
                    "environment_profile": "colab_gpu_nvml",
                    "target_id": "local:llama3.1:8b",
                    "target_type": "local_ollama",
                    "model_name": "llama3.1:8b",
                    "baseline_protocol": "baseline-v2",
                    "prompt_id": "maef_cr_003",
                    "replicate": 1,
                    "status": "ok",
                    "quality_verdict": "uncertain",
                    "quality_raw_status": "INCONCLUSIVE",
                    "baseline_stability": "stable",
                    "baseline_pre_cv_pct": 1.2,
                    "baseline_drift_pct": 0.6,
                    "auto_correct": True,
                    "latency_s": 4.9,
                    "completion_tokens": 190,
                    "energy_method": "nvml-energy",
                    "energy_domain": "gpu_board",
                    "gross_energy_j": 337.4,
                    "net_or_modelled_energy_j": 203.8,
                    "prefill_energy_j": None,
                    "decode_energy_j": None,
                    "phase_breakdown": {
                        "conservation_verified": True,
                        "segments": [
                            {
                                "phase": "prefill",
                                "provenance": "measured_counter_checkpoint",
                                "duration_s": 0.04,
                                "min_reliable_duration_s": 1.0,
                                "gross_energy_j": 3.2,
                                "incremental_energy_j": 2.1,
                                "quality": {
                                    "verdict": "uncertain",
                                    "raw_status": "INCONCLUSIVE",
                                    "cv_percent": 1.2,
                                    "drift_percent": 0.6,
                                    "reasons": ["phase_duration_below_sensor_reliability_window (40ms < 1000ms)"],
                                },
                            },
                            {
                                "phase": "decode",
                                "provenance": "measured_counter_checkpoint",
                                "duration_s": 4.86,
                                "min_reliable_duration_s": 1.0,
                                "gross_energy_j": 334.2,
                                "incremental_energy_j": 201.7,
                                "quality": {
                                    "verdict": "uncertain",
                                    "raw_status": "INCONCLUSIVE",
                                    "cv_percent": 1.2,
                                    "drift_percent": 0.6,
                                    "reasons": ["incremental_uncertainty_unavailable_or_partial"],
                                },
                            },
                        ],
                    },
                }
            ],
        }
        seg_rows = extract_phase_segment_rows(camp)
        self.assertEqual(seg_rows[0]["quality_raw_status"], "INCONCLUSIVE")
        self.assertEqual(seg_rows[1]["quality_raw_status"], "VALID")

        report = build_multi_env_thesis_report([camp])
        summary = report["partitioned_summaries"][0]
        self.assertIsNone(summary["prefill_energy_mean_j"])
        self.assertAlmostEqual(summary["decode_energy_mean_j"], 201.7, places=3)

    def test_phase2_lifecycle_payload_adapter_both_os(self) -> None:
        win_p2 = Path("public/assets/aistudio/phase2_lifecycle_20261208_100644_8750e709.json")
        lin_p2 = Path("public/assets/aistudio/phase2_linux_rapl_20261208_021756_44873dc3.json")
        if not (win_p2.exists() and lin_p2.exists()):
            self.skipTest("Phase 2 archive fixtures not present")
        win_data = json.loads(win_p2.read_text(encoding="utf-8"))
        lin_data = json.loads(lin_p2.read_text(encoding="utf-8"))
        report = build_multi_env_thesis_report([win_data, lin_data])
        self.assertEqual(report["total_runs"], 16)
        self.assertEqual(len(report["phase_profiles"]), 8)
        self.assertEqual(report["total_phase_segments"], 80)
        self.assertEqual(
            len(extract_phase_segment_rows(win_data)) + len(extract_phase_segment_rows(lin_data)),
            80,
        )
        envs = {e["environment_profile"] for e in report["environments"]}
        self.assertEqual(envs, {"windows_cpu_emi", "linux_live_cpu_rapl"})

    def test_dual_ecpc_homogeneous_no_net_gross_mixing(self) -> None:
        # 5 verifiable runs (4 with net = 80% coverage, 1 drifted with gross-only 900 J)
        # Ensures thesis_report NEVER mixes the 900 J gross fallback into net ECPC!
        runs = []
        for idx in range(5):
            is_drifted = idx == 0
            is_correct = idx < 3  # 3 correct total, 2 correct inside net subset
            runs.append(
                {
                    "environment_profile": "windows_cpu_emi",
                    "target_id": "local:qwen3",
                    "target_type": "local_ollama",
                    "model_name": "qwen3",
                    "baseline_protocol": "baseline-v2",
                    "prompt_id": f"maef_cr_00{idx + 1}",
                    "replicate": 1,
                    "status": "ok",
                    "quality_verdict": "uncertain" if is_drifted else "valid",
                    "quality_raw_status": "NOISY_DRIFT" if is_drifted else "VALID",
                    "baseline_stability": "drifted" if is_drifted else "stable",
                    "auto_correct": is_correct,
                    "latency_s": 4.0,
                    "completion_tokens": 100,
                    "energy_method": "windows-emi",
                    "energy_domain": "cpu_package",
                    "gross_energy_j": 900.0 if is_drifted else 100.0,
                    "net_or_modelled_energy_j": None if is_drifted else 80.0,
                }
            )
        camp = {
            "schema_version": "casualwatt.thesis-benchmark/2.3",
            "metadata": {
                "environment_profile": "windows_cpu_emi",
                "sensor_probe": {"primary_method": "windows-emi", "primary_domain": "cpu_package"},
            },
            "runs": runs,
        }
        report = build_multi_env_thesis_report([camp])
        s = report["partitioned_summaries"][0]
        self.assertIsNone(s["ecpc_net_strict_j"])
        self.assertEqual(s["ecpc_net_availability_status"], "QUALIFIED_PARTIAL")
        self.assertAlmostEqual(s["ecpc_net_coverage_ratio"], 0.8, places=4)
        # Homogeneous net subset: 4 * 80 J / 2 correct in subset = 160.0 J (never contaminated by 900 J gross)
        self.assertAlmostEqual(s["ecpc_net_available_j"], 160.0, places=3)
        self.assertAlmostEqual(s["ecpc_verifiable_j"], 160.0, places=3)
        # Gross ECPC over all 5 runs: (900 + 4*100) / 3 = 433.333 J
        self.assertAlmostEqual(s["ecpc_gross_j"], 1300.0 / 3.0, places=3)
        # Separate correct-only means
        self.assertAlmostEqual(s["mean_energy_correct_only_net_j"], 80.0, places=3)
        self.assertAlmostEqual(s["mean_energy_correct_only_gross_j"], (900.0 + 200.0) / 3.0, places=3)


if __name__ == "__main__":
    unittest.main()
