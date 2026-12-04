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
    VERIFIED_NETWORK_PROFILES,
    AnalyticalCloudEstimator,
    AnalyticalParams,
    CarbonIntensityResolver,
    EcoloCloudEstimator,
    NetworkEnergyEstimator,
    NetworkParams,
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
        self.assertIn("baliga_2011_public_cloud", aslan.non_interchangeable_with)
        aslan_q = NetworkEnergyEstimator().estimate_with_profile(100_000, profile_id="aslan_2018_fixed_2015")
        self.assertIsNotNone(aslan_q)
        assert aslan_q is not None
        self.assertAlmostEqual(aslan_q.joules, 21.6, places=9)

        baliga = get_network_profile("baliga_2011_public_cloud")
        self.assertAlmostEqual(baliga.joules_per_byte or 0.0, 0.0000216, places=12)
        self.assertEqual(baliga.doi, "10.1109/JPROC.2010.2060451")
        self.assertIn(
            "pon_access_network_explicitly_excluded_as_traffic_independent",
            baliga.excluded_components,
        )
        self.assertIn("aslan_2018_fixed_2015", baliga.non_interchangeable_with)
        baliga_q = NetworkEnergyEstimator().estimate_with_profile(100_000, profile_id="baliga_2011_public_cloud")
        self.assertIsNotNone(baliga_q)
        assert baliga_q is not None
        self.assertAlmostEqual(baliga_q.joules, 2.16, places=9)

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


if __name__ == "__main__":
    unittest.main()
