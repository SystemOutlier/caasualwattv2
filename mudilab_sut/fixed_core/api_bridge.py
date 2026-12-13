"""JSON stdin/stdout bridge for Express (`src/server/mudilabService.ts`) to invoke mudilab_sut as a black-box workload.

Keeps `mudilab_sut/fixed_core/` as the single mathematical source of truth for BIF parsing,
DAG/CPT certification, exact causal inference, canonical normalization, and oracle evaluation.
"""
from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path
import re
import sys
from typing import Any

from mudilab_sut.fixed_core.benchmark_builder import (
    DATA_ROOT,
    build_and_save_bnlearn_suites,
    generate_certified_suite_for_bif,
)
from mudilab_sut.fixed_core.bif_engine import (
    HAS_PYAGRUM,
    CausalEngine,
    certify_bif_network,
    load_bif_file,
    parse_bif_text,
    perturb_bif_network,
    serialize_bif,
)
from mudilab_sut.fixed_core.evaluator import (
    ORACLE_VERSION,
    evaluate_prediction,
    run_evaluator_golden_audit,
)
from mudilab_sut.fixed_core.normalizer import canonicalize_label, extract_json_object, normalize_translation
from mudilab_sut.fixed_core.pgmpy_sandbox import execute_b4_pgmpy_script
from mudilab_sut.fixed_core.semantic_verifier import prepare_b5_context, verify_semantic_invariants
from mudilab_sut.fixed_core.tools_fixed import cau_inference

CUSTOM_DIR = DATA_ROOT / "custom"


def _ensure_builtin_suites() -> None:
    bn_dir = DATA_ROOT / "bnlearn"
    if not (bn_dir / "asia_benchmark.json").exists() or not (bn_dir / "sachs_benchmark.json").exists():
        build_and_save_bnlearn_suites()


def _file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _network_summary(net_path: Path, display_name: str | None = None) -> dict[str, Any]:
    net = load_bif_file(net_path)
    cert = certify_bif_network(net)
    canonical_name = display_name if (net.name.lower() == "unknown" and display_name) else net.name
    return {
        "name": canonical_name,
        "bifHeaderName": net.name,
        "path": str(net_path),
        "sha256": net.sha256,
        "nodeCount": len(net.node_order),
        "arcCount": len(net.arcs),
        "status": cert.status,
        "isAcyclic": cert.is_acyclic,
        "cptValid": cert.cpt_valid,
        "issues": cert.issues,
        "engineBackend": "pyagrum" if HAS_PYAGRUM else "exact_ve",
        "nodes": [
            {
                "name": n,
                "states": list(net.nodes[n].states),
                "parents": list(net.nodes[n].parents),
            }
            for n in net.node_order
        ],
        "arcs": [{"from": u, "to": v} for u, v in net.arcs],
        "compactDescription": net.describe_compact(),
    }


_CONFUSABLE_COST_VARS = frozenset({
    "ThisCarCost",
    "CarValue",
    "OtherCarCost",
    "PropCost",
    "MedCost",
    "ILiCost",
})
_CONFUSABLE_SKILL_VARS = frozenset({"DrivQuality", "DrivingSkill", "SocioEcon"})
_BRANCH_DIFFICULTY_WEIGHT = {
    "cond_prob": 0,
    "inter": 1,
    "coherence": 2,
    "counterfactual": 3,
}
_DIFFICULTY_LABELS = {
    "L1_easy": "L1 Facile",
    "L2_medium": "L2 Medio",
    "L3_hard": "L3 Difficile",
}


def classify_task_difficulty(
    *,
    ramo: str,
    network_variant: str,
    evidence: dict[str, Any] | None = None,
    intervention: dict[str, Any] | None = None,
    target_variable: str = "",
) -> dict[str, Any]:
    """Deterministic 3-level difficulty rubric (L1_easy / L2_medium / L3_hard).

    Combines Pearl causal rung (cond_prob=0, inter=1, coherence=2, counterfactual=3),
    anti-memorization network perturbation (+1 if perturbed), and lexical twin ambiguity
    (+1 for one confusable cost/driver variable, +2 for >=2 confusable cost variables).
    """
    ev = evidence or {}
    iv = intervention or {}
    vars_used = set(ev.keys()) | set(iv.keys()) | ({target_variable} if target_variable else set())
    cost_hits = len(vars_used & _CONFUSABLE_COST_VARS)
    skill_hits = len(vars_used & _CONFUSABLE_SKILL_VARS)

    score = _BRANCH_DIFFICULTY_WEIGHT.get(ramo, 1)
    reasons: list[str] = [f"branch:{ramo}"]
    if network_variant == "perturbed":
        score += 1
        reasons.append("perturbed_graph")
    if cost_hits >= 2:
        score += 2
        reasons.append("multi_cost_twins")
    elif cost_hits == 1:
        score += 1
        reasons.append("cost_twin")
    elif skill_hits >= 1:
        score += 1
        reasons.append("driver_socio_twin")

    if score <= 1:
        tier = "L1_easy"
    elif score <= 3:
        tier = "L2_medium"
    else:
        tier = "L3_hard"

    return {
        "difficulty": tier,
        "difficultyLabel": _DIFFICULTY_LABELS[tier],
        "difficultyScore": score,
        "difficultyReasons": reasons,
    }


def _difficulty_counts(tasks: list[dict[str, Any]]) -> dict[str, int]:
    return {
        tier: sum(1 for t in tasks if t.get("difficulty") == tier)
        for tier in ("L1_easy", "L2_medium", "L3_hard")
    }


def _load_insurance_tasks() -> list[dict[str, Any]]:
    ins_dir = DATA_ROOT / "insurance"
    base_net = load_bif_file(ins_dir / "insurance_grafo.bif")
    pert_net = load_bif_file(ins_dir / "insurance_grafo_perturbato.bif")
    tasks: list[dict[str, Any]] = []
    with open(ins_dir / "benchmark_161.csv", "r", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            is_pert = "perturbato" in row["rete"]
            variant = "perturbed" if is_pert else "base"
            ev = json.loads(row["evidence_json"]) if row["evidence_json"] else {}
            interv = json.loads(row["intervention_json"]) if row["intervention_json"] else {}
            diff = classify_task_difficulty(
                ramo=row["ramo"],
                network_variant=variant,
                evidence=ev,
                intervention=interv,
                target_variable=row["target_variable"],
            )
            tasks.append({
                "taskId": row["task_id"],
                "query": row["query"],
                "ramo": row["ramo"],
                "expectedLabel": row["etichetta_attesa"],
                "evidence": ev,
                "intervention": interv,
                "contrastState": (row.get("contrast_state") or "").strip() or None,
                "targetVariable": row["target_variable"],
                "targetState": row["target_state"],
                "expectedProbability": float(row["expected_probability"]) if row["expected_probability"] else None,
                "expectedLower": float(row["expected_lower"]) if row["expected_lower"] else None,
                "expectedUpper": float(row["expected_upper"]) if row["expected_upper"] else None,
                "expectedDecision": row["expected_decision"] or None,
                "networkVariant": variant,
                "networkSha256": pert_net.sha256 if is_pert else base_net.sha256,
                "split": row["split"],
                "oracleMethod": row["oracole"],
                **diff,
            })
    return tasks


def _load_json_suite_tasks(json_path: Path) -> list[dict[str, Any]]:
    raw = json.loads(json_path.read_text(encoding="utf-8"))
    out: list[dict[str, Any]] = []
    for t in raw.get("tasks", []):
        ev = t.get("evidence") or {}
        interv = t.get("intervention") or {}
        variant = t.get("network_variant", "base")
        diff = classify_task_difficulty(
            ramo=t["ramo"],
            network_variant=variant,
            evidence=ev,
            intervention=interv,
            target_variable=t["target_variable"],
        )
        out.append({
            "taskId": t["task_id"],
            "query": t["query"],
            "ramo": t["ramo"],
            "expectedLabel": t["etichetta_attesa"],
            "evidence": ev,
            "intervention": interv,
            "contrastState": t.get("contrast_state") or None,
            "targetVariable": t["target_variable"],
            "targetState": t["target_state"],
            "expectedProbability": t.get("expected_probability"),
            "expectedLower": t.get("expected_lower"),
            "expectedUpper": t.get("expected_upper"),
            "expectedDecision": t.get("expected_decision"),
            "networkVariant": variant,
            "networkSha256": t.get("network_sha256", ""),
            "split": t.get("split", "dev"),
            "oracleMethod": t.get("oracle_method", "exact_ve"),
            **diff,
        })
    return out


def _resolve_suite_paths(suite_id: str) -> tuple[Path, Path, str]:
    if suite_id == "insurance_161":
        d = DATA_ROOT / "insurance"
        return d / "insurance_grafo.bif", d / "insurance_grafo_perturbato.bif", "Insurance (27 nodi · Core MUDILab)"
    if suite_id == "asia_bnlearn":
        d = DATA_ROOT / "bnlearn"
        return d / "asia.bif", d / "asia_perturbed.bif", "Asia (8 nodi · bnlearn Medico)"
    if suite_id == "sachs_bnlearn":
        d = DATA_ROOT / "bnlearn"
        return d / "sachs.bif", d / "sachs_perturbed.bif", "Sachs (11 nodi · bnlearn Biologico)"
    safe = re.sub(r"[^a-zA-Z0-9_-]", "", suite_id)
    cdir = CUSTOM_DIR / safe
    if cdir.exists():
        meta = json.loads((cdir / "suite.json").read_text(encoding="utf-8"))
        return cdir / "base.bif", cdir / "perturbed.bif", meta.get("title", safe)
    raise ValueError(f"Unknown suite_id '{suite_id}'")


def handle_catalog() -> dict[str, Any]:
    _ensure_builtin_suites()
    suites: list[dict[str, Any]] = []

    ins_base = DATA_ROOT / "insurance" / "insurance_grafo.bif"
    ins_pert = DATA_ROOT / "insurance" / "insurance_grafo_perturbato.bif"
    ins_csv = DATA_ROOT / "insurance" / "benchmark_161.csv"
    ins_tasks = _load_insurance_tasks()
    suites.append({
        "suiteId": "insurance_161",
        "title": "Insurance Core (161 Query · Base + Perturbata)",
        "domain": "Assicurazioni Auto · Rete originale MUDILab",
        "source": "Mudilab_originale + benchmark deterministico certificato",
        "totalTasks": len(ins_tasks),
        "certified": True,
        "benchmarkSha256": _file_sha256(ins_csv),
        "baseNetwork": _network_summary(ins_base, display_name="Insurance"),
        "perturbedNetwork": _network_summary(ins_pert, display_name="Insurance_Perturbed"),
        "branchCounts": {
            r: sum(1 for t in ins_tasks if t["ramo"] == r)
            for r in ("cond_prob", "inter", "coherence", "counterfactual")
        },
        "difficultyCounts": _difficulty_counts(ins_tasks),
    })

    for sid, title, dom, fname in [
        ("asia_bnlearn", "Asia · bnlearn Standard (24 Query)", "Diagnostica Polmonare · Lauritzen & Spiegelhalter", "asia"),
        ("sachs_bnlearn", "Sachs · bnlearn Standard (24 Query)", "Segnalazione Proteica · Sachs et al.", "sachs"),
    ]:
        bn_dir = DATA_ROOT / "bnlearn"
        bench_path = bn_dir / f"{fname}_benchmark.json"
        tasks = _load_json_suite_tasks(bench_path)
        suites.append({
            "suiteId": sid,
            "title": title,
            "domain": dom,
            "source": "bnlearn Bayesian Network Repository (BIF ufficiale + Dirichlet(1) perturbata)",
            "totalTasks": len(tasks),
            "certified": True,
            "benchmarkSha256": _file_sha256(bench_path),
            "baseNetwork": _network_summary(bn_dir / f"{fname}.bif", display_name=fname.capitalize()),
            "perturbedNetwork": _network_summary(bn_dir / f"{fname}_perturbed.bif", display_name=f"{fname.capitalize()}_Perturbed"),
            "branchCounts": {
                r: sum(1 for t in tasks if t["ramo"] == r)
                for r in ("cond_prob", "inter", "coherence", "counterfactual")
            },
            "difficultyCounts": _difficulty_counts(tasks),
        })

    if CUSTOM_DIR.exists():
        for cdir in sorted(CUSTOM_DIR.iterdir()):
            sjson = cdir / "suite.json"
            if cdir.is_dir() and sjson.exists():
                try:
                    raw = json.loads(sjson.read_text(encoding="utf-8"))
                    tasks = _load_json_suite_tasks(sjson)
                    suites.append({
                        "suiteId": cdir.name,
                        "title": raw.get("title", cdir.name),
                        "domain": "Dataset Esterno Importato",
                        "source": raw.get("source", "Upload utente certificato"),
                        "totalTasks": len(tasks),
                        "certified": bool(raw.get("certified", True)),
                        "benchmarkSha256": _file_sha256(sjson),
                        "baseNetwork": _network_summary(cdir / "base.bif", display_name=cdir.name),
                        "perturbedNetwork": _network_summary(cdir / "perturbed.bif", display_name=f"{cdir.name}_Perturbed"),
                        "branchCounts": {
                            r: sum(1 for t in tasks if t["ramo"] == r)
                            for r in ("cond_prob", "inter", "coherence", "counterfactual")
                        },
                        "difficultyCounts": _difficulty_counts(tasks),
                    })
                except Exception:
                    continue

    return {
        "engineBackend": "pyagrum" if HAS_PYAGRUM else "exact_ve",
        "hasPyAgrum": HAS_PYAGRUM,
        "oracleVersion": ORACLE_VERSION,
        "suites": suites,
    }


def handle_suite_detail(suite_id: str) -> dict[str, Any]:
    _ensure_builtin_suites()
    base_p, pert_p, title = _resolve_suite_paths(suite_id)
    if suite_id == "insurance_161":
        bench_p = DATA_ROOT / "insurance" / "benchmark_161.csv"
        tasks = _load_insurance_tasks()
        disp = "Insurance"
    elif suite_id == "asia_bnlearn":
        bench_p = DATA_ROOT / "bnlearn" / "asia_benchmark.json"
        tasks = _load_json_suite_tasks(bench_p)
        disp = "Asia"
    elif suite_id == "sachs_bnlearn":
        bench_p = DATA_ROOT / "bnlearn" / "sachs_benchmark.json"
        tasks = _load_json_suite_tasks(bench_p)
        disp = "Sachs"
    else:
        bench_p = base_p.parent / "suite.json"
        tasks = _load_json_suite_tasks(bench_p)
        disp = suite_id
    return {
        "suiteId": suite_id,
        "title": title,
        "oracleVersion": ORACLE_VERSION,
        "benchmarkSha256": _file_sha256(bench_p),
        "difficultyCounts": _difficulty_counts(tasks),
        "baseNetwork": _network_summary(base_p, display_name=disp),
        "perturbedNetwork": _network_summary(pert_p, display_name=f"{disp}_Perturbed"),
        "tasks": tasks,
    }


def handle_probe(payload: dict[str, Any]) -> dict[str, Any]:
    suite_id = str(payload.get("suiteId") or "insurance_161")
    variant = str(payload.get("networkVariant") or "base")
    base_p, pert_p, _ = _resolve_suite_paths(suite_id)
    bif_p = pert_p if variant == "perturbed" else base_p
    res = cau_inference(
        label=str(payload.get("label") or "backward_reasoning"),
        input_vars=payload.get("inputVars") or {},
        output_var=payload.get("outputVar"),
        output_val=payload.get("outputVal"),
        bif_path=bif_p,
    )
    return res


def handle_certify(payload: dict[str, Any]) -> dict[str, Any]:
    bif_text = str(payload.get("bifText") or "")
    suite_name = str(payload.get("suiteName") or "custom_bn").strip()
    save_suite = bool(payload.get("save", False))
    csv_text = payload.get("csvText")

    if not bif_text.strip():
        return {"ok": False, "error": "BIF content is empty."}

    net = parse_bif_text(bif_text)
    cert = certify_bif_network(net)
    result: dict[str, Any] = {
        "ok": True,
        "certification": {
            "networkName": cert.network_name,
            "sha256": cert.sha256,
            "nodeCount": cert.node_count,
            "arcCount": cert.arc_count,
            "isAcyclic": cert.is_acyclic,
            "cptValid": cert.cpt_valid,
            "status": cert.status,
            "issues": cert.issues,
            "engineBackend": cert.engine_backend,
        },
        "nodes": [
            {"name": n, "states": list(net.nodes[n].states), "parents": list(net.nodes[n].parents)}
            for n in net.node_order
        ],
        "arcs": [{"from": u, "to": v} for u, v in net.arcs],
    }

    if cert.status != "CERTIFIED":
        result["saved"] = False
        result["generatedTasksCount"] = 0
        return result

    # Validate optional user CSV queries or auto-generate certified 4-branch benchmark
    custom_tasks: list[dict[str, Any]] = []
    csv_issues: list[str] = []
    eng = CausalEngine(net, prefer_pyagrum=False)

    csv_supplied = isinstance(csv_text, str) and bool(csv_text.strip())
    if csv_supplied:
        reader = csv.DictReader(csv_text.splitlines())
        for idx, row in enumerate(reader, 1):
            try:
                ramo = (row.get("ramo") or row.get("branch") or "cond_prob").strip()
                tvar = (row.get("target_variable") or row.get("output_var") or "").strip()
                tstate = (row.get("target_state") or row.get("output_val") or "").strip()
                ev_raw = row.get("evidence_json") or row.get("input_json") or "{}"
                int_raw = row.get("intervention_json") or "{}"
                ev = json.loads(ev_raw) if ev_raw.strip() else {}
                interv = json.loads(int_raw) if int_raw.strip() else {}

                if ramo == "cond_prob":
                    if not ev:
                        raise ValueError("cond_prob branch requires non-empty evidence_json")
                    prob = eng.posterior(tvar, ev)[tstate]
                    exp_p, exp_lo, exp_hi, exp_dec = round(prob, 10), None, None, None
                    exp_lbl = "backward_reasoning"
                elif ramo == "inter":
                    if not interv:
                        raise ValueError(
                            "inter branch requires non-empty intervention_json; refusing to reinterpret evidence_json as do()"
                        )
                    prob = eng.intervention(tvar, interv)[tstate]
                    exp_p, exp_lo, exp_hi, exp_dec = round(prob, 10), None, None, None
                    exp_lbl = "intervention"
                elif ramo == "coherence":
                    if not ev:
                        raise ValueError("coherence branch requires non-empty evidence_json")
                    c = eng.coherence(tvar, tstate, ev)
                    exp_p, exp_lo, exp_hi, exp_dec = round(c["probability"], 10), None, None, c["decision"]
                    exp_lbl = "coherence"
                elif ramo == "counterfactual":
                    if not interv:
                        raise ValueError(
                            "counterfactual branch requires non-empty intervention_json specifying the counterfactual cause"
                        )
                    ck, cv = next(iter(interv.items()))
                    alt_state = (row.get("contrast_state") or row.get("alt_cause_state") or "").strip() or None
                    if ck in ev and tvar in ev:
                        b = eng.conditional_counterfactual_bounds(
                            tvar, tstate, ck, cv, ev[ck], ev[tvar]
                        )
                    else:
                        b = eng.pns_bounds(tvar, tstate, ck, cv, alt_cause_state=alt_state)
                    exp_p, exp_lo, exp_hi, exp_dec = None, round(b["lower"], 10), round(b["upper"], 10), None
                    exp_lbl = "counterfactual"
                else:
                    csv_issues.append(f"Row {idx}: unsupported branch '{ramo}'")
                    continue

                # Cross-check against supplied expected_probability if present
                if row.get("expected_probability") and exp_p is not None:
                    supplied = float(row["expected_probability"])
                    if abs(supplied - exp_p) > 1e-3:
                        csv_issues.append(
                            f"Row {idx} ({row.get('task_id', idx)}): supplied oracle {supplied} differs from exact BIF {exp_p:.6f} -> recomputed exact value used."
                        )

                row_contrast = (row.get("contrast_state") or row.get("alt_cause_state") or "").strip() or None
                custom_tasks.append({
                    "task_id": row.get("task_id") or f"EXT_{idx:02d}",
                    "query": row.get("query") or f"Query {idx} on {tvar}={tstate}",
                    "ramo": ramo,
                    "etichetta_attesa": exp_lbl,
                    "evidence": ev,
                    "intervention": interv,
                    "contrast_state": row_contrast,
                    "target_variable": tvar,
                    "target_state": tstate,
                    "expected_probability": exp_p,
                    "expected_lower": exp_lo,
                    "expected_upper": exp_hi,
                    "expected_decision": exp_dec,
                    "network_variant": "base",
                    "network_sha256": net.sha256,
                    "split": row.get("split") or ("dev" if idx % 2 == 1 else "held-out"),
                    "oracle_method": "certified_exact_recomputed",
                })
            except Exception as exc:
                csv_issues.append(f"Row {idx}: rejected ({exc})")

    safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "_", suite_name.lower()).strip("_") or f"custom_{net.sha256[:6]}"
    pert_net = perturb_bif_network(net, seed=13)
    pert_text = serialize_bif(pert_net)

    if not custom_tasks and not csv_supplied:
        # Auto-generate certified non-degenerate queries directly from the uploaded BIF
        tmp_dir = CUSTOM_DIR / f"_tmp_{safe_id}"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        (tmp_dir / "base.bif").write_text(bif_text, encoding="utf-8")
        (tmp_dir / "perturbed.bif").write_text(pert_text, encoding="utf-8")
        generated = generate_certified_suite_for_bif(
            safe_id,
            tmp_dir / "base.bif",
            tmp_dir / "perturbed.bif",
            phrases={},
            per_branch=5,
            seed=13,
        )
        custom_tasks = generated["tasks"]
        if not save_suite:
            for p in tmp_dir.iterdir():
                p.unlink(missing_ok=True)
            tmp_dir.rmdir()
        else:
            target_dir = CUSTOM_DIR / safe_id
            target_dir.mkdir(parents=True, exist_ok=True)
            (target_dir / "base.bif").write_text(bif_text, encoding="utf-8")
            (target_dir / "perturbed.bif").write_text(pert_text, encoding="utf-8")
            generated["title"] = f"{suite_name} ({len(custom_tasks)} Query · Certificata)"
            generated["source"] = "Upload utente certificato"
            generated["certified"] = True
            (target_dir / "suite.json").write_text(json.dumps(generated, indent=2), encoding="utf-8")
            if tmp_dir != target_dir and tmp_dir.exists():
                for p in tmp_dir.iterdir():
                    p.unlink(missing_ok=True)
                tmp_dir.rmdir()
    elif save_suite and custom_tasks:
        target_dir = CUSTOM_DIR / safe_id
        target_dir.mkdir(parents=True, exist_ok=True)
        (target_dir / "base.bif").write_text(bif_text, encoding="utf-8")
        (target_dir / "perturbed.bif").write_text(pert_text, encoding="utf-8")
        suite_doc = {
            "suite_id": safe_id,
            "title": f"{suite_name} ({len(custom_tasks)} Query · Certificata)",
            "source": "Upload utente (BIF + CSV certificato)",
            "certified": True,
            "tasks": custom_tasks,
        }
        (target_dir / "suite.json").write_text(json.dumps(suite_doc, indent=2), encoding="utf-8")

    result["saved"] = bool(save_suite and custom_tasks)
    result["suiteId"] = safe_id
    result["generatedTasksCount"] = len(custom_tasks)
    result["csvIssues"] = csv_issues
    result["sampleTasks"] = custom_tasks[:8]
    return result


def handle_normalize_and_infer(payload: dict[str, Any]) -> dict[str, Any]:
    suite_id = str(payload.get("suiteId") or "insurance_161")
    variant = str(payload.get("networkVariant") or "base")
    base_p, pert_p, _ = _resolve_suite_paths(suite_id)
    bif_p = pert_p if variant == "perturbed" else base_p
    net = load_bif_file(bif_p)

    raw_label = payload.get("rawLabel")
    raw_payload = payload.get("rawPayload")
    query_str = str(payload.get("query") or "")
    run_sem_verify = bool(payload.get("runSemanticVerify"))
    reasoning_summary = ""
    raw_input_pairs: list[dict[str, Any]] | None = None
    if isinstance(raw_payload, str):
        try:
            parsed_obj = extract_json_object(raw_payload)
            if isinstance(parsed_obj.get("reasoning"), str):
                reasoning_summary = parsed_obj["reasoning"].strip()[:400]
            if isinstance(parsed_obj.get("input_pairs"), list):
                raw_input_pairs = parsed_obj["input_pairs"]
        except Exception:
            pass
    elif isinstance(raw_payload, dict):
        if isinstance(raw_payload.get("reasoning"), str):
            reasoning_summary = str(raw_payload["reasoning"]).strip()[:400]
        if isinstance(raw_payload.get("input_pairs"), list):
            raw_input_pairs = raw_payload["input_pairs"]

    norm = normalize_translation(raw_payload, net, raw_label=raw_label)
    if not norm.ok:
        return {
            "ok": False,
            "canonicalLabel": norm.canonical_label,
            "adjustments": norm.adjustments,
            "errors": norm.errors,
            "failureCategory": norm.failure_category,
            "networkSha256": net.sha256,
            "reasoningSummary": reasoning_summary,
        }

    sem_check: dict[str, Any] | None = None
    if run_sem_verify and query_str:
        sem_check = verify_semantic_invariants(
            query=query_str,
            canonical_label=norm.canonical_label or canonicalize_label(str(raw_label or "")),
            input_vars=norm.input_vars,
            output_var=norm.output_var,
            output_val=norm.output_val,
            net=net,
            raw_input_pairs=raw_input_pairs,
            contrast_state=norm.contrast_state or None,
        )

    inf = cau_inference(
        label=norm.canonical_label or canonicalize_label(str(raw_label or "")),
        input_vars=norm.input_vars,
        output_var=norm.output_var,
        output_val=norm.output_val,
        contrast_state=norm.contrast_state or None,
        network=net,
    )
    inf["canonicalLabel"] = norm.canonical_label
    inf["adjustments"] = list(dict.fromkeys([*norm.adjustments, *inf.get("adjustments", [])]))
    if norm.contrast_state:
        inf["contrastState"] = norm.contrast_state
    elif inf.get("normalized_contrast_state"):
        inf["contrastState"] = inf["normalized_contrast_state"]
    if reasoning_summary:
        inf["reasoningSummary"] = reasoning_summary
    if sem_check is not None:
        inf["semanticCheck"] = sem_check
    return inf


def _as_scalar_str(val: Any) -> str:
    if val is None or isinstance(val, (dict, list)):
        return ""
    return str(val)


def handle_evaluate(payload: dict[str, Any]) -> dict[str, Any]:
    require_tool = payload.get("requireTool")
    require_label = payload.get("requireLabel")
    raw_pred_in = payload.get("predictedInput")
    v = evaluate_prediction(
        ramo=str(payload["ramo"]),
        expected_label=str(payload["expectedLabel"]),
        expected_input=payload.get("expectedInput") or {},
        expected_target_var=str(payload["expectedTargetVar"]),
        expected_target_state=str(payload["expectedTargetState"]),
        expected_contrast_state=_as_scalar_str(payload.get("expectedContrastState")) or None,
        expected_probability=payload.get("expectedProbability"),
        expected_lower=payload.get("expectedLower"),
        expected_upper=payload.get("expectedUpper"),
        expected_decision=payload.get("expectedDecision"),
        predicted_label=_as_scalar_str(payload.get("predictedLabel")),
        predicted_input=raw_pred_in,
        predicted_target_var=_as_scalar_str(payload.get("predictedTargetVar")),
        predicted_target_state=_as_scalar_str(payload.get("predictedTargetState")),
        predicted_contrast_state=_as_scalar_str(payload.get("predictedContrastState")) or None,
        predicted_probability=payload.get("predictedProbability"),
        predicted_lower=payload.get("predictedLower"),
        predicted_upper=payload.get("predictedUpper"),
        predicted_decision=payload.get("predictedDecision"),
        predicted_text=str(payload.get("predictedText") or ""),
        tool_invoked=bool(payload.get("toolInvoked")),
        tool_error=payload.get("toolError"),
        pre_tool_failure_category=str(payload.get("preToolFailureCategory") or ""),
        require_tool=True if require_tool is None else bool(require_tool),
        require_label=True if require_label is None else bool(require_label),
    )
    return {
        "labelOk": v.label_ok,
        "mappingOk": v.mapping_ok,
        "toolOk": v.tool_ok,
        "numberOk": v.number_ok,
        "decisionOk": v.decision_ok,
        "labelStatus": v.label_status,
        "mappingStatus": v.mapping_status,
        "toolStatus": v.tool_status,
        "numberStatus": v.number_status,
        "decisionStatus": v.decision_status,
        "overallCorrect": v.overall_correct,
        "failureCategory": v.failure_category,
        "absError": v.abs_error,
        "notes": v.notes,
        "evaluationMode": v.evaluation_mode,
        "extractedProbability": v.extracted_probability,
        "extractedLower": v.extracted_lower,
        "extractedUpper": v.extracted_upper,
        "extractedDecision": v.extracted_decision,
        "expectedSummary": v.expected_summary,
        "toleranceUsed": v.tolerance_used,
        "oracleVersion": v.oracle_version,
    }


def handle_execute_pgmpy_script(payload: dict[str, Any]) -> dict[str, Any]:
    suite_id = str(payload.get("suiteId") or "insurance_161")
    variant = str(payload.get("networkVariant") or "base")
    base_p, pert_p, _ = _resolve_suite_paths(suite_id)
    bif_p = pert_p if variant == "perturbed" else base_p
    raw_code = str(payload.get("code") or "")
    timeout_s = float(payload.get("timeoutSec") or 12.0)
    return execute_b4_pgmpy_script(raw_code=raw_code, bif_path=bif_p, timeout_s=min(max(timeout_s, 2.0), 30.0))


def handle_prepare_b5_context(payload: dict[str, Any]) -> dict[str, Any]:
    suite_id = str(payload.get("suiteId") or "insurance_161")
    variant = str(payload.get("networkVariant") or "base")
    base_p, pert_p, _ = _resolve_suite_paths(suite_id)
    bif_p = pert_p if variant == "perturbed" else base_p
    net = load_bif_file(bif_p)
    query = str(payload.get("query") or "")
    return prepare_b5_context(query=query, net=net)


def _dispatch(req: dict[str, Any]) -> dict[str, Any]:
    action = req.get("action")
    if action == "catalog":
        return handle_catalog()
    if action == "suite_detail":
        return handle_suite_detail(str(req.get("suiteId") or "insurance_161"))
    if action == "probe":
        return handle_probe(req)
    if action == "certify":
        return handle_certify(req)
    if action == "normalize_and_infer":
        return handle_normalize_and_infer(req)
    if action == "prepare_b5_context":
        return handle_prepare_b5_context(req)
    if action == "execute_pgmpy_script":
        return handle_execute_pgmpy_script(req)
    if action == "evaluate":
        return handle_evaluate(req)
    if action == "audit_evaluator":
        return run_evaluator_golden_audit()
    return {"ok": False, "error": f"Unknown action '{action}'"}


def main() -> None:
    if "--worker" in sys.argv:
        # Redirect any incidental stdout prints to stderr so line-delimited JSON stays clean
        real_stdout = sys.stdout
        sys.stdout = sys.stderr
        for line in sys.stdin:
            raw = line.strip()
            if not raw:
                continue
            try:
                req = json.loads(raw)
                out = _dispatch(req)
            except Exception as exc:
                out = {"ok": False, "error": str(exc)}
            real_stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
            real_stdout.flush()
        return

    req = json.loads(sys.stdin.read() or "{}")
    out = _dispatch(req)
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
