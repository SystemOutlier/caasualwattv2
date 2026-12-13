#!/usr/bin/env python3
"""
Costruisce l'archivio pulito dei soli risultati sperimentali significativi di NCAS:
    docs/ncas_relazione/NCAS_Risultati_Test_Significativi.zip

Include esclusivamente i dataset JSON validati, completi e citati nella relazione
(separati per dominio metrologico: Locale RAPL VALID vs Cloud Roofline Tier-2 UNCERTAIN),
escludendo categoricamente:
  - run falliti/abortiti (es. errori connessione/API con E=None o 0% sistematico)
  - run viziati dal bug multi-modello di llama-server (TinyLlama/0.6B/1.5B eseguiti su Qwen3.5 4B)
  - checkpoint parziali o duplicati gia' assorbiti in campagne complete
  - run esplorativi legacy pre-bonifica o benchmark non-NCAS di CasualWatt
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "docs" / "ncas_relazione"
OUT_ZIP = OUT_DIR / "NCAS_Risultati_Test_Significativi.zip"

# (percorso_sorgente_relativo, percorso_pulito_nello_zip, dominio, descrizione)
CURATED_DATASETS: list[tuple[str, str, str, str]] = [
    # 00. Campagna confermativa congelata su split held-out (128 run, mudilab-oracle/2.3.0, baseline-v2 completo)
    (
        "docs/results/ncas_heldout_paired_b3_b5_qwen35_4b_v2.json",
        "00_campagna_confermativa_heldout_certificata/ncas_heldout_paired_b3_b5_qwen35_4b_v2.json",
        "cpu_package (EMI v2 baseline-v2)",
        "CONFERMATIVA HELD-OUT appaiata (64 run, 100% ALIGNED): Ollama B3 28/32 (87,5%, 342,94 J) vs Ollama B5 32/32 (100,0%, 547,84 J).",
    ),
    (
        "docs/results/ncas_heldout_b5_gbnf_qwen35_4b.json",
        "00_campagna_confermativa_heldout_certificata/ncas_heldout_b5_gbnf_qwen35_4b.json",
        "cpu_package (EMI v2 baseline-v2)",
        "CONFERMATIVA HELD-OUT (32 run, 100% ALIGNED): llama-server GBNF nativo B5 — 31/32 (96,88%), 568,81 J, VALID 29/32 (90,62%).",
    ),
    (
        "docs/results/ncas_heldout_b5_llguidance_qwen35_4b.json",
        "00_campagna_confermativa_heldout_certificata/ncas_heldout_b5_llguidance_qwen35_4b.json",
        "cpu_package (EMI v2 baseline-v2)",
        "CONFERMATIVA HELD-OUT (32 run, 100% ALIGNED): llama-server llguidance Lark B5 — 31/32 (96,88%), 479,96 J (-15,62% vs GBNF, p=1,38e-5), VALID 30/32 (93,75%).",
    ),
    (
        "docs/results/ncas_frozen_heldout_summary.json",
        "00_campagna_confermativa_heldout_certificata/ncas_frozen_heldout_summary.json",
        "Sintesi congelata (128 run held-out)",
        "Riepilogo statistico congelato generato da analyze_ncas_frozen_heldout.py (ALL + VALID-only, Wilson 95%, McNemar, Wilcoxon, baseline-v2).",
    ),
    # 01. Ablazione scalare storica B5 (12 Dicembre; 32 task: Insurance aligned, Asia/Sachs split dev, baseline pre-load)
    (
        "public/assets/aistudio/b5_ollama_tinyllama_c07c59f7.json",
        "01_ablazione_b5_32task/b5_locale_rapl_tinyllama_1.1b_n32.json",
        "cpu_package (storico 12 Dic., pre-load)",
        "Ablazione storica di scala B5 n=32: TinyLlama 1.1B Ollama — 2/32 (6,2%), E_gross 341,6 J, ECPC 5.465,8 J.",
    ),
    (
        "public/assets/aistudio/b5_ollama_qwen3_0.6b_7b56e0fd.json",
        "01_ablazione_b5_32task/b5_locale_rapl_qwen3_0.6b_q6k_n32.json",
        "cpu_package (storico 12 Dic., pre-load)",
        "Ablazione storica di scala B5 n=32: Qwen3 0.6B Q6_K Ollama — 19/32 (59,4%), E_gross 193,4 J, ECPC 325,7 J.",
    ),
    (
        "public/assets/aistudio/b5_ollama_qwen2.5_1.5b_4f2b61ea.json",
        "01_ablazione_b5_32task/b5_locale_rapl_qwen2.5_1.5b_n32.json",
        "cpu_package (storico 12 Dic., pre-load)",
        "Ablazione storica di scala B5 n=32: Qwen2.5 1.5B Ollama — 20/32 (62,5%), E_gross 233,7 J, ECPC 373,9 J.",
    ),
    (
        "public/assets/aistudio/b5_ollama_gemma2_2b_f3c7eec2.json",
        "01_ablazione_b5_32task/b5_locale_rapl_gemma2_2b_n32.json",
        "cpu_package (storico 12 Dic., pre-load)",
        "Ablazione storica di scala B5 n=32: Gemma2 2B Ollama — 17/32 (53,1%), E_gross 484,3 J, ECPC 911,6 J.",
    ),
    (
        "public/assets/aistudio/b5_ollama_llama3.2_3b_q8_32b2f67e.json",
        "01_ablazione_b5_32task/b5_locale_rapl_llama3.2_3b_q8_n32.json",
        "cpu_package (storico 12 Dic., pre-load)",
        "Ablazione storica di scala B5 n=32: Llama3.2 3B Q8_0 Ollama — 25/32 (78,1%), E_gross 764,3 J, ECPC 978,4 J (paradosso Q8_0).",
    ),
    (
        "public/assets/aistudio/b5_ollama_nemotron_nano_4b_dd91a224.json",
        "01_ablazione_b5_32task/b5_locale_rapl_nemotron_nano_4b_n32.json",
        "cpu_package (storico 12 Dic., VALID 29/32)",
        "Ablazione storica di scala B5 n=32: Nemotron-3-Nano 4B Ollama — 28/32 (87,5%), E_gross 935,5 J, ECPC 1.069,1 J.",
    ),
    (
        "public/assets/aistudio/b5_llamacpp_gbnf_qwen35_4b_ablation_fc73d141.json",
        "01_ablazione_b5_32task/b5_locale_rapl_qwen3.5_4b_gbnf_n32_storico_12dic.json",
        "cpu_package (storico 12 Dic., dev Asia/Sachs)",
        "Archivio storico 12 Dic. (pre-held-out, baseline pre-load): Qwen3.5 4B GBNF — 32/32, 471,0 J. Superato per le conclusioni da 00_campagna_confermativa_heldout_certificata/.",
    ),
    (
        "public/assets/aistudio/b5_llamacpp_llguidance_qwen35_4b_e138ba0b.json",
        "01_ablazione_b5_32task/b5_locale_rapl_qwen3.5_4b_llguidance_n32_storico_12dic.json",
        "cpu_package (storico 12 Dic., dev Asia/Sachs)",
        "Archivio storico 12 Dic. (pre-held-out, baseline pre-load): Qwen3.5 4B llguidance — 32/32, 543,8 J. Superato per le conclusioni da 00_campagna_confermativa_heldout_certificata/.",
    ),
    (
        "public/assets/aistudio/b5_nvidia_nemotron_120b_f29933bd.json",
        "01_ablazione_b5_32task/b5_cloud_tier2_nemotron_120b_moe_n32.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "Ablazione B5 n=32: Nemotron 3.5 Super 120B MoE Cloud — 32/32 (100,0%), stima 3.158,8 J (71,1% su 8 CF).",
    ),
    # 02. Progressione longitudinale locale (C0-B3) + B4/B5/B6 e audit KV-cache
    (
        "docs/results/mudilab_live_local_pc.json",
        "02_progressione_locale_rapl/locale_rapl_c0_a1_a2_b1_b2_b3_4modelli_n768.json",
        "cpu_package (RAPL VALID)",
        "Campagna longitudinale locale completa (768 run): Qwen3 0.6B, Gemma2 2B, Llama3.2 3B, Qwen2.5 7B su C0..B3 (32 task).",
    ),
    (
        "public/assets/aistudio/b4_b5_b6_local_all_14ec4ce6.json",
        "02_progressione_locale_rapl/locale_rapl_b4_b5_b6_insurance_n144.json",
        "cpu_package (RAPL VALID)",
        "Confronto B4 (PoT), B5 pre-fix e B6 cache calda su Insurance (144 run): Nemotron-Nano 4B, Qwen3.5 4B, Qwen3 14B.",
    ),
    (
        "public/assets/aistudio/b5_local_kv_aligned_c5e1846d.json",
        "02_progressione_locale_rapl/locale_rapl_b5_kv_aligned_insurance_n32.json",
        "cpu_package (RAPL VALID)",
        "Audit KV-cache aligned su Insurance (32 run): Qwen3.5 4B (-41,4%, 548,1 J) e Qwen3 14B (-40,5%, 1.607,5 J, 0 timeout).",
    ),
    (
        "public/assets/aistudio/mudilab_live_local_qwen3_14b_b3_f73bd4a5.json",
        "02_progressione_locale_rapl/locale_rapl_b3_qwen3_14b_insurance_n12.json",
        "cpu_package (RAPL VALID)",
        "Baseline B3 locale per Qwen3 14B su Insurance (12/12 = 100%, 620,2 J).",
    ),
    (
        "public/assets/aistudio/mudilab_live_local_nemotron_nano_b3_d1cdfff1.json",
        "02_progressione_locale_rapl/locale_rapl_b3_nemotron_nano_4b_insurance_n12.json",
        "cpu_package (RAPL VALID)",
        "Baseline B3 locale per Nemotron-3-Nano 4B su Insurance (10/12 = 83,3%, ECPC 841,6 J).",
    ),
    # 03. Campagne cloud (Roofline Tier-2 UNCERTAIN, dominio separato)
    (
        "docs/results/mudilab_live_insurance_161.json",
        "03_campagne_cloud_tier2/cloud_cohere_c0_b3_insurance_n192.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "Campagna Cohere Command-A (111B) e Command-R7B (7B) su Insurance (192 run, C0..B3).",
    ),
    (
        "docs/results/mudilab_live_asia_sachs.json",
        "03_campagne_cloud_tier2/cloud_cohere_c0_b3_asia_sachs_n118.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "Campagna Cohere Command-A (111B) e Command-R7B (7B) su Asia + Sachs (118 run, C0..B3).",
    ),
    (
        "docs/results/mudilab_paired_summary.json",
        "03_campagne_cloud_tier2/cloud_cohere_paired_summary_n24.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "Sintesi accoppiata cloud (n=24 Insurance+Asia): costo prosa B2 vs B1 (+86,9% / +100,7%) e test di McNemar.",
    ),
    (
        "docs/results/mudilab_live_nvidia_nemotron_120b_tiered12.json",
        "03_campagne_cloud_tier2/cloud_nvidia_nemotron_120b_c0_b3_tiered12_n72.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "Nemotron 3.5 Super 120B MoE su tutte le 6 strategie C0..B3 (72 run, Insurance tiered 12).",
    ),
    (
        "public/assets/aistudio/b4_b5_cloud_nemotron120b_9f738882.json",
        "03_campagne_cloud_tier2/cloud_nvidia_nemotron_120b_b4_b5_insurance_n32.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "Nemotron 3.5 Super 120B MoE su B4 (PoT) e B5 su Insurance (32 run, 16/16 ciascuna).",
    ),
    (
        "docs/results/mudilab_live_nvidia_lightning_30b_tiered12.json",
        "03_campagne_cloud_tier2/cloud_nvidia_lightning_30b_b3_tiered12_n12.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "Nemotron 3.5 Lightning 30B su B3 (11/12 = 91,7%, Insurance tiered 12).",
    ),
    (
        "docs/results/mudilab_live_nvidia_glm_tiered12.json",
        "03_campagne_cloud_tier2/cloud_nvidia_glm_5_3_flash_b3_tiered12_n12.json",
        "cloud_server (Roofline Tier-2 UNCERTAIN)",
        "GLM-5.3-Flash su B3 (11/12 = 91,7%, Insurance tiered 12).",
    ),
    # 04. Riepilogo statistico aggregato
    (
        "docs/tesi_mudilab/riepilogo_statistico_mudilab.json",
        "04_sintesi_statistica/riepilogo_statistico_ncas.json",
        "Aggregato (domini separati)",
        "Sintesi statistica aggregata con intervalli di Wilson 95% e test accoppiati di McNemar.",
    ),
]

SECRET_RE = re.compile(
    r"(AIza[0-9A-Za-z\-_]{35}|sk-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9\-_]{20,}|COHERE_API_KEY\s*=\s*\S+)"
)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def count_runs(raw: bytes) -> str:
    d = json.loads(raw.decode("utf-8"))
    if isinstance(d, list):
        return f"{len(d)} righe"
    if isinstance(d, dict):
        if isinstance(d.get("runs"), list):
            return f"{len(d['runs'])} run"
        if isinstance(d.get("results"), list):
            return f"{len(d['results'])} run"
    return "sintesi"


def build_index_md(rows: list[tuple[str, str, str, str, str]]) -> str:
    lines = [
        "# NCAS — Archivio Risultati Sperimentali Significativi e Verificati",
        "",
        f"Questo archivio raccoglie **esclusivamente i {len(rows)} file JSON di campagne sperimentali complete, validate e prive di errori di infrastruttura**, con in testa la **campagna confermativa congelata `held-out` (`00_campagna_confermativa_heldout_certificata/`, 128/128 ALIGNED_CERTIFIED, `baseline-v2` pre+post con bound conservativo parziale di baseline 128/128 — non budget GUM completo — `101/128` `VALID` / `27/128` `UNCERTAIN` / `0/128` `UNAVAILABLE`)**, rigorosamente separata dall'ablazione storica del 12 dicembre (`01_ablazione_b5_32task/`) e dal dominio cloud (`cloud_server` Roofline Tier-2 `UNCERTAIN`).",
        "",
        "## 1. Inventario dei Dataset Inclusi",
        "",
        "| File nell'Archivio | Dimensione | Dominio Metrologico | Descrizione Sintetica |",
        "| :--- | :---: | :--- | :--- |",
    ]
    for arc_name, count_str, domain, desc, _ in rows:
        lines.append(f"| `{arc_name}` | {count_str} | {domain} | {desc} |")

    lines.extend(
        [
            "",
            "## 2. Criteri di Esclusione (Cosa NON è stato incluso e perché)",
            "",
            "Per mantenere l'archivio pulito e scientificamente rigoroso, sono stati esclusi tutti i file privi di validità sperimentale:",
            "",
            "1. **Run viziati dal bug single-model di `llama-server`:** `b5_llamacpp_tinyllama_*`, `b5_llamacpp_qwen3_0.6b_*`, `b5_llamacpp_qwen2.5_1.5b_*` (il server caricava sempre `Qwen3.5:4b` ignorando il nome modello richiesto; sostituiti integralmente dai run genuini `b5_ollama_*` inclusi nella cartella `01_ablazione_b5_32task/`).",
            "2. **Run falliti per errori di connessione/API (`E=None`, `0%`):** `b5_llamacpp_gbnf_cd1335b5.json`, `b5_llamacpp_llguidance_bf1283b7.json`, `b5_b6_cohere_r7b_cascade_ccddd7ca.json`.",
            "3. **Run preliminari superati da versioni definitive:** `b5_llamacpp_gbnf_qwen35_4b_5809cac9.json` e `b5_llamacpp_llguidance_qwen35_4b_6c6f3e76.json` (87,5% prima del fix finale, sostituiti dai run definitivi 32/32 = 100%).",
            "4. **Checkpoint parziali / duplicati già assorbiti:** `b5_local_kv_aligned_4fb1a99b.json` (n=19), `b4_local_models_415b212a.json` (n=23), `b4_cloud_nemotron120b_6affd9c4.json` (n=16), `mudilab_live_local_pc_5c40056c.json` (n=578), `gemma2_2b_8bbcb484.json` (già incluso nel file completo da 768 run).",
            "5. **Test esplorativi legacy / abortiti per rate-limit:** vecchi test del 10 dicembre (`mudilab_insurance_161_2026-12-10*`), mini-bundle da 4 query (`*_bundle_*`) e run interrotti `kimi-k3.1-pro` (`n=4`, `n=19`, `n=28`).",
            "6. **Benchmark generici non-NCAS:** `phase2_*`, `thesis_benchmark_*`, `tool_comparison_*`, `casualwatt_full_benchmark_*`, `batch_mxb842gm_*` (relativi ad altri esperimenti hardware di CasualWatt, estranei al benchmark causale NCAS).",
            "",
            "## 3. Verifica Integrità",
            "",
            "Ogni file incluso è tracciato con la propria impronta crittografica in `MANIFEST_SHA256.txt` (`sha256sum -c MANIFEST_SHA256.txt`).",
            "",
        ]
    )
    return "\n".join(lines)


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    rows: list[tuple[str, str, str, str, bytes]] = []
    for src_rel, arc_name, domain, desc in CURATED_DATASETS:
        src = ROOT / src_rel
        if not src.is_file():
            raise FileNotFoundError(f"Dataset sorgente mancante: {src_rel}")
        raw = src.read_bytes()
        # Verifica JSON ben formato e assenza di chiavi API/segreti
        json.loads(raw.decode("utf-8"))
        m = SECRET_RE.search(raw.decode("utf-8", errors="ignore"))
        if m:
            raise RuntimeError(f"Pattern sensibile rilevato in {src_rel}")
        rows.append((arc_name, count_runs(raw), domain, desc, raw))

    index_bytes = build_index_md(rows).encode("utf-8")
    manifest_lines: list[str] = []

    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        zf.writestr("INDICE_RISULTATI_E_CRITERI_ESCLUSIONE.md", index_bytes)
        manifest_lines.append(f"{sha256_bytes(index_bytes)}  INDICE_RISULTATI_E_CRITERI_ESCLUSIONE.md")

        for arc_name, _, _, _, raw in rows:
            zf.writestr(arc_name, raw)
            manifest_lines.append(f"{sha256_bytes(raw)}  {arc_name}")

        manifest_bytes = ("\n".join(manifest_lines) + "\n").encode("utf-8")
        zf.writestr("MANIFEST_SHA256.txt", manifest_bytes)

    with zipfile.ZipFile(OUT_ZIP, "r") as zf:
        bad = zf.testzip()
        if bad is not None:
            raise RuntimeError(f"Archivio corrotto su: {bad}")
        total_files = len(zf.namelist())

    size_kb = OUT_ZIP.stat().st_size / 1024.0
    print(f"OK {OUT_ZIP.relative_to(ROOT)} ({total_files} file, {size_kb:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
