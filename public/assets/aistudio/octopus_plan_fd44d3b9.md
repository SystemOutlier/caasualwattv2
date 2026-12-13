# Valutazione Critica della Ricerca B5, Integrazione in Tesi, Hardening B5 e Micro-Benchmark Separato con `llguidance`

Archiviazione annotata e audit critico della ricerca fornita su SLM e pipeline neuro-simbolica, integrazione delle sole fonti peer-reviewed verificate nei capitoli Markdown e LaTeX della tesi, potenziamento chirurgico della pipeline `B5`/`B6` su Ollama **più** aggiunta di un percorso **separato e opzionale** per eseguire un micro-benchmark controllato **`Ollama Structured Outputs (GBNF)` vs `llama-server + llguidance`** sotto la stessa telemetria hardware Windows EMI/RAPL.

## User Review & Critical Decisions

> [!IMPORTANT]
> Piano aggiornato secondo il tuo feedback: la campagna principale resta al 100% su **Ollama Structured Outputs (GBNF)** per preservare la confrontabilità con i 200+ run RAPL già acquisiti, e aggiungiamo un **adapter isolato e opzionale per `llama-server` + `llguidance`** (con generatore automatico di grammatica Lark accoppiata nodo–stato dal `.bif`) per un micro-benchmark dedicato a parte (16 task *Insurance* sullo stesso GGUF).

- **Decisione confermata 1 (Archiviazione e integrazione)**: Documento di archivio annotato nella cartella documentale + integrazione sincronizzata nella relazione Markdown e nella sezione LaTeX della tesi.
- **Decisione confermata 2 (Ambito operativo)**: Audit critico, aggiornamento bibliografico/teorico, hardening chirurgico di `B5` e supporto separato per micro-benchmark `llguidance`.
- **Decisione confermata 3 (Test a parte con `llguidance`)**: Aggiungere un adapter opzionale verso `llama-server` (senza toccare il flusso Ollama predefinito) e uno script/flag per confrontare **a parità di file GGUF e di contatori RAPL**:
  1. **Ollama Structured Outputs** (motore `llama.cpp` GBNF via JSON Schema, integrazione immediata già attiva).
  2. **`llama-server` con `llguidance`** (grammatica Lark dinamica accoppiata `(node_id, allowed_states)` + *fast-forward tokens* + `cache_prompt: true`).
- **Decisione critica 4 (Correzione Rung 3 Controfattuali — Default raccomandato)**: Mantenere attivi i **bound esatti Tian–Pearl (PNS)** identificabili dai file `.bif` di MUDILab (evitando il blocco indiscriminato dei controfattuali proposto dalla ricerca, che azzererebbe il ramo `counterfactual`) e spiegare formalmente in tesi la distinzione tra *bound PNS identificabili su BN* e *controfattuali puntuali su SCM*.
- **Decisione critica 5 (Igiene bibliografica — Default raccomandato)**: Includere nella tesi solo riferimenti peer-reviewed verificati e preprint canonici controllati, relegando i preprint 2026 non peer-reviewed (es. *PhantomFill*) alla sola discussione dei limiti/lavori futuri ed eliminando link spuri.

---

## 1. Overview & Core Concept

- **Esito della valutazione critica (Alta validità teorica con 3 correzioni essenziali)**:
  - **Contributi validati e allineati ai nostri dati**: *KV-Cache Prefix Alignment* (già validato dai nostri test RAPL con **-41,4%** di energia su `qwen3.5:4b` e **-40,5%** su `qwen3:14b`), *Soft Schema Linking* senza hard pruning (Maamari et al., 2024), *Reasoning-First* nello schema vincolato (Tam et al., EMNLP 2024; CRANE, ICML 2025), *micro-repair guidato esclusivamente da verificatore esterno con rollback* (Huang et al., ICLR 2024; Kamoi et al., TACL 2024), fragilità su negazioni/epistemologia (Truong et al., *SEM 2023; Suzgun et al., Nature MI 2025; CLadder, NeurIPS 2023), divieti metrologici RAPL/EMI/NVML (Khan et al., 2018; Jay et al., CCGrid 2023; Yang et al., 2024; Wilhelm et al., EuroMLSys 2025) e confronto dei motori di constrained decoding (JSONSchemaBench, Geng et al., 2025).
  - **Correzioni applicate**: (1) salvaguardia dei bound Tian–Pearl PNS su Rung 3; (2) separazione netta dai vecchi dati pilota (`5,1–5,6 W`, `22,84 J`) per non contaminare la campagna RAPL i9-13900HK; (3) bonifica della bibliografia.
- **Valore aggiunto del micro-benchmark `llguidance` a parte**:
  - Nel nostro codice l'integrazione è **semplice e a basso rischio** (un adapter HTTP verso `llama-server` + un generatore di grammatica Lark accoppiata nodo–stato dal `.bif`).
  - Lato PC Windows richiede un solo passo una-tantum (scaricare o compilare `llama-server` con `-DLLAMA_LLGUIDANCE=ON` e puntarlo direttamente al file `.gguf` già scaricato da Ollama, senza occupare spazio disco aggiuntivo).
  - Per la tesi produce un **micro-esperimento di sistemi di altissimo livello**: misurare direttamente con Intel RAPL quanto i *fast-forward tokens* e l'accoppiamento grammaticale nodo–stato di `llguidance` riducono latenza e Joule rispetto a **Ollama Structured Outputs (GBNF)** sullo stesso modello 4B!

---

## 2. Document Experience, Scientific Rigor & Thesis Integration

- **Archivio annotato della ricerca**:
  - Salvataggio integrale della ricerca in un documento dedicato, preceduto da una **Scheda di Audit Critico** che separa: (a) evidenze già confermate dai nostri dati RAPL, (b) correzioni metodologiche (Tian–Pearl PNS, dati pilota vs finali, igiene bibliografica), (c) interventi applicati in `B5` v2 e nel micro-benchmark `llguidance`, (d) sviluppi futuri (QLoRA, Conformal Risk Control su corpus esteso).
- **Integrazione nei capitoli della tesi (Markdown + LaTeX sincronizzati)**:
  - Aggiornamento della sezione sullo stato dell'arte e giustificazione di `B5`/`B6` con le citazioni peer-reviewed verificate (*CRANE*, *GCD*, *Maamari*, *Truong*, *Suzgun*, *CLadder*, *Huang*, *Kamoi*, *Xiong*, *Kurtic*, *Jay*, *Wilhelm*, *ISO/IEC 21031:2024*).
  - Inserimento della **tabella comparativa dei motori di constrained decoding** (Ollama Structured Outputs GBNF vs `llama-server` + `llguidance` vs `XGrammar-2`) e della nota formale sui **bound Tian–Pearl PNS**.
  - Sezione predisposta per accogliere i numeri del micro-benchmark comparativo **`Ollama (GBNF)` vs `llama-server (llguidance)`** non appena lo eseguirai sul tuo PC.
  - Mantenimento assoluto della separazione Locale RAPL (`VALID`) vs Cloud Roofline Tier-2 (`UNCERTAIN`), senza alcun riferimento a metodi cloud dismessi.

---

## 3. Key Product & Scientific Decisions & Trade-Offs

### Confronto operativo dei due motori di Structured Output in CasualWatt

| Soluzione | Engine sottostante | Formati supportati | Integrazione col tuo setup | Ideale per... |
| :--- | :--- | :--- | :--- | :--- |
| **1. Ollama Structured Outputs** *(Default campagna principale)* | `llama.cpp` (GBNF) | JSON Schema | **Immediata** (usa le API Ollama esistenti, 0 setup extra) | Campagna comparativa completa `B3`–`B6`, riproducibilità e continuità con i 200+ run RAPL già raccolti. |
| **2. `llama-server` + `llguidance`** *(Micro-benchmark a parte)* | `llama.cpp` + backend Rust `llguidance` | JSON Schema, Regex, **Lark CFG** (accoppiamento stretto `(node_id, allowed_states)`) | **Opzionale e isolata** (adapter HTTP separato + stesso `.gguf` di Ollama; richiede binario `llama-server` con `llguidance`) | Misurare in tesi il guadagno reale RAPL dei *fast-forward tokens*, del `cache_prompt` esplicito e dell'accoppiamento nodo–stato su 16 task *Insurance*. |

- **Decisione 1: Isolamento totale del test `llguidance` dal percorso principale Ollama**
  - *Approccio scelto*: Introdurre un target opzionale dedicato (`local_llamacpp` / endpoint configurabile, es. `http://127.0.0.1:8081`) e un generatore deterministico di grammatica Lark `%llguidance` accoppiata nodo–stato derivata dal `.bif`. Se `llguidance` non è ancora compilato sul PC, lo stesso adapter supporta automaticamente il fallback su `response_format: json_schema` nativo di `llama-server` (così puoi testare subito `llama-server` vs Ollama e poi attivare `llguidance` con un solo flag).
  - *Perché*: Zero rischio di rompere Ollama o invalidare i test già completati; massima chiarezza sperimentale (confronto pulito 1:1 sullo stesso modello `.gguf`).

- **Decisione 2: Quattro miglioramenti chirurgici di `B5` condivisi da entrambi i motori**
  - *Approccio scelto*:
    1. **Rollback deterministico nel micro-repair**: la patch sostituisce l'estrazione precedente solo se risolve un errore bloccante o riduce strettamente i warning simbolici.
    2. **KV-Cache Prefix Alignment anche nel prompt di micro-repair**: catalogo `.bif` statico in testa e diagnostiche/candidati in coda.
    3. **Controllo simbolico anti-variabili extra allucinate e duplicati/contraddizioni**: segnala variabili in `input_pairs` prive di ancoraggio nella query (colpendo direttamente il caso reale `INT02` `"Theft": "False"` su `nemotron-3-nano:4b`) e coppie duplicate/contraddittorie.
    4. **Preservazione integrale di `B3` e dei bound Tian–Pearl PNS**: nessuna regressione sulla baseline né sul ramo controfattuale.

- **Decisione 3: Igiene bibliografica**
  - *Approccio scelto*: Selezionare e citare in tesi solo i riferimenti peer-reviewed e preprint verificati; scartare ogni citazione spuria o incompleta.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architettura Dual-Engine (Ollama Default + `llama-server`/`llguidance` Opzionale)

```
┌────────────────────────────────────────────────────────────────────────────┐
│                   RICERCA ARCHIVIATA + AUDIT CRITICO                       │
│   ├──► Relazione Markdown & Sezione LaTeX (fonti peer-reviewed filtrate)   │
│   └──► Hardening B5 condiviso + Modulo opzionale llguidance                │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                     ORCHESTRATORE B5 / B6 (B3 Congelata)                   │
│                                                                            │
│  [1. Prefisso Statico Cached (.bif)] + [2. Soft Schema Linker (<1ms)]      │
│                                    │                                       │
│                   ┌────────────────┴────────────────┐                      │
│                   ▼                                 ▼                      │
│     [Backend Default: Ollama]        [Backend Opzionale: llama-server]     │
│     • API /api/chat esistente        • /completion o /v1/chat/completions  │
│     • JSON Schema piatto (GBNF)      • Grammatica Lark llguidance:         │
│     • Campagna principale RAPL         accoppiamento stretto (node, state) │
│                                      • Fast-forward tokens + cache_prompt  │
│                   └────────────────┬────────────────┘                      │
│                                    ▼                                       │
│  [3. Verificatore Simbolico Potenziato (6 Invarianti Deterministici)]      │
│      • PNS fattuale (Rung 3 mantenuto) • Arità & Ancoraggio • Ramo causale │
│      • NUOVO: Anti-variabili extra allucinate • NUOVO: Duplicati/Conflitti │
│                                    │                                       │
│  [4. Micro-Repair (Max 1 Step, KV-Aligned) + NUOVO Rollback Deterministico]│
│                                    │                                       │
│  [5. Solver Esatto BN (pgmpy / VE)] ──► Telemetria Windows EMI/RAPL VALID  │
└────────────────────────────────────────────────────────────────────────────┘
```

### Flusso Dati, Contratti e Piano di Verifica

- **Generatore di grammatica Lark (`llguidance`)**: compila dinamicamente da ciascun file `.bif` una grammatica accoppiata in cui ogni ramo `pair_i` vincola `{"var": "<Node_i>", "state": "<AllowedState_i_1>" | ...}` e rispetta l'ordine *Reasoning-First* (`reasoning` con lunghezza massima controllata prima di `label`, `input_pairs`, `target_var`, `target_state`), eliminando alla radice accoppiamenti illegali nodo–stato e accelerando i token strutturali JSON tramite *fast-forward*.
- **Guida rapida di avvio Windows per il micro-benchmark `llguidance`**: al termine dell'implementazione forniremo il comando PowerShell esatto per: (a) localizzare il file `.gguf` già scaricato da Ollama per `qwen3.5:4b`, (b) avviare `llama-server` con `--cache-prompt` (e `llguidance`), e (c) lanciare il confronto diretto 16 task `Ollama (GBNF)` vs `llama-server (llguidance)` sotto la stessa misura Windows EMI/RAPL.
- **Verifiche automatiche**:
  1. Test unitari sui nuovi controlli del verificatore simbolico (`extra_ungrounded_variable` su `INT02`, duplicati/contraddizioni, rollback su repair peggiorativo) e sulla validità sintattica della grammatica Lark generata da `Insurance`, `Asia` e `Sachs`.
  2. Compilazione (`compile_applet`) e type-check (`lint_applet`) a zero errori.
