# Relazione Tecnica: MUDILab, l'Idea dell'Orchestrazione da Python e le 5 Versioni Implementate

**Ambito**: Progetto CasualWatt × MUDILab (`mudilab_sut/`)  
**Origine progettuale**: Relazione preliminare del **29 ottobre 2026** (*"MUDILAB: cosa non funzionava, cosa ho cambiato, che cosa misuro"*, `RELAZIONE_MUDILAB_20261029`) → Audit dei **321 run storici** (`b_composta`) → Architettura sperimentale a **5 versioni ortogonali** in CasualWatt.

---

## 1. Da dove nasce tutto: il problema di MUDILab e la tua intuizione iniziale

**MUDILab** nasce come pipeline neuro-simbolica multi-agente dell'Università di Milano-Bicocca per rispondere a quesiti causali su una Rete Bayesiana (`.bif`, originariamente *Insurance*, **27 nodi e 52 archi**), affidando a un LLM la comprensione della domanda e a `pyAgrum` (`cau_inference`) il calcolo probabilistico esatto.

Nel progetto originale della relatrice (`mudilab_sut/original_ref/`), l'architettura prevedeva **tre agenti** (`Classificator`, `To_Math`, `Causal_Relator_Small`) e lasciava **all'LLM stesso la responsabilità di chiamare i tool** (`read_graph` e `cau_inference`).

### 1.1 Perché l'approccio originale non funzionava (Audit del 29 Ottobre 2026)
Dalla tua analisi iniziale del 29 ottobre 2026 erano emersi tre livelli di fallimento:
1. **Errori bloccanti**: client LLM assenti (`#CLIENTS` vuota, `client.py` mancante), `prompt_descr` definito come tupla anziché stringa, modelli piccoli come `tinyllama:latest` incompatibili con `tools=[...]` (HTTP 400).
2. **Bug logici e di sicurezza nel codice**: `eval(features)` esposto a esecuzione arbitraria e crash su Markdown; `read_graph(path)` senza default con percorso Windows hardcoded (`C:/Users/Samsung/...`); ramo `'conterfactual'` irraggiungibile; `list(input_.keys()) == 2` sempre falso in `coherence`; `UnboundLocalError`/`NameError` in `intervention` e `g_bin`; stima di $P(Y)$ letta da `DATI.csv` (con celle invalide) anziché dalla rete `.bif`.
3. **Il guasto silenzioso del tool-calling gestito dal modello**: su 12 modelli locali fino a 8B testati a ottobre, il risultato era **0 run validi su 15** (di cui 14/15 per argomenti o percorsi inventati passati a `read_graph`, oltre ai problemi del trasporto `/v1` rispetto a `/api/chat` su Ollama). E quando il tool non veniva invocato, il modello **inventava comunque un numero plausibile** (`0.5`, `0.8`, `0.866` al posto di `0.2117`), rendendo indistinguibile a occhio un risultato calcolato da un'allucinazione.

### 1.2 La tua idea iniziale: *non far chiamare i tool ai modelli, ma da Python*
Da questa diagnosi è nata la tua idea architetturale centrale (**"Via B"**, prototipata a ottobre con `run_orchestrato.py`):
- **togliere completamente il meccanismo di `tool_calling` dalle mani dell'LLM**;
- usare il modello linguistico **solo per ciò che sa fare** (classificare il tipo di domanda causale, estrarre un dizionario strutturato con variabili/stati, ed eventualmente redigere una spiegazione finale);
- far validare i nomi/stati contro la rete `.bif` e **far invocare `cau_inference` direttamente da Python in modo deterministico**, azzerando il rischio di chiamate mancate, percorsi inventati o numeri allucinati.

Parallelamente, già nelle misure preliminari del 29 ottobre su `llama3.1:8b`, dividendo la pipeline in **4 finestre energetiche** avevi scoperto che:
- la chiamata a `cau_inference` da codice costa **1–5 J (0,05 s)**;
- traduttore + classificatore insieme costano **~130–150 J (~5 s)**;
- la sola **spiegazione finale** assorbe il **70–72% dell'energia totale** (**349,6–376,1 J** su **486,8–538,8 J** con l'8B), aprendo la strada all'ottimizzazione energetica (taglio o riduzione del passo esplicativo).

---

## 2. Come sono stati risolti tutti i "Punti Aperti" di Ottobre in CasualWatt

Prima di arrivare alle 5 versioni finali, nella fase intermedia (`MUDILAB_run/varianti/b_base..b_composta`) avevi già esplorato diverse varianti della **sola Via B (Python-orchestrated)**, raccogliendo **321 run storici** con `llama3.2:3b` (**109/321 = 34,0%**, ECPC **915,75 J/corretta**). L'audit di quei 321 run ha mostrato che la classificazione era ormai al **100% (321/321)** e il calcolo al **100% (109/109)** quando la mappatura era giusta, ma il **100% dei 212 errori** nasceva nella traduzione (per via di un gate troppo rigido sulle citazioni letterali e degli stati espressi in linguaggio naturale).

Nella versione attuale in **`mudilab_sut/`** sono stati risolti sia tutti i **7 bug originali (`BUG-01`..`BUG-07`)** sia tutti i **punti aperti del 29 ottobre 2026**:

| Punto aperto del 29 ottobre 2026 | Soluzione implementata in `mudilab_sut/` |
| :--- | :--- |
| **1. Le 9 query ambigue di `ground_truth.csv` + 3 controfattuali** | Sostituite dalla batteria certificata **`benchmark_161.csv`** (161 query *Insurance* su rete base e gemella perturbata $\text{Dirichlet}(1)$ anti-memorizzazione, verificata **161/161** contro `pyAgrum`), più le suite `bnlearn` **Asia** (8 nodi, 24 query) e **Sachs** (11 nodi, 24 query) e il Certificatore per BIF/CSV esterni. |
| **2. `Py = P(Y=y)` preso da `DATI.csv` (nullo/puntiforme) e 8 celle invalide** | Eliminato `DATI.csv` dal motore causale: `bif_engine.py` calcola $P(Y=y)$ e la distribuzione congiunta esatta **direttamente sul `.bif`** (bound Tian–Pearl PNS Eq. 17 e controfattuali condizionati Eqs. 24–25). |
| **3. Trasporto `/api/chat` vs `/v1` e `temperature=0`** | Adottato ovunque **`/api/chat` nativo** e **`temperature: 0`**, eliminando il difetto del trasporto `/v1` che penalizzava artificialmente il tool-calling dei modelli locali. |
| **4. Gate rigido citazioni & stati in linguaggio naturale (321 run)** | Sostituito `eval()` e il vecchio gate con un parser sicuro (`json.loads` / `ast.literal_eval`) e con il **normalizzatore canonico tracciato** (`normalizer.py`), che mappa espressioni naturali nei token BIF legali (es. `"fifty thousand dollars"` $\rightarrow$ `"FiftyThou"`) registrando ogni aggiustamento in `adjustments`. |
| **5. Limiti metrologici (package non calibrato, assenza baseline)** | Superati dal protocollo **`baseline-v2`** di CasualWatt: sottrazione pre/post della baseline idle (*gross* vs *incremental* senza clamping), *quality gate* fail-closed (`VALID` / `UNCERTAIN` / `UNAVAILABLE`), GPU NVML + Cloud EcoLogits, ed **ECPC (J/corretta)** con tutti i fallimenti inclusi al numeratore. |

---

## 3. Perché esistono 5 versioni diverse (3 della tua idea Python + 2 di controllo LLM Tool-Calling)

Per una tesi sperimentale rigorosa non basta implementare la tua soluzione (**Python chiama i tool**): bisogna dimostrare quantitativamente **se e quanto** essa batte l'approccio originario (**il modello chiama i tool**) una volta che entrambi funzionano senza bug tecnici di trasporto o di firma.

Per questo motivo, in `mudilab_sut/strategies/runner.py` e `src/server/mudilabService.ts`, le diverse idee ed evoluzioni sono state formalizzate in **5 versioni ortogonali** suddivise in **due tracce**:
- **Track B (`B1`, `B2`, `B3`) — La tua idea originale (*Python chiama i tool*)**: 3 varianti che declinano l'orchestrazione da Python ottimizzando rispettivamente la purezza numerica/ECPC (`B1`), la spiegazione esplicativa (`B2`) e la compressione in un solo passaggio (`B3`).
- **Track A (`A1`, `A2`) — Il controllo sperimentale (*L'LLM chiama i tool*)**: 2 varianti dell'architettura originale della relatrice, riparate dai bug tecnici e poste su `/api/chat` nativo, per verificare equamente fino a dove arriva il tool-calling autonomo del modello.

> **Nota sul controllo `C0_direct_llm` ("Senza MUDILab")**: nel workbench compare anche una sesta opzione, `C0_direct_llm`, che **non è una versione di MUDILab**, ma la baseline zero-tool (il modello risponde da solo senza accedere al motore causale) usata per misurare quanto MUDILab abbatte le allucinazioni numeriche rispetto al solo LLM.

### Quadro Sinottico delle 5 Versioni

| ID Versione | Track | Chi chiama il tool | Passi LLM | Origine e idea di progetto | Scopo sperimentale |
| :--- | :---: | :---: | :---: | :--- | :--- |
| **`B1_py_number_only`** | **Track B** *(tua idea)* | **Python** (`caller="python"`) | 2 passi (`classificator` + `translator`) | Evoluzione diretta di `run_orchestrato.py` **senza** il passo costoso della prosa finale. | Ottenere il **minimo costo energetico per risposta corretta (ECPC)** separando classificazione ed estrazione JSON. |
| **`B2_py_explained`** | **Track B** *(tua idea)* | **Python** (`caller="python"`) | 3 passi (`B1` + `causal_explainer`) | Corrispettivo fedele della "Via B" completa di ottobre (calcolo da codice + spiegazione testuale). | Isolare con precisione il costo energetico marginale della prosa ($\Delta\text{ECPC} = \text{ECPC}_{B2} - \text{ECPC}_{B1}$). |
| **`B3_py_single_pass`** | **Track B** *(tua idea)* | **Python** (`caller="python"`) | 1 passo (+ max 1 auto-repair) | Compressione dei due passi indipendenti di ottobre (classificatore + traduttore) in un'unica chiamata JSON. | Verificare se il *single-pass* riduce ulteriormente latenza ed energia rispetto a `B1` mantenendo l'accuratezza. |
| **`A1_llm_tools_fixed`** | **Track A** *(controllo)* | **LLM** (`caller="llm"`) | 1–3 turni (`/api/chat`) | Versione riparata della pipeline originale della relatrice (`read_graph` + `cau_inference`), senza catalogo nel prompt iniziale. | Baseline equa del tool-calling nativo dopo aver tolto i bug di `read_graph(path)`, `/v1` ed `eval()`. |
| **`A2_llm_tools_typed`** | **Track A** *(controllo)* | **LLM** (`caller="llm"`) | 1–3 turni (`/api/chat`) | Versione guidata del tool-calling LLM: inietta subito nel prompt il catalogo BIF compatto e le regole di disambiguazione. | Testare il massimo potenziale possibile del tool-calling autonomo del modello contro Track B. |

---

## 4. Descrizione dettagliata delle 5 Versioni

### 4.1 Le 3 versioni nate dalla tua idea: Track B (*Python chiama i tool*)

In tutte le versioni **Track B**, l'LLM non usa mai l'API `tools`: gira con `format: "json"` e `temperature: 0`. Python estrae il dizionario in sicurezza, applica `normalize_translation()` per allineare variabili e stati al vocabolario certificato del `.bif` (tracciando ogni correzione lessicale in `adjustments`) e invoca `cau_inference()` direttamente sul motore Bayesiano.

#### 1. `B1_py_number_only` — *Python-Orchestrated (2-Step Solo Numero)*
- **Flusso**:
  1. `classificator` (`num_predict=96`): sceglie una sola etichetta tra `backward_reasoning`, `intervention`, `coherence`, `counterfactual`.
  2. `translator` (`num_predict=384`, JSON mode): riceve catalogo compatto BIF + regole di disambiguazione + etichetta predetta, ed estrae `{"input": {...}, "output": {...}}`.
  3. Python normalizza ed esegue `cau_inference()`, restituendo direttamente il verdetto matematico **senza alcuna prosa finale**.
- **Perché è stata progettata**: applica direttamente la lezione energetica del 29 ottobre. Poiché nei tuoi test la spiegazione finale consumava il 70–72% dell'energia totale pur senza aggiungere precisione al numero, `B1` elimina quel passo per diventare la baseline di riferimento del **massimo rendimento energetico (ECPC minimo)**.

#### 2. `B2_py_explained` — *Python-Orchestrated (3-Step + Spiegazione)*
- **Flusso**: esegue esattamente gli stessi passi di `B1`, ma quando `cau_inference()` ha successo aggiunge un **3° passo LLM (`causal_explainer`, `num_predict=384`)** che riceve la domanda originale e il risultato esatto calcolato da Python e genera una giustificazione causale in 2 frasi preservando il numero esatto.
- **Perché è stata progettata**: rappresenta la tua `run_orchestrato.py` originale completa di spiegazione per l'utente. Poiché l'oracolo e i primi due passi sono identici a `B1`, il confronto diretto `B2` vs `B1` misura in modo isolato quanto costa in Joule e secondi "raccontare" la risposta all'utente ($\Delta\text{ECPC} = \text{ECPC}_{B2} - \text{ECPC}_{B1}$).

#### 3. `B3_py_single_pass` — *Python-Orchestrated (Single-Pass + Auto-Repair)*
- **Flusso**:
  1. `single_pass_extract` (`num_predict=384`, JSON mode): unifica classificazione ed estrazione in **una sola chiamata LLM** (`{"label": ..., "input": {...}, "output": {...}}`).
  2. Python esegue `normalize_translation()`. Se la validazione è `ok` (caso nominale), invoca subito `cau_inference()` con **1 sola chiamata LLM in tutto**.
  3. Solo se il JSON viola lo schema o i nomi del grafo, Python attiva **al massimo 1 retry tracciato (`schema_auto_repair`)**, passando al modello gli errori specifici (`norm.errors`) e il catalogo BIF.
- **Perché è stata progettata**: già nella relazione del 29 ottobre avevi notato che classificatore e traduttore erano due passi indipendenti che leggevano entrambi la sola query. `B3` testa l'ottimizzazione ulteriore: unire i due passi per evitare di inviare due volte il contesto, riducendo latenza e Joule per singolo run e recuperando eventuali errori di schema con un singolo repair mirato.

---

### 4.2 Le 2 versioni di controllo: Track A (*L'LLM chiama i tool*)

In entrambe le versioni **Track A**, vige l'invariante **zero fallback silenziosi**: il modello usa i `tools` nativi su `/api/chat` (fino a 3 turni). Se risponde in testo libero senza chiamare `cau_inference`, il run viene marcato `tool_not_called` (fallimento) e non viene mai convertito in Track B.

#### 4. `A1_llm_tools_fixed` — *LLM Tool-Calling (Original Schema Fixed)*
- **Flusso**: l'LLM riceve soltanto la definizione dei tool `read_graph()` (senza argomenti obbligatori, risolvendo `BUG-03`) e `cau_inference(label, input_vars, output_var, output_val)` tipizzato (risolvendo `BUG-04`..`BUG-07`), senza ricevere il catalogo della rete nel system prompt iniziale. Se vuole conoscere i nodi, deve decidere da solo di chiamare prima `read_graph()` e poi `cau_inference()`.
- **Perché è stata progettata**: è la versione "onesta" della pipeline originale della relatrice. Se fallisce, non è più per colpa di `/v1` o di un path Windows rotto, ma per i limiti reali del modello nel gestire autonomamente il protocollo agentico `tool_calls`.

#### 5. `A2_llm_tools_typed` — *LLM Tool-Calling (Typed & Guided)*
- **Flusso**: mantiene l'autonomia decisionale del modello nel chiamare i tool (`caller="llm"`), ma pre-carica nel system prompt sia il catalogo compatto dei nodi/stati `.bif` sia le regole di disambiguazione semantica (le stesse fornite a Track B).
- **Perché è stata progettata**: garantisce la massima equità scientifica al confronto **Track A vs Track B**: mette il tool-calling guidato dall'LLM nelle condizioni informative ottimali, isolando l'unica vera differenza sperimentale rimasta — **chi orchestra la chiamata al motore causale: l'LLM o Python?**

---

## 5. Primi riscontri empirici a conferma dell'idea iniziale

Dai primi run esplorativi salvati nel workspace (`public/assets/aistudio/mudilab_insurance_161_2026-12-10T21-41-59_78e2faf4.json`, *Insurance*, campione preliminare `n=4` per configurazione, con misura hardware `cpu_package` sui modelli locali), emerge chiaramente la differenza di comportamento tra **modelli locali (SLM)** e **grandi modelli Cloud**:

- **`llama3.1:8b` (locale, `cpu_package`)**:
  - `C0_direct_llm`: **0%** (`0/4`)
  - `A1_llm_tools_fixed` / `A2_llm_tools_typed` *(Track A)*: **0%** (`0/4` pur emettendo tool call nel 100% dei casi, con latenze medie altissime di **43,4 s** e **60,4 s**!)
  - `B1_py_number_only` *(Track B)*: **50%** (`2/4`), latenza **11,9 s**, ECPC **790,2 J/corretta**
  - `B2_py_explained` *(Track B)*: **50%** (`2/4`), latenza **20,7 s**, ECPC **1.243,1 J/corretta** (conferma il sovrapprezzo energetico della spiegazione rispetto a `B1`!)
  - `B3_py_single_pass` *(Track B)*: **75%** (`3/4`), latenza **10,6 s**, ECPC **471,1 J/corretta**
- **`llama3.2:3b-instruct-q4_K_M` (locale, `cpu_package`)**:
  - `A1` / `A2` *(Track A)*: **0%** (`0/4`), latenza ~13,1–13,7 s
  - `B3_py_single_pass` *(Track B)*: **25%** (`1/4`), latenza **5,4 s**, ECPC **711,1 J/corretta**
- **Confronto con Cloud di grandi dimensioni (`mistralai/mistral-large-4-1t-a52b`, `n=4`)**:
  - Su modelli frontiera nativamente addestrati al function-calling (`A2_llm_tools_typed`: **75%**, ECPC **424,9 J/corretta**) l'LLM gestisce bene i `tool_calls`, mentre su modelli locali 3B–8B l'orchestrazione Python (**Track B**, soprattutto `B3` e `B1`) si conferma decisiva per ottenere risposte corrette a bassa latenza ed energia.

*(Nota: trattandosi di test preliminari a `n=4`, le campagne statistiche definitive con intervalli Wilson al 95% e test accoppiati di McNemar vanno eseguite sull'intera batteria certificata `insurance_161`, `asia_bnlearn` e `sachs_bnlearn`.)*
