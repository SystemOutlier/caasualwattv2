"""Automated test suite for NCAS Continuous SCM and Symbolic SMT generalization domains."""
from __future__ import annotations

import json
import unittest

from mudilab_sut.extensions.continuous_scm import (
    ContinuousSCM,
    evaluate_scm_prediction,
    execute_scm_tool,
    perturb_scm,
)
from mudilab_sut.extensions.generalization_runner import (
    probe_generalization_task,
    run_paired_campaign,
)
from mudilab_sut.extensions.generalization_suites import (
    build_scm_json_schema,
    build_smt_json_schema,
    compile_llm_smt_spec_to_problem,
    load_scm_benchmark,
    load_smt_benchmark,
)
from mudilab_sut.extensions.smt_constraints import (
    ConstraintProblem,
    create_isomorphic_smt_variant,
    evaluate_smt_prediction,
    solve_constraint_problem,
    verify_model_against_constraints,
)


class ContinuousScmTests(unittest.TestCase):
    def _confounded_scm(self) -> ContinuousSCM:
        return ContinuousSCM.from_dict({
            "scm_id": "confounded_test",
            "title": "Confounded Linear SCM",
            "domain": "test",
            "nodes": [
                {"name": "Z", "unit": "u", "intercept": 10.0, "parents": {}, "noise_std": 2.0},
                {"name": "X", "unit": "u", "intercept": 1.0, "parents": {"Z": 1.5}, "noise_std": 1.0},
                {"name": "Y", "unit": "u", "intercept": 3.0, "parents": {"X": 2.0, "Z": 4.0}, "noise_std": 1.5},
            ],
        })

    def test_dag_validation_rejects_cycle(self) -> None:
        with self.assertRaises(ValueError):
            ContinuousSCM.from_dict({
                "scm_id": "cyclic",
                "nodes": [
                    {"name": "A", "intercept": 0.0, "parents": {"B": 1.0}, "noise_std": 1.0},
                    {"name": "B", "intercept": 0.0, "parents": {"A": 1.0}, "noise_std": 1.0},
                ],
            })

    def test_exact_conditional_and_intervention_distinguishes_confounding(self) -> None:
        scm = self._confounded_scm()
        # Under do(X = 20): Z remains E[Z] = 10 -> E[Y | do(X=20)] = 3 + 2*20 + 4*10 = 83.0
        inter = scm.query_intervention(target_var="Y", do_vars={"X": 20.0})
        self.assertAlmostEqual(inter["mean"], 83.0, places=4)

        # Observational E[Y | X = 20] > E[Y | do(X=20)] because X=20 updates Z upward!
        obs = scm.query_conditional(target_var="Y", evidence={"X": 20.0})
        self.assertGreater(obs["mean"], inter["mean"] + 2.0)

        # Cross-check exact interventional variance with seeded Monte Carlo sampling
        mutilated = scm.intervene({"X": 20.0})
        samples = mutilated.sample_prior(n_samples=30000, seed=123)
        mc_mean = sum(s["Y"] for s in samples) / len(samples)
        self.assertAlmostEqual(mc_mean, inter["mean"], delta=0.15)

    def test_exact_pearl_counterfactual_abduction_action_prediction(self) -> None:
        scm = self._confounded_scm()
        # Observe all 3 nodes: Z=10 -> E[X|Z=10]=16; observe X=17 (U_X=1), Y=90 (det=3+34+40=77 -> U_Y=13)
        # Counterfactual do(X=5) keeps U_Z=0 (Z=10) and U_Y=13 => Y_{X=5} = 3 + 2*5 + 4*10 + 13 = 66.0, std=0.0
        cf = scm.query_counterfactual(
            target_var="Y",
            factual_evidence={"Z": 10.0, "X": 17.0, "Y": 90.0},
            do_vars={"X": 5.0},
        )
        self.assertAlmostEqual(cf["mean"], 66.0, places=4)
        self.assertAlmostEqual(cf["std"], 0.0, places=4)

        # Because Y = 3 + 2X + (4Z + U_Y), observing (X=18, Y=85) uniquely pins (4Z + U_Y) = 49,
        # so Y_{X=5} = 3 + 2*5 + 49 = 62? Wait: 3 + 2*18 + (4Z + U_Y) = 85 => 3 + (4Z + U_Y) = 49 -> Y_{X=5} = 2*5 + 49 = 59.0!
        cf_pinned = scm.query_counterfactual(
            target_var="Y",
            factual_evidence={"X": 18.0, "Y": 85.0},
            do_vars={"X": 5.0},
        )
        self.assertAlmostEqual(cf_pinned["mean"], 59.0, places=4)
        self.assertAlmostEqual(cf_pinned["std"], 0.0, places=4)

        # Observing only upstream (Z=12, X=18) without observing Y leaves U_Y free => std = noise_std(Y) = 1.5
        cf_partial = scm.query_counterfactual(
            target_var="Y",
            factual_evidence={"Z": 12.0, "X": 18.0},
            do_vars={"X": 5.0},
        )
        self.assertAlmostEqual(cf_partial["mean"], 3.0 + 2.0 * 5.0 + 4.0 * 12.0, places=4)
        self.assertAlmostEqual(cf_partial["std"], 1.5, places=4)

    def test_coherence_and_perturbation_invariance(self) -> None:
        scm = self._confounded_scm()
        # Given Z=10, X=16, E[Y] = 75, std = 1.5 -> Y=75.5 is compatible, Y=95.0 is non_compatibile
        coh_ok = scm.query_coherence(target_var="Y", proposed_value=75.5, evidence={"Z": 10.0, "X": 16.0})
        coh_bad = scm.query_coherence(target_var="Y", proposed_value=95.0, evidence={"Z": 10.0, "X": 16.0})
        self.assertEqual(coh_ok["decision"], "compatible")
        self.assertEqual(coh_bad["decision"], "non_compatibile")

        pert = perturb_scm(scm, seed=99)
        self.assertEqual(pert.topological_order, scm.topological_order)
        self.assertNotEqual(pert.canonical_sha256(), scm.canonical_sha256())

    def test_scm_evaluator_catches_tool_and_mapping_errors(self) -> None:
        v_notool = evaluate_scm_prediction(
            expected_label="intervention",
            expected_value=83.0,
            tool_called=False,
            require_tool=True,
        )
        self.assertFalse(v_notool["overall_correct"])
        self.assertEqual(v_notool["failure_category"], "tool_not_called")

        v_c0 = evaluate_scm_prediction(
            expected_label="intervention",
            expected_value=83.0,
            raw_response="After causal surgery, Final answer: 83.02",
            tool_called=False,
            require_tool=False,
        )
        self.assertTrue(v_c0["overall_correct"])


class SmtConstraintsTests(unittest.TestCase):
    def test_discrete_lia_sat_unsat_and_optimization(self) -> None:
        sat_prob = ConstraintProblem.from_dict({
            "problem_id": "lia_opt",
            "query_type": "optimize",
            "variables": [
                {"name": "x", "type": "int", "min": 0, "max": 8},
                {"name": "y", "type": "int", "min": 0, "max": 6},
            ],
            "constraints": [
                {"op": ">=", "lhs": {"linear": {"x": 3, "y": 7}, "const": 0}, "rhs": 28},
                {"op": "<=", "lhs": {"linear": {"x": 1, "y": 2}, "const": 0}, "rhs": 10},
            ],
            "objective": {"sense": "minimize", "expr": {"linear": {"x": 15, "y": 38}, "const": 0}},
        })
        sol = solve_constraint_problem(sat_prob)
        self.assertEqual(sol["status"], "SAT")
        self.assertTrue(sol["verified_by_solver"])
        # Global minimum is at (x=7, y=1): 3*7+7*1=28>=28, 7+2*1=9<=10, cost=15*7+38*1=143.0
        self.assertEqual(sol["objective_value"], 143.0)
        self.assertEqual(sol["model"], {"x": 7, "y": 1})
        self.assertIn("(set-logic QF_LIA)", sol["smtlib2"])

        unsat_prob = ConstraintProblem.from_dict({
            "problem_id": "pigeonhole",
            "query_type": "check_sat",
            "variables": [
                {"name": "a", "type": "int", "min": 1, "max": 2},
                {"name": "b", "type": "int", "min": 1, "max": 2},
                {"name": "c", "type": "int", "min": 1, "max": 2},
            ],
            "constraints": [{"op": "all_different", "vars": ["a", "b", "c"]}],
        })
        u_sol = solve_constraint_problem(unsat_prob)
        self.assertEqual(u_sol["status"], "UNSAT")

    def test_continuous_real_simplex_opt_and_infeasibility(self) -> None:
        lp = ConstraintProblem.from_dict({
            "problem_id": "lp_real",
            "query_type": "optimize",
            "variables": [
                {"name": "r1", "type": "real", "min": 0.0, "max": 10.0},
                {"name": "r2", "type": "real", "min": 0.0, "max": 10.0},
            ],
            "constraints": [
                {"op": ">=", "lhs": {"linear": {"r1": 1, "r2": 1}, "const": 0}, "rhs": 8},
                {"op": ">=", "lhs": {"linear": {"r1": 2, "r2": 1}, "const": 0}, "rhs": 11},
                {"op": ">=", "lhs": "r2", "rhs": 2},
            ],
            "objective": {"sense": "minimize", "expr": {"linear": {"r1": 5, "r2": 3}, "const": 0}},
        })
        sol = solve_constraint_problem(lp)
        self.assertEqual(sol["status"], "SAT")
        # Vertex: r1 + r2 = 8 and 2*r1 + r2 = 11 -> r1=3, r2=5 -> cost = 15 + 15 = 30.0
        self.assertAlmostEqual(sol["objective_value"], 30.0, places=4)
        chk = verify_model_against_constraints(lp, sol["model"])
        self.assertTrue(chk["valid"])

    def test_isomorphic_variant_and_evaluator_formal_model_check(self) -> None:
        prob = ConstraintProblem.from_dict({
            "problem_id": "iso_base",
            "query_type": "optimize",
            "variables": [
                {"name": "a", "type": "int", "min": 1, "max": 10},
                {"name": "b", "type": "int", "min": 1, "max": 10},
            ],
            "constraints": [
                {"op": ">=", "lhs": {"op": "+", "args": ["a", "b"]}, "rhs": 7},
                {"op": ">=", "lhs": "b", "rhs": 3},
            ],
            "objective": {"sense": "minimize", "expr": {"linear": {"a": 4, "b": 2}, "const": 0}},
        })
        base_sol = solve_constraint_problem(prob)
        iso, rename_map = create_isomorphic_smt_variant(prob, scale_constants=3)
        iso_sol = solve_constraint_problem(iso)
        self.assertEqual(iso_sol["status"], base_sol["status"])
        self.assertEqual(iso_sol["objective_value"], base_sol["objective_value"] * 3.0)
        self.assertEqual(set(iso.variables.keys()), set(rename_map.values()))

        # Invalid assignment rejected by GT verifier
        bad_verdict = evaluate_smt_prediction(
            problem=prob,
            expected_status="SAT",
            expected_objective=base_sol["objective_value"],
            predicted_status="SAT",
            predicted_model={"a": 1, "b": 2},  # sum=3 < 7!
            predicted_objective=8.0,
            require_tool=False,
        )
        self.assertFalse(bad_verdict["overall_correct"])
        self.assertEqual(bad_verdict["failure_category"], "constraint_violation_error")


class GeneralizationSuitesAndPipelineTests(unittest.TestCase):
    def test_all_48_certified_tasks_probe_cleanly(self) -> None:
        scm_bundle = load_scm_benchmark()
        smt_bundle = load_smt_benchmark()
        self.assertEqual(scm_bundle["summary"]["totalTasks"], 24)
        self.assertEqual(smt_bundle["summary"]["totalTasks"], 24)
        self.assertEqual(scm_bundle["summary"]["heldOutTasks"], 16)
        self.assertEqual(smt_bundle["summary"]["heldOutTasks"], 16)

        for t in scm_bundle["tasks"]:
            res = probe_generalization_task(suite_type="scm_continuous", task_id=t["taskId"])
            self.assertIn("answer", res["result"])

        for t in smt_bundle["tasks"]:
            res = probe_generalization_task(suite_type="smt_constraints", task_id=t["taskId"])
            self.assertEqual(res["result"]["status"], t["expectedStatus"])
            self.assertTrue(res["result"]["verified_by_solver"])

        # Schema & SMT spec compiler sanity check
        first_scm = ContinuousSCM.from_dict(scm_bundle["models"]["base"]["cloud_thermal_sla"])
        self.assertIn("enum", build_scm_json_schema(first_scm)["properties"]["target_var"])

        first_prob = ConstraintProblem.from_dict(smt_bundle["problems"]["base"]["edge_sched_sat"])
        self.assertIn("constraints", build_smt_json_schema(first_prob)["required"])
        compiled = compile_llm_smt_spec_to_problem({
            "query_type": "find_model",
            "variables": [
                {"name": "t_a", "var_type": "int", "min": 0, "max": 12},
                {"name": "t_b", "var_type": "int", "min": 0, "max": 12},
            ],
            "constraints": [
                {"kind": "linear", "terms": [{"var": "t_a", "coef": 1}], "op": ">=", "rhs": 2},
                {"kind": "linear", "terms": [{"var": "t_b", "coef": 1}, {"var": "t_a", "coef": -1}], "op": ">=", "rhs": 6},
                {"kind": "linear", "terms": [{"var": "t_a", "coef": 1}, {"var": "t_b", "coef": 1}], "op": "<=", "rhs": 14},
            ],
            "objective_sense": "none",
        }, fallback_template=first_prob)
        c_sol = solve_constraint_problem(compiled)
        self.assertEqual(c_sol["status"], "SAT")
        self.assertTrue(verify_model_against_constraints(first_prob, c_sol["model"])["valid"])

    def test_paired_pipeline_c0_vs_b5_with_semantic_micro_repair(self) -> None:
        scm_bundle = load_scm_benchmark()
        task = next(t for t in scm_bundle["tasks"] if t["taskId"] == "scm_05_base")
        calls = {"n": 0}

        def fake_llm(*, json_schema=None, json_mode=False, messages=None, **kwargs):
            calls["n"] += 1
            if not json_mode:
                # C0 wrong guess on backward Gaussian inference
                return {"content": "Final answer: 12.0", "prompt_tokens": 80, "completion_tokens": 12, "latency_ms": 15.0}
            user_txt = (messages or [])[-1]["content"]
            if "PREVIOUS OUTPUT FAILED VERIFICATION" not in user_txt:
                # First B5 attempt intentionally misses input_pairs -> triggers deterministic semantic verifier repair
                return {
                    "content": json.dumps({
                        "reasoning": "Backward inference to WorkloadRps.",
                        "label": "backward_reasoning",
                        "input_pairs": [],
                        "target_var": "WorkloadRps",
                    }),
                    "prompt_tokens": 100,
                    "completion_tokens": 25,
                    "latency_ms": 18.0,
                }
            return {
                "content": json.dumps({
                    "reasoning": "Map SlaPenaltyEur=180.0 and query WorkloadRps.",
                    "label": "backward_reasoning",
                    "input_pairs": [{"var": "SlaPenaltyEur", "value": float(task["inputVars"]["SlaPenaltyEur"])}],
                    "target_var": "WorkloadRps",
                }),
                "prompt_tokens": 110,
                "completion_tokens": 28,
                "latency_ms": 19.0,
            }

        report = run_paired_campaign(
            suite_type="scm_continuous",
            strategies=["C0_direct_llm", "B5_py_constrained_verified"],
            model="qwen3.5:4b",
            split="held-out",
            variant="base",
            limit=1,
            llm_caller=fake_llm,
        )
        self.assertEqual(report["summaryByStrategy"]["C0_direct_llm"]["accuracy"], 0.0)
        self.assertEqual(report["summaryByStrategy"]["B5_py_constrained_verified"]["accuracy"], 1.0)
        self.assertEqual(report["summaryByStrategy"]["B5_py_constrained_verified"]["repairsTotal"], 1)
        self.assertEqual(report["pairwiseMcNemar"][0]["bOnlyCorrect"], 1)

    def test_scm_interleaving_and_exceedance_b5_verifier_repair(self) -> None:
        scm_bundle = load_scm_benchmark()
        held_out = [t for t in scm_bundle["tasks"] if t["split"] == "held-out"]
        # First two held-out tasks must be paired (base, perturbed) for anti-memorization balance
        self.assertEqual(held_out[0]["taskId"], "scm_05_base")
        self.assertEqual(held_out[1]["taskId"], "scm_05_perturbed")

        task_06 = next(t for t in scm_bundle["tasks"] if t["taskId"] == "scm_06_base")
        scm_06 = ContinuousSCM.from_dict(scm_bundle["models"]["base"][task_06["scmId"]])

        from mudilab_sut.extensions.generalization_runner import (
            run_scm_task,
            verify_scm_extraction_semantics,
        )

        # Simulate the exact live failure observed on qwen3.5:4b: P(Y > 28 | X=18) misclassified as coherence
        bad_parsed = {
            "reasoning": "Check StockoutRiskPct > 28.0 given TransitDays=18.0",
            "label": "coherence",
            "input_pairs": [{"var": "TransitDays", "value": 18.0}],
            "target_var": "StockoutRiskPct",
            "proposed_target_value": 28.0,
            "threshold": None,
        }
        ok, issues, _hints = verify_scm_extraction_semantics(bad_parsed, scm_06, query=task_06["query"])
        self.assertFalse(ok)
        self.assertTrue(any("Exceedance probability" in i for i in issues))

        def fake_llm_06(*, messages=None, **kwargs):
            user_txt = (messages or [])[-1]["content"]
            if "PREVIOUS OUTPUT FAILED VERIFICATION" not in user_txt:
                return {
                    "content": json.dumps(bad_parsed),
                    "prompt_tokens": 120,
                    "completion_tokens": 45,
                    "latency_ms": 20.0,
                }
            return {
                "content": json.dumps({
                    "reasoning": "Exceedance probability uses backward_reasoning with threshold=28.0.",
                    "label": "backward_reasoning",
                    "input_pairs": [{"var": "TransitDays", "value": 18.0}],
                    "target_var": "StockoutRiskPct",
                    "proposed_target_value": None,
                    "threshold": 28.0,
                }),
                "prompt_tokens": 140,
                "completion_tokens": 50,
                "latency_ms": 22.0,
            }

        res = run_scm_task(
            task=task_06,
            scm=scm_06,
            strategy_id="B5_py_constrained_verified",
            model="qwen3.5:4b",
            llm_caller=fake_llm_06,
        )
        self.assertTrue(res["verdict"]["overall_correct"])
        self.assertEqual(res["repairs"], 1)
        self.assertAlmostEqual(res["verdict"]["extracted_value"], task_06["expectedValue"], places=5)

    def test_casualwatt_bridge_session_begin_and_finish_protocol(self) -> None:
        from http.server import BaseHTTPRequestHandler, HTTPServer
        import threading
        from mudilab_sut.extensions.generalization_runner import _with_bridge_energy

        seen_paths: list[str] = []

        class MockBridgeHandler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length) if length > 0 else b""
                seen_paths.append(self.path)
                if self.path == "/session/begin":
                    body = json.dumps({"session_id": "sess-test-42"}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(body)
                elif self.path == "/session/sess-test-42/finish":
                    body = json.dumps({
                        "gross_energy_j": 14.25,
                        "incremental_energy_j": 6.75,
                        "domain": "host_emi",
                        "quality_verdict": "valid",
                    }).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(body)
                else:
                    self.send_response(404)
                    self.end_headers()

            def log_message(self, format, *args):
                return

        srv = HTTPServer(("127.0.0.1", 0), MockBridgeHandler)
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            out = _with_bridge_energy(
                f"http://127.0.0.1:{port}",
                "scm_continuous::B5::scm_05_base",
                lambda: {"promptTokens": 200, "completionTokens": 90, "latencyMs": 120.0},
            )
        finally:
            srv.shutdown()
            srv.server_close()

        self.assertEqual(seen_paths, ["/session/begin", "/session/sess-test-42/finish"])
        self.assertEqual(out["energySource"], "casualwatt_bridge")
        self.assertAlmostEqual(out["energyJoules"], 14.25, places=4)
        self.assertAlmostEqual(out["incrementalEnergyJoules"], 6.75, places=4)
        self.assertEqual(out["energyQuality"], "valid")
        self.assertEqual(out["energyDomain"], "host_emi")


if __name__ == "__main__":
    unittest.main()
