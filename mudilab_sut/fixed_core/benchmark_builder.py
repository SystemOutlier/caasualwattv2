"""Multi-network certified benchmark generator and ground-truth certifier.

Provides:
1. Insurance 161-query certified suite (base + Dirichlet-perturbed BIF).
2. Standard bnlearn Literature suites: Asia (8 nodes) and Sachs (11 nodes),
   each with both base and anti-memorization perturbed BIFs and exact verified oracles.
3. Generic external BIF / benchmark certifier validating DAG, CPTs, anti-degeneracy,
   and exact oracle recomputation.
"""
from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path
from typing import Any

from .bif_engine import (
    BifNetwork,
    CausalEngine,
    certify_bif_network,
    load_bif_file,
    perturb_bif_network,
    serialize_bif,
)

DATA_ROOT = Path(__file__).resolve().parents[1] / "data"

ASIA_PHRASES: dict[str, dict[str, str]] = {
    "asia": {"yes": "the patient recently visited Asia", "no": "the patient did not visit Asia"},
    "tub": {"yes": "the patient has tuberculosis", "no": "the patient does not have tuberculosis"},
    "smoke": {"yes": "the patient is a smoker", "no": "the patient is a non-smoker"},
    "lung": {"yes": "the patient has lung cancer", "no": "the patient does not have lung cancer"},
    "bronc": {"yes": "the patient has bronchitis", "no": "the patient does not have bronchitis"},
    "either": {"yes": "the patient has either tuberculosis or lung cancer", "no": "the patient has neither tuberculosis nor lung cancer"},
    "xray": {"yes": "the chest X-ray is positive", "no": "the chest X-ray is normal"},
    "dysp": {"yes": "the patient suffers from dyspnoea", "no": "the patient does not have dyspnoea"},
}

SACHS_PHRASES: dict[str, dict[str, str]] = {
    "PKC": {"LOW": "PKC activity is LOW", "AVG": "PKC activity is AVG", "HIGH": "PKC activity is HIGH"},
    "PKA": {"LOW": "PKA activity is LOW", "AVG": "PKA activity is AVG", "HIGH": "PKA activity is HIGH"},
    "Raf": {"LOW": "Raf phosphorylation is LOW", "AVG": "Raf phosphorylation is AVG", "HIGH": "Raf phosphorylation is HIGH"},
    "Mek": {"LOW": "Mek phosphorylation is LOW", "AVG": "Mek phosphorylation is AVG", "HIGH": "Mek phosphorylation is HIGH"},
    "Erk": {"LOW": "Erk phosphorylation is LOW", "AVG": "Erk phosphorylation is AVG", "HIGH": "Erk phosphorylation is HIGH"},
    "Akt": {"LOW": "Akt phosphorylation is LOW", "AVG": "Akt phosphorylation is AVG", "HIGH": "Akt phosphorylation is HIGH"},
    "Plcg": {"LOW": "Plcg activity is LOW", "AVG": "Plcg activity is AVG", "HIGH": "Plcg activity is HIGH"},
    "PIP2": {"LOW": "PIP2 concentration is LOW", "AVG": "PIP2 concentration is AVG", "HIGH": "PIP2 concentration is HIGH"},
    "PIP3": {"LOW": "PIP3 concentration is LOW", "AVG": "PIP3 concentration is AVG", "HIGH": "PIP3 concentration is HIGH"},
    "Jnk": {"LOW": "Jnk activity is LOW", "AVG": "Jnk activity is AVG", "HIGH": "Jnk activity is HIGH"},
    "P38": {"LOW": "P38 activity is LOW", "AVG": "P38 activity is AVG", "HIGH": "P38 activity is HIGH"},
}


def _descendants(net: BifNetwork, source: str) -> list[str]:
    children: dict[str, list[str]] = {n: [] for n in net.node_order}
    for u, v in net.arcs:
        children[u].append(v)
    seen: set[str] = set()
    stack = list(children[source])
    while stack:
        cur = stack.pop()
        if cur not in seen:
            seen.add(cur)
            stack.extend(children[cur])
    return [n for n in net.node_order if n in seen]


def _phrase(phrases: dict[str, dict[str, str]], var: str, state: str) -> str:
    return phrases.get(var, {}).get(state, f"{var} is '{state}'")


def generate_certified_suite_for_bif(
    suite_id: str,
    base_bif_path: Path,
    perturbed_bif_path: Path,
    phrases: dict[str, dict[str, str]],
    per_branch: int = 6,
    seed: int = 7,
) -> dict[str, Any]:
    """Deterministically generate non-degenerate, verified queries across all 4 causal branches."""
    base_net = load_bif_file(base_bif_path)
    if not perturbed_bif_path.exists():
        pert_net = perturb_bif_network(base_net, seed=seed)
        perturbed_bif_path.write_text(serialize_bif(pert_net), encoding="utf-8")
    pert_net = load_bif_file(perturbed_bif_path)

    base_cert = certify_bif_network(base_net)
    pert_cert = certify_bif_network(pert_net)
    eng_base = CausalEngine(base_net, prefer_pyagrum=False)
    eng_pert = CausalEngine(pert_net, prefer_pyagrum=False)

    tasks: list[dict[str, Any]] = []
    pairs = [(u, v) for u in base_net.node_order for v in _descendants(base_net, u)]

    # 1. cond_prob (backward reasoning: observe descendant, infer ancestor)
    cnd_count = 0
    for idx, (anc, desc) in enumerate(pairs):
        if cnd_count >= per_branch:
            break
        use_pert = (cnd_count % 2) == 1
        eng = eng_pert if use_pert else eng_base
        net_key = "perturbed" if use_pert else "base"
        net = eng.network
        d_state = net.nodes[desc].states[idx % len(net.nodes[desc].states)]
        a_state = net.nodes[anc].states[(idx + 1) % len(net.nodes[anc].states)]
        try:
            prob = eng.posterior(anc, {desc: d_state})[a_state]
        except Exception:
            continue
        if prob <= 0.005 or prob >= 0.995:
            continue
        cnd_count += 1
        tasks.append({
            "task_id": f"{suite_id.upper()}_CND{cnd_count:02d}",
            "query": f"Given that {_phrase(phrases, desc, d_state)}, how likely is it that {_phrase(phrases, anc, a_state)}?",
            "ramo": "cond_prob",
            "etichetta_attesa": "backward_reasoning",
            "evidence": {desc: d_state},
            "intervention": {},
            "target_variable": anc,
            "target_state": a_state,
            "expected_probability": round(prob, 10),
            "expected_lower": None,
            "expected_upper": None,
            "expected_decision": None,
            "network_variant": net_key,
            "network_sha256": net.sha256,
            "split": "dev" if cnd_count <= per_branch // 2 else "held-out",
            "oracle_method": "exact_ve_posterior",
        })

    # 2. inter (do-intervention: intervene on ancestor, infer descendant)
    int_count = 0
    for idx, (anc, desc) in enumerate(pairs):
        if int_count >= per_branch:
            break
        use_pert = (int_count % 2) == 1
        eng = eng_pert if use_pert else eng_base
        net_key = "perturbed" if use_pert else "base"
        net = eng.network
        a_state = net.nodes[anc].states[idx % len(net.nodes[anc].states)]
        d_state = net.nodes[desc].states[0]
        try:
            prob = eng.intervention(desc, {anc: a_state})[d_state]
        except Exception:
            continue
        if prob <= 0.005 or prob >= 0.995:
            continue
        int_count += 1
        tasks.append({
            "task_id": f"{suite_id.upper()}_INT{int_count:02d}",
            "query": f"If we intervene so that {_phrase(phrases, anc, a_state)}, what is the probability that {_phrase(phrases, desc, d_state)}?",
            "ramo": "inter",
            "etichetta_attesa": "intervention",
            "evidence": {},
            "intervention": {anc: a_state},
            "target_variable": desc,
            "target_state": d_state,
            "expected_probability": round(prob, 10),
            "expected_lower": None,
            "expected_upper": None,
            "expected_decision": None,
            "network_variant": net_key,
            "network_sha256": net.sha256,
            "split": "dev" if int_count <= per_branch // 2 else "held-out",
            "oracle_method": "structural_do_mutilation",
        })

    # 3. coherence (compatibility check against 0.60 threshold, balanced compatible/non_compatibile)
    coh_count = 0
    need_compat = True
    for idx, (anc, desc) in enumerate(pairs):
        if coh_count >= per_branch:
            break
        use_pert = (coh_count % 2) == 1
        eng = eng_pert if use_pert else eng_base
        net_key = "perturbed" if use_pert else "base"
        net = eng.network
        for a_state in net.nodes[anc].states:
            d_state = net.nodes[desc].states[0]
            try:
                res = eng.coherence(anc, a_state, {desc: d_state})
            except Exception:
                continue
            prob = res["probability"]
            if prob <= 0.005 or prob >= 0.995 or abs(prob - 0.60) <= 0.01:
                continue
            if res["compatible"] != need_compat:
                continue
            coh_count += 1
            need_compat = not need_compat
            tasks.append({
                "task_id": f"{suite_id.upper()}_COH{coh_count:02d}",
                "query": f"Are the conditions compatible when {_phrase(phrases, desc, d_state)} and we test whether {_phrase(phrases, anc, a_state)}?",
                "ramo": "coherence",
                "etichetta_attesa": "coherence",
                "evidence": {desc: d_state},
                "intervention": {},
                "target_variable": anc,
                "target_state": a_state,
                "expected_probability": round(prob, 10),
                "expected_lower": None,
                "expected_upper": None,
                "expected_decision": res["decision"],
                "network_variant": net_key,
                "network_sha256": net.sha256,
                "split": "dev" if coh_count <= per_branch // 2 else "held-out",
                "oracle_method": "posterior_coherence_0_60",
            })
            break

    # 4. counterfactual (Tian-Pearl binary / Li-Pearl 2024 non-binary explicit pairwise PNS bounds)
    cf_count = 0
    for idx, (anc, desc) in enumerate(pairs):
        if cf_count >= per_branch:
            break
        use_pert = (cf_count % 2) == 1
        eng = eng_pert if use_pert else eng_base
        net_key = "perturbed" if use_pert else "base"
        net = eng.network
        a_state = net.nodes[anc].states[0]
        alt_state = net.nodes[anc].states[1]
        d_state = net.nodes[desc].states[0]
        is_nonbinary = len(net.nodes[anc].states) > 2
        try:
            b = eng.counterfactual_bounds(
                desc,
                d_state,
                anc,
                a_state,
                alt_cause_state=alt_state,
            )
        except Exception:
            continue
        if round(b["upper"] - b["lower"], 4) <= 0.0005:
            continue
        cf_count += 1
        pns_prefix = (
            "Compute the Li-Pearl non-binary Probability of Necessity and Sufficiency (PNS) bounds"
            if is_nonbinary
            else "Compute the Tian-Pearl Probability of Necessity and Sufficiency (PNS) bounds"
        )
        tasks.append({
            "task_id": f"{suite_id.upper()}_CF{cf_count:02d}",
            "query": (
                f"{pns_prefix} "
                f"that {_phrase(phrases, anc, a_state)} (rather than {_phrase(phrases, anc, alt_state)}) "
                f"is both necessary and sufficient for {_phrase(phrases, desc, d_state)}."
            ),
            "ramo": "counterfactual",
            "etichetta_attesa": "counterfactual",
            "evidence": {},
            "intervention": {anc: a_state},
            "contrast_state": alt_state if is_nonbinary else None,
            "target_variable": desc,
            "target_state": d_state,
            "expected_probability": None,
            "expected_lower": round(b["lower"], 10),
            "expected_upper": round(b["upper"], 10),
            "expected_decision": None,
            "network_variant": net_key,
            "network_sha256": net.sha256,
            "split": "dev" if cf_count <= per_branch // 2 else "held-out",
            "oracle_method": (
                "li_pearl_2024_nonbinary_pns_bounds" if is_nonbinary else "tian_pearl_pns_bounds"
            ),
            "estimand": b["estimand"],
            "estimand_formula": b["estimand_formula"],
            "reference": b["reference"],
        })

    return {
        "suite_id": suite_id,
        "network_name": base_net.name,
        "base_certification": base_cert.__dict__,
        "perturbed_certification": pert_cert.__dict__,
        "total_tasks": len(tasks),
        "tasks": tasks,
    }


def _file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_and_save_bnlearn_suites() -> dict[str, Any]:
    bn_dir = DATA_ROOT / "bnlearn"
    asia = generate_certified_suite_for_bif(
        "asia",
        bn_dir / "asia.bif",
        bn_dir / "asia_perturbed.bif",
        ASIA_PHRASES,
        per_branch=6,
        seed=7,
    )
    sachs = generate_certified_suite_for_bif(
        "sachs",
        bn_dir / "sachs.bif",
        bn_dir / "sachs_perturbed.bif",
        SACHS_PHRASES,
        per_branch=6,
        seed=11,
    )
    asia_json = bn_dir / "asia_benchmark.json"
    sachs_json = bn_dir / "sachs_benchmark.json"
    asia_json.write_text(json.dumps(asia, indent=2), encoding="utf-8")
    sachs_json.write_text(json.dumps(sachs, indent=2), encoding="utf-8")

    manifest_files = [
        "asia.bif",
        "asia_perturbed.bif",
        "asia_benchmark.json",
        "sachs.bif",
        "sachs_perturbed.bif",
        "sachs_benchmark.json",
    ]
    manifest = {
        "schema_version": "ncas-bnlearn-manifest/1.0",
        "pns_nonbinary_policy": "li_pearl_2024_explicit_pairwise",
        "pns_reference": "Li & Pearl (2024), AAAI-24 (arXiv:2208.09568)",
        "files": {
            fname: {
                "sha256": _file_sha256(bn_dir / fname),
                "bytes": (bn_dir / fname).stat().st_size,
            }
            for fname in manifest_files
            if (bn_dir / fname).exists()
        },
        "suites": {
            "asia_bnlearn": {
                "total_tasks": asia["total_tasks"],
                "base_bif_sha256": asia["base_certification"]["sha256"],
                "perturbed_bif_sha256": asia["perturbed_certification"]["sha256"],
            },
            "sachs_bnlearn": {
                "total_tasks": sachs["total_tasks"],
                "base_bif_sha256": sachs["base_certification"]["sha256"],
                "perturbed_bif_sha256": sachs["perturbed_certification"]["sha256"],
            },
        },
    }
    (bn_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return {"asia": asia["total_tasks"], "sachs": sachs["total_tasks"]}


def cross_check_insurance_161() -> dict[str, Any]:
    """Cross-verify all 161 rows of benchmark_161.csv (computed by pyAgrum) against Exact-VE."""
    ins_dir = DATA_ROOT / "insurance"
    eng_base = CausalEngine(load_bif_file(ins_dir / "insurance_grafo.bif"), prefer_pyagrum=False)
    eng_pert = CausalEngine(load_bif_file(ins_dir / "insurance_grafo_perturbato.bif"), prefer_pyagrum=False)

    max_err = 0.0
    checked = 0
    mismatches: list[dict[str, Any]] = []

    with open(ins_dir / "benchmark_161.csv", "r", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            checked += 1
            eng = eng_pert if "perturbato" in row["rete"] else eng_base
            ramo = row["ramo"]
            ev = json.loads(row["evidence_json"]) if row["evidence_json"] else {}
            interv = json.loads(row["intervention_json"]) if row["intervention_json"] else {}
            tvar = row["target_variable"]
            tstate = row["target_state"]

            if ramo == "cond_prob":
                got = eng.posterior(tvar, ev)[tstate]
                exp = float(row["expected_probability"])
                err = abs(got - exp)
            elif ramo == "inter":
                got = eng.intervention(tvar, interv)[tstate]
                exp = float(row["expected_probability"])
                err = abs(got - exp)
            elif ramo == "coherence":
                res = eng.coherence(tvar, tstate, ev)
                exp = float(row["expected_probability"])
                err = abs(res["probability"] - exp)
                if res["decision"] != row["expected_decision"]:
                    mismatches.append({"task_id": row["task_id"], "reason": f"decision {res['decision']} != {row['expected_decision']}"})
            elif ramo == "counterfactual":
                cause_map = interv or ev
                cause_k, cause_v = next(iter(cause_map.items()))
                b = eng.counterfactual_bounds(tvar, tstate, cause_k, cause_v)
                exp_lo = float(row["expected_lower"])
                exp_hi = float(row["expected_upper"])
                # benchmark_161.csv formats counterfactual bounds to 4 decimals (half-ULP = 5e-5)
                err = max(abs(b["lower"] - exp_lo), abs(b["upper"] - exp_hi))
                row_tol = 5.1e-5
            else:
                continue

            if ramo != "counterfactual":
                row_tol = 1e-6

            if err > max_err:
                max_err = err
            if err > row_tol:
                mismatches.append({"task_id": row["task_id"], "ramo": ramo, "err": err})

    return {
        "checked": checked,
        "max_abs_error": max_err,
        "mismatches": mismatches,
        "certified": len(mismatches) == 0 and checked == 161,
    }


if __name__ == "__main__":
    print("Building bnlearn suites...", build_and_save_bnlearn_suites())
    print("Cross-checking Insurance 161 against Exact-VE...", cross_check_insurance_161())
