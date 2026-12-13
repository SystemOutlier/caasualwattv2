# Appendice di Riproducibilità e Guida Operativa — Campagna Locale Windows 11 (NCAS)

> Versione leggibile in Markdown del sorgente LaTeX `docs/Appendice_Tesi_MUDILab_Riproducibilita.tex`, pronta da usare come guida operativa passo-passo quando eseguirai la campagna sul tuo PC.

---

## 1. Inventario dei Test Automatizzati

| Modulo / Suite | Comando di Verifica | Stato | Copertura Principale |
| :--- | :--- | :---: | :--- |
| `mudilab_sut` | `PYTHONPATH=. python3 -m unittest discover -s mudilab_sut/tests` | **27/27** | 4-engine certifier, PNS Li–Pearl 2024, 8 invarianti, split `held-out`, SHA-256, B1–B6 |
| `independent_certifier` | `PYTHONPATH=. python3 -m mudilab_sut.fixed_core.independent_certifier --require-external` | **OK** | Cross-check 4 motori (`Exact-VE`, Enum+LP, `pgmpy`, `pyAgrum`) su *Insurance*, *Asia*, *Sachs* |
| `casualwatt_core` | `PYTHONPATH=casualwatt_core/src python3 -m unittest discover -s casualwatt_core/tests` | **106/106** | Telemetria EMI/RAPL/NVML, isolamento domini, ECPC, Wilson CI, McNemar / cluster bootstrap |
| Generatore Tesi | `python3 -m py_compile scripts/generate_mudilab_thesis_pack.py` | **OK** | Rigenerazione deterministica LaTeX + SVG |
| Campaign Runner | `python3 -m py_compile scripts/run_mudilab_live_campaign.py` | **OK** | Supporto `cloud_model`/`local_ollama`/`local_llamacpp`, `--split held-out`, `--baseline-v2-full`, `--resume` *fail-closed* |
| Build Web / TS | `npm run build && npm run lint` | **OK** | Integrità SPA React/TypeScript e route `/api/mudilab/*` |

---

## 2. Hash Crittografici SHA-256 Certificati (`mudilab-oracle/2.3.0`)

| Suite | Artefatto | SHA-256 |
| :--- | :--- | :--- |
| `insurance_161` | `benchmark_161.csv` (161 task: 81 `dev`, 80 `held-out`) | `91a5a809d1262a7347bbc4d5d83f8a3135d01a26bab2d5cb02defcc643cbffe1` |
| `insurance_161` | `insurance_grafo.bif` (Rete Base) | `39f9e706e9208e720a55a98b6811188b33a7292335a53373a9343a0c7065dab4` |
| `insurance_161` | `insurance_grafo_perturbato.bif` (Dirichlet) | `8b572235b98da1c3716b68a7ad20bd17d80a12bcb8f92c8aee15ec1e5e780443` |
| `insurance_161` | `manifest.json` | `2e239d701d2e1bdc4f19943e0bd99bd018cd122b7ce67124c1fc6f700b764dd5` |
| `asia_bnlearn` | `asia_benchmark.json` (24 task: 12 `dev`, 12 `held-out`) | `d5203547706bdb68f045f625d79e3457bb42e385ad379f44b3e121bc061fa848` |
| `asia_bnlearn` | `asia.bif` (Rete Base) | `9f770c96940dc4d860b581602120790ac538983b30b28d38631b8184dc7b5f89` |
| `asia_bnlearn` | `asia_perturbed.bif` (Dirichlet) | `a8c36c71334311e63691d46d198f27d9a932fdad26a81ae0eaefb1cd9ab3f6d1` |
| `sachs_bnlearn` | `sachs_benchmark.json` (24 task: 12 `dev`, 12 `held-out`, Li–Pearl 2024) | `f5d365812e310f1ba773c8339d023ec642ffaec9089d6eb893ef0f308e371731` |
| `sachs_bnlearn` | `sachs.bif` (Rete Base) | `b7bd3931192f9e529f0f88bba15fca6cc61ba3c805d5c8ae57eba57ed3b332ec` |
| `sachs_bnlearn` | `sachs_perturbed.bif` (Dirichlet) | `4159c0d819ea00ccd623ac98d1c2d8fb478a76f996833bf1b07f504d366a8d50` |
| `bnlearn` | `manifest.json` (manifest certificato Asia + Sachs) | `d9ca588c13b04884dfc15f0cf3d08d920ebbedfe9baee60c71987b53d84faee5` |

> La cartella `mudilab_sut/original_ref/` è mantenuta in sola lettura e non viene mai modificata.

---

## 3. Protocollo Operativo per la Campagna Locale sul Tuo PC Windows 11

### Step 1 — Quiescenza dell'host
- PC collegato alla rete elettrica (AC) con profilo energetico stabile.
- Chiudi browser, schede pesanti, sincronizzazioni cloud (OneDrive/Dropbox) e aggiornamenti in background.
- Attendi ~60 secondi a riposo prima di avviare la campagna.

### Step 2 — Verifica modelli in Ollama
Assicurati che Ollama sia attivo su `http://localhost:11434` e che i modelli siano già scaricati:
```powershell
ollama list
# Se manca qualche modello:
ollama pull llama3.2:3b-instruct-q4_K_M
ollama pull qwen2.5:7b
ollama pull llama3.1:8b
```

### Step 3 — Avvio CasualWatt + Sensor Bridge hardware (Windows EMI v2)
Avvia il server CasualWatt (`npm run dev` sulla porta `3000`) e il Sensor Bridge Windows EMI, poi controlla che la telemetria hardware CPU sia attiva (nell'interfaccia o via `http://127.0.0.1:3000/api/hardware/status`).

> **Nota di compatibilità Windows EMI:** il modulo `windows_emi.py` supporta esclusivamente dispositivi **Windows EMI versione 2** (rifiuta EMI v1) e identifica il canale del package CPU tramite il token `PKG` esposto dal driver hardware (non garantito su tutti i sistemi Windows 11). Inoltre, il badge `VALID` indica il superamento dei controlli interni di qualità del segnale di CasualWatt e **non** equivale a una taratura metrologica esterna ISO/IEC GUM.

### Step 4 — Riesecuzioni locali congelate su split `held-out` con `baseline-v2` completo (pre + post)
Tutti i comandi seguenti attivano `--split held-out` (azzerando qualsiasi contaminazione da quesiti `dev`), `--baseline-v2-full` (acquisizione completa di baseline pre-carico e post-carico, deriva `%`, incertezza e diagnostica di sessione) e registrano automaticamente `benchmarkManifest`, `codeProvenance` (commit Git + SHA-256 sorgenti) e `modelProvenance`.

In **PowerShell** dalla root del progetto:
```powershell
# (a) Confronto appaiato B3 vs B5 sullo stesso insieme held-out (32 task), stesso modello e stesso hardware
python scripts/run_mudilab_live_campaign.py `
  --base-url http://127.0.0.1:3000 `
  --provider local_ollama --target local_ollama `
  --ollama-host http://localhost:11434 `
  --models qwen3.5:4b `
  --strategies B3 B5 `
  --split held-out --baseline-v2-full `
  --suites insurance_161:2 asia_bnlearn:1 sachs_bnlearn:1 `
  --workers 1 --delay 2.0 --timeout 180 `
  --out docs/results/ncas_heldout_paired_b3_b5_qwen35_4b.json

# (b) Confronto GBNF nativo vs llguidance (Lark) su llama-server (held-out + baseline-v2 completo)
python scripts/run_mudilab_live_campaign.py `
  --base-url http://127.0.0.1:3000 `
  --provider local_llamacpp --target local_llamacpp `
  --llamacpp-host http://127.0.0.1:8081 `
  --models qwen3.5:4b --strategies B5 --no-llguidance `
  --split held-out --baseline-v2-full `
  --suites insurance_161:2 asia_bnlearn:1 sachs_bnlearn:1 `
  --workers 1 --delay 2.0 --timeout 180 `
  --out docs/results/ncas_heldout_b5_gbnf_qwen35_4b.json

python scripts/run_mudilab_live_campaign.py `
  --base-url http://127.0.0.1:3000 `
  --provider local_llamacpp --target local_llamacpp `
  --llamacpp-host http://127.0.0.1:8081 `
  --models qwen3.5:4b --strategies B5 `
  --split held-out --baseline-v2-full `
  --suites insurance_161:2 asia_bnlearn:1 sachs_bnlearn:1 `
  --workers 1 --delay 2.0 --timeout 180 `
  --out docs/results/ncas_heldout_b5_llguidance_qwen35_4b.json

# (c) Verifica crittografica di allineamento 100% rispetto al benchmark certificato mudilab-oracle/2.3.0
python scripts/verify_ncas_campaign_alignment.py `
  docs/results/ncas_heldout_paired_b3_b5_qwen35_4b.json `
  docs/results/ncas_heldout_b5_gbnf_qwen35_4b.json `
  docs/results/ncas_heldout_b5_llguidance_qwen35_4b.json
```
*(In caso di interruzione con `Ctrl+C`, rilanciare il comando aggiungendo `--resume`: il runner verifica in modo fail-closed che `benchmarkManifestSha256` e `taskSnapshotSha256` coincidano esattamente prima di riutilizzare qualsiasi run.)*

### Step 5 — Rigenerazione automatica di tabelle LaTeX, statistiche e figure SVG da un unico insieme congelato
Al termine delle campagne congelate, rigenerare tabelle e figure senza correzioni manuali nel testo:
```powershell
python scripts/generate_mudilab_thesis_pack.py `
  --inputs docs/results/mudilab_live_insurance_161.json `
           docs/results/mudilab_live_asia_sachs.json `
           docs/results/ncas_heldout_paired_b3_b5_qwen35_4b.json `
  --out-dir docs/tesi_mudilab
```
Questo rigenera automaticamente:
- `docs/tesi_mudilab/tabelle_tesi_mudilab.tex`
- `docs/tesi_mudilab/figura_pareto_cloud.svg`, `figura_base_vs_perturbata_cloud.svg`, `figura_errori_cloud.svg`
- `docs/tesi_mudilab/figura_pareto_locale_cpu.svg`, `figura_errori_locale_cpu.svg`
- `docs/tesi_mudilab/riepilogo_statistico_mudilab.json`

---

## 4. Checklist di Sicurezza e Consegna Finale

- [ ] **Ruota/revoca `NVIDIA_API_KEY`** su `build.nvidia.com` (e ogni altra chiave temporanea usata in sviluppo).
- [ ] Verifica che `.env` sia ignorato da Git (`git check-ignore -v .env`) e non committato; lascia nel repo solo `.env.example` senza segreti.
- [ ] Verifica che `mudilab_sut/original_ref/` non abbia modifiche (`git status mudilab_sut/original_ref`).
- [ ] Ricompila la tesi LaTeX dopo l'ultima esecuzione di `generate_mudilab_thesis_pack.py` verificando l'assenza di riferimenti `??`.
