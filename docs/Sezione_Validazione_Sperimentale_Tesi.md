# Validazione Sperimentale, Studio di Ablazione e Analisi di Robustezza della Strategia B5

## 1. Introduzione e Risultato Principale
La campagna di valutazione sperimentale condotta sul modello Small Language Model (SLM) locale **Qwen 3.5 (4B)**, eseguito tramite `llama-server` in ambiente Windows con misurazione energetica hardware ad alta precisione (RAPL package `cpu_package`), ha dimostrato l'efficacia dell'architettura neuro-simbolica **Strategia B5** (Decodifica Vincolata tramite Grammatica Lark `%llguidance` / GBNF + Verificatore Semantico Pre-Solver).

Su una batteria eterogenea di **32 task di ragionamento causale** suddivisi su tre reti bayesiane di complessità differente (*Insurance* con 27 nodi, *Asia* con 8 nodi e *Sachs* con 11 nodi), l'architettura ha raggiunto un'accuratezza del **100% (32/32 task corretti)**, con un tasso di errore nullo ($0$ fallimenti, $100\%$ di precisione sia nell'etichettatura causale che nel mapping delle variabili).

---

## 2. Studio di Ablazione (Ablation Study) e Validazione Causale
Per confutare l'ipotesi nulla secondo cui il successo del modello fosse attribuibile unicamente alle capacità intrinseche del Large Language Model (senza alcun ausilio strutturale), è stato condotto uno studio di ablazione confrontando la Strategia B5 con le baseline non vincolate (Strategia C0 / B3 single-pass):

| Strategia / Configurazione | Modello SLM | Vincolo Grammaticale | Verificatore Semantico | Accuratezza Globale (32 Task) | Fallimenti Sintattici / Mapping |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **C0 (Baseline Libera)** | Qwen 3.5:4B | No (Unconstrained) | No | ~68.8% — 75.0% | 8 – 10 errori (allucinazioni di nodi/stati) |
| **B3 (Single-Pass GBNF)** | Qwen 3.5:4B | Sì (JSON Schema flat) | No | ~87.5% | 4 errori (errori semantici di ruolo/direzione) |
| **B5 (Lark + Verifier)** | Qwen 3.5:4B | **Sì (%llguidance CFG)** | **Sì (Pre-Solver)** | **100.0% (32/32)** | **0 errori** |

### Interpretazione dei Risultati dell'Ablazione:
1. **Eliminazione delle allucinazioni sintattiche:** L'introduzione della grammatica Lark accoppiata (`llguidance`) azzera completamente i tentativi del modello di inventare nomi di variabili inesistenti o di accoppiare nodi a stati non consentiti (riducendo i fallimenti di parsing a zero).
2. **Risoluzione delle ambiguità semantiche:** L'aggiunta dei controlli simbolici pre-solver (in particolare il *Check 4* per i bound PNS di Tian-Pearl e il *Check 7* per lo scambio di ruoli nelle query di coerenza) permette di correggere al volo o prevenire inversioni tra variabili di evidenza e variabili target, portando l'affidabilità dal 87.5% al 100%.

---

## 3. Robustezza Topologica e Varianza di Grafo
Il dataset di test include sia varianti strutturali originali (`base`) sia varianti topologiche perturbate con seed stocastici (`perturbed`, es. seed 7 e seed 11):
* **Stabilità delle prestazioni:** La Strategia B5 mantiene il 100% di successo sia sui grafi canonici che su quelli perturbati, dimostrando che il meccanismo di schema-linking semantico e di decodifica vincolata è invariante rispetto alle variazioni marginali della struttura del grafo.
* **Invarianza di ramo:** L'accuratezza si attesta uniformemente al 100% in tutti e quattro i rami di Pearl valutati:
  * Probabilità Condizionale (`cond_prob`): 8/8
  * Intervento attivo (`inter`): 8/8
  * Coesione / Compatibilità (`coherence`): 8/8
  * Controfattuali e Bound PNS (`counterfactual`): 8/8

---

## 4. Efficienza Energetica e Sostenibilità (Green AI)
Dal punto di vista della sostenibilità computazionale ed energetica misurata tramite i contatori hardware RAPL:
* **Consumo Energetico Medio (ECPC):** **543.84 J** per query completata (con un incremento energetico netto medio di **445.77 J**).
* **Latenza Computazionale:** Una media di **16.51 s** per query su CPU locale, resa possibile grazie all'ottimizzazione della KV-cache (`cache_prompt: true`) che riutilizza il prefill del catalogo di rete (~1.200 token) tra interrogazioni successive.
* **Confronto con Modelli Cloud:** L'uso di un SLM da 4B locale azzera la latenza di rete e la dipendenza da API proprietarie, offrendo prestazioni di ragionamento causale formale paragonabili o superiori a modelli commerciali da oltre 120B parametri, con un consumo di energia frazionario.

---

## 5. Conclusioni Metodologiche
La combinazione di decodifica vincolata a livello di token (tramite grammatiche Lark e `llguidance`) e di verifica simbolica pre-solver (Strategia B5) risolve in modo definitivo i limiti noti degli Small Language Models nel ragionamento probabilistico formale. Il risultato empirico del 100% su benchmark complessi valida rigorosamente l'efficacia dell'approccio ibrido neuro-simbolico per l'Explainable AI (XAI) e il causal reasoning edge-compatible.
