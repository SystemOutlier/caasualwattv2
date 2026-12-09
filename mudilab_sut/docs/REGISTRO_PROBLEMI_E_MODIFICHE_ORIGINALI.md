# Registro Problemi e Modifiche dei File Originali MUDILab

> **Regola di integrità sperimentale**: I 6 file originali forniti dal professore sono conservati **intatti in sola lettura** in `mudilab_sut/original_ref/` (`agents.py`, `tools.py`, `funtions.py`, `dati.csv`, `insurance_grafo.bif`, `FINAL.ipynb`). Tutte le correzioni sono implementate separatamente in `mudilab_sut/fixed_core/` e `mudilab_sut/strategies/`, così che ogni differenza rispetto all'originale sia verificabile, riproducibile e citabile in tesi.

---

## 1. Tabella Riepilogativa dei Difetti Rilevati

| ID | File Originale (Riga) | Categoria | Gravità | Stato | Test di Regressione |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **BUG-01** | `agents.py` (righe 1–13, 35–68) | Dipendenze / Client | Bloccante | Risolto | `mudilab_sut/strategies/runner.py` |
| **BUG-02** | `tools.py` (righe 41–43), `funtions.py` (riga 6) | Portabilità / I/O | Bloccante | Risolto | `test_bug02_bug03_zero_arg_read_graph_and_default_path` |
| **BUG-03** | `tools.py` (righe 21, 39–41) | Schema Tool LLM | Bloccante | Risolto | `test_bug02_bug03_zero_arg_read_graph_and_default_path` |
| **BUG-04** | `tools.py` (riga 45) | Sicurezza / Parsing | Critica | Risolto | `test_bug04_markdown_fences_and_natural_language_state_without_eval` |
| **BUG-05** | `agents.py` (riga 24), `tools.py` (riga 63) | Logica / Routing | Bloccante | Risolto | `test_bug05_bug07_counterfactual_reachable_and_no_unbound_local` |
| **BUG-06** | `tools.py` (righe 74–77, 94–97) | Logica Inferenza | Alta | Risolto | `test_bug06_multi_evidence_coherence_and_intervention` |
| **BUG-07** | `funtions.py` (righe 24–51, 109–148, 166–182) | Crash / Semantica / Dati | Bloccante | Risolto | `test_bug05_bug07_counterfactual_reachable_and_no_unbound_local` + `test_cross_check_all_161_insurance_ground_truth_rows` |

---

## 2. Schede Analitiche Dettagliate (Prima vs Dopo)

### BUG-01 — Modulo `client` assente e client LLM hardcoded in `agents.py`
- **File e posizione**: `mudilab_sut/original_ref/agents.py` (righe 1–13, 36, 43, 62).
- **Problema riscontrato**: L'import `from client import HuggingFaceChatClient` fallisce con `ModuleNotFoundError: No module named 'client'`; inoltre i simboli `gpt5` e `small` non sono definiti nel modulo (la sezione `#CLIENTS` è vuota) e dipendono da SDK proprietari (`agent_framework.foundry`, `AzureCliCredential`).
- **Impatto osservato**: Impossibilità di importare `agents.py` senza errori e dipendenza rigida dal trasporto `/v1` OpenAI-compatibile (che su Ollama 0.33.x degrada il tool-calling di `llama3.1:8b` rispetto all'endpoint nativo `/api/chat`).
- **Modifica applicata**: Introduzione di un layer di trasporto indipendente in `mudilab_sut/strategies/runner.py` e `src/server/mudilabEngine.ts` che supporta direttamente **Ollama `/api/chat` nativo** (con `tools` e `format: "json"`) e i **provider Cloud server-side** già configurati in CasualWatt, senza chiavi hardcoded.

### BUG-02 — Percorso Windows personale hardcoded e dipendenza dalla working directory
- **File e posizione**: `mudilab_sut/original_ref/tools.py` (righe 41–43) e `mudilab_sut/original_ref/funtions.py` (riga 6).
- **Problema riscontrato**:
  - `if path is None: path = "C:/Users/Samsung/Documents/DOTTORATO/GitHub/IPMU/IPMU/Journal/insurance_grafo.bif"`
  - `data = pd.read_csv('DATI.csv')` con percorso relativo e maiuscole non coerenti con il file `dati.csv` su Linux/macOS.
- **Impatto osservato**: `IOError: [pyAgrum] No such file` e `FileNotFoundError: 'DATI.csv'` su qualunque macchina diversa da quella dell'autore o da qualunque working directory esterna.
- **Modifica applicata**: Risoluzione deterministica dei percorsi rispetto a `mudilab_sut/data/` con parametro esplicito `bif_path` e hashing SHA-256 della rete caricata per garantire tracciabilità tra rete e oracolo.

### BUG-03 — Firme dei tool ambigue per il tool-calling degli LLM
- **File e posizione**: `mudilab_sut/original_ref/tools.py` (`read_graph(path: str)` riga 21; `cau_inference(..., path: Optional[str] = None)` riga 39).
- **Problema riscontrato**: `read_graph` dichiara `path` obbligatorio senza valore di default, costringendo il modello a indovinare un percorso di file inesistente. Nei test storici su modelli locali (`SINTESI_invocazione_tool.txt`), **14 run su 15** hanno fallito perché il modello ha passato come `path` la query stessa, `"dict"`, `"data\\graph.json"` o URL di Wikipedia.
- **Impatto osservato**: Penalizzazione artificiale del tool-calling guidato dal modello (Track A), rendendo impossibile capire se il fallimento dipendesse dal modello o dallo schema mal progettato.
- **Modifica applicata**: `read_graph()` senza argomenti obbligatori e `cau_inference(label, input_vars, output_var, output_val)` con schema JSON tipizzato ed enum esplicito delle 4 etichette.

### BUG-04 — Esecuzione di codice arbitrario con `eval(features)`
- **File e posizione**: `mudilab_sut/original_ref/tools.py` (riga 45: `dict = eval(features)`).
- **Problema riscontrato**: Il testo generato dall'LLM viene valutato direttamente da `eval()`. Oltre al grave rischio di sicurezza (Remote Code Execution), qualsiasi output incorniciato in blocchi Markdown (` ```python ... ``` `) o con commenti provoca immediatamente `SyntaxError`.
- **Impatto osservato**: Crash sistematici durante l'esecuzione del traduttore e vulnerabilità di sicurezza inaccettabile in un ambiente web/proxy.
- **Modifica applicata**: Eliminazione completa di `eval()` sostituita dal parser sicuro `extract_json_object` (`json.loads` + fallback `ast.literal_eval` solo dopo rimozione fence Markdown) e dal normalizzatore canonico `mudilab_sut/fixed_core/normalizer.py`.

### BUG-05 — Ramo controfattuale irraggiungibile e refuso `'conterfactual'`
- **File e posizione**: `mudilab_sut/original_ref/agents.py` (riga 24) e `mudilab_sut/original_ref/tools.py` (riga 63).
- **Problema riscontrato**: Il prompt del classificatore elenca soltanto `backward_reasoning, intervention, coherence, influence`, omettendo `counterfactual`; parallelamente, `tools.py` controlla `elif (label == 'conterfactual'):` (con refuso ortografico).
- **Impatto osservato**: Le query controfattuali del notebook `FINAL.ipynb` non possono mai raggiungere il ramo corretto (0% di esecuzione).
- **Modifica applicata**: Tassonomia canonica unificata `{backward_reasoning, intervention, coherence, counterfactual}` nel classificatore, negli schemi tool e nel normalizzatore (che accetta in ingresso anche il refuso storico `conterfactual` mappandolo esplicitamente a `counterfactual`).

### BUG-06 — Bug logico su evidenze multiple in `coherence` e limite di arietà in `intervention`
- **File e posizione**: `mudilab_sut/original_ref/tools.py` (righe 94–97 e 74–77).
- **Problema riscontrato**:
  - In `coherence`: `if list(input_.keys()) == 2:` e `elif list(input_.keys()) == 3:` confrontano un oggetto `list` con un `int` (manca `len(...)`), espressione sempre `False` in Python! Di conseguenza vengono aggiunte solo la 1ª evidenza e mai la 2ª o la 3ª.
  - In `intervention`: gestisce solo `len(input_) == 1` o `2`; con 3 o più variabili trattate `formula` non viene nemmeno definita (`UnboundLocalError`).
- **Impatto osservato**: Calcolo silenziosamente errato su tutte le query di coerenza con ≥2 evidenze e crash su interventi multi-variabile.
- **Modifica applicata**: Iterazione generale su tutte le coppie `(k, v)` in `evidence` per `coherence` e mutilazione strutturale multi-variabile `do(X_1=x_1, ..., X_k=x_k)` in `bif_engine.py`.

### BUG-07 — Crash `UnboundLocalError` in `g_bin`, incongruenza `Py` empirico in `cobound` e `node_descr` malformato
- **File e posizione**: `mudilab_sut/original_ref/funtions.py` (righe 24–51, 109–148, 166–182).
- **Problema riscontrato**:
  - **BUG-07a (`g_bin`, righe 127–148)**: i rami `dim == 2` e `dim == 1` referenziano variabili inesistenti `col_nox[1]`, `m` (e per `dim == 1` anche `col_nox` e `n`), sollevando `UnboundLocalError` su quasi ogni nodo della rete.
  - **BUG-07b (`cobound`, righe 166–182)**: `Py = ny / data.shape[0]` stima la marginale dal CSV `DATI.csv` invece che dalla rete Bayesiana BIF (incompatibile con reti perturbate o altri dataset), e arrotonda prematuramente `PYx` e `PYnox` a 3 decimali prima della sottrazione.
  - **BUG-07c (`node_descr`, righe 24–51)**: presenza di errori di battitura e apici spezzati (`"osts for the insured car"`, `"True', 'False"`, `"'Rural"`), che inquinano il prompt del traduttore.
- **Impatto osservato**: Crash sui controfattuali, disallineamento numerico su reti perturbate e degradazione del grounding degli stati nel traduttore.
- **Modifica applicata**: Calcolo diretto dei bound Tian-Pearl sulla rete BIF in `bif_engine.py` (verificato con **161/161 corrispondenze esatte** contro l'oracolo `pyAgrum` di `benchmark_161.csv`) e generazione automatica del catalogo nodi/stati direttamente dal file `.bif` certificato.

---

## 3. Registro Cronologico delle Modifiche & Estensioni

| Data | Versione | Descrizione Intervento | File / Modulo Coinvolto | Verifica |
| :--- | :--- | :--- | :--- | :--- |
| 2026-12-08 | `v1.0` | Importati i 6 file originali intatti in `mudilab_sut/original_ref/` e risolti tutti i 7 difetti (`BUG-01`..`BUG-07`) in `mudilab_sut/fixed_core/` + `mudilab_sut/strategies/`. | `mudilab_sut/fixed_core/*`, `mudilab_sut/strategies/runner.py` | 7/7 test regressione + 161/161 cross-check `benchmark_161.csv` |
| 2026-12-08 | `v1.0` | Unificato il valutatore deterministico risolvendo lo scarto storico di 19 righe su `coherence` e la mancata normalizzazione di `tool_calls`. | `mudilab_sut/fixed_core/evaluator.py` | `test_unified_evaluator_resolves_historical_19_row_coherence_gap` |
| 2026-12-08 | `v1.0` | Aggiunte batterie multi-dominio certificate da `bnlearn` (`Asia` e `Sachs`, ciascuna base + perturbata) e certificatore per dataset BIF/CSV esterni. | `mudilab_sut/fixed_core/benchmark_builder.py`, `src/server/mudilabEngine.ts` | `test_bnlearn_asia_and_sachs_certified_suites` |
