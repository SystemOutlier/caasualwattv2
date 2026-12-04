"""Comprehensive unit tests for independent clean-room scientific methods."""
from __future__ import annotations

import math
import unittest

from casualwatt.domain import EnergyKind, sum_non_overlapping_energies
from casualwatt.estimators import (
    BenchmarkScenarioRun,
    CalibrationPoint,
    ConcurrencySample,
    InferencePhaseWindow,
    LatencyMetricKind,
    LicenseAuditStatus,
    MlEnergyConfigPoint,
    ParameterProvenance,
    PowerTraceSample,
    RequestTokenRecord,
    SpatialEnergyBreakdown,
    SweetSpotEstimator,
    SweetSpotFlopsOnlyParams,
    SweetSpotParams,
    TelemetryLevel,
    TokenEmissionEvent,
    TransformerArchSpec,
    align_phase_power_trace,
    build_time_energy_pareto_frontier,
    compute_complexity_breakdown,
    compute_device_power_imbalance,
    compute_steady_state_llm_accounting,
    decode_flops,
    decode_memory_ops,
    detect_steady_state_window,
    estimate_batch_diffusion_request_energy_j,
    fit_sweetspot_model,
    get_scientific_method_record,
    integrate_trapezoidal_power_energy_j,
    prefill_flops,
    prefill_memory_ops,
    recommend_energy_optimal_config,
    summarize_sensitivity_sweep,
    sweetspot_complete_e_tok_j,
    sweetspot_complete_e_tot_j,
    sweetspot_complete_tok_per_j,
    sweetspot_flops_only_e_tok_j,
    sweetspot_optimal_output_tokens,
)


class ProvenanceAndLicenseAuditTests(unittest.TestCase):
    def test_scientific_method_registry_and_tokenpowerbench_restriction(self) -> None:
        sweetspot = get_scientific_method_record("sweetspot_2026")
        ml_energy = get_scientific_method_record("ml_energy_2025")
        tpb = get_scientific_method_record("tokenpowerbench_2025")

        self.assertEqual(sweetspot.paper_license, LicenseAuditStatus.CC_BY_4_0)
        self.assertEqual(
            ml_energy.code_repo_license,
            LicenseAuditStatus.APACHE_2_0_WITH_PATENT_GRANT,
        )
        # Verified via GitHub API: chenxuniu/TokenPowerBench has license=None
        self.assertEqual(
            tpb.code_repo_license,
            LicenseAuditStatus.UNLICENSED_DO_NOT_COPY_OR_REDISTRIBUTE,
        )
        self.assertIn("zero", tpb.implementation_cleanliness)
        with self.assertRaises(KeyError):
            get_scientific_method_record("nonexistent_method")


class SweetSpotMethodTests(unittest.TestCase):
    def test_transformer_complexity_equations(self) -> None:
        spec = TransformerArchSpec(n_layers=32, d_model=4096, n_heads=32, n_kv_heads=8)
        f_pre = prefill_flops(spec, 128)
        f_dec = decode_flops(spec, 128, 64)
        m_pre = prefill_memory_ops(spec, 128)
        m_dec = decode_memory_ops(spec, 128, 64)
        bd = compute_complexity_breakdown(spec, 128, 64)

        self.assertAlmostEqual(bd.total_flops, f_pre + f_dec)
        self.assertAlmostEqual(bd.total_memory_ops, m_pre + m_dec)
        self.assertEqual(prefill_flops(spec, 0), 0.0)
        self.assertEqual(decode_flops(spec, 128, 0), 0.0)

    def test_trapezoidal_power_integration(self) -> None:
        # [0,1] at 200W -> 200J; [1,2] 200->400W -> 300J; [2,3] at 400W -> 400J => 900J
        samples = [(2.0, 400.0), (0.0, 200.0), (1.0, 200.0), (3.0, 400.0)]
        self.assertAlmostEqual(integrate_trapezoidal_power_energy_j(samples), 900.0)

    def test_eq5_and_eq6_analytical_minimum_verification(self) -> None:
        # Synthetic positive parameters guaranteeing interior U-shaped minimum for E_tok
        params = SweetSpotParams(
            theta0=0.04,
            theta1=2.0e-6,
            theta2=1.5e-4,
            theta3=3.0e-3,
            theta4=5.0e-5,
            theta5=12.0,
        )
        n_in = 512
        n_star = sweetspot_optimal_output_tokens(params, n_in)
        self.assertIsNotNone(n_star)
        assert n_star is not None

        # Verify Eq. (6) truly minimizes Eq. (5) E_tok(n_in, n_out) via local neighbors
        n_floor = max(1, int(math.floor(n_star)))
        n_ceil = int(math.ceil(n_star))
        e_min_grid = min(
            sweetspot_complete_e_tok_j(params, n_in, n_floor),
            sweetspot_complete_e_tok_j(params, n_in, n_ceil),
        )
        self.assertLess(
            e_min_grid, sweetspot_complete_e_tok_j(params, n_in, max(1, n_floor - 50))
        )
        self.assertLess(e_min_grid, sweetspot_complete_e_tok_j(params, n_in, n_ceil + 50))

        # Monotonic regime (theta4 <= 0) must fail-closed to None
        mono_params = SweetSpotParams(0.05, 1e-6, 1e-4, 1e-3, -1e-6, 5.0)
        self.assertIsNone(sweetspot_optimal_output_tokens(mono_params, 256))

        flops_only = SweetSpotFlopsOnlyParams(0.04, 2e-6, 1.5e-4, 3e-3, 5e-5)
        self.assertGreater(sweetspot_flops_only_e_tok_j(flops_only, 512, 128), 0.0)
        self.assertIsNotNone(sweetspot_complete_tok_per_j(params, 512, 128))

    def test_pure_python_least_squares_recovery_and_extrapolation_warning(self) -> None:
        true_params = SweetSpotParams(
            theta0=0.032,
            theta1=1.8e-6,
            theta2=9.5e-5,
            theta3=4.2e-3,
            theta4=3.1e-5,
            theta5=8.5,
        )
        grid_in = (64, 256, 512, 1024)
        grid_out = (32, 128, 256, 512)
        points = [
            CalibrationPoint(
                n_in=ni,
                n_out=no,
                observed_total_energy_j=sweetspot_complete_e_tot_j(true_params, ni, no),
            )
            for ni in grid_in
            for no in grid_out
        ]
        prov = ParameterProvenance(
            parameter_set_id="synthetic-unit-test",
            source_type="user_calibrated",
            calibration_scope="n_in=[64,1024], n_out=[32,512]",
            hardware_context="synthetic-gpu",
            runtime_context="synthetic-engine",
        )
        fitted = fit_sweetspot_model(points, objective="relative_e_tok", provenance=prov)
        self.assertLess(fitted.mape_percent, 1e-8)
        self.assertAlmostEqual(fitted.params.theta0, true_params.theta0, places=9)
        self.assertAlmostEqual(fitted.params.theta4, true_params.theta4, places=9)
        self.assertAlmostEqual(fitted.params.theta5, true_params.theta5, places=9)

        # Eq. (4) helper sanity + estimator integration
        est = SweetSpotEstimator(fitted, pue=1.15)
        in_dom = est.estimate(n_in=256, n_out=128)
        self.assertIsNotNone(in_dom)
        assert in_dom is not None
        self.assertEqual(in_dom.kind, EnergyKind.MODELLED)
        self.assertEqual(in_dom.domain, "cloud_server")
        self.assertFalse(in_dom.qualified_for_gum)
        self.assertIn("in_calibration_domain=True", in_dom.notes)

        out_dom = est.estimate(n_in=4096, n_out=128)
        self.assertIsNotNone(out_dom)
        assert out_dom is not None
        self.assertIn("WARNING:EXTRAPOLATION_OUTSIDE_CALIBRATION_DOMAIN", out_dom.notes)
        self.assertIsNone(est.estimate(n_in=256, n_out=0))

        # Flops-only formula check
        flops_only = SweetSpotFlopsOnlyParams(0.032, 1.8e-6, 9.5e-5, 4.2e-3, 3.1e-5)
        self.assertGreater(sweetspot_flops_only_e_tok_j(flops_only, 256, 128), 0.0)


class TokenPowerBenchMethodTests(unittest.TestCase):
    def test_phase_aligned_boundary_interpolation_conserves_energy(self) -> None:
        # Power ramps 100 W -> 300 W over [0, 2]s, constant 200 W over [2, 5]s.
        trace = [
            PowerTraceSample(0.0, 100.0),
            PowerTraceSample(2.0, 300.0),
            PowerTraceSample(5.0, 200.0),
        ]
        # Window cuts strictly inside segments: prefill [0.5, 1.5], decode [1.5, 4.0]
        # At t=0.5 -> P=150 W; t=1.5 -> P=250 W => prefill E = 0.5*(150+250)*1.0 = 200 J
        # Over [1.5, 2.0] -> P goes 250->300 W => E1 = 0.5*(250+300)*0.5 = 137.5 J
        # At t=4.0 -> P = 300 + (2/3)*(200-300) = 233.333333... W
        # Over [2.0, 4.0] -> E2 = 0.5*(300 + 233.333333...)*2.0 = 533.333333... J
        window = InferencePhaseWindow(
            prefill_start_s=0.5,
            first_token_s=1.5,
            decode_end_s=4.0,
            prompt_tokens=100,
            output_tokens=50,
        )
        rep = align_phase_power_trace(trace, window)
        self.assertIsNotNone(rep)
        assert rep is not None
        self.assertAlmostEqual(rep.prefill_energy_j, 200.0, places=6)
        self.assertAlmostEqual(rep.decode_energy_j, 137.5 + 533.3333333333, places=6)
        self.assertAlmostEqual(
            rep.total_energy_j, rep.prefill_energy_j + rep.decode_energy_j, places=9
        )
        self.assertAlmostEqual(rep.energy_per_output_token_j, rep.total_energy_j / 50.0, places=9)
        self.assertAlmostEqual(rep.edp_j_s, rep.total_energy_j * 3.5, places=6)

        qty = rep.to_energy_quantity()
        self.assertEqual(qty.kind, EnergyKind.DERIVED)
        self.assertEqual(qty.domain, "accelerator_gpu")

        # Out-of-coverage trace must fail closed (None)
        uncovered = InferencePhaseWindow(0.0, 2.0, 6.0, prompt_tokens=10, output_tokens=5)
        self.assertIsNone(align_phase_power_trace(trace, uncovered))

    def test_spatial_breakdown_non_overlapping_quantities(self) -> None:
        spatial = SpatialEnergyBreakdown(
            gpu_j=600.0, cpu_j=120.0, dram_j=80.0, node_wall_j=900.0
        )
        self.assertEqual(spatial.level, TelemetryLevel.LEVEL2_NODE)
        self.assertAlmostEqual(spatial.others_j or 0.0, 100.0)
        shares = spatial.component_shares()
        self.assertAlmostEqual(sum(shares.values()), 1.0, places=9)

        measured_only = spatial.to_measured_components()
        self.assertAlmostEqual(
            sum_non_overlapping_energies(measured_only).joules, 800.0, places=6
        )

        derived_full = spatial.to_derived_full_partition()
        total_summed = sum_non_overlapping_energies(derived_full)
        self.assertAlmostEqual(total_summed.joules, 900.0, places=6)

        with self.assertRaises(ValueError):
            SpatialEnergyBreakdown(gpu_j=600.0, cpu_j=400.0, node_wall_j=900.0)

    def test_multi_gpu_power_imbalance_and_sensitivity_sweep(self) -> None:
        imb = compute_device_power_imbalance({"gpu:0": 600.0, "gpu:1": 300.0})
        self.assertAlmostEqual(imb.max_to_min_ratio or 0.0, 2.0)
        self.assertAlmostEqual(imb.imbalance_percent or 0.0, 50.0)
        self.assertAlmostEqual(imb.jain_fairness_index, 0.9)

        runs = [
            BenchmarkScenarioRun(
                run_id="dense-fp16",
                model_name="llama-70b",
                architecture_class="dense",
                engine="vllm",
                batch_size=128,
                context_length=2048,
                tp=8,
                pp=1,
                quantization="fp16",
                energy_per_output_token_j=4.2,
                throughput_tok_s=48.0,
                energy_domain="accelerator_gpu",
            ),
            BenchmarkScenarioRun(
                run_id="moe-fp8",
                model_name="mixtral-8x7b",
                architecture_class="moe",
                engine="vllm",
                batch_size=128,
                context_length=2048,
                tp=4,
                pp=1,
                quantization="fp8",
                energy_per_output_token_j=1.4,
                throughput_tok_s=95.0,
                energy_domain="accelerator_gpu",
            ),
        ]
        summary = summarize_sensitivity_sweep(runs)
        self.assertEqual(summary["best_run_id"], "moe-fp8")
        self.assertAlmostEqual(float(summary["max_to_min_e_tok_ratio"]), 3.0)


class MlEnergyMethodTests(unittest.TestCase):
    def test_batch_diffusion_eq1(self) -> None:
        self.assertAlmostEqual(estimate_batch_diffusion_request_energy_j(400.0, 8), 50.0)

    def test_steady_state_window_detection_and_eq2_attribution(self) -> None:
        # Ramp up (0-2s), saturated plateau at max_batch=4 over [2.0, 6.0], ramp down (6-8s)
        concurrency = [
            ConcurrencySample(0.0, 1),
            ConcurrencySample(1.0, 3),
            ConcurrencySample(2.0, 4),
            ConcurrencySample(4.0, 4),
            ConcurrencySample(6.0, 4),
            ConcurrencySample(7.0, 2),
            ConcurrencySample(8.0, 0),
        ]
        win = detect_steady_state_window(concurrency, configured_max_batch_size=4)
        self.assertIsNotNone(win)
        assert win is not None
        self.assertAlmostEqual(win.start_s, 2.0)
        self.assertAlmostEqual(win.end_s, 6.0)

        # Fail-closed when queue never saturates
        self.assertIsNone(detect_steady_state_window(concurrency, configured_max_batch_size=8))

        # Power constant 500 W -> steady energy over [2.0, 6.0] = 2000 J
        power = [(0.0, 200.0), (2.0, 500.0), (6.0, 500.0), (8.0, 150.0)]
        # Events: 200 tokens outside steady window (ignored) + 400 tokens inside [2.0, 6.0]
        events = [
            TokenEmissionEvent(1.0, "r1", tokens_emitted=200),
            TokenEmissionEvent(3.0, "r1", tokens_emitted=150),
            TokenEmissionEvent(5.0, "r2", tokens_emitted=250),
            TokenEmissionEvent(7.0, "r2", tokens_emitted=100),
        ]
        requests = [
            RequestTokenRecord("r1", output_tokens=100),
            RequestTokenRecord("r2", output_tokens=300),
        ]
        res = compute_steady_state_llm_accounting(
            power,
            win,
            events,
            requests,
            electricity_price_per_kwh=0.18,
            carbon_intensity_g_per_kwh=360.0,
        )
        self.assertIsNotNone(res)
        assert res is not None
        self.assertAlmostEqual(res.energy_steady_j, 2000.0)
        self.assertEqual(res.tokens_steady, 400)
        # 2000 J / 400 tok = 5 J/tok; mean out tokens = 200 -> 1000 J/req
        self.assertAlmostEqual(res.energy_per_output_token_steady_j, 5.0)
        self.assertAlmostEqual(res.mean_request_energy_j, 1000.0)
        self.assertAlmostEqual(res.per_request_energy_j["r1"], 500.0)
        self.assertAlmostEqual(res.per_request_energy_j["r2"], 1500.0)
        self.assertAlmostEqual(res.avg_steady_power_w, 500.0)
        self.assertAlmostEqual(res.token_throughput_tok_s, 100.0)
        self.assertAlmostEqual(res.token_throughput_per_watt or 0.0, 0.2)

        qty = res.to_mean_request_energy_quantity()
        self.assertEqual(qty.kind, EnergyKind.ATTRIBUTED)

    def test_application_aware_pareto_streaming_vs_batch_sla(self) -> None:
        chat_points = [
            MlEnergyConfigPoint(
                config_id="bs8",
                model_id="llama-8b",
                task_type="streaming_chat",
                energy_domain="accelerator_gpu",
                energy_per_request_j=120.0,
                completion_time_s=2.0,
                tpot_s=0.025,
                max_batch_size=8,
            ),
            MlEnergyConfigPoint(
                config_id="bs32",
                model_id="llama-8b",
                task_type="streaming_chat",
                energy_domain="accelerator_gpu",
                energy_per_request_j=60.0,
                completion_time_s=3.8,
                tpot_s=0.045,
                max_batch_size=32,
            ),
            MlEnergyConfigPoint(
                config_id="bs128",
                model_id="llama-8b",
                task_type="streaming_chat",
                energy_domain="accelerator_gpu",
                energy_per_request_j=40.0,
                completion_time_s=7.5,
                tpot_s=0.095,
                max_batch_size=128,
            ),
            # Dominated point: slower AND higher energy than bs32
            MlEnergyConfigPoint(
                config_id="bs32-bad",
                model_id="llama-8b",
                task_type="streaming_chat",
                energy_domain="accelerator_gpu",
                energy_per_request_j=80.0,
                completion_time_s=4.5,
                tpot_s=0.055,
                max_batch_size=32,
            ),
        ]
        # Under reading-speed TPOT SLA <= 0.05 s/tok, bs32 saves 50% vs bs8 while meeting SLA
        rec = recommend_energy_optimal_config(chat_points, target_latency_s=0.05)
        self.assertEqual(rec.sla_metric, LatencyMetricKind.TPOT_STREAMING_S)
        assert rec.recommended is not None
        self.assertEqual(rec.recommended.config_id, "bs32")
        self.assertEqual(
            [p.config_id for p in rec.pareto_frontier], ["bs8", "bs32", "bs128"]
        )

        # Tight SLA that no configuration meets returns None (fail-closed)
        impossible = recommend_energy_optimal_config(chat_points, target_latency_s=0.01)
        self.assertIsNone(impossible.recommended)

        # Mixed energy_domain must raise ValueError
        mixed = chat_points[:2] + [
            MlEnergyConfigPoint(
                config_id="node",
                model_id="llama-8b",
                task_type="streaming_chat",
                energy_domain="node_wall",
                energy_per_request_j=70.0,
                completion_time_s=3.0,
                tpot_s=0.03,
            )
        ]
        with self.assertRaises(ValueError):
            build_time_energy_pareto_frontier(mixed)


if __name__ == "__main__":
    unittest.main()
