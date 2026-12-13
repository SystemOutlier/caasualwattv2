"""Unit & regression tests for mudilab_sut:
- Verifies all 7 bug fixes relative to original_ref
- Cross-checks pure-Python Exact-VE engine against all 161 pyAgrum ground-truth rows
- Verifies structural certification of Insurance (base + perturbed) and bnlearn Asia & Sachs
- Verifies unified evaluator resolves the historical 19-row coherence discrepancy
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import unittest

from mudilab_sut.fixed_core.api_bridge import handle_certify
from mudilab_sut.fixed_core.benchmark_builder import build_and_save_bnlearn_suites, cross_check_insurance_161
from mudilab_sut.fixed_core.bif_engine import (
    CausalEngine,
    certify_bif_file,
    load_bif_file,
)
from mudilab_sut.fixed_core.evaluator import (
    ORACLE_VERSION,
    evaluate_prediction,
    normalize_coherence_decision,
    run_evaluator_golden_audit,
)
from mudilab_sut.fixed_core.normalizer import canonicalize_label, normalize_translation
from mudilab_sut.fixed_core.tools_fixed import DEFAULT_BIF_PATH, cau_inference, read_graph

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

    def test_evaluator_23_case_golden_audit(self) -> None:
        audit = run_evaluator_golden_audit()
        self.assertEqual(audit["total"], 23)
        self.assertEqual(audit["oracleVersion"], ORACLE_VERSION)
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

    def test_evaluator_strips_think_and_ignores_unit_range_markers(self) -> None:
        # 1. Reasoning <think> mentions wrong number and negated coherence, final answer is correct
        v1 = evaluate_prediction(
            ramo="coherence",
            expected_label="coherence",
            expected_input={"Age": "Senior"},
            expected_target_var="Accident",
            expected_target_state="None",
            expected_probability=0.72,
            expected_decision="compatible",
            predicted_text="<think>Wait, maybe NOT compatible, around 0.15?</think> The evidences are strongly compatible with probability 0.72.",
            require_tool=False,
            require_label=False,
        )
        self.assertTrue(v1.overall_correct, f"Expected think-stripped coherence verdict to pass: {v1}")
        self.assertEqual(v1.extracted_decision, "compatible")
        self.assertAlmostEqual(v1.extracted_probability or 0.0, 0.72, places=4)

        # 2. Trailing '[0, 1]' range prose or numbered step '1.' must not overwrite real decimal probability
        v2 = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"DrivQuality": "Normal"},
            expected_target_var="Age",
            expected_target_state="Senior",
            expected_probability=0.2117,
            predicted_text="1. The probability is 0.2117 (valid probability in [0, 1]).",
            require_tool=False,
            require_label=False,
        )
        self.assertTrue(v2.overall_correct, f"Expected decimal 0.2117 to beat bare [0, 1]: {v2}")
        self.assertAlmostEqual(v2.extracted_probability or 0.0, 0.2117, places=4)

        # 3. Generic '[0, 1]' before actual counterfactual interval '[0.1400, 0.4200]'
        v3 = evaluate_prediction(
            ramo="counterfactual",
            expected_label="counterfactual",
            expected_input={"Age": "Senior"},
            expected_target_var="Accident",
            expected_target_state="Severe",
            expected_lower=0.14,
            expected_upper=0.42,
            predicted_text="A counterfactual probability lies in [0, 1]. For this query, the bounds are [0.1400, 0.4200].",
            require_tool=False,
            require_label=False,
        )
        self.assertTrue(v3.overall_correct, f"Expected specific counterfactual interval to beat [0, 1]: {v3}")
        self.assertAlmostEqual(v3.extracted_lower or 0.0, 0.14, places=4)
        self.assertAlmostEqual(v3.extracted_upper or 0.0, 0.42, places=4)

    def test_second_audit_python_core_regressions(self) -> None:
        # 1. Wrong mapping with coinciding probability MUST NOT pass as overall_correct
        v_fp = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"DrivQuality": "Normal"},
            expected_target_var="Age",
            expected_target_state="Senior",
            expected_probability=0.20,
            predicted_label="backward_reasoning",
            predicted_input={"Airbag": "True"},  # WRONG variable!
            predicted_target_var="Age",
            predicted_target_state="Senior",
            predicted_probability=0.20,  # Coinciding number!
            tool_invoked=True,
            require_tool=True,
        )
        self.assertFalse(v_fp.mapping_ok)
        self.assertFalse(v_fp.overall_correct, "Wrong mapping with coinciding probability must NOT be overall_correct")
        self.assertEqual(v_fp.failure_category, "grounding_wrong_mapping")

        # 2. Boolean False output_val in cau_inference must normalize to 'False' instead of being dropped
        res_bool = cau_inference(
            label="backward_reasoning",
            input_vars={"Age": "Senior"},
            output_var="Airbag",
            output_val=False,  # type: ignore[arg-type]
        )
        self.assertTrue(res_bool["ok"], f"Boolean False output_val should succeed: {res_bool}")
        self.assertEqual(res_bool["normalized_output"], {"Airbag": "False"})

        # 3. Empty raw_label string falls back to label inside JSON payload
        net = load_bif_file(DEFAULT_BIF_PATH)
        tr = normalize_translation(
            '{"label":"intervention","input":{"Age":"Senior"},"output":{"Airbag":false}}',
            net,
            raw_label="",
        )
        self.assertTrue(tr.ok, f"Expected empty raw_label to fall back to JSON label: {tr.errors}")
        self.assertEqual(tr.canonical_label, "intervention")
        self.assertEqual(tr.output_val, "False")

        # 4. Contradictory zero-probability evidence in backward_reasoning returns structured ok=False (no crash)
        res_zero = cau_inference(
            label="backward_reasoning",
            input_vars={"Accident": "None", "ThisCarDam": "Severe"},
            output_var="Age",
            output_val="Senior",
        )
        self.assertFalse(res_zero["ok"])
        self.assertEqual(res_zero["failure_category"], "tool_runtime_error")

    def test_external_audit_p0_oracle_negative_inverted_and_prose_regressions(self) -> None:
        # P0-1a: Negative probability MUST NOT be coerced to positive
        v_neg = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"DrivQuality": "Normal"},
            expected_target_var="Age",
            expected_target_state="Senior",
            expected_probability=0.211749,
            predicted_text="The probability is -0.211749.",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_neg.overall_correct)
        self.assertFalse(v_neg.number_ok)
        self.assertEqual(v_neg.failure_category, "direct_invalid_probability")
        self.assertIsNone(v_neg.extracted_probability)

        # P0-1b: Inverted counterfactual interval [0.80, 0.20] MUST NOT be reordered to [0.20, 0.80]
        v_inv = evaluate_prediction(
            ramo="counterfactual",
            expected_label="counterfactual",
            expected_input={"Airbag": "True"},
            expected_target_var="MedCost",
            expected_target_state="Thousand",
            expected_lower=0.20,
            expected_upper=0.80,
            predicted_text="The counterfactual bounds are [0.80, 0.20].",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_inv.overall_correct)
        self.assertFalse(v_inv.number_ok)
        self.assertEqual(v_inv.failure_category, "direct_invalid_interval")
        self.assertIsNone(v_inv.extracted_lower)
        self.assertIsNone(v_inv.extracted_upper)

        # P0-1c: Trailing confidence estimate must NOT overwrite the actual probability
        v_conf = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"DrivQuality": "Normal"},
            expected_target_var="Age",
            expected_target_state="Senior",
            expected_probability=0.95,
            predicted_text="The probability is 0.2117. The confidence estimate is 0.95.",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_conf.overall_correct)
        self.assertAlmostEqual(v_conf.extracted_probability or 0.0, 0.2117, places=4)

        # P0-1d: Bare [0, 1] range prose without actual estimate -> no number extracted
        v_range = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"DrivQuality": "Normal"},
            expected_target_var="Age",
            expected_target_state="Senior",
            expected_probability=1.0,
            predicted_text="Any valid probability lies in [0, 1].",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_range.overall_correct)
        self.assertEqual(v_range.failure_category, "direct_no_number")
        self.assertIsNone(v_range.extracted_probability)

        # P0-2: Tri-state NOT_APPLICABLE on C0 direct runs (never True!)
        self.assertIsNone(v_neg.label_ok)
        self.assertIsNone(v_neg.mapping_ok)
        self.assertIsNone(v_neg.tool_ok)
        self.assertEqual(v_neg.label_status, "NOT_APPLICABLE")
        self.assertEqual(v_neg.mapping_status, "NOT_APPLICABLE")
        self.assertEqual(v_neg.tool_status, "NOT_APPLICABLE")
        self.assertEqual(v_neg.oracle_version, ORACLE_VERSION)

    def test_external_audit_p0_counterfactual_estimands_pns_vs_conditional(self) -> None:
        net = load_bif_file(DEFAULT_BIF_PATH)
        eng = CausalEngine(net, prefer_pyagrum=False)
        pns = eng.pns_bounds("MedCost", "Thousand", "Airbag", "True")
        self.assertEqual(pns["estimand"], "PNS")
        self.assertIn("P(Y_x = y, Y_{x'} = y')", pns["estimand_formula"])
        self.assertGreaterEqual(pns["lower"], 0.0)
        self.assertLessEqual(pns["lower"], pns["upper"])
        self.assertLessEqual(pns["upper"], 1.0)

        # Dispatch with factual evidence computes conditional counterfactual P(Y_{x*}=y* | X=x, Y=y)
        cond_same = eng.conditional_counterfactual_bounds(
            target="MedCost",
            target_state="Thousand",
            cause="Airbag",
            counterfactual_cause_state="True",
            factual_cause_state="True",
            factual_target_state="Thousand",
        )
        self.assertEqual(cond_same["estimand"], "conditional_counterfactual")
        self.assertAlmostEqual(cond_same["lower"], 1.0, places=9)
        self.assertAlmostEqual(cond_same["upper"], 1.0, places=9)

        cond_diff = eng.counterfactual_bounds(
            target="MedCost",
            target_state="Thousand",
            cause="Airbag",
            cause_state="True",
            factual_cause_state="False",
            factual_target_state="TenThou",
        )
        self.assertEqual(cond_diff["estimand"], "conditional_counterfactual")
        self.assertGreaterEqual(cond_diff["lower"], 0.0)
        self.assertLessEqual(cond_diff["lower"], cond_diff["upper"])
        self.assertLessEqual(cond_diff["upper"], 1.0)

    def test_external_audit_p0_csv_import_rejects_missing_intervention_fallback(self) -> None:
        bif_text = (DATA_ROOT / "insurance" / "insurance_grafo.bif").read_text(encoding="utf-8")
        bad_csv = (
            "task_id,ramo,query,evidence_json,intervention_json,target_variable,target_state,"
            "expected_probability\n"
            'INT_BAD,inter,"If we force Airbag=True, what is P(MedCost=Thousand)?",'
            '"{""Airbag"": ""True""}",,MedCost,Thousand,0.75\n'
        )
        res = handle_certify({"bifText": bif_text, "csvText": bad_csv, "save": False})
        self.assertTrue(res["ok"])
        self.assertEqual(res.get("generatedTasksCount", 0), 0)
        issues = res.get("csvIssues") or []
        self.assertTrue(issues, f"Row with missing intervention_json on inter ramo must be rejected: {res}")
        self.assertIn("refusing to reinterpret evidence_json as do()", issues[0])

    def test_external_audit_p1_insurance_bif_sha256_matches_manifest(self) -> None:
        manifest = json.loads((DATA_ROOT / "insurance" / "manifest.json").read_text(encoding="utf-8"))
        for variant_key, filename in [
            ("base", "insurance_grafo.bif"),
            ("perturbata", "insurance_grafo_perturbato.bif"),
        ]:
            raw_sha = hashlib.sha256((DATA_ROOT / "insurance" / filename).read_bytes()).hexdigest()
            self.assertEqual(raw_sha, manifest["reti"][variant_key]["sha256"], f"SHA-256 mismatch for {filename}")
        csv_sha = hashlib.sha256((DATA_ROOT / "insurance" / "benchmark_161.csv").read_bytes()).hexdigest()
        self.assertEqual(csv_sha, manifest["benchmark_csv_sha256"])

        gitattributes = Path(__file__).resolve().parents[2] / ".gitattributes"
        self.assertTrue(gitattributes.exists(), ".gitattributes must exist to protect BIF/CSV bytes on Windows")
        ga_text = gitattributes.read_text(encoding="utf-8")
        self.assertIn("*.bif -text", ga_text)
        self.assertIn("mudilab_sut/data/**/*.csv -text", ga_text)

    def test_external_audit_round2_contradictory_numbers_and_intervals(self) -> None:
        # Valid + negative probability in same response must be rejected (never pick the valid one!)
        v_mix_prob = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"DrivQuality": "Normal"},
            expected_target_var="Age",
            expected_target_state="Senior",
            expected_probability=0.211749,
            predicted_text="The probability is 0.211749, but an alternative estimate is -0.211749.",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_mix_prob.overall_correct)
        self.assertFalse(v_mix_prob.number_ok)
        self.assertEqual(v_mix_prob.failure_category, "direct_invalid_probability")
        self.assertIsNone(v_mix_prob.extracted_probability)

        # Valid + inverted interval in same response must be rejected
        v_mix_iv = evaluate_prediction(
            ramo="counterfactual",
            expected_label="counterfactual",
            expected_input={"Airbag": "True"},
            expected_target_var="MedCost",
            expected_target_state="Thousand",
            expected_lower=0.20,
            expected_upper=0.80,
            predicted_text="The bounds are [0.20, 0.80], or alternatively [0.80, 0.20].",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_mix_iv.overall_correct)
        self.assertFalse(v_mix_iv.number_ok)
        self.assertEqual(v_mix_iv.failure_category, "direct_invalid_interval")
        self.assertIsNone(v_mix_iv.extracted_lower)
        self.assertIsNone(v_mix_iv.extracted_upper)

        # Two conflicting valid intervals in same response must also be rejected as contradictory
        v_conf_iv = evaluate_prediction(
            ramo="counterfactual",
            expected_label="counterfactual",
            expected_input={"Airbag": "True"},
            expected_target_var="MedCost",
            expected_target_state="Thousand",
            expected_lower=0.20,
            expected_upper=0.80,
            predicted_text="The bounds could be [0.20, 0.80] or [0.10, 0.50].",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_conf_iv.overall_correct)
        self.assertEqual(v_conf_iv.failure_category, "direct_invalid_interval")

    def test_diagnostic_error_and_line_metadata_not_extracted_as_probability(self) -> None:
        v_err = evaluate_prediction(
            ramo="coherence",
            expected_label="coherence",
            expected_input={"VehicleYear": "Older", "ThisCarCost": "Thousand"},
            expected_target_var="MedCost",
            expected_target_state="Thousand",
            expected_probability=0.987954,
            expected_decision="compatible",
            predicted_label="",
            predicted_text="Pre-tool validation failed: Unable to parse structured dictionary from output: invalid syntax (<unknown>, line 0)",
            tool_invoked=False,
            pre_tool_failure_category="grounding_parse_error",
            require_tool=True,
            require_label=True,
        )
        self.assertFalse(v_err.overall_correct)
        self.assertEqual(v_err.failure_category, "grounding_parse_error")
        self.assertIsNone(v_err.extracted_probability)
        self.assertIsNone(v_err.extracted_decision)

        v_line = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"DrivQuality": "Normal"},
            expected_target_var="Age",
            expected_target_state="Senior",
            expected_probability=0.0,
            predicted_text="Parse error at line 0, column 1: no probability estimate available.",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_line.overall_correct)
        self.assertEqual(v_line.failure_category, "direct_no_number")
        self.assertIsNone(v_line.extracted_probability)

    def test_malformed_predicted_input_types_and_socioeconomic_status_regression(self) -> None:
        # 1. Non-dict predicted_input (e.g. stringified JSON from Track A small LLM) must NOT raise AttributeError
        v_str = evaluate_prediction(
            ramo="inter",
            expected_label="intervention",
            expected_input={"CarValue": "TenThou"},
            expected_target_var="Theft",
            expected_target_state="True",
            expected_probability=0.001669,
            predicted_label="intervention",
            predicted_input='{"CarValue": "TenThou"}',  # type: ignore[arg-type]
            predicted_target_var="Theft",
            predicted_target_state="True",
            tool_invoked=True,
            tool_error="Field 'input' must be an object/dictionary.",
            pre_tool_failure_category="grounding_parse_error",
            require_tool=True,
        )
        self.assertFalse(v_str.overall_correct)
        self.assertFalse(v_str.mapping_ok)
        self.assertEqual(v_str.failure_category, "grounding_parse_error")

        # 2. Nested dict value inside predicted_input must NOT raise AttributeError
        v_nested = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"Age": "Senior"},
            expected_target_var="Accident",
            expected_target_state="None",
            expected_probability=0.5,
            predicted_label="backward_reasoning",
            predicted_input={"Age": {"value": "Senior"}},  # type: ignore[dict-item]
            predicted_target_var="Accident",
            predicted_target_state="None",
            tool_invoked=True,
            tool_error="Invalid state",
            pre_tool_failure_category="grounding_invalid_state",
            require_tool=True,
        )
        self.assertFalse(v_nested.overall_correct)
        self.assertFalse(v_nested.mapping_ok)
        self.assertEqual(v_nested.failure_category, "grounding_invalid_state")

        # 3. Domain phrase 'socio-economic status ... is 0.' must still extract 0.0 (not filtered as HTTP/exit status)
        v_status = evaluate_prediction(
            ramo="cond_prob",
            expected_label="backward_reasoning",
            expected_input={"OtherCar": "True"},
            expected_target_var="SocioEcon",
            expected_target_state="Wealthy",
            expected_probability=0.01364,
            predicted_text="Given that the household owns another car, the probability that the socio-economic status is wealthy is 0.",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_status.overall_correct)
        self.assertEqual(v_status.extracted_probability, 0.0)
        self.assertEqual(v_status.failure_category, "direct_numeric_hallucination")

    def test_unified_0005_c0_tolerance_and_deep_pretool_schema_sanitization(self) -> None:
        net = load_bif_file(DEFAULT_BIF_PATH)
        # 1. C0 zero-guess within old 0.005 tol (diff=0.00167) MUST fail under unified 0.0005 tol
        v_c0_zero = evaluate_prediction(
            ramo="inter",
            expected_label="intervention",
            expected_input={"CarValue": "TenThou"},
            expected_target_var="Theft",
            expected_target_state="True",
            expected_probability=0.001669,
            predicted_text="The probability of the car being stolen is 0.0000.",
            require_tool=False,
            require_label=False,
        )
        self.assertFalse(v_c0_zero.overall_correct)
        self.assertEqual(v_c0_zero.tolerance_used, 0.0005)
        self.assertEqual(v_c0_zero.failure_category, "direct_numeric_hallucination")

        # 2. Qwen3-0.6B schema-echoed nested dict inside input_vars or output_var/output_val MUST be rejected as grounding_parse_error
        res_nested_in = cau_inference(
            label="backward_reasoning",
            input_vars={"DrivQuality": {"description": "Map", "type": "object"}},  # type: ignore[dict-item]
            output_var="Age",
            output_val="Senior",
            network=net,
        )
        self.assertFalse(res_nested_in["ok"])
        self.assertEqual(res_nested_in["failure_category"], "grounding_parse_error")

        res_nested_out = cau_inference(
            label="backward_reasoning",
            input_vars={"DrivQuality": "Normal"},
            output_var={"var": "Age"},  # type: ignore[arg-type]
            output_val={"state": "Senior"},  # type: ignore[arg-type]
            network=net,
        )
        self.assertFalse(res_nested_out["ok"])
        self.assertEqual(res_nested_out["failure_category"], "grounding_parse_error")

    def test_insurance_3_level_difficulty_classification(self) -> None:
        from mudilab_sut.fixed_core.api_bridge import handle_catalog, handle_suite_detail

        cat = handle_catalog()
        ins_summary = next(s for s in cat["suites"] if s["suiteId"] == "insurance_161")
        self.assertEqual(ins_summary["difficultyCounts"], {"L1_easy": 37, "L2_medium": 86, "L3_hard": 38})

        detail = handle_suite_detail("insurance_161")
        self.assertEqual(len(detail["tasks"]), 161)
        self.assertEqual(detail["difficultyCounts"], {"L1_easy": 37, "L2_medium": 86, "L3_hard": 38})
        for t in detail["tasks"]:
            self.assertIn(t["difficulty"], ("L1_easy", "L2_medium", "L3_hard"))
            self.assertIn(t["difficultyLabel"], ("L1 Facile", "L2 Medio", "L3 Difficile"))
            self.assertIsInstance(t["difficultyScore"], int)
            self.assertTrue(t["difficultyReasons"])

    def test_b4_pgmpy_sandbox_security_and_syntax_errors(self) -> None:
        from mudilab_sut.fixed_core.pgmpy_sandbox import (
            execute_b4_pgmpy_script,
            extract_python_code_from_llm,
        )

        # 1. Strips <think> blocks and markdown code fences cleanly
        raw_wrapped = (
            "<think>Let me write pgmpy code first.</think>\n"
            "```python\n"
            "from pgmpy.readwrite import BIFReader\n"
            "print('ok')\n"
            "```"
        )
        self.assertEqual(
            extract_python_code_from_llm(raw_wrapped),
            "from pgmpy.readwrite import BIFReader\nprint('ok')",
        )

        # 2. Disallowed imports and builtins must be blocked before execution
        dangerous_snippets = [
            "import os\nprint(os.listdir('.'))",
            "from subprocess import run\nrun(['ls'])",
            "f = open('/etc/passwd', 'r')",
            "x = eval('1 + 1')",
            "x = ().__class__.__mro__",
        ]
        for snippet in dangerous_snippets:
            res = execute_b4_pgmpy_script(raw_code=snippet, bif_path=DEFAULT_BIF_PATH)
            self.assertFalse(res["ok"], f"Dangerous snippet unexpectedly succeeded: {snippet}")
            self.assertEqual(res["securityCheck"], "REJECTED")
            self.assertEqual(res["failureCategory"], "codegen_security_rejected")

        # 3. Syntax errors and empty scripts return codegen_syntax_error
        for bad_syntax in ["", "def broken("]:
            res = execute_b4_pgmpy_script(raw_code=bad_syntax, bif_path=DEFAULT_BIF_PATH)
            self.assertFalse(res["ok"])
            self.assertEqual(res["failureCategory"], "codegen_syntax_error")

        # 4. Runtime errors (invalid node/state) return codegen_runtime_error
        bad_runtime = (
            "from mudilab_pgmpy_helper import load_certified_model, compute_cond_prob, emit_result\n"
            "m = load_certified_model()\n"
            "r = compute_cond_prob(m, 'UnknownNode', 'Senior', {'DrivQuality': 'Normal'})\n"
            "emit_result(r)\n"
        )
        res_rt = execute_b4_pgmpy_script(raw_code=bad_runtime, bif_path=DEFAULT_BIF_PATH)
        self.assertFalse(res_rt["ok"])
        self.assertEqual(res_rt["failureCategory"], "codegen_runtime_error")

    def test_b4_pgmpy_sandbox_all_4_branches_and_bif_confinement(self) -> None:
        from mudilab_sut.fixed_core.api_bridge import handle_execute_pgmpy_script
        from mudilab_sut.fixed_core.pgmpy_sandbox import execute_b4_pgmpy_script

        # 1. Branch 1 (cond_prob) using vanilla pgmpy VariableElimination + get_value
        code_cond_vanilla = (
            "from pgmpy.readwrite import BIFReader\n"
            "from pgmpy.inference import VariableElimination\n"
            "reader = BIFReader('insurance_grafo.bif')\n"
            "model = reader.get_model()\n"
            "infer = VariableElimination(model)\n"
            "q = infer.query(variables=['Age'], evidence={'DrivQuality': 'Normal'})\n"
            "p = q.get_value(Age='Senior')\n"
            "print(f'P(Age=Senior | DrivQuality=Normal) = {p:.6f}')\n"
        )
        res_cond = execute_b4_pgmpy_script(raw_code=code_cond_vanilla, bif_path=DEFAULT_BIF_PATH)
        self.assertTrue(res_cond["ok"], f"Vanilla cond_prob failed: {res_cond}")
        self.assertEqual(res_cond["predictedLabel"], "backward_reasoning")
        self.assertEqual(res_cond["predictedTargetVar"], "Age")
        self.assertEqual(res_cond["predictedTargetState"], "Senior")
        self.assertAlmostEqual(float(res_cond["probability"]), 0.211749419, places=5)

        # 2. Branch 2 (inter) via helper and vanilla CausalInference
        code_inter = (
            "from mudilab_pgmpy_helper import load_certified_model, compute_intervention, emit_result\n"
            "m = load_certified_model()\n"
            "r = compute_intervention(m, 'Theft', 'True', {'CarValue': 'TenThou'})\n"
            "emit_result(r)\n"
        )
        res_inter = execute_b4_pgmpy_script(raw_code=code_inter, bif_path=DEFAULT_BIF_PATH)
        self.assertTrue(res_inter["ok"], f"Intervention failed: {res_inter}")
        self.assertEqual(res_inter["predictedLabel"], "intervention")
        self.assertAlmostEqual(float(res_inter["probability"]), 0.001669, places=4)

        code_inter_vanilla = (
            "from pgmpy.readwrite import BIFReader\n"
            "from pgmpy.inference import CausalInference\n"
            "model = BIFReader('insurance_grafo.bif').get_model()\n"
            "q = CausalInference(model).query(variables=['Theft'], do={'CarValue': 'TenThou'})\n"
            "print(q.get_value(Theft='True'))\n"
        )
        res_inter_v = execute_b4_pgmpy_script(raw_code=code_inter_vanilla, bif_path=DEFAULT_BIF_PATH)
        self.assertTrue(res_inter_v["ok"], f"Vanilla CausalInference failed: {res_inter_v}")
        self.assertEqual(res_inter_v["predictedLabel"], "intervention")
        self.assertAlmostEqual(float(res_inter_v["probability"]), 0.001669, places=4)

        # 3. Branch 3 (coherence)
        code_coh = (
            "from mudilab_pgmpy_helper import load_certified_model, compute_coherence, emit_result\n"
            "m = load_certified_model()\n"
            "r = compute_coherence(m, 'CarValue', 'FiveThou', {'ThisCarCost': 'TenThou'})\n"
            "emit_result(r)\n"
        )
        res_coh = execute_b4_pgmpy_script(raw_code=code_coh, bif_path=DEFAULT_BIF_PATH)
        self.assertTrue(res_coh["ok"], f"Coherence failed: {res_coh}")
        self.assertEqual(res_coh["predictedLabel"], "coherence")
        self.assertEqual(res_coh["decision"], "compatible")
        self.assertAlmostEqual(float(res_coh["probability"]), 0.668778, places=4)

        # 4. Branch 4 (counterfactual Tian-Pearl bounds)
        code_cf = (
            "from mudilab_pgmpy_helper import load_certified_model, compute_counterfactual_pns, emit_result\n"
            "m = load_certified_model()\n"
            "r = compute_counterfactual_pns(m, 'MedCost', 'Thousand', 'Airbag', 'True')\n"
            "emit_result(r)\n"
        )
        res_cf = execute_b4_pgmpy_script(raw_code=code_cf, bif_path=DEFAULT_BIF_PATH)
        self.assertTrue(res_cf["ok"], f"Counterfactual failed: {res_cf}")
        self.assertEqual(res_cf["predictedLabel"], "counterfactual")
        expected_pns = CausalEngine(load_bif_file(DEFAULT_BIF_PATH), prefer_pyagrum=False).pns_bounds(
            "MedCost", "Thousand", "Airbag", "True"
        )
        self.assertAlmostEqual(float(res_cf["lower"]), expected_pns["lower"], places=5)
        self.assertAlmostEqual(float(res_cf["upper"]), expected_pns["upper"], places=5)

        # 5. Path confinement anti-memorization test: requesting 'insurance_grafo.bif' on PERTURBED variant
        # MUST read the perturbed .bif and match perturbed CausalEngine posterior
        res_pert = handle_execute_pgmpy_script({
            "suiteId": "insurance_161",
            "networkVariant": "perturbed",
            "code": code_cond_vanilla,
        })
        self.assertTrue(res_pert["ok"], f"Perturbed confinement execution failed: {res_pert}")
        pert_net = load_bif_file(DATA_ROOT / "insurance" / "insurance_grafo_perturbato.bif")
        pert_prob = CausalEngine(pert_net, prefer_pyagrum=False).posterior(
            "Age", {"DrivQuality": "Normal"}
        )["Senior"]
        self.assertAlmostEqual(float(res_pert["probability"]), pert_prob, places=5)
        self.assertNotEqual(round(float(res_pert["probability"]), 4), round(float(res_cond["probability"]), 4))

    def test_b5_schema_linking_and_symbolic_semantic_verifier(self) -> None:
        import csv
        from mudilab_sut.fixed_core.api_bridge import (
            handle_normalize_and_infer,
            handle_prepare_b5_context,
        )
        from mudilab_sut.fixed_core.semantic_verifier import (
            prepare_b5_context,
            verify_semantic_invariants,
        )

        net = load_bif_file(DEFAULT_BIF_PATH)

        # 1. Flat GBNF schema: reasoning FIRST, exact node enum, no anyOf/oneOf/$ref
        coh02_query = (
            "Given that the driver is not a good student, that the car has an antilock braking system, "
            "and that the driver is an adult, is it coherent that the driving skill is normal?"
        )
        ctx = prepare_b5_context(coh02_query, net)
        self.assertTrue(ctx["ok"])
        schema = ctx["jsonSchema"]
        schema_str = json.dumps(schema)
        self.assertNotIn("anyOf", schema_str)
        self.assertNotIn("oneOf", schema_str)
        self.assertNotIn("$ref", schema_str)
        self.assertEqual(schema["required"][0], "reasoning")
        self.assertEqual(schema["properties"]["target_var"]["enum"], list(net.node_order))
        self.assertEqual(
            schema["properties"]["input_pairs"]["items"]["properties"]["var"]["enum"],
            list(net.node_order),
        )
        linked_names = [n["name"] for n in ctx["linkedNodes"]]
        self.assertIn("GoodStudent", linked_names)
        self.assertIn("Antilock", linked_names)

        # 2. normalize_translation supports flat B5 payload (input_pairs + target_var/target_state)
        raw_b5 = json.dumps({
            "reasoning": "Good student -> GoodStudent=False, antilock -> Antilock=True, adult -> Age=Adult.",
            "label": "coherence",
            "input_pairs": [
                {"var": "GoodStudent", "state": "False"},
                {"var": "Antilock", "state": "True"},
                {"var": "Age", "state": "Adult"},
            ],
            "target_var": "DrivingSkill",
            "target_state": "Normal",
        })
        tr = normalize_translation(raw_b5, net)
        self.assertTrue(tr.ok, f"B5 flat payload failed normalization: {tr.errors}")
        self.assertEqual(tr.canonical_label, "coherence")
        self.assertEqual(tr.input_vars, {"GoodStudent": "False", "Antilock": "True", "Age": "Adult"})
        self.assertEqual(tr.output_var, "DrivingSkill")
        self.assertEqual(tr.output_val, "Normal")

        # 3. Symbolic verifier catches COH02 lexical substitution & evidence arity shortfall
        chk_sub = verify_semantic_invariants(
            query=coh02_query,
            canonical_label="coherence",
            input_vars={"DrivingSkill": "SubStandard", "Antilock": "True", "Age": "Adult"},
            output_var="DrivingSkill",
            output_val="Normal",
            net=net,
        )
        self.assertFalse(chk_sub["ok"])
        self.assertTrue(any("lexical_anchor_missing" in w for w in chk_sub["warnings"]))

        chk_arity = verify_semantic_invariants(
            query="Given that the car has an airbag and that the car has an antilock braking system, what is the probability that the accident is severe?",
            canonical_label="backward_reasoning",
            input_vars={"Airbag": "True"},
            output_var="Accident",
            output_val="Severe",
            net=net,
        )
        self.assertFalse(chk_arity["ok"])
        self.assertTrue(any("evidence_arity_shortfall" in w for w in chk_arity["warnings"]))

        # 4. Zero false positives across ALL 161 Insurance ground-truth rows & 40/40 CF flip recall
        label_map = {
            "cond_prob": "backward_reasoning",
            "inter": "intervention",
            "coherence": "coherence",
            "counterfactual": "counterfactual",
        }
        with (DATA_ROOT / "insurance" / "benchmark_161.csv").open(encoding="utf-8") as fh:
            rows = list(csv.DictReader(fh))
        self.assertEqual(len(rows), 161)
        cf_count = 0
        for row in rows:
            ramo = row["ramo"]
            inp = json.loads(row["intervention_json"] or "{}") if ramo in ("inter", "counterfactual") else json.loads(row["evidence_json"] or "{}")
            chk_gt = verify_semantic_invariants(
                query=row["query"],
                canonical_label=label_map[ramo],
                input_vars=inp,
                output_var=row["target_variable"],
                output_val=row["target_state"],
                net=net,
            )
            self.assertTrue(chk_gt["ok"], f"Unexpected false positive on {row['task_id']}: {chk_gt['warnings']}")
            if ramo == "counterfactual" and len(inp) == 1:
                cf_count += 1
                k, v = next(iter(inp.items()))
                flipped = next(s for s in net.nodes[k].states if s != v)
                chk_flip = verify_semantic_invariants(
                    query=row["query"],
                    canonical_label="counterfactual",
                    input_vars={k: flipped},
                    output_var=row["target_variable"],
                    output_val=row["target_state"],
                    net=net,
                )
                self.assertTrue(
                    any("counterfactual_hypothetical_flip" in w for w in chk_flip["warnings"]),
                    f"Missed counterfactual flip on {row['task_id']} ({k}: {v} -> {flipped})",
                )
        self.assertEqual(cf_count, 40)

        # 5. API bridge handlers: prepare_b5_context & normalize_and_infer with runSemanticVerify=True
        bridge_ctx = handle_prepare_b5_context({
            "suiteId": "insurance_161",
            "networkVariant": "base",
            "query": coh02_query,
        })
        self.assertTrue(bridge_ctx["ok"])
        self.assertIn("GoodStudent", bridge_ctx["linkingBlock"])

        cf02_query = (
            "We observed that the car has an airbag and that the cushioning is good. "
            "What would the probability that the cushioning is good be if the world had been such that the car has no airbag?"
        )
        bridge_bad_cf = handle_normalize_and_infer({
            "suiteId": "insurance_161",
            "networkVariant": "base",
            "query": cf02_query,
            "runSemanticVerify": True,
            "rawPayload": json.dumps({
                "reasoning": "Airbag counterfactual flipped accidentally.",
                "label": "counterfactual",
                "input_pairs": [{"var": "Airbag", "state": "False"}],
                "target_var": "Cushioning",
                "target_state": "Good",
            }),
        })
        self.assertTrue(bridge_bad_cf["ok"])
        self.assertEqual(bridge_bad_cf["reasoningSummary"], "Airbag counterfactual flipped accidentally.")
        self.assertFalse(bridge_bad_cf["semanticCheck"]["ok"])
        self.assertTrue(any("counterfactual_hypothetical_flip" in w for w in bridge_bad_cf["semanticCheck"]["warnings"]))

    def test_b5_checks_5_6_and_llguidance_lark_grammar(self) -> None:
        from mudilab_sut.fixed_core.api_bridge import (
            handle_normalize_and_infer,
            handle_prepare_b5_context,
        )
        from mudilab_sut.fixed_core.semantic_verifier import (
            build_b5_llguidance_lark_grammar,
            verify_semantic_invariants,
        )

        # 1. Dynamic coupled Lark grammar across Insurance (27 nodes), Asia (8 nodes), Sachs (11 nodes)
        for rel_bif in [
            DATA_ROOT / "insurance" / "insurance_grafo.bif",
            DATA_ROOT / "bnlearn" / "asia.bif",
            DATA_ROOT / "bnlearn" / "sachs.bif",
        ]:
            net_i = load_bif_file(rel_bif)
            lark = build_b5_llguidance_lark_grammar(net_i)
            self.assertIn('start: "{\\"reasoning\\":\\"" REASONING', lark)
            self.assertIn("pair_list:", lark)
            self.assertIn("pair:", lark)
            self.assertIn("target:", lark)
            for idx, node_name in enumerate(net_i.node_order):
                self.assertIn(f"pair_{idx}:", lark)
                self.assertIn(f"target_{idx}:", lark)
                self.assertIn(node_name, lark)
                for st in net_i.nodes[node_name].states:
                    self.assertIn(f'"{st}"', lark)

        ctx_bridge = handle_prepare_b5_context({
            "suiteId": "insurance_161",
            "networkVariant": "base",
            "query": "If we set the repair cost for the other car to a thousand dollars, what is the probability that the total property cost is ten thousand dollars?",
        })
        self.assertTrue(ctx_bridge["ok"])
        self.assertIn("pair_0:", ctx_bridge["llguidanceGrammar"])

        # 2. Check 5 (extra_ungrounded_variable): catches INT02 hallucinated Theft=False without false positive on clean INT02
        net = load_bif_file(DEFAULT_BIF_PATH)
        int02_query = (
            "If we intervene so that the repair cost for the other car is a thousand dollars, "
            "what is the probability that the total property cost is ten thousand dollars?"
        )
        chk_halluc = verify_semantic_invariants(
            query=int02_query,
            canonical_label="intervention",
            input_vars={"OtherCarCost": "Thousand", "Theft": "False"},
            output_var="PropCost",
            output_val="TenThou",
            net=net,
        )
        self.assertFalse(chk_halluc["ok"])
        self.assertTrue(chk_halluc["needsRepair"])
        self.assertTrue(
            any("extra_ungrounded_variable:" in w and "'Theft'" in w for w in chk_halluc["warnings"]),
            f"Expected extra_ungrounded_variable for Theft, got: {chk_halluc['warnings']}",
        )

        chk_clean = verify_semantic_invariants(
            query=int02_query,
            canonical_label="intervention",
            input_vars={"OtherCarCost": "Thousand"},
            output_var="PropCost",
            output_val="TenThou",
            net=net,
        )
        self.assertTrue(chk_clean["ok"], f"Clean INT02 must not trigger warnings: {chk_clean}")

        # 3. Check 6a (target_in_input_conflict)
        chk_overlap = verify_semantic_invariants(
            query="Given that the car has an airbag, what is the probability that the medical cost is a thousand dollars?",
            canonical_label="backward_reasoning",
            input_vars={"Airbag": "True", "MedCost": "TenThou"},
            output_var="MedCost",
            output_val="Thousand",
            net=net,
        )
        self.assertFalse(chk_overlap["ok"])
        self.assertTrue(
            any("target_in_input_conflict:" in w and "'MedCost'" in w for w in chk_overlap["warnings"]),
            f"Expected target_in_input_conflict for MedCost, got: {chk_overlap['warnings']}",
        )

        # 4. Check 6b (duplicate_or_conflicting_evidence via api_bridge raw_input_pairs extraction)
        bridge_dup = handle_normalize_and_infer({
            "suiteId": "insurance_161",
            "networkVariant": "base",
            "query": "Given that the car has an airbag, what is the probability that the medical cost is a thousand dollars?",
            "runSemanticVerify": True,
            "rawPayload": json.dumps({
                "reasoning": "Airbag conflicting duplicate test.",
                "label": "backward_reasoning",
                "input_pairs": [
                    {"var": "Airbag", "state": "True"},
                    {"var": "Airbag", "state": "False"},
                ],
                "target_var": "MedCost",
                "target_state": "Thousand",
            }),
        })
        self.assertTrue(bridge_dup["ok"])
        self.assertFalse(bridge_dup["semanticCheck"]["ok"])
        self.assertTrue(
            any("duplicate_or_conflicting_evidence:" in w and "'Airbag'" in w for w in bridge_dup["semanticCheck"]["warnings"]),
            f"Expected duplicate_or_conflicting_evidence warning, got: {bridge_dup['semanticCheck']}",
        )

        # 5. Check 4 PNS detection (SACHS_CF01) & Check 7 coherence role-swap guard (ASIA_COH01, SACHS_COH01)
        net_asia = load_bif_file(DATA_ROOT / "bnlearn" / "asia.bif")
        net_sachs = load_bif_file(DATA_ROOT / "bnlearn" / "sachs.bif")

        pns_query = (
            "Compute the Tian-Pearl Probability of Necessity and Sufficiency (PNS) bounds "
            "that Erk phosphorylation is LOW (rather than Erk phosphorylation is AVG) "
            "is both necessary and sufficient for Akt phosphorylation is LOW."
        )
        chk_pns = verify_semantic_invariants(
            query=pns_query,
            canonical_label="intervention",
            input_vars={"Erk": "LOW"},
            output_var="Akt",
            output_val="LOW",
            net=net_sachs,
        )
        self.assertFalse(chk_pns["ok"])
        self.assertTrue(
            any("branch_marker_conflict:" in w for w in chk_pns["warnings"]),
            f"Expected branch_marker_conflict on PNS query, got: {chk_pns}",
        )

        coh_asia_q = (
            "Are the conditions compatible when the chest X-ray is positive "
            "and we test whether the patient did not visit Asia?"
        )
        chk_swap_asia = verify_semantic_invariants(
            query=coh_asia_q,
            canonical_label="coherence",
            input_vars={"asia": "no"},
            output_var="xray",
            output_val="yes",
            net=net_asia,
        )
        self.assertFalse(chk_swap_asia["ok"])
        self.assertTrue(
            any("target_evidence_role_swap:" in w for w in chk_swap_asia["warnings"]),
            f"Expected target_evidence_role_swap on swapped ASIA_COH01, got: {chk_swap_asia}",
        )

        chk_clean_asia = verify_semantic_invariants(
            query=coh_asia_q,
            canonical_label="coherence",
            input_vars={"xray": "yes"},
            output_var="asia",
            output_val="no",
            net=net_asia,
        )
        self.assertTrue(chk_clean_asia["ok"], f"Clean ASIA_COH01 must pass: {chk_clean_asia}")

        # Regression: Asia 'either=no' uses "neither tuberculosis nor lung cancer" and must NOT false-positive on 'tub'
        chk_neither_asia = verify_semantic_invariants(
            query="Given that the patient has neither tuberculosis nor lung cancer, how likely is it that the patient recently visited Asia?",
            canonical_label="backward_reasoning",
            input_vars={"either": "no"},
            output_var="asia",
            output_val="yes",
            net=net_asia,
        )
        self.assertTrue(chk_neither_asia["ok"], f"Clean Asia either=no must not trigger tub false positive: {chk_neither_asia}")

        chk_real_tub_miss = verify_semantic_invariants(
            query="Given that the patient does not have tuberculosis, how likely is it that the patient recently visited Asia?",
            canonical_label="backward_reasoning",
            input_vars={"either": "no"},
            output_var="asia",
            output_val="yes",
            net=net_asia,
        )
        self.assertFalse(chk_real_tub_miss["ok"])
        self.assertTrue(
            any("lexical_anchor_missing:" in w and "'tub'" in w for w in chk_real_tub_miss["warnings"]),
            f"Direct tuberculosis mention mapped to 'either' must still warn on 'tub': {chk_real_tub_miss}",
        )

        # Zero false positives across all Asia & Sachs ground-truth tasks
        for bn_file, bn_net in [
            (DATA_ROOT / "bnlearn" / "asia_benchmark.json", net_asia),
            (DATA_ROOT / "bnlearn" / "sachs_benchmark.json", net_sachs),
        ]:
            bn_data = json.loads(bn_file.read_text(encoding="utf-8"))
            for row in bn_data.get("tasks", []):
                lbl_map = {
                    "cond_prob": "backward_reasoning",
                    "inter": "intervention",
                    "coherence": "coherence",
                    "counterfactual": "counterfactual",
                }
                inp = row.get("intervention") or row.get("evidence") or {}
                chk_row = verify_semantic_invariants(
                    query=row["query"],
                    canonical_label=lbl_map[row["ramo"]],
                    input_vars=inp,
                    output_var=row["target_variable"],
                    output_val=row["target_state"],
                    net=bn_net,
                    contrast_state=row.get("contrast_state"),
                )
                self.assertTrue(chk_row["ok"], f"Unexpected false positive on {row['task_id']}: {chk_row}")

    def test_li_pearl_2024_nonbinary_pns_bounds_and_fail_closed(self) -> None:
        from mudilab_sut.fixed_core.independent_certifier import solve_li_pearl_pns_lp
        from mudilab_sut.fixed_core.semantic_verifier import verify_semantic_invariants
        from mudilab_sut.fixed_core.pgmpy_sandbox import execute_b4_pgmpy_script

        sachs_bif = DATA_ROOT / "bnlearn" / "sachs.bif"
        net_sachs = load_bif_file(sachs_bif)
        eng_sachs = CausalEngine(net_sachs, prefer_pyagrum=False)

        # 1. Fail-closed when alt_cause_state is omitted on a 3-state Sachs variable
        with self.assertRaises(ValueError):
            eng_sachs.pns_bounds("Erk", "LOW", "Mek", "LOW")

        # 2. Explicit pairwise Li & Pearl (2024) matches exact 2-phase Simplex LP to machine precision
        b_pair = eng_sachs.pns_bounds("Erk", "LOW", "Mek", "LOW", alt_cause_state="AVG")
        self.assertEqual(b_pair["estimand"], "PNS_nonbinary_pairwise")
        self.assertEqual(b_pair["alt_cause_state"], "AVG")
        lp_lo, lp_hi = solve_li_pearl_pns_lp(
            p_x1_y=b_pair["p_xy"],
            p_x1_noy=b_pair["p_x_noy"],
            p_x0_y=b_pair["p_nox_y"],
            p_x0_noy=b_pair["p_nox_noy"],
            p_other_x=b_pair["p_other_x"],
            p_yx1=b_pair["p_yx1"],
            p_yx0=b_pair["p_yx0"],
        )
        self.assertAlmostEqual(b_pair["lower"], lp_lo, places=10)
        self.assertAlmostEqual(b_pair["upper"], lp_hi, places=10)

        # 3. Pairwise (LOW vs AVG) differs from explicit opt-in one-vs-rest (LOW vs {AVG, HIGH})
        b_ovr = eng_sachs.pns_bounds("Erk", "LOW", "Mek", "LOW", allow_one_vs_rest=True)
        self.assertEqual(b_ovr["estimand"], "PNS_one_vs_rest")
        self.assertGreater(
            max(abs(b_pair["lower"] - b_ovr["lower"]), abs(b_pair["upper"] - b_ovr["upper"])),
            1e-3,
            "Pairwise Li-Pearl contrast and one-vs-rest collapse should differ on 3-state Sachs Mek->Erk",
        )

        # 4. Binary cause reduces identically to Tian & Pearl (2000) Eq. 17 without needing alt_cause_state
        net_asia = load_bif_file(DATA_ROOT / "bnlearn" / "asia.bif")
        eng_asia = CausalEngine(net_asia, prefer_pyagrum=False)
        b_bin_auto = eng_asia.pns_bounds("dysp", "yes", "smoke", "yes")
        b_bin_expl = eng_asia.pns_bounds("dysp", "yes", "smoke", "yes", alt_cause_state="no")
        self.assertEqual(b_bin_auto["estimand"], "PNS")
        self.assertAlmostEqual(b_bin_auto["lower"], b_bin_expl["lower"], places=12)
        self.assertAlmostEqual(b_bin_auto["upper"], b_bin_expl["upper"], places=12)

        # 5. cau_inference end-to-end with contrast_state on Sachs (and fail-closed without it)
        res_fail = cau_inference(
            label="counterfactual",
            input_vars={"Mek": "LOW"},
            output_var="Erk",
            output_val="LOW",
            network=net_sachs,
        )
        self.assertFalse(res_fail["ok"])

        res_ok = cau_inference(
            label="counterfactual",
            input_vars={"Mek": "LOW"},
            output_var="Erk",
            output_val="LOW",
            contrast_state="AVG",
            network=net_sachs,
        )
        self.assertTrue(res_ok["ok"], f"Expected OK with contrast_state='AVG', got: {res_ok}")
        self.assertEqual(res_ok["estimand"], "PNS_nonbinary_pairwise")
        self.assertEqual(res_ok["normalized_contrast_state"], "AVG")
        self.assertAlmostEqual(res_ok["lower"], b_pair["lower"], places=10)
        self.assertAlmostEqual(res_ok["upper"], b_pair["upper"], places=10)

        # 6. Check 8 semantic invariant catches missing and mismatched contrast_state on Sachs
        sachs_q = (
            "Compute the Li-Pearl non-binary Probability of Necessity and Sufficiency (PNS) bounds "
            "that Mek phosphorylation is LOW (rather than Mek phosphorylation is AVG) "
            "is both necessary and sufficient for Erk phosphorylation is LOW."
        )
        chk_missing = verify_semantic_invariants(
            query=sachs_q,
            canonical_label="counterfactual",
            input_vars={"Mek": "LOW"},
            output_var="Erk",
            output_val="LOW",
            net=net_sachs,
            contrast_state=None,
        )
        self.assertFalse(chk_missing["ok"])
        self.assertTrue(any("nonbinary_contrast_state_missing" in w for w in chk_missing["warnings"]))

        chk_wrong = verify_semantic_invariants(
            query=sachs_q,
            canonical_label="counterfactual",
            input_vars={"Mek": "LOW"},
            output_var="Erk",
            output_val="LOW",
            net=net_sachs,
            contrast_state="HIGH",
        )
        self.assertFalse(chk_wrong["ok"])
        self.assertTrue(any("nonbinary_contrast_state_mismatch" in w for w in chk_wrong["warnings"]))

        # 7. Evaluator catches wrong contrast_state inside mapping_ok
        v_bad_cs = evaluate_prediction(
            ramo="counterfactual",
            expected_label="counterfactual",
            expected_input={"Mek": "LOW"},
            expected_target_var="Erk",
            expected_target_state="LOW",
            expected_contrast_state="AVG",
            expected_lower=b_pair["lower"],
            expected_upper=b_pair["upper"],
            predicted_label="counterfactual",
            predicted_input={"Mek": "LOW"},
            predicted_target_var="Erk",
            predicted_target_state="LOW",
            predicted_contrast_state="HIGH",
            predicted_lower=b_pair["lower"],
            predicted_upper=b_pair["upper"],
            tool_invoked=True,
        )
        self.assertFalse(v_bad_cs.overall_correct)
        self.assertFalse(v_bad_cs.mapping_ok)

        # 8. B4 pgmpy sandbox supports alt_cause_state for Li & Pearl non-binary PNS
        code = (
            "from mudilab_pgmpy_helper import load_certified_model, compute_counterfactual_pns\n"
            "m = load_certified_model()\n"
            "res = compute_counterfactual_pns(m, 'Erk', 'LOW', 'Mek', 'LOW', alt_cause_state='AVG')\n"
            "print(res['answer'])\n"
        )
        sb = execute_b4_pgmpy_script(raw_code=code, bif_path=sachs_bif)
        self.assertTrue(sb["ok"], f"B4 sandbox failed: {sb}")
        self.assertEqual(sb["predictedContrastState"], "AVG")
        self.assertAlmostEqual(sb["lower"], b_pair["lower"], places=6)
        self.assertAlmostEqual(sb["upper"], b_pair["upper"], places=6)

    def test_independent_multi_engine_oracle_certification(self) -> None:
        import os
        import sys
        import types
        from unittest.mock import patch
        from mudilab_sut.fixed_core.independent_certifier import (
            _try_import_pyagrum,
            certify_all_suites,
            verify_bnlearn_manifest,
        )

        # Regression guard: pyAgrum >= 2.0 (e.g. 3.5.1) exposes lowercase `pyagrum`.
        sentinel_pyagrum = types.ModuleType("pyagrum")
        with patch.dict(sys.modules, {"pyagrum": sentinel_pyagrum, "pyAgrum": None}):
            self.assertIs(_try_import_pyagrum(), sentinel_pyagrum)

        require_ext = os.environ.get("NCAS_REQUIRE_EXTERNAL_ORACLES") == "1"
        manifest = verify_bnlearn_manifest()
        self.assertTrue(manifest["ok"], f"bnlearn manifest failed: {manifest}")
        self.assertEqual(manifest["checked_files"], 6)

        report = certify_all_suites(
            ["asia_bnlearn", "sachs_bnlearn"],
            require_external=require_ext,
        )
        self.assertTrue(report["all_certified"], f"Independent certification failed: {report}")
        for sid in ("asia_bnlearn", "sachs_bnlearn"):
            srep = report["suites"][sid]
            self.assertEqual(srep["tasks_checked"], 24)
            self.assertIn("exact_ve", srep["engines_verified"])
            self.assertIn("full_joint_enum", srep["engines_verified"])
            if require_ext:
                self.assertIn("pgmpy", srep["engines_verified"])
                self.assertIn("pyagrum", srep["engines_verified"])

    def test_campaign_runner_held_out_split_isolation(self) -> None:
        from mudilab_sut.fixed_core.api_bridge import handle_suite_detail
        from scripts.run_mudilab_live_campaign import filter_and_select_tasks, normalize_strategy_id

        self.assertEqual(normalize_strategy_id("B5"), "B5_py_constrained_verified")
        self.assertEqual(normalize_strategy_id("B3"), "B3_py_single_pass")
        self.assertEqual(normalize_strategy_id("C0"), "C0_direct_llm")

        for sid, per_bv, expected_n in (
            ("insurance_161", 2, 16),
            ("asia_bnlearn", 1, 8),
            ("sachs_bnlearn", 1, 8),
        ):
            tasks = handle_suite_detail(sid)["tasks"]
            held = filter_and_select_tasks(tasks, per_branch_per_variant=per_bv, split_filter="held-out")
            self.assertEqual(len(held), expected_n, f"{sid} held-out count mismatch")
            self.assertTrue(
                all(t.get("split") == "held-out" for t in held),
                f"{sid} leaked non-held-out tasks: {[t.get('split') for t in held]}",
            )
            dev_only = filter_and_select_tasks(tasks, per_branch_per_variant=per_bv, split_filter="dev")
            self.assertTrue(all(t.get("split") == "dev" for t in dev_only))
            self.assertEqual(
                set(t["taskId"] for t in held) & set(t["taskId"] for t in dev_only),
                set(),
                f"{sid} dev and held-out selections overlapped",
            )


if __name__ == "__main__":
    unittest.main()


