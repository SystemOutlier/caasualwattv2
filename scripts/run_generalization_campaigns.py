#!/usr/bin/env python3
"""Run both NCAS generalization paired campaigns (Continuous SCM + Symbolic SMT) on local hardware.

Usage example on local workstation:
  PYTHONPATH=. python3 scripts/run_generalization_campaigns.py \
    --model qwen3.5:4b \
    --backend llamacpp \
    --host http://127.0.0.1:8081 \
    --bridge-url http://127.0.0.1:8765
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import urllib.request

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from mudilab_sut.extensions.generalization_runner import run_paired_campaign


def _check_endpoint(url: str) -> bool:
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            return 200 <= resp.status < 500
    except Exception:
        return False


def _format_markdown_summary(reports: list[dict]) -> str:
    lines = [
        "# Risultati Campagna Generalizzazione NCAS (SCM Continui & Vincoli SMT)",
        "",
    ]
    for rep in reports:
        lines.extend([
            f"## {rep['suiteId']} — `{rep['model']}` ({rep['backend']}, split=`{rep['split']}`)",
            "",
            "| Strategia | Accuratezza | Base / Variante | Latenza media | ECPC | Repair |",
            "|---|---:|---:|---:|---:|---:|",
        ])
        for sid in rep["strategies"]:
            row = rep["summaryByStrategy"].get(sid)
            if not row:
                continue
            b_acc = row["byVariant"].get("base", {}).get("accuracy")
            alt_key = "perturbed" if "perturbed" in row["byVariant"] else "isomorphic"
            v_acc = row["byVariant"].get(alt_key, {}).get("accuracy")
            bv = f"{(b_acc * 100):.1f}% / {(v_acc * 100):.1f}%" if b_acc is not None and v_acc is not None else "—"
            ecpc = f"{row['ecpcJoulesPerCorrect']:.2f} J/corr" if row.get("ecpcJoulesPerCorrect") is not None else "—"
            lines.append(
                f"| `{sid}` | {(row['accuracy'] * 100):.1f}% ({row['correct']}/{row['n']}) | {bv} | {row['meanLatencyMs']:.0f} ms | {ecpc} | {row['repairsTotal']} |"
            )
        lines.append("")
        if rep.get("pairwiseMcNemar"):
            lines.append("**Test di McNemar appaiati (esatto a due code):**")
            for m in rep["pairwiseMcNemar"]:
                lines.append(
                    f"- `{m['strategyA']}` vs `{m['strategyB']}`: n={m['nPaired']}, b={m['aOnlyCorrect']}, c={m['bOnlyCorrect']}, p={m['pValueExact']:.4f}"
                )
            lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run paired Continuous SCM & Symbolic SMT generalization campaigns.")
    parser.add_argument("--model", default="qwen3.5:4b")
    parser.add_argument("--backend", choices=["ollama", "llamacpp"], default="llamacpp")
    parser.add_argument("--host", default="")
    parser.add_argument("--bridge-url", default="http://127.0.0.1:8765")
    parser.add_argument("--no-bridge", action="store_true")
    parser.add_argument("--split", choices=["dev", "held-out", "all"], default="held-out")
    parser.add_argument("--strategies", default="C0_direct_llm,B3_py_single_pass,B5_py_constrained_verified")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--out-dir", default="docs/results")
    args = parser.parse_args(argv)

    eff_host = args.host.strip() or (
        "http://127.0.0.1:8081" if args.backend == "llamacpp" else "http://localhost:11434"
    )
    probe_path = "/health" if args.backend == "llamacpp" else "/api/tags"
    if not _check_endpoint(f"{eff_host.rstrip('/')}{probe_path}"):
        print(
            f"[ERRORE] Endpoint LLM non raggiungibile su {eff_host}{probe_path}. "
            f"Avvia prima {'llama-server' if args.backend == 'llamacpp' else 'Ollama'} sulla macchina locale.",
            file=sys.stderr,
        )
        return 2

    bridge_url = None if args.no_bridge else (args.bridge_url.strip() or None)
    if bridge_url and not _check_endpoint(f"{bridge_url.rstrip('/')}/api/status"):
        print(f"[AVVISO] CasualWatt Sensor Bridge non attivo su {bridge_url}: esecuzione senza telemetria energetica.", file=sys.stderr)
        bridge_url = None

    strats = [s.strip() for s in args.strategies.split(",") if s.strip()]
    out_dir = REPO_ROOT / args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    safe_model = args.model.replace(":", "_").replace("/", "_")

    reports: list[dict] = []
    for suite in ("scm_continuous", "smt_constraints"):
        print(f"=== Running {suite} ({args.split}) on {args.model} via {args.backend} ===", flush=True)
        rep = run_paired_campaign(
            suite_type=suite,
            strategies=strats,
            model=args.model,
            backend=args.backend,
            host=eff_host,
            split=args.split,
            variant="all",
            limit=args.limit or None,
            bridge_url=bridge_url,
        )
        out_json = out_dir / f"ncas_gen_{suite}_{args.split.replace('-', '')}_{safe_model}.json"
        out_json.write_text(json.dumps(rep, indent=2), encoding="utf-8")
        print(f"Salvato: {out_json}", flush=True)
        reports.append(rep)

    md_path = out_dir / f"ncas_gen_summary_{args.split.replace('-', '')}_{safe_model}.md"
    md_path.write_text(_format_markdown_summary(reports), encoding="utf-8")
    print(f"Riepilogo Markdown salvato: {md_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
