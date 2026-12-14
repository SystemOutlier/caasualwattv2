# CasualWatt — Audit Completo del Repository e Piano Esecutivo di Consolidamento (Fasi 0–6)

## 1. Stato del Repository e Provenienza Ambiente

- **Stato Git**: La directory di lavoro (`/app/applet`) **non contiene una directory `.git`** (`git status` / `git rev-parse` restituiscono `fatal: not a git repository`). Pertanto branch attivo e commit `HEAD` non sono ricavabili dall'ambiente containerizzato; le modifiche di consolidamento sono tracciate per fase logica e verificate tramite suite di test deterministici.
- **File `AGENTS.md`**: **Assente** nel repository. Le istruzioni operative e i contratti verificabili derivano da:
  - `.github/workflows/ci.yml` (`python-core`, `web-ui-and-server`, `windows-emi`)
  - `casualwatt_core/pyproject.toml` (`casualwatt==2.0.0`, `dependencies = []` per il core)
  - `docs/Metodologie_Metriche_Energetiche_V3_2.md` e `docs/Metodologia_Reimplementazione_Indipendente.md`
  - `CONTRIBUTING_CLA.md`
- **Dipendenze runtime rilevate**: `Python 3.11.2`, `ecologits` **non installato** nell'ambiente (`importlib.util.find_spec('ecologits') is None`), `Node.js`, `npm`, `bun`, `tsx`.
- **Test Baseline verificati prima del consolidamento**:
  - `PYTHONPATH=casualwatt_core/src python3 -m unittest discover -s casualwatt_core/tests -v`: **46/46 OK** (inclusi 15 test in `test_independent_methods.py` e 31 test nei 7 file storici).
  - `bun scripts/test_evaluation_methods.ts`: **12 gruppi OK**.
  - `bun scripts/test_server_and_contracts.ts`: **Contratti Python↔TS e integrazione Express OK**.

---

## 2. Verifica Moduli Esistenti vs Documentati e Audit dei 46 Test

### 2.1 Implementazioni Energetiche Individuate
- **Python (`casualwatt_core/src/casualwatt/`)**:
  - Misura fisica / contatori locali: `providers/windows_emi.py` (IOCTL V2, pWh, PKG vs DRAM vs PP0/PP1 isolati), `providers/linux_rapl.py` (`package-*` only, gestione wraparound), `providers/gpu.py` (`NvmlWindowedEnergySource` mJ / <1s power integral, `AmdSmiEnergySource` uJ, `AmdgpuHwmonEnergySource` uW), `providers/gpu_secondary.py` (`NvidiaDcgmEnergySource`, `WindowsAdlEnergySource`, `AmdgpuHwmonBackend`), `providers/windows_pawnio.py` (fallback dichiarato EMI), `providers/factory.py`.
  - Protocollo baseline e qualità (congelato): `protocol/baseline.py` (`baseline-v2` 3x3s+ pre/post, `baseline-legacy-v1` / `p1.3`, semi-range `P4.12`), `protocol/gating.py` (`VALID`/`QUALIFIED`/`INCONCLUSIVE`/`INVALID`/`UNAVAILABLE` -> 3 badge UI, propagazione duale `GUM k=1` + bound conservativo), `protocol/diagnostics.py`, `protocol/quiescence.py`.
  - Attribuzione: `attribution/process_tree.py`, `attribution/allocator.py` (`EnergyKind.ATTRIBUTED`, `workload_cpu_s / system_busy_cpu_s` con warning esplicito su domini GPU).
  - Estimatori esistenti: `estimators/ecologits.py` (difettoso: `request_latency=1.0`, collassa `RangeValue`), `estimators/analytical.py` (`AnalyticalCloudEstimator`), `estimators/network.py` (catalogo completo: `disabled` default, `carbon_trust_2021_fixed/mobile`, `swdm_v4_2024_global_network`, `mytton_2024_power_model`, `aslan_2018_fixed_2015`, `baliga_2011_public_cloud`), `estimators/derivation.py`, `estimators/carbon.py`.
  - Nuovi moduli clean-room (NON ancora collegati a CLI/Bridge/Express): `estimators/provenance.py`, `estimators/sweetspot.py`, `estimators/ml_energy.py`, `estimators/tokenpowerbench.py`.
  - Valutazione & validazione: `evaluation/pareto.py`, `evaluation/metrology_validation.py`, `evaluation/uncertainty.py`, `evaluation/paired_statistics.py`, `evaluation/records.py`, `storage/export.py`.
- **Express (`server.ts`)**:
  - `callCloudUpstream()` supporta 8 provider testuali (`gemini`, `openai`, `azure_openai`, `anthropic`, `mistral`, `cohere`, `huggingface`, `litellm`) solo in **modalità non-streaming**, con latenza totale unica e attribuzione byte eterogenea (bare UTF-8 su Gemini vs JSON body decompresso altrove).
  - Esporta CSV canonico UI in `jsonToCanonicalCsv()` con tail di rete bloccata a 6 colonne.
  - Nessun endpoint collega `server.ts` al motore Python cloud.
- **Frontend & Servizi TypeScript (`src/`)**:
  - `src/utils/energyCalculator.ts`: contiene formule euristiche arbitrarie `ecologits-c5-analytical` (`0.085 * activeParamsB + 0.12`, `±25%`), `ecologits-video-impacts-c5` (`durationSeconds * 42_000 * ...`, `±35%`), fallback `2%/12%/10%` etichettati `heuristic_assumed_percent`, e `computeParetoFrontier()` senza controlli di omogeneità.
  - `src/services/ollamaService.ts`: split artificiale `0.2 / 0.8` della latenza cloud (`promptDurationMs`, `evalDurationMs`), passa `evalDurationSec = latencyMs/1000` sia a TPS sia a `mytton_2024_power_model`, applica `heuristic_assumed_percent` e genera stime cloud anche su run locali (`calculateBenchmarkMetrics`).
  - `src/data/models.ts`: assegna parametri stimati arbitrari ai modelli proprietari (`~24B`, `~32B`, `~35B`).
  - `src/components/BatchSuite.tsx`: stima energia giudice fittizia (`12.4 + idleWatts * 0.25`).
  - `src/components/ModelComparator.tsx`: frontiera di Pareto non partizionata per dominio/target/metodo; stima statica `joulesPerToken * 250`.

### 2.2 Audit Critico dei 46 Test Esistenti
- I **15 test in `test_independent_methods.py`** verificano equazioni FLOPs/memory-ops, integrale trapezoidale, fitting WLS di SweetSpot, equazioni batch diffusion & steady-state ML.ENERGY, equazione spaziale TokenPowerBench (Livello 3 vs Livello 1) e interpolazione di fase.
- I **31 test nei 7 file storici** verificano invarianti reali su EMI/RAPL/NVML/AMD-SMI/PawnIO, gating P4.12, propagazione GUM duale, profili di rete e parità CSV 3-way.
- **Lacune reali dei 46 test scoperte dall'audit**:
  1. `test_workloads_evaluation.py:106` testa `EcoloCloudEstimator` **solo con un lambda mock**, quindi **non testa `_default_backend()`**, non rileva `request_latency=1.0`, non verifica la conservazione di `RangeValue(min, max)` né la separazione IT vs PUE.
  2. `test_workloads_evaluation.py:240-248` non verifica il comportamento di `pareto_frontier` su `execution_target` misti o la costruzione di frontiere separate per domini non confrontabili.
  3. `scripts/test_evaluation_methods.ts` Gruppo 7 usa candidati omogenei (`host_rapl`) e **non fallisce** se si mescolano `cloud_server`, `host_emi` e `simulated_physics`.
  4. Non esistono test di integrazione tra `provenance.py`/`sweetspot.py`/`ml_energy.py`/`tokenpowerbench.py` e l'orchestratore cloud o il server Express.
  5. `metrology_validation.py` copre solo MAE%, bias e RMSE base, senza PICP, MPIW, sMAPE, MedAPE né separazione calibrazione vs generalizzazione out-of-sample.

---

## 3. Matrice di Audit Requisiti di Consolidamento

| Requisito | File e Funzione Interessati | Stato Attuale | Problema | Modifica Necessaria | Test Richiesto | Priorità |
|---|---|---|---|---|---|---|
| Git / AGENTS audit | Workspace root, `docs/` | No `.git`, no `AGENTS.md` | Metadati Git non presenti nel container | Documentare assenza `.git`/`AGENTS.md` senza inventare commit | N/A (documentale) | P0 |
| EcoLogits correttezza | `casualwatt_core/src/casualwatt/estimators/ecologits.py` (`EcoloCloudEstimator`) | `request_latency=1.0` hardcoded; media secca di `RangeValue`; no IT/PUE | Distorce `generation_latency` vs `min(request_latency, gpu_latency)`; distrugge intervalli `[min, max]`; non separa IT e PUE | Rimosso `request_latency=1.0`; usare `duration_s` effettivo o gestirlo esplicitamente; preservare `RangeValue`; separare IT vs PUE; vietare proxy silenziosi | Unit test con mock `ecologits` (`RangeValue`, latenza reale vs None, IT/PUE, errore/assenza pacchetto) | P0 |
| Pareto omogeneità PY/TS/UI | `evaluation/pareto.py`, `energyCalculator.ts` (`computeParetoFrontier`), `ModelComparator.tsx` | Python controlla dataset/scorer/method/domain (manca `execution_target`); TS/UI non filtrano nulla | Confronta sulla stessa frontiera `host_emi`, `cloud_server`, `simulated_physics`, stime statiche | Aggiungere `execution_target` + partizionamento frontiere distinte per dominio/metodo/target in PY, TS e UI | Test PY+TS rifiuto/partizionamento domini eterogenei e correttezza per partizione | P0 |
| Rimozione euristiche arbitrarie | `energyCalculator.ts`, `ollamaService.ts`, `models.ts`, `BatchSuite.tsx`, `LiveTestBench.tsx` | Formule `0.085*B+0.12`, `42_000`, `±25%`, `±35%`, `12.4 + idle*0.25`, parametri proprietari inventati | Producono numeri privi di fondamento fisico presentati come energia server/giudice | Disabilitare euristiche attive sostituendo con motore Python o `UNAVAILABLE`; preservare lettura report storici precedenti | Test retrocompatibilità report storici + assenza euristiche attive nei nuovi run | P0 |
| Integrazione nuovi moduli + Provenance | `provenance.py`, `sweetspot.py`, `ml_energy.py`, `tokenpowerbench.py`, `estimators/__init__.py` | Implementati e testati isolatamente | Non integrati nel flusso cloud/Express/CLI | Integrare via `cloud_orchestrator.py` e `provenance.py` esteso (includendo Roofline) | Test integrazione end-to-end orchestratore | P0 |
| Motore Cloud Unificato + Roofline Phase/MoE | Nuovi: `cloud_registry.py`, `roofline_analytical.py`, `cloud_orchestrator.py`; `cli.py`, `server.ts` | Assenti; logica cloud duplicata in TS (`energyCalculator.ts`) | Nessun registry hardware verificato, nessun Roofline phase/MoE-aware, nessun Tier 1–5, TS ricalcola da solo | Implementare `cloud_registry.py`, `roofline_analytical.py`, `cloud_orchestrator.py` (Tier 1..5 fail-closed), esporre via `cli.py` + `POST /api/cloud/estimate` in `server.ts` | Test Tier 1..5, MoE vs Dense, KV-cache dinamico, hardware mancante -> None, parity Express↔Python | P0 |
| Cloud SSE Streaming & tempi | `server.ts` (`callCloudUpstream`, `/api/cloud/generate`), `ollamaService.ts` | Non-streaming; `0.2 / 0.8` split fittizio in `ollamaService.ts`; `latencyMs` usato come inferenza pura | Impossibile misurare `ttft_e2e_s` e `decode_tps_stream`; split temporale arbitrario | Implementare SSE streaming multi-provider in `server.ts`, misurare `ttft_e2e_s` e `decode_tps_stream`, rimuovere `0.2/0.8`, preservare `load/prompt_eval/eval_duration` Ollama | Test SSE parser mock per provider + fallback non-streaming + assenza `0.2/0.8` | P1 |
| Modulo di rete & attribuzione byte HTTP | `server.ts`, `network.py`, `energyCalculator.ts`, `storage/export.py` | Tail CSV di rete allineata 3-way, ma byte Gemini = UTF-8 bare prompt/text vs altri = JSON body decompresso | Attribuzione byte inconsistente tra provider; `duration_s` rete confuso con inferenza totale | Preservare tail 6 colonne di rete & `disabled`; uniformare telemetria byte (`uncompressed_http_payload_bytes`, `compressed_wire_bytes`, `header_bytes`, `sse_framing`, `network_transfer_duration_s`) | Test 3-way CSV di rete invariato + test byte accounting uniforme e transfer duration separata | P1 |
| Validazione statistica e script validazione | `evaluation/metrology_validation.py`, nuovo `scripts/validate_cloud_models.py` | Solo MRE%, max RE%, bias, RMSE | Mancano sMAPE, MedAPE, PICP, MPIW, split calibrazione vs out-of-sample (CV/hold-out stratificato) | Estendere `metrology_validation.py` con tutte le metriche e protocollo out-of-sample; creare `validate_cloud_models.py` | Test metriche statistiche, anti-leakage CV, PICP/MPIW, riproducibilità script | P1 |
| Protocollo locale RAPL/NVML/EMI & attribuzione | `providers/*`, `protocol/baseline.py`, `protocol/gating.py`, `attribution/allocator.py` | Già rigoroso e testato; `baseline.py`/`gating.py` congelati | Verificare assenza regressioni, conservare isolamento domini e stato `ATTRIBUTED` | Nessuna modifica alle soglie congelate; verifica integrità con test Windows/Linux | Riesecuzione `test_providers_contracts.py`, `test_domain_and_gating.py`, `test_baseline_protocol.py` | P1 |
| Aggiornamento UI, compatibilità storica e test finali | `LiveTestBench.tsx`, `ResultsViewer.tsx`, `ModelComparator.tsx`, `BatchSuite.tsx`, `docs/` | Mostra `heuristic_assumed_percent`, manca Tier/provenance/IT vs PUE/TTFT E2E/frontiere separate | L'utente vede stime opache e confronta domini incompatibili | Aggiornare UI e report HTML/CSV; garantire lettura file storici; aggiornare doc tecnica e suite test completa | Suite Python + `test_evaluation_methods.ts` + `test_server_and_contracts.ts` + `compile_applet` + `lint_applet` | P2 |

---

## 4. Piano delle Modifiche (Fasi 0–6)

- **Fase 0 — Audit completo e piano (Completata)**: Ispezione read-only dell'intero repository, inventario lacune dei 46 test, redazione matrice e piano.
- **Fase 1 (P0) — EcoLogits, Pareto e rimozione euristiche**:
  - Obiettivi: correggere `ecologits.py`, allineare Pareto PY/TS/UI con omogeneità rigorosa e partizioni distinte, rimuovere formule fittizie attive (`0.085*B+0.12`, `42_000`, `±25%`, `12.4 + idle*0.25`) mantenendo lettura storica precedente.
  - Rischi: rottura test TS/contratti esistenti se cambia la firma di `computeParetoFrontier` o `estimateCloudServerModelledEnergy` -> preservare compatibilità tipi e campi opzionali.
- **Fase 2 (P0) — Motore Cloud Unificato Python + Roofline + Bridge Express**:
  - Obiettivi: creare `cloud_registry.py`, `roofline_analytical.py` (phase-aware, MoE-aware, KV-cache dinamico, `provenance.py`), `cloud_orchestrator.py` (Tier 1..5 fail-closed), aggiungere subcomando `cloud-estimate` in `cli.py` e endpoint `POST /api/cloud/estimate` in `server.ts`.
  - Rischi: parametri hardware non verificati -> ammettere solo specifiche con provenienza esplicita e restituire `None` + campi mancanti se assenti; zero dipendenze runtime aggiuntive in `casualwatt_core`.
- **Fase 3 (P1) — Cloud SSE Streaming & tempi**:
  - Obiettivi: streaming SSE in `server.ts` per tutti gli 8 provider text, registrazione `ttft_e2e_s`, `decode_tps_stream`, `total_latency_s`, `queue_time_s` opzionale, fallback non-streaming esplicito (`None`), rimozione split `0.2 / 0.8` in `ollamaService.ts`, separazione costi API e CO2.
  - Rischi: buffer/chunking provider diversi -> test unitari su parser SSE di ciascun formato (OpenAI/Azure/Mistral/HF/LiteLLM, Anthropic, Cohere, Gemini).
- **Fase 4 (P1) — Modulo di rete e attribuzione byte HTTP**:
  - Obiettivi: preservare invariate `NETWORK_CSV_TAIL_COLUMNS` e default `disabled`, separare `network_transfer_duration_s` da durata inferenza, distinguere `uncompressed_http_payload_bytes`, `compressed_wire_bytes`, `header_bytes`, `sse_framing_bytes` e campi non osservabili.
  - Rischi: rottura parità 3-way CSV di rete -> verificare sempre `scripts/test_server_and_contracts.ts`.
- **Fase 5 (P1) — Validazione statistica & sperimentale**:
  - Obiettivi: estendere `metrology_validation.py` (MAE, RMSE, sMAPE, MedAPE, bias, PICP, MPIW, split in-sample vs out-of-sample/CV stratificata) e creare `casualwatt_core/scripts/validate_cloud_models.py` (includendo l'osservazione preliminare Windows 11 EMI ~799.63 J / 960 tok come dato osservazionale locale non generalizzabile).
- **Fase 6 (P2) — Frontend, compatibilità retroattiva, docs e verifica finale (Completata)**:
  - Obiettivi: aggiornati `LiveTestBench.tsx`, `ResultsViewer.tsx`, `ModelComparator.tsx`, `BatchSuite.tsx`, `energyCalculator.ts`, documentazione finale e suite test completa + build/lint.

---

## 5. Stato Finale dell'Implementazione

Tutte le fasi P0–P2 del consolidamento risultano implementate e verificate nell'ambiente corrente:

1. **Correttezza EcoLogits & Pareto (`ecologits.py`, `pareto.py`, `energyCalculator.ts`, `ModelComparator.tsx`)**: rimosso `request_latency=1.0`, preservati integralmente `RangeValue` e separazione IT/PUE con fail-closed esplicito; imposta omogeneità sugli 8 campi (inclusi `execution_target`, `energy_method`, `energy_domain`) e partizionamento automatico delle frontiere non confrontabili; eliminate formule arbitrarie attive (`0.085*B+0.12`, `42_000`, `±25%`, `12.4 + idle*0.25`, split `0.2/0.8`).
2. **Motore Cloud Unificato Python (`cloud_registry.py`, `roofline_analytical.py`, `cloud_orchestrator.py`, `cli.py`)**: cascata esplicita **Tier 1–5** fail-closed (nessuna somma cross-tier), modello Roofline *phase-aware* e *MoE-aware* con KV-cache dinamico e provenance registrata, esposto via `casualwatt.cli cloud-estimate` e `POST /api/cloud/estimate` (e allegato automaticamente a `/api/cloud/generate` e `/api/cloud/generate-stream`).
3. **Cloud SSE Streaming & Attribuzione Byte HTTP (`server.ts`, `ollamaService.ts`, `types/index.ts`)**: introdotto `POST /api/cloud/generate-stream` per tutti gli 8 provider testuali (`gemini`, `anthropic`, `cohere`, `azure_openai`, `openai`, `mistral`, `huggingface`, `litellm`) con misura reale `ttftE2eMs`, `decodeDurationMs`, `decodeTpsStream`, `networkHeadersWaitMs`, `uncompressedHttpPayloadBytes`, `compressedWireBytes`, `headerBytes`, `sseFramingBytes` e `networkTransferDurationS`, preservando invariato il blocco CSV di rete a 6 colonne finali (`NETWORK_CSV_TAIL_COLUMNS`) e il default `disabled -> null`.
4. **Validazione Out-of-Sample & Copertura Intervalli (`evaluation/metrology_validation.py`, `scripts/validate_cloud_models.py`)**: aggiunte metriche MAE, RMSE, MAPE, sMAPE, MedAPE, signed bias, **PICP**, **MPIW** e validazione K-fold `cross_validate_k_fold` per separare errore di calibrazione in-sample e generalizzazione out-of-sample; eventuali osservazioni su singolo host (es. run esplorativo Windows 11 EMI ~799.63 J / 960 token) restano rigorosamente isolate come `PRELIMINARY_SINGLE_HOST_NON_GENERALIZABLE_OBSERVATION`.
5. **Estensione Successiva — Decomposizione Energetica per Fase del Ciclo di Vita (`measurement/phases.py`, `bridge/http_server.py`, `workloads/ollama.py`, `measurement/experiment.py`, `server.ts`, `PhaseBreakdownPanel.tsx`, `docs/Capitolo_Tesi_Misurazione_Energetica_Per_Fase.md`)**: implementata end-to-end la misurazione delle cinque fasi (`cold_load`, `warm_up`, `prefill`, `decode`, `teardown`) tramite checkpoint diretti su contatori cumulativi (`POST /session/{id}/mark` e `finish` abilitati anche nell'allowlist del proxy Express), conservazione telescopica verificata ($\le 10^{-6}\text{ J}$), energia incrementale firmata senza clamping, quality gating indipendente per fase ($\Delta t_{\min} = 1.0\text{ s}$ NVML/DCGM, $0.15\text{ s}$ RAPL/EMI/hwmon/ADL), unload deterministico `keep_alive=0` con finestra *power-tail* configurabile, simulatore di ammortamento $E_{\text{eff}}(N)$ ed esportazione estesa CSV/HTML. Suite Python verificata a **77/77 test OK** (inclusi i 7 nuovi test in `test_phase_measurement.py`), con `tsc --noEmit` e build Vite verdi; trattazione completa nel **Capitolo Z**.


