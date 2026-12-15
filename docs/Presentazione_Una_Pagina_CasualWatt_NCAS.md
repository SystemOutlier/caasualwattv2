# Presentazione del Lavoro di Tesi — CasualWatt & NCAS

**Titolo operativo:** *CasualWatt e NCAS: Metrologia Energetica Rigorosa per LLM e Valutazione Neuro-Simbolica di Small Language Models Locali*  
**Materiale consegnato:** Elaborato di tesi (PDF) + archivio sorgente e risultati `CasualWatt_Consegna_Progetto.zip`

---

## 1. Problema e Obiettivi della Ricerca
La valutazione energetica dei Large Language Models (LLM) soffre spesso di misure opache (assenza di baseline pre/post, mescolanza tra contatori hardware locali e stime cloud, troncamento a zero di valori rumorosi) e trascura il costo energetico effettivo per produrre risposte corrette (**ECPC**, *Energy Cost per Correct Answer*). Parallelamente, l'uso di LLM cloud di frontiera per compiti strutturati e inferenza causale comporta consumi elevati e latenze imprevedibili.

Questo lavoro persegue due obiettivi complementari:
1. **Costruire una piattaforma metrologica trasparente (`CasualWatt`)** capace di misurare consumi hardware CPU/GPU — **`Windows EMI`**, **`Linux RAPL`**, **`NVIDIA NVML/DCGM`** e **GPU AMD** (`AMD SMI / ROCm`, Linux `AMDGPU hwmon`, Windows `AMD ADL`) — e stimare l'impronta cloud (`EcoLogits` / `Roofline`) con isolamento rigoroso dei domini fisici, protocollo `baseline-v2` pre+post, Quality Gate *fail-closed* e decomposizione energetica in 5 fasi. *(Le campagne fisiche in tesi sono state eseguite su CPU Intel i9-13900HK via EMI/RAPL e GPU NVIDIA Tesla T4 via NVML; i driver GPU AMD sono implementati e verificati nei test di contratto software.)*
2. **Verificare sperimentalmente (`NCAS` — *Neuro-Symbolic Causal Assessment Suite*)** se uno **Small Language Model (SLM) locale**, selezionato tramite esplorazione multi-scala alla ricerca dello ***sweet spot*** tra accuratezza ed energia e potenziato da strategie neuro-simboliche dedicate, possa eguagliare le prestazioni di un LLM di frontiera risparmiando ordini di grandezza di energia.

---

## 2. Architettura, Ricerca dello Sweet Spot e Strategie Esplorate
* **Core Metrologico Python (`casualwatt_core`):** provider hardware CPU/GPU (Intel/AMD/NVIDIA), *Sensor Bridge* HTTP locale (`127.0.0.1:8765`), controllo quiescenza OS, schema *Dual-ECPC* e suite `MAEF v1.0.1` (`106/106` test automatici).
* **Web Workbench Full-Stack (`server.ts` + React):** banco di test live, comparatore multi-modello/Pareto, runner batch, gestione automatica di `Ollama` e `llama-server`, laboratorio interattivo **NCAS** e visualizzatore di report JSON/CSV.
* **Suite Neuro-Simbolica Isolata (`mudilab_sut`):** oracolo causale certificato a 4 motori (`mudilab-oracle/2.3.0`) per reti bayesiane discrete (*Insurance*, *Asia*, *Sachs* + gemelle perturbate `Dirichlet(1)`), esteso a **SCM continui non lineari** e **vincoli logico-aritmetici SMT** (`42/42` test automatici).
* **Ricerca dello *Sweet Spot* multi-modello:** sono stati testati numerosi modelli lungo l'intero spettro dimensionale — dagli **SLM locali** (`270M` $\to$ `14B`: `functiongemma:270m`, `Qwen3-0.6B`, `TinyLlama-1.1B`, `Qwen2.5-1.5B`, `Gemma2-2B`, `Llama3.2-3B`, `Nemotron-Nano-4B`, **`Qwen3.5:4B`**, `Llama3.1-8B`, `Qwen3-14B`) agli **LLM cloud** (`command-r7b`, `gpt-4o-mini`, `deepseek-chat`, `gemini-3.5-flash-lite`, `Lightning-30B`, `GLM`, `Kimi`, `command-a-111B`, **`Nemotron 3.5 Super 120B MoE`**) — individuando **`Qwen3.5:4B` (`Q4_K_M`)** come *sweet spot* ottimale per la frontiera accuratezza–energia.
* **Progressione delle strategie architetturali:** il progetto confronta sistematicamente diverse strategie — dal controllo senza strumenti (`C0`), alle pipeline *Track A* con *tool-calling* guidato dal modello (`A1`, `A2`), fino alle pipeline *Track B* ad orchestrazione deterministica (`B1`–`B4`, **`B5`** con decodifica vincolata `JSON Schema`/`GBNF`/`llguidance` + verificatore semantico a 8 invarianti e rollback, e **`B6`** con prefisso KV-cache allineato). Il disegno dettagliato e lo studio di ablazione di ciascuna strategia sono approfonditi nei capitoli di tesi e nella relazione tecnica dedicata (`Relazione_Completa_NCAS_Tesi` e `sezione_ricerca_strategie_neurosimboliche`).

---

## 3. Come è Stato Validato Sperimentalmente il Sistema (Rigore Metodologico)
Per garantire la solidità scientifica e la piena verificabilità di ogni misura e risultato, ciascuno dei tre pilastri del lavoro è stato validato indipendentemente:
1. **Validazione della Misurazione Energetica (`CasualWatt`):**
   * **Confronto diretto multi-strumento e cross-validazione su stesso silicio:** su Windows 11 quiescente (`Intel Core i9-13900HK`, `342` record), CasualWatt è stato validato fianco a fianco contro strumenti di riferimento in letteratura (**EnergiBridge v0.0.7**, **CodeCarbon 3.3.3**, **EcoLogits 0.12.0**), affiancato da cross-validazione sullo stesso silicio fra **Windows EMI** e **Linux RAPL** e su GPU **NVIDIA Tesla T4 (NVML)**.
   * **Invarianti metrologici *fail-closed* e trasparenza GUM:** protocollo `baseline-v2` pre+post con audit delle derive (intercetta bias fino a `−23,8 J` che sfuggono ai metodi single-baseline `v1`), conservazione telescopica sulle 5 fasi ($\Delta_{\text{tel}} = 0$), divieto assoluto di *clamping* a zero, isolamento rigido dei domini fisici, dichiarazione esplicita di assenza di taratura esterna ISO/IEC GUM (`qualified_for_gum = False`) e **106/106 test automatici** sui contratti software/sensori.
2. **Validazione del Metodo di Valutazione delle Risposte (`MAEF v1.0.1` & `Dual-ECPC`):**
   * **Suite *clean-room* anti-contaminazione (`MAEF v1.0.1`):** task inediti con verifica automatica deterministica su due livelli — **L1** (conformità strutturale JSON Schema / vincoli IFEval) e **L2** (correttezza numerica con tolleranza, esecuzione codice Python in sandbox su 5 casi di test unitari, distribuzioni bayesiane) — più un task aperto di controllo escluso dal denominatore ECPC.
   * **Schema `Dual-ECPC` (`strict 100%` + `available-subset >= 80%`):** separa sempre il vero ECPC dalla media sui soli casi corretti ($\bar{E}_{\text{correct}}$) per impedire inversioni di classifica dovute a bias di sopravvivenza, affiancando intervalli di confidenza **Wilson 95%** e frontiere di Pareto non dominate.
3. **Validazione della Pipeline Neuro-Simbolica (`NCAS`):**
   * **Oracolo certificato a 4 motori indipendenti (`mudilab-oracle/2.3.0`):** validazione incrociata tra *Variable Elimination* esatta (`Exact-VE`), enumerazione congiunta + Simplex LP (inclusi bound controfattuali PNS non binari Li & Pearl 2024), `pgmpy` e `pyAgrum`, con **42/42 test automatici** (`27` core BIF + `15` estensioni SCM/SMT).
   * **Anti-memorizzazione, integrità crittografica e statistica appaiata:** split rigoroso `dev` vs **`held-out` mai visto in sviluppo**, varianti gemelle perturbate (`Dirichlet(1)` su BIF, perturbazioni parametriche su SCM, isomorfismi su SMT), pinning **SHA-256** di codice e benchmark (**`128/128 [ALIGNED_CERTIFIED]`** verificabili via CLI) e test statistici appaiati non parametrici (**McNemar esatto** per l'accuratezza, **Wilcoxon signed-rank** per energia e latenza).

---

## 4. Risultati Sperimentali Principali (`1.524+` Run Certificati)
* **Campagna Metrologica Multi-Ambiente (`CasualWatt`, `1.252` esecuzioni):** benchmark su Windows 11 EMI, Linux Live RAPL, Google Colab T4 NVML, Cloud API e comparativa multi-strumento (`342` record), confermando l'efficacia di `baseline-v2`, del `Dual-ECPC` e della decomposizione a 5 fasi.
* **Campagna Confermativa `NCAS held-out` su Grafi Bayesiani Discreti (`128/128 [ALIGNED_CERTIFIED]`, `n=32`, `Qwen3.5:4B`, Windows 11 EMI):**
  * Senza strumenti (`C0`), sia gli SLM locali sia i modelli cloud falliscono quasi sistematicamente (`0%–4,2%`).
  * Con la pipeline **`B5`** su **`Ollama`**, `Qwen3.5:4B` raggiunge il **`100,0%` (`32/32`, IC 95% `[89,3%–100,0%]`)** sui grafi bayesiani discreti (`16/16` base + `16/16` perturbate) a `547,8 J/query`, superando `B3` (`28/32 = 87,5%`). Su **`llama-server`** (`llguidance` Lark e `GBNF` nativo) ottiene `31/32` (`96,9%`, singolo errore su `SACHS_CF04`), dove `llguidance` taglia l'energia lorda del **`−15,6%`** (`480,0 J` vs `568,8 J`, Wilcoxon $p = 1{,}38 \times 10^{-5}$) e la latenza del `−15,1%` con `93,8%` di misure `VALID`.
  * Rispetto al riferimento cloud isolato **`Nemotron 120B`** (`32/32`, stima Roofline `3.158,8 J/query`, `8.983,3 J` sui controfattuali), lo SLM locale consuma **`5,8×–6,6×` meno energia** complessivamente e **`16,1×` meno** sui controfattuali; l'allineamento KV-cache riduce ulteriormente il consumo del `41,4%` (fino a **`261,5 J/query`** in `B6` con `16/16 = 100%` su *Insurance*).
* **Generalizzazione Cross-Dominio (`144` nuovi run hardware su `llama-server`, `135/144 VALID`, `0 UNAVAILABLE`):**
  * **SCM Continui Non Lineari (`24` task):** `B5` raggiunge **`24/24` (`100,0%`)** a `407,3 J`, riducendo l'energia del **`−76,5%`** e l'ECPC di **`51,0×`** rispetto a `C0` (`2/24`, McNemar $p < 10^{-6}$).
  * **Vincoli Logico-Aritmetici SMT (`24` task):** `B5` ottiene **`23/24` (`95,8%`)** contro il collasso di `B3` (`0/24`, $p < 10^{-6}$) e `11/24` di `C0`, totalizzando **`47/48` (`97,9%`)** complessivo, **`31/32` (`96,9%`)** sullo split `held-out` SCM+SMT e **`24/24` (`100,0%`)** sulle varianti anti-memorizzazione.

---

## 5. Contenuto dell'Archivio Consegnato (`CasualWatt_Consegna_Progetto.zip`)
L'archivio contiene esclusivamente **codice sorgente riproducibile**, **istruzioni operative** (`ISTRUZIONI_CONSEGNA.md`, `README.md`), **148 test automatici** (`106` `casualwatt_core` + `42` `mudilab_sut`) e tutti i **dataset JSON originali** delle campagne sperimentali (`test_results/`), privi di bozze, file temporanei o credenziali.
