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

### 1.3 Campagna Locale Hardware Confermativa (`cpu_package`, `held-out`, 128 Run Certificati)

Oltre ai rilievi esplorativi del pacchetto statistico iniziale (`docs/tesi_mudilab/riepilogo_statistico_mudilab.json`, Tabella `tab:mudilab_local_cpu`, in cui il sovrapprezzo energetico della prosa `B2` vs `B1` emerge già sui contatori fisici CPU: `+32,7%` su 3B, `+62,3%` su 0,6B), la validazione confermativa su **Windows 11 (Intel Core i9-13900HK, Windows EMI v2 `RAPL_Package0_PKG`, `--split held-out --baseline-v2-full`)** ha completato **128 run certificati `128/128 [ALIGNED_CERTIFIED]`** (`mudilab-oracle/2.3.0`, `benchmarkManifestSha256 = 824ef191...`, `0 UNAVAILABLE`) su **`qwen3.5:4b`** (`Q4_K_M`, 32 task `held-out`: 16 *Insurance*, 8 *Asia*, 8 *Sachs*):

- **`Ollama B5` (`held-out`):** **`32/32` (`100,0%`, IC 95% Wilson `[89,28%–100,0%]`)** — `16/16` Base e `16/16` Perturbata, `E_gross = 547,84 J` (mediana `500,88 J`), `E_inc = 463,71 J`, latenza `17,63 s`; `VALID = 22/32` (`68,75%`, `VALID`-only `532,49 J` / `452,75 J`).
- **`Ollama B3` (`held-out` appaiato):** **`28/32` (`87,5%`, IC 95% `[71,93%–95,03%]`)** — `E_gross = 342,94 J`, `E_inc = 286,77 J`, `ECPC_gross = 391,93 J`, latenza `10,52 s`; `VALID = 20/32` (`62,5%`, `VALID`-only `340,58 J`). Nel confronto appaiato `B5` elimina tutti e 4 gli errori di `B3` (McNemar `4–0`, `p = 0,125`) con `+59,75%` di energia lorda (Wilcoxon `p = 1,11e-6`).
- **`llama-server` `llguidance` Lark (`held-out`):** **`31/32` (`96,88%`, IC 95% `[84,26%–99,45%]`)** — `E_gross = 479,96 J` (`ECPC_gross = 495,44 J`), `E_inc = 430,02 J`, latenza `15,52 s`; `VALID = 30/32` (`93,75%`, `VALID`-only `484,67 J`, `0` drift oltre soglia, mediana `|drift| = 1,04%`). Rispetto a `GBNF` nativo (`31/32`, `568,81 J`, `18,29 s`, `VALID = 29/32`), `llguidance` riduce significativamente l'energia lorda del **`-15,62%`** (Wilcoxon `p = 1,38e-5`; `-9,50%`, `p = 0,000104` sul sottoinsieme `VALID` intersecato `n=27`) e la latenza del **`-15,15%`** (`p = 4,42e-6`), con unico errore residuo su `SACHS_CF04` (`grounding_missing_evidence`).

> **Trasparenza rispetto alla campagna storica del 12 dicembre:** i run precedenti su `dev` (*Asia*/*Sachs*) con sola baseline pre-load (`fc73d141`, `e138ba0b`) sono conservati come ablazione storica separata; le conclusioni definitive della tesi sulle Reti Bayesiane si fondano integralmente sui 128 run congelati `held-out` in `docs/results/ncas_frozen_heldout_summary.json`.

### 1.4 Estensione di Generalizzazione Cross-Dominio (`cpu_package`, SCM Continui + Vincoli SMT, 144 Run)

Per verificare sperimentalmente la trasferibilità della pipeline `B5` al di fuori delle reti bayesiane discrete `.bif`, sono state condotte il 14 dicembre 2026 due campagne accoppiate su **`qwen3.5:4b`** (`Q4_K_M`, `llama-server`, Windows 11 EMI v2 `cpu_package` tramite `casualwatt_bridge`, **`0/144 UNAVAILABLE`**, **`135/144 = 93,8% VALID`**, `9/144 UNCERTAIN`) confrontando `C0_direct_llm`, `B3_py_single_pass` e `B5_py_constrained_verified` (`docs/results/ncas_gen_scm_continuous_all_qwen35_4b.json`, `docs/results/ncas_gen_smt_constraints_all_qwen35_4b.json`):

| Suite (24 task/braccio) | Strategia | Corrette | Acc. % (IC Wilson 95%) | Base / Anti-Mem. | $E_{\text{gross}}$ (J) | $E_{\text{inc}}$ (J) | $\text{ECPC}_{\text{gross}}$ (J) | Lat. (s) | Repair | `VALID` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **SCM Continui** (`ncas-scm-oracle/1.0.0`) | `C0` | `2/24` | `8,3% [2,3–25,8%]` | `1/12` / `1/12` | `1.730,03` | `1.352,88` | `20.760,39` | `59,27` | `0` | `20/24` |
| **SCM Continui** (`ncas-scm-oracle/1.0.0`) | `B3` | `22/24` | `91,7% [74,2–97,7%]` | `11/12` / `11/12` | `443,64` | `366,01` | `483,97` | `14,78` | `0` | `22/24` |
| **SCM Continui** (`ncas-scm-oracle/1.0.0`) | **`B5`** | **`24/24`** | **`100,0% [86,2–100,0%]`** | **`12/12` / `12/12`** | **`407,30`** | **`326,20`** | **`407,30`** | **`13,45`** | `0` | **`24/24`** |
| **Vincoli SMT** (`ncas-smt-oracle/1.0.0`) | `C0` | `11/24` | `45,8% [27,9–64,9%]` | `6/12` / `5/12` | `138,27` | `112,69` | `301,67` | `4,28` | `0` | `23/24` |
| **Vincoli SMT** (`ncas-smt-oracle/1.0.0`) | `B3` | `0/24` | `0,0% [0,0–13,8%]` | `0/12` / `0/12` | `1.142,21` | `923,31` | $\infty$ | `37,53` | `0` | `23/24` |
| **Vincoli SMT** (`ncas-smt-oracle/1.0.0`) | **`B5`** | **`23/24`** | **`95,8% [79,8–99,3%]`** | **`11/12` / `12/12`** | `1.240,07` | `997,25` | `1.293,99` | `41,73` | `2` | `23/24` |

- **SCM Continui (non lineari + controfattuali *Abduction–Action–Prediction*):** `B5` raggiunge **`24/24` (`100,0%`, `16/16` `held-out`, `0` repair)** battendo significativamente `C0` (McNemar `22–0`, $p < 10^{-6}$) e tagliando energia lorda (`-76,46%`, Wilcoxon $p = 1{,}94 \cdot 10^{-5}$), latenza (`-77,30%`) ed **ECPC di `51,0×`** (`20.760,4 → 407,3 J`), oltre a correggere entrambi i `mapping_error` di `B3` (`22/24`, McNemar `2–0`, $p = 0{,}50$) senza aggravio energetico (`-8,19%` $E_{\text{gross}}$, $p = 0{,}338$).
- **Vincoli SMT (SAT/UNSAT, ottimizzazione lineare intera/mista, verifica assegnamenti):** senza decodifica vincolata né verifica semantica, `B3` fallisce tutti i `24` task (`0/24`, `23` `solver_execution_error`, ECPC $\infty$); `B5` raggiunge **`23/24` (`95,8%`, `15/16` `held-out`, `12/12` isomorfe)** superando significativamente sia `C0` (McNemar `12–0`, $p = 0{,}000488$) sia `B3` (`23–0`, $p < 10^{-6}$) a costo energetico indistinguibile da `B3` (`+8,57%`, Wilcoxon $p = 0{,}966$), recuperando `2/2` micro-repair su disgiunzioni `OR` con un unico errore residuo reale sul vincolo `XOR` di `smt_09_base`.

---

## 2. Minacce alla Validità (Threats to Validity)

### 2.1 Validità Interna
- **Rumore di sistema e thermal throttling su host locale**: processi in background o variazioni termiche possono alterare latenza ed energia CPU. *Mitigazione*: esecuzione sequenziale (`--workers 1`), quiescenza pre-test, baseline idle per $E_{\text{inc}}$ e validazione della telemetria per ogni run.
- **Variabilità di rete e rate-limit sui provider cloud**: code lato server possono influenzare la latenza. *Mitigazione*: temperatura deterministica (`T = 0`), retry con backoff su 429/5xx, separazione netta dei `FAILED_BEFORE_INFERENCE` e confronto rigorosamente accoppiato sugli stessi task.
- **Contaminazione tra strategie e deriva tra revisioni dei dataset**: *Mitigazione*: chiamate API completamente *stateless* su `/api/mudilab/run` con reset completo dello stato dell'oracolo a ogni esecuzione, certificazione incrociata a 4 motori (`independent_certifier.py`), pinning crittografico `benchmarkManifestSha256`/`taskSnapshotSha256` con `--resume` *fail-closed* e verifica di allineamento tramite `scripts/verify_ncas_campaign_alignment.py`.

### 2.2 Validità di Costrutto
- **Stima analitica cloud vs misura fisica locale**: i provider cloud non espongono contatori wattmetrici reali; le cifre `cloud_server` sono stime parametriche relative. *Mitigazione*: separazione assoluta tra `cloud_server` e `cpu_package` in tutte le tabelle e figure.
- **Ambito fisico, compatibilità Windows EMI e significato del badge `VALID`**: Windows EMI / Intel RAPL misurano il solo package CPU (escludendo RAM, ventole, perdite PSU e GPU discreta) senza taratura riferibile a campioni ISO/IEC GUM; l'etichetta `VALID` certifica il superamento dei controlli interni di qualità del segnale di CasualWatt (`real_world_desktop`: CV `<= 25%`, drift `<= 20%`) e **non** costituisce taratura metrologica esterna. Inoltre, il driver `windows_emi.py` supporta esclusivamente dispositivi **EMI versione 2** (escludendo EMI v1) e riconosce il package CPU tramite il token `PKG` esposto dal driver hardware (non garantito su tutti gli host Windows 11). Nella campagna confermativa `held-out` (`--baseline-v2-full`, `128` run, `0 UNAVAILABLE`), il protocollo `baseline-v2` acquisisce baseline pre e post (`128/128`), deriva pre/post (`128/128`) e un **bound conservativo parziale di baseline** (`128/128`, senza costituire un budget completo di incertezza metrologica GUM: `full standard uncertainty = 0/128`, `full conservative bound = 0/128`), classificando complessivamente **`101/128` (`78,9%`) run `VALID`** e **`27/128` (`21,1%`) `UNCERTAIN`** (`30/32` `VALID` su `llguidance` e `29/32` su `GBNF`, contro `20/32` su B3 e `22/32` su B5 `Ollama` per maggiore rumore idle: `preCV ~17%` vs `~6%`), motivando il riporto sistematico sia delle medie complessive (`ALL`) sia del sottoinsieme `VALID`-only. *Mitigazione*: esplicitazione di `energyDomain`, `baselineProtocol`, diagnostica pre/post e distinzione fra energia lorda ($E_{\text{gross}}$) e incrementale ($E_{\text{inc}}$) su ogni run.
- **Asimmetria tra fasi *prefill* e *decode***: *Mitigazione*: tracciamento separato di `inputTokens`/`outputTokens` e scomposizione energetica per fase laddove disponibile.

### 2.3 Validità Esterna
- **Singolo host locale e runtime specifico**: i consumi hardware assoluti dipendono da CPU/GPU, quantizzazione GGUF e versione di Ollama/`llama.cpp`. *Mitigazione*: documentazione completa dell'ambiente e pipeline 100% riproducibile su altri host.
- **Generalizzabilità oltre le reti bayesiane discrete**: accanto alle tre reti bayesiane discrete canoniche (*Insurance*, *Asia*, *Sachs*), la campagna cross-dominio della Sezione 1.4 ha **dimostrato sperimentalmente** la trasferibilità della pipeline `B5` su due ulteriori domini formali — **Modelli Causali Strutturali continui non lineari (SCM: `24/24 = 100,0%`)** e **vincoli logico-aritmetici SMT (`23/24 = 95,8%`, `12/12` isomorfe)**, per `47/48 = 97,9%` complessivo (`24/24 = 100%` sulle varianti anti-memorizzazione) su `Qwen3.5:4B`. Restano tuttavia validi i confini di applicabilità: le campagne confermative cross-dominio coprono un singolo modello locale (`4B`) e domini dotati di specifica formale verificabile, mentre l'approccio non si applica a compiti puramente creativi o privi di oracolo simbolico.
- **Rapporto metodologico con benchmark sintetici (*CLadder*)**: *«Abbiamo preso spunto dalle evidenze empiriche di CLadder (Jin et al., NeurIPS 2023), che documentano un marcato calo di accuratezza e una fragilità strutturale dei modelli puramente linguistici valutati lungo la gerarchia causale di Pearl. Mentre CLadder adotta una formulazione closed-book a risposta binaria Yes/No su storie sintetiche, il presente lavoro persegue un obiettivo complementare di taglio ingegneristico e neuro-simbolico: valutare in che misura uno Small Language Model integrato con un solver causale esatto su reti bayesiane discrete standard (`.bif` di `bnlearn`) riesca a produrre stime numeriche continue entro la tolleranza `0.0005` riducendo il costo energetico rispetto a modelli cloud di grande scala. L'eventuale estensione di NCAS a generatori di storie sintetiche in stile CLadder è lasciata ai lavori futuri.»*

### 2.4 Validità delle Conclusioni
- **Potenza statistica sui campioni `n=32` e `n=48`**: il campione cloud (`n=48`) ha significatività molto elevata (`p < 10^-4`); nella campagna confermativa locale `held-out` (`n=32` per braccio), i test Wilcoxon appaiati su energia e latenza raggiungono piena significatività (`p <= 0,00185`), mentre con `4` coppie discordanti (`Ollama B5` `32/32` vs `B3` `28/32`) il test esatto di McNemar restituisce `p = 0,125` (limite intrinseco della dimensione campionaria `n=32`). *Mitigazione*: intervalli di confidenza esatti di Wilson 95% (es. `32/32` = `[89,28%–100,0%]`, `31/32` = `[84,26%–99,45%]`), test Wilcoxon bilaterali sui campioni appaiati `ALL` e `VALID`-only, e soppressione automatica di McNemar con *task-cluster bootstrap* in presenza di repliche multiple per task.
- **Sensibilità ai prompt sui modelli piccoli**: *Mitigazione*: prompt versionati e congelati in `mudilab_sut/` con suite di test automatica di regressione.

---

## 3. Conclusioni e Sviluppi Futuri

La valutazione congiunta **CasualWatt × NCAS** mostra tre risultati centrali per il *Green Software Engineering* applicato ai sistemi neuro-simbolici:

1. **L'architettura di orchestrazione domina l'efficienza energetica**: su `command-a-03-2025`, `C0` non produce alcuna risposta esatta (`0/24`, ECPC non definito) e rispetto ad `A1` (`12/24`, ECPC `232.04 J`) la configurazione `B3` abbatte l'ECPC di oltre `12x` (`232.04 J -> 18.66 J`, `23/24 = 95.8%`); sul modello `7B` (`command-r7b`), `B3` porta l'accuratezza dal `4.2%` (`C0`, ECPC `317.99 J`) e dal `12.5%` (`A1`, `341.81 J`) fino al `75.0%` (`18/24`, ECPC `31.37 J`).
2. **La verifica anti-memorizzazione (reti perturbate Dirichlet) è essenziale** per distinguere l'inferenza simbolica reale dal richiamo mnemonico di benchmark noti.
3. **Separare il verdetto numerico dalla spiegazione in prosa (`B1`/`B3` vs `B2`) risparmia circa il `46%–50%` di energia** senza perdere accuratezza.

4. **Uno SLM 4B locale con `B5` (`held-out`) conferma affidabilità di frontiera e forte risparmio energetico**: su `32` task `held-out` certificati (`mudilab-oracle/2.3.0`), `Qwen3.5:4B` raggiunge `32/32` (`100,0%`, IC 95% `[89,28%–100,0%]`, `547,84 J`) con `Ollama B5` e `31/32` (`96,88%`, `479,96 J`, `93,75%` `VALID`) con `llama-server` `llguidance` (`-15,62%` energia lorda rispetto a `GBNF`, Wilcoxon `p = 1,38e-5`).
5. **La pipeline neuro-simbolica `B5` generalizza sperimentalmente oltre le Reti Bayesiane discrete**: sui due nuovi domini formali valutati con telemetria hardware CasualWatt (`144` run, `135/144 VALID`, `0 UNAVAILABLE`), `Qwen3.5:4B` con `B5` raggiunge **`24/24` (`100,0%`) su SCM continui non lineari** (`ECPC` ridotto di `51,0×` rispetto a `C0`, McNemar $p < 10^{-6}$) e **`23/24` (`95,8%`, `12/12` isomorfe) su vincoli SMT** (contro `11/24` di `C0`, $p = 0{,}000488$, e `0/24` di `B3`, $p < 10^{-6}$), dimostrando che decodifica vincolata e verifica simbolica a invarianti sono determinanti soprattutto quando il modello deve sintetizzare specifiche formali articolate.

**Sviluppi futuri**: (i) estensione multi-host con telemetria congiunta CPU + GPU NVML + wattmetro esterno AC; (ii) estensione delle campagne confermative BN, SCM e SMT ad altri modelli locali (`3B–14B`) e a quantizzazioni `Q4_K_M`/`Q5_K_M`/`Q8_0`; (iii) profilazione ad alta frequenza ($\ge 100\text{ Hz}$) per caratterizzare sperimentalmente il trade-off energetico *prefill* vs *decode*; (iv) scalabilità su istanze industriali di grandi dimensioni (reti >50 nodi, problemi SMT/MILP multi-stadio e query analitiche SQL/finanziarie).
