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
