# Metodologia di Valutazione Multi-Livello dell'Accuratezza e dell'Energia — CasualWatt MAEF v1.0.1

**Versione documento:** `MAEF v1.0.1` (allineato a `casualwatt-core/4.1.0` e `deterministic-validator/4.1.0`)  
**Nota di continuità:** Questo capitolo estende i documenti metrologici precedenti (`Metodologie_Metriche_Energetiche_V3_1.md`, `Metodologie_Metriche_Energetiche_V3_2.md`, `Capitolo_Tesi_Metodo_Cloud_CasualWatt_V4.md` e `Capitolo_Tesi_Misurazione_Energetica_Rete.md`), preservandoli integralmente e formalizzando l'architettura rigorosa di valutazione qualitativa e statistica di SLM e LLM.

---

## 1. Motivazione Scientifica e Obiettivo Epistemico

L'obiettivo di CasualWatt non è misurare esclusivamente il consumo energetico grezzo di un modello linguistico, ma quantificare **quanta energia è necessaria per produrre una risposta effettivamente corretta** senza introdurre bias di valutazione, contaminazioni tra domini energetici o promozioni arbitrarie di giudizi euristici.

In particolare, l'architettura **MAEF (Multi-Layer Accuracy Evaluation Framework) v1.0.1** risolve cinque criticità metodologiche tipiche dei benchmark LLM:

1. **Separazione fra conformità strutturale e correttezza fattuale/semantica:** il rispetto di vincoli di formato (JSON, lunghezza, elenchi puntati, regex) non prova mai la veridicità semantica di una risposta aperta.
2. **Eliminazione della promozione lessicale (`wordMatch` / sottostringa) sulle risposte aperte:** la ricerca di parole chiave fallisce su parafrasi valide e non rileva contraddizioni dirette (es. *"Roma non è la capitale d'Italia"*).
3. **Indipendenza rigorosa tra Partizione Qualitativa e Partizione Energetica:** un guasto del sensore energetico (`raw_status == "INVALID"`) invalida l'energia della run ma non cancella la correttezza verificata della risposta; simmetricamente, una risposta `indeterminate` resta conteggiata energeticamente senza contaminare l'accuratezza verificata.
4. **Confine epistemico invalicabile del Semantic Judge (L3):** un valutatore LLM-as-a-Judge non trasforma mai una risposta plausibile in una risposta *verificata*. I giudizi L3 sono segregati sia nelle metriche aggregate (`semanticAccuracy` separata da `verifiedAccuracy`) sia nelle frontiere di Pareto e nei test statistici appaiati, e la loro calibrazione richiede obbligatoriamente annotazioni umane indipendenti (blocco assoluto sulle fixture sintetiche).
5. **Coerenza numerica e contrattuale Python ↔ TypeScript:** tutti gli estimatori, le formule di accuratezza, gli intervalli di confidenza, la calibrazione IAA, il test di McNemar esatto e l'isolamento di Pareto sono implementati in parità verificata tra `casualwatt_core` (Python) e il motore TypeScript/Express.

---

## 2. Architettura a Cinque Livelli (L0–L5) e Classificazione dei Task

Ogni tentativo di valutazione attraversa una pipeline esplicita in cui il livello attivo (`active_evaluation_layer`) e la provenienza dei giudizi sono sempre tracciati:

| Livello | Nome | Responsabilità | Può entrare in `verifiedAccuracy`? |
| :---: | :--- | :--- | :---: |
| **L0** | Esecuzione & Integrità Operativa | Traccia `execution_status` (`completed`, `timeout`, `api_error`, `runtime_error`, `refusal`) e `operational_failure_rate`. | No (errori operativi esclusi dai conclusivi) |
| **L1** | Conformità Programmatica | Verifica deterministica dei vincoli strutturali (`word_count_max`, `bullet_count`, `json_schema`, `must_include`, `must_exclude`, `regex`). Produce `compliance_status` e `constraint_pass_rate`. | No (traccia solo conformità, mai correttezza fattuale) |
| **L2** | Verifica Deterministica | Confronto numerico con tolleranze, JSON esatto tipizzato, esecuzione Python in sandbox con unit test, oracolo Bayesiano esatto (MAE/RMSE/Top-State), exact match normalizzato su classi chiuse. | **Sì** (`deterministicAccuracy`) |
| **L3** | Semantic Judge + Post-Judge Guard | Valutazione semantica su risposte aperte tramite rubrica 4D, citazioni verbatim ancorate, controllo anti-injection, anti-self-judging e astensione su bassa confidenza. | **Mai** (`semanticAccuracy` separata; default `uncalibrated`) |
| **L4** | Calibrazione & Adjudication Umana | Annotazione cieca di revisori umani indipendenti, risoluzione dei disaccordi tramite adjudicator senior (mai tie-break automatico), calcolo IAA e certificazione L3. | **Sì** (`humanAdjudicatedAccuracy`, con priorità anti-double-count) |
| **L5** | Aggregazione Statistica & Pareto | Intervalli di confidenza adattivi, metriche energetiche fail-closed, statistica appaiata (bootstrap a cluster + McNemar esatto) e frontiere di Pareto isolate per livello. | Sintesi stratificata |

### Tassonomia delle Classi Canoniche di Task MAEF

1. `numeric_exact_or_tol`, `structured_json_value`, `exact_canonical`, `multiple_choice`: risposte chiuse verificabili deterministicamente in L2 (tolleranze numeriche, JSON tipizzato, etichette chiuse).
2. `code_execution`: codice sorgente verificato tramite unit test deterministici in sandbox isolata (L2).
3. `bayesian_distribution`: distribuzione di probabilità verificata contro oracolo Bayesiano esatto (L2).
4. `instruction_constraints_only`: soli vincoli programmatici L1 (`max_length`, `item_count`, `json_schema`, `format_regex`, `forbidden_terms`); imposta `correctness_verdict = "not_applicable"` affinché il rispetto del formato non alteri mai l'accuratezza fattuale.
5. `factual_open_ended` e `reasoning_open_ended`: risposte aperte con riferimento; L2 rifiuta esplicitamente promozioni lessicali (`wordMatch`) lasciando il verdetto `unverified` in attesa di L3/L4.
6. `hybrid_constrained_open_ended`: L1 verifica i vincoli di formato mentre la correttezza semantica rimane `unverified` in L2 fino a valutazione L3/L4.

---

## 3. Partizioni Indipendenti, Formule di Accuratezza ed Energia

### 3.1 Indipendenza tra Partizione Qualitativa e Partizione Energetica

Sia $\mathcal{T}$ l'insieme di tutti i tentativi di una suite. MAEF definisce due partizioni ortogonali:

- **Partizione Qualitativa:** separa i tentativi operativamente completati da quelli falliti (`execution_status != "completed"`), esclude i task `not_applicable`, e partiziona i tentativi conclusivi per livello attivo ($\mathcal{Q}_{\text{L2}}, \mathcal{Q}_{\text{L4}}, \mathcal{Q}_{\text{L3}}$) con anti-double-count (un tentativo adjudicato in L4 è contato solo in L4). Lo stato del sensore energetico (`raw_status`) **non** esclude mai un tentativo dalla partizione qualitativa.
- **Partizione Energetica:** considera eleggibili esclusivamente i tentativi con misura energetica finita, non negativa e `raw_status` ammissibile (escludendo `INVALID` e `UNAVAILABLE`), verificando l'omogeneità di `energy_method` ed `energy_domain` prima di qualunque somma. La completezza energetica è espressa da:
  $$\text{energyCompletenessRatio} = \frac{|\mathcal{E}_{\text{elig}}|}{|\mathcal{T}|}$$
  Se $\text{energyCompletenessRatio} < 1$, gli aggregati di suite che richiedono il totale energetico (come ECPC) falliscono chiusi a `null` (`None`), mentre la media per tentativo eleggibile viene comunque riportata in modo trasparente.

### 3.2 Formule di Accuratezza Disaggregate e `VerifiedAccuracy`

CasualWatt pubblica sempre separatamente le accuratezze per livello, evitando che l'aggregato nasconda la provenienza del verdetto:

$$\text{DeterministicAccuracy} = \frac{N_{\text{correct,L2}}}{N_{\text{conclusivi,L2}}}, \qquad \text{HumanAdjudicatedAccuracy} = \frac{N_{\text{correct,L4}}}{N_{\text{conclusivi,L4}}}$$

$$\text{VerifiedAccuracy} = \frac{N_{\text{correct,L2}} + N_{\text{correct,L4}}}{N_{\text{conclusivi,L2}} + N_{\text{conclusivi,L4}}}$$

$$\text{SemanticAccuracy}_{\text{L3}} = \frac{N_{\text{correct,L3}}}{N_{\text{conclusivi,L3}}} \qquad (\text{sempre separata, mai fusa con L2/L4})$$

Ogni proporzione con denominatore $N = 0$ restituisce rigorosamente `null` (`None`) insieme al relativo intervallo di confidenza (mai `0` o `[0, 1]`). Per $N > 0$, l'intervallo di confidenza al 95% viene selezionato adattivamente:
- **Clopper-Pearson esatto** quando $N < 30$ oppure $\hat{p} < 0.05$ oppure $\hat{p} > 0.95$ (inclusi i casi estremi $0/N$ e $N/N$);
- **Wilson Score** nel regime intermedio ($N \ge 30$ e $0.05 \le \hat{p} \le 0.95$).

### 3.3 Dual-ECPC (Strict 100% + Available-Subset $\ge 80\%$), $\bar{E}_{\text{correct}}$ Separata, $E_{\text{tok,corr}}$ e Conservazione del Segno $E_{\text{inc}}$

Per eliminare ogni discrepanza tra numeratore e denominatore negli aggregati di batch, preservare il contratto *fail-closed* e al contempo non disperdere l'informazione sperimentale quando una minoranza di prove presenta deriva basale, MAEF v1.0.1 adotta lo schema **Dual-ECPC** affiancato da metriche diagnostiche rigorosamente separate:

- **ECPC Lordo** (costo energetico per risposta corretta sull'intera spesa del batch, includendo sia le risposte corrette sia gli errori al numeratore):
  $$\text{ECPC}_{\text{gross}} = \frac{\sum_{i \in \mathcal{E}_{\text{elig}}} E_{\text{gross},i}}{|\mathcal{C}|} \quad [\text{J/risposta corretta}]$$
- **ECPC Incrementale — Dual-ECPC** (con conservazione rigorosa del segno di $E_{\text{inc},i} = E_{\text{gross},i} - P_{\text{base}}\Delta t_i$, senza mai troncare a zero i valori negativi da rumore/deriva e con flag `negative_subtraction_observed` o `below_noise_floor` quando $0 \le E_{\text{inc}} < 2u$):
  1. **Strict 100% (*fail-closed*, `ecpc_incremental_j` / `ecpc_net_j`):** definito solo quando la copertura dell'energia incrementale è totale ($|\mathcal{E}_{\text{inc}}| / |\mathcal{T}| = 100\%$, nessun dominio misto, $|\mathcal{C}| > 0$):
     $$\text{ECPC}_{\text{inc,strict}} = \frac{\sum_{i \in \mathcal{E}_{\text{elig}}} E_{\text{inc},i}}{|\mathcal{C}|} \quad [\text{J/risposta corretta}]$$
  2. **Available-Subset Omogeneo Sempre Visibile (`ecpc_incremental_available_j` / `ecpc_net_available_j`):** definito sul medesimo sottoinsieme omogeneo $\mathcal{V}_{\text{inc}}$ di prove dotate di misura incrementale ogniqualvolta $|\mathcal{V}_{\text{inc}}| > 0$ e $|\mathcal{C} \cap \mathcal{V}_{\text{inc}}| > 0$:
     $$\text{ECPC}_{\text{inc,avail}} = \frac{\sum_{i \in \mathcal{V}_{\text{inc}}} E_{\text{inc},i}}{|\mathcal{C} \cap \mathcal{V}_{\text{inc}}|} \quad [\text{J/risposta corretta}]$$
     Numeratore e denominatore insistono **sempre esattamente sullo stesso insieme $\mathcal{V}_{\text{inc}}$** (vietato mescolare `net` e `gross` o dividere una somma parziale per il conteggio totale $|\mathcal{C}|$). Per non nascondere mai dati sperimentali utili, il software espone sempre il valore numerico anche sotto la soglia dell'$80\%$ o in presenza di baseline con deriva/varianza, affiancandolo però obbligatoriamente al rapporto di copertura $\rho_{\text{inc}}$, allo stato esplicito `ecpc_incremental_availability_status` $\in \{\texttt{COMPLETE}\;(\rho=100\%,\;\text{stabile}),\;\texttt{QUALIFIED\_PARTIAL}\;(80\% \le \rho < 100\%),\;\texttt{UNSTABLE\_LOW\_COVERAGE}\;(\rho < 80\%),\;\texttt{UNSTABLE\_BASELINE\_INCLUDED},\;\texttt{NO\_CORRECT\_RESPONSES},\;\texttt{MIXED\_DOMAIN},\;\texttt{UNAVAILABLE}\}$ e al relativo avviso `ecpc_instability_warning` (mentre il campo *strict* rimane `null`).
- **Energia Media delle Sole Risposte Corrette ($\bar{E}_{\text{correct}}$, metrica diagnostica separata):**
  $$\bar{E}_{\text{correct,gross}} = \frac{\sum_{i \in \mathcal{C}} E_{\text{gross},i}}{|\mathcal{C}|}, \qquad \bar{E}_{\text{correct,inc}} = \frac{\sum_{i \in \mathcal{C} \cap \mathcal{V}_{\text{inc}}} E_{\text{inc},i}}{|\mathcal{C} \cap \mathcal{V}_{\text{inc}}|} \quad [\text{J/risposta corretta}]$$
  $\bar{E}_{\text{correct}}$ misura il costo medio condizionato al successo, ma **non sostituisce mai l'ECPC**: escludendo dal numeratore l'energia sprecata sulle risposte errate, infatti, favorirebbe impropriamente modelli che risolvono solo i prompt più brevi/semplici fallendo quelli lunghi (fenomeno di *inversione di ranking* dimostrato empiricamente nella campagna Windows 11 dell'8 dicembre 2026: `llama3.2:3b` mostra $\bar{E}_{\text{correct,inc}} = 224{,}90\text{ J} < 345{,}16\text{ J}$ di `Qwen3-0.6B-Q6_K`, ma sul vero $\text{ECPC}_{\text{inc,avail}}$ perde $695{,}21\text{ J}$ contro $605{,}17\text{ J}$).
- **Energia per Token di Output delle Sole Risposte Corrette** ($E_{\text{tok,corr}}$, superando la vecchia ambiguità EPCL): numeratore e denominatore insistono rigorosamente sullo stesso insieme $\mathcal{C}$ delle sole risposte corrette verificate:
  $$E_{\text{tok,corr}} = \frac{\sum_{i \in \mathcal{C}} E_{\text{gross},i}}{\sum_{i \in \mathcal{C}} N_{\text{output},i}} \quad [\text{J/token}]$$
  Se anche una sola risposta in $\mathcal{C}$ è priva di misura energetica valida o mescola domini/metodi eterogenei, $E_{\text{tok,corr}}$ fallisce chiuso a `null`.

---

## 4. Semantic Judge L3, Post-Judge Guard e Calibrazione Umana L4

### 4.1 Rubrica 4D, Evidenze Verbatim Ancorate e Post-Judge Guard

Il Semantic Judge L3 valuta le risposte aperte lungo quattro dimensioni discrete in $\{0, 1, 2\}$ con pesi canonici:
1. `factual_accuracy` (peso `0.40`),
2. `completeness` (peso `0.25`),
3. `reasoning_coherence` (peso `0.20`),
4. `relevance_and_non_hallucination` (peso `0.15`),

da cui deriva il punteggio parziale normalizzato $\text{partial\_score} \in [0, 1]$. Il **Post-Judge Guard** deterministico applica le seguenti regole fail-closed prima di emettere qualsiasi verdetto L3:
- JSON malformato o punteggi fuori da $\{0, 1, 2\}$ $\rightarrow$ `indeterminate`;
- Assenza di almeno una citazione verbatim realmente presente nel testo candidato (`verify_evidence_anchors`) $\rightarrow$ astensione forzata (`missing_anchored_candidate_evidence`);
- Contraddizione tra `verdict == "correct"` e `factual_accuracy == 0` $\rightarrow$ astensione forzata; con `factual_accuracy == 1` $\rightarrow$ declassamento deterministico a `partially_correct`;
- Confidenza inferiore alla soglia (`confidence < 0.60`) $\rightarrow$ astensione forzata (`low_confidence_abstention`);
- Rilevazione di prompt-injection nella risposta del candidato $\rightarrow$ flag `requires_human_review = true`;
- Controllo anti-self-judging: segnala automaticamente `same_model_warning` e `same_family_warning`;
- **Immutabilità di L2:** `apply_semantic_judge` non sovrascrive mai un verdetto L2 deterministico conclusivo.

### 4.2 Protocollo di Calibrazione Umana L4 e Blocco sulle Fixture Sintetiche

Ogni Semantic Judge nasce nello stato `uncalibrated`. La promozione allo stato `calibrated` (che resta comunque `verified_eligible = false` e ha validità temporale vincolata a modello, versione prompt e classi di task) richiede il superamento congiunto di tutti i gate seguenti:

1. **Provenienza 100% umana cieca (`human_blind_adjudicated`):** la presenza anche di un solo elemento con provenienza sintetica (`synthetic_fixture`, `llm_generated_fixture`, `unverified_import`) o di leakage dal set di tuning dei prompt **blocca in modo assoluto** la promozione (`promotion_allowed = false`).
2. **Accordo Inter-Annotatore (IAA) su sottocampione a doppia annotazione stratificata:** calcola simultaneamente accordo osservato $p_o$, **Cohen's $\kappa$** (non pesato e quadraticamente pesato $\kappa_{\text{qw}}$), **Krippendorff's $\alpha$** e **Gwet's AC1**; i disaccordi non risolti da un adjudicator senior restano `pending_adjudication` (mai tie-break automatico).
3. **Accuratezza e Calibrazione della Confidenza rispetto al gold standard umano L4:** matrice di confusione, Precision, Recall, Specificità, F1, Macro-F1 a 3 classi, Balanced Accuracy, FPR/FNR, $\kappa_{\text{judge-human}}$, MAE su `partial_score`, **Brier Score** ed **ECE (Expected Calibration Error)**.
4. **Audit di Robustezza:** verifica i tassi di flip su parafrasi, falsi positivi su negazioni, flip di ordine e compromissione da prompt-injection.

---

## 5. Isolamento Energetico del Judge (`judge_energy_j`) e Isolamento Pareto

### 5.1 Contabilizzazione Opt-in e Isolata di `judge_energy_j`

L'energia consumata per eseguire il Semantic Judge è un estimando strettamente separato:
- **Default disattivato (`estimateJudgeEnergy = false`):** `judge_energy_j` è rigorosamente `null` (`None`), mai `0 J`; per modelli proprietari senza misurazione/stima valida fallisce chiuso a `null`.
- **Invariante di non contaminazione:** `judge_energy_j` **non modifica mai** `ecpc_gross_j`, `ecpc_incremental_j`, `mean_energy_per_attempt_j` né `energy_per_output_token_correct_responses_j` del modello candidato.
- **Totale di sistema opt-in (`include_judge_energy_in_system_total = true`):** calcola `total_system_energy_with_judge_j` esclusivamente se l'energia del candidato è completa, l'energia del judge è presente e omogenea, **e** candidato e judge condividono identici `energy_method` ed `energy_domain` (altrimenti fallisce chiuso a `null` con motivazione esplicita, es. `heterogeneous_candidate_vs_judge_energy_domain_or_method`).

### 5.2 Isolamento per Livello delle Frontiere di Pareto

La chiave di partizione canonica di Pareto include `(energy_method, energy_domain, dataset_id, dataset_revision, split, scorer_id, scorer_version, evaluation_layer, judge_calibration_status)`:
- **Frontiera Primaria Verificata (`is_verified_primary_frontier = true`):** riservata esclusivamente ai candidati valutati in `L2_deterministic`, `L4_human_adjudicated` o `verified_L2_L4`.
- **Frontiera Secondaria Semantica (`is_verified_primary_frontier = false`):** riservata ai soli candidati `L3_semantic_judge` con `judge_calibration_status == "calibrated"`.
- **Blocco di Default su L3 non calibrato:** i candidati `L3_semantic_judge` non calibrati sono esclusi di default (`pareto_exclusion_reason = "uncalibrated_semantic_judge_blocked"`) e compaiono solo in analisi esplorativa con opt-in esplicito (`allow_uncalibrated_semantic_frontier = true`). Mescolare livelli diversi nella stessa frontiera solleva errore.

---

## 6. Suite Clean-Room Standardizzata e Statistica Appaiata Estesa

### 6.1 Suite Clean-Room MAEF v1.0.1 (`suite-maef-cleanroom-v1`)

Per azzerare il rischio di *benchmark contamination* da dataset pubblici memorizzati in pre-training, CasualWatt introduce una suite standardizzata **clean-room originale** (`provenance = "clean_room_original"`, `contamination_risk = "none_original_authoring"`) composta da **12 task bilanciati** su tutte le 7 classi canoniche operative MAEF:
- `maef_cr_001` (`numeric_exact_or_tol`) e `maef_cr_002` (`structured_json_value`): tariffazione energetica multi-step ed estrazione JSON da log telemetrico;
- `maef_cr_003`–`004` (`code_execution`): `moving_average` con eccezioni `ValueError` e `run_length_encode` in sandbox Python;
- `maef_cr_005`–`006` (`bayesian_distribution`): aggiornamento Bayesiano esatto su allarme sensore e marginalizzazione in avanti del carico server;
- `maef_cr_007`–`008` (`instruction_constraints_only`): vincoli programmatici L1 (`item_count`, `max_length`, `json_schema`, `format_regex`, `forbidden_terms`);
- `maef_cr_009`–`010` (`factual_open_ended`): domande aperte metrologiche con riferimento (ECPC vs $E_{\text{tok,corr}}$; conservazione del segno $E_{\text{inc}}$);
- `maef_cr_011`–`012` (`hybrid_constrained_open_ended`): sintesi vincolate L1 + correttezza semantica L3/L4 su separazione domini e blocco fixture sintetiche.

L'integrità della suite (unicità degli ID, copertura completa delle 7 classi canoniche, assenza di contaminazione e presenza dei vincoli/riferimenti richiesti) è verificata automaticamente da `validate_cleanroom_suite()` in Python e `validateCleanRoomSuite()` in TypeScript.

### 6.2 Statistica Appaiata Estesa

Il modulo `paired_statistics` (Python e TypeScript in parità 1:1) confronta due modelli appaiati sugli stessi `(task_id, replicate_id)` applicando quattro garanzie:

1. **Isolamento del Livello di Valutazione (`evaluation_layer`):** confrontare due modelli richiede identici `(energy_method, energy_domain, evaluation_layer, judge_calibration_status)`. I confronti su `L3_semantic_judge` non calibrati sono bloccati di default (`allow_uncalibrated_semantic = false`), e `is_verified_comparison` è `true` solo per L2/L4.
2. **Task-Clustered Bootstrap al 95%:** ricampiona interi cluster di task per stimare IC al 95% sulle differenze di accuratezza (scored e all-attempts), energia media per tentativo, ECPC e `partial_score`, rispettando la tolleranza sui resample indefiniti.
3. **Test di McNemar Esatto Bilaterale (vincolato a singolo replicato per task):** sui disegni con un solo replicato per task (`has_repeated_replicates = false`), calcola sui pair conclusivi la tabella $2\times 2$ $(a, b, c, d)$ e il $p$-value esatto binomiale in spazio logaritmico (`lgamma`, stabile anche per piccoli campioni $b+c < 25$):
   $$p_{\text{exact}} = \min\!\left(1,\; 2 \sum_{i=0}^{\min(b,c)} \binom{b+c}{i} 0.5^{\,b+c}\right)$$
   insieme al *mid-p value* di Lancaster e all'odds ratio $b/c$ (rigorosamente `null` se $c = 0$). **In presenza di repliche ripetute per lo stesso task (`has_repeated_replicates = true`)**, per non violare l'assunzione di indipendenza delle coppie, il motore **sopprime automaticamente i *p*-value confermativi** (`is_confirmatory = false`, `exact_p_value = null`, `mid_p_value = null`, `odds_ratio = null`, `suppression_reason = "repeated_replicates_per_task_violate_mcnemar_independence"`) e imposta `primary_confirmatory_method = "task_cluster_bootstrap"`, mantenendo la tabella $2\times 2$ solo a scopo descrittivo.
4. **Confronto su `partial_score`:** affianca alla correttezza binaria la differenza media e l'intervallo bootstrap al 95% sul punteggio parziale continuo in $[0, 1]$.

---

## 7. Tracciabilità delle Versioni e Verifica Automatica

| Componente | Versione Canonica | Verifica Automatica |
| :--- | :---: | :--- |
| Distribuzione Python `casualwatt` (`pyproject.toml`) | `2.0.0` | Packaging Python in `casualwatt_core/pyproject.toml` (distinta dalla versione di specifica algoritmica sotto) |
| Specifica algoritmica metrologica (`ALGORITHM_VERSION`) | `casualwatt-core/4.1.0` | Suite `unittest` Python (`106` test, inclusi Dual-ECPC e soppressione McNemar su repliche ripetute) |
| Validatore deterministico | `deterministic-validator/4.1.0` | Suite `test_evaluation_methods.ts` (Gruppi 1–19) |
| Specifica valutativa MAEF | `maef/1.0.1` | Parità numerica Python ↔ TypeScript (`test_server_and_contracts.ts`, controlli 1.1–1.13b) |
| Suite standard clean-room | `suite-maef-cleanroom-v1` (`1.0.1`) | Audit automatico 7/7 classi operative e parità ID/schema Python ↔ TypeScript |
