#!/usr/bin/env python3
"""Generate thesis-ready LaTeX tables, Markdown summaries, and vector SVG figures for MUDILab campaigns.

Zero external dependencies (Python stdlib only) so it runs identically on Windows 11, Linux, and CI.
Strictly enforces physical energy domain isolation: hardware measurements (`cpu_package`, `gpu_board`)
are NEVER mixed with analytical cloud estimates (`cloud_server`) in tables or Pareto charts.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import html
import json
import math
from pathlib import Path
from typing import Any

STRATEGIES = [
    "C0_direct_llm",
    "A1_llm_tools_fixed",
    "A2_llm_tools_typed",
    "B1_py_number_only",
    "B2_py_explained",
    "B3_py_single_pass",
]

STRATEGY_SHORT = {
    "C0_direct_llm": "C0 (No Tool)",
    "A1_llm_tools_fixed": "A1 (LLM Base)",
    "A2_llm_tools_typed": "A2 (LLM Cat.)",
    "B1_py_number_only": "B1 (Py 2-Step)",
    "B2_py_explained": "B2 (Py 3-Step)",
    "B3_py_single_pass": "B3 (Py 1-Pass)",
}

STRATEGY_COLORS = {
    "C0_direct_llm": "#64748b",
    "A1_llm_tools_fixed": "#ea580c",
    "A2_llm_tools_typed": "#d97706",
    "B1_py_number_only": "#0284c7",
    "B2_py_explained": "#6366f1",
    "B3_py_single_pass": "#059669",
}

BRANCHES = ["cond_prob", "inter", "coherence", "counterfactual"]

FAILURE_LABELS_IT = {
    "direct_numeric_hallucination": "Allucinazione numerica diretta (C0)",
    "direct_no_number": "Assenza valore numerico (C0)",
    "direct_coherence_mismatch": "Errore coerenza diretto (C0)",
    "tool_not_called": "Tool non invocato (Track A)",
    "grounding_invalid_variable": "Variabile inesistente nel grafo",
    "grounding_invalid_state": "Stato non valido per la variabile",
    "grounding_wrong_mapping": "Mappatura semantica errata",
    "grounding_arity_mismatch": "Errore numero variabili (arity)",
    "grounding_missing_evidence": "Evidenza mancante",
    "grounding_missing_output": "Target output mancante",
    "grounding_parse_error": "Errore parsing JSON/struttura",
    "label_error": "Classificazione ramo causale errata",
    "tool_runtime_error": "Errore runtime / connessione",
}


def latex_escape(text: str) -> str:
    rep = {
        "\\": r"\textbackslash{}",
        "_": r"\_",
        "%": r"\%",
        "&": r"\&",
        "#": r"\#",
        "$": r"\$",
        "{": r"\{",
        "}": r"\}",
        "~": r"\textasciitilde{}",
        "^": r"\textasciicircum{}",
    }
    return "".join(rep.get(ch, ch) for ch in str(text))


def wilson_ci(k: int, n: int, z: float = 1.959963984540054) -> tuple[float, float] | None:
    if n <= 0:
        return None
    p = k / n
    denom = 1.0 + z * z / n
    center = (p + z * z / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + z * z / (4.0 * n)) / n)) / denom
    return round(max(0.0, center - half) * 100.0, 1), round(min(1.0, center + half) * 100.0, 1)


def mcnemar_exact_p(b: int, c: int) -> float:
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    p = sum(math.comb(n, i) * (0.5 ** n) for i in range(0, k + 1))
    return min(1.0, 2.0 * p)


def normalize_run_record(r: dict[str, Any], source_file: str) -> dict[str, Any] | None:
    verdict = r.get("verdict")
    if not isinstance(verdict, dict):
        return None
    if r.get("executionStatus") == "FAILED_BEFORE_INFERENCE":
        return None
    energy = r.get("energy") if isinstance(r.get("energy"), dict) else {}
    domain = str(energy.get("domain") or r.get("energyDomain") or "unavailable").strip().lower()
    if domain in ("", "none"):
        domain = "unavailable"
    # Skip completely dead runtime runs (0 ms latency and tool_runtime_error)
    lat = r.get("totalLatencyMs")
    if (lat is None or float(lat) <= 0) and verdict.get("failureCategory") == "tool_runtime_error":
        return None

    gross_j = energy.get("grossJ")
    inc_j = energy.get("incrementalJ")
    raw_status = str(energy.get("rawStatus") or energy.get("qualityBadge") or "").upper()
    q_verdict = str(energy.get("qualityVerdict") or "").lower()
    is_valid_hw = (
        domain in ("cpu_package", "gpu_board", "host_emi")
        and (raw_status == "VALID" or q_verdict == "valid")
    )

    return {
        "sourceFile": source_file,
        "suiteId": str(r.get("suiteId") or "insurance_161"),
        "taskId": str(r.get("taskId") or ""),
        "ramo": str(r.get("ramo") or ""),
        "networkVariant": str(r.get("networkVariant") or "base"),
        "model": str(r.get("model") or "unknown"),
        "strategyId": str(r.get("strategyId") or ""),
        "executionTarget": str(r.get("executionTarget") or ("local_ollama" if domain == "cpu_package" else "cloud_model")),
        "energyDomain": domain,
        "energyMethod": str(energy.get("method") or ""),
        "grossJ": float(gross_j) if gross_j is not None else None,
        "incrementalJ": float(inc_j) if inc_j is not None else None,
        "isValidHw": is_valid_hw,
        "latencyMs": float(lat) if lat is not None else None,
        "promptTokens": int(r.get("totalPromptTokens") or 0),
        "completionTokens": int(r.get("totalCompletionTokens") or 0),
        "overallCorrect": bool(verdict.get("overallCorrect")),
        "labelOk": verdict.get("labelOk"),
        "mappingOk": verdict.get("mappingOk"),
        "failureCategory": str(verdict.get("failureCategory") or "none"),
        "toolCalled": any(tc.get("name") == "cau_inference" for tc in (r.get("toolCalls") or [])),
        "steps": r.get("steps") if isinstance(r.get("steps"), list) else [],
        "phaseBreakdown": r.get("phaseBreakdown") if isinstance(r.get("phaseBreakdown"), dict) else None,
    }


def load_runs(paths: list[Path], include_suites: set[str] | None = None) -> list[dict[str, Any]]:
    dedup: dict[tuple[str, str, str, str, str], dict[str, Any]] = {}
    for p in paths:
        if not p.exists():
            continue
        data = json.loads(p.read_text(encoding="utf-8"))
        raw_runs = data.get("runs") if isinstance(data, dict) else None
        if not isinstance(raw_runs, list):
            continue
        for r in raw_runs:
            if not isinstance(r, dict):
                continue
            nr = normalize_run_record(r, p.name)
            if nr is None or nr["strategyId"] not in STRATEGIES:
                continue
            if include_suites and nr["suiteId"] not in include_suites:
                continue
            key = (nr["energyDomain"], nr["model"], nr["suiteId"], nr["taskId"], nr["strategyId"])
            dedup[key] = nr
    return list(dedup.values())


def filter_paired_runs(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep only (energyDomain, model, suiteId, taskId) keys that have all 6 strategies present."""
    by_task: dict[tuple[str, str, str, str], dict[str, dict[str, Any]]] = defaultdict(dict)
    for r in runs:
        by_task[(r["energyDomain"], r["model"], r["suiteId"], r["taskId"])][r["strategyId"]] = r
    paired: list[dict[str, Any]] = []
    for key, strat_map in by_task.items():
        if all(st in strat_map for st in STRATEGIES):
            for st in STRATEGIES:
                paired.append(strat_map[st])
    return paired


def compute_group_stats(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
    for r in runs:
        groups[(r["energyDomain"], r["model"], r["strategyId"])].append(r)

    stats: list[dict[str, Any]] = []
    for (dom, model, st), items in sorted(groups.items(), key=lambda kv: (kv[0][0], kv[0][1], STRATEGIES.index(kv[0][2]))):
        n = len(items)
        ok = sum(1 for x in items if x["overallCorrect"])
        ci = wilson_ci(ok, n)
        e_g = [x["grossJ"] for x in items if x["grossJ"] is not None]
        e_i = [x["incrementalJ"] for x in items if x["incrementalJ"] is not None]
        lats = [x["latencyMs"] for x in items if x["latencyMs"] is not None]
        val_hw = sum(1 for x in items if x["isValidHw"])
        pin = sum(x["promptTokens"] for x in items) / n
        pout = sum(x["completionTokens"] for x in items) / n
        base_items = [x for x in items if x["networkVariant"] == "base"]
        pert_items = [x for x in items if x["networkVariant"] == "perturbed"]
        base_ok = sum(1 for x in base_items if x["overallCorrect"])
        pert_ok = sum(1 for x in pert_items if x["overallCorrect"])

        by_branch = {}
        for br in BRANCHES:
            sub = [x for x in items if x["ramo"] == br]
            by_branch[br] = {"n": len(sub), "correct": sum(1 for x in sub if x["overallCorrect"])}

        # Optional per-phase energy if present
        prefill_j = [float(x["phaseBreakdown"]["prefillEnergyJ"]) for x in items if x["phaseBreakdown"] and x["phaseBreakdown"].get("prefillEnergyJ") is not None]
        decode_j = [float(x["phaseBreakdown"]["decodeEnergyJ"]) for x in items if x["phaseBreakdown"] and x["phaseBreakdown"].get("decodeEnergyJ") is not None]

        fails = Counter(x["failureCategory"] for x in items if x["failureCategory"] != "none")
        stats.append({
            "energyDomain": dom,
            "model": model,
            "strategyId": st,
            "n": n,
            "correct": ok,
            "accuracyPct": round(ok / n * 100.0, 1),
            "ci95": list(ci) if ci else None,
            "meanEnergyGrossJ": round(sum(e_g) / len(e_g), 2) if e_g else None,
            "meanEnergyIncJ": round(sum(e_i) / len(e_i), 2) if e_i else None,
            "ecpcGrossJ": round(sum(e_g) / ok, 2) if (ok > 0 and e_g) else None,
            "ecpcIncJ": round(sum(e_i) / ok, 2) if (ok > 0 and e_i) else None,
            "validHwCount": val_hw,
            "validHwPct": round(val_hw / n * 100.0, 1),
            "meanLatencyMs": round(sum(lats) / len(lats), 1) if lats else None,
            "meanPromptTokens": round(pin, 1),
            "meanCompletionTokens": round(pout, 1),
            "meanTotalTokens": round(pin + pout, 1),
            "meanPrefillJ": round(sum(prefill_j) / len(prefill_j), 3) if prefill_j else None,
            "meanDecodeJ": round(sum(decode_j) / len(decode_j), 3) if decode_j else None,
            "baseCorrect": base_ok,
            "baseN": len(base_items),
            "pertCorrect": pert_ok,
            "pertN": len(pert_items),
            "byBranch": by_branch,
            "failures": dict(fails),
        })
    return stats


def compute_pareto_flags(rows: list[dict[str, Any]]) -> set[tuple[str, str]]:
    """Return (model, strategyId) keys on the Accuracy(max) vs ECPC(min) Pareto frontier within one domain."""
    valid = [r for r in rows if r["ecpcGrossJ"] is not None and r["accuracyPct"] > 0]
    frontier: set[tuple[str, str]] = set()
    for a in valid:
        dominated = False
        for b in valid:
            if (b["model"], b["strategyId"]) == (a["model"], a["strategyId"]):
                continue
            if b["accuracyPct"] >= a["accuracyPct"] and b["ecpcGrossJ"] <= a["ecpcGrossJ"]:
                if b["accuracyPct"] > a["accuracyPct"] or b["ecpcGrossJ"] < a["ecpcGrossJ"]:
                    dominated = True
                    break
        if not dominated:
            frontier.add((a["model"], a["strategyId"]))
    return frontier


def compute_mcnemar(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    pairs_spec = [
        ("B3_py_single_pass", "C0_direct_llm"),
        ("B3_py_single_pass", "A1_llm_tools_fixed"),
        ("B3_py_single_pass", "A2_llm_tools_typed"),
        ("B1_py_number_only", "A1_llm_tools_fixed"),
        ("B1_py_number_only", "A2_llm_tools_typed"),
        ("B3_py_single_pass", "B1_py_number_only"),
        ("B1_py_number_only", "B2_py_explained"),
    ]
    out: list[dict[str, Any]] = []
    domains = sorted({r["energyDomain"] for r in runs})
    for dom in domains:
        dom_runs = [r for r in runs if r["energyDomain"] == dom]
        models = sorted({r["model"] for r in dom_runs})
        scopes: list[tuple[str, list[dict[str, Any]]]] = [(m, [r for r in dom_runs if r["model"] == m]) for m in models]
        if len(models) > 1:
            scopes.append(("POOLED (tutti i modelli)", dom_runs))
        for scope_label, sub in scopes:
            lookup = {(r["model"], r["suiteId"], r["taskId"], r["strategyId"]): r["overallCorrect"] for r in sub}
            keys = sorted({(r["model"], r["suiteId"], r["taskId"]) for r in sub})
            for sa, sb in pairs_spec:
                a_only = sum(1 for k in keys if lookup.get((*k, sa)) and not lookup.get((*k, sb)))
                b_only = sum(1 for k in keys if not lookup.get((*k, sa)) and lookup.get((*k, sb)))
                out.append({
                    "energyDomain": dom,
                    "scope": scope_label,
                    "nPairs": len(keys),
                    "stratA": sa,
                    "stratB": sb,
                    "aOnly": a_only,
                    "bOnly": b_only,
                    "pExact": round(mcnemar_exact_p(a_only, b_only), 6),
                })
    return out


# ---------------------------------------------------------------------------
# Pure-Python Vector SVG Chart Generators (light thesis theme, crisp typography)
# ---------------------------------------------------------------------------

def render_pareto_svg(domain: str, rows: list[dict[str, Any]], title: str) -> str:
    pts = [r for r in rows if r["ecpcGrossJ"] is not None and r["ecpcGrossJ"] > 0]
    W, H = 760, 440
    ml, mr, mt, mb = 78, 175, 58, 62
    pw, ph = W - ml - mr, H - mt - mb

    if not pts:
        return f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="160"><rect width="100%" height="100%" fill="#ffffff"/><text x="30" y="85" font-family="Arial, sans-serif" font-size="14" fill="#334155">Nessun punto con ECPC finito nel dominio {html.escape(domain)}.</text></svg>'

    # Use log10 scale for ECPC (since C0/A1 can be 10-50x higher than B3)
    min_e = min(r["ecpcGrossJ"] for r in pts)
    max_e = max(r["ecpcGrossJ"] for r in pts)
    log_min = math.floor(math.log10(max(1.0, min_e * 0.7)) * 2) / 2
    log_max = math.ceil(math.log10(max_e * 1.35) * 2) / 2
    if log_max <= log_min:
        log_max = log_min + 1.0

    def x_of(e_val: float) -> float:
        return ml + ((math.log10(max(1.0, e_val)) - log_min) / (log_max - log_min)) * pw

    def y_of(acc_pct: float) -> float:
        return mt + ph - (max(0.0, min(105.0, acc_pct)) / 105.0) * ph

    frontier = compute_pareto_flags(rows)
    models = sorted({r["model"] for r in pts})
    shapes = ["circle", "square", "triangle", "diamond"]
    model_shape = {m: shapes[i % len(shapes)] for i, m in enumerate(models)}

    lines: list[str] = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">',
        '<rect width="100%" height="100%" fill="#ffffff"/>',
        f'<text x="{ml}" y="26" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="bold" fill="#0f172a">{html.escape(title)}</text>',
        f'<text x="{ml}" y="44" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#475569">Dominio energetico isolato: {html.escape(domain)} — Migliore: in alto a sinistra (alta accuratezza, basso ECPC)</text>',
    ]

    # Grid Y (0..100%)
    for yv in [0, 20, 40, 60, 80, 100]:
        yy = y_of(yv)
        lines.append(f'<line x1="{ml}" y1="{yy:.1f}" x2="{ml+pw}" y2="{yy:.1f}" stroke="#e2e8f0" stroke-width="1"/>')
        lines.append(f'<text x="{ml-10}" y="{yy+4:.1f}" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="10.5" fill="#475569">{yv}%</text>')

    # Grid X (log ticks)
    cand_ticks = [10, 20, 30, 50, 100, 200, 300, 500, 1000, 2000, 3000]
    for tv in cand_ticks:
        lt = math.log10(tv)
        if log_min <= lt <= log_max:
            xx = x_of(tv)
            lines.append(f'<line x1="{xx:.1f}" y1="{mt}" x2="{xx:.1f}" y2="{mt+ph}" stroke="#e2e8f0" stroke-width="1"/>')
            lines.append(f'<text x="{xx:.1f}" y="{mt+ph+18}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="10.5" fill="#475569">{tv} J</text>')

    # Axes
    lines.append(f'<line x1="{ml}" y1="{mt}" x2="{ml}" y2="{mt+ph}" stroke="#334155" stroke-width="1.4"/>')
    lines.append(f'<line x1="{ml}" y1="{mt+ph}" x2="{ml+pw}" y2="{mt+ph}" stroke="#334155" stroke-width="1.4"/>')
    lines.append(f'<text x="{ml+pw/2:.1f}" y="{H-14}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="bold" fill="#1e293b">ECPC — Energy Cost per Correct Answer (J/corretta, scala log)</text>')
    lines.append(f'<text x="20" y="{mt+ph/2:.1f}" text-anchor="middle" transform="rotate(-90 20 {mt+ph/2:.1f})" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" font-weight="bold" fill="#1e293b">Accuratezza Esatta (%)</text>')

    # Pareto frontier polyline
    front_pts = sorted([r for r in pts if (r["model"], r["strategyId"]) in frontier], key=lambda r: r["ecpcGrossJ"])
    if len(front_pts) >= 2:
        poly = " ".join(f"{x_of(r['ecpcGrossJ']):.1f},{y_of(r['accuracyPct']):.1f}" for r in front_pts)
        lines.append(f'<polyline points="{poly}" fill="none" stroke="#059669" stroke-width="2" stroke-dasharray="5,4"/>')

    # Points
    for r in pts:
        cx, cy = x_of(r["ecpcGrossJ"]), y_of(r["accuracyPct"])
        col = STRATEGY_COLORS.get(r["strategyId"], "#334155")
        is_f = (r["model"], r["strategyId"]) in frontier
        stroke = "#0f172a" if is_f else "#ffffff"
        sw = "2" if is_f else "1.2"
        sh = model_shape[r["model"]]
        if sh == "circle":
            lines.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="6.5" fill="{col}" stroke="{stroke}" stroke-width="{sw}"/>')
        elif sh == "square":
            lines.append(f'<rect x="{cx-5.5:.1f}" y="{cy-5.5:.1f}" width="11" height="11" fill="{col}" stroke="{stroke}" stroke-width="{sw}"/>')
        elif sh == "triangle":
            lines.append(f'<polygon points="{cx:.1f},{cy-7:.1f} {cx-6.5:.1f},{cy+5.5:.1f} {cx+6.5:.1f},{cy+5.5:.1f}" fill="{col}" stroke="{stroke}" stroke-width="{sw}"/>')
        else:
            lines.append(f'<polygon points="{cx:.1f},{cy-7:.1f} {cx+6.5:.1f},{cy:.1f} {cx:.1f},{cy+7:.1f} {cx-6.5:.1f},{cy:.1f}" fill="{col}" stroke="{stroke}" stroke-width="{sw}"/>')
        lbl = r["strategyId"].split("_")[0]
        dy = -10 if r["accuracyPct"] < 96 else 16
        lines.append(f'<text x="{cx:.1f}" y="{cy+dy:.1f}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="9.5" font-weight="bold" fill="#0f172a">{lbl}</text>')

    # Legend (right margin)
    lx = ml + pw + 16
    ly = mt + 10
    lines.append(f'<text x="{lx}" y="{ly}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" font-weight="bold" fill="#0f172a">Strategie</text>')
    for idx, st in enumerate(STRATEGIES):
        yy = ly + 18 + idx * 19
        lines.append(f'<rect x="{lx}" y="{yy-9}" width="10" height="10" rx="2" fill="{STRATEGY_COLORS[st]}"/>')
        lines.append(f'<text x="{lx+15}" y="{yy}" font-family="DejaVu Sans, Arial, sans-serif" font-size="10" fill="#334155">{html.escape(STRATEGY_SHORT[st])}</text>')

    ly2 = ly + 18 + len(STRATEGIES) * 19 + 16
    lines.append(f'<text x="{lx}" y="{ly2}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" font-weight="bold" fill="#0f172a">Modelli</text>')
    for idx, m in enumerate(models):
        yy = ly2 + 18 + idx * 20
        sh = model_shape[m]
        if sh == "circle":
            lines.append(f'<circle cx="{lx+5}" cy="{yy-4}" r="4.5" fill="#475569"/>')
        elif sh == "square":
            lines.append(f'<rect x="{lx+1}" y="{yy-8}" width="8" height="8" fill="#475569"/>')
        elif sh == "triangle":
            lines.append(f'<polygon points="{lx+5},{yy-9} {lx},{yy} {lx+10},{yy}" fill="#475569"/>')
        else:
            lines.append(f'<polygon points="{lx+5},{yy-9} {lx+10},{yy-4} {lx+5},{yy+1} {lx},{yy-4}" fill="#475569"/>')
        short_m = m if len(m) <= 22 else m[:20] + "…"
        lines.append(f'<text x="{lx+15}" y="{yy}" font-family="DejaVu Sans, Arial, sans-serif" font-size="9.5" fill="#334155">{html.escape(short_m)}</text>')

    ly3 = ly2 + 18 + len(models) * 20 + 14
    lines.append(f'<line x1="{lx}" y1="{ly3-4}" x2="{lx+14}" y2="{ly3-4}" stroke="#059669" stroke-width="2" stroke-dasharray="4,3"/>')
    lines.append(f'<text x="{lx+18}" y="{ly3}" font-family="DejaVu Sans, Arial, sans-serif" font-size="9.5" fill="#059669">Frontiera Pareto</text>')

    lines.append("</svg>")
    return "\n".join(lines)


def render_base_vs_perturbed_svg(domain: str, runs: list[dict[str, Any]], title: str) -> str:
    W, H = 740, 380
    ml, mr, mt, mb = 64, 30, 58, 72
    pw, ph = W - ml - mr, H - mt - mb

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">',
        '<rect width="100%" height="100%" fill="#ffffff"/>',
        f'<text x="{ml}" y="26" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="bold" fill="#0f172a">{html.escape(title)}</text>',
        f'<text x="{ml}" y="44" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#475569">Verifica anti-memorizzazione (Rete Base vs Rete Perturbata Dirichlet) — Dominio: {html.escape(domain)}</text>',
    ]

    def y_of(v: float) -> float:
        return mt + ph - (v / 100.0) * ph

    for yv in [0, 20, 40, 60, 80, 100]:
        yy = y_of(yv)
        lines.append(f'<line x1="{ml}" y1="{yy:.1f}" x2="{ml+pw}" y2="{yy:.1f}" stroke="#e2e8f0" stroke-width="1"/>')
        lines.append(f'<text x="{ml-8}" y="{yy+4:.1f}" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="10.5" fill="#475569">{yv}%</text>')

    lines.append(f'<line x1="{ml}" y1="{mt}" x2="{ml}" y2="{mt+ph}" stroke="#334155" stroke-width="1.3"/>')
    lines.append(f'<line x1="{ml}" y1="{mt+ph}" x2="{ml+pw}" y2="{mt+ph}" stroke="#334155" stroke-width="1.3"/>')

    slot_w = pw / len(STRATEGIES)
    bar_w = min(32.0, slot_w * 0.34)
    for i, st in enumerate(STRATEGIES):
        sub = [r for r in runs if r["strategyId"] == st]
        b_sub = [r for r in sub if r["networkVariant"] == "base"]
        p_sub = [r for r in sub if r["networkVariant"] == "perturbed"]
        b_acc = (sum(1 for r in b_sub if r["overallCorrect"]) / len(b_sub) * 100.0) if b_sub else 0.0
        p_acc = (sum(1 for r in p_sub if r["overallCorrect"]) / len(p_sub) * 100.0) if p_sub else 0.0

        cx = ml + (i + 0.5) * slot_w
        # Base bar
        bh = (b_acc / 100.0) * ph
        lines.append(f'<rect x="{cx-bar_w-2:.1f}" y="{mt+ph-bh:.1f}" width="{bar_w:.1f}" height="{bh:.1f}" rx="2" fill="#0284c7"/>')
        lines.append(f'<text x="{cx-bar_w/2-2:.1f}" y="{mt+ph-bh-5:.1f}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="9.5" fill="#0369a1">{b_acc:.0f}%</text>')
        # Perturbed bar
        ph_b = (p_acc / 100.0) * ph
        lines.append(f'<rect x="{cx+2:.1f}" y="{mt+ph-ph_b:.1f}" width="{bar_w:.1f}" height="{ph_b:.1f}" rx="2" fill="#059669"/>')
        lines.append(f'<text x="{cx+bar_w/2+2:.1f}" y="{mt+ph-ph_b-5:.1f}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="9.5" fill="#047857">{p_acc:.0f}%</text>')

        lines.append(f'<text x="{cx:.1f}" y="{mt+ph+18}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="10.5" font-weight="bold" fill="#1e293b">{html.escape(STRATEGY_SHORT[st])}</text>')

    # Legend
    lines.append(f'<rect x="{ml}" y="{H-26}" width="12" height="12" rx="2" fill="#0284c7"/>')
    lines.append(f'<text x="{ml+17}" y="{H-16}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#334155">Rete Base</text>')
    lines.append(f'<rect x="{ml+105}" y="{H-26}" width="12" height="12" rx="2" fill="#059669"/>')
    lines.append(f'<text x="{ml+122}" y="{H-16}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#334155">Rete Perturbata (Dirichlet)</text>')
    lines.append("</svg>")
    return "\n".join(lines)


def render_error_taxonomy_svg(domain: str, runs: list[dict[str, Any]], title: str) -> str:
    fails = Counter(r["failureCategory"] for r in runs if not r["overallCorrect"] and r["failureCategory"] != "none")
    items = fails.most_common(10)
    W = 740
    row_h = 30
    mt, mb, ml, mr = 58, 30, 260, 60
    H = mt + mb + max(1, len(items)) * row_h
    pw = W - ml - mr
    max_v = max((v for _, v in items), default=1)

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">',
        '<rect width="100%" height="100%" fill="#ffffff"/>',
        f'<text x="20" y="26" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="bold" fill="#0f172a">{html.escape(title)}</text>',
        f'<text x="20" y="44" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#475569">Distribuzione delle cause di fallimento su tutti i run errati — Dominio: {html.escape(domain)}</text>',
    ]
    total_err = sum(fails.values()) or 1
    for i, (cat, cnt) in enumerate(items):
        yy = mt + i * row_h
        bw = (cnt / max_v) * pw
        lbl = FAILURE_LABELS_IT.get(cat, cat)
        col = "#dc2626" if cat.startswith("direct_") else ("#ea580c" if cat == "tool_not_called" else "#2563eb")
        lines.append(f'<text x="{ml-10}" y="{yy+16}" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="10.5" fill="#1e293b">{html.escape(lbl)}</text>')
        lines.append(f'<rect x="{ml}" y="{yy+4}" width="{bw:.1f}" height="18" rx="3" fill="{col}" opacity="0.88"/>')
        lines.append(f'<text x="{ml+bw+6:.1f}" y="{yy+16}" font-family="DejaVu Sans, Arial, sans-serif" font-size="10.5" font-weight="bold" fill="#334155">{cnt} ({cnt/total_err*100:.1f}%)</text>')
    lines.append("</svg>")
    return "\n".join(lines)


def build_latex_tables(
    cloud_stats: list[dict[str, Any]],
    local_stats: list[dict[str, Any]],
    mcnemar_rows: list[dict[str, Any]],
    cloud_runs: list[dict[str, Any]],
    local_runs: list[dict[str, Any]],
) -> str:
    tex: list[str] = [
        "% ==============================================================================",
        "% CasualWatt x NCAS (Neuro-Symbolic Causal Assessment Suite) — Tabelle LaTeX Automatiche per la Tesi",
        "% Generato da: scripts/generate_mudilab_thesis_pack.py",
        "% Richiede: \\usepackage{booktabs,graphicx,amsmath}",
        "% Principio metrologico: separazione rigorosa per dominio energetico fisico",
        "%   (cloud_server EcoLogits/analitico vs cpu_package hardware locale).",
        "% ==============================================================================",
        "",
    ]

    def emit_main_table(rows: list[dict[str, Any]], dom_label: str, caption: str, label: str) -> None:
        if not rows:
            return
        frontier = compute_pareto_flags(rows)
        is_hw = dom_label != "cloud_server"
        tex.extend([
            r"\begin{table}[htbp]",
            r"\centering",
            f"\\caption{{{caption}}}",
            f"\\label{{{label}}}",
            r"\resizebox{\textwidth}{!}{%",
            r"\begin{tabular}{llrrrrrrrrr}" if is_hw else r"\begin{tabular}{llrrrrrrrr}",
            r"\toprule",
            (
                r"Modello & Versione & Esatte & Acc.\ \% (IC 95\%) & $E_{\text{gross}}$ (J) & ECPC (J) & Lat.\ (ms) & Tok In/Out & Valid \% & Pareto \\"
                if is_hw
                else r"Modello & Versione & Esatte & Acc.\ \% (IC 95\%) & $E_{\text{gross}}$ (J) & ECPC (J) & Lat.\ (ms) & Tok In/Out & Pareto \\"
            ),
            r"\midrule",
        ])
        for r in rows:
            ci_s = f"[{r['ci95'][0]:.1f}, {r['ci95'][1]:.1f}]" if r["ci95"] else "--"
            eg_s = f"{r['meanEnergyGrossJ']:.2f}" if r["meanEnergyGrossJ"] is not None else "--"
            ec_s = f"{r['ecpcGrossJ']:.2f}" if r["ecpcGrossJ"] is not None else r"$\infty$"
            lat_s = f"{r['meanLatencyMs']:.0f}" if r["meanLatencyMs"] is not None else "--"
            tok_s = f"{r['meanPromptTokens']:.0f}/{r['meanCompletionTokens']:.0f}"
            par_s = r"\textbf{Sì}" if (r["model"], r["strategyId"]) in frontier else "No"
            st_lbl = latex_escape(STRATEGY_SHORT.get(r["strategyId"], r["strategyId"]))
            m_lbl = r"\texttt{" + latex_escape(r["model"]) + "}"
            if is_hw:
                tex.append(
                    f"{m_lbl} & {st_lbl} & {r['correct']}/{r['n']} & {r['accuracyPct']:.1f} {ci_s} & {eg_s} & {ec_s} & {lat_s} & {tok_s} & {r['validHwPct']:.1f} & {par_s} \\\\"
                )
            else:
                tex.append(
                    f"{m_lbl} & {st_lbl} & {r['correct']}/{r['n']} & {r['accuracyPct']:.1f} {ci_s} & {eg_s} & {ec_s} & {lat_s} & {tok_s} & {par_s} \\\\"
                )
        tex.extend([
            r"\bottomrule",
            r"\end{tabular}%",
            r"}",
            r"\end{table}",
            "",
        ])

    emit_main_table(
        cloud_stats,
        "cloud_server",
        "Risultati sperimentali NCAS su modelli Cloud (dominio isolato \\texttt{cloud\\_server}, stima analitica/EcoLogits, run accoppiati).",
        "tab:mudilab_cloud_summary",
    )

    emit_main_table(
        local_stats,
        "cpu_package",
        "Risultati sperimentali NCAS su modelli locali Ollama con sensore hardware CPU (dominio isolato \\texttt{cpu\\_package}).",
        "tab:mudilab_local_cpu",
    )

    # Table: McNemar paired tests
    if mcnemar_rows:
        tex.extend([
            r"\begin{table}[htbp]",
            r"\centering",
            r"\caption{Test esatti accoppiati di McNemar tra le architetture NCAS (Track B vs Track A e controllo C0).}",
            r"\label{tab:mudilab_mcnemar}",
            r"\resizebox{\textwidth}{!}{%",
            r"\begin{tabular}{lllrrrr}",
            r"\toprule",
            r"Dominio & Ambito & Confronto (A vs B) & Coppie $n$ & Solo A & Solo B & $p$-value esatto \\",
            r"\midrule",
        ])
        for m in mcnemar_rows:
            if m["nPairs"] == 0:
                continue
            sa = STRATEGY_SHORT[m["stratA"]].split(" ")[0]
            sb = STRATEGY_SHORT[m["stratB"]].split(" ")[0]
            p_str = f"\\textbf{{{m['pExact']:.6f}}}" if m["pExact"] < 0.05 else f"{m['pExact']:.6f}"
            tex.append(
                f"\\texttt{{{latex_escape(m['energyDomain'])}}} & {latex_escape(m['scope'])} & {sa} vs {sb} & {m['nPairs']} & {m['aOnly']} & {m['bOnly']} & {p_str} \\\\"
            )
        tex.extend([
            r"\bottomrule",
            r"\end{tabular}%",
            r"}",
            r"\end{table}",
            "",
        ])

    # Table: Base vs Perturbed anti-memorization (pooled per domain & strategy)
    all_dom_pairs = [("cloud_server", cloud_runs), ("cpu_package", local_runs)]
    tex.extend([
        r"\begin{table}[htbp]",
        r"\centering",
        r"\caption{Verifica anti-memorizzazione: accuratezza su Rete Base contro Rete Perturbata (Dirichlet) per strategia e dominio.}",
        r"\label{tab:mudilab_base_perturbed}",
        r"\resizebox{\textwidth}{!}{%",
        r"\begin{tabular}{llrrrrr}",
        r"\toprule",
        r"Dominio & Versione & Base (esatte/n) & Base (\%) & Perturbata (esatte/n) & Perturbata (\%) & $\Delta$ (Pert.$-$Base) \\",
        r"\midrule",
    ])
    for dom, d_runs in all_dom_pairs:
        if not d_runs:
            continue
        for st in STRATEGIES:
            sub = [r for r in d_runs if r["strategyId"] == st]
            b_sub = [r for r in sub if r["networkVariant"] == "base"]
            p_sub = [r for r in sub if r["networkVariant"] == "perturbed"]
            if not b_sub and not p_sub:
                continue
            b_ok = sum(1 for r in b_sub if r["overallCorrect"])
            p_ok = sum(1 for r in p_sub if r["overallCorrect"])
            b_pct = (b_ok / len(b_sub) * 100.0) if b_sub else 0.0
            p_pct = (p_ok / len(p_sub) * 100.0) if p_sub else 0.0
            delta = f"{p_pct - b_pct:+.1f}\\%" if (b_sub and p_sub) else "--"
            tex.append(
                f"\\texttt{{{latex_escape(dom)}}} & {latex_escape(STRATEGY_SHORT[st])} & {b_ok}/{len(b_sub)} & {b_pct:.1f}\\% & {p_ok}/{len(p_sub)} & {p_pct:.1f}\\% & {delta} \\\\"
            )
    tex.extend([
        r"\bottomrule",
        r"\end{tabular}%",
        r"}",
        r"\end{table}",
        "",
    ])

    # Table: Prose Overhead B2 vs B1
    prose_rows: list[str] = []
    for stats_list in (cloud_stats, local_stats):
        by_m: dict[tuple[str, str], dict[str, dict[str, Any]]] = defaultdict(dict)
        for r in stats_list:
            by_m[(r["energyDomain"], r["model"])][r["strategyId"]] = r
        for (dom, m), smap in sorted(by_m.items()):
            if "B1_py_number_only" in smap and "B2_py_explained" in smap:
                b1, b2 = smap["B1_py_number_only"], smap["B2_py_explained"]
                e1, e2 = b1["meanEnergyGrossJ"], b2["meanEnergyGrossJ"]
                l1, l2 = b1["meanLatencyMs"], b2["meanLatencyMs"]
                if e1 and e2:
                    de = e2 - e1
                    pct_inc = (de / e1) * 100.0
                    share_b2 = (de / e2) * 100.0
                    dl = (l2 - l1) if (l1 is not None and l2 is not None) else 0.0
                    prose_rows.append(
                        f"\\texttt{{{latex_escape(dom)}}} & \\texttt{{{latex_escape(m)}}} & {e1:.2f} & {e2:.2f} & +{de:.2f} (+{pct_inc:.1f}\\%) & {share_b2:.1f}\\% & +{dl:.0f} ms \\\\"
                    )
    if prose_rows:
        tex.extend([
            r"\begin{table}[htbp]",
            r"\centering",
            r"\caption{Sovrapprezzo energetico e di latenza introdotto dal passo esplicativo finale (\texttt{B2} rispetto a \texttt{B1}).}",
            r"\label{tab:mudilab_prose_overhead}",
            r"\resizebox{\textwidth}{!}{%",
            r"\begin{tabular}{llrrrrr}",
            r"\toprule",
            r"Dominio & Modello & $E_{\text{B1}}$ (J) & $E_{\text{B2}}$ (J) & $\Delta E_{\text{prosa}}$ (J / \%) & Quota su B2 & $\Delta$ Latenza \\",
            r"\midrule",
            *prose_rows,
            r"\bottomrule",
            r"\end{tabular}%",
            r"}",
            r"\end{table}",
            "",
        ])

    # Table: Error taxonomy
    tex.extend([
        r"\begin{table}[htbp]",
        r"\centering",
        r"\caption{Tassonomia delle cause di errore per traccia sperimentale (Controllo C0, Track A LLM-Tools, Track B Python-Orchestrated).}",
        r"\label{tab:mudilab_error_taxonomy}",
        r"\resizebox{\textwidth}{!}{%",
        r"\begin{tabular}{llrrrr}",
        r"\toprule",
        r"Dominio & Categoria di Fallimento & C0 & Track A (A1+A2) & Track B (B1+B2+B3) & Totale \\",
        r"\midrule",
    ])
    for dom, d_runs in all_dom_pairs:
        if not d_runs:
            continue
        cats = Counter(r["failureCategory"] for r in d_runs if not r["overallCorrect"] and r["failureCategory"] != "none")
        for cat, tot in cats.most_common():
            c0_n = sum(1 for r in d_runs if r["strategyId"] == "C0_direct_llm" and r["failureCategory"] == cat)
            ta_n = sum(1 for r in d_runs if r["strategyId"].startswith("A") and r["failureCategory"] == cat)
            tb_n = sum(1 for r in d_runs if r["strategyId"].startswith("B") and r["failureCategory"] == cat)
            lbl = FAILURE_LABELS_IT.get(cat, cat)
            tex.append(f"\\texttt{{{latex_escape(dom)}}} & {latex_escape(lbl)} & {c0_n} & {ta_n} & {tb_n} & {tot} \\\\")
    tex.extend([
        r"\bottomrule",
        r"\end{tabular}%",
        r"}",
        r"\end{table}",
        "",
    ])

    return "\n".join(tex)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate LaTeX tables, Markdown summary, and SVG figures for MUDILab thesis chapters.")
    parser.add_argument("--inputs", nargs="+", required=True, help="List of MUDILab campaign JSON files.")
    parser.add_argument("--suites", nargs="*", default=[], help="Optional suiteId allowlist (e.g. insurance_161 asia_bnlearn).")
    parser.add_argument("--keep-unpaired", action="store_true", help="Do not require all 6 strategies per task.")
    parser.add_argument("--out-dir", default="docs/tesi_mudilab", help="Output directory for generated tables and figures.")
    args = parser.parse_args()

    in_paths = [Path(p) for p in args.inputs]
    suite_filter = set(args.suites) if args.suites else None
    all_runs = load_runs(in_paths, include_suites=suite_filter)
    runs = all_runs if args.keep_unpaired else filter_paired_runs(all_runs)

    cloud_runs = [r for r in runs if r["energyDomain"] == "cloud_server"]
    local_runs = [r for r in runs if r["energyDomain"] in ("cpu_package", "gpu_board", "host_emi")]

    cloud_stats = compute_group_stats(cloud_runs)
    local_stats = compute_group_stats(local_runs)
    mcnemar_rows = compute_mcnemar(runs)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    tex_content = build_latex_tables(cloud_stats, local_stats, mcnemar_rows, cloud_runs, local_runs)
    (out_dir / "tabelle_tesi_mudilab.tex").write_text(tex_content, encoding="utf-8")

    generated_figs: list[str] = []
    if cloud_runs:
        (out_dir / "figura_pareto_cloud.svg").write_text(
            render_pareto_svg("cloud_server", cloud_stats, "Frontiera di Pareto NCAS — Accuratezza vs ECPC (Cloud)"),
            encoding="utf-8",
        )
        (out_dir / "figura_base_vs_perturbata_cloud.svg").write_text(
            render_base_vs_perturbed_svg("cloud_server", cloud_runs, "NCAS — Accuratezza Rete Base vs Rete Perturbata (Cloud)"),
            encoding="utf-8",
        )
        (out_dir / "figura_errori_cloud.svg").write_text(
            render_error_taxonomy_svg("cloud_server", cloud_runs, "NCAS — Tassonomia degli Errori (Cloud)"),
            encoding="utf-8",
        )
        generated_figs.extend([
            "figura_pareto_cloud.svg",
            "figura_base_vs_perturbata_cloud.svg",
            "figura_errori_cloud.svg",
        ])

    if local_runs:
        (out_dir / "figura_pareto_locale_cpu.svg").write_text(
            render_pareto_svg("cpu_package", local_stats, "Frontiera di Pareto NCAS — Accuratezza vs ECPC (Locale CPU)"),
            encoding="utf-8",
        )
        (out_dir / "figura_errori_locale_cpu.svg").write_text(
            render_error_taxonomy_svg("cpu_package", local_runs, "NCAS — Tassonomia degli Errori (Locale CPU)"),
            encoding="utf-8",
        )
        generated_figs.extend(["figura_pareto_locale_cpu.svg", "figura_errori_locale_cpu.svg"])

    summary_doc = {
        "inputs": [str(p) for p in in_paths],
        "totalLoadedRuns": len(all_runs),
        "totalPairedRuns": len(runs),
        "cloudRuns": len(cloud_runs),
        "localHwRuns": len(local_runs),
        "cloudStats": cloud_stats,
        "localStats": local_stats,
        "mcnemar": mcnemar_rows,
        "generatedFigures": generated_figs,
    }
    (out_dir / "riepilogo_statistico_mudilab.json").write_text(
        json.dumps(summary_doc, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    # Compact Markdown overview
    md = [
        "# Pacchetto Tabelle e Grafici Tesi — NCAS (Neuro-Symbolic Causal Assessment Suite)",
        "",
        f"- **Run caricati**: {len(all_runs)} | **Run accoppiati analizzati**: {len(runs)} (`cloud_server`: {len(cloud_runs)}, hardware locale: {len(local_runs)})",
        f"- **Tabelle LaTeX**: `{out_dir / 'tabelle_tesi_mudilab.tex'}`",
        "- **Figure SVG generate**: " + ", ".join(f"`{f}`" for f in generated_figs),
        "",
        "## Come rigenerare dopo la campagna locale sul tuo PC",
        "```bash",
        "python3 scripts/generate_mudilab_thesis_pack.py \\",
        "  --inputs docs/results/mudilab_live_insurance_161.json docs/results/mudilab_live_asia_sachs.json docs/results/mudilab_live_local_pc.json \\",
        "  --out-dir docs/tesi_mudilab",
        "```",
    ]
    (out_dir / "README_PACCHETTO_TESI.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print(f"Generated thesis pack in {out_dir}: {len(cloud_runs)} cloud paired runs, {len(local_runs)} local HW paired runs, {len(generated_figs)} SVG charts.")


if __name__ == "__main__":
    main()
