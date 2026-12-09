"""Unit & regression tests for mudilab_sut:
- Verifies all 7 bug fixes relative to original_ref
- Cross-checks pure-Python Exact-VE engine against all 161 pyAgrum ground-truth rows
- Verifies structural certification of Insurance (base + perturbed) and bnlearn Asia & Sachs
- Verifies unified evaluator resolves the historical 19-row coherence discrepancy
"""
from __future__ import annotations

from pathlib import Path
import unittest

from mudilab_sut.fixed_core.benchmark_builder import build_and_save_bnlearn_suites, cross_check_insurance_161
from mudilab_sut.fixed_core.bif_engine import certify_bif_file
from mudilab_sut.fixed_core.evaluator import (
    evaluate_prediction,
    normalize_coherence_decision,
    run_evaluator_golden_audit,
)
from mudilab_sut.fixed_core.normalizer import canonicalize_label, normalize_translation
from mudilab_sut.fixed_core.tools_fixed import DEFAULT_BIF_PATH, cau_inference, read_graph
from mudilab_sut.fixed_core.bif_engine import load_bif_file

DATA_ROOT = Path(__file__).resolve().parents[1] / "data"


class MudilabSutRegressionTests(unittest.TestCase):
    def test_bug02_bug03_zero_arg_read_graph_and_default_path(self) -> None:
        desc = read_graph()
        self.assertIn("27 nodes", desc)
        self.assertIn("DrivQuality", desc)
        res = cau_inference(
            "backward_reasoning",
            input_vars={"DrivQuality": "Normal"},
            output_var="Age",
            output_val="Senior",
        )
        self.assertTrue(res["ok"])
        self.assertAlmostEqual(res["probability"], 0.211749419, places=5)

    def test_bug04_markdown_fences_and_natural_language_state_without_eval(self) -> None:
        raw = '```json\n{"input": {"ThisCarCost": "a hundred thousand dollars"}, "output": {"CarValue": "fifty thousand dollars"}}\n```'
        res = cau_inference("backward_reasoning", features=raw)
        self.assertTrue(res["ok"])
        self.assertEqual(res["normalized_input"], {"ThisCarCost": "HundredThou"})
        self.assertEqual(res["normalized_output"], {"CarValue": "FiftyThou"})
        self.assertTrue(len(res["adjustments"]) >= 2)

    def test_bug05_bug07_counterfactual_reachable_and_no_unbound_local(self) -> None:
        # Both canonical "counterfactual" and legacy typo "conterfactual" work
        for lbl in ("counterfactual", "conterfactual"):
            res = cau_inference(
                lbl,
                input_vars={"Airbag": "True"},
                output_var="MedCost",
                output_val="Thousand",
            )
            self.assertTrue(res["ok"], f"Failed for label={lbl}: {res}")
            self.assertLessEqual(res["lower"], res["upper"])
            self.assertGreaterEqual(res["lower"], 0.0)
            self.assertLessEqual(res["upper"], 1.0)

    def test_bug06_multi_evidence_coherence_and_intervention(self) -> None:
        # Coherence with 3 evidences (original_ref had `if list(input_.keys()) == 2` bug!)
        res_coh = cau_inference(
            "coherence",
            input_vars={"DrivQuality": "Normal", "Airbag": "True", "Antilock": "True"},
            output_var="Age",
            output_val="Adult",
        )
        self.assertTrue(res_coh["ok"])
        self.assertIn(res_coh["decision"], ("compatible", "non_compatibile"))

        # Intervention with 3 treated variables (original_ref only handled 1 or 2!)
        res_int = cau_inference(
            "intervention",
            input_vars={"Age": "Senior", "Airbag": "True", "Antilock": "True"},
            output_var="MedCost",
            output_val="Thousand",
        )
        self.assertTrue(res_int["ok"])
        self.assertGreater(res_int["probability"], 0.0)

    def test_unified_evaluator_resolves_historical_19_row_coherence_gap(self) -> None:
        self.assertEqual(
            normalize_coherence_decision("Evidences are NOT strongly compatible with a single CarValue of FiveThou with a probability of 0.2568"),
            "non_compatibile",
        )
        self.assertEqual(
            normalize_coherence_decision("Evidences are compatible with a single OtherCarCost of Thousand with a probability of 0.6719"),
            "compatible",
        )
        verdict = evaluate_prediction(
            ramo="coherence",
            expected_label="coherence",
            expected_input={"ThisCarCost": "TenThou"},
            expected_target_var="CarValue",
            expected_target_state="FiveThou",
            expected_probability=0.2568,
            expected_decision="non_compatibile",
            predicted_label="coherence",
            predicted_input={"ThisCarCost": "TenThou"},
            predicted_target_var="CarValue",
            predicted_target_state="FiveThou",
            predicted_probability=0.2568,
            predicted_text="Evidences are NOT strongly compatible with a single CarValue of FiveThou with a probability of 0.2568",
            tool_invoked=True,
        )
        self.assertTrue(verdict.overall_correct)
        self.assertTrue(verdict.decision_ok)

    def test_cross_check_all_161_insurance_ground_truth_rows(self) -> None:
        report = cross_check_insurance_161()
        self.assertEqual(report["checked"], 161)
        self.assertTrue(report["certified"])
        self.assertEqual(report["mismatches"], [], f"Mismatches: {report['mismatches'][:5]}")
        self.assertLess(report["max_abs_error"], 5.1e-5)

    def test_bnlearn_asia_and_sachs_certified_suites(self) -> None:
        counts = build_and_save_bnlearn_suites()
        self.assertGreaterEqual(counts["asia"], 16)
        self.assertGreaterEqual(counts["sachs"], 16)
        for p in [
            DATA_ROOT / "insurance" / "insurance_grafo.bif",
            DATA_ROOT / "insurance" / "insurance_grafo_perturbato.bif",
            DATA_ROOT / "bnlearn" / "asia.bif",
            DATA_ROOT / "bnlearn" / "asia_perturbed.bif",
            DATA_ROOT / "bnlearn" / "sachs.bif",
            DATA_ROOT / "bnlearn" / "sachs_perturbed.bif",
        ]:
            _, cert = certify_bif_file(p)
            self.assertEqual(cert.status, "CERTIFIED", f"Cert failed for {p}: {cert.issues}")

    def test_evaluator_12_case_golden_audit(self) -> None:
        audit = run_evaluator_golden_audit()
        self.assertEqual(audit["total"], 12)
        self.assertTrue(audit["allPassed"], f"Failed audit cases: {[c for c in audit['cases'] if not c['passed']]}")

    def test_unwrap_tool_arguments_envelope_and_classifier_json(self) -> None:
        net = load_bif_file(DEFAULT_BIF_PATH)
        self.assertEqual(
            canonicalize_label('{"tool":"backward_reasoning","arguments":{"label":"backward_reasoning"}}'),
            "backward_reasoning",
        )
        self.assertEqual(
            canonicalize_label('{"tool":"cau_inference","arguments":{"label":"counterfactual"}}'),
            "counterfactual",
        )

        # Wrapped output object {"tool":"cau_inference","arguments":{"label":..., "input":..., "output":...}}
        tr1 = normalize_translation(
            '{"tool":"cau_inference","arguments":{"label":"intervention","input":{"OtherCarCost":"1000"},"output":{"PropCost":"TenThou"}}}',
            net,
        )
        self.assertTrue(tr1.ok, f"Expected wrapped output dict to normalize: {tr1.errors}")
        self.assertEqual(tr1.canonical_label, "intervention")
        self.assertEqual(tr1.input_vars, {"OtherCarCost": "Thousand"})
        self.assertEqual(tr1.output_var, "PropCost")
        self.assertEqual(tr1.output_val, "TenThou")

        # Wrapped output_var / output_val format
        tr2 = normalize_translation(
            '{"tool":"cau_inference","arguments":{"label":"backward_reasoning","input_vars":{"DrivQuality":"Normal"},"output_var":"Age","output_val":"Senior"}}',
            net,
        )
        self.assertTrue(tr2.ok, f"Expected wrapped output_var/val to normalize: {tr2.errors}")
        self.assertEqual(tr2.canonical_label, "backward_reasoning")
        self.assertEqual(tr2.input_vars, {"DrivQuality": "Normal"})
        self.assertEqual(tr2.output_var, "Age")
        self.assertEqual(tr2.output_val, "Senior")


if __name__ == "__main__":
    unittest.main()
