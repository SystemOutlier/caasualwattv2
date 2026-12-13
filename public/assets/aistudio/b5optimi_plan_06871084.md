# Valutazione Critica della Ricerca B5, Integrazione in Tesi e Potenziamento Chirurgico della Pipeline Neuro-Simbolica

Archiviazione strutturata e audit critico della ricerca fornita su SLM, constrained decoding e verifica simbolica, con integrazione mirata delle sole fonti peer-reviewed verificate nei capitoli della tesi (Markdown e LaTeX) e applicazione di quattro miglioramenti ad alto impatto alla pipeline `B5`/`B6` esistente senza compromettere la comparabilità longitudinale delle campagne RAPL già svolte.

## User Review & Critical Decisions

> [!IMPORTANT]
> Le scelte emerse nella fase di chiarimento sono confermate: la ricerca verrà salvata in un documento dedicato di archivio + integrata nei testi Markdown e LaTeX della tesi + tradotta in interventi concreti su codice ed esperimenti. Prima di procedere, confermare le tre decisioni critiche emerse dall'audit scientifico della ricerca.

- **Decisione confermata 1 (Archiviazione e integrazione)**: Creare un documento di archivio annotato nella cartella documentale e integrare i contributi validati nella relazione Markdown e nella sezione LaTeX della tesi.
- **Decisione confermata 2 (Ambito operativo)**: Includere sia l'aggiornamento teorico/bibliografico della tesi sia potenziamenti mirati alla pipeline `B5` e al piano sperimentale.
- **Decisione critica 3 (Correzione Rung 3 Controfattuali — Default raccomandato)**: La ricerca propone di bloccare *tutti* i controfattuali (Rung 3) per assenza di equazioni strutturali nei file `.bif`. In MUDILab questa regola è **errata e distruttiva**, poiché il benchmark certificato valuta i **bound esatti di Tian–Pearl (PNS)**, che sono matematicamente identificabili dal solo grafo bayesiano `.bif` (e su cui `B5` ottiene oggi 4/4 = 100%). **Default proposto**: mantenere attivi i bound PNS identificabili su `.bif` e inserire in tesi la distinzione formale tra *bound PNS identificabili* e *controfattuali puntuali non identificabili*.
- **Decisione critica 4 (Motore di inferenza — Default raccomandato)**: Mantenere **Ollama** come motore di esecuzione per tutta la campagna comparativa principale (preservando la piena confrontabilità tra i 200+ run RAPL già acquisiti) e trattare la migrazione a **`llama-server` + `llguidance`** come *lavoro futuro / micro-benchmark opzionale*, evitando riscritture invasive pre-consegna.
- **Decisione critica 5 (Igiene bibliografica — Default raccomandato)**: Filtrare rigorosamente le citazioni della ricerca prima di inserirle in tesi, mantenendo solo articoli **peer-reviewed verificati** e preprint canonici controllati, ed escludendo riferimenti spuri o preprint 2026 non verificati (es. link non pertinenti o voci prive di autori completi).

---

## 1. Overview & Core Concept

- **Esito della valutazione critica (Alta validità teorica con 3 correzioni essenziali)**:
  - **Cosa è solido e va integrato in tesi**: la ricerca conferma in modo indipendente le nostre stesse scoperte empiriche — *KV-Cache Prefix Alignment* (che nei nostri test RAPL ha già tagliato l'energia di `B5` del **-41,4%** su `qwen3.5:4b` e del **-40,5%** su `qwen3:14b`), *Soft Schema Linking* senza hard pruning (Maamari et al., 2024), *Reasoning-First* nello schema vincolato (Tam et al., EMNLP 2024; CRANE, ICML 2025), *micro-repair guidato solo da oracolo simbolico esterno* (Huang et al., ICLR 2024; Kamoi et al., TACL 2024), fragilità strutturale su negazioni ed epistemologia (Truong et al., *SEM 2023; Suzgun et al., *Nature Machine Intelligence* 2025; CLadder, NeurIPS 2023) e divieti metrologici RAPL/EMI/NVML (Khan et al., 2018; Jay et al., CCGrid 2023; Yang et al., 2024; Wilhelm et al., EuroMLSys 2025).
  - **Cosa va scartato o corretto**: (1) il blocco indiscriminato dei controfattuali Rung 3 (incompatibile con i bound Tian–Pearl PNS di MUDILab); (2) i numeri di vecchi test pilota citati nel documento (`5,1–5,6 W`, `22,84 J`, tetto 150 token), da non mescolare mai con la campagna attuale Intel i9-13900HK RAPL `VALID`; (3) alcune citazioni non verificate o fuori contesto nella bibliografia grezza.
- **Target Audience / Persona**: La relatrice e la commissione di laurea magistrale (rigore metodologico, coerenza tra teoria, codice e risultati sperimentali) e l'autore della tesi nell'esecuzione degli esperimenti conclusivi.
- **Key Value**: Trasforma una rassegna teorica esterna in un **rinforzo scientifico auditato** della tesi e in **quattro fix chirurgici** che risolvono vulnerabilità reali già osservate nei nostri log (come la variabile extra allucinata `"Theft": "False"` su `INT02` in `nemotron-3-nano:4b` e la mancanza di rollback deterministico nel micro-repair).

---

## 2. Document Experience, Scientific Rigor & Thesis Integration

- **Archivio annotato della ricerca**:
  - Salvataggio integrale della ricerca in un documento dedicato di riferimento, preceduto da una **scheda di Audit Critico di Allineamento con CasualWatt × MUDILab** che mappa punto per punto: (a) concetti già validati empiricamente, (b) correttivi applicati (Rung 3 Tian–Pearl, separazione dati pilota vs campagna RAPL finale, filtro bibliografico), (c) tecniche adottate subito in `B5` v2 e (d) estensioni classificate come *Future Work* (`llama-server + llguidance`, QLoRA, Conformal Risk Control su corpus esteso).
- **Integrazione nei capitoli della tesi (Markdown + LaTeX sincronizzati)**:
  - **Stato dell'arte e giustificazione architetturale di `B5`/`B6`**: arricchire la sezione esistente con le fondamenta formali di *CRANE* (ICML 2025), *GCD* (Geng et al., EMNLP 2023), *Maamari et al.* (2024), *Truong et al.* (*SEM 2023), *Suzgun et al.* (Nature MI 2025), *CLadder* (NeurIPS 2023), *Huang et al.* (ICLR 2024) e *Kamoi et al.* (TACL 2024).
  - **Matrice comparativa compatta delle strategie neuro-simboliche** e nota formale sulla **distinzione tra bound Tian–Pearl PNS (identificabili da `.bif`) e controfattuali puntuali (SCM completi)**.
  - **Sezione "Minacce alla Validità e Sviluppi Futuri"**: integrare il rischio di fabbricazione sotto schemi chiusi su query OOD/incomplete, il confronto tra GBNF (Ollama) e motori fast-forward (`llguidance`), la sensibilità alla quantizzazione (`Q4_K_M` vs `Q5_K_M`/`Q6_K`) e la calibrazione tramite *Temperature Scaling* + *Conformal Risk Control* (Angelopoulos et al., ICLR 2024; Xiong et al., ICLR 2024).
  - **Regola di integrità metrologica invariata**: nessuna menzione di vecchi metodi cloud dismessi; mantenimento rigoroso della separazione Locale RAPL (`VALID`) vs Cloud Roofline Tier-2 (`UNCERTAIN`).

---

## 3. Key Product & Scientific Decisions & Trade-Offs

- **Decisione 1: Preservare i bound Tian–Pearl PNS su Rung 3 invece di bloccare i controfattuali**
  - *Approccio scelto*: Mantenere la risoluzione esatta dei bound `[lb, ub]` Tian–Pearl PNS in `B5`/`B6` e documentare formalmente in tesi il confine tra identificabilità per bound su BN (`.bif`) e identificabilità puntuale su SCM.
  - *Perché*: Garantisce coerenza matematica con il protocollo certificato MUDILab e preserva il 100% (4/4) ottenuto dagli SLM 4B sui controfattuali.
  - *Alternativa scartata*: Astensione forzata su ogni query Rung 3 (invaliderebbe un quarto del benchmark).

- **Decisione 2: Potenziamento chirurgico di `B5` sull'infrastruttura esistente vs riscrittura completa**
  - *Approccio scelto*: Applicare quattro miglioramenti ad alto ritorno direttamente nell'attuale pipeline `B5`/`B6` lasciando congelata `B3`:
    1. **Rollback deterministico nel micro-repair**: accettare la patch solo se riduce (o non peggiora) la severità/numero dei warning simbolici, prevenendo regressioni (Kamoi et al., TACL 2024).
    2. **KV-Cache Prefix Alignment anche nel prompt di micro-repair**: spostare il catalogo statico `.bif` in testa anche nel prompt di riparazione, evitando cold-prefill durante il repair.
    3. **Controllo simbolico anti-variabili extra allucinate e duplicati/contraddizioni**: verificare che ogni variabile inserita in `input_pairs` abbia un riscontro lessicale/semantico nella query (indirizzando direttamente l'unico errore residuo di `nemotron-3-nano:4b` su `INT02`: `"Theft": "False"` non menzionato) e intercettare coppie duplicate o contraddittorie sullo stesso nodo.
    4. **Supporto a mini-suite diagnostica di ablazione / quantizzazione**: consentire opzionalmente di confrontare `Q4_K_M` vs `Q8_0` o disattivare i singoli stadi di `B5` senza modificare la configurazione predefinita della strategia.
  - *Perché*: Risolve i veri colli di bottiglia emersi dai log live con rischio di regressione quasi nullo e massima leggibilità per la tesi.
  - *Alternativa scartata*: Sostituire Ollama con un nuovo daemon `llama-server` compilato con Rust/`llguidance` e riscrivere il formato AST da zero (alto rischio operativo, rottura della confrontabilità con i run già eseguiti).

- **Decisione 3: Igiene rigorosa delle fonti bibliografiche**
  - *Approccio scelto*: Verificare e includere nella tesi solo i ~18 riferimenti peer-reviewed primari e i 3 preprint tecnici affidabili della ricerca; confinare i preprint 2026 non peer-reviewed (es. *PhantomFill*) con esplicita dicitura *"preprint"* solo nella discussione sui limiti/lavori futuri, ed eliminare ogni link spurio.
  - *Perché*: Protegge la credibilità accademica della tesi di fronte alla commissione.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architettura della Pipeline `B5`/`B6` Potenziata e Flusso Documentale

```
┌───────────────────────────────────────────────────────────────────────────┐
│                 FONTI & RICERCA ESTERNA (Audit Critico)                   │
│  [Ricerca Gemini Archiviata + Scheda Audit]                               │
│     ├──► Filtro Bibliografico (Peer-Reviewed & Preprint Verificati)       │
│     ├──► Integrazione Tesi (Relazione Markdown + Sezione LaTeX)           │
│     └──► Requisiti di Hardening per Pipeline B5/B6                        │
└───────────────────────────────────┬───────────────────────────────────────┘
                                    ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                PIPELINE B5 / B6 POTENZIATA (B3 Congelata)                 │
│                                                                           │
│  [1. Prefisso Statico Cached] ──► Catalogo .bif + Regole PNS (in testa)   │
│               │                                                           │
│  [2. Soft Schema Linker <1ms] ──► Candidate Hints in coda prima di Query  │
│               │                                                           │
│  [3. SLM Locale (GBNF Schema)] ─► JSON piatto Reasoning-First             │
│               │                                                           │
│  [4. Verificatore Simbolico] ───► 6 Invarianti Deterministici:            │
│               │                   • Convenzione fattuale PNS (Rung 3)     │
│               │                   • Arità evidenze & Ancoraggio lessicale │
│               │                   • Marcatore di ramo causale             │
│               │                   • NUOVO: Anti-variabili extra (ungrounded)│
│               │                   • NUOVO: Duplicati & Contraddizioni     │
│               ▼                                                           │
│      ┌────────┴────────┐                                                  │
│      │ Warning / Error │                                                  │
│      ▼                 ▼                                                  │
│  [Nessuno]     [5. Micro-Repair (Max 1 Step, KV-Aligned)]                 │
│      │                 │                                                  │
│      │         [NUOVO: Rollback Deterministico se peggiora]               │
│      │                 │                                                  │
│      ▼                 ▼                                                  │
│  [Solver Esatto BN] ◄──┴──► (Solo B6 se conflitto residuo: Escalation)    │
└───────────────────────────────────────────────────────────────────────────┘
```

### Modello Dati, Verificatore e Piano di Verifica

- **Estensione del verdetto simbolico**: il report del verificatore continua a esporre `ok`, `warnings`, `repairHints`, `needsRepair` e `needsCascade`, aggiungendo diagnostiche dedicate per `extra_ungrounded_variable` (nodo in `input_pairs` privo di match lessicale/sinonimo nella query e assente dai candidati linkati) e `duplicate_or_conflicting_evidence` (stesso nodo ripetuto con stati uguali o opposti).
- **Regola di rollback del micro-repair**: la risposta riparata sostituisce quella originale *solo* se (a) passa da invalida a valida sintatticamente, oppure (b) entrambe sono valide e il numero di warning bloccanti si riduce strettamente (`warnings_after < warnings_before`); in caso contrario si mantiene l'estrazione originale evitando regressioni indotte dalla riparazione.
- **Test e verifiche previste in esecuzione**:
  1. Test unitari dedicati sui nuovi invarianti simbolici (incluso il caso reale `INT02` con variabile extra `"Theft": "False"`, evidenze duplicate/contraddittorie e rollback di una patch peggiorativa).
  2. Compilazione completa (`compile_applet`) e type-check (`lint_applet`) senza errori, più verifica di integrità delle tabelle e delle citazioni LaTeX/Markdown.
  3. Mini-campagna mirata opzionale di verifica su `nemotron-3-nano:4b` (per confermare il passaggio da 15/16 → 16/16 su *Insurance*) e test finale di generalizzazione (`command-r7b` locale + `asia`/`sachs`) già pronti lato utente.
