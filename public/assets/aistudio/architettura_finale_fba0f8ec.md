I nuovi documenti arricchiscono l'analisi con tre pilastri fondamentali, permettendo di passare dalle bozze architetturali alla definizione di un **progetto finale unificato, pronto per essere implementato (CasualWatt v1.0 / Architecture v0.3+)**.

Ecco la sintesi critica dei nuovi documenti e la definizione esatta del piano di sviluppo.

### 1. Sintesi Critica dei Nuovi Documenti

1. **`CasualWatt_Architecture_Blueprint_v0.3.md` (Il salto di qualità metodologico):**

   - **Superamento del protocollo rigido:** Abbandona la finestra statica o il solo `3 × 30 s` pre-test come dogma assoluto, introducendo un protocollo **session-matched, pre/post e bounded-adaptive** (Protocollo v2) che mantiene il vecchio metodo solo come profilo `baseline_legacy_v1` per riproducibilità.

   - **Netta distinzione degli estimandi:** Impone di non confondere mai *misura lorda di dominio*, *energia incrementale di sessione*, *energia allocata al processo* e *energia modellata (cloud/rete)*.

   - **Divieto di troncamento a zero (`max(0, ...)`):** I valori negativi di $E_{\text{inc}}$ non vanno azzerati silenziosamente, perché sono segnali diagnostici essenziali di deriva termica o mismatch della baseline (recepito in ADR-007).

   - **Separazione del Judge e del Warm-up:** Il caricamento del modello (*cold start*), il *warm-up* e l'eventuale valutazione tramite *LLM-as-a-Judge* (`judge_energy_j`) restano isolati dall'energia di inferenza del modello sotto test.

2. **`Methodological guidelines.md` (Ardito et al., 2019 — Ciclo G-H-D-A):**

   - Fornisce la spina dorsale accademica standardizzando ogni campagna sperimentale nel ciclo **Goal → How → Do → Analyse**.

   - Impone un **Experiment Protocol Record** versionato e la conservazione immutabile dei campioni grezzi (`RawSample`) accanto ai metadati, vietando di trasferire ciecamente frequenze di campionamento di strumenti esterni (es. 125 kHz) ai contatori software OS/GPU.

3. **`miglioramenti proposta.md` (Critica alle prime versioni e necessità di isolamento):**

   - Evidenzia i rischi delle misure singole (come il caso preliminare da 15,19 W vs 19,47 W), la necessità di distinguere *cold start* da *warm inference* (modello precaricato) e l'importanza di confrontare le letture software (RAPL/NVML/EMI) con un wattmetro esterno alla presa per evitare bias non rilevati.

   - *Nota di allineamento:* Suggerisce di forzare i governatori in *performance* disabilitando C-states e DVFS; su questo punto prevale la regola più raffinata del Blueprint v0.3 e della ricerca sulla quiescenza Windows: **non disabilitare i C-states** (`IDLEDISABLE 0`), mantenere il piano *Bilanciato* duplicato e distinguere tra modalità *Quiet Lab* (Turbo disabilitato `PERFBOOSTMODE 0` per ripetibilità) e *Real-world idle* (Turbo attivo per validità ecologica).

### 2. Il Progetto Finale da Implementare (CasualWatt v1.0)

Unendo l'architettura esagonale di `v0.3`, il ciclo scientifico `G-H-D-A`, le regole operative già presenti nel repository (`DECISIONI.md` / `AGENTS.md`: semi-range conservativi su $n=3$, nessun fallback silenzioso, EMI primario su Windows 11) e lo stack applicativo (`cwEnergyModular` + `MUDILab`), il progetto finale si consolida in questa struttura eseguibile.

#### A. Struttura dei Package (Migrazione Progressiva su `cwEnergyModular`)

Anziché creare cartelle vuote, riorganizziamo i moduli attivi attorno al **Core Esagonale** mantenendo la compatibilità con la GUI Tkinter e gli export CSV storici:

Plaintext

```
cwEnergyModular/
├── pyproject.toml                   # Dipendenze core + extras opzionali ([windows], [linux], [nvidia], [eval])
├── main.py                          # Entry-point GUI (Tkinter) / CLI
│
├── src/casualwatt/
│   ├── domain/                      # ZERO dipendenze OS/SDK/Ollama
│   │   ├── entities.py              # Study, Experiment, Run, MeasurementSession, BaselineSession
│   │   ├── estimands.py             # GrossEnergy, IncrementalEnergy, AllocatedEnergy, ModelledEnergy
│   │   ├── quality.py               # QualityStatus (VALID, QUALIFIED, INCONCLUSIVE, INVALID, UNAVAILABLE)
│   │   └── contracts.py             # Protocolli: EnergyProvider, WorkloadAdapter, BaselineProtocol, Scorer
│   │
│   ├── protocol/                    # Ciclo G-H-D-A e regole preregistrate
│   │   ├── baseline_v2.py           # Pre/Post bounded-adaptive (3..8 blocchi da 20-30s, semi-range n=3)
│   │   ├── baseline_legacy_v1.py    # Profilo storico (3x30s mediana pre-only) per riproducibilità
│   │   └── acceptance.py            # Regole Fail-Closed (SNR, deriva dP, copertura minima)
│   │
│   ├── measurement/                 # Motore di acquisizione in-process (20 Hz)
│   │   ├── engine.py                # Loop sincrono + EventMarkerBus (perf_counter_ns)
│   │   ├── topology.py              # Anti double-counting (blocca somma iGPU+Package e duplicati EMI/MSR)
│   │   └── math_ops.py              # Integrazione trapezoidale, counter wrap/reset, zero clamp
│   │
│   ├── providers/                   # Adattatori hardware con capability discovery
│   │   ├── windows_emi.py           # Primario Windows 11 via ctypes/SetupAPI (compatibile HVCI)
│   │   ├── windows_lhm.py           # Riserva M2 (declassata, opt-in)
│   │   ├── linux_powercap.py        # /sys/class/powercap + max_energy_range_uj
│   │   ├── nvidia_nvml.py           # Energia cumulativa (>=1s) + power sampling
│   │   └── external_meter.py        # Riferimento indipendente (Smart PDU / Wattmetro)
│   │
│   ├── attribution/                 # Separazione netta da misura fisica
│   │   ├── process_tree.py          # PID ricorsivo (daemon + ollama_runner)
│   │   ├── allocation.py            # CPU share e GPU util (marcati esplicitamente come ALLOCATED)
│   │   └── uncertainty.py           # Propagazione lineare u(E_inc) e semi-range conservativi
│   │
│   ├── workloads/                   # Adattatori di esecuzione
│   │   ├── ollama.py                # Distingue cold_load, warmup, prefill, decoding (OLLAMA_MAX_QUEUE=1)
│   │   ├── process.py               # Script Python / comandi generici
│   │   └── api_client.py            # Chiamate Cloud API
│   │
│   ├── evaluation/                  # Pipeline qualità indipendente
│   │   ├── mudilab_runner.py        # Integrazione pyAgrum (Insurance BIF / do-calculus)
│   │   ├── scoring.py               # is_correct (primaria) + Acc_comp, EPCL, ECE (secondarie)
│   │   └── judge_isolation.py       # Traccia judge_energy_j separatamente da end_to_end_energy_j
│   │
│   ├── estimators/                  # Perimetro remoto/rete (mai sommato a misure locali senza boundary)
│   │   ├── cloud_c5.py              # EcoLogits + modello analitico asimmetrico (alert MoE N_active)
│   │   └── network.py               # Traffico NIC psutil con coefficiente e fonte dichiarati
│   │
│   ├── safety_control/              # Isolamento reversibile (observe | guided | dedicated | controlled)
│   │   └── windows_quiescence.py    # Check CPU < 5%, powercfg /duplicatescheme, audit & rollback
│   │
│   ├── storage/                     # Provenienza immutabile
│   │   ├── raw_journal.py           # Append-only JSONL dei campioni 20 Hz e dei marker
│   │   ├── sqlite_repo.py           # Indice esperimenti, run, esclusioni e manifest
│   │   └── csv_exporter.py          # Esportatore compatibile con schema storico casualwatt_results.csv
│   │
│   └── gui/                         # Interfaccia Tkinter collegata all'Orchestrator
│       └── ...                      # Pannelli Selezione Modelli, Esecuzione (Quiet/Real-world), Risultati/Pareto
```

### 3. Regole Ingegneristiche Non Negoziabili (Checklist per il Codice)

Ogni commit nella fase di implementazione dovrà rispettare queste sei invarianti:

1. **Mai convertire `None` o errori in `0.0`:** Se un sensore non è disponibile o una finestra fallisce il *Quality Gate*, lo stato deve risultare `UNAVAILABLE`, `INCONCLUSIVE` o `INVALID`.

2. **Mai troncare $E_{\text{inc}} < 0$ a zero:** Salvare il valore firmato nel record derivato per diagnosticare derive termiche o baseline errate.

3. **Semirange conservativi per campioni ridotti:** Con $n = 3$ finestre di baseline, usare il semi-range $\frac{\max - \min}{2}$ anziché la deviazione standard campionaria come stima dell'incertezza.

4. **Separazione totale del Valutatore (`judge_energy_j`):** L'energia consumata dall'LLM-as-a-Judge o dal calcolo ground truth non entra mai in `end_to_end_energy_j` né nel denominatore di `ECE` e `EPCL`.

5. **Esportazione CSV come vista, non come database:** Acquisire su `RawJournal` (JSONL) + `SQLite` e generare `casualwatt_results.csv` tramite `csv_exporter.py` senza rompere le colonne esistenti.

6. **Commit atomici e verificati nel `venv`:** Eseguire `pytest` invocando esplicitamente l'interprete dell'ambiente virtuale di progetto (es. `.\venv\Scripts\python.exe -m pytest`) prima di ogni avanzamento di fase.

### 4. Piano Operativo Immediato (Vertical Slice — Fase 0 → Fase 2)

Per trasformare subito questo progetto in codice funzionante senza bloccarsi in refactoring massivi, procediamo con una **Vertical Slice end-to-end**:

1. **Step 1 — Audit & Fix Ambiente Test:** Verificare i file attuali in `cwEnergyModular/`, allineare l'esecuzione di `pytest` nel `venv` corretto e congelare i contratti di dominio (`domain/entities.py`, `domain/estimands.py`, `domain/contracts.py`).

2. **Step 2 — Provider Windows EMI + Topologia (`providers/windows_emi.py`):** Incapsulare la lettura EMI nativa dietro il contratto `EnergyProvider` con `probe()`, timestamp monotoni (`perf_counter_ns`) e blocco anti-sovrapposizione iGPU/Package.

3. **Step 3 — Protocollo Baseline v2 (`protocol/baseline_v2.py`):** Implementare l'acquisizione pre/post adattiva (3–8 blocchi da 20–30 s) con audit della deriva $dP = P_{\text{post}} - P_{\text{pre}}$ e calcolo dell'incertezza.

4. **Step 4 — Collegamento Verticale:** Collegare `OllamaAdapter` → `MeasurementEngine` → `BaselineV2` → `RawJournal` + `csv_exporter.py` ed eseguire una run pilota validata.


