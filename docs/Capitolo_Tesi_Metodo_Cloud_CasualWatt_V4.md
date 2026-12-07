# Capitolo Y — Metodologia Multi-Tier per la Stima Energetica dell'Inferenza LLM in Cloud: Modelli Analitici, Streaming Temporale e Validazione in CasualWatt V4

> **Stato del documento:** Capitolo strutturato pronto per l'inserimento nella tesi, allineato integralmente all'implementazione verificata di **CasualWatt V4**.  
> **Principio di rigore metrologico:** Tutte le grandezze energetiche relative all'inferenza eseguita su API cloud remote appartengono al dominio `cloud_server` e hanno statuto **`MODELLED`** (`qualified_for_gum = False`) oppure **`UNAVAILABLE`** (`None` / `null`). Esse **non** costituiscono misure fisiche dirette e non vengono mai sommate né confrontate sulla medesima frontiera con misure strumentali locali (`host_emi`, `host_rapl`, `gpu_nvml`). Ogni equazione, costante hardware e citazione riportata corrisponde esattamente al codice sorgente e ai registri di provenienza implementati nel repository.

---

## Y.1 Introduzione: il Problema dell'Opacità Energetica nel Cloud e la Revisione Critica V4

La valutazione comparativa del consumo energetico tra *Small Language Models* (SLM) eseguiti in locale e *Large Language Models* (LLM) invocati tramite API cloud costituisce uno dei problemi metodologici più delicati dell'informatica sostenibile moderna. Mentre in ambiente locale la piattaforma **CasualWatt** accede direttamente ai contatori hardware di piattaforma e acceleratore — Intel/AMD RAPL su Linux, Windows Energy Metering Interface (EMI IOCTL V2) con eventuale fallback dichiarato PawnIO, NVIDIA NVML/DCGM e AMD SMI/hwmon — in ambiente **cloud API** sussiste un'asimmetria osservativa strutturale:

1. **Inaccessibilità dei contatori fisici remoti:** il client non dispone di letture da PDU di rack, IPMI di nodo né telemetria NVML/RAPL dei server di inferenza del provider.
2. **Opacità architetturale e infrastrutturale:** per i modelli proprietari *closed-weight* (es. famiglie GPT-4o, Claude, Gemini, Command, Mistral proprietari), né il numero di parametri attivi/totali, né l'eventuale topologia *Mixture-of-Experts* (MoE), né il tipo di acceleratore, né il grado di parallelismo (*Tensor/Pipeline Parallelism*), né la politica di *continuous batching* multi-tenant, né il *Power Usage Effectiveness* (PUE) del data center sono divulgati in forma verificabile.
3. **Confusione tra latenza di rete e tempo di calcolo:** una chiamata HTTP non in streaming restituisce una sola durata end-to-end che fonde propagazione di rete, accodamento lato server, fase *prefill* e fase *decode*.

### Y.1.1 Audit Critico delle Euristiche Precedenti e Motivazione della Riprogettazione V4

Prima di progettare la metodologia V4, è stata condotta una revisione completa del codice esistente (documentata in `docs/CasualWatt_V4_Audit_e_Piano.md`), che ha evidenziato diversi difetti metodologici incompatibili con i requisiti di rigore di una tesi scientifica. La tabella seguente sintetizza ciascuna criticità rilevata e l'intervento correttivo adottato in **CasualWatt V4**.

| Criticità rilevata pre-V4 | Modulo interessato | Effetto distorsivo | Intervento correttivo in CasualWatt V4 |
| :--- | :--- | :--- | :--- |
| `request_latency = 1.0` hardcoded | `estimators/ecologits.py` | Distorceva il calcolo interno di `generation_latency` in EcoLogits falsando l'energia stimata | Rimosso il valore fisso `1.0`; inoltrata solo la durata reale misurata `duration_s` quando disponibile (altrimenti gestita come `None` senza fabbricazioni) |
| Collasso di `RangeValue(min, max)` a scalare singolo | `estimators/ecologits.py` | Distruggeva l'intervallo di incertezza restituito da EcoLogits | Preservati integralmente `range_min_j`, `range_max_j` e semi-ampiezza `uncertainty_semi_width_j`, marcati `modelled_range_interval_semi_width` (`qualified_for_gum=False`) |
| Mancata separazione IT vs PUE | `estimators/ecologits.py`, frontend | Aggregava energia di calcolo IT e sovraccarico di facility in un unico numero opaco | Separazione esplicita di `it_energy_j`, `pue` e `pue_overhead_j` quando esposti/modellati; mai fabbricati se assenti |
| Euristiche arbitrarie nel frontend (`0.085*B + 0.12`, `42 kJ/s`, `±25%`, `12.4 + idle*0.25`) | `energyCalculator.ts`, `BatchSuite.tsx`, `ModelComparator.tsx` | Producevano stime prive di base fisica o letteratura verificabile | Disabilitate/rimosse nei percorsi attivi (fail-closed `UNAVAILABLE`), sostituite dal motore centrale Python; preservata solo la lettura di archivi storici V3.2 |
| Split temporale artificiale `0.2 / 0.8` | `ollamaService.ts` | Attribuiva arbitrariamente il 20% della latenza al prefill e l'80% al decode | Rimosso completamente; introdotto streaming SSE reale (`POST /api/cloud/generate-stream`) con misura di `ttftE2eMs` e `decodeTpsStream` |
| Frontiera di Pareto non omogenea | `pareto.py`, `energyCalculator.ts`, `ModelComparator.tsx` | Confrontava sullo stesso grafico misure locali (`host_emi`), stime cloud (`cloud_server`) e simulazioni fisiche | Imposta omogeneità obbligatoria su 8 campi (`context_key`) e partizionamento automatico in frontiere distinte per dominio, metodo e target |
| Attribuzione byte HTTP disomogenea tra provider | `server.ts` | Gemini riportava UTF-8 nudo di prompt/testo mentre gli altri provider riportavano il body JSON decompresso | Introdotto schema uniforme `HttpByteAttribution` con distinzione tra payload decompresso, byte compressi su filo (`null` se non osservabili), header HTTP e framing SSE |

### Y.1.2 Tassonomia Metrologica e Isolamento dei Domini

CasualWatt V4 impone in tutto lo stack (Python, Express, TypeScript, CSV/JSON e interfaccia web) una distinzione non negoziabile tra cinque stati epistemici delle grandezze energetiche:

1. **`MEASURED`:** energia ottenuta direttamente da un sensore/contatore fisico locale calibrabile (RAPL, EMI, NVML, AMD-SMI, wattmetro esterno).
2. **`DERIVED`:** grandezza calcolata algebricamente da misure fisiche (es. energia incrementale firmata $E_{\text{inc}} = E_{\text{gross}} - P_{\text{base}} \Delta t$, EDP, $\text{ED}^2\text{P}$).
3. **`ATTRIBUTED`:** ripartizione di una misura fisica condivisa su un processo o albero di processi (`attribution/allocator.py`, con warning esplicito su domini GPU condivisi).
4. **`MODELLED`:** stima analitica o parametrica derivata da modelli fisici/di letteratura (`cloud_server` e `network_nic`), strutturalmente marcata `qualified_for_gum = False` affinché non venga mai confusa con un budget di incertezza certificato secondo la guida **JCGM 100:2008 (GUM)**.
5. **`UNAVAILABLE`:** assenza di dati verificati sufficienti per produrre una stima difendibile; rappresentata sempre come `None`/`null` e serializzata nei CSV come cella vuota `""`, **mai coercita a `0.0 J`**.

I tre domini energetici (`client_hardware`, `cloud_server`, `network_nic`) restano sempre separati e non vengono mai sommati automaticamente.

---

## Y.2 Architettura Decisionale Multi-Tier (Tier 1–5) e Principio *Fail-Closed*

Per eliminare la duplicazione di formule tra backend e frontend, CasualWatt V4 concentra l'intero calcolo energetico cloud in un **unico motore centrale Python** (`casualwatt.estimators.cloud_orchestrator.CloudEnergyOrchestrator`), accessibile:
- direttamente da linea di comando tramite `python3 -m casualwatt.cli cloud-estimate`;
- via API REST dal server Express (`POST /api/cloud/estimate`), e allegato automaticamente alle risposte di `POST /api/cloud/generate` e `POST /api/cloud/generate-stream`.

Il motore seleziona **un solo metodo** attraverso una cascata deterministica a cinque livelli (**Tier 1 $\rightarrow$ Tier 5**) in funzione della qualità e della verificabilità dei dati disponibili, registrando ogni tentativo in un `tier_audit_trail` immutabile:

| Tier | Identificatore | Condizione di attivazione | Fondamento metodologico | Comportamento in assenza di dati |
| :---: | :--- | :--- | :--- | :--- |
| **Tier 1** | `tier_1_calibrated_empirical` | Esistenza di una voce empirica calibrata verificata (`EmpiricalCloudLookupEntry`) coerente su `(provider, model, gpu)` | Misura empirica calibrata in laboratorio/fornita esplicitamente con `ParameterProvenance` | Passa a Tier 2 *(il registro parte vuoto di dataset esterni non verificati)* |
| **Tier 2** | `tier_2_roofline_analytical` | Modello con architettura nota (`architecture_known = True`) e GPU datacenter presente nel registro da datasheet | Modello analitico Roofline *phase-aware* e *MoE-aware* con traffico KV-cache dinamico e IT/PUE | Passa a Tier 3 *(fail-closed su modelli proprietari opachi)* |
| **Tier 3** | `tier_3_ecologits` | Libreria `ecologits` installata e combinazione `(provider, model)` supportata | Modello parametrico *EcoLogits* (`llm_impacts`) con latenza reale misurata `duration_s` | Passa a Tier 4 *(nessun proxy silenzioso)* |
| **Tier 4** | `tier_4_parametric_documented` | Modello parametrico documentato e calibrato fornito dal chiamante (es. `SweetSpotEstimator`) | Curva polinomiale analitica Eq. (5) calibrata su tracce dello stesso target hardware/runtime | Passa a Tier 5 |
| **Tier 5** | `tier_5_unavailable` | Nessun Tier 1–4 applicabile in modo verificabile | Principio metrologico *fail-closed* | Restituisce `status = "UNAVAILABLE"`, `total_energy_j = None` e motivazione completa |

Tre vincoli architetturali garantiscono la coerenza matematica e fisica della cascata:
1. **Divieto di somma cross-tier:** i risultati provenienti da livelli diversi non vengono mai mediati né sommati tra loro; l'orchestratore restituisce esattamente l'output del primo livello qualificato.
2. **Divieto di sostituzione proxy silenziosa:** un modello proprietario *closed-weight* (es. `gpt-4o`, `claude-sonnet-4-20250514`, `gemini-4-hydrogen`), catalogato in `PROPRIETARY_OPAQUE_MODELS` con architettura non divulgata, viene esplicitamente rifiutato dal Tier 2 senza mai ipotizzare un modello *open-weight* equivalente come sostituto nascosto; se nemmeno EcoLogits è disponibile, l'esecuzione termina in Tier 5 (`UNAVAILABLE`).
3. **Verifica post-stima delle identità fisiche di conservazione (`_is_physically_valid_output`):** oltre al rifiuto di valori non finiti, negativi, `PUE < 1.0` o intervalli mal ordinati, ogni output di Tier 1–4 è validato entro tolleranza numerica relativa/assoluta (`rel_tol = 1e-4`, `abs_tol = 1e-6 J`) rispetto alle identità di conservazione $E_{\text{total}} = E_{\text{IT}}\cdot\text{PUE}$, $E_{\text{PUE}} = E_{\text{total}} - E_{\text{IT}}$ (ovvero $E_{\text{PUE}} = E_{\text{total}}(1 - 1/\text{PUE})$ se $E_{\text{IT}}$ non è esposto) e — quando entrambe le fasi comprensive di PUE sono disponibili — $E_{\text{prefill}} + E_{\text{decode}} = E_{\text{total}}$; qualsiasi violazione causa il rigetto auditato del tier e la caduta *fail-closed* verso il Tier 5.

### Y.2.1 Formulazione del Tier 1 (`calibrated_empirical`)

Quando un ricercatore fornisce una voce empirica verificata $k$ caratterizzata dai coefficienti IT per token di input $e_{\text{in}}^{(k)} \ge 0$ [J/tok] e di output $e_{\text{out}}^{(k)} > 0$ [J/tok], fattore $\text{PUE} \ge 1.0$ e semi-ampiezza relativa $r_k \in [0, 1)$, il Tier 1 calcola:

$$E_{\text{IT}} = n_{\text{in}} \cdot e_{\text{in}}^{(k)} + n_{\text{out}} \cdot e_{\text{out}}^{(k)} \quad [\text{J}]$$

$$E_{\text{tot}} = E_{\text{IT}} \cdot \text{PUE}, \qquad E_{\text{PUE}} = E_{\text{tot}} - E_{\text{IT}}, \qquad \Delta E_{\text{semi}} = r_k \cdot E_{\text{tot}}$$

con separazione esplicita della quota attribuita a prefill ($n_{\text{in}} e_{\text{in}}^{(k)} \text{PUE}$) e decode ($n_{\text{out}} e_{\text{out}}^{(k)} \text{PUE}$) e tracciamento della `ParameterProvenance` associata alla campagna sperimentale.

---

## Y.3 Modello Analitico Roofline *Phase-Aware* e *MoE-Aware* (Tier 2)

Il contributo modellistico originale di CasualWatt V4 per l'inferenza cloud di modelli *open-weight* è il modulo `casualwatt.estimators.roofline_analytical`, ispirato al modello Roofline di **Williams, Waterman & Patterson (2009)** e adattato alle due fasi fisicamente distinte dell'inferenza autoregressiva su Transformer (*prefill* e *decode*) e alle architetture *Sparse Mixture-of-Experts* (MoE). Per la controparte strumentale locale sulle cinque fasi complete del ciclo di vita (`cold_load`, `warm_up`, `prefill`, `decode`, `teardown`), la conservazione telescopica dei checkpoint hardware e il corrispondente statuto cloud (`not_applicable` / `modelled_timing_split`, mai `VALID`), si rinvia al **Capitolo Z** (`docs/Capitolo_Tesi_Misurazione_Energetica_Per_Fase.md`).

### Y.3.1 Registri Verificati con Provenienza Primaria (`cloud_registry.py`)

Un modello Roofline produce joule credibili **solo** se alimentato da parametri hardware e architetturali provenienti da fonti primarie verificabili. CasualWatt V4 separa pertanto i dati di ingresso in due registri immutabili muniti di `ParameterProvenance`:

**1. Registro GPU Datacenter (`DATACENTER_GPU_REGISTRY`):** specifiche ricavate esclusivamente dai datasheet ufficiali NVIDIA (valori BF16 *densi*, senza *2:4 sparsity*):

| `gpu_id` | Acceleratore | $P_{\text{TDP}}$ [W] | $P_{\text{idle}}$ [W] | $P_{\text{host/GPU}}$ [W] | $F_{\text{peak}}$ BF16 [TFLOP/s] | $\text{BW}_{\text{HBM}}$ [GB/s] | $V_{\text{VRAM}}$ [GB] | $\text{MFU}_{\text{prefill}}$ `(lo, nom, hi)` | $\text{MBU}_{\text{decode}}$ `(lo, nom, hi)` | PUE `(lo, nom, hi)` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `H100_SXM` | NVIDIA H100 SXM5 80GB | 700 | 135 | 120 | 989 | 3350 | 80 | `(0.35, 0.55, 0.72)` | `(0.45, 0.65, 0.80)` | `(1.10, 1.20, 1.35)` |
| `H200_SXM` | NVIDIA H200 SXM 141GB | 700 | 140 | 120 | 989 | 4800 | 141 | `(0.35, 0.55, 0.72)` | `(0.45, 0.65, 0.80)` | `(1.10, 1.20, 1.35)` |
| `A100_80GB_SXM` | NVIDIA A100 SXM4 80GB | 400 | 75 | 100 | 312 | 2039 | 80 | `(0.35, 0.52, 0.70)` | `(0.45, 0.62, 0.78)` | `(1.10, 1.20, 1.35)` |
| `L40S` | NVIDIA L40S 48GB PCIe | 350 | 60 | 90 | 362 | 864 | 48 | `(0.32, 0.50, 0.68)` | `(0.42, 0.60, 0.76)` | `(1.10, 1.20, 1.35)` |

**2. Registro Architetture Open-Weight (`MODEL_ARCHITECTURE_REGISTRY`):** estratto dai file ufficiali `config.json` su Hugging Face e dai *technical report* pubblicati:

| Modello | Tipo | $N_{\text{tot}}$ [B] | $N_{\text{att}}$ [B] | $L$ | $d_{\text{model}}$ | $n_h$ | $n_{\text{kv}}$ | $d_{\text{head}}$ | Esperti (attivi/tot) | $b_{\text{dtype}}$ [B] | Fonte primaria |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `meta-llama/Llama-3.3-70B-Instruct` | Denso | 70.6 | 70.6 | 80 | 8192 | 64 | 8 | 128 | 1 / 1 | 2.0 (BF16) | Meta AI (2024) `config.json` |
| `meta-llama/Llama-3.1-8B-Instruct` | Denso | 8.03 | 8.03 | 32 | 4096 | 32 | 8 | 128 | 1 / 1 | 2.0 (BF16) | Meta AI (2024) `config.json` |
| `Qwen/Qwen2.5-7B-Instruct` | Denso | 7.62 | 7.62 | 28 | 3584 | 28 | 4 | 128 | 1 / 1 | 2.0 (BF16) | Qwen Team (2024) `config.json` |
| `mistralai/Mixtral-8x7B-Instruct-v0.1` | MoE | 46.7 | 12.9 | 32 | 4096 | 32 | 8 | 128 | 2 / 8 | 2.0 (BF16) | Jiang et al. (2024), `arXiv:2401.04088` |
| `deepseek-ai/DeepSeek-V3` | MoE | 671.0 | 37.0 | 61 | 7168 | 128 | 16\* | 128 | 8 / 256 | 1.0 (FP8) | DeepSeek-AI (2024), `arXiv:2412.19437` |

*\*Per DeepSeek-V3 (Multi-Head Latent Attention), $n_{\text{kv}}=16$ è utilizzato come limite prudenziale conservativo dell'impronta KV compressa.*

### Y.3.2 Dimensionamento Automatico della VRAM e del Tensor Parallelism

Poiché i modelli di grandi dimensioni (inclusi i modelli MoE, i cui **pesi totali** $N_{\text{tot}}$ devono comunque risiedere in memoria HBM anche quando solo $N_{\text{att}}$ parametri vengono attivati per token) eccedono la VRAM di una singola GPU, il grado di *Tensor Parallelism* effettivo $\text{TP}$ è determinato applicando un margine del $15\%$ per attivazioni, runtime e frammentazione della KV-cache:

$$\text{TP}_{\min} = \max\!\left(1,\; \left\lceil \frac{1.15 \cdot N_{\text{tot},B} \cdot b_{\text{dtype}}}{V_{\text{VRAM}}} \right\rceil\right), \qquad \text{TP} = \max\!\left(\text{TP}_{\min},\; \text{TP}_{\text{spec}}\right)$$

dove $N_{\text{tot},B}$ è espresso in miliardi di parametri ($10^9$), $b_{\text{dtype}}$ è la dimensione in byte del formato numerico (es. $2.0$ per BF16/FP16, $1.0$ per FP8, $0.5$ per INT4) e $\text{TP}_{\text{spec}}$ è il valore raccomandato o sovrascritto dal chiamante. Ad esempio, per `Llama-3.3-70B` in BF16 su `H100_SXM` ($80\text{ GB}$), $1.15 \times 70.6 \times 2.0 / 80 = 2.02975 \Rightarrow \text{TP}_{\min} = 3$ GPU.

### Y.3.3 Dinamica della KV-Cache, Fase Prefill e Fase Decode

Siano $n_{\text{in}} \ge 0$ i token di input (prompt), $n_{\text{out}} \ge 0$ i token generati in output, $B \ge 1$ la dimensione del batch, $N_{\text{att}} = N_{\text{att},B}\cdot 10^9$ i parametri attivi e $N_{\text{tot}} = N_{\text{tot},B}\cdot 10^9$ i parametri totali.

La dimensione della **KV-cache per singolo token** su *Grouped-Query Attention* (GQA) con $L$ layer, $n_{\text{kv}}$ teste chiave/valore e dimensione di testa $d_{\text{head}}$ è:

$$B_{\text{KV/tok}} = 2 \cdot L \cdot n_{\text{kv}} \cdot d_{\text{head}} \cdot b_{\text{dtype}} \cdot B \quad [\text{byte/token}]$$

#### 1. Fase di Prefill (elaborazione parallela del prompt)

Durante il *prefill*, tutti gli $n_{\text{in}}$ token del prompt attraversano il modello in parallelo. I FLOPs richiesti sommano le moltiplicazioni matriciali sui parametri attivi ($2 N_{\text{att}}$ FLOPs per token) e il termine quadratico della *self-attention* **causale** (triangolare inferiore, coerente con *FlashAttention* senza materializzazione in HBM della matrice $O(n_{\text{in}}^2)$):

$$F_{\text{prefill}} = 2 \cdot N_{\text{att}} \cdot n_{\text{in}} \cdot B + 2 \cdot L \cdot n_h \cdot d_{\text{head}} \cdot n_{\text{in}}(n_{\text{in}} + 1) \cdot B$$

Nei modelli **MoE** con $E$ esperti instradati e $k$ esperti attivi per token ($E > k$), i parametri vengono scomposti esattamente in quota per-esperto $P_{\text{exp}} = (N_{\text{tot}} - N_{\text{att}})/(E - k)$ e quota condivisa $P_{\text{shared}} = \max(0,\, N_{\text{att}} - k P_{\text{exp}})$ (embedding, attenzione, layer norm ed eventuali esperti condivisi). Sotto l'ipotesi di routing uniforme indipendente su $T$ token processati in parallelo ($T = n_{\text{in}} B$ in prefill, $T = B$ per passo di decode), il numero atteso di esperti distinti attivati e il volume di parametri caricati da HBM seguono la formula probabilistica esatta:

$$\mathbb{E}[E_{\text{att}}(T)] = E \cdot \left(1 - \left(1 - \frac{k}{E}\right)^{T}\right), \qquad N_{\text{caricati}}(T) = \min\!\bigl(N_{\text{tot}},\; P_{\text{shared}} + \mathbb{E}[E_{\text{att}}(T)] \cdot P_{\text{exp}}\bigr)$$

Tale formulazione rispetta esattamente i casi limite ($T = 1 \Rightarrow N_{\text{caricati}} = N_{\text{att}}$; $T \to \infty \Rightarrow N_{\text{caricati}} \to N_{\text{tot}}$) senza mai duplicare i parametri condivisi per il numero di esperti; la possibile asimmetria del routing reale (*skew* / squilibrio di carico) è segnalata esplicitamente in `undocumented_parameters`.

Il traffico di memoria del prefill (lettura pesi + scrittura KV-cache del prompt) e il relativo tempo Roofline sono dunque:

$$M_{\text{prefill}} = N_{\text{caricati}}(n_{\text{in}} B) \cdot b_{\text{dtype}} + B_{\text{KV/tok}} \cdot n_{\text{in}}$$

$$t_{\text{prefill}} = \max\!\left(\frac{F_{\text{prefill}}}{\text{TP} \cdot \text{MFU}_{\text{prefill}} \cdot F_{\text{peak}}},\; \frac{M_{\text{prefill}}}{\text{TP} \cdot \text{MBU}_{\text{decode}} \cdot \text{BW}_{\text{HBM}}}\right)$$

#### 2. Fase di Decode (generazione autoregressiva passo-passo)

Durante il *decode*, ogni passo $s \in \{0, \dots, n_{\text{out}}-1\}$ genera un token per sequenza del batch, leggendo da HBM i $n_{\text{in}} + s$ vettori KV pregressi e scrivendo il nuovo vettore KV generato ($+1$ passo), mentre l'attenzione opera su $n_{\text{in}} + s + 1$ posizioni:

$$S_{\text{KV,read}} = n_{\text{out}} n_{\text{in}} + \frac{n_{\text{out}}(n_{\text{out}} - 1)}{2}, \qquad S_{\text{KV,tot}} = S_{\text{KV,read}} + n_{\text{out}} = n_{\text{out}} n_{\text{in}} + \frac{n_{\text{out}}(n_{\text{out}} + 1)}{2}$$

I FLOPs totali di decode, il traffico HBM (pesi instradati sul batch $B$ + letture e scritture KV-cache) e il tempo Roofline sono:

$$F_{\text{decode}} = 2 \cdot N_{\text{att}} \cdot n_{\text{out}} \cdot B + 4 \cdot L \cdot n_h \cdot d_{\text{head}} \cdot S_{\text{KV,tot}} \cdot B$$

$$M_{\text{decode}} = \underbrace{n_{\text{out}} \cdot N_{\text{caricati}}(B) \cdot b_{\text{dtype}}}_{\text{streaming dei pesi}} + \underbrace{B_{\text{KV/tok}} \cdot S_{\text{KV,tot}}}_{\text{letture + scritture KV-cache}}$$

$$t_{\text{decode}} = \max\!\left(\frac{F_{\text{decode}}}{\text{TP} \cdot \text{MFU}_{\text{prefill}} \cdot F_{\text{peak}}},\; \frac{M_{\text{decode}}}{\text{TP} \cdot \text{MBU}_{\text{decode}} \cdot \text{BW}_{\text{HBM}}}\right)$$

Il vincolo minimo di parallelismo tensoriale $\text{TP}$ considera congiuntamente sia i pesi ($1.15 \cdot N_{\text{tot}} b_{\text{dtype}}$) sia l'impronta di picco della KV-cache ($B_{\text{KV/tok}}(n_{\text{in}} + n_{\text{out}})$).

### Y.3.4 Modello Continuo di Potenza Accoppiato al Roofline, IT vs PUE e Inviluppo di Sensibilità Non Metrologico

Per eliminare coefficienti a gradino discontinui e fattori moltiplicativi arbitrari ($\pm 10\%$), la potenza dinamica della GPU in ciascuna fase $\phi \in \{\text{prefill}, \text{decode}\}$ è accoppiata in modo **continuo e coerente** alle frazioni effettivamente raggiunte di utilizzo computazionale ($\alpha_{\text{comp},\phi}$) e di banda HBM ($\alpha_{\text{mem},\phi}$), derivate direttamente da FLOPs, traffico byte e durata $t_\phi$:

$$\alpha_{\text{comp},\phi} = \min\!\left(1,\; \frac{F_\phi}{t_\phi \cdot \text{TP} \cdot F_{\text{peak}}}\right), \qquad \alpha_{\text{mem},\phi} = \min\!\left(1,\; \frac{M_\phi}{t_\phi \cdot \text{TP} \cdot \text{BW}_{\text{HBM}}}\right)$$

$$u_{\text{power},\phi}(\gamma) = w_{\text{comp}} \cdot \alpha_{\text{comp},\phi}^{\gamma} + w_{\text{mem}} \cdot \alpha_{\text{mem},\phi}^{\gamma} \qquad (w_{\text{comp}} = 0.65,\; w_{\text{mem}} = 0.35,\; \gamma_{\text{nom}} = 0.50)$$

$$P_{\text{node},\phi}(\gamma) = \text{TP} \cdot \Bigl(P_{\text{idle}} + (P_{\text{TDP}} - P_{\text{idle}}) \cdot u_{\text{power},\phi}(\gamma) + P_{\text{host/GPU}}\Bigr)$$

Per costruzione, la potenza GPU è garantita nell'intervallo fisico $[P_{\text{idle}}, P_{\text{TDP}}]$ senza alcun clipping artificiale e riflette la concavità DVFS tra saturazione Tensor Core e saturazione HBM. L'energia per richiesta e la separazione IT/PUE risultano:

$$E_{\text{prefill,IT}} = \frac{P_{\text{node,prefill}} \cdot t_{\text{prefill}}}{B}, \qquad E_{\text{decode,IT}} = \frac{P_{\text{node,decode}} \cdot t_{\text{decode}}}{B}$$

$$E_{\text{IT}} = E_{\text{prefill,IT}} + E_{\text{decode,IT}}, \qquad E_{\text{tot}} = E_{\text{IT}} \cdot \text{PUE}, \qquad E_{\text{PUE}} = E_{\text{tot}} - E_{\text{IT}}$$

L'inviluppo di sensibilità $[E_{\min}, E_{\max}]$ è costruito valutando tutti i vertici fisicamente ammissibili del prodotto cartesiano $\{\text{MFU}_{\text{lo}}, \text{MFU}_{\text{hi}}\} \times \{\text{MBU}_{\text{lo}}, \text{MBU}_{\text{hi}}\} \times \{\text{PUE}_{\text{lo}}, \text{PUE}_{\text{hi}}\} \times \{\gamma \in \{0.35, 1.00\}\}$, catturando fedelmente la correlazione inversa tra durata e potenza istantanea senza moltiplicatori euristici `0.90`/`1.10`. Poiché tale banda deriva da ipotesi analitiche e non da campionamento statistico o taratura metrologica, CasualWatt impone rigorosamente:
- `uncertainty_j = None`, `standard_uncertainty_j = None`, `qualified_for_gum = False`;
- `is_statistical_confidence_interval = False`, `is_metrological_uncertainty = False`;
- `uncertainty_semantics = "analytical_scenario_envelope_non_metrological"`;
- esposizione esplicita della lista `undocumented_parameters` (curva potenza-utilizzo non calibrata, overhead host stimato, batching concorrente non osservato, latenza AllReduce TP, eventuale skew MoE/MLA).

### Y.3.5 Esempio Numerico Verificato sull'Implementazione

Interrogando il motore Python Tier 2 (`estimate_roofline_cloud_energy` / `POST /api/cloud/estimate`) per `meta-llama/Llama-3.3-70B-Instruct` su `H100_SXM` con $n_{\text{in}} = 256$, $n_{\text{out}} = 128$, $B = 1$, BF16 ($b_{\text{dtype}}=2.0$) e $\text{PUE}=1.20$ ($\text{TP}=3$ GPU determinate dal vincolo VRAM pesi + KV-cache), si ottiene:

- **Fase Prefill (compute-bound):** $\alpha_{\text{comp}} = 0.550$, $\alpha_{\text{mem}} = 0.633$, $P_{\text{node}} = 2054.13\text{ W}$ ($564.71\text{ W/GPU} + 120\text{ W host}$), $t_{\text{prefill}} = 22.20\text{ ms}$, $E_{\text{prefill}} = 54.73\text{ J}$ ($1.26\%$);
- **Fase Decode (memory-bandwidth-bound):** $\alpha_{\text{mem}} = 0.650$, $\alpha_{\text{comp}} = 0.0022$, $P_{\text{node}} = 1295.12\text{ W}$ ($311.71\text{ W/GPU} + 120\text{ W host}$), $t_{\text{decode}} = 2.769\text{ s}$, $E_{\text{decode}} = 4303.10\text{ J}$ ($98.74\%$);
- **Energia IT ($E_{\text{IT}}$):** $3631.52\text{ J}$ | **Sovraccarico Facility ($E_{\text{PUE}}$):** $726.30\text{ J}$ | **Energia Totale Modellata ($E_{\text{tot}}$):** $4357.83\text{ J}$;
- **Inviluppo di sensibilità analitico non metrologico $[E_{\min}, E_{\max}]$:** $[3113.70,\; 7260.24]\text{ J}$ (semi-ampiezza di scenario $2073.27\text{ J}$; `uncertainty_j = None`, `qualified_for_gum = False`);
- **Qualificazione e natura:** `qualification_status = "QUALIFIED"`, `estimation_nature = "analytical_roofline_model"`, `is_direct_measurement = False`.


---

## Y.4 Reimplementazione Scientifica Indipendente (*Clean-Room*) e Governance IP

Una scelta architetturale qualificante di CasualWatt V4 è privilegiare la **reimplementazione indipendente dei metodi pubblicati in letteratura** rispetto all'inclusione opaca di codice o dataset di terze parti. Ogni metodo è descritto da un record immutabile (`ScientificMethodRecord` in `casualwatt/estimators/provenance.py`) che separa: (i) riferimento bibliografico, (ii) stato di licenza di articolo, codice e dataset, (iii) note su brevetti/proprietà intellettuale, (iv) ipotesi e limiti di applicabilità.

### Y.4.1 EcoLogits (Tier 3 — `casualwatt.estimators.ecologits`)

L'adattatore `EcoloCloudEstimator` incapsula facoltativamente la libreria *EcoLogits* (`llm_impacts`, GenAI Impact) per gli 8 provider testuali supportati (`anthropic`, `azure_openai`, `cohere`, `google_genai`, `huggingface_hub`, `litellm`, `mistralai`, `openai`), introducendo in V4 quattro correzioni strutturali:
1. eliminazione del parametro `request_latency = 1.0` hardcoded: `request_latency` viene passato solo quando `duration_s` è effettivamente misurato e strettamente positivo;
2. estrazione integrale di `RangeValue(min, max)` con conversione esatta $1\text{ kWh} = 3.6 \times 10^6\text{ J}$, punto medio $\frac{E_{\min}+E_{\max}}{2}$ e semi-ampiezza $\frac{E_{\max}-E_{\min}}{2}$;
3. separazione $E_{\text{IT}} = E_{\text{tot}} / \text{PUE}$ e $E_{\text{PUE}} = E_{\text{tot}} - E_{\text{IT}}$ esclusivamente se l'oggetto `impacts` espone un PUE esplicito $\ge 1.0$ (mai fabbricato);
4. gestione *fail-closed* (`status` in `{"unavailable", "unsupported", "error"}`) senza alcuna sostituzione proxy.

### Y.4.2 SweetSpot (Tier 4 — `casualwatt.estimators.sweetspot`)

Deriva direttamente da **Pizzini Cavagna et al. (2026)** (*"SweetSpot: An Analytical Model for Predicting Energy Efficiency of LLM Inference"*, `arXiv:2602.05695v2`, DOI `10.48550/arXiv.2602.05695`, licenza **CC BY 4.0**; nessun dataset Zenodo `10.5281/zenodo.18714476` è incluso nel repository). Oltre alle equazioni di complessità FLOPs e traffico di memoria (Sez. 4.1–4.2) e all'integrazione trapezoidale (Sez. 5.1.3), il modulo implementa:

- **Modello polinomiale completo a 6 parametri (Eq. 5):**
  $$E_{\text{tot}}(n_{\text{in}}, n_{\text{out}}) = \theta_0 n_{\text{out}} + \theta_1 n_{\text{in}}^2 + \theta_2 n_{\text{out}} n_{\text{in}} + \theta_3 n_{\text{in}} + \theta_4 n_{\text{out}}^2 + \theta_5$$
  $$E_{\text{tok}}(n_{\text{in}}, n_{\text{out}}) = \frac{E_{\text{tot}}(n_{\text{in}}, n_{\text{out}})}{n_{\text{out}}} = \theta_0 + \frac{\theta_1 n_{\text{in}}^2}{n_{\text{out}}} + \theta_2 n_{\text{in}} + \frac{\theta_3 n_{\text{in}}}{n_{\text{out}}} + \theta_4 n_{\text{out}} + \frac{\theta_5}{n_{\text{out}}}$$
- **Lunghezza di output energeticamente ottima in forma chiusa (Eq. 6):**
  $$n_{\text{out}}^\ast(n_{\text{in}}) = \sqrt{\frac{\theta_1 n_{\text{in}}^2 + \theta_3 n_{\text{in}} + \theta_5}{\theta_4}} \qquad (\text{definita per } \theta_4 > 0 \text{ e numeratore} > 0)$$
- **Calibrazione autonoma in puro Python:** `fit_sweetspot_model` risolve le equazioni normali ai minimi quadrati pesati (obiettivi `relative_e_tok`, `relative_e_tot`, `absolute_e_tok`, con regolarizzazione *ridge* opzionale) tramite eliminazione gaussiana con pivoting parziale a zero dipendenze esterne. `SweetSpotEstimator` verifica automaticamente se $(n_{\text{in}}, n_{\text{out}})$ ricade nell'inviluppo di calibrazione `[n_in_min, n_in_max] × [n_out_min, n_out_max]` ed emette `WARNING:EXTRAPOLATION_OUTSIDE_CALIBRATION_DOMAIN` in caso di estrapolazione.

### Y.4.3 ML.ENERGY (`casualwatt.estimators.ml_energy`)

Reimplementazione indipendente di **Chung et al. (2025)** (*"The ML.ENERGY Benchmark: Toward Automated Inference Energy Measurement and Optimization"*, `arXiv:2505.06371v2`, DOI `10.48550/arXiv.2505.06371`; repository di riferimento sotto **Apache License 2.0** con clausola espressa di *patent grant*; nessun codice né leaderboard redistribuiti):

- **Batching sincrono / Diffusion (Eq. 1):** $E_{\text{request}} = E_{\text{batch}} / B$.
- **Contabilità in stato stazionario per *iteration-level batching* (Sez. 3.2, Eq. 2):** rilevazione automatica dell'intervallo contiguo massimo $[t_{\text{ss,start}}, t_{\text{ss,end}}]$ in cui l'occupazione del batch satura $B_{\max}$ (escludendo transitori di *ramp-up* e *ramp-down*, con ritorno *fail-closed* `None` se la saturazione non viene raggiunta) e attribuzione proporzionale ai token:
  $$\bar{e}_{\text{tok,steady}} = \frac{E_{\text{steady}}}{\text{Tokens}_{\text{steady}}}, \qquad \bar{E}_{\text{request}} = \bar{e}_{\text{tok,steady}} \cdot \frac{1}{N}\sum_{i=1}^N \text{Tokens}_{\text{request}, i}$$
- **Ottimizzazione Pareto Tempo–Energia *application-aware* (Sez. 3.3):** selezione della metrica di latenza coerente con lo SLA applicativo (TPOT per chat interattiva in streaming rispetto al tempo totale di completamento per generazione codice/batch/diffusion).

### Y.4.4 TokenPowerBench (`casualwatt.estimators.tokenpowerbench`)

Reimplementazione rigorosamente *clean-room* di **Niu et al. (2025 / AAAI '26)** (*"TokenPowerBench: Benchmarking the Power Consumption of LLM Inference"*, `arXiv:2512.03024v1`, DOI `10.48550/arXiv.2512.03024`). Poiché l'audit tramite API GitHub ha rilevato che il repository `chenxuniu/TokenPowerBench` **non presenta alcuna licenza open-source verificabile (`license = None`)**, in conformità alla politica IP di CasualWatt (`LicenseAuditStatus.UNLICENSED_DO_NOT_COPY_OR_REDISTRIBUTE`) **nessun file di codice o dataset del repository è stato letto, copiato o redistribuito**; il modulo deriva esclusivamente dalle formulazioni matematiche delle Sezioni 3–4 dell'articolo pubblicato:

- **Scomposizione temporale allineata alle fasi (Eq. 1):** $E_{\text{total}} = E_{\text{Prefill}} + E_{\text{Decode}}$, calcolata mediante integrazione trapezoidale con interpolazione lineare esatta sui confini $[t_{\text{prefill}}, t_{\text{TTFT}}, t_{\text{decode\_end}}]$ per garantire conservazione esatta dell'energia totale.
- **Scomposizione spaziale a 3 livelli (Eq. 2):** $E_{\text{total}} = E_{\text{GPU}} + E_{\text{CPU}} + E_{\text{DRAM}} + E_{\text{Others}}$, mappata sulla gerarchia `LEVEL1_ACCELERATOR` / `LEVEL2_NODE` / `LEVEL3_FACILITY` con domini disgiunti anti-doppio conteggio.
- **Squilibrio energetico multi-GPU:** calcolo del rapporto max/min, del coefficiente di variazione (CV) e dell'indice di equità di Jain $J(\mathbf{p}) = \frac{(\sum_i p_i)^2}{n \sum_i p_i^2}$ in configurazioni TP/PP.

---

## Y.5 Misura Temporale via Streaming SSE e Attribuzione dei Byte HTTP

Per superare la fusione indiscriminata tra rete, accodamento, prefill e decode, CasualWatt V4 introduce nel server proxy Express (`server.ts`) l'endpoint di streaming **`POST /api/cloud/generate-stream`** conforme a *Server-Sent Events* (SSE) per tutti gli 8 provider testuali (`gemini`, `anthropic`, `cohere`, `azure_openai`, `openai`, `mistral`, `huggingface`, `litellm`), consumato nativamente da `OllamaService.runCloudInference`.

### Y.5.1 Scomposizione Temporale (`CloudTimingBreakdown`)

Durante una richiesta in streaming avviata all'istante $t_0$:
1. $t_{\text{hdr}} = t_{\text{headers}} - t_0$ (`networkHeadersWaitMs`): tempo trascorso fino alla ricezione degli header HTTP di risposta dal server upstream (include DNS/TLS/RTT iniziale e eventuale accodamento prima dell'apertura dello stream).
2. $\text{TTFT}_{\text{E2E}} = t_{\text{first\_delta}} - t_0$ (`ttftE2eMs`): *Time To First Token* end-to-end osservato lato server proxy; include rete, accodamento e fase *prefill* remota (non separabili dal client se il provider non espone telemetria interna).
3. $\Delta t_{\text{decode}} = \max(0,\; t_{\text{end}} - t_{\text{first\_delta}})$ (`decodeDurationMs`): finestra temporale intercorrente tra il primo delta testuale e la chiusura dello stream.
4. **Throughput di decodifica in streaming (`decodeTpsStream`):** definito solo per $n_{\text{out}} > 1$ e $\Delta t_{\text{decode}} > 0$ come:
   $$\text{TPS}_{\text{decode}} = \frac{n_{\text{out}} - 1}{\Delta t_{\text{decode}} / 1000} \quad [\text{tok/s}]$$
   poiché il primo token è già emesso all'istante $t_{\text{first\_delta}}$, mentre i restanti $(n_{\text{out}} - 1)$ token misurano l'effettivo intervallo inter-token (*ITL / TPOT*) al netto della latenza iniziale di prefill e rete.
5. **Tempo di elaborazione dichiarato dal provider (`providerProcessingTimeMs`):** estratto esclusivamente quando esposto da header ufficiali (`openai-processing-ms`, `x-processing-ms`, `x-groq-processing-time`, `x-request-latency-ms`), lasciato rigorosamente `null` in assenza di tali header.

In caso di fallback non-streaming (`POST /api/cloud/generate`), `ttftE2eMs`, `decodeDurationMs` e `decodeTpsStream` rimangono esplicitamente `null` (`tpsBasis = "e2e_non_streaming"`), evitando qualsiasi ricostruzione sintetica come il vecchio split `0.2 / 0.8`.

### Y.5.2 Attribuzione Uniforme dei Byte HTTP (`HttpByteAttribution`) e Retrocompatibilità CSV V3.2

Per garantire coerenza tra tutti i provider e alimentare correttamente i profili di rete del Capitolo X (mantenendo il profilo di default `disabled -> null`), ogni chiamata cloud registra la struttura `HttpByteAttribution`:

- `requestPayloadBytes` e `responsePayloadBytes`: byte UTF-8 effettivamente inviati nel body HTTP e ricevuti dallo stream/body di risposta (`uncompressedHttpPayloadBytes = requestPayloadBytes + responsePayloadBytes`);
- `sseFramingBytes`: sovraccarico del protocollo SSE calcolato come $\max(0,\; B_{\text{stream,raw}} - B_{\text{text,UTF-8}})$;
- `headerBytes`: somma dei byte degli header HTTP inviati e ricevuti (`null` per gli SDK che non espongono gli header raw, es. Google GenAI SDK, contrassegnato `byteAttributionScope = "sdk_payload_approximation"`);
- `compressedWireBytes`: uguale a `responsePayloadBytes` se `content-encoding` è assente o `identity`, uguale a `content-length` se esposto esplicitamente su risposte compresse (`gzip`/`br`), altrimenti rigorosamente **`null`** (poiché `fetch` in Node.js decomprime trasparentemente lo stream senza esporre i byte compressi sul socket, evitando qualsiasi stima inventata del rapporto di compressione);
- `networkTransferDurationS`: durata del trasferimento passata al *Power Model* di Mytton et al. (2024) quando abilitato.

Il formato di esportazione CSV canonico preserva integralmente l'ordine e la semantica del blocco finale bloccato a 6 colonne V3.2 (`NETWORK_CSV_TAIL_COLUMNS`) con piena parità 3-way tra Python, Express e Frontend.

---

## Y.6 Omogeneità della Frontiera di Pareto (Accuracy–Coverage–ECPC)

Un risultato centrale dell'analisi comparativa tra SLM locali e LLM cloud è la valutazione del compromesso tra accuratezza su task verificati ed efficienza energetica tramite l'**Energia per Risposta Corretta** (*Energy per Correct Prediction / Answer*, ECPC):

$$\text{ECPC} = \frac{E_{\text{totale}}}{N_{\text{corrette}}} \quad [\text{J / risposta corretta}] \qquad (\text{indefinita / } \texttt{null} \text{ se } N_{\text{corrette}} = 0)$$

Tuttavia, confrontare sulla stessa frontiera di Pareto una misura fisica locale su CPU (`host_emi` / `host_rapl`), una stima modellata datacenter (`cloud_server`) e una simulazione fisica (`simulated_physics`) costituisce un errore metodologico grave, poiché le ordinate energetiche appartengono a **domini fisici, confini di sistema e statuti metrologici incommensurabili**.

In CasualWatt V4 (`casualwatt/evaluation/pareto.py`, `src/utils/energyCalculator.ts`, `src/components/ModelComparator.tsx`), ogni candidato di Pareto deve dichiarare la tupla di contesto obbligatoria a **8 campi**:

$$K = \bigl(\texttt{dataset\_id},\; \texttt{dataset\_revision},\; \texttt{split},\; \texttt{scorer\_id},\; \texttt{scorer\_version},\; \texttt{energy\_method},\; \texttt{energy\_domain},\; \texttt{execution\_target}\bigr)$$

- La funzione rigorosa `pareto_frontier` / `computeParetoFrontier` **rifiuta con errore esplicito** qualunque insieme di candidati con $|\{K_i\}| > 1$ oppure con $\text{accuracy} = 0$.
- Quando una sessione comparativa include sia modelli locali sia modelli cloud, la funzione `partitioned_pareto_frontiers` / `computePartitionedParetoFrontiers` partiziona automaticamente i candidati per chiave $K$ e costruisce **frontiere di Pareto distinte e omogenee** per ciascun contesto.

All'interno di una singola partizione omogenea $K$, un candidato $a$ domina un candidato $b$ ($a \prec b$) se e solo se:

$$\bigl(\text{ECPC}_a \le \text{ECPC}_b \;\wedge\; \text{Acc}_a \ge \text{Acc}_b \;\wedge\; \text{Cov}_a \ge \text{Cov}_b\bigr) \;\wedge\; \bigl(\text{ECPC}_a < \text{ECPC}_b \;\vee\; \text{Acc}_a > \text{Acc}_b \;\vee\; \text{Cov}_a > \text{Cov}_b\bigr)$$

---

## Y.7 Protocollo di Validazione Statistica Out-of-Sample e Copertura degli Intervalli

Per valutare scientificamente i modelli predittivi energetici senza limitarsi a errori di fitting *in-sample* potenzialmente ottimistici, il modulo `casualwatt.evaluation.metrology_validation` è stato esteso con una batteria completa di metriche di accuratezza, distorsione e copertura degli intervalli di predizione, affiancata dallo script riproducibile `casualwatt_core/scripts/validate_cloud_models.py`.

### Y.7.1 Metriche Statistiche, Omogeneità di Dominio e Livello Nominale di Copertura

Dato un insieme **omogeneo per dominio energetico** (il validatore rifiuta aggregazioni tra domini incompatibili quali `cpu_package`, `wall_plug`, `cloud_server` e `network`) di $N$ coppie fisicamente valide $(y_i, \hat{y}_i)$ con $y_i > 0$, $\hat{y}_i > 0$ ed eventuali intervalli $[L_i, U_i]$ ($0 \le L_i \le U_i$, $U_i > 0$) disponibili su $N_{\text{int}}$ campioni:

$$\text{MAE} = \frac{1}{N}\sum_{i=1}^{N} |\hat{y}_i - y_i|, \qquad \text{RMSE} = \sqrt{\frac{1}{N}\sum_{i=1}^{N} (\hat{y}_i - y_i)^2}, \qquad \text{Bias} = \frac{1}{N}\sum_{i=1}^{N} (\hat{y}_i - y_i)$$

$$\text{MAPE} = \frac{100}{N}\sum_{i=1}^{N} \frac{|\hat{y}_i - y_i|}{y_i}\;[\%], \qquad \text{sMAPE} = \frac{100}{N}\sum_{i=1}^{N} \frac{2|\hat{y}_i - y_i|}{|\hat{y}_i| + |y_i|}\;[\%], \qquad \text{MedAPE} = \operatorname{median}_{i}\!\left(\frac{100|\hat{y}_i - y_i|}{y_i}\right)\;[\%]$$

Per interpretare correttamente **PICP** (*Prediction Interval Coverage Probability*) e **MPIW** (*Mean Prediction Interval Width*), il modulo non applica più una soglia fissa $\pm 5\%$ cieca alla numerosità campionaria, ma integra esplicitamente il **livello nominale di copertura** $1 - \alpha \in (0, 1)$, il **conteggio assoluto delle osservazioni coperte** $k = \sum_{i=1}^{N_{\text{int}}} \mathbb{I}(L_i \le y_i \le U_i)$, l'**intervallo di confidenza binomiale esatto di Clopper–Pearson** al $95\%$ per PICP ($[p_{\text{lo}}, p_{\text{hi}}]$ con $p$-value binomiale bilaterale esatto per $H_0: p = 1-\alpha$) e lo **Winkler / Interval Score** (regola di scoring strettamente propria, Gneiting & Raftery 2007, Eq. 43; valori più bassi indicano migliore compromesso tra copertura e ampiezza):

$$\text{PICP} = \frac{k}{N_{\text{int}}} \in [0, 1], \qquad \text{MPIW} = \frac{1}{N_{\text{int}}}\sum_{i=1}^{N_{\text{int}}} (U_i - L_i) \quad [\text{J}]$$

$$S_\alpha(L_i, U_i; y_i) = (U_i - L_i) + \frac{2}{\alpha}(L_i - y_i)\,\mathbb{I}(y_i < L_i) + \frac{2}{\alpha}(y_i - U_i)\,\mathbb{I}(y_i > U_i) \quad [\text{J}]$$

La valutazione separa rigorosamente la **copertura osservata** (`observed_coverage_status`: `below_nominal`, `at_nominal`, `above_nominal`) dal **giudizio statistico di calibrazione** (`coverage_assessment`): `under_covering` se $p_{\text{hi}} < 1-\alpha$, `over_conservative` se $p_{\text{lo}} > 1-\alpha$, `well_calibrated` solo se $1-\alpha \in [p_{\text{lo}}, p_{\text{hi}}]$ con ampiezza dell'IC $\le 0.10$, `consistent_with_nominal_limited_power` per ampiezza in $(0.10, 0.25]$ e `insufficient_sample_evidence` per ampiezza $> 0.25$ (ad es. $5/5$ coperti genera IC $[0.4782, 1.0000]$, ben diverso da $5000/5000$ con IC $[0.9993, 1.0000]$).

### Y.7.2 Separazione tra Calibrazione, Validazione Interna Raggruppata e Generalizzazione su Hardware Indipendente

Per prevenire *data leakage* tra campioni correlati (stessa sessione, hardware, modello, workload o configurazione sperimentale), `cross_validate_grouped` e `evaluate_independent_hardware_generalization` mantengono tre regimi epistemici rigorosamente distinti (`ValidationScope`):
1. **Calibrazione (*in-sample*):** addestramento e valutazione sullo stesso insieme.
2. **Validazione interna raggruppata (`internal_grouped_cv`):** *GroupKFold* deterministico bilanciato guidato dall'obiettivo di validazione esplicito (`GroupingObjective`: `by_session`, `by_hardware`, `by_model`, `by_workload`, `by_configuration`). Quando vengono imposti vincoli simultanei su più dimensioni, i gruppi non sono costruiti concatenando chiavi composite (che lascerebbero trapelare singoli fattori condivisi fra fold), bensì come **componenti connesse** tramite *Union-Find* sul grafo di tutte le relazioni condivise tra campioni. Ogni esecuzione applica un audit per singolo campo che distingue esplicitamente `audited_disjoint_fields` (campi verificati disgiunti fra train e test) da `overlapping_metadata_fields` (metadati non vincolati che compaiono in più fold), impedendo a una CV intra-hardware per sessione di presentarsi impropriamente come generalizzazione cross-hardware.
3. **Generalizzazione su hardware indipendente (`independent_hardware_generalization`):** addestramento su un insieme di acceleratori $H_{\text{train}}$ e valutazione su hardware mai osservati $H_{\text{test}}$ con verifica strutturale $H_{\text{train}} \cap H_{\text{test}} = \emptyset$.

### Y.7.3 Verifica Numerica Riproducibile e Quarantena delle Osservazioni Singolo-Host

Eseguendo `python3 casualwatt_core/scripts/validate_cloud_models.py` (seed deterministico `20260401` / `20260402` / `20260409`), la pipeline produce i seguenti risultati:

| Esperimento di verifica (`validate_cloud_models.py`) | Ambito (`ValidationScope`) | MAPE [%] | Coperti ($k/N$) | PICP [IC 95% CP] | Giudizio Calibrazione | MPIW [J] | Winkler Score [J] |
| :--- | :--- | :---: | :---: | :---: | :--- | :---: | :---: |
| SweetSpot Eq. (5) — Calibrazione H100 | `in_sample_calibration` (sweep sintetico) | 1.3748 | 29/30 | 0.9667 [0.8278, 0.9992] | `consistent_with_nominal_limited_power` | 11.8218 | 12.2671 |
| SweetSpot Eq. (5) — CV Raggruppata (6 gruppi) | `internal_grouped_cv` (zero leakage) | 1.6520 | 27/30 | 0.9000 [0.7347, 0.9789] | `consistent_with_nominal_limited_power` | 10.7125 | 19.5002 |
| SweetSpot Eq. (5) — Trasferimento H100 $\to$ A100 | `independent_hardware_generalization` | 18.0320 | 0/30 | 0.0000 [0.0000, 0.1157] | `under_covering` | 11.8218 | 834.7893 |
| Roofline Phase/MoE — Inviluppo di scenario | Controllo inviluppo non statistico (H100/A100/L40S) | 17.5267 | 5/5 | 1.0000 [0.4782, 1.0000] | `nominal_coverage_unspecified` | 1468.8530 | `null` |

> **Nota critica sull'interpretazione scientifica:** il contrasto tra la CV interna raggruppata (MAPE $1.65\%$, PICP $0.90$, Winkler Score $19.50\text{ J}$) e il trasferimento su hardware indipendente A100 (MAPE $18.03\%$, PICP $0.00$, Winkler Score $834.79\text{ J}$) dimostra quantitativamente perché la validazione interna non possa mai sostituire la generalizzazione cross-hardware e perché lo Winkler Score penalizzi severamente gli intervalli mal calibrati. I risultati derivano da sweep sintetici controllati per verificare la pipeline e **non** sostituiscono misure fisiche di data center; l'osservazione esplorativa locale su singolo host Windows 11 Intel EMI ($\approx 799.63\text{ J}$ su $960\text{ token}$) rimane segregata come **`PRELIMINARY_SINGLE_HOST_NON_GENERALIZABLE_OBSERVATION`** (`included_in_cross_validation = False`).

---

## Y.8 Verifica Ingegneristica, Limiti Metodologici Residui e Sviluppi Futuri

### Y.8.1 Verifica Multi-Stack e Riproducibilità

L'intera implementazione di CasualWatt V4 è stata verificata mediante test automatizzati deterministici distribuiti lungo tutti i livelli dell'architettura:
- **Core Python (`casualwatt_core/tests`):** 65 test unitari (`unittest`) dedicati al consolidamento V4 (estesi successivamente a **77 test** con la suite per fase `test_phase_measurement.py` del **Capitolo Z**, fino a **86 test complessivi** includendo il gate di stabilità operativa $\text{CV} \le 10\%$ / $\text{Deriva} \le 15\%$ sui sensori interni non tarati GUM e la compatibilità retroattiva dei report tesi) che coprono i contratti hardware EMI/RAPL/NVML/AMD-SMI/PawnIO, baseline con correzione Newey-West HAC sulla funzione d'influenza del segno della mediana (prewhitening AR(1) di Andrews–Monahan), verifica separata dell'autocorrelazione intra-finestra e inter-blocco (con copertura empirica verificata via Monte Carlo su AR(1), rumore i.i.d. a uguale marginale, blocchi autocorrelati e segnali quantizzati con MAD nullo) e drift relativo vero su basse potenze, gating P4.12 con limiti conservativi inclusivi, propagazione GUM duale, profili di rete V3.2, correttezza di `EcoloCloudEstimator`, omogeneità 8-campi e partizionamento di Pareto, equazioni dei metodi clean-room (SweetSpot, ML.ENERGY, TokenPowerBench), validazione input/output uniforme con verifica delle identità fisiche di conservazione ($E_{\text{total}}=E_{\text{IT}}\cdot\text{PUE}$, $E_{\text{PUE}}=E_{\text{total}}-E_{\text{IT}}$, $E_{\text{prefill}}+E_{\text{decode}}=E_{\text{total}}$) e cascata Tier 1–5 del `CloudEnergyOrchestrator`, CLI `cloud-estimate`, omogeneità di dominio, IC binomiale esatto di Clopper–Pearson per PICP, calibrazione dipendente dalla numerosità campionaria, Winkler / Interval Score, CV raggruppata per componenti connesse (Union-Find) con audit per singolo campo e generalizzazione su hardware indipendente.
- **Valutazione e Contratti TypeScript/Express (`scripts/test_evaluation_methods.ts`, `scripts/test_server_and_contracts.ts`):** 13 gruppi di test di valutazione (incluso il Gruppo 13 di rigorosità V4 fail-closed) e test end-to-end sui contratti Python$\leftrightarrow$Express$\leftrightarrow$Frontend (endpoint `/api/cloud/estimate`, `/api/cloud/generate-stream`, parità 3-way dei CSV V3.2 e validazione input).
- **Compilazione e Type-Checking:** superamento completo di `tsc --noEmit` e build di produzione Vite (`npm run build`).

### Y.8.2 Limiti Metodologici Residui

In aderenza ai principi di trasparenza scientifica, si documentano i principali limiti che rimangono strutturalmente aperti nel contesto dell'inferenza cloud osservata lato client:
1. **Modelli proprietari *closed-weight*:** finché i provider cloud non espongono telemetria energetica verificata o metadati architetturali e hardware per richiesta, nessuna metodologia client-side può ridurre l'incertezza oltre i confini parametrici (Tier 3 EcoLogits) o lo stato onesto `UNAVAILABLE` (Tier 5).
2. **Effetto del *continuous batching* multi-tenant:** in un servizio API condiviso, il fattore di batch effettivo $B$ concorrente sul server varia dinamicamente e non è osservabile dal singolo utente; il modello Roofline adotta $B=1$ come riferimento conservativo a singola richiesta, esponendo `batch_size` come parametro esplicito per analisi di sensibilità.
3. **Popolamento empirico del Tier 1:** l'infrastruttura di lookup calibrato Tier 1 è pronta e verificata, ma volutamente priva di dataset esterni non verificati; il suo popolamento richiede campagne sperimentali riproducibili su nodi strumentati (NVML/DCGM + RAPL + PDU) con protocollo di validazione out-of-sample.
4. **Costi economici API vs costo elettrico:** CasualWatt V4 separa esplicitamente il costo dell'energia elettrica all'ingrosso dal prezzo commerciale delle API cloud (espresso in USD per milione di token), lasciando `cost = null` per i run cloud finché non viene fornito un tariffario API esplicito e versionato.

---

## Y.9 Riferimenti Bibliografici e Fonti Primarie

1. **Pizzini Cavagna, H., Proia, A., Madella, G., Esposito, G. B., Antici, F., Cesarini, D., Kiziltan, Z., & Bartolini, A. (2026).** *SweetSpot: An Analytical Model for Predicting Energy Efficiency of LLM Inference.* arXiv preprint `arXiv:2602.05695v2`, DOI: `10.48550/arXiv.2602.05695` (Licenza CC BY 4.0).
2. **Chung, J.-W., Ma, J. J., Wu, R., Liu, J., Kweon, O. J., Xia, Y., Wu, Z., & Chowdhury, M. (2025).** *The ML.ENERGY Benchmark: Toward Automated Inference Energy Measurement and Optimization.* arXiv preprint `arXiv:2505.06371v2`, DOI: `10.48550/arXiv.2505.06371`.
3. **Niu, C., Zhang, W., Li, J., Zhao, Y., Wang, T., Wang, X., & Chen, Y. (2025 / AAAI '26).** *TokenPowerBench: Benchmarking the Power Consumption of LLM Inference.* arXiv preprint `arXiv:2512.03024v1`, DOI: `10.48550/arXiv.2512.03024`.
4. **Williams, S., Waterman, A., & Patterson, D. (2009).** *Roofline: An Insightful Visual Performance Model for Multicore Architectures.* Communications of the ACM, 52(4), 65–76, DOI: `10.1145/1498765.1498785`.
5. **GenAI Impact (2024–2025).** *EcoLogits: Evaluating the Environmental Impacts of Generative AI Inference.* Documentazione metodologica ufficiale `llm_impacts` (https://ecologits.ai).
6. **JCGM 100:2008 (GUM).** *Evaluation of Measurement Data — Guide to the Expression of Uncertainty in Measurement.* Joint Committee for Guides in Metrology (BIPM).
7. **Jiang, A. Q., Sablayrolles, A., Roux, A., et al. (2024).** *Mixtral of Experts.* arXiv preprint `arXiv:2401.04088`.
8. **DeepSeek-AI (2024).** *DeepSeek-V3 Technical Report.* arXiv preprint `arXiv:2412.19437`.
9. **Meta AI (2024).** *Llama 3.1 8B Instruct & Llama 3.3 70B Instruct — Model Cards and `config.json` Specifications.* Hugging Face Hub.
10. **Qwen Team (2024).** *Qwen2.5-7B-Instruct — Model Card and `config.json` Specification.* Hugging Face Hub.
11. **NVIDIA Corporation (2021–2024).** *NVIDIA A100 Tensor Core GPU Datasheet (2021)*; *NVIDIA H100 Tensor Core GPU Architecture Whitepaper & Datasheet (2023)*; *NVIDIA L40S GPU Datasheet (2023)*; *NVIDIA H200 Tensor Core GPU Datasheet (2024)*.
12. **Mytton, D., Lundén, D., & Malmodin, J. (2024).** *Network energy intensity and power-time modelling for digital services.* Journal of Industrial Ecology, 28(4), 966–980, DOI: `10.1111/jiec.13512`.
13. **Malmodin, J., Lövehagen, N., Bergmark, P., & Lundén, D. (2024).** *ICT sector electricity consumption and greenhouse gas emissions — 2020 outcome.* Telecommunications Policy, 48(3), DOI: `10.1016/j.telpol.2023.102701`.
14. **The Carbon Trust & DIMPACT (2021).** *Carbon Impact of Video Streaming.* White Paper (giugno 2021), con riferimenti ai dati mobili di **Pihkola, H., Hongisto, M., Apilo, O., & Lasanen, M. (2018)**, *Sustainability*, 10(7):2494, DOI: `10.3390/su10072494`.
15. **Aslan, J., Mayers, K., Koomey, J. G., & France, C. (2018).** *Electricity Intensity of Internet Data Transmission: Untangling the Estimates.* Journal of Industrial Ecology, 22(4), 785–798, DOI: `10.1111/jiec.12630`.
16. **Baliga, J., Ayre, R. W. A., Hinton, K., & Tucker, R. S. (2011).** *Green Cloud Computing: Balancing Energy in Processing, Storage, and Transport.* Proceedings of the IEEE, 99(1), 149–167, DOI: `10.1109/JPROC.2010.2060451`.
