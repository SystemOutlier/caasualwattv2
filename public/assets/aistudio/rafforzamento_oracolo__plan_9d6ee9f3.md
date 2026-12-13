# Piano di Rafforzamento dell'Oracolo e Sanificazione Pre-Tool MUDILab

Allineamento rigoroso della valutazione tra la baseline diretta (`C0`) e le tracce assistite da tool (`A`/`B`), eliminando i falsi positivi da tolleranza larga su probabilità vicine allo zero e blindando la sanificazione degli argomenti malformati prodotti dai modelli ultra-piccoli prima della valutazione. Tutti i dataset sperimentali salvati e il pacchetto tesi (tabelle LaTeX e figure SVG) verranno ri-valutati e rigenerati in modo riproducibile.

## User Review & Critical Decisions

> [!IMPORTANT] Riepilogo delle scelte confermate nella fase di chiarimento e impatto sui dati esistenti prima dell'esecuzione.

- **Tolleranza numerica unificata (`0.0005`)**: confermata l'unificazione di `DIRECT_TOL` e `DEFAULT_TOL` a `0.0005` su tutte le tracce (`C0`, `Track A`, `Track B`). Nei dataset attuali questo elimina i 4 falsi positivi di `C0` su stime approssimate o nulle (`CF03` `[0, 0]`, `INT01` `0.0000`, `ASIA_INT01`, `ASIA_INT02`), mantenendo valido `CP1` (`0.2117` con errore `4.9e-5 <= 0.0005`).
- **Vincoli di formato ed etichetta esplicita per `C0`**: confermato il mantenimento della valutazione senza mapping BIF per `C0` (`require_tool=False`), richiedendo però output numerico esatto entro `0.0005` insieme al formato/etichetta di ramo espliciti: intervallo esplicito `[lower, upper]` per `counterfactual` e decisione esplicita di compatibilità nel testo per `coherence` (rimuovendo il ripiego automatico sulla soglia `p >= 0.60` quando il modello omette la decisione).
- **Sanificazione completa e ri-valutazione globale + tesi**: confermata la messa in sicurezza dell'intero layer di normalizzazione e bridge pre-tool contro tipi annidati/non scalari (es. JSON schema copiati nei valori da `Qwen3-0.6B`), seguita dalla ri-valutazione completa di tutti i dataset salvati (cloud e locale PC) e dalla rigenerazione del pacchetto tesi.

---

## 1. Overview & Core Concept

- **Obiettivo**: garantire equità metrologica assoluta tra `C0` e `Track A`/`Track B` eliminando ogni asimmetria di tolleranza numerica, e impedire che argomenti strutturalmente malformati generati da modelli compatti (`dict`, `list`, stringhe JSON non deserializzate, campi mancanti) provochino eccezioni di tipo durante la fase di valutazione.
- **Destinatari**: pipeline sperimentale e di audit scientifico per i risultati sperimentali (campagne locali Ollama, campagne cloud e tesi finale).
- **Valore aggiunto**: nessuna promozione indebita di stime nulle vicino allo zero nella baseline `C0`, tassonomia degli errori completa al 100% senza eccezioni non gestite e coerenza totale tra oracolo, test di regressione, riepiloghi statistici e tavole LaTeX/SVG.

---

## 2. User Experience & Verification Design

- **Flusso di valutazione `C0` (Zero-Tool)**:
  - Il modello risponde in linguaggio naturale senza invocare tool causali né eseguire mapping BIF.
  - L'oracolo applica la stessa tolleranza `0.0005` delle tracce assistite da tool (con tolleranza dedicata `0.0055` solo in presenza di stampa legacy a 2 decimali nei tool di coerenza non strutturati, oppure unificata a `0.0005` per l'estrazione testuale in `C0`).
  - Per i rami con vincolo strutturale di risposta (`coherence` e `counterfactual`), l'oracolo esige rispettivamente la decisione esplicita di compatibilità nel testo (senza inferirla dal valore numerico) e una coppia esplicita `[lower, upper]` in `[0, 1]`.
- **Flusso di sanificazione pre-tool (`Track A` / `Track B`)**:
  - Se un modello piccolo invia nei parametri del tool oggetti annidati (es. frammenti di JSON Schema come `{"type": "object"}`), liste o tipi non scalari al posto di stringhe di stato/variabile o dizionari piatti, il normalizzatore rifiuta immediatamente il parametro come errore deterministico di schema/stato prima di tentare l'inferenza.
  - Il livello bridge converte in modo sicuro eventuali payload non conformi in strutture sanificate prima di invocare l'oracolo, così che ogni fallimento produca sempre un verdetto completo con `failureCategory` esplicita (`grounding_parse_error` o `grounding_invalid_state`) e zero eccezioni runtime.
- **Impatto verificabile sui dati e test**:
  - Aggiornamento della suite di audit automatica dell'oracolo e dei test di regressione.
  - Ri-valutazione deterministica di tutti i run esistenti nei dataset cloud e locale PC, aggiornamento dei file riepilogativi (`summaries`, test di McNemar accoppiati) e rigenerazione delle tabelle LaTeX e figure SVG.

---

## 3. Key Product & Technical Decisions

- **Decisione 1 — Unificazione della tolleranza a `0.0005` su tutte le tracce**
  - *Approccio scelto*: impostare la tolleranza predefinita diretta (`DIRECT_TOL`) uguale a `DEFAULT_TOL = 0.0005` e allineare anche `coherence` in modalità diretta a `0.0005`.
  - *Motivazione*: elimina il divario 10× tra `C0` (`±0.005`) e `Track A/B` (`±0.0005`), impedendo che risposte approssimate o stime nulle (`0`, `[0, 0]`) superino il test su probabilità reali dell'ordine di `0.001–0.002`.
  - *Alternative scartate*: mantenere `0.005` introducendo regole ad-hoc anti-zero, che avrebbero lasciato comunque un'asimmetria su probabilità intermedie (es. `0.5` vs `0.4985`).

- **Decisione 2 — Vincolo esplicito di formato/etichetta in `C0` senza penalità di mapping BIF**
  - *Approccio scelto*: mantenere disabilitato il controllo `mappingOk` su `C0` (poiché i prompt `C0` non chiedono JSON di variabili BIF), ma rendere obbligatoria la decisione testuale esplicita in `coherence` (rimuovendo il fallback automatico `extracted_prob >= 0.60` in modalità diretta) e l'intervallo esplicito `[lower, upper]` in `counterfactual`. Inoltre, verificare l'allineamento dei prompt `C0` per le campagne future affinché la richiesta di formato esplicito sia sempre uniforme.
  - *Motivazione*: rispetta la natura zero-tool di `C0` evitando falsi negativi strutturali su prompt testuali, ma impedisce promozioni per coincidenze numeriche prive di etichetta decisionale o di intervallo esplicito.

- **Decisione 3 — Sanificazione profonda a monte dell'oracolo e in tutti gli strati**
  - *Approccio scelto*: bloccare i valori non scalari (`dict`, `list`) già nel normalizzatore (sia per `input_vars`/`input` sia per `output_var`/`output_val` e `label`), sanificare i payload residui nel bridge server e nel runner Python, e mantenere la guardia di tipo nell'oracolo come seconda linea di difesa.
  - *Motivazione*: previene qualsiasi crash (`AttributeError` su `.lower()` o `.items()`) anche con output patologici di modelli ultra-piccoli (0.6B–3B), garantendo tracciabilità pulita di ogni errore nella tassonomia.

---

## 4. Technical Architecture & Data Strategy

```
┌───────────────────────────────────────────────────────────────────────────┐
│                         LLM Output / Tool Calls                           │
│   (C0: Prosa libera  |  Track A: Tool nativi  |  Track B: JSON guidato)   │
└──────────────┬────────────────────────────────────────┬───────────────────┘
               │                                        │
               ▼                                        ▼
┌──────────────────────────────┐        ┌───────────────────────────────────┐
│  Sanificazione & Normalizz.  │        │       Bridge & Runner Guard       │
│ - Rifiuta dict/list in stati │        │ - Coercizione sicura tipi scalari │
│ - Estrae JSON/envelopes      │───────▶│ - Preserva failureCategory esatta │
│ - Valida chiavi/valori BIF   │        │ - Zero eccezioni su input rotto   │
└──────────────┬───────────────┘        └───────────────┬───────────────────┘
               │                                        │
               └───────────────────┬────────────────────┘
                                   ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                   Oracolo Deterministico Unificato                        │
│ - Tolleranza unica: 0.0005 su C0, Track A e Track B                       │
│ - C0: num <= 0.0005 + decisione/intervallo espliciti (senza mapping BIF)  │
│ - Track A/B: labelOk + mappingOk + toolOk + num <= 0.0005 + decisionOk    │
└──────────────────────────────────┬────────────────────────────────────────┘
                                   │
                                   ▼
┌───────────────────────────────────────────────────────────────────────────┐
│              Ri-valutazione Dataset & Pacchetto Tesi                      │
│ - Ri-valuta tutti i run salvati (Cloud + Locale PC)                       │
│ - Aggiorna summaries, McNemar, CSV/JSON riepilogativi                     │
│ - Rigenera tabelle LaTeX e grafici vector SVG                             │
└───────────────────────────────────────────────────────────────────────────┘
```

- **Modello dati e compatibilità**:
  - Ogni record di esecuzione mantiene lo schema esistente arricchendo `verdict` con `toleranceUsed: 0.0005`, `oracleVersion` aggiornata e `failureCategory` deterministica su tutti i casi di errore di schema/tipo.
  - La pipeline di ri-valutazione opera in modo idempotente sui metadati certificati dei task delle suite (`insurance_161`, `asia_bnlearn`, `sachs_bnlearn`), aggiornando `verdict`, `summaries`, `pairedMcNemar` e rigenerando in cascata il riepilogo appaiato e l'intero pacchetto tesi.
- **Strategia di verifica**:
  - Aggiornamento dei test unitari e della suite golden dell'oracolo per coprire la tolleranza `0.0005` su `C0`, il rifiuto delle decisioni implicite in `coherence` per `C0` e i payload con schemi annidati in `input_vars`/`output_var`/`output_val`.
  - Verifica completa tramite test Python, verifica statica TypeScript e compilazione dell'applicazione.
