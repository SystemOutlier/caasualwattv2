# Relazione per la Relatrice: Evoluzione di MUDILab, Correzioni Effettuate e Confronto delle 5 Versioni

**Oggetto**: Sintesi chiara delle correzioni apportate alla pipeline causale **MUDILab**, delle idee progettuali sviluppate a partire dalla relazione del 29 ottobre 2026 e dell'impostazione dei test sperimentali che verranno allegati a valle delle campagne di misura.  
**Principio di integrità**: Tutti i file originali (`agents.py`, `tools.py`, `funtions.py`, `insurance_grafo.bif`, `dati.csv`, `FINAL.ipynb`) sono stati conservati **intatti** come riferimento storico. Tutte le correzioni e le nuove versioni lavorano su una copia separata e verificabile.

---

## 1. L'obiettivo del lavoro

L'obiettivo di questa parte della tesi è valutare la pipeline **MUDILab** non solo dal punto di vista della **correttezza causale**, ma anche da quello dell'**efficienza energetica** (misurando quanta energia serve per ottenere una risposta *realmente esatta*, tramite la metrica **ECPC — Energy Cost per Correct Answer**, espressa in Joule per risposta corretta).

Perché questa misura sia attendibile, però, bisogna essere certi di due cose:
1. che il codice di calcolo non contenga errori tecnici che falsino i risultati;
2. che i numeri restituiti vengano davvero dal calcolo sulla Rete Bayesiana e **non** siano inventati dal modello linguistico.

---

## 2. Cosa non funzionava nei file originali e come è stato corretto

Riprendendo e completando l'analisi avviata il 29 ottobre 2026, abbiamo risolto in modo sistematico i problemi che impedivano alla pipeline originale di eseguire correttamente i quattro tipi di ragionamento causale (*probabilità condizionata*, *intervento*, *coerenza* e *controfattuale*).

### 2.1 Problemi che bloccavano l'avvio o la portabilità
- **Client e modelli non definiti**: nel file degli agenti mancava il modulo `client`, i client dei modelli erano lasciati vuoti e la lista di istruzioni `prompt_descr` era scritta come tupla anziché come testo. Abbiamo introdotto un livello di collegamento indipendente che supporta sia modelli locali (via Ollama nativo) sia modelli Cloud.
- **Percorsi fissi legati a un singolo PC**: `cau_inference` puntava a un percorso locale Windows (`C:/Users/Samsung/...`) e `funtions.py` cercava `DATI.csv` nella cartella corrente. Ora tutti i file delle reti vengono risolti in modo portabile rispetto al progetto.
- **Firma dei tool troppo rigida per i modelli**: `read_graph(path)` richiedeva un percorso obbligatorio senza valore predefinito. Nei test preliminari di ottobre, **14 modelli su 15** fallivano proprio perché dovevano "indovinare" il percorso del file (passando URL, stringhe casuali o la domanda stessa). Ora `read_graph()` non richiede argomenti e `cau_inference` ha parametri chiari e tipizzati.
- **Problema di comunicazione con Ollama (`/v1` vs `/api/chat`)**: avevamo scoperto che l'interfaccia `/v1` restituiva `tool_calls: null` anche quando il modello sapeva chiamare i tool. Passando all'interfaccia nativa `/api/chat`, i modelli possono invocare correttamente i tool senza penalizzazioni artificiali.

### 2.2 Problemi di logica, sicurezza e calcolo
- **Rimozione di `eval()`**: il vecchio codice usava `eval(features)` sulla risposta del modello, rischiando crash immediati appena l'LLM aggiungeva un commento o un blocco Markdown (oltre a essere insicuro). È stato sostituito da un lettore JSON sicuro.
- **Ramo controfattuale irraggiungibile**: nel classificatore mancava l'etichetta `counterfactual` (c'era `influence`), mentre nel tool era scritta con un refuso (`'conterfactual'`). Ora tutti e 4 i rami (*probabilità condizionata*, *intervento*, *coerenza*, *controfattuale*) usano nomi coerenti e sono tutti raggiungibili.
- **Evidenze multiple in `coherence` e interventi multi-variabile**: nel ramo `coherence`, la condizione `list(input_.keys()) == 2` confrontava una lista con un numero (risultando sempre falsa e ignorando dalla seconda evidenza in poi); nel ramo `intervention`, con 3 o più variabili la formula non veniva definita e il codice andava in errore. Entrambi i rami ora gestiscono un numero qualsiasi di variabili.
- **Calcolo dei controfattuali indipendente da `DATI.csv`**: il calcolo originale dei bound controfattuali (`g_bin` e `cobound`) presentava errori di variabili non definite nei rami secondari e stimava la probabilità marginale $P(Y)$ leggendola da `DATI.csv` (che presentava anche celle invalide e produceva risultati incoerenti su reti diverse). Ora tutte le probabilità — inclusi i bound di Tian–Pearl — vengono calcolate **direttamente sulla Rete Bayesiana (`.bif`)** tramite inferenza esatta, verificata con **161 corrispondenze esatte su 161** rispetto a `pyAgrum`.

---

## 3. Le idee progettuali sviluppate

Oltre alle correzioni tecniche, il lavoro si basa su **quattro idee chiave** nate dall'osservazione sperimentale:

### Idea 1 — Non far chiamare i tool ai modelli, ma da Python
Nei test di ottobre sui modelli locali fino a 8 miliardi di parametri, lasciare che fosse il modello a decidere e invocare `cau_inference` portava quasi sempre al fallimento (**0 run validi su 15**), mentre il modello continuava a scrivere comunque un numero plausibile ma inventato.  
Da qui è nata la nostra idea centrale: **togliere la chiamata del tool dalle mani del modello**. Il modello fa solo ciò in cui è affidabile (capire che tipo di domanda è e tradurla in un dizionario strutturato `input`/`output`), mentre **Python controlla i dati e invoca direttamente `cau_inference`**.

### Idea 2 — Normalizzare il linguaggio naturale invece di scartarlo rigidamente
Analizzando 321 esecuzioni storiche intermedie (con accuratezza ferma al 34%), avevamo visto che la classificazione era ormai al 100% e il motore di calcolo al 100%, ma quasi tutti gli errori nascevano nella traduzione delle parole dell'utente nei nomi esatti della rete (ad esempio, il modello scriveva *"fifty thousand dollars"* invece dello stato della rete `'FiftyThou'`, oppure *"working-class"* invece di `'Prole'`), oppure per controlli troppo rigidi sulle citazioni testuali.  
Abbiamo quindi introdotto un **normalizzatore canonico trasparente**: trasforma automaticamente le espressioni equivalenti nello stato legale della rete (tenendo traccia di ogni correzione fatta) ed evita falsi scarti prima del calcolo.

### Idea 3 — Separare il calcolo dalla spiegazione per ridurre l'energia
Nelle misure del 29 ottobre avevamo osservato che:
- il calcolo causale da Python costa pochissimo (**1–5 Joule**, circa 50 millisecondi);
- **oltre il 70% dell'energia totale** veniva speso nell'ultimo passaggio per far scrivere al modello una spiegazione discorsiva.  
Separare il calcolo della risposta dalla generazione della spiegazione permette quindi di progettare versioni molto più parche nei consumi quando serve solo il risultato esatto, e di misurare con precisione quanto "costa in energia" chiedere una spiegazione in linguaggio naturale.

### Idea 4 — Verificare che i modelli non rispondano "a memoria" e su più domini
Le 9–12 query iniziali presentavano diverse ambiguità interpretative. Per avere test solidi e inattaccabili:
- usiamo una batteria certificata di **161 query** sulla rete **Insurance**, più due reti standard della letteratura (`bnlearn`): **Asia** (ambito medico, 8 nodi) e **Sachs** (ambito biologico, 11 nodi);
- per ogni rete abbiamo creato una **versione perturbata** con gli stessi identici nodi e archi ma con probabilità ricalcolate: un modello che risponde "a memoria" fallisce sulla rete perturbata, dimostrando immediatamente se il sistema sta davvero interrogando il grafo.

---

## 4. Le 5 versioni implementate (e il controllo senza tool)

Per non limitarci a presentare la nostra soluzione, ma **dimostrare sperimentalmente** se e quando conviene far chiamare i tool a Python rispetto al farli chiamare al modello, abbiamo organizzato il confronto in **5 versioni** (divise in due gruppi, più un controllo di base senza tool):

### Gruppo B — L'idea sviluppata: *è Python a chiamare il tool*
In queste tre versioni l'LLM produce solo testo strutturato (etichetta e dizionario JSON) e Python esegue sempre il calcolo deterministico:

1. **`B1` — Python 2-Passi (Solo Risultato)**
   - *Come funziona*: il modello fa 2 passi rapidi (prima classifica il ramo causale, poi estrae il dizionario `input`/`output`); Python normalizza i nomi ed esegue `cau_inference`, restituendo il valore esatto **senza generare prosa finale**.
   - *A cosa serve*: rappresenta la configurazione più orientata al **minimo consumo energetico** per risposta corretta.

2. **`B2` — Python 3-Passi (Risultato + Spiegazione)**
   - *Come funziona*: fa esattamente gli stessi due passi e lo stesso calcolo di `B1`, ma aggiunge un 3° passo in cui il modello riceve il risultato esatto già calcolato e scrive una breve spiegazione causale in 2 frasi.
   - *A cosa serve*: corrisponde alla nostra pipeline completa di ottobre; confrontandola con `B1` misuriamo esattamente **quanto costa in energia aggiungere la spiegazione** a parità di accuratezza matematica.

3. **`B3` — Python Passo Singolo (+ Riparazione automatica)**
   - *Come funziona*: unisce classificazione ed estrazione in **1 solo passaggio** (un unico JSON con etichetta, input e output). Solo se il controllo di Python rileva un nome o uno stato non valido, concede al modello al massimo **1 tentativo guidato di correzione**.
   - *A cosa serve*: verifica se comprimere i primi due passi in una sola chiamata riduca ulteriormente tempo ed energia rispetto a `B1`, mantenendo alta l'accuratezza.

---

### Gruppo A — Il controllo sperimentale: *è il modello a chiamare i tool*
Queste due versioni riprendono l'impostazione originale della pipeline, ma con tutti i bug tecnici risolti (trasporto nativo `/api/chat`, firme corrette, niente `eval()`), in modo da poterle confrontare alla pari con il Gruppo B. Se il modello risponde a parole senza chiamare `cau_inference`, il tentativo viene segnato come fallito (nessun aiuto silenzioso da Python).

4. **`A1` — Tool-Calling LLM (Schema Corretto)**
   - *Come funziona*: il modello riceve solo i due tool corretti (`read_graph()` e `cau_inference`) e deve decidere da solo se ispezionare prima il grafo e poi chiamare il calcolo.
   - *A cosa serve*: misura in modo equo come si comporta la pipeline originale una volta eliminati gli errori tecnici di partenza.

5. **`A2` — Tool-Calling LLM (Guidato con Catalogo)**
   - *Come funziona*: lascia al modello l'autonomia di chiamare i tool, ma gli fornisce subito nel prompt l'elenco compatto di nodi e stati della rete e le regole per non confondere variabili simili (es. *danno all'auto* vs *gravità dell'incidente*).
   - *A cosa serve*: mette l'approccio "il modello chiama i tool" nelle migliori condizioni possibili, così il confronto con il Gruppo B isola solo la differenza tra **orchestrazione Python** e **orchestrazione autonoma del modello**.

---

### Controllo di base (`C0` — Senza MUDILab / Zero-Tool)
Accanto alle 5 versioni è previsto un controllo **`C0`**: il modello riceve la descrizione della rete e risponde direttamente **senza poter usare alcun tool né motore causale**. Serve a dimostrare di quanto MUDILab (sia nel Gruppo A sia nel Gruppo B) migliora l'accuratezza e riduce le allucinazioni rispetto a interrogare un LLM da solo.

### Tabella riassuntiva delle configurazioni

| Versione | Chi chiama `cau_inference` | Passi del modello | Spiegazione finale | Scopo nel confronto |
| :--- | :---: | :---: | :---: | :--- |
| **`B1`** | **Python** | 2 passi | No | Massima efficienza energetica (solo calcolo esatto) |
| **`B2`** | **Python** | 3 passi | Sì | Misurare il costo energetico aggiunto dalla spiegazione |
| **`B3`** | **Python** | 1 passo (+ max 1 repair) | No | Verificare se il passo unico batte `B1` su latenza ed energia |
| **`A1`** | **Modello (LLM)** | 1–3 turni | Da tool/modello | Pipeline originale riparata (riferimento equo) |
| **`A2`** | **Modello (LLM)** | 1–3 turni | Da tool/modello | Massimo potenziale del tool-calling gestito dal modello |
| *`C0`* | *Nessuno (controllo)* | *1 passo diretto* | *Risposta diretta* | *Baseline senza MUDILab per misurare il guadagno reale* |

---

## 5. Risultati dei Test Sperimentali (Allegati)

Tutti i test previsti sono stati eseguiti e verificati sul codice attuale. Per chiarezza metodologica, i risultati sono riportati distinguendo **tre livelli**: (1) i test automatici di correttezza del software e dell'oracolo causale, (2) la campagna sperimentale accoppiata multi-dominio con modelli live, e (3) il confronto preliminare su modelli locali con sensore fisico CPU (`cpu_package`), mantenuto separato dalle stime Cloud (`cloud_server`).

### 5.1 Verifica automatica del codice e dell'oracolo causale
Prima di misurare i modelli linguistici, abbiamo verificato che l'intera infrastruttura di calcolo e misura fosse priva di errori:
- **Suite di test `mudilab_sut`**: **42 test su 42 superati** (`27` sul nucleo BIF + `15` sulle estensioni di generalizzazione SCM/SMT), inclusi i test di regressione sui 7 bug storici (`BUG-01`..`BUG-07`), il normalizzatore canonico, la certificazione indipendente a 4 motori (`Exact-VE`, Enum+LP, `pgmpy`, `pyAgrum`) su *Insurance* (161/161), *Asia* (24/24) e *Sachs* (24/24) con bound PNS non binari a coppia **Li & Pearl (2024)** (`mudilab-oracle/2.3.0`, tolleranza unificata `0.0005`), l'isolamento dello split `held-out` e gli oracoli deterministici `ncas-scm-oracle/1.0.0` e `ncas-smt-oracle/1.0.0`.
- **Suite metrologica `casualwatt_core`**: **106 test su 106 superati** (gestione baseline pre/post, controllo qualità del segnale, aggregazione energetica, calcolo ECPC e statistiche accoppiate).
- **Contratti TypeScript e server**: tutte le verifiche di coerenza (`test_evaluation_methods.ts` e `test_server_and_contracts.ts`) **superate**.

---

### 5.2 Campagna sperimentale accoppiata multi-dominio (`Insurance` + `Asia`)
Abbiamo eseguito una campagna live completamente accoppiata su **24 compiti stratificati** (**16** su *Insurance* — 27 nodi — e **8** su *Asia* — 8 nodi), bilanciati sui **4 rami causali** (`cond_prob`, `inter`, `coherence`, `counterfactual`) e divisi esattamente a metà tra **rete base** e **rete perturbata** (12 + 12), su tutte le **6 configurazioni** (`C0`, `A1`, `A2`, `B1`, `B2`, `B3`) e su **2 modelli** di scala molto diversa (`command-r7b-12-2024` compatto da ~7B parametri e `command-a-03-2025` di fascia flagship).  
In totale sono stati raccolti **288 run accoppiati completi** con **0 errori di connessione o infrastruttura** (dominio energetico `cloud_server`, stima EcoLogits; latenza ed energia includono tutti i turni e gli eventuali tentativi di riparazione).

#### Tabella 1 — Riepilogo complessivo su entrambi i domini (*Insurance* + *Asia*, $n = 48$ run per configurazione)

| Configurazione | Chi chiama il tool | Risposte esatte | Accuratezza (IC 95% Wilson) | Energia media (J) | **ECPC (J / risposta esatta)** | Latenza media | Rete Base vs Perturbata |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`C0` (Senza tool)** | *Nessuno* | 1 / 48 | **2,1%** *(0,4%–10,9%)* | 25,49 J | **1.223,52 J** | 1.416 ms | 1/24 vs 0/24 |
| **`A1` (LLM Schema Corretto)** | Modello | 15 / 48 | **31,2%** *(19,9%–45,3%)* | 79,37 J | **254,00 J** | 4.410 ms | 7/24 vs 8/24 |
| **`A2` (LLM + Catalogo)** | Modello | 26 / 48 | **54,2%** *(40,3%–67,4%)* | 34,21 J | **63,16 J** | 1.901 ms | 14/24 vs 12/24 |
| **`B1` (Python 2 passi, solo numero)** | **Python** | 37 / 48 | **77,1%** *(63,5%–86,7%)* | 23,73 J | **30,78 J** | 1.318 ms | 18/24 vs 19/24 |
| **`B2` (Python 3 passi + spiegazione)** | **Python** | 39 / 48 | **81,2%** *(68,1%–89,8%)* | 45,47 J | **55,96 J** | 2.526 ms | 20/24 vs 19/24 |
| **`B3` (Python passo singolo + repair)** | **Python** | **41 / 48** | **85,4%** *(72,8%–92,8%)* | **20,71 J** | **24,24 J** *(minima)* | **1.150 ms** | **20/24 vs 21/24** |

#### Tabella 2 — Dettaglio per singolo modello (*Insurance* + *Asia*, $n = 24$ per cella, fonte `docs/results/mudilab_paired_summary.json`)

| Modello | Versione | Esatte / 24 | Accuratezza (IC 95%) | ECPC (J/corr.) | Energia media | Latenza media | Base / 12 | Perturbata / 12 | Rami (`CP` / `INT` / `COH` / `CF`, su 6) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`command-r7b-12-2024`** *(7B)* | `C0` | 1 / 24 | 4,2% *(0,7–20,2%)* | 317,99 J | 13,25 J | 736 ms | 1 | 0 | 1 / 0 / 0 / 0 |
| | `A1` | 3 / 24 | 12,5% *(4,3–31,0%)* | 341,81 J | 42,73 J | 2.374 ms | 2 | 1 | 0 / 2 / 1 / 0 |
| | `A2` | 8 / 24 | 33,3% *(18,0–53,3%)* | 69,79 J | 23,26 J | 1.292 ms | 5 | 3 | 2 / 3 / 1 / 2 |
| | **`B1`** | 13 / 24 | 54,2% *(35,1–72,1%)* | **30,06 J** | 16,28 J | 905 ms | 6 | 7 | 3 / 4 / 0 / 6 |
| | **`B2`** | 15 / 24 | 62,5% *(42,7–78,8%)* | 52,28 J | 32,67 J | 1.815 ms | 8 | 7 | 4 / 5 / 0 / 6 |
| | **`B3`** | **18 / 24** | **75,0%** *(55,1–88,0%)* | 31,37 J | 23,53 J | 1.307 ms | **9** | **9** | **6 / 5 / 3 / 4** |
| **`command-a-03-2025`** *(Flagship)* | `C0` | 0 / 24 | 0,0% *(0,0–13,8%)* | non def. ($\infty$) | 37,73 J | 2.096 ms | 0 | 0 | 0 / 0 / 0 / 0 |
| | `A1` | 12 / 24 | 50,0% *(31,4–68,6%)* | 232,04 J | 116,02 J | 6.446 ms | 5 | 7 | 4 / 5 / 2 / 1 |
| | `A2` | 18 / 24 | 75,0% *(55,1–88,0%)* | 60,21 J | 45,15 J | 2.509 ms | 9 | 9 | 6 / 6 / 4 / 2 |
| | **`B1`** | **24 / 24** | **100,0%** *(86,2–100%)* | 31,17 J | 31,17 J | 1.732 ms | **12** | **12** | **6 / 6 / 6 / 6** |
| | **`B2`** | **24 / 24** | **100,0%** *(86,2–100%)* | 58,26 J | 58,26 J | 3.237 ms | **12** | **12** | **6 / 6 / 6 / 6** |
| | **`B3`** | 23 / 24 | 95,8% *(79,8–99,3%)* | **18,66 J** | **17,89 J** | **994 ms** | 11 | **12** | **6 / 6 / 5 / 6** |

*(Nota integrativa sul terzo dominio **`Sachs`**, 11 nodi biologici: prima del raggiungimento della quota mensile della chiave Cloud sono stati completati 32 run aggiuntivi sul modello `command-r7b-12-2024`, che confermano lo stesso andamento: `C0` **0/8 (0%)**, `A1` **1/8 (12,5%**, ECPC `271,46 J`), `A2` **4/8 (50,0%**, ECPC `32,80 J`), `B1` **7/8 (87,5%**, ECPC `15,69 J`). Questi 32 run parziali sono tenuti separati dalle Tabelle 1 e 2 per non alterare il confronto accoppiato.)*

#### Che cosa dimostrano i risultati (4 evidenze principali per la tesi)

1. **L'orchestrazione da Python (Gruppo B) supera nettamente il tool-calling gestito dal modello (Gruppo A)**
   - Sull'intero campione accoppiato ($n=48$ coppie), **`B3` raggiunge l'85,4% (`41/48`) contro il 54,2% (`26/48`) di `A2`** (15 domande risolte solo da `B3` contro 0 risolte solo da `A2`; test esatto di McNemar **$p = 0,000061$**) e `B3 vs C0` è `40 vs 0` ($p < 10^{-6}$), riducendo l'**ECPC del 61,6%** rispetto ad `A2` (`24,24 J` contro `63,16 J`). Anche `B1` (`77,1%`) batte significativamente `A2` ($p = 0,0074$).
   - Il guadagno è particolarmente evidente sul **modello compatto 7B**: anche quando riceve il catalogo completo della rete (`A2`), il modello che chiama da solo i tool si ferma al **33,3%** (`8/24`), mentre affidando la chiamata a Python (`B3`) sale al **75,0%** (`18/24`, McNemar **$p = 0,00195$**), dimezzando l'energia per risposta esatta (da `69,79 J` a `31,37 J`).
   - Sul modello grande (`command-a-03-2025`), `B1` e `B2` ottengono **`24/24` (`100,0%`, IC 95% `[86,2%–100,0%]`)** su tutti e quattro i rami causali, mentre `A1` si ferma al **50,0%** (nel 16,7% dei casi non chiama proprio il tool e nei restanti sbaglia spesso le variabili, consumando `232,04 J/corretta`) e `A2` arriva al **75,0%** (con errori soprattutto sui controfattuali: `2/6`).

2. **Separare calcolo e spiegazione (`B1` vs `B2`) dimezza il consumo quando serve solo il numero**
   - Su `command-a-03-2025`, dove sia `B1` sia `B2` ottengono **`24/24` (`100,0%`, IC 95% `[86,2%–100,0%]`)**, l'unica differenza è la generazione della spiegazione finale di 2 frasi: l'energia media passa da **`31,17 J` (`B1`) a `58,26 J` (`B2`)** (**+86,9%**, +1.505 ms). Quasi la metà dell'energia totale (`46,5%`) serve esclusivamente a scrivere il commento testuale.
   - Sul modello 7B (`command-r7b-12-2024`), la spiegazione raddoppia l'energia media per interrogazione (da **`16,28 J` a `32,67 J`**, **+100,7%**, pari al **50,2%** del consumo totale di `B2`).

3. **Il passo singolo con auto-riparazione (`B3`) raggiunge la massima efficienza energetica**
   - Unificare classificazione ed estrazione in una sola chiamata JSON (`B3`) abbassa l'ECPC al minimo assoluto su `command-a-03-2025` (**`18,66 J/corretta`** in `994 ms`, **-40,1%** rispetto a `B1` e **-69,0%** rispetto ad `A2`), e sul 7B raggiunge anche l'accuratezza più alta (**`75,0%`**, particolarmente efficace sui quesiti multi-variabile di `coherence` dove `B1`/`B2` sul 7B faticavano).

4. **Nessuna risposta "a memoria" (Rete Base vs Rete Perturbata)**
   - Senza MUDILab (`C0`), entrambi i modelli falliscono quasi sempre (**`1/48 = 2,1%`** complessivo, IC 95% `[0,4%–10,9%]`): in `33/48` casi (`68,8%`) inventano un numero plausibile ma falso, in `10/48` (`20,8%`) non forniscono un valore utilizzabile e in `4/48` (`8,3%`) sbagliano la decisione di coerenza.
   - Al contrario, nel Gruppo B l'accuratezza sulla **rete perturbata** (probabilità cambiate artificialmente) eguaglia o supera leggermente quella sulla **rete base** (`B1`: `18/24` base vs `19/24` perturbata; `B3`: `20/24` base vs `21/24` perturbata; `command-a` `B1`/`B2`: `12/12` su entrambe). Questo dimostra sperimentalmente che i risultati provengono dal calcolo sulla Rete Bayesiana e non da memoria pregressa.

---

### 5.3 Riscontro su modelli locali con telemetria fisica CPU (`cpu_package`, Ollama)
*(Mantenuto separato per dominio di misura energetica: sensore hardware locale `cpu_package` invece di stima Cloud `cloud_server`; campione esplorativo $n = 4$ query stratificate su **Insurance**)*

Anche nei run già raccolti su macchina locale Windows con Ollama e sensore fisico CPU (`public/assets/aistudio/mudilab_insurance_161_2026-12-10T21-41-59_78e2faf4.json`), lo stesso comportamento emerge in forma ancora più netta sui modelli piccoli:
- **`llama3.1:8b` (locale, `cpu_package`)**:
  - `C0` (*senza tool*): **0/4 (0%)**, energia media `270,5 J`.
  - `A1` e `A2` (*LLM chiama i tool*): **0/4 (0%)** in entrambi i casi, pur tentando sempre la chiamata tool, perché omette la variabile di output (`grounding_missing_output`: 4/4) con latenze altissime (**43,4 s** e **60,4 s**, consumo **1.297,7 J** e **1.839,5 J** a query senza alcun risultato utile).
  - **`B1` (Python 2 passi)**: **2/4 (50%)**, latenza **11,9 s**, energia media `395,1 J`, **ECPC = `790,2 J/corretta`**.
  - **`B2` (Python 3 passi + spiegazione)**: **2/4 (50%)**, latenza **20,7 s**, energia media `621,5 J`, **ECPC = `1.243,1 J/corretta`** (+57,3% di energia per la sola spiegazione).
  - **`B3` (Python passo singolo)**: **3/4 (75%)**, latenza **10,6 s**, energia media `353,3 J`, **ECPC = `471,1 J/corretta`** (migliore sia per accuratezza sia per consumo).
- **`llama3.2:3b-instruct-q4_K_M` (locale, `cpu_package`)**: `C0`, `A1`, `A2`, `B1`, `B2` si fermano a **0/4**, mentre **`B3`** è l'unica configurazione a ottenere una risposta corretta (**1/4 = 25%**, latenza `5,4 s`, ECPC `711,1 J`).

---

### 5.4 Estensione di Generalizzazione Cross-Dominio (`SCM Continui` + `Vincoli SMT`, `Qwen3.5:4b` locale)
*(Mantenuta separata dalle campagne BIF; 144 run hardware su Windows 11 EMI v2 `cpu_package` via `llama-server` + `casualwatt_bridge`, `0/144 UNAVAILABLE`, **`135/144 = 93,8% VALID`**)*

Per verificare che l'approccio neuro-simbolico vincolato (**`B5`**) funzioni anche al di fuori delle reti bayesiane discrete `.bif`, abbiamo eseguito due nuove batterie appaiate su **`Qwen3.5:4b` (`Q4_K_M`, locale)** in due domini formali distinti, ciascuna con `12` problemi base e `12` varianti anti-memorizzazione (`8` `dev` + `16` `held-out`):

| Dominio (`Qwen3.5:4b` locale) | Strategia | Esatte / 24 | Accuratezza (IC 95% Wilson) | Base / Variante | Energia media (`E_gross` / `E_inc`) | **ECPC (`gross` / `inc`)** | Latenza media | `VALID` (Repair) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **SCM Continui Non Lineari** (`scm_continuous_24`) | `C0` (senza tool) | 2 / 24 | 8,3% *(2,3–25,8%)* | 1/12 vs 1/12 | 1.730,0 J / 1.352,9 J | 20.760,4 J / 16.234,6 J | 59,27 s | 20/24 (0) |
| | `B3` (passo singolo) | 22 / 24 | 91,7% *(74,2–97,7%)* | 11/12 vs 11/12 | 443,6 J / 366,0 J | 484,0 J / 399,3 J | 14,78 s | 22/24 (0) |
| | **`B5` (vincolata + ver.)** | **24 / 24** | **100,0%** *(86,2–100%)* | **12/12 vs 12/12** | **407,3 J / 326,2 J** | **407,3 J / 326,2 J** | **13,45 s** | **24/24 (0)** |
| **Vincoli Logico-Aritmetici SMT** (`smt_constraints_24`) | `C0` (senza tool) | 11 / 24 | 45,8% *(27,9–64,9%)* | 6/12 vs 5/12 | 138,3 J / 112,7 J | 301,7 J / 245,9 J | 4,28 s | 23/24 (0) |
| | `B3` (passo singolo) | 0 / 24 | 0,0% *(0,0–13,8%)* | 0/12 vs 0/12 | 1.142,2 J / 923,3 J | $\infty$ | 37,53 s | 23/24 (0) |
| | **`B5` (vincolata + ver.)** | **23 / 24** | **95,8%** *(79,8–99,3%)* | **11/12 vs 12/12** | 1.240,1 J / 997,3 J | **1.294,0 J / 1.040,6 J** | 41,73 s | 23/24 (2) |

- **SCM Continui**: `B5` raggiunge **`24/24` (`100,0%`)** contro `2/24` di `C0` (McNemar `22–0`, $p < 10^{-6}$), riducendo l'energia del **`-76,5%`** (Wilcoxon $p = 1,94 \times 10^{-5}$) e l'ECPC di **`51,0×`** (`20.760,4 J → 407,3 J`).
- **Vincoli SMT**: senza vincoli grammaticali né verificatore simbolico, `B3` collassa a **`0/24`** (`23` errori di esecuzione del solver) consumando `1.142,2 J/query`, mentre **`B5`** sale a **`23/24` (`95,8%`)** (McNemar `23–0`, $p < 10^{-6}$) a energia statisticamente indistinguibile da `B3` (Wilcoxon $p = 0,966$), con `2` repair riusciti su vincoli `OR` e un unico errore residuo reale su `smt_09_base` (vincolo `XOR`, mentre la variante isomorfa `smt_09_iso` è risolta al primo colpo).
- **Sintesi cross-dominio (`48` task combinati)**: `B5` ottiene **`47/48` (`97,9%`, IC 95% `[89,1%–99,6%]`)** — **`24/24` (`100%`)** sulle varianti anti-memorizzazione e **`31/32` (`96,9%`)** sui quesiti `held-out` — confermando che il metodo neuro-simbolico `B5` si trasferisce con successo oltre le reti bayesiane discrete.

---

### 5.5 Riferimenti ai file dei test allegati
Tutti i dati grezzi e le tabelle riassuntive sono salvati nel repository del progetto e ispezionabili:
- **Campagna confermativa BIF `held-out` congelata (`128` run `Qwen3.5:4b`)**: `docs/results/ncas_frozen_heldout_summary.json` (e i 3 file `docs/results/ncas_heldout_*.json`)
- **Campagne di generalizzazione cross-dominio (`144` run `Qwen3.5:4b`)**: `docs/results/ncas_gen_scm_continuous_all_qwen35_4b.json` (SCM Continui) e `docs/results/ncas_gen_smt_constraints_all_qwen35_4b.json` (Vincoli SMT)
- **Campagna live su *Insurance* (192 run)**: `docs/results/mudilab_live_insurance_161.json`
- **Campagna live su *Asia* (96 run) + *Sachs* (32 run)**: `docs/results/mudilab_live_asia_sachs.json`
- **Tabella riassuntiva accoppiata (JSON e CSV)**: `docs/results/mudilab_paired_summary.json` e `docs/results/mudilab_paired_summary.csv`
- **Riferimento locale Ollama (`cpu_package`, 144 run)**: `public/assets/aistudio/mudilab_insurance_161_2026-12-10T21-41-59_78e2faf4.json`
- **Script riproducibili delle campagne**: `scripts/run_mudilab_live_campaign.py` (BIF) e `scripts/run_generalization_campaigns.py` (SCM + SMT)

