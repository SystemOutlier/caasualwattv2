# Presentazione del Lavoro di Tesi — CasualWatt & NCAS

**Titolo operativo:** *CasualWatt e NCAS: Metrologia Energetica Rigorosa per LLM e Valutazione Neuro-Simbolica di Small Language Models Locali*  
**Materiale consegnato:** Elaborato di tesi (PDF) + archivio sorgente e risultati `CasualWatt_Consegna_Progetto.zip`

---

## 1. Problema e Obiettivo della Ricerca
La valutazione energetica dei Large Language Models (LLM) soffre spesso di stime opache (assenza di baseline pre/post, mescolanza di misure fisiche locali e stime cloud, troncamento a zero di valori rumorosi) e trascura il costo energetico reale per ottenere risposte corrette (**ECPC**, *Energy Cost per Correct Answer*). Parallelamente, l'uso di LLM cloud di frontiera per compiti strutturati e inferenza causale comporta consumi elevati e latenze imprevedibili.

Questo lavoro persegue due obiettivi complementari:
1. **Costruire una piattaforma metrologica trasparente (`CasualWatt`)** capace di misurare consumi hardware CPU/GPU (`Windows EMI`, `Linux RAPL`, `NVIDIA NVML`) e stimare l'impronta cloud (`EcoLogits` / `Roofline`) con isolamento rigoroso dei domini fisici, protocollo `baseline-v2` pre+post, qualità *fail-closed* e decomposizione energetica in 5 fasi.
2. **Verificare sperimentalmente (`NCAS` — *Neuro-Symbolic Causal Assessment Suite*)** se uno **Small Language Model locale (SLM 4B)** dotato di decodifica grammaticale vincolata e verifica simbolica pre-solver (**Strategia `B5`**) possa eguagliare le prestazioni di un LLM di frontiera risparmiando ordini di grandezza di energia.

---

## 2. Architettura Realizzata
* **Core Metrologico Python (`casualwatt_core`):** sensori hardware, sensore HTTP locale (`Sensor Bridge` porta `8765`), controllo quiescenza di sistema, gestione *Dual-ECPC* e suite `MAEF v1.0.1` (`106/106` test automatici superati).
* **Web Workbench Full-Stack (`server.ts` + React):** banco di test live, comparatore multi-modello/Pareto, runner batch, gestione automatica di `Ollama` e `llama-server`, laboratorio interattivo **NCAS** e visualizzatore di report JSON/CSV.
* **Suite Neuro-Simbolica Isolata (`mudilab_sut`):** oracolo causale certificato a 4 motori (`mudilab-oracle/2.3.0`) per reti bayesiane discrete (*Insurance*, *Asia*, *Sachs* + gemelle perturbate `Dirichlet(1)`), esteso a **SCM continui non lineari** e **vincoli logico-aritmetici SMT** (`42/42` test automatici superati).

---

## 3. Risultati Sperimentali Principali
* **Campagna Metrologica Multi-Ambiente (`CasualWatt`, `1.252` esecuzioni):** validazione su Windows 11 CPU (EMI), Linux Live CPU (RAPL), Google Colab Tesla T4 (NVML) e Cloud API, più studio comparativo multi-strumento (`342` record contro *EnergiBridge*, *CodeCarbon* ed *EcoLogits*). Il protocollo `baseline-v2` intercetta derive che sfuggono ai metodi single-baseline (es. bias fino a `−23,8 J` su singolo run).
* **Campagna Confermativa `NCAS held-out` (`128/128 [ALIGNED_CERTIFIED]`, `Qwen3.5:4B` `Q4_K_M`, Windows 11 EMI):**
  * Senza strumenti (`C0`), sia gli SLM locali sia i modelli cloud falliscono quasi sistematicamente (`0%–4,2%`).
  * Con la pipeline **`B5`**, `Qwen3.5:4B` raggiunge **`32/32` (`100,0%`)** su `Ollama` (`547,8 J/query`) e **`31/32` (`96,9%`)** su `llama-server`, dove la grammatica compilata **`llguidance` (Lark)** riduce energia lorda (**`480,0 J`**, **`−15,6%`**, $p = 1{,}38 \times 10^{-5}$) e latenza (`−15,1%`) rispetto a `GBNF` nativo (`568,8 J`), con `93,8%` di misure `VALID`.
  * Rispetto al riferimento cloud isolato `Nemotron 120B` (`32/32`, stima `3.158,8 J/query`, `8.983,3 J` sui controfattuali), lo SLM locale abbatte il consumo di **`5,8×–6,6×`** complessivamente e **`16,1×`** sui controfattuali; l'allineamento KV-cache riduce ulteriormente il consumo del `41,4%` (fino a `261,5 J/query` in `B6`).
* **Generalizzazione Cross-Dominio (`144` nuovi run hardware su `llama-server`, `135/144 VALID`, `0 UNAVAILABLE`):**
  * **SCM Continui Non Lineari (`24` task):** `B5` ottiene **`24/24` (`100,0%`)** a `407,3 J`, tagliando l'energia del **`−76,5%`** e l'ECPC di **`51,0×`** rispetto a `C0` (`2/24`, $p < 10^{-6}$).
  * **Vincoli SMT (`24` task):** `B5` ottiene **`23/24` (`95,8%`)** contro il collasso di `B3` (`0/24`, $p < 10^{-6}$) e `11/24` di `C0`, totalizzando **`47/48` (`97,9%`)** aggregato e **`24/24` (`100%`)** sulle varianti anti-memorizzazione.

---

## 4. Contenuto dell'Archivio Consegnato (`CasualWatt_Consegna_Progetto.zip`)
L'archivio contiene esclusivamente codice sorgente riproducibile, istruzioni operative (`ISTRUZIONI_CONSEGNA.md`, `README.md`), test automatici (`106` `casualwatt_core` + `42` `mudilab_sut`) e i dataset JSON originali delle campagne sperimentali (`test_results/`), privi di bozze, file temporanei o credenziali.
