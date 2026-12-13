# Relazione Tecnico-Scientifica — Seconda Parte: Audit di MUDILab, Ground Truth Certificata e Confronto Architetturale (LLM Tool-Calling vs Orchestrazione Python)

**Progetto**: CasualWatt × MUDILab (System Under Test)  
**Data redazione iniziale**: 8 dicembre 2026  
**Confine architetturale**: `casualwatt_core` rimane uno strumento di misura metrologica completamente indipendente e agnostico rispetto al SUT; MUDILab è isolato in `mudilab_sut/` e invocato esclusivamente come workload black-box (verificato dal test automatico `test_casualwatt_core_excludes_mudilab_and_pyagrum`).

---

## 1. Contesto e Obiettivi della Seconda Parte

Nella prima parte del progetto è stato costruito e validato **CasualWatt**, un framework metrologico modulare per la misura rigorosa del consumo energetico (gross, incrementale con baseline pre/post `baseline-v2`, qualità del segnale a 5 stati → 3 badge UI, proxy cloud EcoLogits e calcolo dell'**ECPC — Energy Cost per Correct Answer**).

Nella seconda parte del progetto applichiamo CasualWatt a un caso di studio reale e complesso: **MUDILab**, una pipeline multi-agente di inferenza causale su reti Bayesiane sviluppata dal laboratorio MUDiLab (Università degli Studi di Milano-Bicocca). Gli obiettivi scientifici sono quattro:

1. **Audit completo dei materiali pregressi**: analizzare sistematicamente i 6 file originali del professore (`Mudilab_originale/`), i 321 run storici raccolti su Google Drive e le diverse iterazioni sperimentali (`MUDILabV`, `MUDIq2`, `MUDILAB_run`).
2. **Emendamento tracciato dei difetti originali**: documentare e risolvere i 7 bug strutturali dei file originali mantenendo intatto l'archivio di riferimento (vedi `mudilab_sut/docs/REGISTRO_PROBLEMI_E_MODIFICHE_ORIGINALI.md`).
3. **Certificazione di una batteria di test con ground truth sicura e multi-rete**: superare le ambiguità delle vecchie 9–12 query manuali mediante oracoli matematici esatti verificati, reti perturbate anti-memorizzazione e generalizzazione multi-dominio (*Insurance*, *Asia*, *Sachs* + importatore di dataset esterni).
4. **Confronto architetturale controllato (Track A vs Track B)**: rispondere sperimentalmente alla domanda chiave di tesi: *su modelli LLM locali e cloud, conviene lasciare che il modello invochi direttamente i tool causali (**Track A**) oppure far orchestrare deterministicamente la chiamata ai tool a Python (**Track B**), misurando accuratezza, latenza ed ECPC (J/corretta)?*

---

## 2. Audit Empirico dei 321 Run Storici (Google Drive)

L'analisi dei 321 record JSON storici raccolti su `b_composta` (81 righe sullo split `dev` + 240 righe sullo split `held-out`, 80 task × 3 ripetizioni, con modello locale `llama3.2:3b` e telemetria energetica hardware) fornisce la baseline quantitativa da cui partire.

### 2.1 Risultati Aggregati per Split e per Ramo Causale

| Ramo / Aggregato | `dev` (n=81) | `held-out` (n=240) | Totale (n=321) | Accuratezza | ECPC Storico (J/corretta) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Totale `b_composta`** | 32 / 81 (39,5%) | 77 / 240 (32,1%) | **109 / 321** | **34,0%** | **915,75 J** |
| `cond_prob` (`backward_reasoning`) | 12 / 21 (57,1%) | 27 / 60 (45,0%) | 39 / 81 | 48,1% | 522,83 J |
| `inter` (`intervention`) | 7 / 20 (35,0%) | 17 / 60 (28,3%) | 24 / 80 | 30,0% | 865,93 J |
| `counterfactual` | 11 / 20 (55,0%) | 15 / 60 (25,0%) | 26 / 80 | 32,5% | 1.119,58 J |
| `coherence` | 2 / 20 (10,0%) | 18 / 60 (30,0%) | 20 / 80 | 25,0% | 1.476,75 J |

L'energia complessiva spesa sui 240 run `held-out` è pari a **74.299,5 J** (circa **99.817 J** sull'intera batteria di 321 run). Poiché l'ECPC imputa l'energia anche dei run falliti al numeratore, la bassa accuratezza (34,0%) quasi triplica il costo energetico per risposta utile rispetto al costo di una singola inferenza corretta (~310 J).

### 2.2 Scomposizione per Fase e Tassonomia dei 212 Errori

La diagnostica fase per fase sui 321 run evidenzia un collo di bottiglia nettissimo:

- **Classificazione (`label_ok`)**: **321 / 321 (100,0%)**. Una volta aggiunte al prompt le regole di forma con un esempio per classe, l'instradamento verso i 4 rami è completamente risolto.
- **Motore di calcolo (`pyAgrum`)**: **109 / 109 (100,0%)** ogni volta che la traduzione è corretta.
- **Traduzione / Grounding (`mappatura_ok`)**: **109 / 321 (34,0%)** — **il 100% degli errori complessivi (212/212) ha origine nella fase di traduzione/grounding**:
  1. **124 fallimenti bloccati dal gate pre-tool (58,5% degli errori)**:
     - *Rifiuto per citazione letterale mancante* (**54 casi sull'held-out**, 33,1% degli errori held-out): il gate `controllo_traduzione` scartava l'estrazione se la sottostringa `citazione` non compariva verbatim nella query, generando numerosi falsi negativi.
     - *Stato espresso in linguaggio naturale invece dello stato BIF canonico* (**42 casi sull'held-out**, 25,8%): es. `'fifty thousand dollars'` invece di `'FiftyThou'`, oppure `'working-class'` invece di `'Prole'`.
     - *Evidenze insufficienti o altri controlli formali* (**6 casi sull'held-out**, 3,7%).
  2. **88 fallimenti silenziosi oltre il gate (41,5% degli errori; 61 sull'held-out)**:
     - Il modello ha prodotto variabili e stati sintatticamente presenti nel grafo (superando quindi il gate), ma semanticamente sbagliati — tipicamente scambiando coppie affini (`Accident` vs `ThisCarDam`, `DrivQuality` vs `DrivingSkill`, `ThisCarCost` vs `PropCost`/`MedCost`) oppure invertendo evidenza e target. In questi casi il tool restituisce un numero plausibile ma errato.

### 2.3 Analisi della Divergenza tra i Due Valutatori Storici (3 novembre 2026)

Il confronto storico `CONFRONTO_VALUTATORI_20261103.md` aveva rilevato uno scarto apparentemente inspiegabile tra il valutatore pubblicato (**109/321 = 34,0%**, `915,75 J/corretta`) e il ramo hardened `mudilab_adapter.py` (**0/321** in modalità `nessuno`/`dizionario`, **90/321 = 28,0%** in modalità `passi`). L'audit chiarisce definitivamente le due cause puramente implementative:

1. **Incompatibilità di schema su `tool_calls`**: i 321 JSON registravano l'invocazione del tool dentro `steps`, mentre il nuovo adattatore si aspettava un campo `tool_calls` dedicato (azzerando tutti i verdetti se non mappato).
2. **Bug di matching letterale sulle 19 righe `coherence` negative**: il dataset usa l'etichetta `non_compatibile` mentre il tool stampa `"Evidences are NOT strongly compatible..."`; il controllo letterale del ramo hardened falliva su tutte le 19 righe corrette della classe negativa (passando da 20/80 a 1/80 su `coherence`).

Nel nuovo valutatore unificato (`mudilab_sut/fixed_core/evaluator.py`) entrambi i difetti sono eliminati alla radice: `tool_calls` ha uno schema normalizzato unico (`caller: "llm" | "python"`) e `normalize_coherence_decision()` gestisce esplicitamente prima le forme negate inglesi/italiane e poi quelle affermative.

---

## 3. Valutazione Critica delle Versioni Precedenti (Drive e GitHub)

L'inventario dei materiali recuperati da `SystemOutlier/casualwatt` e Google Drive permette di distinguere ciò che ha valore metodologico duraturo da ciò che era esplorativo:

| Cartella / Versione Storica | Ruolo Originario | Utilità nella Nuova Architettura | Decisione |
| :--- | :--- | :--- | :--- |
| `Mudilab_originale/` (Drive) | 6 file originali del professore | **Alta (riferimento immutabile)**: base di confronto per il registro bug e la tesi | **Conservata intatta** in `mudilab_sut/original_ref/` |
| `MUDILAB_run/benchmark/` | Generatore 161 query + BIF perturbato + oracolo `pyAgrum` | **Molto alta**: ground truth matematica anti-contaminazione e anti-degenerazione | **Integrata e certificata** (161/161 verificata) |
| `MUDILAB_run/consegna/` e `MUDILAB_correzioni/` | Prime patch manuali ai bug dei file originali | **Media**: utile come base storica, ma ancora legata al vecchio trasporto `/v1` e al gate citazioni | **Superata** da `mudilab_sut/fixed_core/` con registro bug completo |
| `MUDILAB_run/varianti/` (`b_base`..`b_composta`) | 6 esperimenti incrementali solo su Via B | **Media (diagnostica)**: dimostra l'efficacia di esempi classificatore e schema, ma non testa equamente Via A | **Razionalizzata** in 5 strategie ortogonali `A1..A2` vs `B1..B3` |
| `MUDILabV/` e `MUDIq2/` (Drive) | Prime prove su 9–12 query manuali + giudice semantico | **Bassa (storica)**: 8/12 query ambigue (`review`), superate dal benchmark deterministico | **Non importate** (solo documentate qui) |
| 321 JSON grezzi in `risultati_misura/` | Log delle corse del 01–02/11/2026 | **Solo aggregato baseline**: troppo pesanti e legati a schema precedente | **Esclusi dal repo**; riepilogo verificato incorporato come baseline storica |

---

## 4. Metodologia della Batteria di Test con Ground Truth Certificata

Per condurre test statisticamente robusti e difendibili in tesi, la batteria è costruita su **4 garanzie formali**:

1. **Oracolo Matematico Esatto Indipendente dalla Pipeline LLM**:
   - `cond_prob`: inferenza esatta $P(Y=y \mid \mathbf{E}=\mathbf{e})$.
   - `inter`: mutilazione strutturale del grafo $\mathcal{G}_{\overline{X}}$ (rimozione degli archi entranti in $X$ e fissaggio $X=x$) per ottenere $P(Y=y \mid \text{do}(X=x))$.
   - `coherence`: $P(Y=y \mid \mathbf{E}=\mathbf{e})$ confrontata con la soglia $0{,}60$, scartando i casi ambigui entro $\pm 0{,}01$ dalla soglia.
   - `counterfactual`: bound di Tian–Pearl (2000) su cause binarie con esclusione di intervalli degeneri ($\text{upper} - \text{lower} \le 0{,}0005$).
2. **Cross-Check Dual-Engine (`pyAgrum` ↔ `Exact-VE`)**: il motore causale pure-Python/TS di `mudilab_sut` è stato validato su **tutte le 161 righe** di `benchmark_161.csv` (generate in precedenza con `pyAgrum`), ottenendo **161/161 corrispondenze esatte** (scarto massimo $< 10^{-6}$ sulle 121 query probabilistiche e entro $\le 5 \times 10^{-5}$, ossia mezzo ULP dell'arrotondamento CSV a 4 cifre, sulle 40 query controfattuali).
3. **Anti-Memorizzazione (Reti Base + Reti Perturbate)**: ogni rete dispone di una gemella topologicamente identica le cui CPT sono ricampionate da una $\text{Dirichlet}(1)$ con seed fisso. Un modello che rispondesse a memoria sul classico grafo *Insurance* del libro fallirebbe sulla gemella perturbata, rendendo osservabile l'effettivo utilizzo del tool.
4. **Generalizzazione Multi-Dominio + Certificatore Esterno**:
   - **Suite 1 — Insurance Core (161 query, 27 nodi, 52 archi)**: continuità diretta con il caso di studio del professore e con la baseline storica.
   - **Suite 2 — Asia (`bnlearn`, 8 nodi, 8 archi, dominio medico, 24 query base + perturbata)**: verifica su grafo compatto con variabili binarie.
   - **Suite 3 — Sachs (`bnlearn`, 11 nodi, 17 archi, segnalazione cellulare, 24 query base + perturbata)**: verifica su dominio biologico con stati ordinali (`LOW`/`AVG`/`HIGH`).
   - **Suite 4 — Importatore & Certificatore Online**: consente di caricare qualsiasi file `.bif` o batteria `.csv`/`.json` reperita online; prima dell'esecuzione verifica automaticamente aciclicità del DAG, validità delle CPT ($\sum p = 1 \pm 10^{-4}$), hash SHA-256 e ricalcolo esatto dell'oracolo (`CERTIFIED` / `NEEDS_REVIEW`).

---

## 5. Disegno Sperimentale: Track A (LLM Tool-Calling) vs Track B (Orchestrazione Python)

Nei test preliminari di ottobre (`SINTESI_invocazione_tool.txt`), il tool-calling del modello aveva ottenuto 0/15 run validi su modelli locali $\le 8\text{B}$, ma quel risultato era **confuso da tre artefatti esterni**: `read_graph(path)` senza default (14/15 fallimenti), `eval(features)` fragile e il bug del trasporto `/v1` su Ollama. Per un confronto scientificamente equo, definiamo **5 strategie ortogonali** sullo stesso oracolo e sullo stesso layer energetico CasualWatt:

| ID Strategia | Track | Chi Chiama il Tool | Passi LLM | Scopo Sperimentale |
| :--- | :---: | :---: | :---: | :--- |
| **`A1_llm_tools_fixed`** | **Track A** | **Modello (LLM)** | 1–3 turni (`/api/chat` nativo) | Baseline equa del tool-calling nativo dopo la sola correzione delle firme (`read_graph()`, `cau_inference` tipizzato). |
| **`A2_llm_tools_typed`** | **Track A** | **Modello (LLM)** | 1–3 turni (`/api/chat` nativo) | Massimo potenziale del tool-calling guidato dal modello: aggiunge catalogo compatto dei nodi BIF e regole di disambiguazione. |
| **`B1_py_number_only`** | **Track B** | **Python** | 2 passi (Classifica + Estrai JSON) | Massimo rendimento energetico (ECPC minimo): normalizzatore canonico senza gate fragile + calcolo deterministico, zero prosa. |
| **`B2_py_explained`** | **Track B** | **Python** | 3 passi (B1 + Spiegazione causale) | Isola esattamente il costo energetico marginale della prosa esplicativa ($\Delta\text{ECPC} = \text{ECPC}_{B2} - \text{ECPC}_{B1}$). |
| **`B3_py_single_pass`** | **Track B** | **Python** | 1 passo (+ max 1 auto-repair tracciato) | Verifica se comprimere classificazione ed estrazione in un'unica chiamata riduce ulteriormente latenza ed energia a parità di accuratezza. |

### Regole di Rigore Sperimentale
- **Zero fallback silenziosi**: se in Track A il modello non emette alcuna tool call verso `cau_inference`, il run viene marcato `tool_not_called` (mai convertito silenziosamente in Track B) e la sua energia resta conteggiata nell'ECPC.
- **Tracciabilità delle normalizzazioni**: ogni conversione lessicale applicata dal normalizzatore canonico (es. `"fifty thousand dollars"` $\rightarrow$ `"FiftyThou"`) viene registrata nel campo `adjustments`, permettendo di distinguere in tesi l'accuratezza *raw* da quella *normalizzata*.
- **Metriche riportate**: accuratezza per ramo con **intervallo di confidenza Wilson 95%**, confronto accoppiato **McNemar esatto** tra coppie di strategie sugli stessi task, **ECPC lordo e incrementale (J/corretta)**, energia media per tentativo e **frontiera di Pareto non-dominata**.

---

## 6. Modello per le Nuove Campagne Sperimentali (In Corso)

Le campagne lanciate dalla vista **MUDILab SUT** di CasualWatt o tramite CLI (`python3 -m mudilab_sut.strategies.runner`) producono report JSON/CSV/LaTeX direttamente confrontabili con la baseline storica (`b_composta`: 34,0%, 915,75 J/corretta):

| Campagna / Modello | Strategia | Suite Certificata | Accuratezza (Wilson 95% CI) | Tool-Call Rate | Energia Media (J) | ECPC (J/corretta) | $\Delta$ vs Baseline 321 |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| *Baseline Storica (Drive)* | `b_composta` (legacy) | Insurance (321 run) | 34,0% [29,0% – 39,3%] | 61,4% (197/321) | 311,0 J | 915,75 J | *Riferimento* |
| *Nuova Campagna 1* | `A2_llm_tools_typed` | Insurance / Asia / Sachs | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da calcolare)* |
| *Nuova Campagna 2* | `B1_py_number_only` | Insurance / Asia / Sachs | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da calcolare)* |
| *Nuova Campagna 3* | `B2_py_explained` | Insurance / Asia / Sachs | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da calcolare)* |
| *Nuova Campagna 4* | `B3_py_single_pass` | Insurance / Asia / Sachs | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da acquisire)* | *(da calcolare)* |

---

## 7. Deep Research Neuro-Simbolica (2024–2026), Analisi Empirica degli Errori Residui e Strategie Evolute (`B4`, `B5`, `B6`)

Le prime campagne live multi-modello su *Insurance* (base + perturbata) eseguite con `B3_py_single_pass` e con la strategia di code-generation `B4_py_pgmpy_codegen` hanno fornito un riscontro empirico cruciale: il problema della sintassi di chiamata ai tool è ormai risolto, mentre il collo di bottiglia residuo su modelli piccoli e medi è **puramente semantico-strutturale** e **dipendente dal budget di decodifica**.

### 7.1 Classifica Empirica Attuale su `B3_py_single_pass` e Diagnostica degli Errori Residui

**Modelli locali — Misura hardware diretta Intel RAPL (`VALID`):**

| Modello | Ambiente | Esiti (`B3`) | Accuratezza | Energia Media (RAPL) | ECPC (J/corretta) | Errori Residui Osservati |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `qwen3:14b` | Locale (Ollama) | 12 / 12 | **100,0%** | 620,2 J | **620,2 J** | Nessuno |
| `qwen3.5:4b` | Locale (Ollama) | 14 / 16 | **87,5%** | 383,3 J | **438,0 J** | 2 errori (`COH02` sostituzione lessicale; `CF02` inversione fattuale/ipotetico) |
| `nemotron-3-nano:4b` | Locale (Ollama) | 10 / 12 | **83,3%** | 701,3 J | **841,6 J** | 2 errori (`CF01`, `CF17`: entrambi inversione fattuale/ipotetico) |
| `qwen3-vl:8b` | Locale (Ollama) | 0 / 3 (+1 timeout) | **0,0%** | 4.411 J | — | Esaurimento token in `<think>` (`done_reason=length`, output JSON vuoto) |

**Modelli cloud — Stima analitica fisica Roofline Tier-2 (`UNCERTAIN`, H100 SXM5, `PUE = 1,20`, calcolata sui token reali registrati):**

| Modello | Provider | Esiti (`B3`) | Accuratezza | Token (in / out) | ECPC Roofline (`b=16` / `b=1`) | Errori Residui Osservati |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `command-a-03-2025` (111B denso) | Cloud (Cohere) | 16 / 16 | **100,0%** | 1.533 / 50 | **601,3 J** / 3.075,5 J | Nessuno |
| `nemotron-3.5-super-vl-120b` (MoE 12,7B att.) | Cloud (NVIDIA) | 12 / 12 | **100,0%** | 1.061 / 830 | **865,3 J** / 2.574,2 J | Nessuno |
| `nemotron-3.5-lightning-30b` (MoE 3,5B att.) | Cloud (NVIDIA) | 11 / 12 | **91,7%** | 1.195 / 2.452 | **817,7 J** / 2.322,4 J | 1 solo errore (`CF01`: inversione fattuale/ipotetico) |
| `glm-5.3-flash` | Cloud (NVIDIA) | 11 / 12 | **91,7%** | 1.012 / 299 | *n.d. (arch. non divulgata)* | 1 solo errore (`CF17`: inversione fattuale/ipotetico) |
| `command-r7b-12-2024` (8B denso) | Cloud (Cohere) | 13 / 16 | **81,3%** | 1.772 / 51 | **64,5 J** / 292,3 J | 3 errori di grounding/controfattuale |

> **Nota metrologica**: i valori locali derivano da contatori hardware diretti Intel EMI/RAPL (`VALID`), mentre i valori cloud sono stime analitiche modellate **Roofline Tier-2** (`UNCERTAIN`, `is_direct_measurement = false`) derivate dai `config.json` ufficiali open-weight e dai datasheet NVIDIA H100 SXM5; per i modelli a pesi chiusi (`glm-5.3-flash`) il sistema applica la politica *fail-closed* senza stimare parametri non verificati.

Dall'analisi forense dei log JSON emergono **tre evidenze strutturali nette**:

1. **Dominanza dell'errore controfattuale (inversione fattuale vs ipotetico)**: il **100% degli errori residui** di `nemotron-3.5-lightning-30b` (`CF01`), `glm-5.3-flash` (`CF17`) e `nemotron-3-nano:4b` (`CF01`, `CF17`), e il 50% di quelli di `qwen3.5:4b` (`CF02`), condivide la stessa causa radice: nella convenzione Tian–Pearl PNS adottata da MUDILab, il campo `input` deve contenere lo **stato fattuale osservato** (es. *"We observed that the car has an airbag (`Airbag=True`). Would the outcome have differed if it did not?"*), ma i modelli piccoli e medi estraggono spesso lo **stato ipotetico negato** (`Airbag=False`).
2. **Sostituzione semantica su nodi lessicalmente espliciti (`COH02`)**: in query con 3 clausole di evidenza (es. *"not a good student, antilock braking system, adult"*), gli SLM tendono a sostituire un nodo diretto (`GoodStudent=False`) con un nodo concettualmente vicino (`DrivingSkill=SubStandard`), superando i controlli sintattici ma producendo un `grounding_wrong_mapping` silenzioso.
3. **Limiti della Code-Generation libera (`B4_py_pgmpy_codegen`) su SLM locali**: nei test preliminari, chiedere a un SLM da 4B di generare codice Python `pgmpy` libero aumenta lo spazio d'azione sintattico (import, nomi metodi, parametri `VariableElimination`/`CausalInference`), incrementa la lunghezza del completamento (peggiorando latenza ed energia) e introduce errori di esecuzione (`codegen_syntax_error`, `codegen_runtime_error`) assenti nelle strategie a estrazione strutturata compatta. Il confronto sperimentale tra `B3` e `B4` resta comunque prezioso in tesi come prova empirica del principio *Minimal-Interface Neuro-Symbolic Offloading*: più stretta e deterministica è l'interfaccia tra LLM e solver simbolico, minore è la varianza di errore e minore è l'ECPC.

### 7.2 Sintesi della Letteratura Neuro-Simbolica ed Energy-Aware (2023–2026)

Una revisione mirata della letteratura *peer-reviewed* recente su *structured extraction*, *schema-linking*, *constrained decoding*, *self-correction* e *green LLM inference* (approfondita e sottoposta ad audit critico in `docs/Ricerca_Ottimizzazione_SLM_Pipeline_B5_Audit.md`) identifica cinque pilastri architetturali direttamente applicabili a MUDILab senza violare il perimetro black-box:

1. **Constrained Decoding via Grammatiche GBNF / `llguidance` e Reasoning-First Key Ordering**: Geng et al. (*EMNLP 2023*) dimostrano che il *Grammar-Constrained Decoding* (GCD) elimina strutturalmente le allucinazioni di entità fuori ontologia senza fine-tuning; tuttavia Tam et al. (*EMNLP 2024 Industry Track*, *"Let Me Speak Freely?"*) e Banerjee et al. (*ICML 2025*, *CRANE*) dimostrano che vincoli grammaticali privi di spazio per passaggi intermedi riducono l'espressività computazionale del modello. Collocare un breve campo `"reasoning"` **come prima chiave obbligatoria** dello schema JSON piatto (privo di `anyOf`/`oneOf`/`$ref`, raccomandato da *JSONSchemaBench*, Geng et al. 2025) ripristina l'allineamento autoregressivo evitando al contempo il costo energetico esplosivo delle lunghe tracce `<think>` non vincolate (come i 4.411 J/task osservati su `qwen3-vl:8b`).
2. **Soft Schema-Linking Deterministico + Prefisso Statico in KV-Cache**: Maamari et al. (2024, *"The Death of Schema Linking?"*) dimostrano che il filtraggio aggressivo (*hard pruning*) rischia falsi negativi irrecuperabili quando l'intero schema entra nel contesto (come i 27 nodi di *Insurance*), oltre a distruggere il riutilizzo della KV-cache. In `B5`, l'intero catalogo `.bif` resta immutabile in testa al prompt (*KV-cache prefix alignment*), mentre un linker lessicale deterministico (`<1 ms`, 0 J) inietta in coda i top-k nodi candidati con ancore lessicali esplicite (*DTS-SQL*, Pourreza & Rafiei 2024).
3. **Fragilità Semantica su Negazioni, Epistemologia e Gerarchia Causale**: Truong et al. (**SEM 2023 Best Paper*) documentano l'insensibilità strutturale degli LLM alla negazione; Suzgun et al. (*Nature Machine Intelligence*, 2025) mostrano la confusione sistematica tra fatti osservati e ipotesi; Jin et al. (*NeurIPS 2023*, *CLadder*) quantificano il calo lungo la Scala della Causalità di Pearl (Rung 1 → Rung 2 → Rung 3). Questi risultati spiegano direttamente gli errori residui osservati in `B3`/`B4` (`CF01–CF17`, `COH02`).
4. **Verifica Simbolica Pre-Solver & Micro-Repair Mirato con Rollback Deterministico**: Huang et al. (*ICLR 2024*) e Kamoi et al. (*TACL 2024*) stabiliscono che la *self-correction* intrinseca senza verificatore esterno fallisce o degrada le prestazioni. In `B5` un **verificatore simbolico deterministico a zero energia** controlla **8 invarianti black-box**:
   - *Invariante Controfattuale Fattuale (Tian–Pearl / Li–Pearl PNS)*: verifica che il valore estratto per la causa coincida con la clausola fattuale osservata (*"We observed that..."*) e non con la clausola ipotetica negata.
   - *Invariante di Arità delle Evidenze*: verifica che il numero di coppie estratte non sia inferiore al numero di clausole congiunte rilevate nella query.
   - *Invariante di Ancoraggio Lessicale*: segnala se una locuzione inequivocabile della query (es. `"good student"`, `"antilock"`, `"airbag"`, `"tuberculosis"`) non compare tra le variabili mappate (con disambiguazione deterministica esplicita su nodi compositi come `tub` vs `either`).
   - *Invariante di Marcatore di Ramo*: controlla coerenza tra marcatori linguistici (`"intervene"`, `"compatible"`, `"what would ... had been"`) e `label` scelta.
   - *Invariante Anti-Variabili Extra Allucinate (`extra_ungrounded_variable`)*: rileva variabili inserite in `input_pairs` prive di qualsiasi riscontro lessicale/sinonimo nella query (es. l'allucinazione `"Theft": "False"` osservata su `nemotron-3-nano:4b` in `INT02`).
   - *Invariante Anti-Duplicati e Contraddizioni (`duplicate_or_conflicting_evidence`)*: intercetta nodi ripetuti con stati uguali o contraddittori nelle evidenze o in conflitto con il nodo target.
   - *Invariante di Contrasto Esplicito Non Binario (`counterfactual_contrast_missing_or_equal`)*: sui controfattuali PNS con causa multi-stato (Li & Pearl, 2024), impone un `contrast_state` esplicito valido e distinto dallo stato fattuale (`x0 != x1`).
   - *Invariante di Coerenza degli Stati di Contrasto (`counterfactual_contrast_mismatch`)*: verifica che `contrast_state` corrisponda allo stato alternativo menzionato nella clausola ipotetica della query.
   Solo se scatta un warning (o errore di schema) viene eseguito **al più 1 micro-repair mirato KV-aligned** con feedback simbolico puntuale e **rollback deterministico obbligatorio** (la patch sostituisce l'estrazione originale solo se risolve un errore bloccante o riduce strettamente il numero di warning); sulle query corrette al primo colpo il sovraccarico energetico è **0 J**.
5. **Cascade Energy-Aware SLM → Modello Forte & Quantizzazione Efficiente**: (*FrugalGPT*, Chen et al. 2024; *AutoMix*, Aggarwal et al. *NeurIPS 2024*; *Kurtic et al.*, *ACL 2025*; *Wilhelm et al.*, *EuroMLSys 2025*): eseguire sistematicamente uno SLM compatto quantizzato (4–5 bit weight-only, senza comprimere la KV-cache) come primo stadio e scalare verso un modello più capace esclusivamente in presenza di conflitti irrisolti o troncamenti abbatte l'ECPC locale e preserva la tracciabilità hardware diretta (`VALID`).

### 7.3 Architettura delle Nuove Strategie `B5` e `B6` in CasualWatt × MUDILab

Sulla base della ricerca sopra esposta sono state progettate e implementate due nuove strategie in Track B, lasciando inalterata `B3_py_single_pass` per preservare la comparabilità longitudinale:

| Strategia | Interfaccia LLM → Solver | Decodifica Vincolata | Schema-Linking | Verifica Simbolica Pre-Solver | Cascade / Escalation | Obiettivo sulla Frontiera di Pareto |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **`B3_py_single_pass`** | JSON compatto (1-pass) | JSON generico | No (catalogo piatto) | Solo sintattica (nomi/stati BIF) | No | Baseline single-pass veloce |
| **`B4_py_pgmpy_codegen`** | Script Python `pgmpy` sandbox | No (codice libero) | No | AST security + esecuzione sandbox | No | Controllo *Program-of-Thought* / codegen |
| **`B5_py_constrained_verified`** | JSON piatto Reasoning-First | **Sì (GBNF Ollama; Lark `llguidance` opz.)** | **Sì (Soft top-k `<1 ms`, KV-aligned)** | **Sì (8 invarianti + max 1 repair con rollback)** | No | Massima accuratezza da singolo SLM locale (~95–100%) con minimo sovraccarico energetico |
| **`B6_py_energy_cascade`** | Pipeline `B5` + routing selettivo | **Sì (stadio 1 e 2)** | **Sì** | **Sì (gate di escalation deterministico)** | **Sì (SLM → Fallback solo se conflitto/troncamento)** | Accuratezza da modello 14B/120B con profilo energetico da modello 4B (ECPC minimo globale) |

Entrambe le strategie registrano in modo trasparente nella traccia di esecuzione il campo `reasoningSummary`, eventuali `semanticWarnings` rilevati dal verificatore simbolico e, per `B6`, i flag `cascadeEscalated` e `cascadeEscalationModel`, sommando fedelmente nel computo CasualWatt (latenza, token, energia lorda e incrementale, ECPC) ogni eventuale micro-repair o escalation.

### 7.4 Risultati Empirici delle Campagne Live `B4`, `B5` e `B6` (Locale RAPL `VALID` vs Cloud Roofline Tier-2 `UNCERTAIN`)

Le campagne live complete sulla batteria stratificata *Insurance* (`insurance_161:2`, 16 task bilanciati: 8 rete base + 8 gemella perturbata, 4 per ciascun ramo di Pearl) sono state eseguite mantenendo una separazione rigorosa tra i due regimi metrologici di CasualWatt:
- **Locale — Misura hardware diretta (`VALID`)**: telemetria fisica Windows EMI/RAPL su CPU Intel Core i9-13900HK (`qwen3.5:4b`, `nemotron-3-nano:4b`, `qwen3:14b`; 144 run complessivi).
- **Cloud — Stima analitica fisica Roofline Tier-2 (`UNCERTAIN`)**: calcolata sui token effettivi di ogni singolo run mediante le specifiche architetturali ufficiali open-weight (`config.json` su Hugging Face) e i datasheet NVIDIA H100 SXM5 (`PUE = 1,20`), riportando entrambi gli scenari di esercizio (*continuous batching* `b = 16` e *single-tenant* `b = 1`).

**A. Campagna Locale — Energia hardware misurata Intel RAPL (`VALID`):**

| Modello | Strategia | Esiti (Scored) | Accuratezza (Wilson 95% CI) | Energia Media | ECPC Lordo (Incr.) | Latenza Media | Note / Errori Residui |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **`qwen3.5:4b`** | **`B6` (KV-cache calda)** | **16 / 16** | **100,0%** [80,6%–100%] | **261,50 J** | **261,50 J** (230,85 J) | **9,38 s** | **0 errori, 0 escalation**; record assoluto SLM locale |
| **`qwen3.5:4b`** | **`B5` (KV-aligned, post-fix)** | **16 / 16** | **100,0%** [80,6%–100%] | **548,05 J** | **548,05 J** (418,36 J) | **18,01 s** | **0 errori, 0 repair**; `-41,4%` energia vs pre-fix (`~488 J` a regime) |
| `qwen3.5:4b` | `B5` (pre-fix, prefill freddo) | **16 / 16** | **100,0%** [80,6%–100%] | 934,62 J | 934,62 J (836,78 J) | 28,58 s | **0 errori**! Auto-repair su `INT02`; `COH02` e `CF01–04` risolti |
| `qwen3.5:4b` | `B4` (post-fix) | 11 / 16 | 68,8% [44,4%–85,8%] | 485,75 J | 706,55 J (619,59 J) | 15,99 s | 5 errori (2 mapping, 2 label, 1 stato `OneThou`) |
| **`nemotron-3-nano:4b`** | **`B6` (KV-cache calda)** | **15 / 16** | **93,8%** [71,7%–98,9%] | **259,37 J** | **276,67 J** (241,09 J) | **8,94 s** | 0 escalation; unico errore `INT02` (variabile extra `Theft=False`) |
| `nemotron-3-nano:4b` | `B5` (prefill freddo) | **15 / 16** | **93,8%** [71,7%–98,9%] | 1.750,44 J | 1.867,13 J (1.657,61 J) | 53,44 s | **McNemar vs `B4`: 12–0, $p = 0{,}000488$**; 4/4 CF; 1 errore (`INT02`) |
| `nemotron-3-nano:4b` | `B4` (post-fix) | 3 / 16 | 18,8% [6,6%–43,0%] | 747,89 J | 3.988,76 J (3.516,64 J) | 23,73 s | 13 errori (9 `label_error`, 3 runtime, 1 mapping) |
| **`qwen3:14b`** | **`B6` (KV-cache calda)** | **16 / 16** | **100,0%** [80,6%–100%] | **876,59 J** | **876,59 J** (722,76 J) | **31,24 s** | **0 errori, 0 timeout** (100% su tutti i 4 rami) |
| **`qwen3:14b`** | **`B5` (KV-aligned, post-fix)** | **16 / 16** | **100,0%** [80,6%–100%] | **1.607,52 J** | **1.607,52 J** (1.215,60 J) | **54,61 s** | **0 errori, 0 timeout**; `-40,5%` energia vs pre-fix |
| `qwen3:14b` | `B5` (pre-fix, prefill freddo) | 12 / 12* | 100,0%* [75,8%–100%] | 2.703,52 J | 2.703,52 J (2.404,19 J) | 83,83 s | *4 timeout a 90 s (`COH04`, `CF01`, `CF02`, `CF04`) per prefill miss |
| `qwen3:14b` | `B4` (post-fix) | 14 / 16 | 87,5% [64,0%–96,5%] | 827,48 J | 945,70 J (820,52 J) | 28,23 s | 2 errori sui controfattuali (`CF01`, `CF04`) |

**B. Campagna Cloud — Stima analitica fisica Roofline Tier-2 (`UNCERTAIN`, H100 SXM5, `PUE = 1,20`):**

| Modello | Architettura (`config.json`) | Strategia | Esiti | Accuratezza (CI 95%) | Token (in / out) | ECPC Roofline (`b=16`) | ECPC Roofline (`b=1`) | Latenza |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`nemotron-3.5-super-vl-120b`** | 120,6B MoE / 12,7B att. (FP8, 2×H100) | **`B5`** | **16 / 16** | **100,0%** [80,6%–100%] | 1.540 / 658 | **694,6 J** [482–1.173] | **2.047,1 J** [1.459–3.411] | **5,23 s** |
| `nemotron-3.5-super-vl-120b` | 120,6B MoE / 12,7B att. (FP8, 2×H100) | `B4` (post-fix) | **16 / 16** | **100,0%** [80,6%–100%] | 1.257 / 724 | 756,6 J [525–1.277] | 2.246,4 J [1.601–3.744] | 6,45 s |
| `nemotron-3.5-super-vl-120b` | 120,6B MoE / 12,7B att. (FP8, 2×H100) | `B3` | **12 / 12** | **100,0%** [75,8%–100%] | 1.061 / 830 | 865,3 J [601–1.460] | 2.574,2 J [1.834–4.291] | 7,90 s |
| `nemotron-3.5-super-vl-120b` | 120,6B MoE / 12,7B att. (FP8, 2×H100) | `B4` (pre-fix) | 5 / 16 | 31,3% [14,2%–55,6%] | 1.227 / 978 | 3.264,1 J | 9.687,8 J | 17,67 s |
| **`command-a-03-2025`** | 111B denso (BF16, 4×H100) | `B3` | **16 / 16** | **100,0%** [80,6%–100%] | 1.533 / 50 | **601,3 J** [402–1.043] | **3.075,5 J** [2.167–5.162] | **1,08 s** |
| **`command-r7b-12-2024`** | 8,0B denso (BF16, 1×H100) | `B3` | 13 / 16 | 81,3% [57,0%–93,4%] | 1.772 / 51 | **64,5 J** [35–91] | **292,3 J** [167–399] | 1,48 s |
| `nemotron-3.5-lightning-30b` | 31,6B MoE / 3,5B att. (FP8, 1×H100) | `B3` | 11 / 12 | 91,7% [64,6%–98,5%] | 1.195 / 2.452 | 817,7 J [518–1.266] | 2.322,4 J [1.511–3.558] | 28,41 s |

Quattro risultati chiave emergono con forza statistica e ingegneristica:
1. **Validazione completa di `B5`/`B6` sugli SLM locali da 4B**:
   - **`qwen3.5:4b`** sale dall'87,5% (14/16 in `B3`) e dal 68,8% (11/16 in `B4`, McNemar `B5` vs `B4`: 5–0, $p = 0{,}0625$) al **100,0% perfetto (16/16)**, azzerando sia la sostituzione lessicale (`COH02`) sia gli errori controfattuali (`CF01–CF04`) — confermato in due campagne indipendenti (`B5` pre-fix con 1 micro-repair su `INT02` e `B5` KV-aligned con **0 micro-repair**).
   - **`nemotron-3-nano:4b`** balza dal 18,8% (3/16 in `B4`) e dall'83,3% (in `B3`) al **93,8% (15/16)** con miglioramento altamente significativo al test esatto di McNemar (**12–0, $p = 0{,}000488$**), risolvendo **4/4 controfattuali** e commettendo un solo errore residuo (`INT02`, allucinazione di una variabile extra non citata `"Theft": "False"`).
2. **Superiorità di `B5` anche in Cloud (`nemotron-3.5-super-vl-120b`) e Audit Forense `B4`**:
   - La correzione dei tre difetti infrastrutturali di `B4` (eliminazione del cold-start `import pgmpy` da 8–15 s tramite motore esatto certificato da ~300 ms, alias dei parametri `do_dict`/`evidence_dict` e chiarimento della convenzione fattuale PNS) ha portato `nemotron-120b` in `B4` da **5/16 (31,3%, ECPC 3.264 J a `b=16`)** a **16/16 (100,0%, ECPC 756,6 J a `b=16`)**.
   - Anche contro il `B4` corretto e contro `B3`, **`B5` è la strategia migliore su tutti gli assi** su `nemotron-120b`: **16/16 (100,0%)**, **5,23 s** di latenza media ed **ECPC Roofline ridotto a 694,6 J (`b=16`) / 2.047,1 J (`b=1`)** (-8,2% rispetto a `B4`, -19,7% rispetto a `B3`) grazie alla riduzione dei token di ragionamento interno (`658` out contro `830` in `B3`).
3. **Vantaggio energetico dello SLM locale rispetto ai grandi modelli cloud**: a parità di **accuratezza perfetta (16/16 = 100%)**, il piccolo modello locale da 4B (`qwen3.5:4b` in `B5` KV-aligned: **548,1 J standalone / ~488 J a regime**, fino a **261,5 J** con prompt completo in cache) batte **tutti i modelli cloud al 100%** sia in regime single-tenant (`b=1`: `2.047–3.076 J`, vantaggio **3,7×–11,8×**) sia in *continuous batching* (`b=16`: `601–695 J`, vantaggio **1,1×–2,7×**), garantendo al contempo piena privacy locale e misure fisiche dirette `VALID`.
4. **Ruolo di `B6` in Cloud**: poiché `nemotron-120b` e `command-a-03-2025` sono già i modelli di escalation di fascia massima, applicare `B6` direttamente su di essi coincide con `B5`; la cascata cloud `B6` è invece progettata per modelli primari compatti a basso costo energetico (`command-r7b-12-2024`: `64,5 J` a `b=16`, o `nemotron-3.5-lightning-30b`) che scalano sul modello top solo nei pochi casi segnalati dal verificatore simbolico.

### 7.5 Audit Forense Energetico: Impatto dell'Allineamento del Prefisso KV-Cache (32,7 W Prefill vs 28,0 W Decode)

L'analisi forense dei 144 run locali ha svelato un risultato di *Green Systems-for-ML* misurato direttamente dai contatori hardware Intel RAPL: a parità assoluta di prompt, token di ingresso/uscita (`1.591 in / 102 out` su `qwen3.5:4b`) e codice eseguito (zero escalation in `B6`), la passata `B6` eseguita subito dopo `B5` ha consumato **3,1×–6,7× meno energia** rispetto a `B5` su tutti e tre i modelli (`934,6 J → 261,5 J` su `qwen3.5:4b`; `1.750,4 J → 259,4 J` su `nemotron-3-nano:4b`; `2.703,5 J → 876,6 J` su `qwen3:14b`).

L'ispezione delle potenze medie e delle latenze per singolo task ha isolato la causa fisica esatta:
- In `B5` v1, il blocco dinamico `CANDIDATE NODES LINKED TO THIS QUERY` (diverso per ogni query) precedeva il catalogo statico `FULL NETWORK CATALOG` (~1.200 token), invalidando la **KV-cache multi-slot di Ollama** a ogni singolo task e forzando un **prefill completo compute-bound (GEMM AVX) a 32,7 W medi** (+18 s su `qwen3.5:4b`, +44 s su `nemotron-3-nano:4b`, +55 s su `qwen3:14b`, causa anche dei 4 timeout a 90 s su `qwen3:14b`).
- Nella passata `B6` immediatamente successiva sugli stessi 16 prompt già presenti nella KV-cache multi-slot di Ollama, il tempo di prefill si è azzerato e la CPU ha lavorato esclusivamente in **decode memory-bound (GEMV) a 28,0 W medi** (`0,091 s/tok` su 4B, `0,298 s/tok` su 14B), rivelando il limite inferiore di solo decode (**261,5 J / 9,38 s** su 4B).
- **Verifica empirica post-fix (KV-Cache Prefix Alignment)**: riordinando `buildB5ConstrainedPrompt` (catalogo statico e regole in testa, soft schema-linking dinamico in coda prima della query) ed estendendo il timeout Ollama a 150 s, una nuova campagna live standalone completa su entrambi i modelli (`32/32 = 100,0%`, 0 timeout, 0 repair) ha dimostrato l'efficacia strutturale dell'intervento: **`qwen3.5:4b`** ha abbattuto l'energia media standalone di `B5` da **934,62 J → 548,05 J (-41,4%)** e la latenza da **28,58 s → 18,01 s (-37,0%)** (`~488 J` a regime sulle 12 query a prefisso cachato), mentre **`qwen3:14b`** è sceso da **2.703,52 J / 83,83 s (con 4 timeout) → 1.607,52 J / 54,61 s (-40,5% energia, -34,9% latenza, 16/16 senza alcun timeout)**.

### 7.6 Motori di Constrained Decoding, Identificabilità Rung 3 e Sviluppi Futuri

L'audit critico della letteratura 2023–2026 (`docs/Ricerca_Ottimizzazione_SLM_Pipeline_B5_Audit.md`) evidenzia tre snodi metodologici chiave per la discussione e gli sviluppi futuri di CasualWatt × MUDILab:

1. **Confronto dei motori di decodifica vincolata (`Ollama GBNF` vs `llama-server + llguidance`)**: la campagna comparativa principale utilizza **Ollama Structured Outputs** (motore `llama.cpp` GBNF via JSON Schema) per garantire continuità metrologica su oltre 200 run RAPL. Su *JSONSchemaBench* (Geng et al., 2025), il backend Rust **`llguidance`** integrato in `llama-server` riduce drasticamente il costo CPU per token (~50 µs/token, 6,37 ms TPOT contro ~30 ms di GBNF) grazie ai *fast-forward tokens* sui separatori JSON e supporta grammatiche Lark con **accoppiamento stretto `(node_id, allowed_states)`** che rende sintatticamente impossibile abbinare a un nodo lo stato di un altro nodo. CasualWatt implementa un **percorso isolato e opzionale (`local_llamacpp`)** con compilazione automatica della grammatica Lark `%llguidance` dal `.bif`, consentendo micro-benchmark 1:1 sullo stesso checkpoint GGUF e sotto gli stessi contatori Windows EMI/RAPL senza alterare la baseline Ollama.

| Soluzione | Engine sottostante | Formati supportati | Integrazione in CasualWatt | Ideale per... |
| :--- | :--- | :--- | :--- | :--- |
| **1. Ollama Structured Outputs** | `llama.cpp` (GBNF) | JSON Schema piatto | Immediata (API `/api/chat` esistente) | Campagna principale `B3–B6` e continuità RAPL |
| **2. `llama-server` + `llguidance`** | `llama.cpp` + Rust `llguidance` | JSON Schema, Regex, **Lark CFG accoppiata** | Opzionale/isolata (`local_llamacpp`, stesso `.gguf`) | Micro-benchmark su *fast-forward tokens* e accoppiamento `(node, state)` |

2. **Confine formale sui controfattuali (Rung 3) in reti `.bif`**: un file `.bif` specifica un DAG e le distribuzioni condizionate (CPT) ma non le equazioni strutturali con rumore esogeno necessarie per identificare *controfattuali puntuali individuali*. Tuttavia, come dimostrato da Tian & Pearl (2000), i **bound esatti sulla Probabilità di Necessità e Sufficienza (PNS)** valutati dal benchmark certificato MUDILab sono **matematicamente identificabili** dalle sole distribuzioni osservazionali e interventistiche codificate nel `.bif`. Pertanto `B5`/`B6` mantengono attiva la valutazione esatta dei bound PNS (raggiungendo 4/4 = 100% sui controfattuali), riservando l'astensione strutturale ai soli controfattuali puntuali non identificabili al di fuori del protocollo PNS.
3. **Sviluppi futuri su corpus estesi (OOD, Calibrazione e Quantizzazione)**:
   - *Astensione calibrata su input OOD/incompleti*: poiché la confidenza verbalizzata dagli SLM è sovrastimata (*Xiong et al.*, *ICLR 2024*) e gli schemi chiusi con campi obbligatori inducono fabbricazione su query prive di evidenze (segnalato anche dal preprint *PhantomFill*, 2026), l'estensione futura a query non risolvibili o fuori dominio richiederà un gate esterno basato sulle log-probabilità dei soli token decisionali calibrate tramite *Temperature Scaling* (*Guo et al.*, *ICML 2017*) e *Conformal Risk Control* (*Angelopoulos et al.*, *ICLR 2024*; *Wen et al.*, *TACL 2025*).
   - *Sensibilità alla quantizzazione e adattamento QLoRA*: confronti controllati `Q4_K_M` vs `Q5_K_M` vs `Q8_0` (senza compressione KV-cache, *Kurtic et al.*, *ACL 2025*) e valutazione eventuale di adattatori QLoRA schema-condizionati (*Dettmers et al.*, *NeurIPS 2023*) solo qualora errori residui su reti di grandi dimensioni ne giustifichino il costo operativo.





