# Capitolo di Chiusura — Risultati Sperimentali NCAS, Minacce alla Validità e Conclusioni

> Versione leggibile in Markdown del sorgente LaTeX `docs/Capitolo_Tesi_MUDILab_Validita_e_Conclusioni.tex`.
> Le tabelle numeriche complete sono generate automaticamente in `docs/tesi_mudilab/tabelle_tesi_mudilab.tex` e le figure vettoriali in `docs/tesi_mudilab/*.svg`.

---

## 1. Sintesi dei Risultati Sperimentali del Caso di Studio NCAS

Il caso di studio **NCAS** (*Neuro-Symbolic Causal Assessment Suite*, sviluppato a partire dal nucleo originario della pipeline accademica MUDILab) integra un motore esatto di inferenza bayesiana e causale (`pgmpy`, oracolo certificato `mudilab-oracle/2.1.1`) dentro **CasualWatt**, confrontando in modo accoppiato sei configurazioni sperimentali sugli stessi quesiti:

- **Controllo (`C0`)**: risposta diretta del modello senza strumenti.
- **Track A (`A1`, `A2`)**: orchestrazione guidata da *tool-calling* nativo del modello (base in `A1`, con catalogo strutturato in `A2`).
- **Track B (`B1`, `B2`, `B3`)**: orchestrazione deterministica lato Python (`B1` 2-step solo numero, `B2` 3-step con prosa esplicativa, `B3` singolo passaggio JSON → calcolo esatto).

In coerenza con il principio metrologico di **separazione rigorosa dei domini energetici fisici**, il dominio cloud stimato analiticamente (`cloud_server`, metodologia EcoLogits / token+latenza) è mantenuto rigorosamente separato dalle misure fisiche locali (`cpu_package` tramite Windows EMI / Intel RAPL).

### 1.1 Campagna Accoppiata nel Dominio Cloud (`cloud_server`, 288 run)

Su 24 quesiti stratificati tra i 4 rami causali (`cond_prob`, `inter`, `coherence`, `counterfactual`) e tra reti Base e Perturbate (*Insurance* `n=16`, *Asia* `n=8`), i risultati chiave (Tabella `tab:mudilab_cloud_summary`, grafico `figura_pareto_cloud.svg`) sono:

1. **Inadeguatezza dell'inferenza diretta (`C0`)**: `command-a-03-2025` ottiene `1/24` (`4.2%`, ECPC `905.47 J`) e `command-r7b-12-2024` `2/24` (`8.3%`, ECPC `159.00 J`).
2. **Superiorità di accuratezza ed efficienza della Track B**:
   - Su `command-a-03-2025`, `B1` raggiunge `24/24` (`100.0%`, ECPC `31.17 J`) e `B3` raggiunge `23/24` (`95.8%`, ECPC `18.66 J`, latenza media `994 ms`), entrambi sulla frontiera di Pareto. Rispetto ad `A1` (`50.0%`, ECPC `232.04 J`), `B3` riduce l'ECPC di oltre `12x` e aumenta l'accuratezza di `+45.8` punti percentuali.
   - Su `command-r7b-12-2024` (7B), `B3` porta l'accuratezza dal `12.5%` di `A1` e dal `33.3%` di `A2` fino al `75.0%` (`18/24`, ECPC `31.37 J`), superando il modello di frontiera in modalità `A1`.
3. **Significatività statistica (McNemar esatto, Tabella `tab:mudilab_mcnemar`)**: sul campione cloud combinato (`n=48` coppie), `B3` batte significativamente `C0` (`38` vs `0`, `p < 10^-6`), `A1` (`27` vs `1`, `p < 10^-6`) e `A2` (`15` vs `0`, `p = 0.000061`). Anche `B1` batte significativamente `A2` (`13` vs `2`, `p = 0.007385`).
4. **Verifica anti-memorizzazione (Base vs Perturbata Dirichlet, Tabella `tab:mudilab_base_perturbed`, grafico `figura_base_vs_perturbata_cloud.svg`)**: la Track B non degrada sulle reti perturbate (`B1`: `75.0% -> 79.2%`, `B2`: `83.3% -> 79.2%`, `B3`: `83.3% -> 87.5%`), provando che il risultato proviene dall'oracolo simbolico e non da memorizzazione dei benchmark pubblici.

### 1.2 Sovrapprezzo Energetico della Prosa (`B2` vs `B1`) e Tassonomia degli Errori

- **Costo puro della prosa (`B2 - B1`, Tabella `tab:mudilab_prose_overhead`)**: nel dominio cloud la spiegazione testuale finale aggiunge `+27.09 J` (`+86.9%`, pari al `46.5%` del costo totale di `B2`) su `command-a-03-2025` e `+16.39 J` (`+100.7%`, `50.2%` del totale) su `command-r7b-12-2024`, senza miglioramento statisticamente significativo di accuratezza (`p = 1.000` e `p = 0.500`).
- **Tassonomia degli errori (Tabella `tab:mudilab_error_taxonomy`, grafico `figura_errori_cloud.svg`)**:
  - `C0`: dominato da allucinazione numerica diretta (`29`) e assenza di valore numerico (`12`).
  - `Track A`: mappatura semantica errata (`18`), variabile inesistente (`14`), classificazione ramo causale errata (`11`), errore di arità (`6`), tool non invocato (`4`).
  - `Track B`: azzera `tool_not_called` (`0`) e gli errori di classificazione ramo (`0`), lasciando solo errori di *grounding* del modello 7B (`17` mappature semantiche, `8` stati non validi).

### 1.3 Stato della Campagna Locale Hardware (`cpu_package`)

I rilievi esplorativi locali in Tabella `tab:mudilab_local_cpu` (`Qwen3-0.6B-Q6_K`, `llama3.2:3b-instruct-q4_K_M`, `llama3.1:8b`) mostrano che `B3` è l'unica configurazione capace di produrre risposte esatte su `llama3.2:3b` (`1/4`, ECPC `711.06 J`) e `llama3.1:8b` (`1/1`, ECPC `208.38 J`) e confermano il forte sovrapprezzo energetico della prosa anche sui contatori fisici CPU (`+32.7%` su 3B, `+62.3%` su 0.6B, `+230.0%` sul campione singolo 8B).

> **Aggiornamento automatico dopo la campagna sul tuo PC Windows 11**: una volta eseguita la campagna locale estesa seguendo l'Appendice di Riproducibilità, il comando `generate_mudilab_thesis_pack.py` aggiornerà automaticamente le Tabelle `tab:mudilab_local_cpu`–`tab:mudilab_error_taxonomy` e i grafici locali `figura_pareto_locale_cpu.svg` / `figura_errori_locale_cpu.svg`.

---

## 2. Minacce alla Validità (Threats to Validity)

### 2.1 Validità Interna
- **Rumore di sistema e thermal throttling su host locale**: processi in background o variazioni termiche possono alterare latenza ed energia CPU. *Mitigazione*: esecuzione sequenziale (`--workers 1`), quiescenza pre-test, baseline idle per $E_{\text{inc}}$ e validazione della telemetria per ogni run.
- **Variabilità di rete e rate-limit sui provider cloud**: code lato server possono influenzare la latenza. *Mitigazione*: temperatura deterministica (`T = 0`), retry con backoff su 429/5xx, separazione netta dei `FAILED_BEFORE_INFERENCE` e confronto rigorosamente accoppiato sugli stessi task.
- **Contaminazione tra strategie**: *Mitigazione*: chiamate API completamente *stateless* su `/api/mudilab/run` con reset completo dello stato dell'oracolo a ogni esecuzione.

### 2.2 Validità di Costrutto
- **Stima analitica cloud vs misura fisica locale**: i provider cloud non espongono contatori wattmetrici reali; le cifre `cloud_server` sono stime parametriche relative. *Mitigazione*: separazione assoluta tra `cloud_server` e `cpu_package` in tutte le tabelle e figure.
- **Ambito fisico e assenza di taratura GUM**: Windows EMI / Intel RAPL misurano il solo package CPU (escludendo RAM, ventole, perdite PSU e GPU discreta) senza taratura riferibile a campioni ISO/IEC GUM. *Mitigazione*: esplicitazione del campo `energyDomain` su ogni run e distinzione fra energia lorda ($E_{\text{gross}}$) e incrementale ($E_{\text{inc}}$).
- **Asimmetria tra fasi *prefill* e *decode***: *Mitigazione*: tracciamento separato di `inputTokens`/`outputTokens` e scomposizione energetica per fase laddove disponibile.

### 2.3 Validità Esterna
- **Singolo host locale e runtime specifico**: i consumi hardware assoluti dipendono da CPU/GPU, quantizzazione GGUF e versione di Ollama/`llama.cpp`. *Mitigazione*: documentazione completa dell'ambiente e pipeline 100% riproducibile su altri host.
- **Generalizzabilità oltre le reti bayesiane discrete**: il benchmark NCAS valuta esclusivamente tre reti bayesiane discrete canoniche (*Insurance*, *Asia*, *Sachs*) con catalogo esplicito di variabili e stati. La generalizzazione dei risultati della Track B oltre le reti bayesiane discrete non è ancora dimostrata sperimentalmente: l'eventuale trasferibilità ad altri domini con oracoli simbolici formali (es. solutori SAT/SMT, calcolatori finanziari, query SQL strutturate) resta un'ipotesi da validare in lavori futuri, mentre l'approccio non si applica a compiti puramente creativi o privi di specifica formale verificabile.
- **Rapporto metodologico con benchmark sintetici (*CLadder*)**: *«Abbiamo preso spunto dalle evidenze empiriche di CLadder (Jin et al., NeurIPS 2023), che documentano un marcato calo di accuratezza e una fragilità strutturale dei modelli puramente linguistici valutati lungo la gerarchia causale di Pearl. Mentre CLadder adotta una formulazione closed-book a risposta binaria Yes/No su storie sintetiche, il presente lavoro persegue un obiettivo complementare di taglio ingegneristico e neuro-simbolico: valutare in che misura uno Small Language Model integrato con un solver causale esatto su reti bayesiane discrete standard (`.bif` di `bnlearn`) riesca a produrre stime numeriche continue entro la tolleranza `0.0005` riducendo il costo energetico rispetto a modelli cloud di grande scala. L'eventuale estensione di NCAS a generatori di storie sintetiche in stile CLadder è lasciata ai lavori futuri.»*

### 2.4 Validità delle Conclusioni
- **Potenza statistica sul campione locale esplorativo**: il campione cloud (`n=48`) ha significatività molto elevata (`p < 10^-4`), mentre i test esplorativi locali iniziali (`n=1–4`) richiedono il completamento della campagna locale estesa (`n >= 24` per modello). *Mitigazione*: intervalli di confidenza esatti di Wilson 95% e test esatti di McNemar.
- **Sensibilità ai prompt sui modelli piccoli**: *Mitigazione*: prompt versionati e congelati in `mudilab_sut/` con suite di test automatica di regressione.

---

## 3. Conclusioni e Sviluppi Futuri

La valutazione congiunta **CasualWatt × NCAS** mostra tre risultati centrali per il *Green Software Engineering* applicato ai sistemi neuro-simbolici:

1. **L'architettura di orchestrazione domina l'efficienza energetica**: `B3` abbatte l'ECPC di oltre `12x` su `command-a` (`905.47 J -> 18.66 J`) e porta un modello `7B` (`command-r7b`) al `75.0%` di accuratezza esatta.
2. **La verifica anti-memorizzazione (reti perturbate Dirichlet) è essenziale** per distinguere l'inferenza simbolica reale dal richiamo mnemonico di benchmark noti.
3. **Separare il verdetto numerico dalla spiegazione in prosa (`B1`/`B3` vs `B2`) risparmia circa il `46%–50%` di energia** senza perdere accuratezza.

**Sviluppi futuri**: (i) estensione multi-host con telemetria congiunta CPU + GPU NVML + wattmetro esterno AC; (ii) *constrained decoding* (GBNF / JSON Schema) sui modelli locali `3B–8B` per azzerare gli errori di *grounding* su nomi/stati; (iii) profilazione ad alta frequenza ($\ge 100\text{ Hz}$) per caratterizzare sperimentalmente il trade-off energetico *prefill* vs *decode*; (iv) estensione della metrica ECPC ad altri domini neuro-simbolici critici.
