# Capitolo di Chiusura — Risultati Sperimentali NCAS, Minacce alla Validità e Conclusioni

> Versione leggibile in Markdown del sorgente LaTeX `docs/Capitolo_Tesi_MUDILab_Validita_e_Conclusioni.tex`.
> Le tabelle numeriche complete sono generate automaticamente in `docs/tesi_mudilab/tabelle_tesi_mudilab.tex` e le figure vettoriali in `docs/tesi_mudilab/*.svg`.

---

## 1. Sintesi dei Risultati Sperimentali del Caso di Studio NCAS

Il caso di studio **NCAS** (*Neuro-Symbolic Causal Assessment Suite*, sviluppato a partire dal nucleo originario della pipeline accademica MUDILab) integra un motore esatto di inferenza bayesiana e causale certificato in modo indipendente da **4 motori** (`Exact-VE`, enumerazione congiunta completa + Simplex LP, `pgmpy`, `pyAgrum`; oracolo certificato **`mudilab-oracle/2.3.0`** con bound controfattuali PNS non binari a coppia **Li & Pearl 2024**) dentro **CasualWatt**, confrontando in modo accoppiato le configurazioni sperimentali sugli stessi quesiti:

- **Controllo (`C0`)**: risposta diretta del modello senza strumenti.
- **Track A (`A1`, `A2`)**: orchestrazione guidata da *tool-calling* nativo del modello (base in `A1`, con catalogo strutturato in `A2`).
- **Track B (`B1`, `B2`, `B3`)**: orchestrazione deterministica lato Python (`B1` 2-step solo numero, `B2` 3-step con prosa esplicativa, `B3` singolo passaggio JSON → calcolo esatto).

In coerenza con il principio metrologico di **separazione rigorosa dei domini energetici fisici**, il dominio cloud stimato analiticamente (`cloud_server`, metodologia EcoLogits / token+latenza) è mantenuto rigorosamente separato dalle misure fisiche locali (`cpu_package` tramite Windows EMI / Intel RAPL).

### 1.1 Campagna Accoppiata nel Dominio Cloud (`cloud_server`, 288 run)

Su 24 quesiti stratificati tra i 4 rami causali (`cond_prob`, `inter`, `coherence`, `counterfactual`) e tra reti Base e Perturbate (*Insurance* `n=16`, *Asia* `n=8`), i risultati chiave (Tabella `tab:mudilab_cloud_summary`, grafico `figura_pareto_cloud.svg`) sono:

1. **Inadeguatezza dell'inferenza diretta (`C0`)**: con la tolleranza unificata `0.0005` (`mudilab_paired_summary.json` / `riepilogo_statistico_mudilab.json`), `command-a-03-2025` ottiene `0/24` (`0.0%`, IC 95% Wilson `[0.0%–13.8%]`, ECPC non definito / $\infty$) e `command-r7b-12-2024` `1/24` (`4.2%`, IC 95% `[0.7%–20.2%]`, ECPC `317.99 J`); sul campione cloud combinato (`n=48`), `C0` ottiene `1/48` (`2.1%`, IC 95% `[0.4%–10.9%]`, ECPC `1.223,52 J`).
2. **Superiorità di accuratezza ed efficienza della Track B**:
   - Su `command-a-03-2025`, `B1` raggiunge `24/24` (`100.0%`, IC 95% Wilson `[86.2%–100.0%]`, ECPC `31.17 J`) e `B3` raggiunge `23/24` (`95.8%`, IC 95% `[79.8%–99.3%]`, ECPC `18.66 J`, latenza media `994 ms`), entrambi sulla frontiera di Pareto. Rispetto ad `A1` (`12/24 = 50.0%`, ECPC `232.04 J`), `B3` riduce l'ECPC di oltre `12x` e aumenta l'accuratezza di `+45.8` punti percentuali.
   - Su `command-r7b-12-2024` (7B), `B3` porta l'accuratezza dal `12.5%` (`3/24`) di `A1` e dal `33.3%` (`8/24`) di `A2` fino al `75.0%` (`18/24`, IC 95% `[55.1%–88.0%]`, ECPC `31.37 J`), superando il modello di frontiera in modalità `A1`.
3. **Significatività statistica (McNemar esatto, Tabella `tab:mudilab_mcnemar`)**: sul campione cloud combinato (`n=48` coppie), `B3` batte significativamente `C0` (`40` vs `0`, `p < 10^-6`), `A1` (`27` vs `1`, `p < 10^-6`) e `A2` (`15` vs `0`, `p = 0.000061`). Anche `B1` batte significativamente `A2` (`13` vs `2`, `p = 0.007385`).
4. **Verifica anti-memorizzazione (Base vs Perturbata Dirichlet, Tabella `tab:mudilab_base_perturbed`, grafico `figura_base_vs_perturbata_cloud.svg`)**: la Track B non degrada sulle reti perturbate (`B1`: `75.0% -> 79.2%`, `B2`: `83.3% -> 79.2%`, `B3`: `83.3% -> 87.5%`), provando che il risultato proviene dall'oracolo simbolico e non da memorizzazione dei benchmark pubblici.

### 1.2 Sovrapprezzo Energetico della Prosa (`B2` vs `B1`) e Tassonomia degli Errori

- **Costo puro della prosa (`B2 - B1`, Tabella `tab:mudilab_prose_overhead`)**: nel dominio cloud la spiegazione testuale finale aggiunge `+27.09 J` (`+86.9%`, pari al `46.5%` del costo totale di `B2`) su `command-a-03-2025` e `+16.39 J` (`+100.7%`, `50.2%` del totale) su `command-r7b-12-2024`, senza miglioramento statisticamente significativo di accuratezza (`p = 1.000` e `p = 0.500`).
- **Tassonomia degli errori (Tabella `tab:mudilab_error_taxonomy`, grafico `figura_errori_cloud.svg`)**:
  - `C0`: dominato da allucinazione numerica diretta (`33`), assenza di valore numerico (`10`) e decisione di coerenza errata (`4`), per `47` errori su `48` run.
  - `Track A`: mappatura semantica errata (`18`), variabile inesistente (`14`), classificazione ramo causale errata (`11`), errore di arità (`6`), tool non invocato (`4`).
  - `Track B`: azzera `tool_not_called` (`0`) e gli errori di classificazione ramo (`0`), lasciando solo errori di *grounding* del modello 7B (`17` mappature semantiche, `8` stati non validi).

### 1.3 Stato della Campagna Locale Hardware (`cpu_package`)

I rilievi esplorativi locali nel pacchetto statistico NCAS da `1.078` run (`docs/tesi_mudilab/riepilogo_statistico_mudilab.json`, Tabella `tab:mudilab_local_cpu`, mantenuto rigorosamente separato e mai sommato alle campagne `B5` da `32` run in `public/assets/aistudio/`) mostrano che `B3` è l'unica configurazione capace di produrre risposte esatte su `llama3.2:3b` (`1/4`, ECPC `711.06 J`) e `llama3.1:8b` (`1/1`, ECPC `208.38 J`) e confermano il forte sovrapprezzo energetico della prosa anche sui contatori fisici CPU (`+32.7%` su 3B, `+62.3%` su 0.6B, `+230.0%` sul campione singolo 8B).

> **Aggiornamento, split `held-out` e riallineamento crittografico sul PC locale**: a seguito dell'adozione dei bound PNS non binari a coppia **Li & Pearl (2024)** su *Sachs*, dell'ordinamento deterministico dei quesiti *Asia* e della certificazione a 4 motori (`mudilab-oracle/2.3.0`), i dati storici del 12 dicembre sono **100% allineati su `insurance_161`**, mentre i sottogruppi *Asia* e *Sachs* (i cui 16 quesiti nelle campagne `B5` da 32 run del 12 dicembre appartenevano allo split `dev`, e acquisiti con sola baseline pre-load senza post-load) vanno rieseguiti in locale con `scripts/run_mudilab_live_campaign.py --split held-out --baseline-v2-full` e verificati con `scripts/verify_ncas_campaign_alignment.py` prima di rigenerare le tabelle definitive tramite `generate_mudilab_thesis_pack.py`.

---

## 2. Minacce alla Validità (Threats to Validity)

### 2.1 Validità Interna
- **Rumore di sistema e thermal throttling su host locale**: processi in background o variazioni termiche possono alterare latenza ed energia CPU. *Mitigazione*: esecuzione sequenziale (`--workers 1`), quiescenza pre-test, baseline idle per $E_{\text{inc}}$ e validazione della telemetria per ogni run.
- **Variabilità di rete e rate-limit sui provider cloud**: code lato server possono influenzare la latenza. *Mitigazione*: temperatura deterministica (`T = 0`), retry con backoff su 429/5xx, separazione netta dei `FAILED_BEFORE_INFERENCE` e confronto rigorosamente accoppiato sugli stessi task.
- **Contaminazione tra strategie e deriva tra revisioni dei dataset**: *Mitigazione*: chiamate API completamente *stateless* su `/api/mudilab/run` con reset completo dello stato dell'oracolo a ogni esecuzione, certificazione incrociata a 4 motori (`independent_certifier.py`), pinning crittografico `benchmarkManifestSha256`/`taskSnapshotSha256` con `--resume` *fail-closed* e verifica di allineamento tramite `scripts/verify_ncas_campaign_alignment.py`.

### 2.2 Validità di Costrutto
- **Stima analitica cloud vs misura fisica locale**: i provider cloud non espongono contatori wattmetrici reali; le cifre `cloud_server` sono stime parametriche relative. *Mitigazione*: separazione assoluta tra `cloud_server` e `cpu_package` in tutte le tabelle e figure.
- **Ambito fisico, compatibilità Windows EMI e significato del badge `VALID`**: Windows EMI / Intel RAPL misurano il solo package CPU (escludendo RAM, ventole, perdite PSU e GPU discreta) senza taratura riferibile a campioni ISO/IEC GUM; l'etichetta `VALID` certifica il superamento dei controlli interni di qualità del segnale di CasualWatt e **non** costituisce taratura metrologica esterna. Inoltre, il driver `windows_emi.py` supporta esclusivamente dispositivi **EMI versione 2** (escludendo EMI v1) e riconosce il package CPU tramite il token `PKG` esposto dal driver hardware (non garantito su tutti gli host Windows 11). Infine, nelle campagne storiche `B5` da 32 run del 12 dicembre è stato acquisito il solo baseline idle pre-carico (`postMedianW = null`, `driftPercent = null`): la dimostrazione sperimentale completa del protocollo `baseline-v2` (pre + post + deriva) richiede l'esecuzione con il flag `--baseline-v2-full`. *Mitigazione*: esplicitazione del campo `energyDomain`, di `baselineProtocol` e della distinzione fra energia lorda ($E_{\text{gross}}$) e incrementale ($E_{\text{inc}}$) su ogni run.
- **Asimmetria tra fasi *prefill* e *decode***: *Mitigazione*: tracciamento separato di `inputTokens`/`outputTokens` e scomposizione energetica per fase laddove disponibile.

### 2.3 Validità Esterna
- **Singolo host locale e runtime specifico**: i consumi hardware assoluti dipendono da CPU/GPU, quantizzazione GGUF e versione di Ollama/`llama.cpp`. *Mitigazione*: documentazione completa dell'ambiente e pipeline 100% riproducibile su altri host.
- **Generalizzabilità oltre le reti bayesiane discrete**: il benchmark NCAS valuta esclusivamente tre reti bayesiane discrete canoniche (*Insurance*, *Asia*, *Sachs*) con catalogo esplicito di variabili e stati. La generalizzazione dei risultati della Track B oltre le reti bayesiane discrete non è ancora dimostrata sperimentalmente: l'eventuale trasferibilità ad altri domini con oracoli simbolici formali (es. solutori SAT/SMT, calcolatori finanziari, query SQL strutturate) resta un'ipotesi da validare in lavori futuri, mentre l'approccio non si applica a compiti puramente creativi o privi di specifica formale verificabile.
- **Rapporto metodologico con benchmark sintetici (*CLadder*)**: *«Abbiamo preso spunto dalle evidenze empiriche di CLadder (Jin et al., NeurIPS 2023), che documentano un marcato calo di accuratezza e una fragilità strutturale dei modelli puramente linguistici valutati lungo la gerarchia causale di Pearl. Mentre CLadder adotta una formulazione closed-book a risposta binaria Yes/No su storie sintetiche, il presente lavoro persegue un obiettivo complementare di taglio ingegneristico e neuro-simbolico: valutare in che misura uno Small Language Model integrato con un solver causale esatto su reti bayesiane discrete standard (`.bif` di `bnlearn`) riesca a produrre stime numeriche continue entro la tolleranza `0.0005` riducendo il costo energetico rispetto a modelli cloud di grande scala. L'eventuale estensione di NCAS a generatori di storie sintetiche in stile CLadder è lasciata ai lavori futuri.»*

### 2.4 Validità delle Conclusioni
- **Potenza statistica sul campione locale esplorativo**: il campione cloud (`n=48`) ha significatività molto elevata (`p < 10^-4`), mentre i test esplorativi locali iniziali (`n=1–4`) richiedono il completamento della campagna locale estesa (`n >= 24` per modello). *Mitigazione*: intervalli di confidenza esatti di Wilson 95% (es. `32/32` corrisponde a `[89.3%–100.0%]`, mai presentato come accuratezza universale) e test esatti di McNemar solo per disegni a singolo replicato (con soppressione automatica dei *p*-value di McNemar e uso del *task-cluster bootstrap* come inferenza primaria confermativa in presenza di repliche ripetute per task).
- **Sensibilità ai prompt sui modelli piccoli**: *Mitigazione*: prompt versionati e congelati in `mudilab_sut/` con suite di test automatica di regressione.

---

## 3. Conclusioni e Sviluppi Futuri

La valutazione congiunta **CasualWatt × NCAS** mostra tre risultati centrali per il *Green Software Engineering* applicato ai sistemi neuro-simbolici:

1. **L'architettura di orchestrazione domina l'efficienza energetica**: su `command-a-03-2025`, `C0` non produce alcuna risposta esatta (`0/24`, ECPC non definito) e rispetto ad `A1` (`12/24`, ECPC `232.04 J`) la configurazione `B3` abbatte l'ECPC di oltre `12x` (`232.04 J -> 18.66 J`, `23/24 = 95.8%`); sul modello `7B` (`command-r7b`), `B3` porta l'accuratezza dal `4.2%` (`C0`, ECPC `317.99 J`) e dal `12.5%` (`A1`, `341.81 J`) fino al `75.0%` (`18/24`, ECPC `31.37 J`).
2. **La verifica anti-memorizzazione (reti perturbate Dirichlet) è essenziale** per distinguere l'inferenza simbolica reale dal richiamo mnemonico di benchmark noti.
3. **Separare il verdetto numerico dalla spiegazione in prosa (`B1`/`B3` vs `B2`) risparmia circa il `46%–50%` di energia** senza perdere accuratezza.

**Sviluppi futuri**: (i) estensione multi-host con telemetria congiunta CPU + GPU NVML + wattmetro esterno AC; (ii) *constrained decoding* (GBNF / JSON Schema) sui modelli locali `3B–8B` per azzerare gli errori di *grounding* su nomi/stati; (iii) profilazione ad alta frequenza ($\ge 100\text{ Hz}$) per caratterizzare sperimentalmente il trade-off energetico *prefill* vs *decode*; (iv) estensione della metrica ECPC ad altri domini neuro-simbolici critici.
