"""Certified benchmark suites (base + perturbed/isomorphic) for NCAS generalization domains:
1. Continuous Structural Causal Models (`scm_continuous`)
2. Symbolic SMT / Constraint Satisfaction & Optimization (`smt_constraints`)

Generates, certifies (exact ground truth + SHA-256 provenance), and persists deterministic
JSON suites under `mudilab_sut/data/generalization/`. Also exports flat JSON Schemas for
Ollama / llama-server GBNF / llguidance constrained decoding and deterministic schema-linking.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
from typing import Any

from mudilab_sut.extensions.continuous_scm import (
    SCM_ORACLE_VERSION,
    ContinuousSCM,
    execute_scm_tool,
    perturb_scm,
)
from mudilab_sut.extensions.smt_constraints import (
    SMT_ORACLE_VERSION,
    ConstraintProblem,
    create_isomorphic_smt_variant,
    solve_constraint_problem,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
GEN_DATA_DIR = REPO_ROOT / "mudilab_sut" / "data" / "generalization"
SCM_BENCHMARK_PATH = GEN_DATA_DIR / "scm_continuous_benchmark.json"
SMT_BENCHMARK_PATH = GEN_DATA_DIR / "smt_constraints_benchmark.json"


# ---------------------------------------------------------------------------
# Continuous SCM Models & Suite Builder
# ---------------------------------------------------------------------------

def _base_scm_models() -> dict[str, ContinuousSCM]:
    cloud_thermal = ContinuousSCM.from_dict({
        "scm_id": "cloud_thermal_sla",
        "title": "Data-Center Thermal & SLA Cost SCM",
        "domain": "systems_telemetry",
        "variant": "base",
        "nodes": [
            {
                "name": "AmbientTempC",
                "unit": "degC",
                "description": "Intake ambient temperature in Celsius",
                "intercept": 22.0,
                "parents": {},
                "noise_std": 3.0,
            },
            {
                "name": "WorkloadRps",
                "unit": "krps",
                "description": "Cluster request throughput in thousands req/s",
                "intercept": 40.0,
                "parents": {},
                "noise_std": 8.0,
            },
            {
                "name": "CoolingPowerW",
                "unit": "W",
                "description": "CRAC & fan cooling power draw in Watts",
                "intercept": 85.0,
                "parents": {"AmbientTempC": 6.5, "WorkloadRps": 2.4},
                "noise_std": 12.0,
            },
            {
                "name": "LatencyMs",
                "unit": "ms",
                "description": "P95 service response latency in milliseconds",
                "intercept": 14.0,
                "parents": {"WorkloadRps": 0.95, "CoolingPowerW": 0.08},
                "noise_std": 4.5,
            },
            {
                "name": "SlaPenaltyEur",
                "unit": "EUR",
                "description": "Hourly SLA breach penalty in Euros",
                "intercept": -18.0,
                "parents": {"LatencyMs": 1.65, "CoolingPowerW": 0.14},
                "noise_std": 6.0,
            },
        ],
    })

    supply_chain = ContinuousSCM.from_dict({
        "scm_id": "supply_leadtime_cost",
        "title": "Industrial Supply Lead-Time & Margin SCM",
        "domain": "operations",
        "variant": "base",
        "nodes": [
            {
                "name": "EnergyIndex",
                "unit": "idx",
                "description": "Regional industrial energy price index",
                "intercept": 100.0,
                "parents": {},
                "noise_std": 10.0,
            },
            {
                "name": "OrderBatchK",
                "unit": "k_units",
                "description": "Production batch size in thousands of units",
                "intercept": 12.0,
                "parents": {},
                "noise_std": 2.5,
            },
            {
                "name": "TransitDays",
                "unit": "days",
                "description": "End-to-end freight delivery lead time in days",
                "intercept": 3.5,
                "parents": {"EnergyIndex": 0.06, "OrderBatchK": 0.45},
                "noise_std": 1.4,
            },
            {
                "name": "UnitCostEur",
                "unit": "EUR",
                "description": "Landed unit manufacturing and logistics cost",
                "intercept": 18.0,
                "parents": {"EnergyIndex": 0.22, "OrderBatchK": -0.75, "TransitDays": 1.1},
                "noise_std": 2.2,
            },
            {
                "name": "StockoutRiskPct",
                "unit": "pct",
                "description": "Estimated shelf stockout risk percentage",
                "intercept": 2.0,
                "parents": {"TransitDays": 1.85, "OrderBatchK": -0.55},
                "noise_std": 1.6,
            },
        ],
    })

    battery_nonlinear = ContinuousSCM.from_dict({
        "scm_id": "battery_aging_nonlinear",
        "title": "Li-Ion Nonlinear Thermal Aging SCM",
        "domain": "energy_storage",
        "variant": "base",
        "nodes": [
            {
                "name": "ChargeRateC",
                "unit": "C",
                "description": "Fast-charge C-rate",
                "intercept": 1.4,
                "parents": {},
                "noise_std": 0.35,
            },
            {
                "name": "CellTempC",
                "unit": "degC",
                "description": "Peak cell temperature during charge",
                "intercept": 24.0,
                "parents": {"ChargeRateC": 8.5},
                "noise_std": 2.5,
            },
            {
                "name": "SeiResistanceMOhm",
                "unit": "mOhm",
                "description": "Solid-electrolyte interphase internal resistance growth",
                "intercept": 4.2,
                "parents": {"ChargeRateC": 2.1},
                "noise_std": 0.45,
                "nonlinear_terms": [
                    {"type": "hinge", "var": "CellTempC", "knot": 35.0, "coef": 0.55},
                ],
            },
            {
                "name": "CapacityFadePct",
                "unit": "pct",
                "description": "Cumulative capacity fade percentage after 500 cycles",
                "intercept": 2.5,
                "parents": {"SeiResistanceMOhm": 1.4},
                "noise_std": 0.8,
                "nonlinear_terms": [
                    {"type": "tanh", "var": "ChargeRateC", "center": 1.8, "scale": 0.6, "coef": 3.2},
                ],
            },
        ],
    })

    return {
        "cloud_thermal_sla": cloud_thermal,
        "supply_leadtime_cost": supply_chain,
        "battery_aging_nonlinear": battery_nonlinear,
    }


def _build_scm_task_specs() -> list[dict[str, Any]]:
    """Define 12 rich base tasks (4 dev + 8 held-out) across all 4 causal branches and 3 SCMs."""
    return [
        # --- DEV SPLIT (4 tasks) ---
        {
            "stem_id": "scm_01",
            "scm_id": "cloud_thermal_sla",
            "split": "dev",
            "difficulty": "L1_easy",
            "ramo": "cond_prob",
            "expectedLabel": "backward_reasoning",
            "input_vars": {"AmbientTempC": 30.0, "WorkloadRps": 55.0},
            "target_var": "LatencyMs",
            "threshold": None,
            "query_template": "Given observed AmbientTempC = 30.0 degC and WorkloadRps = 55.0 krps in {title}, what is the conditional expectation E[LatencyMs | AmbientTempC=30.0, WorkloadRps=55.0] in ms?",
        },
        {
            "stem_id": "scm_02",
            "scm_id": "cloud_thermal_sla",
            "split": "dev",
            "difficulty": "L1_easy",
            "ramo": "inter",
            "expectedLabel": "intervention",
            "input_vars": {"CoolingPowerW": 280.0},
            "target_var": "SlaPenaltyEur",
            "threshold": None,
            "query_template": "If an operator intervenes to clamp CoolingPowerW = 280.0 W (do(CoolingPowerW=280.0)) in {title}, what is the post-intervention expected SlaPenaltyEur in EUR?",
        },
        {
            "stem_id": "scm_03",
            "scm_id": "supply_leadtime_cost",
            "split": "dev",
            "difficulty": "L2_medium",
            "ramo": "coherence",
            "expectedLabel": "coherence",
            "input_vars": {"EnergyIndex": 120.0, "OrderBatchK": 16.0},
            "target_var": "UnitCostEur",
            "proposed_target_value": 42.5,
            "threshold": None,
            "query_template": "Under {title}, given EnergyIndex = 120.0 idx and OrderBatchK = 16.0 k_units, is an observed UnitCostEur = 42.5 EUR statistically compatible (p >= 0.05) or non_compatibile?",
        },
        {
            "stem_id": "scm_04",
            "scm_id": "cloud_thermal_sla",
            "split": "dev",
            "difficulty": "L3_hard",
            "ramo": "counterfactual",
            "expectedLabel": "counterfactual",
            "factual_evidence": {"AmbientTempC": 28.0, "WorkloadRps": 60.0, "LatencyMs": 105.0},
            "input_vars": {"WorkloadRps": 35.0},
            "target_var": "SlaPenaltyEur",
            "threshold": None,
            "query_template": "In {title}, we factually observed AmbientTempC = 28.0 degC, WorkloadRps = 60.0 krps, and LatencyMs = 105.0 ms. What would the counterfactual expected SlaPenaltyEur be had we intervened with do(WorkloadRps = 35.0 krps)?",
        },
        # --- HELD-OUT SPLIT (8 tasks) ---
        {
            "stem_id": "scm_05",
            "scm_id": "cloud_thermal_sla",
            "split": "held-out",
            "difficulty": "L2_medium",
            "ramo": "cond_prob",
            "expectedLabel": "backward_reasoning",
            "input_vars": {"SlaPenaltyEur": 180.0},
            "target_var": "WorkloadRps",
            "threshold": None,
            "query_template": "Backward causal diagnosis in {title}: given observed SlaPenaltyEur = 180.0 EUR downstream, what is the posterior conditional expectation E[WorkloadRps | SlaPenaltyEur=180.0] in krps?",
        },
        {
            "stem_id": "scm_06",
            "scm_id": "supply_leadtime_cost",
            "split": "held-out",
            "difficulty": "L2_medium",
            "ramo": "cond_prob",
            "expectedLabel": "backward_reasoning",
            "input_vars": {"TransitDays": 18.0},
            "target_var": "StockoutRiskPct",
            "threshold": 28.0,
            "query_template": "In {title}, given observed TransitDays = 18.0 days, what is the conditional exceedance probability P(StockoutRiskPct > 28.0 | TransitDays=18.0) in [0, 1]?",
        },
        {
            "stem_id": "scm_07",
            "scm_id": "supply_leadtime_cost",
            "split": "held-out",
            "difficulty": "L2_medium",
            "ramo": "inter",
            "expectedLabel": "intervention",
            "input_vars": {"OrderBatchK": 20.0},
            "target_var": "UnitCostEur",
            "threshold": None,
            "query_template": "In {title}, if management enforces OrderBatchK = 20.0 k_units via intervention do(OrderBatchK=20.0), what is the expected UnitCostEur in EUR?",
        },
        {
            "stem_id": "scm_08",
            "scm_id": "cloud_thermal_sla",
            "split": "held-out",
            "difficulty": "L2_medium",
            "ramo": "coherence",
            "expectedLabel": "coherence",
            "input_vars": {"AmbientTempC": 21.0, "WorkloadRps": 40.0},
            "target_var": "LatencyMs",
            "proposed_target_value": 150.0,
            "threshold": None,
            "query_template": "In {title}, given AmbientTempC = 21.0 degC and WorkloadRps = 40.0 krps, is a reported LatencyMs = 150.0 ms compatible or non_compatibile with the SCM (alpha=0.05)?",
        },
        {
            "stem_id": "scm_09",
            "scm_id": "supply_leadtime_cost",
            "split": "held-out",
            "difficulty": "L3_hard",
            "ramo": "counterfactual",
            "expectedLabel": "counterfactual",
            "factual_evidence": {"EnergyIndex": 118.0, "OrderBatchK": 10.0, "TransitDays": 18.0},
            "input_vars": {"OrderBatchK": 18.0},
            "target_var": "StockoutRiskPct",
            "threshold": None,
            "query_template": "In {title}, we factually observed EnergyIndex = 118.0 idx, OrderBatchK = 10.0 k_units, and TransitDays = 18.0 days. Counterfactually, what would E[StockoutRiskPct] have been if OrderBatchK had been set to 18.0 k_units (do(OrderBatchK=18.0))?",
        },
        {
            "stem_id": "scm_10",
            "scm_id": "battery_aging_nonlinear",
            "split": "held-out",
            "difficulty": "L2_medium",
            "ramo": "inter",
            "expectedLabel": "intervention",
            "input_vars": {"ChargeRateC": 2.4},
            "target_var": "CapacityFadePct",
            "threshold": None,
            "query_template": "In the nonlinear model {title}, if we intervene by charging at ChargeRateC = 2.4 C (do(ChargeRateC=2.4)), what is the expected CapacityFadePct in pct?",
        },
        {
            "stem_id": "scm_11",
            "scm_id": "battery_aging_nonlinear",
            "split": "held-out",
            "difficulty": "L3_hard",
            "ramo": "counterfactual",
            "expectedLabel": "counterfactual",
            "factual_evidence": {"ChargeRateC": 2.2, "CellTempC": 46.0, "SeiResistanceMOhm": 16.5},
            "input_vars": {"ChargeRateC": 1.1},
            "target_var": "CapacityFadePct",
            "threshold": None,
            "query_template": "In {title}, we factually observed ChargeRateC = 2.2 C, CellTempC = 46.0 degC, and SeiResistanceMOhm = 16.5 mOhm. What would the counterfactual expected CapacityFadePct be had we charged at do(ChargeRateC = 1.1 C)?",
        },
        {
            "stem_id": "scm_12",
            "scm_id": "supply_leadtime_cost",
            "split": "held-out",
            "difficulty": "L1_easy",
            "ramo": "coherence",
            "expectedLabel": "coherence",
            "input_vars": {"EnergyIndex": 100.0, "OrderBatchK": 12.0},
            "target_var": "TransitDays",
            "proposed_target_value": 15.2,
            "threshold": None,
            "query_template": "In {title}, given EnergyIndex = 100.0 idx and OrderBatchK = 12.0 k_units, is TransitDays = 15.2 days compatible or non_compatibile with the SCM?",
        },
    ]


def build_scm_benchmark_bundle() -> dict[str, Any]:
    """Generate deterministic base + perturbed continuous SCM benchmark bundle."""
    base_models = _base_scm_models()
    perturbed_models = {
        mid: perturb_scm(scm, seed=20260 + idx)
        for idx, (mid, scm) in enumerate(sorted(base_models.items()))
    }
    specs = _build_scm_task_specs()
    tasks: list[dict[str, Any]] = []

    for spec in specs:
        for variant_name, model_map in (("base", base_models), ("perturbed", perturbed_models)):
            scm = model_map[spec["scm_id"]]
            gt = execute_scm_tool(
                scm,
                label=spec["expectedLabel"],
                input_vars=spec["input_vars"],
                target_var=spec["target_var"],
                proposed_target_value=spec.get("proposed_target_value"),
                threshold=spec.get("threshold"),
                factual_evidence=spec.get("factual_evidence"),
            )
            task_id = f"{spec['stem_id']}_{variant_name}"
            tasks.append({
                "taskId": task_id,
                "stemId": spec["stem_id"],
                "scmId": spec["scm_id"],
                "variant": variant_name,
                "scmSha256": scm.canonical_sha256(),
                "split": spec["split"],
                "difficulty": spec["difficulty"],
                "ramo": spec["ramo"],
                "expectedLabel": spec["expectedLabel"],
                "inputVars": spec["input_vars"],
                "factualEvidence": spec.get("factual_evidence"),
                "targetVar": spec["target_var"],
                "proposedTargetValue": spec.get("proposed_target_value"),
                "threshold": spec.get("threshold"),
                "query": spec["query_template"].format(title=scm.title),
                "expectedValue": None if spec["expectedLabel"] == "coherence" else gt["answer"],
                "expectedDecision": gt["answer"] if spec["expectedLabel"] == "coherence" else None,
                "oracleMethod": gt["method"],
                "oracleDetails": gt,
                "oracleVersion": SCM_ORACLE_VERSION,
            })

    return {
        "suiteId": "scm_continuous_24",
        "title": "Continuous SCM Generalization Suite (Linear-Gaussian + Nonlinear)",
        "oracleVersion": SCM_ORACLE_VERSION,
        "models": {
            "base": {k: v.to_dict() for k, v in base_models.items()},
            "perturbed": {k: v.to_dict() for k, v in perturbed_models.items()},
        },
        "tasks": tasks,
        "summary": {
            "totalTasks": len(tasks),
            "devTasks": sum(1 for t in tasks if t["split"] == "dev"),
            "heldOutTasks": sum(1 for t in tasks if t["split"] == "held-out"),
            "modelsCount": len(base_models),
        },
    }


# ---------------------------------------------------------------------------
# Symbolic SMT / Z3 Constraint Suite Builder
# ---------------------------------------------------------------------------

def _base_smt_problems() -> list[dict[str, Any]]:
    """Define 12 base formal constraint problems (4 dev + 8 held-out) across QF_LIA, Bool, QF_LRA."""
    return [
        # --- DEV SPLIT (4 problems) ---
        {
            "stem_id": "smt_01",
            "split": "dev",
            "difficulty": "L1_easy",
            "domain": "edge_scheduling",
            "scale_iso": 2,
            "query": "Find integer start times for tasks A (t_a in [0, 12]) and B (t_b in [0, 12]) in hours such that B starts at least 4 hours after A ends (duration of A is 2h, so t_b >= t_a + 6), t_a >= 2, and t_a + t_b <= 14. Is the system SAT, and what valid model (t_a, t_b) satisfies all constraints?",
            "problem": {
                "problem_id": "edge_sched_sat",
                "title": "Two-Stage Edge Task Precedence",
                "domain": "edge_scheduling",
                "query_type": "find_model",
                "variables": [
                    {"name": "t_a", "type": "int", "min": 0, "max": 12, "unit": "h"},
                    {"name": "t_b", "type": "int", "min": 0, "max": 12, "unit": "h"},
                ],
                "constraints": [
                    {"op": ">=", "lhs": "t_a", "rhs": 2},
                    {"op": ">=", "lhs": "t_b", "rhs": {"op": "+", "args": ["t_a", 6]}},
                    {"op": "<=", "lhs": {"op": "+", "args": ["t_a", "t_b"]}, "rhs": 14},
                ],
            },
        },
        {
            "stem_id": "smt_02",
            "split": "dev",
            "difficulty": "L2_medium",
            "domain": "safety_interlock",
            "scale_iso": 1,
            "query": "Safety interlock check over booleans active_a, active_b, backup_on and integer load in [0, 10]: (1) active_a implies active_b; (2) if active_b is true then load <= 4; (3) active_a is true AND load >= 6. Is this specification SAT or UNSAT?",
            "problem": {
                "problem_id": "interlock_unsat",
                "title": "Contradictory Safety Interlock Guard",
                "domain": "safety_interlock",
                "query_type": "check_sat",
                "variables": [
                    {"name": "active_a", "type": "bool"},
                    {"name": "active_b", "type": "bool"},
                    {"name": "backup_on", "type": "bool"},
                    {"name": "load", "type": "int", "min": 0, "max": 10, "unit": "kW"},
                ],
                "constraints": [
                    {"op": "implies", "if": "active_a", "then": "active_b"},
                    {"op": "implies", "if": "active_b", "then": {"op": "<=", "lhs": "load", "rhs": 4}},
                    {"op": "==", "lhs": "active_a", "rhs": True},
                    {"op": ">=", "lhs": "load", "rhs": 6},
                ],
            },
        },
        {
            "stem_id": "smt_03",
            "split": "dev",
            "difficulty": "L2_medium",
            "domain": "cluster_budget",
            "scale_iso": 2,
            "query": "Optimize GPU/CPU worker allocation: x_small in [0, 8], x_large in [0, 6]. Total throughput 3*x_small + 7*x_large must be >= 28, and total rack slots x_small + 2*x_large <= 10. Minimize total power cost 15*x_small + 38*x_large.",
            "problem": {
                "problem_id": "cluster_opt_sat",
                "title": "Worker Mix Power Minimization",
                "domain": "cluster_budget",
                "query_type": "optimize",
                "variables": [
                    {"name": "x_small", "type": "int", "min": 0, "max": 8, "unit": "nodes"},
                    {"name": "x_large", "type": "int", "min": 0, "max": 6, "unit": "nodes"},
                ],
                "constraints": [
                    {"op": ">=", "lhs": {"linear": {"x_small": 3, "x_large": 7}, "const": 0}, "rhs": 28},
                    {"op": "<=", "lhs": {"linear": {"x_small": 1, "x_large": 2}, "const": 0}, "rhs": 10},
                ],
                "objective": {
                    "sense": "minimize",
                    "expr": {"linear": {"x_small": 15, "x_large": 38}, "const": 0},
                },
            },
        },
        {
            "stem_id": "smt_04",
            "split": "dev",
            "difficulty": "L1_easy",
            "domain": "access_policy",
            "scale_iso": 1,
            "query": "Verify candidate assignment {port_a: 3, port_b: 5, encrypted: true} against constraints: port_a, port_b in [1, 8], port_a != port_b, port_a + port_b >= 8, and (encrypted == true) implies (port_b <= 6). Answer VALID_SAT or INVALID_UNSAT.",
            "problem": {
                "problem_id": "verify_policy_valid",
                "title": "Firewall Port Policy Verification",
                "domain": "access_policy",
                "query_type": "verify_assignment",
                "variables": [
                    {"name": "port_a", "type": "int", "min": 1, "max": 8},
                    {"name": "port_b", "type": "int", "min": 1, "max": 8},
                    {"name": "encrypted", "type": "bool"},
                ],
                "constraints": [
                    {"op": "all_different", "vars": ["port_a", "port_b"]},
                    {"op": ">=", "lhs": {"op": "+", "args": ["port_a", "port_b"]}, "rhs": 8},
                    {"op": "implies", "if": "encrypted", "then": {"op": "<=", "lhs": "port_b", "rhs": 6}},
                ],
                "candidate_assignment": {"port_a": 3, "port_b": 5, "encrypted": True},
            },
        },
        # --- HELD-OUT SPLIT (8 problems) ---
        {
            "stem_id": "smt_05",
            "split": "held-out",
            "difficulty": "L3_hard",
            "domain": "pipeline_makespan",
            "scale_iso": 2,
            "query": "Minimize completion slot of 3 tasks s1, s2, s3 in [0, 20]: s1, s2, s3 must all start at distinct time slots (all_different), s2 >= s1 + 3, s3 >= s2 + 2, and either s1 >= 2 or s3 <= 9. Minimize objective s3.",
            "problem": {
                "problem_id": "makespan_3task_opt",
                "title": "3-Stage Distinct-Slot Pipeline",
                "domain": "pipeline_makespan",
                "query_type": "optimize",
                "variables": [
                    {"name": "s1", "type": "int", "min": 0, "max": 20},
                    {"name": "s2", "type": "int", "min": 0, "max": 20},
                    {"name": "s3", "type": "int", "min": 0, "max": 20},
                ],
                "constraints": [
                    {"op": "all_different", "vars": ["s1", "s2", "s3"]},
                    {"op": ">=", "lhs": "s2", "rhs": {"op": "+", "args": ["s1", 3]}},
                    {"op": ">=", "lhs": "s3", "rhs": {"op": "+", "args": ["s2", 2]}},
                    {
                        "op": "or",
                        "args": [
                            {"op": ">=", "lhs": "s1", "rhs": 2},
                            {"op": "<=", "lhs": "s3", "rhs": 9},
                        ],
                    },
                ],
                "objective": {"sense": "minimize", "expr": "s3"},
            },
        },
        {
            "stem_id": "smt_06",
            "split": "held-out",
            "difficulty": "L3_hard",
            "domain": "pigeonhole_unsat",
            "scale_iso": 3,
            "query": "Resource channel assignment: 4 channels c1, c2, c3, c4 each in integer domain [1, 3] must all be pairwise distinct (all_different(c1, c2, c3, c4)), with c1 + c2 <= 5. Is this SAT or UNSAT?",
            "problem": {
                "problem_id": "channel_pigeonhole_unsat",
                "title": "4-Channel 3-Band Pigeonhole Conflict",
                "domain": "pigeonhole_unsat",
                "query_type": "check_sat",
                "variables": [
                    {"name": "c1", "type": "int", "min": 1, "max": 3},
                    {"name": "c2", "type": "int", "min": 1, "max": 3},
                    {"name": "c3", "type": "int", "min": 1, "max": 3},
                    {"name": "c4", "type": "int", "min": 1, "max": 3},
                ],
                "constraints": [
                    {"op": "all_different", "vars": ["c1", "c2", "c3", "c4"]},
                    {"op": "<=", "lhs": {"op": "+", "args": ["c1", "c2"]}, "rhs": 5},
                ],
            },
        },
        {
            "stem_id": "smt_07",
            "split": "held-out",
            "difficulty": "L2_medium",
            "domain": "continuous_blend",
            "scale_iso": 2,
            "query": "Continuous QF_LRA fuel/thermal blend: continuous reals r1 in [0, 10] and r2 in [0, 10]. Requirements: r1 + r2 >= 8, 2*r1 + r2 >= 11, and r2 >= 2. Minimize cost 5*r1 + 3*r2.",
            "problem": {
                "problem_id": "real_blend_opt",
                "title": "Continuous Linear Thermal Blend",
                "domain": "continuous_blend",
                "query_type": "optimize",
                "variables": [
                    {"name": "r1", "type": "real", "min": 0.0, "max": 10.0, "unit": "L"},
                    {"name": "r2", "type": "real", "min": 0.0, "max": 10.0, "unit": "L"},
                ],
                "constraints": [
                    {"op": ">=", "lhs": {"linear": {"r1": 1, "r2": 1}, "const": 0}, "rhs": 8},
                    {"op": ">=", "lhs": {"linear": {"r1": 2, "r2": 1}, "const": 0}, "rhs": 11},
                    {"op": ">=", "lhs": "r2", "rhs": 2},
                ],
                "objective": {
                    "sense": "minimize",
                    "expr": {"linear": {"r1": 5, "r2": 3}, "const": 0},
                },
            },
        },
        {
            "stem_id": "smt_08",
            "split": "held-out",
            "difficulty": "L2_medium",
            "domain": "continuous_feasible",
            "scale_iso": 2,
            "query": "Continuous QF_LRA feasibility check: reals u in [0, 6] and v in [0, 6] such that u + v <= 4 and 2*u + 3*v >= 19. Is this system SAT or UNSAT?",
            "problem": {
                "problem_id": "real_infeasible_unsat",
                "title": "Infeasible Real Bandwidth Bounds",
                "domain": "continuous_feasible",
                "query_type": "check_sat",
                "variables": [
                    {"name": "u", "type": "real", "min": 0.0, "max": 6.0},
                    {"name": "v", "type": "real", "min": 0.0, "max": 6.0},
                ],
                "constraints": [
                    {"op": "<=", "lhs": {"linear": {"u": 1, "v": 1}, "const": 0}, "rhs": 4},
                    {"op": ">=", "lhs": {"linear": {"u": 2, "v": 3}, "const": 0}, "rhs": 19},
                ],
            },
        },
        {
            "stem_id": "smt_09",
            "split": "held-out",
            "difficulty": "L2_medium",
            "domain": "routing_redundancy",
            "scale_iso": 1,
            "query": "Boolean + Integer failover routing: booleans link_primary, link_backup, audit_flag and integer mtu in [1, 5]. Rules: (link_primary XOR link_backup) must hold; audit_flag == true; if link_backup is true then mtu >= 4; if link_primary is true then mtu <= 2; also mtu >= 4. Find a valid satisfying model.",
            "problem": {
                "problem_id": "failover_xor_sat",
                "title": "XOR Failover & MTU Constraint",
                "domain": "routing_redundancy",
                "query_type": "find_model",
                "variables": [
                    {"name": "link_primary", "type": "bool"},
                    {"name": "link_backup", "type": "bool"},
                    {"name": "audit_flag", "type": "bool"},
                    {"name": "mtu", "type": "int", "min": 1, "max": 5},
                ],
                "constraints": [
                    {"op": "xor", "args": ["link_primary", "link_backup"]},
                    {"op": "==", "lhs": "audit_flag", "rhs": True},
                    {"op": "implies", "if": "link_backup", "then": {"op": ">=", "lhs": "mtu", "rhs": 4}},
                    {"op": "implies", "if": "link_primary", "then": {"op": "<=", "lhs": "mtu", "rhs": 2}},
                    {"op": ">=", "lhs": "mtu", "rhs": 4},
                ],
            },
        },
        {
            "stem_id": "smt_10",
            "split": "held-out",
            "difficulty": "L2_medium",
            "domain": "capacity_verification",
            "scale_iso": 2,
            "query": "Verify candidate assignment {q_a: 6, q_b: 5, q_c: 4} for integer variables in [1, 10] with constraints: q_a + q_b + q_c <= 15, q_a - q_b >= 2, and q_b > q_c. Answer VALID_SAT or INVALID_UNSAT.",
            "problem": {
                "problem_id": "verify_capacity_invalid",
                "title": "Subtle Difference Constraint Breach",
                "domain": "capacity_verification",
                "query_type": "verify_assignment",
                "variables": [
                    {"name": "q_a", "type": "int", "min": 1, "max": 10},
                    {"name": "q_b", "type": "int", "min": 1, "max": 10},
                    {"name": "q_c", "type": "int", "min": 1, "max": 10},
                ],
                "constraints": [
                    {"op": "<=", "lhs": {"linear": {"q_a": 1, "q_b": 1, "q_c": 1}, "const": 0}, "rhs": 15},
                    {"op": ">=", "lhs": {"linear": {"q_a": 1, "q_b": -1}, "const": 0}, "rhs": 2},
                    {"op": ">", "lhs": "q_b", "rhs": "q_c"},
                ],
                "candidate_assignment": {"q_a": 6, "q_b": 5, "q_c": 4},  # 6 - 5 = 1 < 2 -> INVALID_UNSAT
            },
        },
        {
            "stem_id": "smt_11",
            "split": "held-out",
            "difficulty": "L3_hard",
            "domain": "knapsack_sla",
            "scale_iso": 2,
            "query": "Maximize SLA utility 12*m1 + 19*m2 + 7*m3 subject to integers m1 in [0, 5], m2 in [0, 4], m3 in [0, 6], total memory 4*m1 + 7*m2 + 2*m3 <= 22, and m1 + m2 + m3 <= 5.",
            "problem": {
                "problem_id": "knapsack_utility_max",
                "title": "Discrete Service Utility Knapsack",
                "domain": "knapsack_sla",
                "query_type": "optimize",
                "variables": [
                    {"name": "m1", "type": "int", "min": 0, "max": 5},
                    {"name": "m2", "type": "int", "min": 0, "max": 4},
                    {"name": "m3", "type": "int", "min": 0, "max": 6},
                ],
                "constraints": [
                    {"op": "<=", "lhs": {"linear": {"m1": 4, "m2": 7, "m3": 2}, "const": 0}, "rhs": 22},
                    {"op": "<=", "lhs": {"linear": {"m1": 1, "m2": 1, "m3": 1}, "const": 0}, "rhs": 5},
                ],
                "objective": {
                    "sense": "maximize",
                    "expr": {"linear": {"m1": 12, "m2": 19, "m3": 7}, "const": 0},
                },
            },
        },
        {
            "stem_id": "smt_12",
            "split": "held-out",
            "difficulty": "L3_hard",
            "domain": "disjunctive_unsat",
            "scale_iso": 1,
            "query": "Check satisfiability of booleans p, q and integers x, y in [0, 8]: (p OR q), (p implies x >= 6), (q implies y >= 6), AND x + y <= 5. Is this SAT or UNSAT?",
            "problem": {
                "problem_id": "disjunctive_sum_unsat",
                "title": "Disjunctive Floor vs Joint Cap Conflict",
                "domain": "disjunctive_unsat",
                "query_type": "check_sat",
                "variables": [
                    {"name": "p", "type": "bool"},
                    {"name": "q", "type": "bool"},
                    {"name": "x", "type": "int", "min": 0, "max": 8},
                    {"name": "y", "type": "int", "min": 0, "max": 8},
                ],
                "constraints": [
                    {"op": "or", "args": ["p", "q"]},
                    {"op": "implies", "if": "p", "then": {"op": ">=", "lhs": "x", "rhs": 6}},
                    {"op": "implies", "if": "q", "then": {"op": ">=", "lhs": "y", "rhs": 6}},
                    {"op": "<=", "lhs": {"op": "+", "args": ["x", "y"]}, "rhs": 5},
                ],
            },
        },
    ]


def _render_isomorphic_query(base_spec: dict[str, Any], iso: ConstraintProblem, rename_map: dict[str, str]) -> str:
    return (
        f"Symbolic Constraint System '{iso.title}' ({iso.domain}). "
        f"Variables and constraints have been alpha-renamed and scaled from the original specification. "
        f"Query type: {iso.query_type}.\n"
        f"{iso.describe_compact()}"
    )


def build_smt_benchmark_bundle() -> dict[str, Any]:
    """Generate deterministic base + isomorphic SMT benchmark bundle (24 tasks)."""
    base_specs = _base_smt_problems()
    tasks: list[dict[str, Any]] = []
    problems_index: dict[str, Any] = {"base": {}, "isomorphic": {}}

    for spec in base_specs:
        base_prob = ConstraintProblem.from_dict({**spec["problem"], "variant": "base"})
        base_sol = solve_constraint_problem(base_prob)
        problems_index["base"][base_prob.problem_id] = base_prob.to_dict()

        tasks.append({
            "taskId": f"{spec['stem_id']}_base",
            "stemId": spec["stem_id"],
            "problemId": base_prob.problem_id,
            "variant": "base",
            "problemSha256": base_prob.canonical_sha256(),
            "split": spec["split"],
            "difficulty": spec["difficulty"],
            "domain": spec["domain"],
            "queryType": base_prob.query_type,
            "query": spec["query"],
            "expectedStatus": base_sol["status"],
            "expectedDecision": base_sol["decision"],
            "expectedObjective": base_sol.get("objective_value"),
            "oracleModel": base_sol.get("model"),
            "oracleBackend": base_sol.get("backend"),
            "oracleVersion": SMT_ORACLE_VERSION,
        })

        iso_prob, rename_map = create_isomorphic_smt_variant(
            base_prob,
            scale_constants=int(spec.get("scale_iso", 1)),
            prefix="sym",
        )
        iso_sol = solve_constraint_problem(iso_prob)
        problems_index["isomorphic"][iso_prob.problem_id] = iso_prob.to_dict()

        tasks.append({
            "taskId": f"{spec['stem_id']}_iso",
            "stemId": spec["stem_id"],
            "problemId": iso_prob.problem_id,
            "variant": "isomorphic",
            "problemSha256": iso_prob.canonical_sha256(),
            "renameMap": rename_map,
            "scaleFactor": int(spec.get("scale_iso", 1))
            if all(v.var_type != "bool" for v in base_prob.variables.values())
            else 1,
            "split": spec["split"],
            "difficulty": spec["difficulty"],
            "domain": spec["domain"],
            "queryType": iso_prob.query_type,
            "query": _render_isomorphic_query(spec, iso_prob, rename_map),
            "expectedStatus": iso_sol["status"],
            "expectedDecision": iso_sol["decision"],
            "expectedObjective": iso_sol.get("objective_value"),
            "oracleModel": iso_sol.get("model"),
            "oracleBackend": iso_sol.get("backend"),
            "oracleVersion": SMT_ORACLE_VERSION,
        })

    return {
        "suiteId": "smt_constraints_24",
        "title": "Symbolic SMT / Constraint Satisfaction & Optimization Suite (QF_LIA + Bool + QF_LRA)",
        "oracleVersion": SMT_ORACLE_VERSION,
        "problems": problems_index,
        "tasks": tasks,
        "summary": {
            "totalTasks": len(tasks),
            "devTasks": sum(1 for t in tasks if t["split"] == "dev"),
            "heldOutTasks": sum(1 for t in tasks if t["split"] == "held-out"),
            "problemsCount": len(base_specs),
        },
    }


# ---------------------------------------------------------------------------
# Persistence, Loaders, Schema-Linking & GBNF / JSON Schema Builders
# ---------------------------------------------------------------------------

def write_generalization_benchmarks(out_dir: Path = GEN_DATA_DIR) -> dict[str, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    scm_bundle = build_scm_benchmark_bundle()
    smt_bundle = build_smt_benchmark_bundle()
    scm_path = out_dir / "scm_continuous_benchmark.json"
    smt_path = out_dir / "smt_constraints_benchmark.json"
    scm_path.write_text(json.dumps(scm_bundle, indent=2), encoding="utf-8")
    smt_path.write_text(json.dumps(smt_bundle, indent=2), encoding="utf-8")
    return {"scm_continuous": scm_path, "smt_constraints": smt_path}


def load_scm_benchmark(path: Path = SCM_BENCHMARK_PATH) -> dict[str, Any]:
    if not path.exists():
        write_generalization_benchmarks(path.parent)
    return json.loads(path.read_text(encoding="utf-8"))


def load_smt_benchmark(path: Path = SMT_BENCHMARK_PATH) -> dict[str, Any]:
    if not path.exists():
        write_generalization_benchmarks(path.parent)
    return json.loads(path.read_text(encoding="utf-8"))


def build_scm_json_schema(scm: ContinuousSCM) -> dict[str, Any]:
    """Flat GBNF / llguidance-compatible JSON Schema restricting node names & labels."""
    node_names = list(scm.topological_order)
    kv_item = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "var": {"type": "string", "enum": node_names},
            "value": {"type": "number"},
        },
        "required": ["var", "value"],
    }
    return {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "reasoning": {"type": "string"},
            "label": {
                "type": "string",
                "enum": ["backward_reasoning", "intervention", "coherence", "counterfactual"],
            },
            "input_pairs": {"type": "array", "items": kv_item},
            "factual_pairs": {"type": "array", "items": kv_item},
            "target_var": {"type": "string", "enum": node_names},
            "proposed_target_value": {"type": ["number", "null"]},
            "threshold": {"type": ["number", "null"]},
        },
        "required": [
            "reasoning",
            "label",
            "input_pairs",
            "factual_pairs",
            "target_var",
            "proposed_target_value",
            "threshold",
        ],
    }


def build_smt_json_schema(problem: ConstraintProblem) -> dict[str, Any]:
    """Flat GBNF / llguidance-compatible JSON Schema forcing genuine symbolic formalization."""
    var_names = list(problem.variables.keys())
    linear_term = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "var": {"type": "string", "enum": var_names},
            "coef": {"type": "number"},
        },
        "required": ["var", "coef"],
    }
    atom_cmp = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "terms": {"type": "array", "items": linear_term},
            "op": {"type": "string", "enum": ["<=", "<", ">=", ">", "==", "!="]},
            "rhs": {"type": "number"},
        },
        "required": ["terms", "op", "rhs"],
    }
    constraint_item = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "kind": {
                "type": "string",
                "enum": ["linear", "implies", "and", "or", "xor", "all_different"],
            },
            "terms": {"type": "array", "items": linear_term},
            "op": {"type": "string", "enum": ["<=", "<", ">=", ">", "==", "!="]},
            "rhs": {"type": "number"},
            "if_atom": atom_cmp,
            "then_atom": atom_cmp,
            "atoms": {"type": "array", "items": atom_cmp},
            "vars": {"type": "array", "items": {"type": "string", "enum": var_names}},
        },
        "required": ["kind"],
    }
    var_decl = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "name": {"type": "string", "enum": var_names},
            "var_type": {"type": "string", "enum": ["int", "bool", "real"]},
            "min": {"type": ["number", "null"]},
            "max": {"type": ["number", "null"]},
        },
        "required": ["name", "var_type"],
    }
    return {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "reasoning": {"type": "string"},
            "query_type": {
                "type": "string",
                "enum": ["check_sat", "find_model", "optimize", "verify_assignment"],
            },
            "variables": {"type": "array", "items": var_decl},
            "constraints": {"type": "array", "items": constraint_item},
            "objective_sense": {
                "type": "string",
                "enum": ["none", "minimize", "maximize"],
            },
            "objective_terms": {"type": "array", "items": linear_term},
            "candidate_assignment": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "var": {"type": "string", "enum": var_names},
                        "num_val": {"type": ["number", "null"]},
                        "bool_val": {"type": ["boolean", "null"]},
                    },
                    "required": ["var"],
                },
            },
        },
        "required": ["reasoning", "query_type", "variables", "constraints", "objective_sense"],
    }


def _atom_dict_to_constraint(atom: dict[str, Any]) -> dict[str, Any]:
    terms = atom.get("terms") or []
    lin: dict[str, float] = {}
    for t in terms:
        vn = str(t.get("var") or "").strip()
        if vn:
            lin[vn] = lin.get(vn, 0.0) + float(t.get("coef", 1.0))
    op = str(atom.get("op") or "==").strip()
    rhs = float(atom.get("rhs", 0.0))
    return {"op": op, "lhs": {"linear": lin, "const": 0.0}, "rhs": rhs}


def compile_llm_smt_spec_to_problem(
    spec: dict[str, Any],
    *,
    fallback_template: ConstraintProblem,
) -> ConstraintProblem:
    """Compile an LLM-formalized flat JSON spec into an executable ConstraintProblem (zero GT constraint copying)."""
    qt = str(spec.get("query_type") or fallback_template.query_type).strip()
    vars_list: list[dict[str, Any]] = []
    seen_vars: set[str] = set()
    for item in spec.get("variables") or []:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        name = str(item["name"]).strip()
        if name not in fallback_template.variables or name in seen_vars:
            continue
        seen_vars.add(name)
        vtype = str(item.get("var_type") or item.get("type") or fallback_template.variables[name].var_type).lower()
        vars_list.append({
            "name": name,
            "type": vtype,
            "min": item.get("min"),
            "max": item.get("max"),
        })

    compiled_constraints: list[dict[str, Any]] = []
    for c in spec.get("constraints") or []:
        if not isinstance(c, dict):
            continue
        kind = str(c.get("kind") or "linear").lower()
        if kind == "linear":
            if c.get("terms"):
                compiled_constraints.append(_atom_dict_to_constraint(c))
        elif kind == "implies":
            if (
                isinstance(c.get("if_atom"), dict)
                and isinstance(c.get("then_atom"), dict)
                and c["if_atom"].get("terms")
                and c["then_atom"].get("terms")
            ):
                compiled_constraints.append({
                    "op": "implies",
                    "if": _atom_dict_to_constraint(c["if_atom"]),
                    "then": _atom_dict_to_constraint(c["then_atom"]),
                })
        elif kind in ("and", "or", "xor"):
            atoms = [_atom_dict_to_constraint(a) for a in (c.get("atoms") or []) if isinstance(a, dict) and a.get("terms")]
            if atoms:
                compiled_constraints.append({"op": kind, "args": atoms})
        elif kind == "all_different":
            vs = [str(v) for v in (c.get("vars") or []) if str(v) in fallback_template.variables]
            if len(vs) >= 2:
                compiled_constraints.append({"op": "all_different", "vars": vs})

    obj_sense = str(spec.get("objective_sense") or "none").lower()
    obj_terms = spec.get("objective_terms") or []
    objective: dict[str, Any] | None = None
    if obj_sense in ("minimize", "maximize") and obj_terms:
        olin: dict[str, float] = {}
        for t in obj_terms:
            vn = str(t.get("var") or "").strip()
            if vn:
                olin[vn] = olin.get(vn, 0.0) + float(t.get("coef", 1.0))
        if olin:
            objective = {"sense": obj_sense, "expr": {"linear": olin, "const": 0.0}}

    cand: dict[str, Any] | None = None
    if spec.get("candidate_assignment"):
        cand = {}
        for entry in spec.get("candidate_assignment") or []:
            if not isinstance(entry, dict) or not entry.get("var"):
                continue
            vn = str(entry["var"])
            if entry.get("bool_val") is not None:
                cand[vn] = bool(entry["bool_val"])
            elif entry.get("num_val") is not None:
                cand[vn] = entry["num_val"]

    return ConstraintProblem.from_dict({
        "problem_id": f"{fallback_template.problem_id}_llm_compiled",
        "title": fallback_template.title,
        "domain": fallback_template.domain,
        "variant": fallback_template.variant,
        "query_type": qt,
        "variables": vars_list,
        "constraints": compiled_constraints,
        "objective": objective,
        "candidate_assignment": cand,
    })


def link_scm_variables(scm: ContinuousSCM, query: str) -> list[dict[str, Any]]:
    q_low = (query or "").lower()
    linked: list[dict[str, Any]] = []
    for name in scm.topological_order:
        node = scm.nodes[name]
        score = 0
        if re.search(rf"\b{re.escape(name.lower())}\b", q_low):
            score += 10
        for tok in re.findall(r"[a-z]{4,}", node.description.lower()):
            if tok in q_low:
                score += 2
        if score > 0:
            linked.append({"var": name, "unit": node.unit, "score": score})
    linked.sort(key=lambda r: (-r["score"], r["var"]))
    return linked


def link_smt_variables(problem: ConstraintProblem, query: str) -> list[dict[str, Any]]:
    q_low = (query or "").lower()
    linked: list[dict[str, Any]] = []
    for name, var in problem.variables.items():
        score = 1
        if re.search(rf"\b{re.escape(name.lower())}\b", q_low):
            score += 10
        linked.append({"var": name, "type": var.var_type, "score": score})
    linked.sort(key=lambda r: (-r["score"], r["var"]))
    return linked
