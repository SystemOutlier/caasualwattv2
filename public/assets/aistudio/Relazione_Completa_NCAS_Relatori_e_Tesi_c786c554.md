# NCAS (*Neuro-Symbolic Causal Assessment Suite*): Valutazione Energetica e Architetturale di Small Language Models su Inferenza Causale con Strumenti Esterni

**Relazione Tecnico-Scientifica Completa** *
**Piattaforma di misura:** CasualWatt (isolamento *black-box*, domini fisici separati `EMI/RAPL` vs `Roofline Tier-2`)  
**Pacchetto allegato:** `NCAS_Pacchetto_Allegato_Relazione.zip` (codice sorgente NCAS, dati certificati `.bif`/`.csv`, riferimento storico immutabile, test unitari, figure SVG e manifest SHA-256)

---

## Sommario Esecutivo

Questa relazione documenta in modo completo la progettazione, la bonifica, l'evoluzione architetturale e la valutazione empirica di **NCAS** (*Neuro-Symbolic Causal Assessment Suite*), evoluzione certificata della pipeline accademica originaria **MUDILab** integrata come *System Under Test* (SUT) isolato all'interno della piattaforma di misurazione energetica **CasualWatt**.

L'indagine risponde a una domanda scientifica precisa:

> *«Un modello SLM, utilizzando tool e strumenti esterni, può eguagliare o superare le prestazioni di un LLM di frontiera risparmiando energia?»*

I risultati raccolti su **3 reti bayesiane canoniche** (*Insurance*, *Asia*, *Sachs* dal repository ufficiale `bnlearn`) e sulle relative **gemelle perturbate** $\text{Dirichlet}(1)$ anti-memorizzazione dimostrano che la risposta è **sì, a due condizioni architetturali precise**:

1. **Separazione dei ruoli (Via B / Architettura Neuro-Simbolica):** l'SLM non deve eseguire aritmetica probabilistica né redigere prosa ridondante, bensì tradurre la domanda naturale in una specifica strutturata verificabile, delegando il calcolo esatto a un solver deterministico su grafo `.bif`.
2. **Soglia di *grounding* e decodifica vincolata (Pipeline `B5`):** una decodifica vincolata da grammatica formale (`GBNF` / `llguidance`), affiancata da un *soft schema-linker* deterministico (`<1 ms`, `0 J`) e da un verificatore simbolico a 6 invarianti con micro-repair selettivo, elimina gli errori sintattici e di allucinazione dei nodi.

Sulla batteria stratificata multi-dominio a **32 task** (`16 Insurance + 8 Asia + 8 Sachs`), il modello locale **`Qwen3.5:4b`** (`Q4_K_M`, motore `llama.cpp` con grammatica `GBNF`, misurazione hardware Intel RAPL `VALID`) raggiunge **`32/32 ` (100,0%, CI 95% [89,3%–100%])** con un costo energetico medio lordo di **471,0 J/query** (incrementale **379,4 J/query**, `89,8` token generati, latenza media **14,58 s**). Nello stesso scenario, il modello di frontiera **`Nemotron 3.5 Super 120B MoE`** in cloud ottiene la medesima accuratezza **`32/32` (100,0%)**, ma con una stima energetica media **Roofline Tier-2** (`UNCERTAIN`, H100 SXM5, PUE 1,2) pari a **3.158,8 J/query** — circa **6,7× superiore** — a causa del fenomeno di ***overthinking* sui controfattuali** (`2.886,8` token/query e `8.983,3 J/query` sugli 8 task di Rung 3, pari al **71,1%** dell'intera energia di campagna). L'allineamento deterministico del prefisso **KV-cache** riduce inoltre del **41,4%** il consumo locale di `Qwen3.5:4b` su *Insurance* (`934,6 J → 548,1 J`), e la modalità `B6` con cache calda scende fino a **261,5 J/query** mantenendo il **100%** di accuratezza.

---

## Indice

1. [Introduzione, Obiettivo e Domande Scientifiche](#1-introduzione-obiettivo-e-domande-scientifiche)
2. [Cos'è NCAS (*Neuro-Symbolic Causal Assessment Suite*)](#2-cosè-ncas-neuro-symbolic-causal-assessment-suite)
3. [L'Idea Iniziale e i File Originali](#3-lidea-iniziale-e-i-file-originali)
4. [Cosa Non Funzionava nei File Originali e Come è Stato Corretto](#4-cosa-non-funzionava-nei-file-originali-e-come-è-stato-corretto)
5. [Architettura di NCAS e Flusso Operativo](#5-architettura-di-ncas-e-flusso-operativo)
6. [Evoluzione delle Idee Progettuali in Ordine (`C0`, `A1` → `B6`) con Riferimenti Bibliografici](#6-evoluzione-delle-idee-progettuali-in-ordine-c0-a1--b6-con-riferimenti-bibliografici)
7. [I Modelli Testati e Perché `Qwen3.5:4b` è il Migliore](#7-i-modelli-testati-e-perché-qwen354b-è-il-migliore)
8. [Tutti i Test Più Significativi Spiegati e a Confronto](#8-tutti-i-test-più-significativi-spiegati-e-a-confronto)
9. [Grafici di Pareto e Analisi Visiva](#9-grafici-di-pareto-e-analisi-visiva)
10. [Guida al Pacchetto NCAS Allegato e Spiegazione di Tutti gli Script](#10-guida-al-pacchetto-ncas-allegato-e-spiegazione-di-tutti-gli-script)
11. [Conclusioni, Risposta alla Domanda Scientifica, Minacce alla Validità, Sviluppi Futuri e Bibliografia](#11-conclusioni-risposta-alla-domanda-scientifica-minacce-alla-validità-sviluppi-futuri-e-bibliografia)

---

## 1. Introduzione, Obiettivo e Domande Scientifiche

### 1.1 Contesto e Motivazione

L'adozione crescente di Large Language Models (LLM) da decine o centinaia di miliardi di parametri per compiti di ragionamento strutturato comporta costi energetici, latenze e dipendenze infrastrutturali elevati. Nel ragionamento causale su reti bayesiane discrete (*Bayesian Networks*, BN), i modelli puramente linguistici mostrano una vulnerabilità strutturale nota in letteratura (*CLadder*, Jin et al., 2023): possono apparire plausibili nel linguaggio naturale ma falliscono sistematicamente il calcolo esatto delle probabilità condizionate, degli interventi `do(X)` e dei limiti controfattuali, in particolare quando le distribuzioni sono perturbate rispetto ai dati di pre-addestramento.

Al tempo stesso, eseguire inferenza probabilistica esatta su una rete bayesiana di dimensioni piccole o medie (8–27 nodi) tramite algoritmi simbolici (*Variable Elimination*) richiede pochi millisecondi e pochi joule su una comune CPU consumer. La parte cognitivamente difficile del compito non è dunque la moltiplicazione di fattori condizionati, bensì il **grounding semantico**: tradurre una domanda espressa in linguaggio naturale nell'esatta operazione causale (ramo della Scala di Pearl, variabile target, stato, insieme di evidenze, intervento) rispettando il vocabolario del grafo.

### 1.2 Domanda Scientifica Principale e Sotto-Domande Operative

Il presente lavoro nasce per rispondere sperimentalmente alla seguente **domanda scientifica principale (RQ0)**:

> **RQ0:** *«Un modello SLM, utilizzando tool e strumenti esterni, può eguagliare o superare le prestazioni di un LLM di frontiera risparmiando energia?»*

Per rendere RQ0 verificabile empiricamente e misurabile in modo riproducibile, la ricerca è stata articolata in quattro sotto-domande operative:

- **RQ1 (Architettura di orchestrazione — Track A vs Track B):** A parità di modello e di solver causale esatto, quanto incidono accuratezza ed energia del passaggio da un agente autonomo *ReAct* (Track A) a una pipeline neuro-simbolica orchestrata da Python con estrazione strutturata (Track B)?
- **RQ2 (Costo della prosa e decodifica vincolata):** Qual è il sovraccarico energetico della generazione narrativa (*Agent 3* / risposta discorsiva, `B2` vs `B1`) e quale guadagno si ottiene imponendo una grammatica formale di uscita (`GBNF` / `llguidance`) abbinata a verifica simbolica (`B5`)?
- **RQ3 (Soglia di scala e anti-memorizzazione):** Esiste una soglia minima di parametri oltre la quale un SLM locale raggiunge il 100% di accuratezza causale senza beneficiare di memorizzazione dei parametri del grafo (confronto rete base vs rete perturbata $\text{Dirichlet}(1)$)?
- **RQ4 (Impatto sistemistico di KV-cache ed *overthinking*):** Quanto pesano i dettagli di sistema — allineamento deterministico del prefisso KV-cache, scelta del motore di decodifica (`GBNF` vs `llguidance`), e token di ragionamento latente (*overthinking*) dei modelli *reasoning* cloud sui controfattuali — sull'energia reale per risposta corretta?

### 1.3 Metrica Principale (ECPC) e Rigore Metrologico

Valutare l'energia media per query ($\bar{E}_{\text{query}}$) isolatamente dall'accuratezza è fuorviante: un modello piccolo che sbaglia quasi tutte le risposte può apparire «economico» pur essendo inutilizzabile. Per catturare congiuntamente efficacia ed efficienza si adotta la metrica *quality-adjusted* **ECPC** (*Energy Cost Per Correct Answer*):

$$\text{ECPC} = \frac{\sum_{i=1}^{N} E_i}{N_{\text{corrette}}} = \frac{\bar{E}_{\text{query}}}{\text{Accuratezza}}$$

dove $\bar{E}_{\text{query}}$ è l'energia media consumata per singola interrogazione (in joule, J) e $\text{Accuratezza} = N_{\text{corrette}}/N \in (0,1]$ (con $\text{ECPC} = +\infty$ quando $N_{\text{corrette}}=0$). Accanto all'energia lorda (`E_gross`), nelle misure hardware locali viene sempre riportata anche l'energia **incrementale** (`E_inc`), ottenuta sottraendo la potenza di *idle* basale del sistema misurata prima della query.

**Principio di separazione dei domini metrologici di CasualWatt:**  
In tutta la relazione, le misure appartenenti a domini fisici differenti **non vengono mai mescolate sullo stesso asse o nella stessa classifica numerica senza etichettatura esplicita**:

| Dominio Fisico                 | Sorgente Misura                                                            | Confine Hardware                                 | Stato Metrologico | Uso nella Relazione                                                |
|:------------------------------ |:-------------------------------------------------------------------------- |:------------------------------------------------ |:-----------------:|:------------------------------------------------------------------ |
| **`cpu_package`** (Locale)     | Intel RAPL (`EMI` / contatori MSR hardware)                                | Pacchetto CPU + memoria locale su workstation PC | **`VALID`**       | Confronti diretti tra strategie e SLM locali (`0,6B–14B`)          |
| **`cloud_server`** (Cloud API) | Modello analitico **Roofline Tier-2** / EcoLogits (GPU H100 SXM5, PUE 1,2) | Stima lato server basata su token e latenza      | **`UNCERTAIN`**   | Riferimento d'ordine di grandezza per LLM di frontiera (`7B–120B`) |

Per ogni tasso di accuratezza su campioni finiti vengono riportati gli **intervalli di confidenza di Wilson al 95%**, e per tutti i confronti accoppiati sugli stessi task si applica il **test esatto di McNemar** a due code.

---

## 2. Cos'è NCAS (*Neuro-Symbolic Causal Assessment Suite*)

### 2.1 Definizione, Origine da MUDILab, Isolamento Black-Box e Oracolo Dual-Engine

**NCAS** (*Neuro-Symbolic Causal Assessment Suite*) è una suite sperimentale, certificata e deterministica per la valutazione delle capacità di ragionamento causale di modelli SLM/LLM integrati con strumenti simbolici esterni.

> **Nota nomenclatura e tracciabilità storica:** NCAS evolve e sostituisce il nucleo accademico originariamente sviluppato con il nome **MUDILab** all'interno della piattaforma **CasualWatt**. Per preservare la piena tracciabilità del codice sorgente, dei test di regressione e dei log sperimentali già acquisiti, gli identificatori tecnici storici di directory, moduli, script CLI e versione dell'oracolo (`mudilab_sut/`, `mudilabService.ts`, `mudilab-oracle/2.1.1`, `run_mudilab_live_campaign.py`) sono mantenuti invariati nel pacchetto allegato.

Architetturalmente, NCAS opera secondo tre principi cardine:

1. **Isolamento *Black-Box* rispetto a CasualWatt:** CasualWatt misura energia, latenza e validità metrologica senza conoscere i dettagli interni delle reti bayesiane, mentre NCAS non altera mai i misuratori energetici né i contratti di telemetria. I due sottosistemi comunicano tramite un bridge JSON/CLI deterministico (`api_bridge.py`) e un orchestratore di backend dedicato (`mudilabService.ts`), verificati da test automatici di contratto.
2. **Copertura completa della Scala della Causalità di Pearl (4 rami):**
   - **`cond_prob` (Rung 1 — Associazione):** stima della probabilità condizionata $P(Y=y \mid \mathbf{E}=\mathbf{e})$ tramite eliminazione di variabili esatta.
   - **`inter` (Rung 2 — Intervento):** stima della probabilità post-intervento $P(Y=y \mid \mathrm{do}(X=x), \mathbf{E}=\mathbf{e})$ tramite grafo mutilato (rimozione di tutti gli archi entranti in $X$).
   - **`coherence` (Rung 1 — Coerenza diagnostica):** calcolo della probabilità congiunta/condizionata dell'evidenza e classificazione binaria rispetto alla soglia canonica `0.60` (`compatible` vs `non_compatibile`).
   - **`counterfactual` (Rung 3 — Controfattuale):** stima dell'intervallo esatto $[lb, ub]$ della *Probability of Necessity and Sufficiency* (**PNS**) secondo **Tian & Pearl (2000), Eq. 17**:
     $$\mathrm{PNS} = P(Y_x = y, Y_{x'} = y')$$
     calcolato in forma chiusa combinando distribuzioni osservative e intervenzionali, coerentemente con l'implementazione originale di `funtions.py::cobound`.
3. **Oracolo esatto dual-engine (`mudilab-oracle/2.1.1`):** Il motore causale interno (`bif_engine.py`, puro Python / NumPy senza dipendenze opache) è stato verificato incrociandolo riga per riga contro `pyAgrum` su tutte le **161 righe** del benchmark `insurance_161`, ottenendo **161/161 concordanze esatte** entro la tolleranza numerica unificata `0.0005` (`test_cross_check_all_161_insurance_ground_truth_rows`, parte della suite da **24/24 test unitari** superati in `1,29 s`).

---

### 2.2 Provenienza dei Grafi (`bnlearn`), Batterie di Test e Motivazione della Scelta

Tutte le reti bayesiane discrete impiegate in NCAS provengono dal repository accademico ufficiale **bnlearn — Bayesian Network Repository**, curato da **Marco Scutari**:

- **Repository ufficiale:** [https://www.bnlearn.com/bnrepository/](https://www.bnlearn.com/bnrepository/)

Per garantire validità esterna, diversità topologica e copertura sia di domini semanticamente ricchi sia di domini tecnici privi di scorciatoie linguistiche, sono state selezionate **tre reti canoniche** dal repository `bnlearn`, ciascuna corredata da una batteria di query stratificata sui 4 rami di Pearl e da una **rete gemella perturbata**:

| Rete / Suite NCAS               | Fonte Ufficiale `bnlearn` (Link Verificato)                                                                 | Autori Originali                                  | Nodi / Archi           | Query Totali (Suite)                                    | Quota Campione 32 Task                      | Dominio e Caratteristiche                                                                                                                                                       |
|:------------------------------- |:----------------------------------------------------------------------------------------------------------- |:------------------------------------------------- |:----------------------:|:-------------------------------------------------------:|:-------------------------------------------:|:------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Insurance** (`insurance_161`) | [bnlearn — Discrete Medium: Insurance](https://www.bnlearn.com/bnrepository/discrete-medium.html#insurance) | Binder, Koller, Russell & Kanazawa (1997)         | **27 nodi / 52 archi** | **161** (`81` base + `80` perturbata; `dev`/`held-out`) | **16** (`4` per ramo: `2` base + `2` pert.) | Rischio assicurativo automobilistico; 27 variabili, molti nomi affini (`ThisCarCost`, `OtherCarCost`, `PropCost`, `MedCost`, `ILiCost`, `ThisCarDam`), 2–5 stati per nodo       |
| **Asia** (`asia_bnlearn`)       | [bnlearn — Discrete Small: Asia](https://www.bnlearn.com/bnrepository/discrete-small.html#asia)             | Lauritzen & Spiegelhalter (1988)                  | **8 nodi / 8 archi**   | **24** (`12` base + `12` pert.)                         | **8** (`2` per ramo: `1` base + `1` pert.)  | Diagnosi polmonare (tubercolosi, cancro, bronchite, dispnea); tutte variabili binarie (`yes`/`no`), nodi brevi/criptici (`asia`, `tub`, `either`, `xray`, `dysp`)               |
| **Sachs** (`sachs_bnlearn`)     | [bnlearn — Discrete Small: Sachs](https://www.bnlearn.com/bnrepository/discrete-small.html#sachs)           | Sachs, Perez, Pe'er, Lauffenburger & Nolan (2005) | **11 nodi / 17 archi** | **24** (`12` base + `12` pert.)                         | **8** (`2` per ramo: `1` base + `1` pert.)  | Rete reale di segnalazione cellulare proteica (`Raf`, `Mek`, `Plcg`, `PIP2`, `PIP3`, `Erk`, `Akt`, `PKA`, `PKC`, `P38`, `Jnk`); stati ordinali a 3 livelli (`LOW`/`AVG`/`HIGH`) |

#### Perché sono state scelte proprio queste tre reti e batterie di test

1. **Insurance (`insurance_161`) — Continuità e *stress-test* di ambiguità lessicale:**  
   *Insurance* è la rete di partenza dei file originali forniti dalla relatrice: mantenerla bit-for-bit intatta (preservando persino l'intestazione canonica `network unknown {` e i fine-riga `LF` di `bnlearn`, SHA-256 `39f9e706e9208e720a55a98b6811188b33a7292335a53373a9343a0c7065dab4`) garantisce continuità diretta con il progetto originario. Inoltre, con 27 nodi, 52 archi e cluster di variabili semanticamente vicinissime (`ThisCarCost` vs `OtherCarCost` vs `PropCost` vs `ILiCost` vs `MedCost`, `DrivQuality` vs `DrivingSkill` vs `DrivHist`, stati `TenThou`/`TwentyThou`/`FiftyThou`/`HundredThou`), costituisce un vero banco di prova per il **grounding lessicale**: un SLM che non legge rigorosamente lo schema confonde facilmente target o stati.
2. **Asia (`asia_bnlearn`) — Compattezza, abbreviazioni mediche e mediazione causale:**  
   *Asia* è il benchmark storico per antonomasia dell'inferenza bayesiana (*Lauritzen & Spiegelhalter*, 1988). Nonostante le dimensioni ridotte (8 nodi), introduce una difficoltà distinta da *Insurance*: i nomi dei nodi nel `.bif` sono abbreviazioni non ovvie (`tub`, `lung`, `bronc`, `either`, `xray`, `dysp`) mappate da domande cliniche in linguaggio naturale, e contiene una struttura deterministica/di mediazione (`either = tub OR lung`) che mette alla prova l'esatta gestione di interventi e controfattuali binari.
3. **Sachs (`sachs_bnlearn`) — Dominio scientifico reale privo di scorciatoie discorsive:**  
   *Sachs* (pubblicata su *Science*, 2005) rappresenta dati sperimentali reali di citometria a flusso su proteine di segnalazione cellulare. Con 17 archi su 11 nodi ha una densità topologica elevata, nomi biochimici tecnici (`PIP2`/`PIP3`, `PKA`/`PKC`, `Plcg`, `Erk`, `Akt`) e stati ordinali (`LOW`, `AVG`, `HIGH`). Qui il "senso comune" del modello linguistico non aiuta affatto: solo una lettura fedele del grafo e un corretto uso del solver esterno consentono risposte esatte.
4. **Gemelle perturbate $\text{Dirichlet}(1)$ — Protocollo anti-memorizzazione:**  
   Poiché *Insurance*, *Asia* e *Sachs* sono reti celebri potenzialmente presenti nei corpus di pre-addestramento degli LLM moderni, NCAS genera per ciascuna rete una **copia gemella topologicamente identica** ma con tabelle di probabilità condizionata (CPT) ricampionate da una distribuzione $\text{Dirichlet}(\alpha = 1)$ con seed deterministico (`seed=7` su *Insurance*, SHA-256 `8b572235b98da1c3716b68a7ad20bd17d80a12bcb8f92c8aee15ec1e5e780443`). Ogni domanda viene testata sia sulla rete canonica sia su quella perturbata: un modello che «ricorda» i numeri dal pre-addestramento fallisce immediatamente sulla gemella perturbata, mentre una pipeline neuro-simbolica autentica mantiene prestazioni identiche.
5. **Stratificazione a 32 task e integrità crittografica:**  
   Le campagne comparative longitudinali e l'ablazione scalare `B5` utilizzano una fetta stratificata fissa di **32 task** (`insurance_161:2`, `asia_bnlearn:1`, `sachs_bnlearn:1` per ciascuno degli 8 sottostrati `[4 rami × 2 versioni base/perturbata]`), ottenendo esattamente **8 query per ciascuno dei 4 rami di Pearl** e **50% rete base / 50% rete perturbata**. Il file `benchmark_161.csv` (SHA-256 `91a5a809d1262a7347bbc4d5d83f8a3135d01a26bab2d5cb02defcc643cbffe1`) esclude automaticamente i casi degeneri (probabilità esatte sui bordi `0.0`/`1.0` o intervalli controfattuali nulli `[v, v]`, tracciati in `manifest.json`), evitando che risposte banali falsino le metriche.

#### 2.2.1 Posizionamento Metodologico rispetto ai Benchmark della Letteratura: il Caso di CLadder

Nel dibattito scientifico recente sul ragionamento causale nei modelli linguistici, il benchmark di riferimento più autorevole è **CLadder** (*Jin et al., NeurIPS 2023*, Max Planck Institute / ETH Zürich). È fondamentale chiarire il posizionamento metodologico ed epistemologico di NCAS rispetto a CLadder:

> *«Abbiamo preso come punto di partenza proprio le conclusioni di CLadder (Jin et al., NeurIPS 2023), che provano come gli LLM puri non possano risolvere il calcolo causale lungo la gerarchia di Pearl. Tuttavia, mentre CLadder è un benchmark closed-book a risposta binaria Yes/No (dove il guessing casuale vale il 50%), l'obiettivo della nostra tesi è ingegneristico e neuro-simbolico: valutare se uno Small Language Model integrato con un solver causale esatto su reti industriali e scientifiche standard (.bif di bnlearn) possa raggiungere il 100% di calcolo numerico continuo (tolleranza 0.0005) risparmiando energia rispetto ai giganti cloud. L'estensione di NCAS a generatori di storie sintetiche in stile CLadder è considerata tra i lavori futuri.»*

Questa scelta riflette quattro distinzioni concettuali e operative profonde:

1. **Spazio delle risposte e potere discriminante della metrica (Continuo con tolleranza**

   **vs Classificazione binaria Yes/No):**  
   In CLadder i compiti sono strutturati come domande a risposta dicotomica (*«La probabilità di Y aumenta? Yes/No»*). Su uno spazio binario, una baseline puramente casuale (*coin-flip*) ottiene il 50% di accuratezza teorica; di conseguenza, un modello linguistico che risponda superficialmente o sia soggetto a bias lessicali di conferma (*acquiescence bias*) può apparire parzialmente competente, e la metrica di efficienza energetica ECPC risulterebbe fortemente distorta da successi fortuiti. In NCAS, al contrario, la query impone l'estrazione congiunta di target, stati ammessi, evidenze multiple e interventi, richiedendo il calcolo numerico esatto a 4 decimali () o di bound PNS con tolleranza strettissima (): la probabilità di indovinare a caso è virtualmente nulla, rendendo la baseline *closed-book* C0 () un limite inferiore matematicamente puro e incontrovertibile.

2. **Specifiche formali di dominio (.bif) vs Storie narrative sintetiche:**  
   CLadder genera problemi causali sotto forma di racconti testuali sintetici (*«Immagina un ecosistema con le variabili X, Y, Z...»*) derivati da template astratti. NCAS si colloca invece nello scenario ingegneristico e aziendale reale: basi di conoscenza causale e reti bayesiane industriali e cliniche codificate in formati standard interoperabili (.bif da bnlearn), testando l'effettiva capacità di *schema-linking* e *grounding* lessicale su grafi reali complessi (*Insurance*, *Asia*, *Sachs*).

3. **Paradigma di valutazione (Integrazione Neuro-Simbolica con Tool vs Elicitazione Closed-Book):**  
   Mentre CLadder misura i limiti del ragionamento causale *intrinseco* all'interno dei pesi dell'LLM (stimolato tramite tecniche puramente prompt-based come Chain-of-Thought), NCAS valuta un'architettura ibrida in cui l'SLM non esegue aritmetica probabilistica ma agisce da traduttore semantico di interfaccia verso algoritmi simbolici esatti (Variable Elimination, grafi mutilati, bound PNS di Tian–Pearl).

4. **Metrologia fisica dell'energia e quantificazione dell'overthinking:**  
   CLadder non affronta in alcun modo la dimensione computazionale ed energetica dell'inferenza. CasualWatt e NCAS colmano questo divario collegando per la prima volta l'accuratezza causale su grafi formali ai contatori fisici hardware (Intel RAPL VALID), quantificando la metrica *quality-adjusted* ECPC, l'impatto dei motori di decodifica (GBNF vs llguidance), l'allineamento della KV-cache e l'esplosione energetica da *overthinking* dei modelli cloud di frontiera sui controfattuali.

---

## 3. L'Idea Iniziale e i File Originali

### 3.1 I 6 File Originali Preservati in Sola Lettura

Il punto di partenza del progetto era un prototipo di pipeline multi-agente (**MUDILab**) sviluppato per interrogare una rete bayesiana assicurativa mediante un LLM orchestrato da agenti *ReAct*. Tutti e sei i file originali sono stati preservati **immutati e in sola lettura** nella directory `mudilab_sut/original_ref/` come riferimento storico verificabile:

| File in `mudilab_sut/original_ref/` | Righe | Ruolo Originario                                                                                                                                |
|:----------------------------------- |:-----:|:----------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents.py`                         | 81    | Definizione dei 3 agenti sequenziali (*Agent 1* lettore del grafo, *Agent 2* esecutore di inferenza, *Agent 3* redattore della risposta finale) |
| `tools.py`                          | 143   | Wrapper degli strumenti esposti agli agenti per leggere `.bif` e invocare le funzioni probabilistiche                                           |
| `funtions.py` *(sic)*               | 197   | Funzioni di inferenza probabilistica con `pyAgrum` (`cond_prob`, `inter`, `coherence`, `cobound`)                                               |
| `insurance_grafo.bif`               | 538   | Rete bayesiana *Insurance* (27 nodi, 52 archi) da `bnlearn`                                                                                     |
| `dati.csv`                          | —     | Campione tabellare di osservazioni della rete *Insurance*                                                                                       |
| `FINAL.ipynb`                       | —     | Notebook esplorativo di orchestrazione e dimostrazione originaria                                                                               |

### 3.2 L'Audit del 29 Ottobre 2026 e l'Intuizione "Via B"

La prima valutazione sistematica della pipeline originaria su modelli SLM locali (*audit del 29 ottobre 2026*, 15 esecuzioni pilota) ha evidenziato un collasso completo dell'approccio multi-agente classico quando trasferito su piccoli modelli:

- **0/15 run validi** su SLM locali nella configurazione originale a 3 agenti: gli SLM fallivano o nel rispetto del protocollo *ReAct* (loop infiniti, argomenti tool malformati) o per eccezioni interne degli strumenti non gestite.
- **Spreco energetico massiccio in prosa (70%–72%):** anche nei casi in cui un LLM più grande completava il flusso, il **70%–72% dell'energia complessiva** della query veniva speso da *Agent 3* per riformulare in lunghi paragrafi discorsivi un singolo numero decimale già calcolato con esattezza dal solver.

Da questa diagnosi è nata l'intuizione progettuale denominata **«Via B»** (*orchestrated neuro-symbolic pipeline*):

> *Invece di chiedere a un piccolo modello di gestire sia il flusso di controllo multi-agente sia la traduzione semantica sia la scrittura narrativa (Via A), spostiamo il controllo di flusso in codice Python deterministico (0 J di inferenza LLM) e confiniamo l'SLM al solo compito insostituibile: classificare l'intento causale ed estrarre in formato strutturato gli argomenti per il solver simbolico esatto.*

---

## 4. Cosa Non Funzionava nei File Originali e Come è Stato Corretto

### 4.1 I 7 Bug Strutturali (`BUG-01` – `BUG-07`)

L'analisi forense riga per riga di `original_ref/{agents.py, tools.py, funtions.py}` ha isolato **sette difetti strutturali** che impedivano tanto la riproducibilità quanto il funzionamento affidabile con SLM locali. Ciascun difetto è stato corretto nel nucleo certificato `mudilab_sut/fixed_core/` e bloccato da test di regressione dedicati in `test_mudilab_sut.py`:

| ID           | Difetto nei File Originali                                                                                                                             | Impatto Sperimentale                                                                                | Correzione Implementata in NCAS (`fixed_core/`)                                                                                                                |
|:------------ |:------------------------------------------------------------------------------------------------------------------------------------------------------ |:--------------------------------------------------------------------------------------------------- |:-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`BUG-01`** | Uso di `eval()` su stringhe provenienti dall'output dell'LLM per parsare dizionari di evidenze                                                         | Rischi di sicurezza (*code injection*) e `SyntaxError` immediati su JSON o testi sporchi            | Rimozione totale di `eval()`; parser sicuro JSON / AST controllato (`ast.literal_eval` confinato) in `normalizer.py` e `tools_fixed.py`                        |
| **`BUG-02`** | `read_graph` richiedeva argomenti non allineati alle chiamate a zero argomenti degli agenti                                                            | Fallimento immediato al primo turno *ReAct*                                                         | Supporto esplicito a chiamate `read_graph()` a zero argomenti con percorso predefinito confinato alla rete della sessione (`tools_fixed.py`)                   |
| **`BUG-03`** | Percorsi relativi hardcoded (`insurance_grafo.bif`) dipendenti dalla directory corrente                                                                | Impossibilità di eseguire test multi-rete (*Asia*, *Sachs*, reti perturbate) o da directory esterne | Gestione centralizzata e confinamento rigoroso del percorso `.bif` nel contesto di esecuzione (`bif_engine.py`, `api_bridge.py`)                               |
| **`BUG-04`** | Gestione assente di recinti Markdown (` ```json `) e stati espressi in linguaggio naturale (es. `"high"` vs `"High"` / `"HIGH"`, `"true"` vs `"True"`) | Scarto sistematico di risposte semanticamente corrette                                              | Normalizzatore canonico deterministico (`normalizer.py`) con rimozione *fence*, *case-folding* controllato sul vocabolario del grafo e tracciamento auditabile |
| **`BUG-05`** | Ramo `counterfactual` irraggiungibile nel routing degli strumenti originali                                                                            | Impossibilità di valutare il Rung 3 di Pearl nelle pipeline a tool                                  | Esposizione completa e routing esplicito del ramo `counterfactual` (bound PNS Tian–Pearl Eq. 17) in `bif_engine.py` e `tools_fixed.py`                         |
| **`BUG-06`** | Gestione difettosa di evidenze multiple in `coherence` e `inter` (sovrascrittura o perdita di chiavi)                                                  | Calcoli errati su query con 2+ evidenze simultanee                                                  | Supporto completo a dizionari multi-evidenza con validazione di compatibilità e rilevamento di evidenze impossibili (`IncompatibleEvidence`)                   |
| **`BUG-07`** | `UnboundLocalError` su variabili non inizializzate in alcuni percorsi d'errore di `funtions.py` e soppressione silente delle eccezioni                 | Crash opachi attribuiti erroneamente al modello linguistico                                         | Inizializzazione sicura, errori tipizzati e diagnostica strutturata mai confusa con probabilità numeriche                                                      |

### 4.2 Audit dei 321 Run Storici e Rafforzamento dell'Oracolo (`mudilab-oracle/2.1.1`)

Un secondo intervento fondamentale ha riguardato la **valutazione automatica delle risposte**. L'audit su **321 run storici** ha rilevato che l'evaluator iniziale produceva una accuratezza apparente del **34,0%** (ECPC **915,75 J**) a causa di falsi negativi formali (in particolare un divario di **19 righe** sul ramo `coherence` dovute a variazioni lessicali tra `compatible`/`compatibile` e `non_compatibile`/`incompatible`) e, specularmente, di potenziali falsi positivi da numeri spuri presenti nei messaggi di errore o nei blocchi di ragionamento `<think>`.

Il rafforzamento dell'oracolo (`evaluator.py`, versione certificata **`mudilab-oracle/2.1.1`**) ha introdotto quattro garanzie verificate da una suite *golden* di 23 casi più regressioni di audit esterno:

1. **Tolleranza numerica unificata a `0.0005` su tutte le strategie (inclusa `C0`):** elimina qualsiasi asimmetria di valutazione tra la baseline *closed-book* `C0` e le strategie con tool (`A1–B6`), corredando `C0` di istruzioni esplicite sul formato numerico (4 cifre decimali / intervallo `[lb, ub]`).
2. **Rimozione dei blocchi `<think>...</think>` e reiezione di numeri contraddittori:** l'oracolo non estrae mai numeri dai metadati di errore (`line 12`, codici HTTP), ignora i marcatori di intervallo unitario `[0, 1]` descrittivi e scarta risposte che contengono probabilità finali contraddittorie o intervalli invertiti (`lb > ub`).
3. **Sanificazione profonda pre-tool dei payload:** `mudilabService.ts` e `normalizer.py` rimuovono automaticamente involucri ridondanti tipici di alcuni runtime (es. payload annidati `{"arguments": {...}}` o stringhe JSON doppiamente serializzate), garantendo che un difetto di trasporto non venga confuso con un errore causale.
4. **Distinzione tra stima PNS e controfattuali condizionati:** l'oracolo verifica esplicitamente la coerenza matematica dell'estimando Tian–Pearl PNS (`CF01..CF40`) impedendo che una probabilità condizionata ordinaria passi per un limite controfattuale.

---

## 5. Architettura di NCAS e Flusso Operativo

L'architettura complessiva separa nettamente il piano di **orchestrazione e misurazione** (*CasualWatt*) dal piano di **ragionamento neuro-simbolico e verifica causale** (*NCAS*), permettendo di testare modelli locali (`Ollama`, `llama-server`) e modelli cloud (`NVIDIA NIM`, `Cohere`) attraverso il medesimo contratto di valutazione.

### 5.1 Architettura a 4 Strati CasualWatt × NCAS

![Architettura a strati CasualWatt × NCAS](figure/fig_arch_1_sistema_casualwatt_ncas.svg)

Il sistema è organizzato in **quattro strati disaccoppiati**:

1. **Strato 1 — Interfaccia Sperimentale & Campagne CLI:**  
   Comprende la dashboard web di CasualWatt e lo script Python di esecuzione massiva `scripts/run_mudilab_live_campaign.py`, dotato di checkpoint atomici per query, ripresa automatica (`--resume`), gestione timeout e selezione stratificata delle suite (`insurance_161`, `asia_bnlearn`, `sachs_bnlearn`).
2. **Strato 2 — Orchestratore di Esecuzione (`src/server/mudilabService.ts`):**  
   Riceve ogni task dalla campagna, assembla il prompt ottimizzato per strategia (`C0`, `A1–A2`, `B1–B6`), invoca il backend di inferenza configurato (`Ollama /api/chat`, `llama-server /v1/chat/completions` o API Cloud), orchestra eventuali loop *ReAct* o cicli di *micro-repair* / *escalation* e raccoglie la telemetria dettagliata (token di prompt/completamento, tempi di prefill/decode, errori di schema, tracce di riparazione).
3. **Strato 3 — Nucleo Causale Certificato NCAS (`mudilab_sut/`):**  
   È il cuore neuro-simbolico in Python, isolato dietro il confine *black-box* tramite `api_bridge.py`. Ospita:
   - il **motore `.bif` esatto** (`bif_engine.py`, eliminazione di variabili esatta su tutti i 4 rami di Pearl);
   - il **normalizzatore canonico** (`normalizer.py`) e il **verificatore simbolico a 6 invarianti** (`semantic_verifier.py`);
   - la **sandbox AST sicura** per `B4` (`pgmpy_sandbox.py`);
   - l'**oracolo certificato** `mudilab-oracle/2.1.1` (`evaluator.py`) e le **suite di dati certificate** (`data/insurance/`, `data/bnlearn/`).
4. **Strato 4 — Layer Metrologico Isolato CasualWatt:**  
   Opera in parallelo ma in isolamento completo: su workstation locale legge i contatori hardware **Intel RAPL** (`cpu_package`, sottraendo il baseline di idle, marcato `VALID`); per le chiamate API cloud calcola la stima analitica **Roofline Tier-2 / EcoLogits** (H100 SXM5, PUE 1,2, marcato `UNCERTAIN`). I due domini non sono mai fusi in un unico indice aggregato.

---

### 5.2 Architettura Interna della Pipeline Neuro-Simbolica `B5` / `B6` (Dual-Engine)

![Pipeline interna B5/B6 Dual-Engine](figure/fig_arch_2_pipeline_b5_b6_dual_engine.svg)

La pipeline **`B5`** (e la sua estensione gerarchica **`B6`**) rappresenta l'architettura di punta sviluppata nel progetto. Ogni query attraversa **sei stadi deterministici e auditabili**:

1. **Stadio 1 — Prefisso Statico *KV-Cache Aligned*:**  
   Il prompt di sistema è strutturato affinché lo schema completo del grafo `.bif` (nodi, archi, stati ammessi e regole dei 4 rami) risieda in un **prefisso completamente statico e byte-identico** tra query consecutive sulla stessa rete. Solo la domanda dell'utente e gli indizi lessicali variabili sono collocati nel suffisso dinamico. Questo impedisce il *cache busting* del prefisso KV-cache, tagliando oltre il **40%** dell'energia di prefill AVX.
2. **Stadio 2 — *Soft Schema-Linker* Deterministico (`<1 ms`, `0 J`):**  
   Un analizzatore lessicale deterministico in Python estrae dalla domanda naturale i candidati più probabili di nodi e stati del grafo (tramite corrispondenze esatte, sinonimi clinici/assicurativi e distanza normalizzata) e li appende nel suffisso come **suggerimenti non vincolanti** (*soft hints*). Non sostituisce il modello, ma riduce drasticamente la ricerca lessicale sui grafi densi come *Insurance*.
3. **Stadio 3 — Decodifica Vincolata *Dual-Engine* (`GBNF` / `llguidance`):**  
   L'SLM non può emettere testo libero né JSON malformato. NCAS supporta due motori di *Structured Constrained Decoding*:
   - **Motore A (`Ollama` / `llama.cpp` JSON Schema → `GBNF` nativo):** vincola la struttura del JSON (`task_type`, `target`, `target_state`, `evidence`, `intervention`, `cause`, `cause_state`) con overhead quasi nullo su CPU.
   - **Motore B (`llama-server` con grammatica Lark `llguidance`):** compila dinamicamente una grammatica **accoppiata nodo → stati legali** del grafo specifico (impedendo a livello di singolo token, per esempio, di associare lo stato `"SportsCar"` al nodo `"Accident"`).
4. **Stadio 4 — Verificatore Simbolico a 6 Invarianti (`semantic_verifier.py`):**  
   Prima di toccare il solver, il JSON estratto supera 6 controlli deterministici indipendenti:
   - *Check 1:* appartenenza di ogni nodo al vocabolario del grafo `.bif`;
   - *Check 2:* appartenenza di ogni stato al dominio legale del rispettivo nodo;
   - *Check 3:* coerenza tra `task_type` e campi obbligatori (es. `intervention` presente in `inter`, `cause` binaria in `counterfactual`);
   - *Check 4:* assenza di conflitti tra target, evidenze e intervento sullo stesso nodo;
   - *Check 5:* rilevazione di *mismatches* lessicali forti rispetto al testo della domanda (es. menzione esplicita di un intervento ignorato o confusione tra costo medico e danno veicolo);
   - *Check 6:* coerenza strutturale sul grafo (esistenza di cammino causale / non banalità dell'evidenza e compatibilità `P(E) > 0`).
5. **Stadio 5 — *Micro-Repair* 1-Shot con Rollback Deterministico (e Routing `B6`):**  
   Se uno dei 6 invarianti fallisce, `B5` invia all'SLM un messaggio di errore compatto e mirato (1 solo tentativo di *micro-repair*), mantenendo un **meccanismo di rollback deterministico**: se la seconda risposta non migliora lo stato di validità, viene ripristinata la migliore specifica valida. In modalità **`B6`** (*Adaptive Escalation*), qualora anche dopo il *micro-repair* permanga un'incertezza residua o un fallimento di verifica, la sola query ambigua viene scalata a un modello di fascia superiore; se invece il 4B supera la verifica al primo colpo, l'escalation non scatta mai (`0/16` escalation osservate con `Qwen3.5:4b` su *Insurance*).
6. **Stadio 6 — Solver Esatto `.bif` + Valutazione ECPC:**  
   La specifica verificata viene eseguita da `bif_engine.py` (`<50 ms`, `~1–5 J`), restituendo il valore esatto (probabilità a 4 decimali, etichetta `compatible`/`non_compatibile` o intervallo PNS `[lb, ub]`), che viene valutato da `evaluator.py` e associato alla misura energetica CasualWatt.

---

## 6. Evoluzione delle Idee Progettuali in Ordine (`C0`, `A1` → `B6`) con Riferimenti Bibliografici

La ricerca ha proceduto in modo incrementale, progettando **9 strategie ordinate** lungo due binari (**Track A**: agenti autonomi *ReAct*; **Track B**: pipeline neuro-simboliche orchestrate) più una baseline senza strumenti (**`C0`**). Ogni passo risponde a un limite empirico osservato nel passo precedente ed è ancorato alla letteratura *peer-reviewed*.

| Codice   | Famiglia                                           | Descrizione Architetturale                                                                                                                                                                    | Problema Affrontato / Evidenza Empirica                                                                                                                                                                                        | Riferimenti Bibliografici                                                                                                                                                    |
|:--------:|:-------------------------------------------------- |:--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |:------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |:---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`C0`** | Baseline *Closed-Book*                             | Interrogazione diretta dell'LLM senza accesso al file `.bif` né a tool, con vincolo di formato unificato (`0.0005`)                                                                           | Stabilisce il limite inferiore (*lower bound*): **0%–4,2%** su tutti i modelli (anche 111B), provando che il ragionamento causale numerico non è risolvibile *closed-book*                                                     | Jin et al. (*CLadder*, NeurIPS 2023)                                                                                                                                         |
| **`A1`** | Track A (*ReAct* Originale)                        | Replica fedele dell'architettura a 3 agenti originaria (dopo la bonifica `BUG-01..07`)                                                                                                        | Mostra il costo del multi-agente autonomo: **0%** su SLM `≤3B`, `25%` su 7B, `50%` su 111B; alto tasso di loop e fallimenti di invocazione tool                                                                                | Yao et al. (*ReAct*, ICLR 2023); audit 29/10/2026                                                                                                                            |
| **`A2`** | Track A (*ReAct* Potenziato)                       | Agente *ReAct* ottimizzato con prompt compatto, descrizione schema iniettata e limite rigoroso di iterazioni                                                                                  | Porta il 111B al `75%` e il 7B al `31–33%`, ma resta debole su SLM `≤3B` (`0–12,5%`) per incapacità di gestire la sintassi di *function calling* multi-turno                                                                   | Truong et al. (2023); Maamari et al. (2024)                                                                                                                                  |
| **`B1`** | Track B (Via B — Solo JSON)                        | Orchestrazione deterministica in Python; l'LLM estrae solo gli argomenti strutturati, Python esegue il solver e restituisce il valore senza prosa                                             | Prima svolta: su cloud 111B porta l'accuratezza dal `75%` al **`100%`** dimezzando l'ECPC (`60,2 J → 31,2 J`); su 7B locale balza al `46,9%` (`525 J`)                                                                         | Intuizione *Via B*; Tam et al. (2024)                                                                                                                                        |
| **`B2`** | Track B (Via B + Prosa *Agent 3*)                  | Identica a `B1`, ma reintroduce uno stadio finale di generazione narrativa discorsiva (*Agent 3*)                                                                                             | Esperimento controllato sul **costo della prosa**: a parità di accuratezza (`100%` su 111B, `46,9%` su 7B locale), aumenta l'energia del **+50% ÷ +100,7%** senza alcun beneficio matematico                                   | Tam et al. (2024) (*Let Me Speak Freely?*)                                                                                                                                   |
| **`B3`** | Track B (2-Step Router + Estrattore)               | Decomposizione del compito in due micro-chiamate leggere: (1) classificazione del ramo di Pearl, (2) estrazione degli argomenti con prompt specializzato per ramo                             | Aumenta l'accuratezza su tutti gli SLM piccoli (`Llama3.2 3B`: `28,1% → 53,1%`; `Qwen2.5 7B`: `46,9% → 56,2%`) e riduce la latenza media                                                                                       | Decomposizione modulare; Maamari et al. (2024)                                                                                                                               |
| **`B4`** | Track B (*Program-of-Thought* / Sandbox `pgmpy`)   | L'LLM genera codice Python (`pgmpy`) eseguito in una sandbox AST strettamente confinata (`pgmpy_sandbox.py`) con auto-riparazione su `Traceback`                                              | Verifica l'ipotesi *code-as-tool*: su SLM 4B–14B genera invece **calo di accuratezza** (`Qwen3.5 4B`: `68,8%` vs `87,5%` di `B3`) e aumento energetico (`707 J`) per errori di API `pgmpy` e auto-correzione intrinseca debole | Chen et al. (*PoT*, TMLR 2023); Huang et al. (ICLR 2024); Kamoi et al. (TACL 2024)                                                                                           |
| **`B5`** | Track B (Neuro-Simbolica Vincolata + Verificatore) | Prefisso statico KV-aligned + *Soft Schema-Linker* (`0 J`) + *Constrained Decoding* (`GBNF` / `llguidance` Lark) + Verificatore simbolico a 6 invarianti + *Micro-Repair* 1-shot con rollback | **Svolta definitiva:** abbatte gli errori di formato a zero, porta `Qwen3.5:4b` al **`100%` (32/32)** con `471,0 J` (locale RAPL) e migliora significativamente ogni SLM testato (`p < 0,0003` McNemar)                        | Geng et al. (EMNLP 2023); Geng et al. (*JSONSchemaBench*, 2025); Banerjee et al. (*CRANE*, ICML 2025); Suzgun et al. (*Nature MI*, 2025); Wilhelm et al. (*EuroMLSys*, 2025) |
| **`B6`** | Track B (Escalation Selettiva & Cache Calda)       | Esegue `B5` su SLM locale con prefisso KV-cache caldo; scala a un modello superiore solo se il verificatore simbolico rileva fallimento residuo dopo il micro-repair                          | Dimostra la sinergia tra verifica deterministica e routing a cascata: `Qwen3.5:4b` su *Insurance* mantiene **`100%`** con **0 escalation** e scende a **`261,5 J/query`** (`9,38 s`)                                           | Chen et al. (*FrugalGPT*, 2024); Aggarwal et al. (*AutoMix*, NeurIPS 2024); Kurtic et al. (ACL 2025)                                                                         |

### Nota Metodologica sul Fallimento Controllato di `B4` e sul Valore di `B5`

L'esperimento `B4` (*Program-of-Thought* in sandbox AST) riveste un'importanza scientifica pari al successo di `B5`: dimostra che delegare all'SLM la scrittura di codice imperativo (`pgmpy`) amplia inutilmente lo spazio di ricerca dei token (import, sintassi libreria, tipi di ritorno, `VariableElimination` vs `CausalInference`), innescando i limiti teorici dell'auto-correzione intrinseca documentati da *Huang et al.* (ICLR 2024) e *Kamoi et al.* (TACL 2024). Al contrario, `B5` sposta il modello su un **contratto dichiarativo minimo** (JSON vincolato da grammatica) accoppiato a un **feedback simbolico esterno e verificabile**, confermando sperimentalmente i principi di *CRANE* (ICML 2025) e *JSONSchemaBench* (2025).

---

## 7. I Modelli Testati e Perché `Qwen3.5:4b` è il Migliore

Nel corso dell'indagine sono stati valutati **11 modelli locali** (da `0,6B` a `14B`, misurati con Intel RAPL hardware `VALID`) e **3 modelli cloud** (da `7B` a `120B`, stimati con Roofline Tier-2 `UNCERTAIN`):

- **SLM / LLM Locali (`cpu_package`, Intel RAPL):** `Qwen3 0.6B (Q6_K)`, `TinyLlama 1.1B`, `Qwen2.5 1.5B`, `Gemma2 2B`, `Llama3.2 3B (Q4_K_M e Q8_0)`, `Nemotron-3-Nano 4B`, `Qwen3.5 4B (Q4_K_M, GBNF e llguidance)`, `Qwen2.5 7B`, `Command-R7B 7B` (Ollama), `Qwen3-VL 8B`, `Qwen3 14B`.
- **LLM Cloud (`cloud_server`, Roofline Tier-2):** `Command-R7B (7B)`, `Command-A (111B)`, `Nemotron 3.5 Super 120B MoE`.

### Dimostrazione in 5 Punti del Primato di `Qwen3.5:4b`

Dall'insieme delle campagne emergono cinque ragioni quantitative e architetturali che collocano **`Qwen3.5:4b` (`Q4_K_M`, motore `llama.cpp` con `GBNF` e prefisso KV-aligned)** sul punto ottimale della frontiera di Pareto:

1. **Soglia critica di *grounding* semantico a 4B (`100%` su tutti e 3 i domini):**  
   Sotto i 4 miliardi di parametri, la grammatica `B5` azzera gli errori sintattici ma non basta ad azzerare gli errori di mappatura semantica (es. confondere `ThisCarCost` con `PropCost` su *Insurance* o `tub` con `lung` su *Asia*): `Qwen3 0.6B` si ferma al `59,4%`, `Qwen2.5 1.5B` al `62,5%`, `Llama3.2 3B` al `78,1%`. A **4B**, `Qwen3.5:4b` raggiunge **`100,0%` di Label Accuracy, `100,0%` di Map Accuracy e `32/32` (100,0%) di accuratezza end-to-end** su *Insurance*, *Asia* e *Sachs*, con `0` riparazioni fallite e output ultracompatto (`89,8` token medi, massimo `118`).
2. **Vittoria netta nello scontro diretto 4B vs 4B contro `Nemotron-3-Nano:4b`:**  
   A parità di scala nominale (`4B`) e di pipeline `B5` sui medesimi 32 task locali (RAPL):
   - **`Qwen3.5:4b` (`GBNF`):** **`32/32` (`100,0%`)**, latenza media **`14,58 s`**, `E_gross = 471,0 J`, **`ECPC = 471,0 J`**, `89,8` tok out.
   - **`Nemotron-3-Nano:4b` (Ollama):** `28/32` (`87,5%`, 4 errori su *Insurance* e *Asia*, pur eccellendo `8/8` sui controfattuali), latenza media `29,53 s` (mediana `23,41 s`), `E_gross = 935,5 J`, **`ECPC = 1.069,1 J`** (`+127%` di costo energetico per risposta corretta rispetto a `Qwen3.5:4b`, con 4 riparazioni e 3 query marcate non ottimali da jitter RAPL).
3. **Immunità dal paradosso della quantizzazione ad alta precisione (`Llama3.2 3B Q8_0`):**  
   `Llama3.2 3B Q8_0` occupa circa la stessa banda di memoria RAM di un modello 4B a 4 bit (`Q4_K_M`), ma ha minore capacità semantica e innesca `10/32` cicli di riparazione: risultato, **`ECPC = 978,4 J`** per un'accuratezza del solo `78,1%`. È **strettamente dominato su Pareto** da `Qwen3.5:4b` (più del doppio dell'ECPC per 21,9 punti percentuali di accuratezza in meno).
4. **Dominio energetico sui modelli locali più grandi (`7B–14B`) e sui modelli *thinking* incontrollati (`Qwen3-VL 8B`):**  
   - `Qwen3-VL 8B` collassa a `0/3` (`4.411 J/query`) per esaurimento del budget token in ragionamento `<think>` non vincolato.
   - `Command-R7B 7B` locale raggiunge il `93,8%` in `B5` su *Insurance*, ma a un ECPC di `1.269,5 J` (contro `548,1 J` di `Qwen3.5:4b` al `100%`).
   - `Qwen3 14B` raggiunge il `100%` su *Insurance* (`16/16` dopo il fix KV-cache), ma consuma **`1.607,5 J/query`** (`54,61 s`, quasi **3× più energia e latenza** rispetto ai `548,1 J` e `18,01 s` di `Qwen3.5:4b`).
5. **Parità di accuratezza con il gigante cloud `120B` a ~6,7× meno energia stimata:**  
   `Qwen3.5:4b` eguaglia esattamente **`Nemotron 3.5 Super 120B MoE`** (`32/32` = `100,0%`), ma richiede **`471,0 J`** misurati su CPU contro **`3.158,8 J`** stimati lato data center — ed elimina completamente il picco di *overthinking* sui controfattuali (`514,1 J` vs `8.983,3 J/query`).

---

## 8. Tutti i Test Più Significativi Spiegati e a Confronto

### 8.1 Progressione Longitudinale Locale (`C0 → B5`, 32 Task, Intel RAPL `VALID`)

La prima campagna comparativa (`mudilab_live_local_pc.json` integrata con l'ablazione `B5`) valuta l'evoluzione dell'accuratezza e dell'ECPC sullo stesso insieme stratificato di **32 task** (`16 Insurance + 8 Asia + 8 Sachs`) al variare della strategia:

| Modello Locale (RAPL `VALID`)               | `C0` Acc (ECPC)   | `A1` Acc (ECPC)   | `A2` Acc (ECPC)   | `B1` Acc (ECPC)   | `B2` Acc (ECPC)   | `B3` Acc (ECPC)     | `B5` Acc (ECPC)         | McNemar `B5 vs A2` (vinte–perse, $p$) |
|:------------------------------------------- |:-----------------:|:-----------------:|:-----------------:|:-----------------:|:-----------------:|:-------------------:|:-----------------------:|:-------------------------------------:|
| **`Qwen3 0.6B`**                            | `0,0%` ($\infty$) | `0,0%` ($\infty$) | `9,4%` (5.273 J)  | `3,1%` (4.080 J)  | `3,1%` (7.522 J)  | `12,5%` (864 J)     | **`59,4%` (326 J)**     | `17–1`, **$p = 0,000145$**            |
| **`Gemma2 2B`**                             | `0,0%` ($\infty$) | `0,0%` ($\infty$) | `0,0%` ($\infty$) | `15,6%` (1.396 J) | `15,6%` (1.943 J) | `28,1%` (727 J)     | **`53,1%` (912 J)**     | `17–0`, **$p = 0,000015$**            |
| **`Llama3.2 3B`** *(Q4 su C0–B3, Q8 su B5)* | `0,0%` ($\infty$) | `0,0%` ($\infty$) | `12,5%` (3.685 J) | `28,1%` (445 J)   | `31,2%` (647 J)   | `53,1%` (421 J)     | **`78,1%` (978 J)**     | `23–2`, **$p = 0,000019$**            |
| **`Qwen2.5 7B`**                            | `0,0%` ($\infty$) | `25,0%` (5.219 J) | `31,2%` (1.133 J) | `46,9%` (525 J)   | `46,9%` (789 J)   | **`56,2%` (562 J)** | *(coperto da `4B/14B`)* | —                                     |

**Lettura chiave:** Il salto da *Track A* (`A2`) a *Track B* (`B5`) è statisticamente schiacciante su tutte le taglie piccole (`p < 0,0002` in ogni test accoppiato di McNemar; per `Qwen3 0.6B`, anche `B5 vs B3` è altamente significativo: `16–1`, $p = 0,000275$). L'aggiunta della sola prosa narrativa (`B2` rispetto a `B1`) lascia invariata l'accuratezza su `Qwen3 0.6B`, `Gemma2 2B` e `Qwen2.5 7B`, aumentando però l'ECPC tra il **+39,2%** e il **+84,4%**.

---

### 8.2 Campagna Accoppiata Cloud (`C0 → B3`, 24 Task *Insurance + Asia*, Roofline Tier-2 `UNCERTAIN`)

Sui modelli cloud Cohere (`mudilab_paired_summary.json`, `n=24`), l'effetto dell'architettura è confermato in modo parallelo:

| Modello Cloud (`UNCERTAIN`) | `C0`          | `A1`              | `A2`             | `B1`                  | `B2` (Costo Prosa)            | `B3`                       |
|:--------------------------- |:-------------:|:-----------------:|:----------------:|:---------------------:|:-----------------------------:|:--------------------------:|
| **`Command-A` (111B)**      | `0,0%` (0/24) | `50,0%` (232,0 J) | `75,0%` (60,2 J) | **`100,0%` (31,2 J)** | `100,0%` (58,3 J, **+86,9%**) | `95,8%` (18,7 J, `994 ms`) |
| **`Command-R7B` (7B)**      | `4,2%` (1/24) | `12,5%` (341,8 J) | `33,3%` (69,8 J) | `54,2%` (30,1 J)      | `62,5%` (52,3 J, **+100,7%**) | **`75,0%` (31,4 J)**       |

Nel test accoppiato aggregato cloud ($n=48$), **`B3` batte `C0`** (`40–0`, $p < 10^{-6}$), **`B3` batte `A1`** (`27–1`, $p < 10^{-6}$), **`B3` batte `A2`** (`15–0`, $p = 0,000061$) e **`B1` batte `A2`** (`13–2`, $p = 0,007385$). L'esperimento conferma inoltre che anche un modello da **111 miliardi di parametri** ottiene **`0/24` (0%)** in `C0` senza tool e spende **+86,9%** di energia extra in `B2` per la sola prosa narrativa.

---

### 8.3 Ablazione Scalare Completa `B5` (`0,6B → 120B`, 9 Configurazioni su 32 Task)

È l'esperimento centrale della relazione: fissa l'architettura vincente **`B5`** e varia scala del modello, quantizzazione e motore di decodifica sugli stessi **32 task stratificati** (`16 Insurance + 8 Asia + 8 Sachs`).

#### Parte A — Dominio Locale Hardware (`cpu_package`, Intel RAPL `VALID`)

| Modello & Motore (`B5`, $n=32$)     | Acc (`n/32`)             | Wilson CI 95%    | Lbl / Map Acc       | Ins / Asia / Sachs          | Lat. Media  | `E_gross` (J) | `ECPC` (J) | `E_inc` ECPC (J) | Tok Out  | Repair   | Stato Pareto             |
|:----------------------------------- |:------------------------:|:----------------:|:-------------------:|:---------------------------:|:-----------:|:-------------:|:----------:|:----------------:|:--------:|:--------:|:------------------------ |
| `TinyLlama 1.1B` (Ollama)           | `6,2%` (2/32)            | `[1,7–20,2]`     | `21,9%` / `21,9%`   | `0/16` · `0/8` · `2/8`      | 10,96 s     | 341,6         | 5.465,8    | 4.505,8          | 210,5    | 26/32    | Dominato                 |
| `Gemma2 2B` (Ollama)                | `53,1%` (17/32)          | `[36,4–69,1]`    | `87,5%` / `62,5%`   | `6/16` · `3/8` · `8/8`      | 15,95 s     | 484,3         | 911,6      | 766,4            | 144,8    | 13/32    | Dominato                 |
| **`Qwen3 0.6B Q6_K`** (Ollama)      | **`59,4%`** (19/32)      | `[42,3–74,5]`    | `84,4%` / `68,8%`   | `10/16` · `3/8` · `6/8`     | **6,68 s**  | **193,4**     | **325,7**  | **277,5**        | 186,6    | 13/32    | **Pareto** (min E)       |
| **`Qwen2.5 1.5B`** (Ollama)         | **`62,5%`** (20/32)      | `[45,2–77,1]`    | `100%` / `62,5%`    | `8/16` · `5/8` · `7/8`      | 8,18 s      | 233,7         | **373,9**  | **297,1**        | 142,0    | 12/32    | **Pareto** (interm.)     |
| `Llama3.2 3B Q8_0` (Ollama)         | `78,1%` (25/32)          | `[61,3–89,0]`    | `100%` / `78,1%`    | `12/16` · `6/8` · `7/8`     | 26,89 s     | 764,3         | 978,4      | 766,2            | 147,4    | 10/32    | Dominato (`Q8_0`)        |
| `Nemotron-3-Nano 4B` (Ollama)*      | `87,5%` (28/32)          | `[71,9–95,0]`    | `100%` / `87,5%`    | `14/16` · `6/8` · `8/8`     | 29,53 s     | 935,5         | 1.069,1    | 877,1            | 106,9    | 4/32     | Dominato da Qwen 4B      |
| **`Qwen3.5 4B` (`llama.cpp` GBNF)** | **`100,0%`** (**32/32**) | **`[89,3–100]`** | **`100%` / `100%`** | **`16/16` · `8/8` · `8/8`** | **14,58 s** | **471,0**     | **471,0**  | **379,4**        | **89,8** | **0/32** | **PARETO OTTIMO (100%)** |
| `Qwen3.5 4B` (`llguidance` Lark)    | `100,0%` (32/32)         | `[89,3–100]`     | `100%` / `100%`     | `16/16` · `8/8` · `8/8`     | 16,51 s     | 543,8         | 543,8      | 445,8            | 90,0     | 0/32     | +15,5% vs GBNF           |

*\*Nota metrologica: `Nemotron-3-Nano 4B` registra 29/32 run `VALID` su RAPL (3 run con jitter di sistema; mediana `23,41 s` e `729,4 J`), conseguendo comunque `8/8` sui controfattuali.*

#### Parte B — Riferimento Cloud Separato (`cloud_server`, Roofline Tier-2 `UNCERTAIN`)

| Modello Cloud (`B5`, $n=32$)                     | Acc (`n/32`)         | Wilson CI 95% | Lat. Media (Mediana) | `E_gross` Stima (Mediana) | `ECPC` Stima  | `E_inc` Stima | Tok Out Medi | Note                            |
|:------------------------------------------------ |:--------------------:|:-------------:|:--------------------:|:-------------------------:|:-------------:|:-------------:|:------------:|:------------------------------- |
| **`Nemotron 3.5 Super 120B MoE`** (NVIDIA Cloud) | **`100,0%`** (32/32) | `[89,3–100]`  | 10,75 s (4,26 s)     | **3.158,8 J** (1.321,3 J) | **3.158,8 J** | 2.632,3 J     | **1.011,5**  | 71,1% dell'energia su 8 task CF |

---

### 8.4 Ottimizzazioni Ingegneristiche: Audit KV-Cache (`-41,4%`), `B6` Cache Calda e `GBNF vs llguidance`

Sulla batteria *Insurance* (`n=16`, RAPL `VALID`), l'analisi dei profili di potenza CPU ha rivelato un fatto fisico cruciale: il **prefill AVX** assorbe mediamente **32,7 W**, contro **28,0 W** della fase di **decode GEMV**. Prima del riordino deterministico del prefisso di sistema (`B5` pre-fix), ogni query invalidava la KV-cache costringendo la CPU a ricalcolare l'intero schema del grafo a `32,7 W`.

| Configurazione su *Insurance* (`n=16`, RAPL `VALID`) | Acc (`n/16`)         | Latenza Media | `E_gross` (J) | `ECPC` (J) | Variazione vs `B5` Pre-Fix                       |
|:---------------------------------------------------- |:--------------------:|:-------------:|:-------------:|:----------:|:------------------------------------------------:|
| `Qwen3.5 4B` — `B3` (2-Step)                         | `87,5%` (14/16)      | 13,20 s       | 383,2         | 438,0      | —                                                |
| `Qwen3.5 4B` — `B4` (*PoT* `pgmpy` Sandbox)          | `68,8%` (11/16)      | 16,60 s       | 486,1         | 707,0      | Regressione accuratezza & ECPC                   |
| `Qwen3.5 4B` — `B5` Pre-Fix (KV-cache invalidata)    | `100,0%` (16/16)     | 28,58 s       | 934,6         | 934,6      | Baseline `B5`                                    |
| **`Qwen3.5 4B` — `B5` KV-Aligned**                   | **`100,0%` (16/16)** | **18,01 s**   | **548,1**     | **548,1**  | **`-41,4%` energia, `-37,0%` latenza**           |
| **`Qwen3.5 4B` — `B6` Warm KV-Cache (0 escalation)** | **`100,0%` (16/16)** | **9,38 s**    | **261,5**     | **261,5**  | **`-72,0%` vs pre-fix (`-52,3%` vs KV-aligned)** |
| `Qwen3 14B` — `B5` Pre-Fix (`4` timeout a 90 s)      | `100,0%*` (12/12*)   | 82,40 s       | 2.703,5       | 2.703,5    | 4 timeout esclusi                                |
| `Qwen3 14B` — `B5` KV-Aligned (0 timeout)            | `100,0%` (16/16)     | 54,61 s       | 1.607,5       | 1.607,5    | **`-40,5%` energia, 0 timeout**                  |
| `Qwen3 14B` — `B6` Warm KV-Cache                     | `100,0%` (16/16)     | 31,24 s       | 876,6         | 876,6      | `-67,6%` vs pre-fix                              |

**Confronto motori di decodifica (`GBNF` vs `llguidance` su `Qwen3.5 4B`, `n=32`):**  
Su CPU, `llama.cpp` con grammatica **`GBNF` nativa** raggiunge `32/32` a **`471,0 J`** (`14,58 s`), mentre `llama-server` con grammatica **`llguidance` Lark accoppiata nodo–stato** raggiunge identicamente `32/32` ma a **`543,8 J`** (`16,51 s`), introducendo un sovraccarico medio del **+15,5%** (+`72,8 J` / +`1,93 s`) dovuto al calcolo delle maschere lessicali dinamiche per nodo. Per `Qwen3.5:4b`, `GBNF` è quindi preferibile sul piano energetico, mentre `llguidance` offre garanzie formali più strette per modelli più deboli o grafi con domini di stati ad alto rischio di collisione.

---

### 8.5 Anti-Memorizzazione (Rete Base vs Perturbata) e *Overthinking* Cloud sui Controfattuali

1. **Verifica anti-memorizzazione (`Dirichlet(1)`):**  
   Nelle configurazioni `B5` con `Qwen3.5:4b` e `Nemotron 120B`, l'accuratezza è **`16/16` (100%) sulle reti canoniche** e **`16/16` (100%) sulle gemelle perturbate $\text{Dirichlet}(1)$**: lo scarto è esattamente **0,0 punti percentuali**, provando che la pipeline non attinge a numeri memorizzati durante il pre-addestramento ma esegue un autentico *grounding* neuro-simbolico.
2. **Analisi forense dell'*overthinking* sui controfattuali (`Nemotron 120B` vs `Qwen3.5 4B`):**  
   Disaggregando i 32 task per ramo della Scala di Pearl emerge un fenomeno strutturale di grande rilevanza energetica:

| Ramo di Pearl (`n=8` task per ramo) | `Qwen3.5 4B` (`GBNF`, RAPL) Tok Out | `Qwen3.5 4B` (`GBNF`, RAPL) `E_gross` (J) | `Nemotron 120B` (Cloud, Tier-2) Tok Out | `Nemotron 120B` (Cloud, Tier-2) `E_gross` (J) | Rapporto Energia (`120B / 4B`) |
|:----------------------------------- |:-----------------------------------:|:-----------------------------------------:|:---------------------------------------:|:---------------------------------------------:|:------------------------------:|
| **`cond_prob`** (Rung 1)            | 79,2                                | 426,6 J                                   | 311,5                                   | 988,7 J                                       | 2,3×                           |
| **`inter`** (Rung 2)                | 82,8                                | 465,1 J                                   | 385,2                                   | 1.214,0 J                                     | 2,6×                           |
| **`coherence`** (Rung 1)            | 93,6                                | 478,2 J                                   | 462,5                                   | 1.449,2 J                                     | 3,0×                           |
| **`counterfactual`** (Rung 3 — PNS) | **103,4** *(max 118)*               | **514,1 J**                               | **2.886,8** *(max 6.141 su `CF02`)*     | **8.983,3 J**                                 | **17,5×**                      |
| **Media Globale (32 task)**         | **89,8**                            | **471,0 J**                               | **1.011,5**                             | **3.158,8 J**                                 | **6,7×**                       |

Sebbene `Nemotron 120B` abbia a disposizione lo stesso solver deterministico `B5`, sui soli **8 task controfattuali** innesca lunghe catene di ragionamento latente (fino a **6.141 token** su `CF02`), bruciando **71.866,5 J** su **101.081,6 J** totali di campagna — ossia il **71,1%** dell'intera energia sui soli 8 controfattuali (e il **63,1%** sui soli 4 controfattuali di *Insurance* `CF01–CF04`, pari a `63.809 J`). Al contrario, la decodifica vincolata `GBNF` su `Qwen3.5:4b` mantiene l'output quasi costante tra tutti e quattro i rami (`79 → 103` token), garantendo tempi ed energie pienamente prevedibili.

---

## 9. Grafici di Pareto e Analisi Visiva

Tutti i 4 grafici sperimentali che seguono sono generati programmaticamente in formato vettoriale SVG da `scripts/generate_ncas_report_figures.py` leggendo direttamente i file JSON certificati delle campagne, mantenendo la rigorosa separazione grafica dei domini metrologici (`cpu_package` RAPL `VALID` vs `cloud_server` Roofline Tier-2 `UNCERTAIN`).

### 9.1 Frontiera di Pareto dell'Ablazione Scalare `B5` (`0,6B → 120B`)

![Frontiera di Pareto Ablazione B5](figure/fig_exp_1_pareto_ablazione_b5.svg)

**Lettura critica:** Nel pannello sinistro (misure hardware Intel RAPL `VALID`, scala logaritmica su ECPC), la frontiera di Pareto locale unisce tre soli modelli: **`Qwen3 0.6B`** (`325,7 J`, `59,4%`), **`Qwen2.5 1.5B`** (`373,9 J`, `62,5%`) e **`Qwen3.5 4B (GBNF)`** (**`471,0 J`, `100,0%`**). Tutti gli altri modelli (`TinyLlama 1.1B`, `Gemma2 2B`, `Llama3.2 3B Q8_0`, `Nemotron-3-Nano 4B` e `Qwen3.5 4B llguidance`) giacciono strettamente a destra/sotto la frontiera e risultano Pareto-dominati. Il riquadro destro, separato da barriera metrologica esplicita, mostra `Nemotron 120B MoE` in cloud (`3.158,8 J` stimati, `100,0%`), evidenziando il divario di ~6,7× a parità di accuratezza perfetta.

---

### 9.2 Confronto Completo `C0` vs Track A (`A1–A2`) vs Track B (`B1–B6`)

![Confronto C0 vs Track A vs Track B](figure/fig_exp_2_confronto_c0_track_a_b.svg)

**Lettura critica:** Il grafico affianca la progressione longitudinale sugli SLM locali (`n=32`, pannello sinistro) e sugli LLM cloud (`n=24`, pannello destro). Su entrambi i domini si osserva lo stesso gradiente monotono: `C0` è bloccato sullo zero; `Track A` (`A1–A2`) sblocca solo i modelli molto grandi pagando costi alti; `Track B` (`B1–B3`) trasforma anche i modelli medi (`3B–7B`) e abbatte l'ECPC; `B5` porta infine la curva degli SLM locali a una discontinuità positiva che culmina nel 100% di `Qwen3.5:4b`.

---

### 9.3 Impatto Ingegneristico della KV-Cache e di `GBNF` vs `llguidance`

![Impatto KV-Cache e GBNF vs llguidance](figure/fig_exp_3_kv_cache_e_gbnf_vs_llguidance.svg)

**Lettura critica:** Il pannello sinistro quantifica l'impatto dell'ingegneria di sistema su *Insurance* (`n=16`, RAPL): l'allineamento deterministico del prefisso statico risparmia il **41,4%** su `Qwen3.5 4B` (`934,6 J → 548,1 J`) e il **40,5%** su `Qwen3 14B` (`2.703,5 J → 1.607,5 J`, azzerando inoltre i 4 timeout a 90 s); il riutilizzo della cache calda in `B6` porta `Qwen3.5 4B` a **`261,5 J/query`**. Il pannello destro isola il confronto tra i motori di *constrained decoding* su `n=32`: entrambi centrano `32/32`, ma `GBNF` nativo risparmia `72,8 J/query` (`-13,4%` rispetto a `llguidance`, ovvero `llguidance` costa `+15,5%` su CPU).

---

### 9.4 Tassonomia degli Errori e Fenomeno dell'*Overthinking* sui Controfattuali

![Errori e Overthinking sui Controfattuali](figure/fig_exp_4_errori_e_overthinking_controfattuali.svg)

**Lettura critica:** Il pannello sinistro mostra come i fallimenti cambino natura lungo l'evoluzione progettuale: in `C0` dominano gli errori di calcolo/allucinazione numerica; in `Track A` (`A1–A2`) dominano i fallimenti di protocollo *ReAct* e chiamate tool malformate; in `B4` emergono errori di sintassi/API `pgmpy`; in `B5` gli errori sintattici spariscono completamente lasciando solo residui di *grounding* nei modelli `<4B` fino allo **zero assoluto** a `4B`. Il pannello destro confronta per ramo di Pearl i token e l'energia di `Nemotron 120B` rispetto a `Qwen3.5 4B`, rendendo visivamente inequivocabile l'esplosione energetica sui controfattuali (`8.983,3 J/query` vs `514,1 J/query`).

---

## 10. Guida al Pacchetto NCAS Allegato e Spiegazione di Tutti gli Script

Alla presente relazione è allegato l'archivio riproducibile **`NCAS_Pacchetto_Allegato_Relazione.zip`**, costruito automaticamente dallo script `scripts/build_ncas_deliverable_zip.py`.

### 10.1 Contenuto, Sicurezza e Garanzie del Pacchetto Allegato

- **Contenuto incluso:** intero codice sorgente Python di NCAS (`mudilab_sut/`), orchestratore backend (`src/server/mudilabService.ts`), dati certificati `.bif`/`.csv`/`.json`, copia storica immutabile (`mudilab_sut/original_ref/`), suite test unitari e di contratto, script di campagne live e generazione figure/tesi, la presente relazione (Markdown + LaTeX + 6 SVG), una guida operativa `README_PACCHETTO_NCAS.md` e l'elenco completo delle impronte crittografiche `MANIFEST_SHA256.txt`.
- **Esclusioni rigorose di sicurezza:** l'archivio esclude categoricamente `.env`, chiavi API, token, `node_modules/`, `__pycache__/`, file `.pyc`, log temporanei e cartelle `.git/`.

### 10.2 Inventario Completo e Spiegazione di Tutti gli Script del Pacchetto

#### A. Nucleo Causale, Verifica Simbolica e Strategie (`mudilab_sut/`)

| Percorso Script / Modulo                      | Righe | Responsabilità, Input e Output                                                                                                                                                                                                                                                                                                                      |
|:--------------------------------------------- |:-----:|:--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mudilab_sut/fixed_core/bif_engine.py`        | 876   | **Motore causale esatto in puro Python/NumPy.** Carica reti `.bif`, esegue eliminazione di variabili esatta per `cond_prob`, `inter` (grafo mutilato `do(X)`), `coherence` (soglia `0.60`) e `counterfactual` (bound esatti PNS Tian–Pearl Eq. 17). Cross-verificato `161/161` contro `pyAgrum`.                                                    |
| `mudilab_sut/fixed_core/tools_fixed.py`       | 205   | **Tool causali riparati (`BUG-01..07`).** Espone `read_graph`, `cond_prob`, `inter`, `coherence`, `counterfactual` con zero `eval()`, supporto multi-evidenza, gestione `IncompatibleEvidence` e percorsi confinati.                                                                                                                                |
| `mudilab_sut/fixed_core/normalizer.py`        | 359   | **Normalizzatore canonico deterministico.** Ripulisce fence Markdown, spacchetta payload annidati (`arguments`), normalizza maiuscole/minuscole e sinonimi sul vocabolario legale del `.bif` tracciando ogni trasformazione.                                                                                                                        |
| `mudilab_sut/fixed_core/semantic_verifier.py` | 709   | **Soft Schema-Linker, Verificatore Simbolico a 6 Invarianti e Generatore Grammatiche.** Estrae candidati lessicali (`<1 ms`, `0 J`), verifica i 6 invarianti prima del solver, produce diagnostica mirata per il micro-repair `B5` e compila dinamicamente sia lo JSON Schema (`GBNF`) sia la grammatica Lark accoppiata nodo–stato (`llguidance`). |
| `mudilab_sut/fixed_core/pgmpy_sandbox.py`     | 962   | **Sandbox AST sicura per la strategia `B4` (*Program-of-Thought*).** Analizza l'AST Python del codice generato dall'LLM bloccando import/builtin pericolosi, confina l'accesso al solo file `.bif` della query ed esegue inferenza con cattura controllata degli errori.                                                                            |
| `mudilab_sut/fixed_core/evaluator.py`         | 1.059 | **Oracolo certificato `mudilab-oracle/2.1.1`.** Valuta le risposte di tutte le strategie (`C0`, `A1–B6`) con tolleranza unificata `0.0005`, rimuove blocchi `<think>`, respinge numeri contraddittori o da stack-trace e implementa i test statistici (Wilson CI 95%, McNemar esatto).                                                              |
| `mudilab_sut/fixed_core/benchmark_builder.py` | 352   | **Generatore certificato dei benchmark e delle reti perturbate.** Costruisce le reti gemelle $\text{Dirichlet}(1)$ anti-memorizzazione, filtra i casi degeneri (bordi `0.0`/`1.0` o intervalli nulli) e salva manifest con impronte SHA-256.                                                                                                        |
| `mudilab_sut/fixed_core/api_bridge.py`        | 759   | **Confine *black-box* JSON-CLI tra CasualWatt e NCAS.** Riceve comandi JSON su `stdin` e restituisce risultati tipizzati su `stdout` (caricamento suite, schema-linking, generazione grammatiche, verifica simbolica, esecuzione solver, sandbox `B4`, valutazione oracolo).                                                                        |
| `mudilab_sut/fixed_core/__init__.py`          | 49    | Esporta l'interfaccia pubblica pulita del sottopacchetto `fixed_core`.                                                                                                                                                                                                                                                                              |
| `mudilab_sut/strategies/runner.py`            | 588   | **Runner Python delle strategie `C0`, `A1–B6`.** Implementa la logica modulare delle pipeline causali, il calcolo metriche aggregate (accuratezza, ECPC, Wilson CI) e l'esportazione strutturata per ispezione offline.                                                                                                                             |
| `mudilab_sut/strategies/__init__.py`          | 6     | Inizializzazione del sottopacchetto `strategies`.                                                                                                                                                                                                                                                                                                   |

#### B. Orchestrazione Backend CasualWatt (`src/server/`)

| Percorso Script / Modulo       | Righe | Responsabilità, Input e Output                                                                                                                                                                                                                                                                                                                                                                                                                         |
|:------------------------------ |:-----:|:------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/server/mudilabService.ts` | 2.582 | **Orchestratore full-stack Dual-Engine lato server.** Espone gli endpoint API di esecuzione delle strategie `C0..B6`, gestisce il prefisso statico *KV-cache aligned*, integra gli adattatori `Ollama` (`GBNF`), `llama-server` (`llguidance` Lark) e Cloud (`NVIDIA`/`Cohere`), applica la sanificazione profonda pre-tool, gestisce il ciclo di *micro-repair* con rollback, l'escalation `B6` e la raccolta della telemetria energetica CasualWatt. |

#### C. Campagne Sperimentali, Test Automatici e Generazione Artefatti (`scripts/` e `mudilab_sut/tests/`)

| Percorso Script / Modulo                  | Righe | Responsabilità, Input e Output                                                                                                                                                                                                                                                                                                                     |
|:----------------------------------------- |:-----:|:-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mudilab_sut/tests/test_mudilab_sut.py`   | 1.104 | **Suite di 24 test unitari e di regressione NCAS.** Verifica `BUG-01..07`, cross-check `161/161` su *Insurance*, integrità SHA-256 dei `.bif`, 23 casi *golden* dell'oracolo, tolleranza unificata `0.0005`, sandbox `B4`, verificatore a 6 invarianti, grammatica `llguidance` e suite `bnlearn` *Asia* e *Sachs*.                                |
| `scripts/run_mudilab_live_campaign.py`    | 518   | **Runner CLI riproducibile per campagne sperimentali live.** Esegue campagne multi-modello e multi-strategia contro il server CasualWatt con campionamento stratificato (`--suites insurance_161:2 asia_bnlearn:1 sachs_bnlearn:1`), salvataggio incrementale, ripresa automatica (`--resume`) e calcolo finale di accuratezza, Wilson CI ed ECPC. |
| `scripts/generate_ncas_report_figures.py` | ~590  | **Generatore programmatico delle 6 figure SVG di questa relazione.** Legge direttamente i JSON certificati delle campagne e produce i 2 diagrammi architetturali e i 4 grafici sperimentali con validazione XML automatica.                                                                                                                        |
| `scripts/generate_mudilab_thesis_pack.py` | 810   | **Generatore del pacchetto tabelle/figure LaTeX di tesi.** Aggrega i JSON sperimentali in tabelle `booktabs`, test di McNemar e grafici ausiliari in `docs/tesi_mudilab/`.                                                                                                                                                                         |
| `scripts/build_ncas_deliverable_zip.py`   | ~170  | **Script di confezionamento dell'archivio allegato.** Crea `NCAS_Pacchetto_Allegato_Relazione.zip` escludendo ogni segreto/file temporaneo e generando `README_PACCHETTO_NCAS.md` e `MANIFEST_SHA256.txt`.                                                                                                                                         |
| `scripts/test_evaluation_methods.ts`      | 3.000 | **Suite di verifica TypeScript dei metodi di valutazione e metrologia CasualWatt.** Verifica modelli energetici (`EMI/RAPL`, `Roofline Tier-2`), separazione domini e metriche ECPC.                                                                                                                                                               |
| `scripts/test_server_and_contracts.ts`    | 1.216 | **Test automatici dei contratti API e del confine *black-box*.** Garantisce che gli endpoint NCAS e la telemetria rispettino gli schemi previsti senza regressioni.                                                                                                                                                                                |

#### D. Dati Certificati e Riferimento Storico Immutabile (`mudilab_sut/data/` e `mudilab_sut/original_ref/`)

| Percorso                      | Contenuto e Ruolo                                                                                                                                                 |
|:----------------------------- |:----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mudilab_sut/data/insurance/` | `insurance_grafo.bif` (SHA-256 `39f9e706...`), `insurance_grafo_perturbato.bif` (`8b572235...`), `benchmark_161.csv` (`91a5a809...`), `dati.csv`, `manifest.json` |
| `mudilab_sut/data/bnlearn/`   | `asia.bif`, `asia_perturbed.bif`, `asia_benchmark.json` (24 task), `sachs.bif`, `sachs_perturbed.bif`, `sachs_benchmark.json` (24 task)                           |
| `mudilab_sut/original_ref/`   | Copia immutabile in sola lettura dei 6 file originali (`agents.py`, `tools.py`, `funtions.py`, `insurance_grafo.bif`, `dati.csv`, `FINAL.ipynb`)                  |

### 10.3 Comandi Rapidi per la Verifica da Parte dei Relatori

Dopo l'estrazione dell'archivio `NCAS_Pacchetto_Allegato_Relazione.zip`, è possibile verificare l'integrità dell'intero nucleo causale e dell'oracolo in meno di due secondi con Python 3 (`numpy` installato):

```bash
# 1. Eseguire tutti i 24 test unitari e di regressione (incluso cross-check 161/161 e SHA-256)
python3 -m unittest discover -s mudilab_sut/tests -v

# 2. Verificare la sintassi di tutti i moduli Python NCAS
python3 -m py_compile mudilab_sut/fixed_core/*.py mudilab_sut/strategies/*.py scripts/run_mudilab_live_campaign.py

# 3. Esempio di lancio campagna stratificata 32 task (con server CasualWatt attivo su porta 3000)
python3 scripts/run_mudilab_live_campaign.py \
  --base-url http://localhost:3000 \
  --suites insurance_161:2 asia_bnlearn:1 sachs_bnlearn:1 \
  --strategies B5 \
  --models ollama:qwen3.5:4b \
  --output risultati_b5_qwen35_4b.json
```

---

## 11. Conclusioni, Risposta alla Domanda Scientifica, Minacce alla Validità, Sviluppi Futuri e Bibliografia

### 11.1 Risposta Finale alla Domanda Scientifica Iniziale (RQ0)

Alla luce di tutte le campagne condotte su 3 domini causali (`Insurance`, `Asia`, `Sachs`), reti perturbate anti-memorizzazione e 14 configurazioni di modelli da `0,6B` a `120B`, la risposta alla domanda iniziale — *«Un modello SLM, utilizzando tool e strumenti esterni, può eguagliare o superare le prestazioni di un LLM di frontiera risparmiando energia?»* — è **SÌ, sotto due condizioni necessarie e sperimentalmente caratterizzate**:

1. **Condizione architetturale (delega simbolica + vincolo formale):** L'SLM non riesce a competere in modalità *closed-book* (`C0`: `0%`) né in agenti *ReAct* liberi (`A1–A2`: `0–12,5%` sotto `3B`). Diventa invece pari ai modelli di frontiera quando inserito in una **pipeline neuro-simbolica vincolata (`B5`/`B6`)** che separa rigorosamente il *grounding* semantico (JSON vincolato da `GBNF`/`llguidance`, verificatore a 6 invarianti, prefisso KV-aligned) dal calcolo matematico esatto (solver deterministico `.bif`).
2. **Condizione di scala (soglia di *grounding* a `4B`):** Sotto i `4B` parametri, anche con grammatica perfetta, permangono ambiguità di mappatura nodo–stato (`59,4%` a `0,6B`, `62,5%` a `1,5B`, `78,1%` a `3B`). A **`4B` (`Qwen3.5:4b`, `Q4_K_M`, `GBNF`)**, la soglia viene superata raggiungendo **`32/32` (`100,0%`, Wilson CI `[89,3%–100%]`)** con **`471,0 J/query`** (Intel RAPL `VALID`, `261,5 J/query` con cache calda in `B6`), eguagliando l'accuratezza perfetta di **`Nemotron 3.5 Super 120B MoE`** (`32/32`) a fronte di un costo energetico stimato in cloud di **`3.158,8 J/query`** (~**6,7×** più alto, con picchi di **17,5×** sui controfattuali per *overthinking*).

### 11.2 Minacce alla Validità (*Wohlin et al.*)

- **Validità interna:** Su workstation locali, eventuali processi in background possono introdurre jitter nei contatori Intel RAPL (come segnalato per 3/32 run di `Nemotron-3-Nano 4B`). Mitigazione: campionamento del baseline di idle pre-query, calcolo di `E_inc`, tagging automatico di validità (`VALID`/`UNCERTAIN`) e reporting di medie e mediane.
- **Validità di costrutto:** L'energia dei modelli cloud non è misurabile direttamente a livello di morsetto hardware dall'esterno e dipende dal modello **Roofline Tier-2** (H100 SXM5, PUE 1,2). Mitigazione: separazione tassativa dei due domini metrologici in ogni tabella e figura; nessun confronto aritmetico misto non dichiarato.
- **Validità esterna:** I 3 domini valutati (*Insurance*, *Asia*, *Sachs*) sono reti bayesiane discrete di dimensione piccola/media (8–27 nodi) con 32 task nella fetta comparativa unificata. Mitigazione: diversificazione su tre settori distinti (assicurativo, medico, biologico), gemelle perturbate $\text{Dirichlet}(1)$ e verifica completa `161/161` su *Insurance*.
- **Validità delle conclusioni:** Su $n=32$, un'accuratezza del `100%` mantiene un intervallo di confidenza di Wilson `[89,3%–100%]`. Mitigazione: affiancamento costante di Wilson CI 95% e test accoppiati esatti di McNemar ($p < 0,0002$ per il salto `B5 vs A2`).

### 11.3 Sviluppi Futuri

1. **Estensione a reti di grande scala (`50–200+` nodi):** integrare un *retriever* gerarchico di sottografi prima del *soft schema-linker* per mantenere compatto il prefisso KV-aligned anche su reti industriali (*Alarm*, *Win95pts*, *Pathfinder*).
2. **Esecuzione locale su GPU consumer / NPU dedicata:** ripetere l'ablazione `B5` misurando con NVML (`gpu_board` `VALID`) per quantificare l'ulteriore calo energetico e di latenza rispetto alla sola CPU AVX/GEMV.
3. **Generalizzazione a modelli causali strutturali continui e query multi-step:** estendere il verificatore a 6 invarianti e la grammatica Lark a SCM continui, identificazione *back-door/front-door* automatica e interventi composti multi-variabile.

### 11.4 Bibliografia Essenziale Verificata

1. **Aggarwal, P., Madaan, A., Anand, A., Potharaju, S. P., Mishra, S., Zhou, P., Gupta, A., Rajagopal, D., Kappaganthu, K., Yang, Y., Upadhyay, S., Mausam, & Faruqui, M.** (2024). *AutoMix: Automatically Mixing Language Models*. Advances in Neural Information Processing Systems (NeurIPS 2024).
2. **Banerjee, D., et al.** (2025). *CRANE: Reasoning with Constrained LLM Generation*. Proceedings of the 42nd International Conference on Machine Learning (ICML 2025).
3. **Binder, J., Koller, D., Russell, S., & Kanazawa, K.** (1997). *Adaptive Probabilistic Networks with Hidden Variables*. Machine Learning, 29(2–3), 213–244. (Rete *Insurance*, disponibile su `https://www.bnlearn.com/bnrepository/discrete-medium.html#insurance`).
4. **Chen, L., Zaharia, M., & Zou, J.** (2024). *FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance*. Transactions on Machine Learning Research (TMLR 2024).
5. **Chen, W., Ma, X., Wang, X., & Cohen, W. W.** (2023). *Program of Thoughts Prompting: Disentangling Computation from Reasoning for Numerical Reasoning Tasks*. Transactions on Machine Learning Research (TMLR 2023).
6. **Geng, S., Josifoski, M., Peyrard, M., & West, R.** (2023). *Grammar-Constrained Decoding for Structured NLP Tasks without Finetuning*. Proceedings of EMNLP 2023.
7. **Geng, S., Cooper, H., Moskal, M., Jenkins, S., Berman, J., Ranchin, N., West, R., Horvitz, E., & Nori, H.** (2025). *Generating Structured Outputs from Language Models: Benchmark and Studies (JSONSchemaBench)*. arXiv:2501.10868.
8. **Huang, J., Chen, X., Mishra, S., Zheng, H. S., Yu, A. W., Song, X., & Zhou, D.** (2024). *Large Language Models Cannot Self-Correct Reasoning Yet*. International Conference on Learning Representations (ICLR 2024).
9. **Jin, Z., Chen, Y., Leeb, F., Gresele, L., Kamal, O., Lyu, Z., Blin, K., Gonzalez Adauto, F., Kleiman-Weiner, M., Sachan, M., & Schölkopf, B.** (2023). *CLadder: Assessing Causal Reasoning in Language Models*. Advances in Neural Information Processing Systems (NeurIPS 2023).
10. **Kamoi, R., Zhang, Y., Zhang, N., Han, J., & Zhang, R.** (2024). *When Can LLMs Actually Correct Their Own Mistakes? A Critical Survey of Self-Correction of LLMs*. Transactions of the Association for Computational Linguistics (TACL 2024).
11. **Kurtic, E., Marques, A., Pandit, S., Kurtz, M., & Alistarh, D.** (2025). *Give Me BF16 or Give Me Death? Accuracy-Performance Trade-Offs in LLM Quantization*. Findings of ACL 2025.
12. **Lauritzen, S. L., & Spiegelhalter, D. J.** (1988). *Local Computations with Probabilities on Graphical Structures and their Application to Expert Systems*. Journal of the Royal Statistical Society: Series B, 50(2), 157–224. (Rete *Asia*, disponibile su `https://www.bnlearn.com/bnrepository/discrete-small.html#asia`).
13. **Maamari, F., Abubaker, F., Jaroslawicz, D., & Mehendale, A.** (2024). *The Death of Schema Linking? Text-to-SQL in the Age of Well-Reasoned Language Models*. NeurIPS 2024 Workshop on Table Representation Learning.
14. **Sachs, K., Perez, O., Pe'er, D., Lauffenburger, D. A., & Nolan, G. P.** (2005). *Causal Protein-Signaling Networks Derived from Multiparameter Single-Cell Data*. Science, 308(5721), 523–529. (Rete *Sachs*, disponibile su `https://www.bnlearn.com/bnrepository/discrete-small.html#sachs`).
15. **Scutari, M.** *bnlearn — Bayesian Network Repository*. Online: `https://www.bnlearn.com/bnrepository/`.
16. **Suzgun, M., Yuksekgonul, M., Bianchi, F., Jurafsky, D., & Zou, J.** (2025). *Belief in the Machine: Investigating Epistemological Blind Spots of Language Models*. Nature Machine Intelligence, 7.
17. **Tam, Z. R., Wu, C.-K., Tsai, Y.-L., Lin, C.-Y., Lee, H.-Y., & Chen, Y.-N.** (2024). *Let Me Speak Freely? A Study on the Impact of Format Restrictions on Performance of Large Language Models*. EMNLP 2024 Industry Track.
18. **Tian, J., & Pearl, J.** (2000). *Probabilities of Causation: Bounds and Identification*. Annals of Mathematics and Artificial Intelligence, 28(1–4), 287–313.
19. **Truong, T. H., Baldwin, T., Verspoor, K., & Cohn, T.** (2023). *Language Models are Not Naysayers: An Analysis of Language Models on Negation Benchmarks*. Proceedings of *SEM 2023.
20. **Wilhelm, P., et al.** (2025). *Analyzing the Energy Consumption of LLM Inference Systems (Prefill vs Decode & KV-Cache)*. Proceedings of EuroMLSys 2025.
21. **Yao, S., Zhao, J., Yu, D., Du, N., Shafran, I., Narasimhan, K., & Cao, Y.** (2023). *ReAct: Synergizing Reasoning and Acting in Language Models*. International Conference on Learning Representations (ICLR 2023).
