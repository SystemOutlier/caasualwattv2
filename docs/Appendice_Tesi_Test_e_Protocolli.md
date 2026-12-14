# Appendice A — Suite di Test di Validazione Software, Protocolli Sperimentali e Dettaglio delle Prove

> **Coordinamento:** Versione Markdown speculare al file LaTeX `/docs/Appendice_Tesi_Test_e_Protocolli.tex` (da includere al termine della tesi con `\input{Appendice_Tesi_Test_e_Protocolli}`). Tutti i dati sono verificati 1:1 sull'esecuzione della suite `unittest` e sui log JSON originali.

---

## A.1 Suite Automatica di Verifica Software (`casualwatt_core`)

L'integrità degli invarianti metrologici di `casualwatt_core` (conservazione telescopica dei contatori, divieto di *clamping* a zero, separazione dei domini fisici, blocco *fail-closed*, schema **Dual-ECPC**, fallback canonico EcoLogits, isolamento modulare di `casualwatt_core` e implementazioni *clean-room*) è verificata da una suite Python `unittest` di **`106` test distribuiti su `13` moduli**, eseguita con esito **`106/106` OK (`0` errori, `0` fallimenti)** (a cui si affianca la suite separata di **`42/42` test NCAS / MUDILab** in `mudilab_sut/tests/` — `27` core BIF + `15` estensioni SCM/SMT — documentata nell'appendice di riproducibilità MUDILab):

```bash
PYTHONPATH=casualwatt_core/src python3 -m unittest discover \
    -s casualwatt_core/tests -t casualwatt_core -v
```

### Tabella A.1 — Inventario Completo dei Test Unitari e di Integrazione (`106/106` superati)

| Modulo di Test (`casualwatt_core/tests/`) | N. Test | Invarianti e Contratti Verificati |
| :--- | :---: | :--- |
| `test_workloads_evaluation.py` | `16` | Adattatore workload, Ollama, stimatori, P4.12, Pareto, MAEF e **Dual-ECPC** / $\bar{E}_{\text{correct}}$ |
| `test_baseline_protocol.py` | `13` | Protocollo `baseline-v2` pre/post, semi-range P4.12, diagnostica derive, controllo quiescenza |
| `test_independent_methods.py` | `11` | Implementazioni *clean-room*: TokenPowerBench Eq. (1), SweetSpot Eq. (5)–(6), ML.ENERGY, modello di rete |
| `test_tool_comparison_study.py` | `11` | Orchestratore multi-strumento, audit `v2` vs `v1`, Dual-ECPC + soglia `80%`, EcoLogits, TPB live |
| `test_domain_and_gating.py` | `10` | Immutabilità domini fisici, matrice di capacità e Quality Gate a 3 stati *fail-closed* |
| `test_providers_contracts.py` | `9` | Contratti sensori Windows EMI, Linux RAPL (fixture `sysfs` + *wraparound*), unità GPU NVML, PawnIO |
| `test_thesis_report.py` | `8` | Aggregazione multi-ambiente, Dual-ECPC omogeneo senza mix net/gross, persistenza 5 fasi ed export |
| `test_cloud_orchestrator.py` | `7` | Motore Cloud unificato Tier 1–5, routing Roofline/EcoLogits, inviluppo analitico, `tier_5_unavailable` |
| `test_phase_measurement.py` | `7` | Misura per-fase LLM (5 fasi), conservazione telescopica $\Delta_{\text{tel}}=0$, endpoint Bridge `/mark` |
| `test_bridge_http.py` | `4` | Integrazione HTTP locale del Sensor Bridge (`/probe`, `/session/begin`, `/session/{id}/finish`) |
| `test_service_and_storage.py` | `5` | Attribuzione energetica, `MeasurementService`, confronti `CounterInterval`, storage *hash-chained*, isolamento `casualwatt_core` (`test_casualwatt_core_excludes_mudilab_and_pyagrum`) |
| `test_phase2_study.py` | `3` | Orchestrazione Fase 2 (repliche a 5 fasi + burst consecutivi + curva ammortamento $E_{\text{eff}}(N)$) |
| `test_experiment_orchestrator.py` | `2` | `PairedExperimentOrchestrator`, validazione schema, isolamento *cold-load*, campo `raw_status` |
| **Totale Suite Automatica (`casualwatt_core`)** | **`106`** | **`100%` superati (`0` errori, `0` fallimenti); suite separata NCAS `mudilab_sut/tests`: `42/42` (`27` BIF + `15` SCM/SMT)** |

---

## A.2 Specifica della Suite Funzionale Clean-Room MAEF v1.0.1

### Tabella A.2 — Task della Suite MAEF v1.0.1 (`--suite thesis` e `--suite quick`)

| Identificativo Prompt | Classe Task (`task_class`) | Tipo Verifica | Criterio di Valutazione Automatica | `quick` | `thesis` |
| :--- | :--- | :---: | :--- | :---: | :---: |
| `maef_cr_001_math_multi_step` | `numeric_exact_or_tol` | Auto (L2) | Estrazione valore numerico esatto (`148.5 ± 0.01`) | Sì | Sì |
| `maef_cr_002_json_schema_extract` | `structured_json_value` | Auto (L1+L2) | Parsing JSON valido + corrispondenza chiavi/valori | Sì | Sì |
| `maef_cr_003_code_sliding_avg` | `code_execution` | Auto (L2) | Esecuzione codice Python su `5` casi di test unitari | No | Sì |
| `maef_cr_005_bayes_sensor_fault` | `bayesian_distribution` | Auto (L1+L2) | JSON valido + probabilità a posteriori bayesiana entro tolleranza | No | Sì |
| `maef_cr_007_ifeval_bullets_words` | `instruction_constraints_only` | Auto (L1) | Verifica deterministica di `4` vincoli strutturali/lessicali (IFEval) | No | Sì |
| `maef_cr_009_open_factual_ecpc` | `factual_open_ended` | Controllo | Risposta discorsiva aperta (esclusa dal denominatore ECPC) | Sì | Sì |

---

## A.3 Configurazioni Ambientali e Comandi CLI Riproducibili

### Tabella A.3 — Ambienti Hardware/Software e Versioni degli Strumenti (5–8 Dicembre 2026)

| Ambiente / Campagna | Hardware / Target | Sistema Operativo | Sensore / Dominio | Strumenti e Versioni | Stato Quiescenza |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Windows 11 CPU (Tri-Env, Fase 2, $T=0.7$) | Intel Core i9-13900HK (AC) | Windows 11 (`10.0.26300`) | EMI (`cpu_package`, pWh) | CasualWatt, Ollama | Profilo Bilanciato (`cpu_busy = 3.4%`) |
| Windows 11 CPU + Cloud Multi-Tool | Intel Core i9-13900HK (AC) | Windows 11 (`10.0.26300`) | EMI + MSR (`cpu_package`) | CasualWatt, EnergiBridge v0.0.7, CodeCarbon 3.3.3, EcoLogits 0.12.0, Python 3.15.2 | `quiet_ready = True` (`cpu_idle = 99.2%`) |
| Linux Live CPU (Tri-Env, Fase 2) | Intel Core i9-13900HK (AC) | Linux Mint 22.3 Live USB | RAPL (`cpu_package`, $\mu$J) | CasualWatt, Ollama | Live OS (`cpu_busy = 9.3%`, C-state drift) |
| Google Colab GPU (Tri-Env, CodeCarbon) | NVIDIA Tesla T4 (16 GB) | Ubuntu Linux (Colab VM) | NVML (`gpu_board`, mJ) | CasualWatt, `pynvml`, CodeCarbon | Stabile ($\text{CV} \le 1.86\%$, $\text{Der.} \le 0.68\%$) |
| Cloud API (OpenRouter + Google AI) | `deepseek-chat`, `llama-3.1-8b`, `gpt-4o-mini`, `gemini-3.5-flash-lite` | Remoto (HTTPS) | `cloud_server` + `network` | CasualWatt (T2 Roofline / T3 EcoLogits / Rete) | Multi-tenant remoto (`MODELLED`) |

### Comandi CLI Riproducibili delle Campagne

```powershell
# 1. Benchmark MAEF Appaiato Tri-Ambiente (T = 0.0, suite thesis, R = 3)
py casualwatt_core/scripts/run_thesis_benchmark.py --suite thesis --runs 3 --temperature 0.0 --num-predict 4096

# 2. Decomposizione Energetica in 5 Fasi e Ammortamento Burst (Fase 2)
py casualwatt_core/scripts/run_phase2_lifecycle_study.py --replicates 2 --burst-n 10 --num-predict 128

# 3. Studio di Sensibilità Stocastica (T = 0.7, suite quick, R = 5)
py casualwatt_core/scripts/run_thesis_benchmark.py --suite quick --runs 5 --temperature 0.7

# 4. Campagna Comparativa Multi-Strumento Locale CPU + Cloud (8 Dic 2026)
py casualwatt_core/scripts/run_tool_comparison_study.py --suite thesis --runs 3 --energibridge-path "C:\...\tool\energibridge-v0.0.7\energibridge.exe"
```

---

## A.4 Dettaglio Per-Prompt della Campagna Comparativa Locale (`270` Record)

### Tabella A.4 — Dettaglio Per-Prompt (Media su $R=3$ Repliche) su Windows 11 CPU

| Modello | Prompt MAEF | Tok.\textsubscript{in/out} (EB\textsubscript{out}) | Lat. (s) | Acc. | CW $E_{\text{gross}}$ (J) | CW $E_{\text{inc}}$ (J) | EB $E_{\text{gross}}$ (J) | CC\textsubscript{0.5s} CPU (J) | CC\textsubscript{0.5s} RAM (J) | TPB Pre / Dec (%) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `functiongemma:270m` | `maef_cr_001` | `71 / 15.0 (15.0)` | `0.31` | `0/3` | `8.01` | `7.02` *(2/3)* | `8.39` | `7.83` | `5.70` | `18.6 / 81.4` |
| `functiongemma:270m` | `maef_cr_002` | `76 / 46.0 (46.0)` | `0.82` | `0/3` | `22.72` | `20.21` | `25.42` | `22.60` | `16.15` | `6.2 / 93.8` |
| `functiongemma:270m` | `maef_cr_003` | `79 / 63.0 (63.0)` | `1.12` | `0/3` | `30.97` | `27.54` | `31.35` | `31.40` | `22.14` | `4.7 / 95.3` |
| `functiongemma:270m` | `maef_cr_005` | `102 / 22.0 (22.0)` | `0.43` | `0/3` | `11.45` | `10.15` *(2/3)* | `15.66` | `11.16` | `7.99` | `13.1 / 86.9` |
| `functiongemma:270m` | `maef_cr_007` | `62 / 25.0 (25.0)` | `0.49` | `0/3` | `13.14` | `11.18` | `14.73` | `12.81` | `9.16` | `13.5 / 86.5` |
| `functiongemma:270m` | `maef_cr_009` | `60 / 70.0 (70.0)` | `1.24` | `open` | `34.38` | `30.63` | `36.50` | `33.75` | `23.68` | `3.7 / 96.3` |
| `Qwen3-0.6B-Q6_K` | `maef_cr_001` | `78 / 704.0 (625.0)` | `14.54` | `3/3` | `414.85` | `320.10` *(2/3)* | `360.66` | `358.86` | `249.50` | `0.6 / 99.4` |
| `Qwen3-0.6B-Q6_K` | `maef_cr_002` | `78 / 469.0 (469.0)` | `9.01` | `3/3` | `259.84` | `231.36` | `263.24` | `262.34` | `181.03` | `0.5 / 99.5` |
| `Qwen3-0.6B-Q6_K` | `maef_cr_003` | `85 / 1024.0 (1024.0)` | `22.27` | `0/3` | `640.67` | `566.31` | `645.87` | `643.65` | `445.49` | `0.2 / 99.8` |
| `Qwen3-0.6B-Q6_K` | `maef_cr_005` | `107 / 877.0 (926.0)` | `18.69` | `3/3` | `538.45` | `475.67` | `581.38` | `540.18` | `372.02` | `0.2 / 99.8` |
| `Qwen3-0.6B-Q6_K` | `maef_cr_007` | `75 / 269.0 (263.0)` | `4.85` | `0/3` | `143.11` | `127.05` | `138.39` | `138.06` | `93.88` | `2.0 / 98.0` |
| `Qwen3-0.6B-Q6_K` | `maef_cr_009` | `67 / 689.0 (689.0)` | `13.90` | `open` | `399.54` | `352.75` | `402.02` | `399.68` | `277.35` | `0.3 / 99.7` |
| `llama3.2:3b` | `maef_cr_001` | `87 / 2.0 (2.0)` | `0.17` | `0/3` | `4.03` | `3.29` *(2/3)* | `8.48` | `3.92` | `2.89` | `59.8 / 40.2` |
| `llama3.2:3b` | `maef_cr_002` | `86 / 56.0 (56.0)` | `3.31` | `3/3` | `97.08` | `86.14` | `99.09` | `96.28` | `65.16` | `2.3 / 97.7` |
| `llama3.2:3b` | `maef_cr_003` | `100 / 225.0 (225.0)` | `14.37` | `3/3` | `412.06` | `363.67` | `413.78` | `418.55` | `291.71` | `0.5 / 99.5` |
| `llama3.2:3b` | `maef_cr_005` | `118 / 434.0 (630.7)` | `29.07` | `0/3` | `826.71` | `728.05` | `1247.47` *(r1 1024 tok)* | `834.45` | `584.46` | `0.3 / 99.7` |
| `llama3.2:3b` | `maef_cr_007` | `88 / 129.3 (129.0)` | `8.15` | `0/3` | `237.55` | `210.37` | `235.38` | `230.53` | `158.84` | `3.7 / 96.3` |
| `llama3.2:3b` | `maef_cr_009` | `82 / 532.0 (532.0)` | `36.02` | `open` | `1021.70` | `898.75` | `1027.93` | `1019.29` | `712.36` | `0.2 / 99.8` |

---

## A.5 Audit Quality Gate (`baseline-v2` vs `v1`), Diagnostica SweetSpot e Registro Anomalie Cloud

### Tabella A.5 — Le `7` Prove Locali CasualWatt Non-`VALID` su `54` e Confronto `v2` vs `v1`

| Modello | Prompt (Rep.) | Verdetto CW | Lat. (s) | $E_{\text{gross}}$ (J) | $P_{\text{pre}}$ (W) | $P_{\text{post}}$ (W) | CV (%) | Deriva (%) | Accettato da `v1`? | Bias $v2-v1$ (J) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `functiongemma:270m` | `maef_cr_001` (r1) | `UNAVAILABLE` | `0.32` | `8.01` | `7.14` | `4.02` | `49.0` | **`55.9`** | **Sì (sfuggito)** | `+0.50` |
| `functiongemma:270m` | `maef_cr_001` (r3) | `QUALIFIED` | `0.31` | `7.86` | `3.04` | `3.06` | `34.8` | `0.7` | Sì | `-0.00` |
| `functiongemma:270m` | `maef_cr_002` (r3) | `QUALIFIED` | `0.81` | `22.61` | `3.02` | `3.06` | `44.7` | `1.3` | Sì | `-0.02` |
| `functiongemma:270m` | `maef_cr_005` (r3) | `UNAVAILABLE` | `0.41` | `11.35` | `5.55` | `4.01` | `54.5` | `32.2` | No | `+0.31` |
| `functiongemma:270m` | `maef_cr_007` (r1) | `QUALIFIED` | `0.50` | `13.94` | `4.78` | `7.10` | `19.0` | `39.1` | Sì | `-0.58` |
| `Qwen3-0.6B-Q6_K` | `maef_cr_001` (r1) | `UNAVAILABLE` | `18.70` | `526.41` | `3.02` | `5.56` | `15.5` | **`59.4`** | **Sì (sfuggito)** | **`-23.80`** |
| `llama3.2:3b` | `maef_cr_001` (r1) | `UNAVAILABLE` | `0.18` | `4.43` | `6.97` | `3.31` | `7.2` | **`71.2`** | **Sì (sfuggito)** | `+0.33` |

### Tabella A.5b — Prospetto Dual-ECPC (Strict `100%` + Available-Subset `>= 80%`) e Metrica Diagnostica Separata $\bar{E}_{\text{correct}}$ (`15` Run Verificabili)

| Modello | Corrette (Tot. / Net) | Copertura Netta | Stato Dual-ECPC | $\text{ECPC}_{\text{gross}}$ (J) | $\text{ECPC}_{\text{net,strict}}$ (J) | $\text{ECPC}_{\text{net,avail}}$ (J) | $\bar{E}_{\text{corr,gross}}$ (J) | $\bar{E}_{\text{corr,net}}$ (J) | Interpretazione Ranking |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `functiongemma:270m` | `0/15` (`0/13`) | `86.7%` | `NO_CORRECT_RESPONSES` | `null` | `null` | `null` | `null` | `null` | `0%` accuratezza ($\text{ECPC}=+\infty$) |
| `Qwen3-0.6B-Q6_K` | `9/15` (`8/14`) | `93.3%` | `QUALIFIED_PARTIAL` | **`665.64`** | `null` | **`605.17`** | `404.38` | `345.16` | **1° su vero ECPC** (`60.0%` acc.) |
| `llama3.2:3b` | `6/15` (`6/14`) | `93.3%` | `QUALIFIED_PARTIAL` | `788.71` | `null` | `695.21` | **`254.57`** | **`224.90`** | 2° su ECPC (inversione su $\bar{E}_{\text{corr}}$) |

*(Nota: `llama3.2:3b` mostra $\bar{E}_{\text{corr,net}}$ inferiore del `35%` solo perché supera i due task più brevi `maef_cr_002` e `maef_cr_003` ignorando i Joule sprecati sui task lunghi falliti `maef_cr_005` (`728,05 J` netti) e `maef_cr_007` (`210,37 J` netti). $\bar{E}_{\text{correct}}$ è quindi esposta sempre separatamente e non sostituisce mai l'ECPC.)*

### Tabella A.6 — Diagnostica Completa dei Fit SweetSpot Eq. (5)–(6) (`11` Gruppi, `ridge_lambda = 0.0`)

| Gruppo (`dominio:modello`) | $N_{\text{punti}}$ | $N_{\text{oss}}$ | In-sample MAPE (%) | LOOCV MAPE (%) | LOOCV Med. (%) | Fold LOOCV | $n_{\text{out}}^*$ Eq. (6) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `cloud_tier2:deepseek-chat` | `15` | `18` | `0.0015` | **`0.0080`** | `0.0018` | `15` | `2099.6` |
| `cloud_tier2:llama-3.1-8b-instruct` | `9` | `18` | `0.00003` | **`0.00017`** | `0.00011` | `9` | `554.2` |
| `local_cw_gross:Qwen3-0.6B-Q6_K` | `8` | `18` | `0.839` | **`7.409`** | `4.258` | `8` | `n/a` |
| `local_cw_net:Qwen3-0.6B-Q6_K` | `7` | `17` | `0.604` | `31.989` | `6.011` | `7` | `n/a` |
| `local_cw_gross:llama3.2:3b` | `7` | `18` | `1.320` | `17574.1` *(dipolo 1 tok)* | `823.7` | `7` | `n/a` |
| `local_cw_net:llama3.2:3b` | `7` | `17` | `1.341` | `18190.0` *(dipolo 1 tok)* | `820.7` | `7` | `n/a` |
| `local_cw_net:functiongemma:270m` | `6` | `16` | `<1e-11` | `n/a` *(6=6 param)* | `n/a` | `0` | `70.3` |
| `local_cw_gross:functiongemma:270m` | `6` | `18` | `<1e-11` | `n/a` *(6=6 param)* | `n/a` | `0` | `114.5` |
| `local_cc_0_5s:functiongemma:270m` | `6` | `18` | `<1e-11` | `n/a` *(6=6 param)* | `n/a` | `0` | `44.9` |
| `local_cc_0_5s:Qwen3-0.6B-Q6_K` | `6` | `18` | `<1e-10` | `n/a` *(6=6 param)* | `n/a` | `0` | `429.2` |
| `local_cc_0_5s:llama3.2:3b` | `6` | `18` | `<1e-6` | `n/a` *(6=6 param)* | `n/a` | `0` | `31.0` |

### Tabella A.7 — Registro Errori Transitori di Rete (`5/72`) e Spike *Client-Wait* da Retry HTTP (Cloud)

| Target Cloud | Prompt (Rep.) | Categoria Evento | Lat. HTTP (s) | Client CW\textsubscript{gross} / CW\textsubscript{net} (J) | Client CC\textsubscript{cpu} / CC\textsubscript{ram} (J) | Diagnosi Tecnica |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `gemini-3.5-flash-lite` | `maef_cr_003` (r2, r3) | Errore rete (`2` run) | — | — | — | `TimeoutError` / errore transitorio DNS |
| `gemini-3.5-flash-lite` | `maef_cr_009` (r1) | Errore rete (`1` run) | — | — | — | `TimeoutError` / errore transitorio DNS |
| `openai/gpt-4o-mini` | `maef_cr_009` (r1, r3) | Errore rete (`2` run) | — | — | — | `getaddrinfo failed` / errore transitorio |
| `deepseek/deepseek-chat` | `maef_cr_001` (r2) | Spike retry CC | `14.29` | — | `505.4 / 3091.1` | Retry HTTP automatico nel wrapper client |
| `deepseek/deepseek-chat` | `maef_cr_003` (r2) | Spike retry CC | `12.89` | — | `909.5 / 5600.4` | Retry HTTP automatico nel wrapper client |
| `deepseek/deepseek-chat` | `maef_cr_002` (r1) | Spike retry CW | `6.14` | `474.0 / 18.7` | — | Attesa backoff prolungata; netto minimo |
| `deepseek/deepseek-chat` | `maef_cr_003` (r1) | Spike retry CW | `9.61` | `459.7 / 2.3` | — | Attesa backoff prolungata; netto minimo |
| `deepseek/deepseek-chat` | `maef_cr_005` (r1) | Spike retry CW | `6.20` | `910.3 / 24.0` | — | Attesa backoff prolungata; netto minimo |
| `llama-3.1-8b-instruct` | `maef_cr_007` (r2) | Spike retry CC | `9.42` | — | `424.9 / 2624.4` | Retry HTTP automatico nel wrapper client |
| `openai/gpt-4o-mini` | `maef_cr_003` (r3) | Spike retry CW | `10.06` | `418.8 / -5.5` | — | Attesa backoff prolungata; netto $\approx 0$ |
