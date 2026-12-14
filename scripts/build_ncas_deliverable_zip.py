#!/usr/bin/env python3
"""
Costruisce l'archivio allegabile pulito e riproducibile del pacchetto NCAS:
    docs/ncas_relazione/NCAS_Pacchetto_Allegato_Relazione.zip

Include:
  - Intero nucleo Python NCAS (`mudilab_sut/`, incluse reti certificate `data/`,
    riferimento storico immutabile `original_ref/`, certificatore 4-motori e 27 test unitari)
  - Orchestratore backend Dual-Engine (`src/server/mudilabService.ts`)
  - Script di campagne live, verifica e generazione figure/tesi (`scripts/...`)
  - Relazione completa Markdown + LaTeX + 6 figure vettoriali SVG (`docs/ncas_relazione/...`)
  - `README_PACCHETTO_NCAS.md` e `MANIFEST_SHA256.txt` generati automaticamente

Esclude categoricamente `.env`, segreti/chiavi, `node_modules/`, `__pycache__/`,
`.pyc`, file temporanei e `.git/`.
"""

from __future__ import annotations

import hashlib
import os
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "docs" / "ncas_relazione"
OUT_ZIP = OUT_DIR / "NCAS_Pacchetto_Allegato_Relazione.zip"

FORBIDDEN_DIR_NAMES = {"__pycache__", "node_modules", ".git", ".pytest_cache", ".mypy_cache", "dist"}
FORBIDDEN_SUFFIXES = {".pyc", ".pyo", ".pyd", ".log", ".tmp", ".bak", ".zip"}
FORBIDDEN_FILE_PATTERNS = [
    re.compile(r"(^|/)\.env(\.|$)", re.IGNORECASE),
    re.compile(r"(secret|credential|apikey|api_key|token|private_key)", re.IGNORECASE),
]

EXPLICIT_FILES = [
    "src/server/mudilabService.ts",
    "scripts/run_mudilab_live_campaign.py",
    "scripts/start_llama_server.py",
    "scripts/verify_ncas_campaign_alignment.py",
    "scripts/analyze_ncas_frozen_heldout.py",
    "scripts/generate_mudilab_thesis_pack.py",
    "scripts/generate_ncas_report_figures.py",
    "scripts/build_ncas_deliverable_zip.py",
    "scripts/build_ncas_results_zip.py",
    "scripts/test_evaluation_methods.ts",
    "scripts/test_server_and_contracts.ts",
    "docs/results/ncas_frozen_heldout_summary.json",
    "docs/results/ncas_heldout_paired_b3_b5_qwen35_4b_v2.json",
    "docs/results/ncas_heldout_b5_gbnf_qwen35_4b.json",
    "docs/results/ncas_heldout_b5_llguidance_qwen35_4b.json",
    "docs/ncas_relazione/Relazione_Completa_NCAS_Relatori_e_Tesi.md",
    "docs/ncas_relazione/Relazione_Completa_NCAS_Tesi.tex",
    "docs/Glossario_Tesi_CasualWatt_NCAS.md",
    "docs/Glossario_Tesi_CasualWatt_NCAS.tex",
]

EXPLICIT_DIRS = [
    "mudilab_sut",
    "docs/ncas_relazione/figure",
]


def is_forbidden(rel_posix: str) -> bool:
    parts = rel_posix.split("/")
    if any(p in FORBIDDEN_DIR_NAMES for p in parts):
        return True
    suffix = Path(rel_posix).suffix.lower()
    if suffix in FORBIDDEN_SUFFIXES:
        return True
    for pat in FORBIDDEN_FILE_PATTERNS:
        if pat.search(rel_posix):
            return True
    return False


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def collect_files() -> list[Path]:
    found: dict[str, Path] = {}

    for rel in EXPLICIT_FILES:
        p = ROOT / rel
        if not p.is_file():
            raise FileNotFoundError(f"File obbligatorio mancante per il pacchetto NCAS: {rel}")
        rel_posix = p.relative_to(ROOT).as_posix()
        if is_forbidden(rel_posix):
            raise RuntimeError(f"File vietato intercettato: {rel_posix}")
        found[rel_posix] = p

    for d_rel in EXPLICIT_DIRS:
        base = ROOT / d_rel
        if not base.is_dir():
            raise FileNotFoundError(f"Directory obbligatoria mancante per il pacchetto NCAS: {d_rel}")
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = sorted(d for d in dirnames if d not in FORBIDDEN_DIR_NAMES)
            for fname in sorted(filenames):
                full = Path(dirpath) / fname
                rel_posix = full.relative_to(ROOT).as_posix()
                if is_forbidden(rel_posix):
                    continue
                found[rel_posix] = full

    return [found[k] for k in sorted(found.keys())]


def build_readme(file_count: int) -> str:
    return f"""# Pacchetto Allegato NCAS (*Neuro-Symbolic Causal Assessment Suite*)

Questo archivio accompagna la relazione tecnico-scientifica su **NCAS** (evoluzione certificata del nucleo MUDILab all'interno della piattaforma CasualWatt) ed è progettato per consentire a professore e relatrice l'ispezione immediata del codice, dei dati certificati e dei test automatici in piena sicurezza.

## Contenuto dell'archivio ({file_count} file verificati + manifest SHA-256)

- `docs/ncas_relazione/Relazione_Completa_NCAS_Relatori_e_Tesi.md` — Relazione completa in Markdown (12 sezioni, incluso Glossario), allineata al dataset congelato `held-out` (`128/128 [ALIGNED_CERTIFIED]`).
- `docs/ncas_relazione/Relazione_Completa_NCAS_Tesi.tex` — Sorgente LaTeX modulare pronto per la tesi (incluso Glossario).
- `docs/Glossario_Tesi_CasualWatt_NCAS.{{md,tex}}` — Modulo autonomo completo del Glossario della tesi (7 sezioni: IA e valutazione modelli, metriche, analisi statistica, metrologia CasualWatt, metodi di stima energetica, tecnologie/GUM e protocollo NCAS con regole implementate `VALID`/`UNCERTAIN`/`UNAVAILABLE`).
- `docs/ncas_relazione/figure/*.svg` — 6 figure vettoriali SVG rigenerate direttamente da `docs/results/ncas_frozen_heldout_summary.json` (2 diagrammi architetturali + 4 grafici sperimentali).
- `docs/results/ncas_heldout_*.json` e `docs/results/ncas_frozen_heldout_summary.json` — I 3 artefatti confermativi `held-out` (`128` run totali, `baseline-v2` completo pre+post, `qwen3.5:4b`, `mudilab-oracle/2.3.0`, **`101/128` `VALID` / `27/128` `UNCERTAIN` / `0/128` `UNAVAILABLE`** con profilo `real_world_desktop`) e il riepilogo statistico congelato (`ALL` + `VALID`-only, Wilson 95%, McNemar, Wilcoxon). Nota metrologica: `--baseline-v2-full` acquisisce baseline pre/post (`128/128`), deriva (`128/128`) e **bound conservativo parziale di baseline** (`128/128`), ma non costituisce un budget completo ISO/IEC GUM (`full standard uncertainty = 0/128`, `full conservative bound = 0/128`).
- `mudilab_sut/fixed_core/` — Nucleo causale esatto (`.bif`, PNS Li–Pearl 2024), certificatore indipendente a 4 motori (`independent_certifier.py`, compatibile con `pyagrum >= 2.0` / `3.5.1` e legacy `pyAgrum`), normalizzatore, soft schema-linker, verificatore simbolico a 8 invarianti, sandbox AST `B4`, oracolo `mudilab-oracle/2.3.0` e bridge JSON-CLI.
- `mudilab_sut/strategies/` — Runner Python delle strategie `C0`, `A1..B6`.
- `mudilab_sut/data/` — Reti bayesiane certificate da `bnlearn` (*Insurance*, *Asia*, *Sachs*), gemelle perturbate Dirichlet(1), dataset benchmark e `manifest.json` SHA-256.
- `mudilab_sut/original_ref/` — Copia immutabile in sola lettura dei 6 file originali di riferimento.
- `mudilab_sut/tests/test_mudilab_sut.py` — Suite da 27 test unitari e di regressione (inclusi Li–Pearl 2024, certificazione 4-motori, isolamento `held-out`, cross-check 161/161 e verifica SHA-256).
- `src/server/mudilabService.ts` — Orchestratore backend Dual-Engine (`Ollama`, `llama-server` GBNF/`llguidance`, Cloud API, prefisso KV-aligned, supporto `baseline-v2` pre+post).
- `scripts/` — Runner campagne live con pinning SHA-256, `--split held-out` e `--baseline-v2-full` (`run_mudilab_live_campaign.py`), launcher cross-platform `start_llama_server.py`, audit crittografico (`verify_ncas_campaign_alignment.py`), analizzatore congelato (`analyze_ncas_frozen_heldout.py`), generatori figure/tesi, test TypeScript di metrologia/contratti e script di confezionamento.
- `MANIFEST_SHA256.txt` — Impronte crittografiche SHA-256 di ogni file incluso nell'archivio.

## Tracciabilità `codeProvenance` e `gitDirty = true`

Tutte e tre le campagne confermative `held-out` condividono lo stesso `gitCommit` (`5fa64f16c6c1c5ee192c14cb506786cf1f39a022`, `gitDirty = true`) e lo stesso `codeBundleSha256` (`5ef87bf05fa7d524af483d7540668da5bfd6a1dfa05decf0284d3cb6853fc0d4`). Tutti i **5 file di runtime, oracolo e valutazione** (`mudilab_sut/fixed_core/bif_engine.py`, `evaluator.py`, `semantic_verifier.py`, `src/server/mudilabService.ts`, `scripts/run_mudilab_live_campaign.py`) inclusi in questo archivio sono **byte-identici** agli SHA-256 registrati nei tre JSON congelati; il solo file offline `mudilab_sut/fixed_core/independent_certifier.py` è stato successivamente aggiornato da `a5651150dc5ddf6112a2250cb0251f3a55a00f740b4bb03f6d95532801a2c5c4` a `fdcdc8a2e7255fb8086cc616bb961585d9782f755aaddc77fedcdd4d1d92a46c` unicamente per supportare l'import minuscolo `import pyagrum` introdotto da `pyAgrum >= 2.0` (`3.5.1`) nella CI.

## Garanzie di sicurezza e igiene

L'archivio **non contiene** file `.env`, chiavi API, credenziali, `node_modules/`, cache `__pycache__/` né artefatti temporanei.

## Comandi rapidi di verifica (Python 3 + NumPy)

```bash
# 1. Eseguire tutti i 27 test unitari e di regressione (< 15 secondi)
PYTHONPATH=. python3 -m unittest discover -s mudilab_sut/tests -v

# 2. Verificare l'allineamento crittografico 128/128 dei 3 dataset confermativi held-out
python3 scripts/verify_ncas_campaign_alignment.py \
  docs/results/ncas_heldout_paired_b3_b5_qwen35_4b_v2.json \
  docs/results/ncas_heldout_b5_gbnf_qwen35_4b.json \
  docs/results/ncas_heldout_b5_llguidance_qwen35_4b.json

# 3. Ricalcolare tutte le statistiche congelate e rigenerare le 6 figure SVG
python3 scripts/analyze_ncas_frozen_heldout.py
python3 scripts/generate_ncas_report_figures.py

# 4. Eseguire il certificatore indipendente a 4 motori (con --require-external se pgmpy e pyAgrum sono installati)
PYTHONPATH=. python3 -m mudilab_sut.fixed_core.independent_certifier

# 5. Verificare le impronte SHA-256 dei file inclusi
sha256sum -c MANIFEST_SHA256.txt
```
"""


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    files = collect_files()

    manifest_lines: list[str] = []
    readme_text = build_readme(len(files)).encode("utf-8")

    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        zf.writestr("README_PACCHETTO_NCAS.md", readme_text)
        manifest_lines.append(f"{sha256_bytes(readme_text)}  README_PACCHETTO_NCAS.md")

        for path in files:
            rel_posix = path.relative_to(ROOT).as_posix()
            data = path.read_bytes()
            zf.writestr(rel_posix, data)
            manifest_lines.append(f"{sha256_bytes(data)}  {rel_posix}")

        manifest_bytes = ("\n".join(manifest_lines) + "\n").encode("utf-8")
        zf.writestr("MANIFEST_SHA256.txt", manifest_bytes)

    # Verifica integrita' e sicurezza post-creazione
    with zipfile.ZipFile(OUT_ZIP, "r") as zf:
        bad = zf.testzip()
        if bad is not None:
            raise RuntimeError(f"Archivio ZIP corrotto sul membro: {bad}")
        names = zf.namelist()
        for name in names:
            if name in ("README_PACCHETTO_NCAS.md", "MANIFEST_SHA256.txt"):
                continue
            if is_forbidden(name):
                raise RuntimeError(f"Membro vietato trovato nell'archivio: {name}")

    size_kb = OUT_ZIP.stat().st_size / 1024.0
    print(f"OK {OUT_ZIP.relative_to(ROOT)} ({len(names)} file, {size_kb:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
