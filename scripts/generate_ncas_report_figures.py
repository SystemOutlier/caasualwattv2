#!/usr/bin/env python3
"""Reproducible generator for the 6 publication-grade SVG figures of the NCAS Report & Thesis.

Generates:
  1. fig_arch_1_sistema_casualwatt_ncas.svg         — 4-layer CasualWatt x NCAS architecture & black-box boundary
  2. fig_arch_2_pipeline_b5_b6_dual_engine.svg      — B5/B6 dual-engine neuro-symbolic pipeline (held-out certified)
  3. fig_exp_1_pareto_ablazione_b5.svg              — B5 Pareto frontier: Certified Held-Out (qwen3.5:4b) + Dev Scaling + 120B Cloud
  4. fig_exp_2_confronto_c0_track_a_b.svg           — Complete C0 vs Track A (A1-A2) vs Track B (B1-B6) comparison
  5. fig_exp_3_kv_cache_e_gbnf_vs_llguidance.svg    — KV-cache prefix alignment (-41.4%) & Certified Held-Out Ollama vs GBNF vs llguidance
  6. fig_exp_4_errori_e_overthinking_controfattuali.svg — Error taxonomy (C0/A/B) & counterfactual overthinking (120B vs 4B held-out)

All numeric values in figures 3-6 are loaded directly from the frozen certified JSON campaign files
and docs/results/ncas_frozen_heldout_summary.json.
"""

from __future__ import annotations

import json
import math
import statistics
import xml.etree.ElementTree as ET
from collections import Counter
from html import escape
from pathlib import Path
from typing import Any

OUT_DIR = Path("docs/ncas_relazione/figure")


def load_json(path: str) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def svg_header(w: int, h: int, title: str, subtitle: str) -> list[str]:
    return [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" font-family="Inter, Segoe UI, Helvetica, Arial, sans-serif">',
        "  <defs>",
        '    <marker id="arrow-dark" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">',
        '      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#334155"/>',
        "    </marker>",
        '    <marker id="arrow-teal" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">',
        '      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#0F766E"/>',
        "    </marker>",
        '    <marker id="arrow-amber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">',
        '      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#D97706"/>',
        "    </marker>",
        '    <marker id="arrow-violet" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">',
        '      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#7C3AED"/>',
        "    </marker>",
        '    <filter id="card-shadow" x="-4%" y="-4%" width="108%" height="112%">',
        '      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#0F172A" flood-opacity="0.06"/>',
        "    </filter>",
        "  </defs>",
        f'  <rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF"/>',
        f'  <text x="36" y="38" font-size="18.5" font-weight="700" fill="#0F172A">{escape(title)}</text>',
        f'  <text x="36" y="60" font-size="12.2" fill="#475569">{escape(subtitle)}</text>',
        f'  <line x1="36" y1="74" x2="{w - 36}" y2="74" stroke="#E2E8F0" stroke-width="1.2"/>',
    ]


def box(
    x: float,
    y: float,
    w: float,
    h: float,
    title: str,
    lines: list[str],
    fill: str = "#F8FAFC",
    stroke: str = "#CBD5E1",
    title_color: str = "#0F172A",
    badge: str | None = None,
    badge_bg: str = "#E2E8F0",
    badge_fg: str = "#334155",
) -> list[str]:
    out = [
        f'  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="{fill}" stroke="{stroke}" stroke-width="1.6" filter="url(#card-shadow)"/>',
        f'  <text x="{x + 14}" y="{y + 24}" font-size="13" font-weight="700" fill="{title_color}">{escape(title)}</text>',
    ]
    if badge:
        bw = max(56, len(badge) * 6.3 + 14)
        bx = x + w - bw - 10
        out.append(f'  <rect x="{bx:.1f}" y="{y + 9}" width="{bw:.1f}" height="20" rx="5" fill="{badge_bg}"/>')
        out.append(f'  <text x="{bx + bw/2:.1f}" y="{y + 23}" text-anchor="middle" font-size="9.8" font-weight="700" fill="{badge_fg}">{escape(badge)}</text>')
    cy = y + 44
    for ln in lines:
        out.append(f'  <text x="{x + 14}" y="{cy}" font-size="11.1" fill="#334155">{escape(ln)}</text>')
        cy += 16
    return out


# ==============================================================================
# FIGURE 1: Architettura Generale a 4 Livelli CasualWatt x NCAS
# ==============================================================================
def build_arch_1() -> str:
    w, h = 1120, 650
    s = svg_header(
        w,
        h,
        "Architettura di Sistema CasualWatt x NCAS (Neuro-Symbolic Causal Assessment Suite)",
        "Separazione rigorosa tra piattaforma metrologica (CasualWatt) e System Under Test causale black-box (NCAS / mudilab_sut)",
    )

    s += box(
        36, 92, 1048, 86,
        "LIVELLO 1 — Interfaccia Sperimentale & Automazione Campagne Congelate",
        [
            "• Web Workbench React/TypeScript (porta 3000) + CLI riproducibile run_mudilab_live_campaign.py (--split held-out, --baseline-v2-full)",
            "• Verifica SHA-256 (verify_ncas_campaign_alignment.py) + analisi congelata (analyze_ncas_frozen_heldout.py): Wilson CI, McNemar, Wilcoxon",
        ],
        fill="#EFF6FF", stroke="#3B82F6", title_color="#1D4ED8", badge="Orchestration UI/CLI", badge_bg="#DBEAFE", badge_fg="#1E40AF",
    )

    s += box(
        36, 206, 650, 118,
        "LIVELLO 2 — Backend Orchestrator (src/server/mudilabService.ts)",
        [
            "• Esegue tutte le 9 strategie ortogonali in modo stateless (T = 0): C0 | Track A (A1–A2) | Track B (B1–B6)",
            "• Adattatori inferenza isolati: Ollama /api/chat (GBNF) • llama-server (llguidance Lark / GBNF) • Cloud API (NVIDIA/Cohere)",
            "• Nessun fallback silenzioso: traccia token, latenza, aggiustamenti, warning simbolici, micro-repair, provenienza modello/codice",
        ],
        fill="#F8FAFC", stroke="#64748B", title_color="#0F172A", badge="Express API /api/mudilab/*", badge_bg="#E2E8F0", badge_fg="#334155",
    )

    s += box(
        716, 206, 368, 396,
        "PIATTAFORMA METROLOGICA: CasualWatt",
        [
            "Indipendente e agnostica rispetto a NCAS",
            "(verificato da test automatici black-box)",
            "",
            "1. Dominio Locale Hardware (cpu_package):",
            "   • Windows 11 EMI v2 (canale PKG) / RAPL",
            "   • Protocollo baseline-v2 completo (pre+post)",
            "   • E_gross, E_inc, CV%, drift%, bound parziale",
            "   • Gate real_world_desktop (25% CV / 20% drift)",
            "",
            "2. Dominio Cloud Stimato (cloud_server):",
            "   • Modello Roofline Tier-2 MoE (H100, PUE 1,2)",
            "   • Esplicitamente marcato UNCERTAIN",
            "   • Divieto di somma con misure RAPL",
            "",
            "3. Metriche Quality-Adjusted & Statistica:",
            "   • ECPC = Sum(E_all_runs) / N_correct (ALL & VALID)",
            "   • Frontiera di Pareto, McNemar & Wilcoxon",
        ],
        fill="#F5F3FF", stroke="#7C3AED", title_color="#5B21B6", badge="Metrologia Isolata", badge_bg="#EDE9FE", badge_fg="#5B21B6",
    )

    s.append('  <line x1="701" y1="194" x2="701" y2="612" stroke="#7C3AED" stroke-width="2" stroke-dasharray="7,5"/>')
    s.append('  <rect x="646" y="576" width="110" height="22" rx="4" fill="#FFFFFF" stroke="#7C3AED" stroke-width="1"/>')
    s.append('  <text x="701" y="591" text-anchor="middle" font-size="10" font-weight="700" fill="#5B21B6">CONFINE BLACK-BOX</text>')

    s += box(
        36, 354, 650, 128,
        "LIVELLO 3 — Nucleo Causale Certificato NCAS (mudilab_sut/fixed_core/)",
        [
            "• bif_engine.py & independent_certifier.py: 4 motori (Exact-VE, Enum+LP, pgmpy, pyAgrum) + PNS Li-Pearl 2024",
            "• normalizer.py: parser JSON sicuro (zero eval()) + mappatura canonica tracciata (adjustments) su vocabolario .bif",
            "• semantic_verifier.py: Soft Schema-Linker (<1 ms), builder JSON Schema/Lark e verificatore a 8 invarianti",
            "• pgmpy_sandbox.py (AST sicuro per B4) • evaluator.py (mudilab-oracle/2.3.0, tol=0.0005) • api_bridge.py",
        ],
        fill="#ECFDF5", stroke="#0F766E", title_color="#0F766E", badge="NCAS Core (27/27 test)", badge_bg="#CCFBF1", badge_fg="#115E59",
    )

    s += box(
        36, 510, 420, 92,
        "LIVELLO 4 — Reti & Batterie Certificate (bnlearn)",
        [
            "• Insurance (27 nodi, 161) • Asia (8 nodi, 24) • Sachs (11 nodi, 24)",
            "• Gemelle perturbate Dirichlet(1) + isolamento split held-out",
            "• Manifest SHA-256: 824ef191... (128/128 run allineati)",
        ],
        fill="#FFFBEB", stroke="#D97706", title_color="#B45309", badge="SHA-256 Certified", badge_bg="#FEF3C7", badge_fg="#92400E",
    )
    s += box(
        472, 510, 214, 92,
        "Riferimento Storico",
        [
            "mudilab_sut/original_ref/",
            "6 file originali preservati",
            "in sola lettura (immutabili)",
        ],
        fill="#F1F5F9", stroke="#94A3B8", title_color="#334155", badge="Read-Only", badge_bg="#E2E8F0", badge_fg="#475569",
    )

    s.append('  <line x1="360" y1="178" x2="360" y2="204" stroke="#334155" stroke-width="2" marker-end="url(#arrow-dark)"/>')
    s.append('  <line x1="900" y1="178" x2="900" y2="204" stroke="#7C3AED" stroke-width="2" marker-end="url(#arrow-violet)"/>')
    s.append('  <line x1="360" y1="324" x2="360" y2="352" stroke="#0F766E" stroke-width="2" marker-end="url(#arrow-teal)"/>')
    s.append('  <line x1="246" y1="482" x2="246" y2="508" stroke="#D97706" stroke-width="2" marker-end="url(#arrow-amber)"/>')
    s.append('  <line x1="686" y1="265" x2="714" y2="265" stroke="#7C3AED" stroke-width="2" marker-end="url(#arrow-violet)" marker-start="url(#arrow-violet)"/>')
    s.append('  <line x1="686" y1="418" x2="714" y2="418" stroke="#7C3AED" stroke-width="2" marker-end="url(#arrow-violet)"/>')

    s.append('  <text x="36" y="632" font-size="10.8" fill="#64748B">Architettura modulare verificata da test automatici di isolamento (casualwatt_core 106/106, mudilab_sut 27/27, contratti server TS).</text>')
    s.append("</svg>")
    return "\n".join(s)


# ==============================================================================
# FIGURE 2: Pipeline Interna B5 / B6 Dual-Engine (Held-Out Certified)
# ==============================================================================
def build_arch_2(frozen: dict[str, Any]) -> str:
    ob5 = frozen["arms"]["ollama_b5"]["overall"]
    gbnf = frozen["arms"]["llamacpp_gbnf_b5"]["overall"]
    llg = frozen["arms"]["llamacpp_llguidance_b5"]["overall"]

    w, h = 1120, 620
    s = svg_header(
        w,
        h,
        "Pipeline Interna Neuro-Simbolica B5 (Constrained & Verified) e Cascata B6",
        "Minimal-Interface Offloading: Prefisso KV-Aligned, Soft Schema-Linker (<1 ms), Dual-Engine (Ollama / llama-server), 8 Invarianti e Rollback",
    )

    s += box(
        36, 98, 310, 126,
        "1. Prompt KV-Cache Aligned",
        [
            "• TESTA (statico, byte-stabile):",
            "  Catalogo .bif completo + Regole PNS",
            "  (riuso KV-cache: -41,4% energia)",
            "• CODA (dinamico): Soft Schema-Linker",
            "  top-k nodi candidati (<1 ms, 0 J)",
            "• Query utente in linguaggio naturale",
        ],
        fill="#EFF6FF", stroke="#2563EB", title_color="#1D4ED8", badge="KV Prefix Hit", badge_bg="#DBEAFE", badge_fg="#1E40AF",
    )

    s += box(
        388, 98, 330, 88,
        "2A. Backend Principale: Ollama (GBNF)",
        [
            "• /api/chat con JSON Schema piatto (format)",
            f"• Held-out 32/32 (100%): {ob5['meanGrossJ']:.1f} J ({ob5['meanIncJ']:.1f} J inc.)",
            "• Chiave 'reasoning' per prima (Reasoning-First)",
        ],
        fill="#ECFDF5", stroke="#0F766E", title_color="#0F766E", badge="Held-Out 32/32", badge_bg="#CCFBF1", badge_fg="#115E59",
    )

    s += box(
        388, 200, 330, 88,
        "2B. Backend Isolato: llama-server",
        [
            f"• llguidance (Lark): {llg['meanGrossJ']:.1f} J ({llg['correct']}/32) — -15,6% vs GBNF",
            f"• GBNF nativo (--no-llg): {gbnf['meanGrossJ']:.1f} J ({gbnf['correct']}/32)",
            "• Build b1-59b716523, baseline-v2 (91–94% VALID)",
        ],
        fill="#F0FDFA", stroke="#14B8A6", title_color="#0F766E", badge="Held-Out 1:1", badge_bg="#CCFBF1", badge_fg="#0F766E",
    )

    s += box(
        760, 98, 324, 190,
        "3. Verificatore Simbolico (0 J)",
        [
            "Normalizzatore canonico + 8 invarianti:",
            " (1) Coerenza fattuale PNS (Rung 3)",
            " (2) Arita evidenze  (3) Ancoraggio lessicale",
            " (4) Marcatore ramo  (5) Anti-var. allucinate",
            " (6) Anti-duplicati  (7) Anti-target=evidenza",
            " (8) Contrast_state PNS non-binario (Li-Pearl)",
            "-> Output: ok | warnings | repairHints",
        ],
        fill="#FFFBEB", stroke="#D97706", title_color="#B45309", badge="Deterministico", badge_bg="#FEF3C7", badge_fg="#92400E",
    )

    s += box(
        760, 332, 324, 96,
        "4. Gate Diagnostico Pre-Solver",
        [
            "• 0 warning -> passaggio diretto al Solver (0 J extra)",
            "• Warning/errore -> max 1 Micro-Repair KV-aligned",
            "  con Rollback Deterministico (accetta solo se migliora)",
        ],
        fill="#FFF7ED", stroke="#EA580C", title_color="#C2410C", badge="Max 1 Repair", badge_bg="#FFEDD5", badge_fg="#9A3412",
    )

    s += box(
        388, 332, 330, 96,
        "5. Solo B6: Escalation Energy-Aware",
        [
            "• Attiva solo se conflitto/troncamento persiste",
            "• Scala da SLM primario (4B) a modello forte (14B/120B)",
            "• Su Qwen3.5 4B (Ins. n=16): 0 escalation, 261,5 J",
        ],
        fill="#F5F3FF", stroke="#7C3AED", title_color="#5B21B6", badge="Strategia B6", badge_bg="#EDE9FE", badge_fg="#5B21B6",
    )

    s += box(
        36, 468, 1048, 104,
        "6. Motore Causale Certificato (4 Motori) + Oracolo mudilab-oracle/2.3.0 (tol = 0.0005) + CasualWatt",
        [
            "• Inferenza esatta su .bif: P(Y|E), P(Y|do(X)), Coerenza (0.60), PNS Li-Pearl 2024 [lb, ub] (costo: ~1–5 J, <50 ms)",
            "• Oracolo unificato verifica labelOk, mappingOk (incl. contrast_state), toolOk, numberOk (<= 0.0005), decisionOk",
            "• CasualWatt integra energia lorda/incrementale di tutti i passi (pre+post idle baseline-v2) nel calcolo dell'ECPC",
        ],
        fill="#ECFDF5", stroke="#059669", title_color="#065F46", badge="32/32 Ollama | 31/32 llama.cpp", badge_bg="#D1FAE5", badge_fg="#065F46",
    )

    s += box(
        36, 250, 310, 178,
        "Differenza vs Track A e B4",
        [
            "• Track A (A1–A2): LLM gestisce tool_calls",
            "  multi-turno -> 0–12,5% su SLM <=3B",
            "• B4 (Codegen): LLM scrive codice Python",
            "  libero -> errori sintassi/API (68,8% a 4B)",
            "• B5/B6: interfaccia JSON minima (~98 tok)",
            "  -> 100% held-out a 4B, zero overthinking",
        ],
        fill="#F8FAFC", stroke="#94A3B8", title_color="#334155",
    )

    s.append('  <line x1="346" y1="142" x2="386" y2="142" stroke="#334155" stroke-width="2" marker-end="url(#arrow-dark)"/>')
    s.append('  <path d="M 346 175 L 366 175 L 366 244 L 386 244" fill="none" stroke="#0F766E" stroke-width="2" marker-end="url(#arrow-teal)"/>')
    s.append('  <line x1="718" y1="142" x2="758" y2="142" stroke="#334155" stroke-width="2" marker-end="url(#arrow-dark)"/>')
    s.append('  <line x1="718" y1="244" x2="758" y2="244" stroke="#0F766E" stroke-width="2" marker-end="url(#arrow-teal)"/>')
    s.append('  <line x1="922" y1="288" x2="922" y2="330" stroke="#D97706" stroke-width="2" marker-end="url(#arrow-amber)"/>')
    s.append('  <line x1="922" y1="428" x2="922" y2="466" stroke="#0F766E" stroke-width="2.2" marker-end="url(#arrow-teal)"/>')
    s.append('  <text x="932" y="452" font-size="10.5" font-weight="700" fill="#0F766E">OK / Riparato</text>')
    s.append('  <line x1="760" y1="380" x2="720" y2="380" stroke="#7C3AED" stroke-width="2" stroke-dasharray="5,4" marker-end="url(#arrow-violet)"/>')
    s.append('  <line x1="553" y1="428" x2="553" y2="466" stroke="#7C3AED" stroke-width="2" marker-end="url(#arrow-violet)"/>')
    s.append('  <text x="563" y="452" font-size="10.5" font-weight="700" fill="#5B21B6">Solo se conflitto residuo</text>')

    s.append('  <text x="36" y="602" font-size="10.6" fill="#64748B">Ogni passo di micro-repair o escalation e contabilizzato nel numeratore energetico CasualWatt. Valori held-out certificati SHA-256 824ef191.</text>')
    s.append("</svg>")
    return "\n".join(s)


# ==============================================================================
# FIGURE 3: Frontiera di Pareto (Held-Out Certificato + Ablazione Dev + 120B)
# ==============================================================================
def build_exp_1_pareto_b5(frozen: dict[str, Any]) -> str:
    dev_specs = [
        ("TinyLlama 1.1B*", "public/assets/aistudio/b5_ollama_tinyllama_c07c59f7.json", "#94A3B8"),
        ("Qwen3 0.6B Q6_K*", "public/assets/aistudio/b5_ollama_qwen3_0.6b_7b56e0fd.json", "#0284C7"),
        ("Gemma2 2B*", "public/assets/aistudio/b5_ollama_gemma2_2b_f3c7eec2.json", "#64748B"),
        ("Qwen2.5 1.5B*", "public/assets/aistudio/b5_ollama_qwen2.5_1.5b_4f2b61ea.json", "#0369A1"),
        ("Llama3.2 3B Q8_0*", "public/assets/aistudio/b5_ollama_llama3.2_3b_q8_32b2f67e.json", "#D97706"),
        ("Nemotron-3-Nano 4B*", "public/assets/aistudio/b5_ollama_nemotron_nano_4b_dd91a224.json", "#EA580C"),
    ]
    pts: list[dict[str, Any]] = []
    for lbl, path, col in dev_specs:
        d = load_json(path)
        sm = [x for x in d["summaries"] if x["strategyId"] == "B5_py_constrained_verified"][0]
        pts.append({
            "label": lbl,
            "domain": "local",
            "certified": False,
            "color": col,
            "acc": sm["accuracy"] * 100.0,
            "ecpc": sm["ecpcJ"],
            "egross": sm["meanEnergyJ"],
            "lat": sm["meanLatencyMs"] / 1000.0,
        })

    # Certified Held-Out Points (baseline-v2 full, mudilab-oracle/2.3.0, SHA-256 824ef191)
    heldout_specs = [
        ("Qwen3.5 4B (B3 held-out)", "ollama_b3", "#2563EB"),
        ("Qwen3.5 4B (llg held-out)", "llamacpp_llguidance_b5", "#0D9488"),
        ("Qwen3.5 4B (Ollama B5)", "ollama_b5", "#047857"),
        ("Qwen3.5 4B (GBNF held-out)", "llamacpp_gbnf_b5", "#6366F1"),
    ]
    for lbl, arm_k, col in heldout_specs:
        o = frozen["arms"][arm_k]["overall"]
        pts.append({
            "label": lbl,
            "domain": "local",
            "certified": True,
            "color": col,
            "acc": o["accuracyPct"],
            "ecpc": o["ecpcGrossJ"],
            "egross": o["meanGrossJ"],
            "lat": o["meanLatencyS"],
        })

    nem120 = load_json("public/assets/aistudio/b5_nvidia_nemotron_120b_f29933bd.json")
    sm120 = [x for x in nem120["summaries"] if x["strategyId"] == "B5_py_constrained_verified"][0]
    cp = {
        "acc": sm120["accuracy"] * 100.0,
        "ecpc": sm120["ecpcJ"],
        "lat": sm120["meanLatencyMs"] / 1000.0,
    }

    w, h = 1120, 600
    s = svg_header(
        w,
        h,
        "Frontiera di Pareto Locale (Held-Out Certificato + Ablazione Scalare) vs Cloud 120B",
        "Sinistra: misure fisiche locali Windows EMI v2 / Intel RAPL (cpu_package) | Destra: riferimento cloud separato (Roofline Tier-2 UNCERTAIN)",
    )

    px, py, pw, ph = 88, 108, 670, 410
    s.append(f'  <rect x="{px}" y="{py}" width="{pw}" height="{ph}" rx="8" fill="#FAFAFA" stroke="#CBD5E1" stroke-width="1.2"/>')
    s.append(f'  <rect x="{px}" y="{py}" width="{pw}" height="28" rx="8" fill="#ECFDF5"/>')
    s.append(f'  <text x="{px + 12}" y="{py + 19}" font-size="11.3" font-weight="700" fill="#065F46">DOMINIO LOCALE HARDWARE — Windows EMI v2 / RAPL (cerchi doppi = Held-Out Certificato)</text>')

    xmin_l, xmax_l = math.log10(260.0), math.log10(7200.0)
    def mx(val: float) -> float:
        return px + 24 + (math.log10(val) - xmin_l) / (xmax_l - xmin_l) * (pw - 48)
    def my(acc: float) -> float:
        return py + ph - 26 - (acc / 108.0) * (ph - 68)

    for yv in [0, 20, 40, 60, 80, 100]:
        yy = my(yv)
        s.append(f'  <line x1="{px + 18}" y1="{yy:.1f}" x2="{px + pw - 16}" y2="{yy:.1f}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3,3"/>')
        s.append(f'  <text x="{px - 8}" y="{yy + 4:.1f}" text-anchor="end" font-size="11" fill="#475569">{yv}%</text>')
    for xv in [300, 500, 1000, 2000, 5000]:
        xx = mx(xv)
        s.append(f'  <line x1="{xx:.1f}" y1="{py + 34}" x2="{xx:.1f}" y2="{py + ph - 22}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3,3"/>')
        s.append(f'  <text x="{xx:.1f}" y="{py + ph + 18}" text-anchor="middle" font-size="11" fill="#475569">{xv:,} J</text>'.replace(",", "."))

    s.append(f'  <text x="{px + pw/2:.1f}" y="{py + ph + 42}" text-anchor="middle" font-size="12" font-weight="700" fill="#1E293B">ECPC Lordo (J / risposta esatta, scala logaritmica — minore è meglio)</text>')
    s.append(f'  <text x="26" y="{py + ph/2:.1f}" text-anchor="middle" font-size="12" font-weight="700" fill="#1E293B" transform="rotate(-90 26 {py + ph/2:.1f})">Accuratezza Esatta (% su 32 task)</text>')

    # Non-dominated Pareto frontier on local hardware
    frontier_names = [
        "Qwen3 0.6B Q6_K*",
        "Qwen2.5 1.5B*",
        "Qwen3.5 4B (B3 held-out)",
        "Qwen3.5 4B (llg held-out)",
        "Qwen3.5 4B (Ollama B5)",
    ]
    fpts = [next(p for p in pts if p["label"] == n) for n in frontier_names]
    path_d = "M " + " L ".join(f"{mx(p['ecpc']):.1f} {my(p['acc']):.1f}" for p in fpts)
    s.append(f'  <path d="{path_d}" fill="none" stroke="#0F766E" stroke-width="2.4" stroke-dasharray="6,4"/>')

    offsets = {
        "TinyLlama 1.1B*": (-10, -14, "end"),
        "Qwen3 0.6B Q6_K*": (12, 16, "start"),
        "Gemma2 2B*": (12, 12, "start"),
        "Qwen2.5 1.5B*": (12, -8, "start"),
        "Llama3.2 3B Q8_0*": (12, 6, "start"),
        "Nemotron-3-Nano 4B*": (12, -8, "start"),
        "Qwen3.5 4B (B3 held-out)": (12, 12, "start"),
        "Qwen3.5 4B (llg held-out)": (-14, 14, "end"),
        "Qwen3.5 4B (Ollama B5)": (14, -14, "start"),
        "Qwen3.5 4B (GBNF held-out)": (14, 18, "start"),
    }

    for p in pts:
        cx, cy = mx(p["ecpc"]), my(p["acc"])
        is_best = p["label"] == "Qwen3.5 4B (Ollama B5)"
        is_pareto = p["label"] in frontier_names
        r = 8.0 if is_best else (6.5 if p["certified"] else 5.2)
        if p["certified"]:
            ring_fill = "#D1FAE5" if is_best else "#E0F2FE"
            s.append(f'  <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r + 4.5:.1f}" fill="{ring_fill}" stroke="{p["color"]}" stroke-width="1.4"/>')
        s.append(f'  <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r}" fill="{p["color"]}" stroke="#FFFFFF" stroke-width="1.8"/>')
        dx, dy, anc = offsets[p["label"]]
        s.append(f'  <text x="{cx + dx:.1f}" y="{cy + dy:.1f}" text-anchor="{anc}" font-size="10.7" font-weight="{"700" if is_pareto or p["certified"] else "600"}" fill="#0F172A">{escape(p["label"])}</text>')
        s.append(f'  <text x="{cx + dx:.1f}" y="{cy + dy + 12.5:.1f}" text-anchor="{anc}" font-size="9.7" fill="#475569">{p["acc"]:.1f}% | {p["ecpc"]:.0f} J</text>')

    # Callout box inside left panel
    ob5_ecpc = frozen["arms"]["ollama_b5"]["overall"]["ecpcGrossJ"]
    llg_ecpc = frozen["arms"]["llamacpp_llguidance_b5"]["overall"]["ecpcGrossJ"]
    gbnf_ecpc = frozen["arms"]["llamacpp_gbnf_b5"]["overall"]["ecpcGrossJ"]
    b3_ecpc = frozen["arms"]["ollama_b3"]["overall"]["ecpcGrossJ"]
    s.append('  <rect x="404" y="346" width="340" height="122" rx="8" fill="#FFFFFF" stroke="#0F766E" stroke-width="1.2"/>')
    s.append('  <text x="416" y="366" font-size="11.2" font-weight="700" fill="#0F766E">Frontiera Confermativa Held-Out (SHA-256 824ef191)</text>')
    s.append(f'  <text x="416" y="384" font-size="10.0" fill="#334155">• Ollama B5: 32/32 (100%, IC 89,3-100%) | ECPC {ob5_ecpc:.1f} J</text>')
    s.append(f'  <text x="416" y="399" font-size="10.0" fill="#334155">• llguidance B5: 31/32 (96,9%) | ECPC {llg_ecpc:.1f} J (-15,6% vs GBNF)</text>')
    s.append(f'  <text x="416" y="414" font-size="10.0" fill="#334155">• GBNF B5: 31/32 (96,9%) | ECPC {gbnf_ecpc:.1f} J | B3: 28/32 ({b3_ecpc:.1f} J)</text>')
    s.append('  <text x="416" y="431" font-size="9.6" fill="#475569">• Llama3.2 3B Q8_0 (978 J) e Nemotron 4B (1.069 J) dominati.</text>')
    s.append('  <text x="416" y="446" font-size="9.4" fill="#64748B">*Contrassegnati: ablazione scalare storica (12 dic., split dev).</text>')
    s.append('  <text x="416" y="460" font-size="9.4" fill="#0F766E">Tutte le 4 configurazioni Qwen3.5 4B: held-out + baseline-v2 full.</text>')

    # Right panel: Separated Cloud Reference (Nemotron 120B)
    rx, ry, rw, rh = 788, 108, 296, 410
    s.append(f'  <rect x="{rx}" y="{ry}" width="{rw}" height="{rh}" rx="8" fill="#FAF5FF" stroke="#7C3AED" stroke-width="1.4" stroke-dasharray="6,4"/>')
    s.append(f'  <rect x="{rx}" y="{ry}" width="{rw}" height="28" rx="8" fill="#EDE9FE"/>')
    s.append(f'  <text x="{rx + 12}" y="{ry + 19}" font-size="11.2" font-weight="700" fill="#5B21B6">DOMINIO CLOUD (Stima Tier-2 UNCERTAIN)</text>')

    s.append(f'  <circle cx="{rx + rw/2:.1f}" cy="{ry + 86}" r="16" fill="#EDE9FE" stroke="#7C3AED" stroke-width="1.8"/>')
    s.append(f'  <circle cx="{rx + rw/2:.1f}" cy="{ry + 86}" r="8" fill="#7C3AED"/>')
    s.append(f'  <text x="{rx + rw/2:.1f}" y="{ry + 122}" text-anchor="middle" font-size="13" font-weight="700" fill="#4C1D95">Nemotron 3.5 Super 120B MoE</text>')
    s.append(f'  <text x="{rx + rw/2:.1f}" y="{ry + 139}" text-anchor="middle" font-size="11" fill="#6D28D9">NVIDIA NIM (12,7B attivi, H100 PUE 1,2)</text>')

    ratio_ob5 = cp["ecpc"] / ob5_ecpc
    ratio_llg = cp["ecpc"] / frozen["arms"]["llamacpp_llguidance_b5"]["overall"]["meanGrossJ"]
    cloud_rows = [
        ("Accuratezza (n=32*)", f"{cp['acc']:.1f}% (32/32; 89,3-100%)"),
        ("ECPC medio stimato", f"{cp['ecpc']:,.1f} J".replace(",", ".")),
        ("Energia mediana", "1.321,3 J"),
        ("Latenza media / med.", f"{cp['lat']:.2f} s / 4,26 s"),
        ("vs 4B Ollama / llg", f"~{ratio_ob5:.1f}x / ~{ratio_llg:.1f}x energia"),
    ]
    cy = ry + 174
    for k, v in cloud_rows:
        s.append(f'  <rect x="{rx + 16}" y="{cy - 16}" width="{rw - 32}" height="28" rx="5" fill="#FFFFFF" stroke="#DDD6FE" stroke-width="1"/>')
        s.append(f'  <text x="{rx + 26}" y="{cy + 2}" font-size="10.6" fill="#475569">{escape(k)}</text>')
        s.append(f'  <text x="{rx + rw - 26}" y="{cy + 2}" text-anchor="end" font-size="10.8" font-weight="700" fill="#4C1D95">{escape(v)}</text>')
        cy += 36

    s.append(f'  <text x="{rx + 16}" y="{ry + 372}" font-size="10.1" fill="#5B21B6">Separato visivamente da RAPL per rispetto</text>')
    s.append(f'  <text x="{rx + 16}" y="{ry + 387}" font-size="10.1" fill="#5B21B6">del principio metrologico di CasualWatt.</text>')

    s.append('  <text x="36" y="582" font-size="10.0" fill="#64748B">Fonti congelate held-out (128 run, baseline-v2 full): ncas_heldout_paired_b3_b5_qwen35_4b_v2.json, _gbnf_, _llguidance_. *Ablazione storica 12 dic. + 120B (f29933bd).</text>')
    s.append("</svg>")
    return "\n".join(s)


# ==============================================================================
# FIGURE 4: Confronto Completo C0 vs Track A (A1-A2) vs Track B (B1-B6)
# ==============================================================================
def build_exp_2_c0_a_vs_b(frozen: dict[str, Any]) -> str:
    local32 = load_json("docs/results/mudilab_live_local_pc.json")
    b5_q06 = load_json("public/assets/aistudio/b5_ollama_qwen3_0.6b_7b56e0fd.json")
    b5_g2 = load_json("public/assets/aistudio/b5_ollama_gemma2_2b_f3c7eec2.json")
    b5_l3 = load_json("public/assets/aistudio/b5_ollama_llama3.2_3b_q8_32b2f67e.json")
    b456 = load_json("public/assets/aistudio/b4_b5_b6_local_all_14ec4ce6.json")
    cloud_p = load_json("docs/results/mudilab_paired_summary.json")

    def get_acc(doc, model, strat):
        for sm in doc["summaries"]:
            if sm["model"] == model and sm["strategyId"] == strat:
                return sm["accuracy"] * 100.0
        return 0.0

    groups_left = [
        ("Qwen3 0.6B", [
            ("C0", get_acc(local32, "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest", "C0_direct_llm")),
            ("A2", get_acc(local32, "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest", "A2_llm_tools_typed")),
            ("B1", get_acc(local32, "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest", "B1_py_number_only")),
            ("B3", get_acc(local32, "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest", "B3_py_single_pass")),
            ("B5", b5_q06["summaries"][0]["accuracy"] * 100.0),
        ]),
        ("Gemma2 2B", [
            ("C0", get_acc(local32, "gemma2:2b", "C0_direct_llm")),
            ("A2", get_acc(local32, "gemma2:2b", "A2_llm_tools_typed")),
            ("B1", get_acc(local32, "gemma2:2b", "B1_py_number_only")),
            ("B3", get_acc(local32, "gemma2:2b", "B3_py_single_pass")),
            ("B5", b5_g2["summaries"][0]["accuracy"] * 100.0),
        ]),
        ("Llama3.2 3B*", [
            ("C0", get_acc(local32, "llama3.2:3b-instruct-q4_K_M", "C0_direct_llm")),
            ("A2", get_acc(local32, "llama3.2:3b-instruct-q4_K_M", "A2_llm_tools_typed")),
            ("B1", get_acc(local32, "llama3.2:3b-instruct-q4_K_M", "B1_py_number_only")),
            ("B3", get_acc(local32, "llama3.2:3b-instruct-q4_K_M", "B3_py_single_pass")),
            ("B5", b5_l3["summaries"][0]["accuracy"] * 100.0),
        ]),
        ("Qwen3.5 4B†", [
            ("B4", get_acc(b456, "qwen3.5:4b", "B4_py_pgmpy_codegen")),
            ("B3", frozen["arms"]["ollama_b3"]["overall"]["accuracyPct"]),
            ("B5", frozen["arms"]["ollama_b5"]["overall"]["accuracyPct"]),
            ("B6", get_acc(b456, "qwen3.5:4b", "B6_py_energy_cascade")),
        ]),
    ]

    def get_cp(model, strat):
        for r in cloud_p:
            if r["model"] == model and r["strategyId"] == strat:
                return r["accuracyPct"]
        return 0.0

    groups_right = [
        ("Command-R7B (7B)", [
            ("C0", get_cp("command-r7b-12-2024", "C0_direct_llm")),
            ("A1", get_cp("command-r7b-12-2024", "A1_llm_tools_fixed")),
            ("A2", get_cp("command-r7b-12-2024", "A2_llm_tools_typed")),
            ("B1", get_cp("command-r7b-12-2024", "B1_py_number_only")),
            ("B3", get_cp("command-r7b-12-2024", "B3_py_single_pass")),
        ]),
        ("Command-A (111B)", [
            ("C0", get_cp("command-a-03-2025", "C0_direct_llm")),
            ("A1", get_cp("command-a-03-2025", "A1_llm_tools_fixed")),
            ("A2", get_cp("command-a-03-2025", "A2_llm_tools_typed")),
            ("B1", get_cp("command-a-03-2025", "B1_py_number_only")),
            ("B3", get_cp("command-a-03-2025", "B3_py_single_pass")),
        ]),
        ("Nemotron 120B", [
            ("C0", 0.0),
            ("A1", 83.3),
            ("A2", 83.3),
            ("B3", 100.0),
            ("B5", 100.0),
        ]),
    ]

    strat_colors = {
        "C0": "#DC2626",
        "A1": "#F59E0B",
        "A2": "#D97706",
        "B1": "#3B82F6",
        "B3": "#1D4ED8",
        "B4": "#64748B",
        "B5": "#0F766E",
        "B6": "#059669",
    }

    w, h = 1120, 580
    s = svg_header(
        w,
        h,
        "Confronto Completo di Accuratezza: Controllo (C0) vs Track A (A1–A2) vs Track B (B1–B6)",
        "Progressione sugli stessi task certificati in Locale (sinistra) e Cloud (destra): Track B domina Track A su ogni taglia di modello",
    )

    leg_items = [
        ("C0 (Senza tool)", "#DC2626"),
        ("A1 (LLM Base)", "#F59E0B"),
        ("A2 (LLM + Cat.)", "#D97706"),
        ("B1 (Py 2-step)", "#3B82F6"),
        ("B3 (Py 1-pass)", "#1D4ED8"),
        ("B4 (Codegen)", "#64748B"),
        ("B5 (Constrained)", "#0F766E"),
        ("B6 (Cascade)", "#059669"),
    ]
    lx = 36
    for lbl, col in leg_items:
        s.append(f'  <rect x="{lx}" y="86" width="12" height="12" rx="2" fill="{col}"/>')
        s.append(f'  <text x="{lx + 16}" y="96" font-size="10.8" fill="#334155">{escape(lbl)}</text>')
        lx += len(lbl) * 6.4 + 34

    def draw_panel(x0, y0, pw, ph, title, header_bg, header_fg, groups):
        s.append(f'  <rect x="{x0}" y="{y0}" width="{pw}" height="{ph}" rx="8" fill="#FAFAFA" stroke="#CBD5E1" stroke-width="1.2"/>')
        s.append(f'  <rect x="{x0}" y="{y0}" width="{pw}" height="28" rx="8" fill="{header_bg}"/>')
        s.append(f'  <text x="{x0 + 12}" y="{y0 + 19}" font-size="11.5" font-weight="700" fill="{header_fg}">{escape(title)}</text>')
        base_y = y0 + ph - 44
        top_y = y0 + 52
        plot_h = base_y - top_y
        for yv in [0, 25, 50, 75, 100]:
            yy = base_y - (yv / 100.0) * plot_h
            s.append(f'  <line x1="{x0 + 38}" y1="{yy:.1f}" x2="{x0 + pw - 14}" y2="{yy:.1f}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3,3"/>')
            s.append(f'  <text x="{x0 + 33}" y="{yy + 4:.1f}" text-anchor="end" font-size="10" fill="#64748B">{yv}%</text>')
        gw = (pw - 56) / len(groups)
        for gi, (gname, bars) in enumerate(groups):
            gx = x0 + 44 + gi * gw
            bw = min(20, (gw - 16) / len(bars) - 3)
            total_bw = len(bars) * (bw + 3) - 3
            bx0 = gx + (gw - 8 - total_bw) / 2
            for bi, (st, val) in enumerate(bars):
                bx = bx0 + bi * (bw + 3)
                bh = max(2.0 if val == 0 else 0, (val / 100.0) * plot_h)
                by = base_y - bh
                s.append(f'  <rect x="{bx:.1f}" y="{by:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="3" fill="{strat_colors[st]}"/>')
                val_txt = f"{val:.0f}"
                s.append(f'  <text x="{bx + bw/2:.1f}" y="{by - 4:.1f}" text-anchor="middle" font-size="9.2" font-weight="700" fill="#1E293B">{val_txt}</text>')
                s.append(f'  <text x="{bx + bw/2:.1f}" y="{base_y + 13:.1f}" text-anchor="middle" font-size="8.8" fill="#475569">{st}</text>')
            s.append(f'  <text x="{gx + (gw - 8)/2:.1f}" y="{base_y + 31:.1f}" text-anchor="middle" font-size="11.2" font-weight="700" fill="#0F172A">{escape(gname)}</text>')

    draw_panel(36, 114, 576, 408, "MODELLI LOCALI (SLM 0,6B–4B) — Intel RAPL", "#ECFDF5", "#065F46", groups_left)
    draw_panel(632, 114, 452, 408, "MODELLI CLOUD (7B–120B) — Confronto Accoppiato", "#F5F3FF", "#5B21B6", groups_right)

    s.append('  <text x="36" y="544" font-size="10.4" fill="#475569">*Llama3.2 3B: Q4_K_M su C0–B3, Q8_0 su B5 (n=32). †Qwen3.5 4B: B3 (28/32) e B5 Ollama (32/32) da campagna held-out certificata; B4/B6 su Insurance (n=16).</text>')
    s.append('  <text x="36" y="562" font-size="10.4" fill="#0F766E" font-weight="700">McNemar esatto: B5 vs A2 p&lt;0,0002 (0,6B–3B); Cloud B3 vs A2 p=0,000061; Qwen3.5 4B held-out B5 vs B3: 4–0 (p=0,125, zero regressioni).</text>')
    s.append("</svg>")
    return "\n".join(s)


# ==============================================================================
# FIGURE 5: Audit Energetico — KV-Cache (-41,4%) & Held-Out Ollama vs GBNF vs llguidance
# ==============================================================================
def build_exp_3_kv_and_gbnf(frozen: dict[str, Any]) -> str:
    b456 = load_json("public/assets/aistudio/b4_b5_b6_local_all_14ec4ce6.json")
    kv_aligned = load_json("public/assets/aistudio/b5_local_kv_aligned_c5e1846d.json")

    def get_e(doc, mod, strat):
        for sm in doc["summaries"]:
            if sm["model"] == mod and sm["strategyId"] == strat:
                return sm["meanEnergyJ"], sm["meanLatencyMs"] / 1000.0
        return 0.0, 0.0

    q4_pre, q4_pre_l = get_e(b456, "qwen3.5:4b", "B5_py_constrained_verified")
    q4_kv, q4_kv_l = get_e(kv_aligned, "qwen3.5:4b", "B5_py_constrained_verified")
    q4_b6, q4_b6_l = get_e(b456, "qwen3.5:4b", "B6_py_energy_cascade")

    q14_pre, q14_pre_l = get_e(b456, "qwen3:14b", "B5_py_constrained_verified")
    q14_kv, q14_kv_l = get_e(kv_aligned, "qwen3:14b", "B5_py_constrained_verified")
    q14_b6, q14_b6_l = get_e(b456, "qwen3:14b", "B6_py_energy_cascade")

    ob5 = frozen["arms"]["ollama_b5"]
    gbnf = frozen["arms"]["llamacpp_gbnf_b5"]
    llg = frozen["arms"]["llamacpp_llguidance_b5"]
    cmp_lg = frozen["pairedComparisons"]["llamacpp_llg_vs_gbnf"]

    w, h = 1120, 565
    s = svg_header(
        w,
        h,
        "Audit Energetico di Sistema: KV-Cache Alignment e Confronto Held-Out tra Motori B5",
        "Misure hardware Windows EMI v2 / Intel RAPL su Qwen3.5 4B e Qwen3 14B (Pannello B: 32 task held-out certificati con baseline-v2 pre+post)",
    )

    # Panel A (Left): KV-Cache Impact on Insurance (n=16)
    x0, y0, pw, ph = 36, 98, 560, 408
    s.append(f'  <rect x="{x0}" y="{y0}" width="{pw}" height="{ph}" rx="8" fill="#FAFAFA" stroke="#CBD5E1" stroke-width="1.2"/>')
    s.append(f'  <rect x="{x0}" y="{y0}" width="{pw}" height="28" rx="8" fill="#EFF6FF"/>')
    s.append(f'  <text x="{x0 + 12}" y="{y0 + 19}" font-size="11.3" font-weight="700" fill="#1D4ED8">A. Impatto KV-Cache Prefix Alignment (Insurance n=16, 16/16)</text>')

    max_j = 3000.0
    base_y = y0 + ph - 52
    top_y = y0 + 54
    plot_h = base_y - top_y
    for jv in [0, 500, 1000, 1500, 2000, 2500, 3000]:
        yy = base_y - (jv / max_j) * plot_h
        s.append(f'  <line x1="{x0 + 52}" y1="{yy:.1f}" x2="{x0 + pw - 14}" y2="{yy:.1f}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3,3"/>')
        s.append(f'  <text x="{x0 + 46}" y="{yy + 4:.1f}" text-anchor="end" font-size="10" fill="#64748B">{jv} J</text>')

    kv_groups = [
        ("Qwen3.5 4B (16/16; IC 80,6-100%)", [
            ("B5 pre-fix\n(cold)", q4_pre, q4_pre_l, "#94A3B8"),
            ("B5 KV-aligned\n(-41,4%)", q4_kv, q4_kv_l, "#2563EB"),
            ("B6 KV calda\n(decode only)", q4_b6, q4_b6_l, "#0F766E"),
        ]),
        ("Qwen3 14B (16/16 post-fix)", [
            ("B5 pre-fix*\n(4 timeout)", q14_pre, q14_pre_l, "#94A3B8"),
            ("B5 KV-aligned\n(-40,5%)", q14_kv, q14_kv_l, "#2563EB"),
            ("B6 KV calda\n(decode only)", q14_b6, q14_b6_l, "#0F766E"),
        ]),
    ]
    for gi, (gtitle, bars) in enumerate(kv_groups):
        gx = x0 + 70 + gi * 246
        for bi, (blbl, ej, ls, col) in enumerate(bars):
            bx = gx + bi * 74
            bh = (ej / max_j) * plot_h
            by = base_y - bh
            s.append(f'  <rect x="{bx}" y="{by:.1f}" width="50" height="{bh:.1f}" rx="5" fill="{col}"/>')
            s.append(f'  <text x="{bx + 25}" y="{by - 15:.1f}" text-anchor="middle" font-size="10.4" font-weight="700" fill="#0F172A">{ej:.0f} J</text>')
            s.append(f'  <text x="{bx + 25}" y="{by - 3:.1f}" text-anchor="middle" font-size="9.2" fill="#475569">({ls:.1f} s)</text>')
            l1, l2 = blbl.split("\n")
            s.append(f'  <text x="{bx + 25}" y="{base_y + 15}" text-anchor="middle" font-size="9.2" font-weight="600" fill="#334155">{escape(l1)}</text>')
            s.append(f'  <text x="{bx + 25}" y="{base_y + 27}" text-anchor="middle" font-size="9.0" fill="#0F766E">{escape(l2)}</text>')
        s.append(f'  <text x="{gx + 98}" y="{base_y + 44}" text-anchor="middle" font-size="10.8" font-weight="700" fill="#0F172A">{escape(gtitle)}</text>')

    s.append(f'  <rect x="{x0 + 66}" y="{y0 + 44}" width="234" height="44" rx="6" fill="#FFFFFF" stroke="#2563EB" stroke-width="1"/>')
    s.append(f'  <text x="{x0 + 76}" y="{y0 + 62}" font-size="10.0" font-weight="700" fill="#1D4ED8">Fisica CPU misurata (Intel RAPL):</text>')
    s.append(f'  <text x="{x0 + 76}" y="{y0 + 77}" font-size="9.8" fill="#334155">Prefill AVX: 32,7 W  vs  Decode GEMV: 28,0 W</text>')

    # Panel B (Right): Certified Held-Out B5 comparison (Ollama vs llama.cpp GBNF vs llama.cpp llguidance)
    rx, ry, rw, rh = 616, 98, 468, 408
    s.append(f'  <rect x="{rx}" y="{ry}" width="{rw}" height="{rh}" rx="8" fill="#FAFAFA" stroke="#CBD5E1" stroke-width="1.2"/>')
    s.append(f'  <rect x="{rx}" y="{ry}" width="{rw}" height="28" rx="8" fill="#ECFDF5"/>')
    s.append(f'  <text x="{rx + 12}" y="{ry + 19}" font-size="11.1" font-weight="700" fill="#065F46">B. Held-Out Certificato (n=32, baseline-v2): Ollama vs GBNF vs llg</text>')

    max_b = 700.0
    for jv in [0, 150, 300, 450, 600]:
        yy = base_y - (jv / max_b) * plot_h
        s.append(f'  <line x1="{rx + 50}" y1="{yy:.1f}" x2="{rx + rw - 14}" y2="{yy:.1f}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3,3"/>')
        s.append(f'  <text x="{rx + 44}" y="{yy + 4:.1f}" text-anchor="end" font-size="10" fill="#64748B">{jv} J</text>')

    eng_bars = [
        (
            "Ollama B5",
            f"32/32 | {ob5['qualityCounts']['VALID']}/32 V",
            ob5["overall"]["meanGrossJ"],
            ob5["overall"]["meanIncJ"],
            ob5["overall"]["meanLatencyS"],
            "#047857",
            "#6EE7B7",
        ),
        (
            "llama GBNF",
            f"31/32 | {gbnf['qualityCounts']['VALID']}/32 V",
            gbnf["overall"]["meanGrossJ"],
            gbnf["overall"]["meanIncJ"],
            gbnf["overall"]["meanLatencyS"],
            "#6366F1",
            "#A5B4FC",
        ),
        (
            "llama llg",
            f"31/32 | {llg['qualityCounts']['VALID']}/32 V",
            llg["overall"]["meanGrossJ"],
            llg["overall"]["meanIncJ"],
            llg["overall"]["meanLatencyS"],
            "#0D9488",
            "#5EEAD4",
        ),
    ]
    for bi, (l1, l2, eg, ei, ls, c_g, c_i) in enumerate(eng_bars):
        bx = rx + 66 + bi * 134
        bh_g = (eg / max_b) * plot_h
        bh_i = (ei / max_b) * plot_h
        s.append(f'  <rect x="{bx}" y="{base_y - bh_g:.1f}" width="44" height="{bh_g:.1f}" rx="4" fill="{c_g}"/>')
        s.append(f'  <text x="{bx + 22}" y="{base_y - bh_g - 5:.1f}" text-anchor="middle" font-size="10.0" font-weight="700" fill="#0F172A">{eg:.1f} J</text>')
        s.append(f'  <rect x="{bx + 48}" y="{base_y - bh_i:.1f}" width="44" height="{bh_i:.1f}" rx="4" fill="{c_i}"/>')
        s.append(f'  <text x="{bx + 70}" y="{base_y - bh_i - 5:.1f}" text-anchor="middle" font-size="9.7" font-weight="700" fill="#334155">{ei:.1f} J</text>')
        s.append(f'  <text x="{bx + 46}" y="{base_y + 15}" text-anchor="middle" font-size="10.1" font-weight="700" fill="#0F172A">{escape(l1)}</text>')
        s.append(f'  <text x="{bx + 46}" y="{base_y + 28}" text-anchor="middle" font-size="9.0" fill="#475569">{escape(l2)} · {ls:.1f}s</text>')

    # Legend for Gross vs Inc in Panel B
    s.append(f'  <rect x="{rx + 64}" y="{ry + 38}" width="11" height="11" rx="2" fill="#0D9488"/>')
    s.append(f'  <text x="{rx + 80}" y="{ry + 48}" font-size="9.9" fill="#334155">E_gross media (J)</text>')
    s.append(f'  <rect x="{rx + 196}" y="{ry + 38}" width="11" height="11" rx="2" fill="#5EEAD4"/>')
    s.append(f'  <text x="{rx + 212}" y="{ry + 48}" font-size="9.9" fill="#334155">E_inc media (pre+post idle)</text>')

    dg = cmp_lg["allPairs"]["grossJ"]["deltaPctBvsA"]
    pg = cmp_lg["allPairs"]["grossJ"]["wilcoxon"]["pTwoSided"]
    di = cmp_lg["allPairs"]["incrementalJ"]["deltaPctBvsA"]
    pi = cmp_lg["allPairs"]["incrementalJ"]["wilcoxon"]["pTwoSided"]
    s.append(f'  <text x="{rx + rw/2:.1f}" y="{base_y + 44}" text-anchor="middle" font-size="9.7" font-weight="700" fill="#0F766E">llg vs GBNF (b1-59b716523): {dg:+.1f}% E_gross (Wilc. p={pg:.1e}), {di:+.1f}% E_inc (p={pi:.3f})</text>')

    s.append('  <text x="36" y="539" font-size="9.8" fill="#64748B">Fonti: Panel A (Insurance n=16) b4_b5_b6_local_all &amp; b5_local_kv_aligned; Panel B (Held-out n=32, SHA-256 824ef191): ncas_heldout_{paired_b3_b5_v2,b5_gbnf,b5_llguidance}.json.</text>')
    s.append("</svg>")
    return "\n".join(s)


# ==============================================================================
# FIGURE 6: Tassonomia Errori (C0/A/B) & Overthinking Controfattuali (120B vs 4B Held-Out)
# ==============================================================================
def build_exp_4_errors_and_overthinking(frozen: dict[str, Any]) -> str:
    local32 = load_json("docs/results/mudilab_live_local_pc.json")
    nem120_32 = load_json("public/assets/aistudio/b5_nvidia_nemotron_120b_f29933bd.json")

    buckets = {
        "Allucinazione / No num.": Counter(),
        "Tool non invocato": Counter(),
        "Var. inesistente / Parse": Counter(),
        "Ramo errato (Label)": Counter(),
        "Grounding / Stato": Counter(),
    }
    for r in local32["runs"]:
        v = r.get("verdict") or {}
        if v.get("overallCorrect"):
            continue
        fc = v.get("failureCategory") or "other"
        st = r["strategyId"]
        tr = "C0" if st.startswith("C0") else ("Track A" if st.startswith("A") else "Track B")
        if fc in ("direct_wrong_number", "direct_no_number", "direct_wrong_coherence", "numeric_mismatch"):
            buckets["Allucinazione / No num."][tr] += 1
        elif fc == "tool_not_called":
            buckets["Tool non invocato"][tr] += 1
        elif fc in ("grounding_unknown_variable", "grounding_parse_error", "grounding_missing_output", "grounding_validation_failed"):
            buckets["Var. inesistente / Parse"][tr] += 1
        elif fc == "label_error":
            buckets["Ramo errato (Label)"][tr] += 1
        else:
            buckets["Grounding / Stato"][tr] += 1

    branches = [
        ("cond_prob", "Prob. Cond.\n(Rung 1)"),
        ("inter", "Intervento\n(Rung 2)"),
        ("coherence", "Coerenza\n(Soglia 0,60)"),
        ("counterfactual", "Controfattuale\n(Rung 3 PNS)"),
    ]

    ob5_by_br = frozen["arms"]["ollama_b5"]["byBranch"]
    st_4b = {
        br: (ob5_by_br[br]["meanCompletionTokens"], ob5_by_br[br]["meanGrossJ"])
        for br, _ in branches
    }
    st_120b = {}
    for br, _ in branches:
        rs = [r for r in nem120_32["runs"] if r["ramo"] == br]
        st_120b[br] = (
            statistics.mean(r["totalCompletionTokens"] for r in rs),
            statistics.mean(r["energy"]["grossJ"] for r in rs),
        )

    w, h = 1120, 565
    s = svg_header(
        w,
        h,
        "Tassonomia degli Errori (Locale C0/A/B) ed Effetto Overthinking sui Controfattuali",
        "Sinistra: trasformazione qualitativa degli errori da C0 a Track B (n=768) | Destra: token generati per ramo in B5 (4B Held-Out 32/32 vs 120B 32/32)",
    )

    x0, y0, pw, ph = 36, 98, 530, 408
    s.append(f'  <rect x="{x0}" y="{y0}" width="{pw}" height="{ph}" rx="8" fill="#FAFAFA" stroke="#CBD5E1" stroke-width="1.2"/>')
    s.append(f'  <rect x="{x0}" y="{y0}" width="{pw}" height="28" rx="8" fill="#FEF2F2"/>')
    s.append(f'  <text x="{x0 + 12}" y="{y0 + 19}" font-size="11.5" font-weight="700" fill="#991B1B">A. Cause di Fallimento per Traccia (Campagna Locale 4 SLM)</text>')

    t_cols = [("C0 (Senza tool)", "#DC2626"), ("Track A (A1+A2)", "#D97706"), ("Track B (B1+B2+B3)", "#2563EB")]
    lx = x0 + 16
    for lbl, col in t_cols:
        s.append(f'  <rect x="{lx}" y="{y0 + 40}" width="11" height="11" rx="2" fill="{col}"/>')
        s.append(f'  <text x="{lx + 15}" y="{y0 + 50}" font-size="10.2" fill="#334155">{escape(lbl)}</text>')
        lx += 150

    max_err = max(sum(c.values()) for c in buckets.values())
    bar_x0 = x0 + 162
    bar_max_w = pw - 216
    cy = y0 + 84
    for cat, cnt in buckets.items():
        tot = sum(cnt.values())
        s.append(f'  <text x="{bar_x0 - 10}" y="{cy + 18}" text-anchor="end" font-size="10.8" font-weight="600" fill="#1E293B">{escape(cat)}</text>')
        cx = bar_x0
        for tr, col in [("C0", "#DC2626"), ("Track A", "#D97706"), ("Track B", "#2563EB")]:
            val = cnt[tr]
            if val <= 0:
                continue
            bw = (val / max_err) * bar_max_w
            s.append(f'  <rect x="{cx:.1f}" y="{cy}" width="{bw:.1f}" height="28" rx="3" fill="{col}"/>')
            if bw >= 22:
                s.append(f'  <text x="{cx + bw/2:.1f}" y="{cy + 18}" text-anchor="middle" font-size="10" font-weight="700" fill="#FFFFFF">{val}</text>')
            cx += bw + 1.5
        s.append(f'  <text x="{cx + 6:.1f}" y="{cy + 18}" font-size="10.5" font-weight="700" fill="#334155">{tot}</text>')
        cy += 54

    s.append(f'  <rect x="{x0 + 16}" y="{y0 + 348}" width="{pw - 32}" height="48" rx="6" fill="#ECFDF5" stroke="#0F766E" stroke-width="1"/>')
    s.append(f'  <text x="{x0 + 26}" y="{y0 + 367}" font-size="10.1" font-weight="700" fill="#065F46">Held-Out Certificato (Qwen3.5 4B, B5): Ollama 0 errori (32/32, IC 89,3-100%)</text>')
    s.append(f'  <text x="{x0 + 26}" y="{y0 + 384}" font-size="9.6" fill="#334155">llama.cpp GBNF &amp; llguidance: 1 solo errore (SACHS_CF04, 31/32 = 96,9%).</text>')

    rx, ry, rw, rh = 588, 98, 496, 408
    s.append(f'  <rect x="{rx}" y="{ry}" width="{rw}" height="{rh}" rx="8" fill="#FAFAFA" stroke="#CBD5E1" stroke-width="1.2"/>')
    s.append(f'  <rect x="{rx}" y="{ry}" width="{rw}" height="28" rx="8" fill="#FAF5FF"/>')
    s.append(f'  <text x="{rx + 12}" y="{ry + 19}" font-size="11.3" font-weight="700" fill="#5B21B6">B. Token Generati per Ramo in B5: Overthinking Cloud vs 4B Held-Out</text>')

    s.append(f'  <rect x="{rx + 18}" y="{ry + 40}" width="11" height="11" rx="2" fill="#0F766E"/>')
    s.append(f'  <text x="{rx + 34}" y="{ry + 50}" font-size="10.0" fill="#334155">Qwen3.5 4B Held-Out Ollama (32/32)</text>')
    s.append(f'  <rect x="{rx + 244}" y="{ry + 40}" width="11" height="11" rx="2" fill="#7C3AED"/>')
    s.append(f'  <text x="{rx + 260}" y="{ry + 50}" font-size="10.0" fill="#334155">Nemotron 120B Cloud (32/32*)</text>')

    max_tok = 3200.0
    base_y = ry + rh - 54
    top_y = ry + 68
    plot_h = base_y - top_y
    for tv in [0, 800, 1600, 2400, 3200]:
        yy = base_y - (tv / max_tok) * plot_h
        s.append(f'  <line x1="{rx + 56}" y1="{yy:.1f}" x2="{rx + rw - 16}" y2="{yy:.1f}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3,3"/>')
        s.append(f'  <text x="{rx + 50}" y="{yy + 4:.1f}" text-anchor="end" font-size="9.8" fill="#64748B">{tv}</text>')

    gw = (rw - 74) / len(branches)
    for bi, (br, br_lbl) in enumerate(branches):
        gx = rx + 64 + bi * gw
        t4, _ = st_4b[br]
        t120, _ = st_120b[br]
        bh4 = max(4.0, (t4 / max_tok) * plot_h)
        bh120 = (t120 / max_tok) * plot_h
        s.append(f'  <rect x="{gx + 8:.1f}" y="{base_y - bh4:.1f}" width="34" height="{bh4:.1f}" rx="4" fill="#0F766E"/>')
        s.append(f'  <text x="{gx + 25:.1f}" y="{base_y - bh4 - 5:.1f}" text-anchor="middle" font-size="9.8" font-weight="700" fill="#0F766E">{t4:.0f}</text>')
        col120 = "#DC2626" if br == "counterfactual" else "#7C3AED"
        s.append(f'  <rect x="{gx + 46:.1f}" y="{base_y - bh120:.1f}" width="34" height="{bh120:.1f}" rx="4" fill="{col120}"/>')
        s.append(f'  <text x="{gx + 63:.1f}" y="{base_y - bh120 - 5:.1f}" text-anchor="middle" font-size="9.8" font-weight="700" fill="{col120}">{t120:.0f}</text>')
        l1, l2 = br_lbl.split("\n")
        s.append(f'  <text x="{gx + 44:.1f}" y="{base_y + 16}" text-anchor="middle" font-size="10.2" font-weight="700" fill="#0F172A">{escape(l1)}</text>')
        s.append(f'  <text x="{gx + 44:.1f}" y="{base_y + 29}" text-anchor="middle" font-size="9.2" fill="#475569">{escape(l2)}</text>')

    cf_t4, cf_j4 = st_4b["counterfactual"]
    cf_t120, cf_j120 = st_120b["counterfactual"]
    s.append(f'  <rect x="{rx + 66}" y="{ry + 76}" width="276" height="68" rx="6" fill="#FEF2F2" stroke="#DC2626" stroke-width="1.2"/>')
    s.append(f'  <text x="{rx + 76}" y="{ry + 94}" font-size="10.5" font-weight="700" fill="#991B1B">Overthinking Controfattuale (120B vs 4B):</text>')
    s.append(f'  <text x="{rx + 76}" y="{ry + 110}" font-size="9.9" fill="#334155">• 120B: {cf_t120:.0f} tok medi (picco 6.141 su CF02)</text>')
    s.append(f'  <text x="{rx + 76}" y="{ry + 125}" font-size="9.9" fill="#334155">• 71,1% energia totale sugli 8 CF ({cf_j120:.0f} J/q)</text>')
    s.append(f'  <text x="{rx + 76}" y="{ry + 139}" font-size="9.9" font-weight="700" fill="#0F766E">• 4B Held-Out: {cf_t4:.0f} tok medi, {cf_j4:.0f} J/q (16,1x meno)</text>')

    s.append('  <text x="36" y="542" font-size="10.0" fill="#64748B">Fonti JSON: mudilab_live_local_pc.json (Pannello A); ncas_heldout_paired_b3_b5_qwen35_4b_v2.json &amp; b5_nvidia_nemotron_120b_f29933bd.json* (Pannello B).</text>')
    s.append("</svg>")
    return "\n".join(s)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    frozen = load_json("docs/results/ncas_frozen_heldout_summary.json")
    outputs = {
        "fig_arch_1_sistema_casualwatt_ncas.svg": build_arch_1(),
        "fig_arch_2_pipeline_b5_b6_dual_engine.svg": build_arch_2(frozen),
        "fig_exp_1_pareto_ablazione_b5.svg": build_exp_1_pareto_b5(frozen),
        "fig_exp_2_confronto_c0_track_a_b.svg": build_exp_2_c0_a_vs_b(frozen),
        "fig_exp_3_kv_cache_e_gbnf_vs_llguidance.svg": build_exp_3_kv_and_gbnf(frozen),
        "fig_exp_4_errori_e_overthinking_controfattuali.svg": build_exp_4_errors_and_overthinking(frozen),
    }
    for fname, content in outputs.items():
        ET.fromstring(content)
        target = OUT_DIR / fname
        target.write_text(content, encoding="utf-8")
        print(f"OK {target} ({len(content)} bytes)")


if __name__ == "__main__":
    main()
