# Pacchetto Tabelle e Grafici Tesi — NCAS (Neuro-Symbolic Causal Assessment Suite)

- **Run caricati**: 1078 | **Run accoppiati analizzati**: 1056 (`cloud_server`: 288, hardware locale: 768)
- **Tabelle LaTeX**: `docs/tesi_mudilab/tabelle_tesi_mudilab.tex`
- **Sezione LaTeX Deep Research & Strategie B4/B5/B6**: `docs/tesi_mudilab/sezione_ricerca_strategie_neurosimboliche.tex` (includibile con `\input{sezione_ricerca_strategie_neurosimboliche.tex}`)
- **Figure SVG generate**: `figura_pareto_cloud.svg`, `figura_base_vs_perturbata_cloud.svg`, `figura_errori_cloud.svg`, `figura_pareto_locale_cpu.svg`, `figura_errori_locale_cpu.svg`

## Come rigenerare dopo la campagna locale sul tuo PC
```bash
python3 scripts/generate_mudilab_thesis_pack.py \
  --inputs docs/results/mudilab_live_insurance_161.json docs/results/mudilab_live_asia_sachs.json docs/results/mudilab_live_local_pc.json \
  --out-dir docs/tesi_mudilab
```
