"""Tests for SubprocessWorkloadAdapter, OllamaBackend, estimators, stats P4.12, and Pareto."""
from __future__ import annotations

import sys
import unittest

from casualwatt.domain import (
    EnergyKind,
    EnergyQuantity,
    MeasurementResult,
    MeasurementStatus,
)
from casualwatt.estimators import (
    DEFAULT_NETWORK_PROFILE_ID,
    NETWORK_CSV_TAIL_COLUMNS,
    VERIFIED_NETWORK_PROFILES,
    AnalyticalCloudEstimator,
    AnalyticalParams,
    CarbonIntensityResolver,
    EcoloCloudEstimator,
    NetworkEnergyEstimator,
    NetworkParams,
    NetworkPowerModelParams,
    energy_delay_product_j_s,
    energy_delay_squared_product_j_s2,
    energy_per_correct_answer_j,
    energy_per_output_token_j,
    energy_per_total_token_j,
    get_network_profile,
    kwh_per_million_tokens,
    tokens_per_joule,
)
from casualwatt.evaluation import (
    INSURANCE_CORE_BIF,
    EvaluationOutcome,
    EvaluationRecord,
    MetrologicalValidationSample,
    PairedTaskObservation,
    ParetoCandidate,
    RobustAnswerScorer,
    compare_paired_candidates,
    compute_canonical_insurance_queries,
    evaluate_bayesian_prediction,
    evaluate_metrological_validation,
    mean_ci_t,
    pareto_frontier,
    partitioned_pareto_frontiers,
    summarize_evaluations,
    wilson_ci_proportion,
)
from casualwatt.workloads import OllamaBackend, SubprocessWorkloadAdapter


class WorkloadsAndEvaluationTests(unittest.TestCase):
    def test_subprocess_workload_adapter_black_box_execution(self) -> None:
        adapter = SubprocessWorkloadAdapter(
            [sys.executable, "-c", "print('external-target-ok')"]
        )
        adapter.prepare()
        pid = adapter.start()
        self.assertGreater(pid, 0)
        out = adapter.complete()
        adapter.cleanup()
        self.assertEqual(out.returncode, 0)
        self.assertIn("external-target-ok", out.stdout)

    def test_ollama_backend_injectable_poster(self) -> None:
        class _FakeResp:
            def raise_for_status(self) -> None:
                pass

            def json(self) -> dict:
                return {
                    "response": "42",
                    "prompt_eval_count": 10,
                    "eval_count": 2,
                    "load_duration": 100_000_000,
                    "prompt_eval_duration": 200_000_000,
                    "eval_duration": 300_000_000,
                }

        backend = OllamaBackend(poster=lambda _url, json, timeout: _FakeResp())
        res = backend.run(model="llama3:8b", prompt="answer", temperature=0.0, num_predict=16)
        self.assertEqual(res["text"], "42")
        self.assertEqual(res["prompt_tokens"], 10)
        self.assertEqual(res["completion_tokens"], 2)
        self.assertAlmostEqual(float(res["ttft_s"]), 0.3, places=6)

    def test_estimators_and_derivations(self) -> None:
        self.assertAlmostEqual(energy_per_total_token_j(100.0, 50) or 0.0, 2.0)
        self.assertAlmostEqual(energy_per_output_token_j(100.0, 25) or 0.0, 4.0)
        self.assertAlmostEqual(tokens_per_joule(100.0, 50) or 0.0, 0.5)
        self.assertIsNotNone(kwh_per_million_tokens(100.0, 50))
        self.assertIsNone(energy_per_correct_answer_j(100.0, 0))
        self.assertAlmostEqual(energy_delay_product_j_s(50.0, 2.5) or 0.0, 125.0)
        self.assertAlmostEqual(energy_delay_squared_product_j_s2(50.0, 2.5) or 0.0, 312.5)
        self.assertIsNone(energy_delay_product_j_s(50.0, 0.0))
        self.assertIsNone(energy_delay_squared_product_j_s2(None, 2.0))

        cloud = AnalyticalCloudEstimator().estimate(
            AnalyticalParams(500.0, 200.0, 0.5, 2.0, pue=1.2)
        )
        self.assertEqual(cloud.kind, EnergyKind.MODELLED)
        self.assertEqual(cloud.domain, "cloud_server")
        self.assertAlmostEqual(cloud.joules, 1.2 * (250.0 + 400.0))

        eco = EcoloCloudEstimator(backend=lambda *a: {"energy_j": 12.5, "notes": ["mock"]}).estimate(
            model_name="llama", prompt_tokens=10, completion_tokens=5, duration_s=1.0
        )
        self.assertIsNotNone(eco)
        assert eco is not None
        self.assertAlmostEqual(eco.joules, 12.5)

        net = NetworkEnergyEstimator().estimate(NetworkParams(bytes_transferred=1000, joules_per_byte=0.001))
        self.assertAlmostEqual(net.joules, 1.0)
        self.assertEqual(net.domain, "network")

        # Rev. 3 verified network profiles: default is strictly 'disabled' -> None (never 0.0 J)
        self.assertEqual(DEFAULT_NETWORK_PROFILE_ID, "disabled")
        self.assertIsNone(NetworkEnergyEstimator().estimate_with_profile(100_000))
        self.assertNotIn("iea_2022", VERIFIED_NETWORK_PROFILES)

        aslan = get_network_profile("aslan_2018_fixed_2015")
        self.assertAlmostEqual(aslan.joules_per_byte or 0.0, 0.000216, places=12)
        self.assertEqual(aslan.doi, "10.1111/jiec.12630")
        self.assertEqual(aslan.temporal_status, "historical_legacy")
        self.assertIn("baliga_2011_public_cloud", aslan.non_interchangeable_with)
        aslan_q = NetworkEnergyEstimator().estimate_with_profile(100_000, profile_id="aslan_2018_fixed_2015")
        self.assertIsNotNone(aslan_q)
        assert aslan_q is not None
        self.assertAlmostEqual(aslan_q.joules, 21.6, places=9)

        baliga = get_network_profile("baliga_2011_public_cloud")
        self.assertAlmostEqual(baliga.joules_per_byte or 0.0, 0.0000216, places=12)
        self.assertEqual(baliga.doi, "10.1109/JPROC.2010.2060451")
        self.assertEqual(baliga.temporal_status, "historical_legacy")
        self.assertIn(
            "pon_access_network_explicitly_excluded_as_traffic_independent",
            baliga.excluded_components,
        )
        self.assertIn("aslan_2018_fixed_2015", baliga.non_interchangeable_with)
        baliga_q = NetworkEnergyEstimator().estimate_with_profile(100_000, profile_id="baliga_2011_public_cloud")
        self.assertIsNotNone(baliga_q)
        assert baliga_q is not None
        self.assertAlmostEqual(baliga_q.joules, 2.16, places=9)

        # V3.2 post-2020 profiles: Carbon Trust / DIMPACT 2021 fixed & mobile + SWDM v4 2024 global blend
        ct_fixed = get_network_profile("carbon_trust_2021_fixed")
        self.assertAlmostEqual(ct_fixed.joules_per_byte or 0.0, 0.0000234, places=12)
        self.assertEqual(ct_fixed.temporal_status, "contemporary_post_2020")
        self.assertTrue(ct_fixed.technology_specific)
        ct_fixed_q = NetworkEnergyEstimator().estimate_with_profile(100_000, profile_id="carbon_trust_2021_fixed")
        self.assertIsNotNone(ct_fixed_q)
        assert ct_fixed_q is not None
        self.assertAlmostEqual(ct_fixed_q.joules, 2.34, places=9)

        ct_mobile = get_network_profile("carbon_trust_2021_mobile")
        self.assertAlmostEqual(ct_mobile.joules_per_byte or 0.0, 0.00036, places=12)
        self.assertEqual(ct_mobile.doi, "10.3390/su10072494")
        self.assertEqual(ct_mobile.temporal_status, "contemporary_post_2020")
        ct_mobile_q = NetworkEnergyEstimator().estimate_with_profile(100_000, profile_id="carbon_trust_2021_mobile")
        self.assertIsNotNone(ct_mobile_q)
        assert ct_mobile_q is not None
        self.assertAlmostEqual(ct_mobile_q.joules, 36.0, places=9)

        swdm = get_network_profile("swdm_v4_2024_global_network")
        self.assertAlmostEqual(swdm.joules_per_byte or 0.0, 0.0002124, places=12)
        self.assertEqual(swdm.doi, "10.1016/j.telpol.2023.102701")
        self.assertFalse(swdm.technology_specific)  # Risk mitigation 4: global blend, NOT fiber/mobile specific
        swdm_q = NetworkEnergyEstimator().estimate_with_profile(100_000, profile_id="swdm_v4_2024_global_network")
        self.assertIsNotNone(swdm_q)
        assert swdm_q is not None
        self.assertAlmostEqual(swdm_q.joules, 21.24, places=9)

        # V3.2 Mytton, Lundén & Malmodin (2024) Power Model: E = (Pb + Pu * R_Mbps) * dt
        pm_qty, pm_bd = NetworkEnergyEstimator().estimate_power_model_detailed(
            NetworkPowerModelParams(
                bytes_transferred=1_000_000,
                duration_s=2.0,
                baseload_power_w=5.0,
                dynamic_w_per_mbps=0.02,
                scope_note="FTTH, CPE excluded",
            )
        )
        self.assertEqual(pm_qty.kind, EnergyKind.MODELLED)
        self.assertFalse(pm_qty.qualified_for_gum)
        self.assertFalse(pm_bd.experimentally_validated)
        self.assertEqual(pm_bd.model_label, "Modello, non validato su hardware")
        self.assertAlmostEqual(pm_bd.effective_bitrate_mbps, 4.0, places=9)
        self.assertAlmostEqual(pm_bd.baseload_energy_j, 10.0, places=9)
        self.assertAlmostEqual(pm_bd.dynamic_energy_j, 0.16, places=9)
        self.assertAlmostEqual(pm_qty.joules, 10.16, places=9)

        with self.assertRaises(ValueError):
            NetworkPowerModelParams(bytes_transferred=100, duration_s=0.0, baseload_power_w=5.0)
        with self.assertRaises(ValueError):
            NetworkPowerModelParams(bytes_transferred=100, duration_s=1.0, baseload_power_w=-1.0)

        # Locked 6-column CSV tail parity & disabled -> empty cells (never '0')
        import csv
        from dataclasses import asdict
        import io
        from casualwatt.storage.export import RESULT_CSV_COLUMNS, measurement_results_csv

        self.assertEqual(RESULT_CSV_COLUMNS[-6:], NETWORK_CSV_TAIL_COLUMNS)
        csv_text = measurement_results_csv([
            {"result_id": "r_disabled", "status": "complete"},
            {"result_id": "r_power", "status": "complete", "metadata": {"network_energy": asdict(pm_qty)}},
        ])
        parsed = list(csv.DictReader(io.StringIO(csv_text)))
        self.assertEqual(parsed[0]["network_profile_id"], "disabled")
        self.assertEqual(parsed[0]["network_model_family"], "none")
        self.assertEqual(parsed[0]["network_temporal_status"], "default_disabled")
        self.assertEqual(parsed[0]["network_source_doi"], "")
        self.assertEqual(parsed[0]["network_baseload_energy_j"], "")
        self.assertEqual(parsed[0]["network_dynamic_energy_j"], "")
        self.assertEqual(parsed[1]["network_profile_id"], "mytton_2024_power_model")
        self.assertEqual(parsed[1]["network_source_doi"], "10.1111/jiec.13512")
        self.assertEqual(parsed[1]["network_model_family"], "power_model")
        self.assertEqual(parsed[1]["network_temporal_status"], "parametric_2024")
        self.assertEqual(parsed[1]["network_baseload_energy_j"], "10.0")
        self.assertEqual(parsed[1]["network_dynamic_energy_j"], "0.16")

        carbon = CarbonIntensityResolver().resolve("IT")
        self.assertGreater(carbon.gco2eq_per_kwh, 0.0)

    def test_p412_stats_and_pareto_and_scoring(self) -> None:
        # P4.12 rule: n == 3 invalidates Student-t variance CI
        st3 = mean_ci_t([10.0, 11.0, 12.0])
        self.assertFalse(st3.valid)
        st5 = mean_ci_t([10.0, 11.0, 10.5, 11.5, 10.0])
        self.assertTrue(st5.valid)

        w = wilson_ci_proportion(8, 10)
        self.assertTrue(w.valid)
        self.assertAlmostEqual(w.value or 0.0, 0.8)

        score = RobustAnswerScorer().score("Paris", "Paris")
        self.assertEqual(score.outcome, EvaluationOutcome.CORRECT)

        # Pareto rejects accuracy == 0.0
        with self.assertRaises(ValueError):
            ParetoCandidate("bad", "ds", "1", "test", "sc", "1", "emi", "cpu_package", 0.0, 1.0, 0.0)

        p1 = ParetoCandidate("m1", "ds", "1", "test", "sc", "1", "emi", "cpu_package", 0.9, 1.0, 10.0)
        p2 = ParetoCandidate("m2", "ds", "1", "test", "sc", "1", "emi", "cpu_package", 0.8, 1.0, 15.0)
        frontier = pareto_frontier([p1, p2])
        self.assertEqual([c.candidate_id for c in frontier.frontier], ["m1"])

        ev = EvaluationRecord(
            "e1", "exp", "r1", "w1", "t1", "ds", "1", "test", "sc", "1",
            EvaluationOutcome.CORRECT, "art1", 1.0, "acc",
        )
        m = MeasurementResult(
            "res1", None, MeasurementStatus.COMPLETE,
            EnergyQuantity(12.0, EnergyKind.MEASURED, "emi", "cpu_package"),
            None,
            EnergyQuantity(8.0, EnergyKind.DERIVED, "diff", "cpu_package"),
            None, None, None, None, None,
            run_id="r1", workload_id="w1",
        )
        summary = summarize_evaluations([ev], [m], energy_basis="incremental_energy")
        self.assertAlmostEqual(summary.energy_per_correct_answer_j or 0.0, 8.0)

        paired = compare_paired_candidates(
            [
                PairedTaskObservation("c1", "t1", "r1", True, 5.0, "emi", "cpu_package"),
                PairedTaskObservation("c1", "t2", "r1", True, 6.0, "emi", "cpu_package"),
                PairedTaskObservation("ref", "t1", "r1", True, 8.0, "emi", "cpu_package"),
                PairedTaskObservation("ref", "t2", "r1", False, 9.0, "emi", "cpu_package"),
            ],
            candidate_id="c1",
            reference_id="ref",
            resamples=200,
        )
        self.assertLess(paired.mean_energy_difference_j, 0.0)

    def test_bayesian_insurance_bif_and_metrology_validation(self) -> None:
        self.assertIn("network \"Insurance_Core_CasualWatt\"", INSURANCE_CORE_BIF)
        queries = compute_canonical_insurance_queries()
        self.assertEqual(len(queries), 6)
        self.assertAlmostEqual(queries["bn_002_diag_age_goodstudent"]["Adolescent"], 0.6522, places=3)
        self.assertAlmostEqual(queries["bn_004_backward_medcost"]["None"], 0.0, places=6)

        res_ok = evaluate_bayesian_prediction(
            "bn_004_backward_medcost",
            {"None": 0.0, "Mild": 0.2353, "Moderate": 0.4118, "Severe": 0.3529},
            queries["bn_004_backward_medcost"],
            experimental_mode="bayesian_reasoning",
        )
        self.assertTrue(res_ok.passed)
        self.assertEqual(res_ok.evidence_consistency, 1.0)
        self.assertEqual(res_ok.top_state_accuracy, 1.0)

        # Violating impossible state under MedCost=HundredThou lowers evidence_consistency
        res_bad_ev = evaluate_bayesian_prediction(
            "bn_004_backward_medcost",
            {"None": 0.25, "Mild": 0.25, "Moderate": 0.25, "Severe": 0.25},
            queries["bn_004_backward_medcost"],
            experimental_mode="bayesian_tool_use",
        )
        self.assertFalse(res_bad_ev.passed)
        self.assertLess(res_bad_ev.evidence_consistency, 0.5)

        val_report = evaluate_metrological_validation(
            [
                MetrologicalValidationSample("r1", 102.0, 100.0),
                MetrologicalValidationSample("r2", 196.0, 200.0),
            ]
        )
        self.assertAlmostEqual(val_report.mean_relative_error_percent, 2.0, places=4)
        self.assertAlmostEqual(val_report.signed_bias_j, -1.0, places=6)
        self.assertGreater(val_report.rmse_j, 0.0)

    def test_fase1_ecologits_and_pareto_homogeneity(self) -> None:
        # 1. EcoloCloudEstimator: duration_s=None must NOT inject hardcoded request_latency=1.0
        seen_durations: list[float | None] = []

        def _capture_backend(
            model_name: str,
            prompt_tokens: int | None,
            completion_tokens: int,
            duration_s: float | None,
            provider: str,
            electricity_mix_zone: str | None,
        ) -> dict[str, object]:
            del model_name, prompt_tokens, completion_tokens, provider, electricity_mix_zone
            seen_durations.append(duration_s)
            return {
                "status": "ok",
                "energy_j": 15.0,
                "range_min_j": 10.0,
                "range_max_j": 20.0,
                "it_energy_j": 12.5,
                "pue": 1.2,
                "pue_overhead_j": 2.5,
                "request_latency_used_s": duration_s,
            }

        est_no_dur = EcoloCloudEstimator(backend=_capture_backend).estimate_detailed(
            model_name="llama-3.3-70b",
            prompt_tokens=20,
            completion_tokens=40,
            duration_s=None,
            provider="openai",
        )
        self.assertIsNone(seen_durations[0])
        self.assertIsNone(est_no_dur.request_latency_used_s)
        self.assertEqual(est_no_dur.status, "ok")
        self.assertAlmostEqual(est_no_dur.total_energy_j or 0.0, 15.0, places=6)
        self.assertAlmostEqual(est_no_dur.range_min_j or 0.0, 10.0, places=6)
        self.assertAlmostEqual(est_no_dur.range_max_j or 0.0, 20.0, places=6)
        self.assertAlmostEqual(est_no_dur.uncertainty_semi_width_j or 0.0, 5.0, places=6)
        self.assertAlmostEqual(est_no_dur.it_energy_j or 0.0, 12.5, places=6)
        self.assertAlmostEqual(est_no_dur.pue or 0.0, 1.2, places=6)
        self.assertAlmostEqual(est_no_dur.pue_overhead_j or 0.0, 2.5, places=6)
        assert est_no_dur.energy is not None
        self.assertAlmostEqual(est_no_dur.energy.uncertainty_j or 0.0, 5.0, places=6)
        self.assertEqual(
            est_no_dur.energy.uncertainty_semantics,
            "modelled_range_interval_semi_width",
        )
        self.assertFalse(est_no_dur.energy.qualified_for_gum)

        est_with_dur = EcoloCloudEstimator(backend=_capture_backend).estimate_detailed(
            model_name="llama-3.3-70b",
            completion_tokens=40,
            duration_s=2.4,
            provider="gemini",
        )
        self.assertEqual(seen_durations[1], 2.4)
        self.assertAlmostEqual(est_with_dur.request_latency_used_s or 0.0, 2.4, places=6)
        self.assertEqual(est_with_dur.provider, "google_genai")

        # Fail-closed when unsupported provider or backend exception (no proxy substitution)
        est_unsupported = EcoloCloudEstimator().estimate_detailed(
            model_name="some-model",
            completion_tokens=10,
            provider="unsupported_cloud_vendor",
        )
        self.assertEqual(est_unsupported.status, "unsupported")
        self.assertIsNone(est_unsupported.energy)

        def _boom(*_args: object) -> dict[str, object]:
            raise RuntimeError("boom")

        est_err = EcoloCloudEstimator(backend=_boom).estimate_detailed(
            model_name="gpt-4o",
            completion_tokens=10,
            provider="openai",
        )
        self.assertEqual(est_err.status, "error")
        self.assertIsNone(est_err.energy)

        # 2. Pareto 8-field homogeneity (execution_target, energy_method, energy_domain)
        local_c1 = ParetoCandidate(
            "loc1", "ds", "1", "test", "sc", "1", "trapezoidal-counter-delta", "host_emi",
            0.85, 1.0, 12.0, execution_target="local_ollama",
        )
        local_c2 = ParetoCandidate(
            "loc2", "ds", "1", "test", "sc", "1", "trapezoidal-counter-delta", "host_emi",
            0.75, 1.0, 15.0, execution_target="local_ollama",
        )
        cloud_c1 = ParetoCandidate(
            "cld1", "ds", "1", "test", "sc", "1", "ecologits-modelled", "cloud_server",
            0.90, 1.0, 4.0, execution_target="cloud_model",
        )
        with self.assertRaises(ValueError):
            pareto_frontier([local_c1, cloud_c1])

        same_method_diff_target = ParetoCandidate(
            "cld_same_method", "ds", "1", "test", "sc", "1",
            "trapezoidal-counter-delta", "host_emi", 0.90, 1.0, 8.0,
            execution_target="cloud_model",
        )
        with self.assertRaises(ValueError):
            pareto_frontier([local_c1, same_method_diff_target])

        partitions = partitioned_pareto_frontiers([local_c1, local_c2, cloud_c1])
        self.assertEqual(len(partitions), 2)
        targets = {p.execution_target: [c.candidate_id for c in p.result.frontier] for p in partitions}
        self.assertEqual(targets["local_ollama"], ["loc1"])
        self.assertEqual(targets["cloud_model"], ["cld1"])

    def test_fase5_out_of_sample_validation_and_picp(self) -> None:
        from casualwatt.evaluation import (
            PredictionObservation,
            cross_validate_k_fold,
            evaluate_prediction_metrics,
        )

        # 1. Exact prediction metrics + PICP + MPIW checks
        obs = [
            PredictionObservation("o1", predicted_j=105.0, observed_j=100.0, lower_bound_j=90.0, upper_bound_j=115.0),
            PredictionObservation("o2", predicted_j=180.0, observed_j=200.0, lower_bound_j=170.0, upper_bound_j=210.0),
            PredictionObservation("o3", predicted_j=300.0, observed_j=250.0, lower_bound_j=260.0, upper_bound_j=320.0),  # miss
            PredictionObservation("o4", predicted_j=150.0, observed_j=150.0, lower_bound_j=140.0, upper_bound_j=160.0),
        ]
        m = evaluate_prediction_metrics(obs)
        self.assertEqual(m.n_samples, 4)
        self.assertEqual(m.interval_sample_count, 4)
        # errors: +5, -20, +50, 0 -> abs=[5, 20, 50, 0] -> MAE=18.75, bias=+8.75
        self.assertAlmostEqual(m.mae_j, 18.75, places=6)
        self.assertAlmostEqual(m.signed_bias_j, 8.75, places=6)
        # APE%: 5%, 10%, 20%, 0% -> MAPE=8.75%, MedAPE=median([0,5,10,20])=7.5%
        self.assertAlmostEqual(m.mape_percent, 8.75, places=4)
        self.assertAlmostEqual(m.medape_percent, 7.5, places=4)
        self.assertGreater(m.smape_percent, 0.0)
        # 3 out of 4 intervals cover observed_j
        self.assertAlmostEqual(m.picp or 0.0, 0.75, places=4)
        # widths: 25, 40, 60, 20 -> mean = 36.25
        self.assertAlmostEqual(m.mpiw_j or 0.0, 36.25, places=6)

        # 2. K-fold CV separating in-sample calibration from out-of-sample generalization
        data = [(float(i), 10.0 + 2.5 * i + (0.4 if i % 2 == 0 else -0.4)) for i in range(1, 13)]

        def fit_mean_slope(train: list[tuple[float, float]]) -> tuple[float, float]:
            xs = [p[0] for p in train]
            ys = [p[1] for p in train]
            mx = sum(xs) / len(xs)
            my = sum(ys) / len(ys)
            slope = sum((x - mx) * (y - my) for x, y in train) / sum((x - mx) ** 2 for x in xs)
            intercept = my - slope * mx
            return intercept, slope

        def predict_pt(model: tuple[float, float], pt: tuple[float, float]) -> PredictionObservation:
            intercept, slope = model
            pred = intercept + slope * pt[0]
            return PredictionObservation(
                sample_id=f"pt_{pt[0]}",
                predicted_j=pred,
                observed_j=pt[1],
                lower_bound_j=pred - 0.5,
                upper_bound_j=pred + 0.5,
            )

        cv_rep = cross_validate_k_fold(
            "linear_probe",
            data,
            n_folds=4,
            fit_fn=fit_mean_slope,
            predict_fn=predict_pt,
            external_observation_notes=("PRELIMINARY_SINGLE_HOST_NON_GENERALIZABLE_OBSERVATION",),
        )
        self.assertEqual(cv_rep.n_folds, 4)
        self.assertEqual(cv_rep.calibration_metrics.n_samples, 12)
        self.assertEqual(cv_rep.generalization_metrics.n_samples, 12)
        self.assertGreaterEqual(cv_rep.generalization_metrics.rmse_j, cv_rep.calibration_metrics.rmse_j)
        self.assertIn(
            "PRELIMINARY_SINGLE_HOST_NON_GENERALIZABLE_OBSERVATION",
            cv_rep.external_observation_notes,
        )

    def test_metrology_domain_guard_physical_validity_nominal_coverage_and_grouped_cv(self) -> None:
        from casualwatt.evaluation import (
            PredictionObservation,
            ValidationScope,
            cross_validate_grouped,
            evaluate_independent_hardware_generalization,
            evaluate_prediction_metrics,
        )

        # 1. Reject cross-domain aggregation in both wattmeter and prediction validation
        with self.assertRaises(ValueError):
            evaluate_metrological_validation(
                [
                    MetrologicalValidationSample("r1", 100.0, 100.0, domain="cpu_package"),
                    MetrologicalValidationSample("r2", 150.0, 150.0, domain="wall_plug"),
                ]
            )

        with self.assertRaises(ValueError):
            evaluate_prediction_metrics(
                [
                    PredictionObservation("p1", 100.0, 100.0, domain="cloud_server"),
                    PredictionObservation("p2", 100.0, 100.0, domain="cpu_package"),
                ]
            )

        # 2. Reject negative / zero predicted energy and malformed intervals
        with self.assertRaises(ValueError):
            evaluate_prediction_metrics([PredictionObservation("neg", predicted_j=-5.0, observed_j=10.0)])
        with self.assertRaises(ValueError):
            evaluate_prediction_metrics([PredictionObservation("zero", predicted_j=0.0, observed_j=10.0)])
        with self.assertRaises(ValueError):
            evaluate_prediction_metrics(
                [PredictionObservation("half", predicted_j=10.0, observed_j=10.0, lower_bound_j=8.0, upper_bound_j=None)]
            )
        with self.assertRaises(ValueError):
            evaluate_prediction_metrics(
                [PredictionObservation("neglo", predicted_j=10.0, observed_j=10.0, lower_bound_j=-1.0, upper_bound_j=12.0)]
            )

        # 3. Nominal coverage calibration assessment for PICP & MPIW
        obs = [
            PredictionObservation("o1", 105.0, 100.0, 90.0, 115.0),
            PredictionObservation("o2", 180.0, 200.0, 170.0, 210.0),
            PredictionObservation("o3", 300.0, 250.0, 260.0, 320.0),  # miss
            PredictionObservation("o4", 150.0, 150.0, 140.0, 160.0),
        ]
        m95 = evaluate_prediction_metrics(obs, nominal_coverage=0.95)
        self.assertAlmostEqual(m95.picp or 0.0, 0.75, places=4)
        self.assertAlmostEqual(m95.nominal_coverage or 0.0, 0.95, places=4)
        self.assertAlmostEqual(m95.coverage_error or 0.0, -0.20, places=4)
        self.assertEqual(m95.coverage_assessment, "under_covering")
        self.assertGreater(m95.relative_mpiw_percent or 0.0, 0.0)

        m75 = evaluate_prediction_metrics(obs, nominal_coverage=0.75)
        self.assertEqual(m75.coverage_assessment, "well_calibrated")

        # 4. Grouped CV prevents session/hardware/configuration leakage
        rows = [
            {"hardware_id": "H100_SXM", "session_id": f"s{g}", "configuration_id": f"cfg{g}", "x": float(g * 10 + j), "y": 5.0 + 1.2 * (g * 10 + j)}
            for g in range(1, 5)
            for j in range(3)
        ]
        seen_train_sessions: list[set[str]] = []

        def fit_dict(train: list[dict[str, object]]) -> tuple[float, float]:
            seen_train_sessions.append({str(r["session_id"]) for r in train})
            xs = [float(r["x"]) for r in train]
            ys = [float(r["y"]) for r in train]
            mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
            slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
            return my - slope * mx, slope

        def pred_dict(model: tuple[float, float], r: dict[str, object]) -> PredictionObservation:
            b0, b1 = model
            pred = max(0.01, b0 + b1 * float(r["x"]))
            return PredictionObservation(
                sample_id=f"{r['hardware_id']}_{r['session_id']}_{r['x']}",
                predicted_j=pred,
                observed_j=float(r["y"]),
                lower_bound_j=max(0.0, pred - 1.0),
                upper_bound_j=pred + 1.0,
                domain="cloud_server",
                hardware_id=str(r["hardware_id"]),
                session_id=str(r["session_id"]),
                configuration_id=str(r["configuration_id"]),
            )

        grp_rep = cross_validate_grouped(
            "grouped_probe",
            rows,
            n_folds=4,
            fit_fn=fit_dict,
            predict_fn=pred_dict,
            nominal_coverage=0.95,
        )
        self.assertTrue(grp_rep.leakage_audit_passed)
        self.assertEqual(grp_rep.group_count, 4)
        self.assertEqual(grp_rep.validation_scope, ValidationScope.INTERNAL_GROUPED_CV.value)
        # Full fit saw all 4 sessions; each of the 4 fold fits must see strictly 3 sessions (zero leakage)
        self.assertEqual(len(seen_train_sessions[0]), 4)
        for fold_sessions in seen_train_sessions[1:]:
            self.assertEqual(len(fold_sessions), 3)

        # 5. Independent unseen-hardware generalization rejects overlap & separates regimes
        with self.assertRaises(ValueError):
            evaluate_independent_hardware_generalization(
                "overlap_fail",
                rows,
                [{"hardware_id": "H100_SXM", "session_id": "s9", "configuration_id": "c9", "x": 20.0, "y": 29.0}],
                fit_fn=fit_dict,
                predict_fn=pred_dict,
            )

        unseen_a100 = [
            {"hardware_id": "A100_80GB_SXM", "session_id": "a1", "configuration_id": "c1", "x": 15.0, "y": 28.0},
            {"hardware_id": "A100_80GB_SXM", "session_id": "a2", "configuration_id": "c2", "x": 35.0, "y": 55.0},
        ]
        hw_rep = evaluate_independent_hardware_generalization(
            "loho_probe",
            rows,
            unseen_a100,
            fit_fn=fit_dict,
            predict_fn=pred_dict,
            internal_n_folds=4,
            nominal_coverage=0.95,
        )
        self.assertTrue(hw_rep.hardware_disjointness_verified)
        self.assertEqual(hw_rep.train_hardware_ids, ("H100_SXM",))
        self.assertEqual(hw_rep.test_hardware_ids, ("A100_80GB_SXM",))
        self.assertEqual(hw_rep.validation_scope, ValidationScope.INDEPENDENT_HARDWARE_GENERALIZATION.value)
        self.assertIsNotNone(hw_rep.internal_validation_metrics)
        self.assertGreater(hw_rep.independent_hardware_metrics.mape_percent, hw_rep.calibration_metrics.mape_percent)


if __name__ == "__main__":
    unittest.main()
