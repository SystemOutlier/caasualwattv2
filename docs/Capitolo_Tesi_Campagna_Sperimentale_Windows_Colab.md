# Capitolo Sperimentale — Valutazione Empirica su Windows 11 (CPU EMI) e Google Colab (GPU NVIDIA T4 NVML) con CasualWatt

> **Stato del documento:** Capitolo empirico completo pronto per l'inserimento nella tesi, basato esclusivamente sui log sperimentali reali acquisiti con **CasualWatt** tra il 5 e il 7 dicembre 2026 (`666` esecuzioni totali su suite MAEF `thesis`, di cui `216` esecuzioni appaiate con telemetria per fase e `450` esecuzioni estese di validazione multi-sessione).  
> **Principio di rigore epistemico e metrologico:** Le partizioni per dominio fisico (`cpu_package` via Windows EMI, `gpu_board` via NVIDIA NVML e `cloud_server` via EcoLogits `ecologits-modelled`) e per protocollo di baseline (`baseline-v2` vs `baseline-legacy-v1`) sono mantenute **rigorosamente separate**. Le frontiere di Pareto vengono calcolate esclusivamente all'interno di ciascuna partizione omogenea.

---

## 1. Definizione Operativa di Stabilità (`VALID` / *Stabile / Valido*) vs Assenza di Taratura GUM

Un nodo centrale emerso durante le prime acquisizioni sperimentali riguarda la distinzione tra **qualità operativa della singola prova** e **certificazione metrologica assoluta dello strumento di misura**:

- **Sensori interni di sistema privi di taratura esterna (`qualified_for_gum = False`):** I contatori hardware integrati nelle piattaforme consumer e cloud — nello specifico il driver Windows *Energy Metering Interface* (`emi-counter`, dominio `cpu_package` su Intel Core i9-13900HK) e `nvidia_nvml` (`nvml-energy`, dominio `gpu_board` su NVIDIA Tesla T4) — sono contatori firmware/OS di sistema sprovvisti di certificato di taratura di fabbrica riferibile secondo la guida **JCGM 100:2008 (GUM, $k=1$)**.
- **Problema della penalizzazione per-run:** Nei log grezzi iniziali, l'assenza dell'incertezza certificata GUM veniva propagata nel quality gate di ciascun run come declassamento sistematico a `INCONCLUSIVE` o `QUALIFIED`, azzerando artificialmente i tassi di validità (`0/144` su Windows 11 e `0/72` su Google Colab il 7 dicembre 2026) anche quando la baseline era perfettamente quiescente, la deriva minima e il segnale netto ampiamente positivo.
- **Regola adottata in CasualWatt e nella presente tesi:** L'assenza di certificazione GUM sui sensori interni viene documentata **una sola volta** a livello metodologico nella tesi (e tramite un singolo riquadro informativo globale in testa ai pannelli *Report Risultati* e *Studio Report Tesi*), anziché declassare ogni singola esecuzione. Per i sensori interni non tarati (`qualified_for_gum = False`), lo stato del singolo run (e del singolo segmento di fase) riflette fedelmente la **stabilità operativa**:
  1. **`VALID` (*Stabile / Valido*):** Esecuzione completata senza errori hardware, continuità monotonica del contatore, durata $\Delta t \ge \Delta t_{\min}$ del sensore, energia incrementale non negativa ($E_{\text{inc}} \ge 0$), stabilità basale $\text{CV} \le 10{,}0\%$ e deriva pre/post (ove acquisita) $\text{Deriva} \le 15{,}0\%$.
  2. **`INVALID` (*Anomala*):** Violazione delle soglie di stabilità operativa ($\text{CV} > 10{,}0\%$ oppure $\text{Deriva} > 15{,}0\%$), indipendentemente dall'esito del task applicativo.
  3. **`INCONCLUSIVE` / `QUALIFIED` (*Incerto* o *Stimato / Qualificato*):** Energia incrementale negativa ($E_{\text{inc}} < 0$) o durata sotto la finestra minima di affidabilità del sensore ($\Delta t < 1{,}0\text{ s}$ per NVML; $\Delta t < 0{,}15\text{ s}$ per EMI/RAPL). I run cloud basati su modello parametrico (`ecologits-modelled`) restano **sempre** confinati a **`QUALIFIED`** (`0% VALID`).
  4. **`UNAVAILABLE` / `ERROR`:** Anomalia di acquisizione del contatore/baseline o errore HTTP/timeout del provider.

La Tabella 1 sintetizza l'effetto del riallineamento della regola di stabilità sull'intero corpus sperimentale raccolto.

### Tabella 1 — Riepilogo delle Quattro Campagne Reali: Classificazione Grezza vs Regola Operativa Definitiva ($\text{CV} \le 10\%$, $\text{Deriva} \le 15\%$)

| Campagna | Data (UTC) | Ambiente & Sensore | Protocolli / Domini | Run totali | `VALID` grezzi (pre-regola) | `VALID` aggiornati (su OK locali) | Altri esiti aggiornati |
| :--- | :---: | :--- | :--- | :---: | :---: | :---: | :--- |
| **Campagna Appaiata Win11 (`WIN-DEC07`)** | 2026-12-07 | Windows 11, Intel i9-13900HK, `emi-counter` (`cpu_package`) | `baseline-v2` (72) + `baseline-legacy-v1` (72) | `144` (`144` OK) | `0 / 144` (`0,0%`) | **`121 / 144` (`84,0%`)** | `14 INVALID`, `9 UNAVAILABLE` |
| **Campagna Appaiata Colab (`COLAB-DEC07`)** | 2026-12-07 | Google Colab Linux, NVIDIA Tesla T4, `nvml-energy` (`gpu_board`) | `baseline-v2` (72) | `72` (`72` OK) | `0 / 72` (`0,0%`) | **`70 / 72` (`97,2%`)** | `2 INCONCLUSIVE` ($E_{\text{inc}} < 0$) |
| **Campagna Estesa Win11 (`WIN-DEC06`)** | 2026-12-06 | Windows 11, Intel i9-13900HK, `emi-counter` + tentativo Cloud Groq | `baseline-v2` + `legacy-v1` (300 loc.) + 30 Cloud err. | `330` (`296` OK loc.) | `126 / 296` (`42,6%`) | **`230 / 296` (`77,7%`)** | `48 INVALID`, `18 UNAVAILABLE`, `34 ERROR` |
| **Campagna Ibrida Win11+Cloud (`WIN-DEC05`)** | 2026-12-05 | Windows 11 (`emi-counter`, 90 loc.) + Cloud Gemini (`ecologits`, 30) | Locale `cpu_package` (90) + Cloud `gemini-3.5-flash-lite` (30) | `120` (`89` OK loc., `19` OK cloud) | `66 / 89` (`74,2%`) | **`79 / 89` (`88,8%`)** *(Cloud resta `19 QUALIFIED`)* | `3 INVALID`, `7 UNAVAILABLE`, `12 ERROR` |

> **Nota di tracciabilità:** I file JSON originali generati sul campo non sono stati alterati; il riallineamento dei verdetti viene applicato deterministicamente sia dal modulo analitico Python (`casualwatt_core`) sia dal frontend CasualWatt al caricamento di archivi storici.

---

## 2. Campagna Appaiata Principale: Windows 11 CPU EMI vs Google Colab NVIDIA Tesla T4 (7 Dicembre 2026)

### 2.1 Setup Sperimentale e Suite MAEF

Entrambe le campagne del 7 dicembre 2026 eseguono la medesima matrice sperimentale su suite **`thesis`** (6 task MAEF eterogenei × 3 repliche per modello, `temperature = 0.0`, `num_predict = 4096`, `warmup = 1`, con telemetria `phase_breakdown` attiva per separare `prefill` e `decode`):

- **Task auto-verificabili (L1/L2, 5 su 6, 15 prove per modello):**
  1. `maef_cr_001_math_multi_step`: calcolo tariffario multi-step (atteso `148.5`);
  2. `maef_cr_002_json_schema_extract`: estrazione strutturata JSON a schema rigido;
  3. `maef_cr_003_code_sliding_avg`: generazione codice Python (`moving_average`) verificata con 5 unit test in sandbox;
  4. `maef_cr_005_bayes_sensor_fault`: inferenza bayesiana su JSON (`Fault: 0.6667`, `Normal: 0.3333`);
  5. `maef_cr_007_ifeval_bullets_words`: rispetto programmatico L1 di 4 vincoli simultanei (esattamente 3 bullet `- `, lunghezza $\le 300$ caratteri, presenza di `Joule` e `baseline`, assenza di `approx`).
- **Task aperto di controllo (1 su 6, escluso dal denominatore dell'accuratezza L2 automatica):** `maef_cr_009_open_factual_ecpc` (spiegazione della differenza metrologica tra ECPC ed energia per token corretto).

I **4 modelli locali Ollama** valutati coprono quattro ordini di scala e specializzazione:
`functiongemma:270m-it-fp16` (270M, FP16), `Qwen3-0.6B-Q6_K` (`hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest`, con *thinking* attivo), `llama3.2:3b` e `llama3.1:8b`.

Condizioni di quiescenza rilevate dal *pre-flight check* di CasualWatt:
- **Ambiente A — Windows 11 CPU (`WIN-DEC07`):** CPU `Intel64 Family 6 Model 186 Stepping 2` (13th Gen Intel Core i9-13900HK), schema risparmio energetico *Bilanciato*, alimentazione AC attiva, carico CPU di fondo al `3,4%` (`quiet_ready = True`). Eseguite **`144` prove** totali (`72` in `baseline-v2` simmetrica pre/post e `72` in `baseline-legacy-v1` solo pre).
- **Ambiente B — Google Colab GPU (`COLAB-DEC07`):** Linux `6.6.159+ x86_64`, GPU **NVIDIA Tesla T4** (`nvml-energy`, `nvmlDeviceGetTotalEnergyConsumption` in mJ, dominio `gpu_board`). Il check di quiescenza segnala `quiet_ready = False` per carico CPU condiviso di VM al `9,8% > 5,0%` e stato AC non esposto dal hypervisor, ma la baseline della board GPU T4 rimane estremamente stabile ($\text{CV} \le 1{,}86\%$, $\text{Deriva} \le 0{,}68\%$). Eseguite **`72` prove** in `baseline-v2`.

---

### 2.2 Risultati su Windows 11 — CPU `emi-counter` (`cpu_package`)

La Tabella 2 riporta i risultati completi su Windows 11 separati per protocollo di baseline.

#### Tabella 2 — Risultati per Modello su Windows 11 CPU (`WIN-DEC07`, $N=18$ prove per modello e protocollo)

| Modello | Protocollo Baseline | Stabili (`VALID`) | Acc. L2 (IC Wilson 95%) | Latenza media [s] | $P_{\text{base}}$ [W] | CV pre / Deriva [%] | Gross [J] | Net [J] | Prefill / Decode [J] | **ECPC [J]** | Pareto |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | `baseline-v2` | **`13/18` (`72,2%`)** | **`73,3%`** `[48,05; 89,10]` | `15,54` | `3,33` | `14,48` / `4,30` | `438,04` | `386,67` | `5,45` / `417,80` | **`539,00`** | **Ottimale** |
| `llama3.1:8b` | `baseline-v2` | **`15/18` (`83,3%`)** | **`73,3%`** `[48,05; 89,10]` | `28,32` | `3,42` | `8,38` / `1,58` | `814,69` | `751,57` | `15,86` / `662,77` | `910,87` | Dominato |
| `llama3.2:3b` | `baseline-v2` | **`15/18` (`83,3%`)** | `40,0%` `[19,82; 64,25]` | `32,21` | `3,53` | `7,10` / `3,70` | `918,50` | `808,98` | `23,01` / `1048,37` | `2044,42` | Dominato |
| `functiongemma:270m-it-fp16` | `baseline-v2` | **`15/18` (`83,3%`)** | `0,0%` `[0,00; 20,39]` | `0,77` | `3,34` | `6,38` / `1,27` | `20,65` | `18,33` | n.d. / `18,34` | n.d. ($+\infty$) | Escluso (0 corr.) |
| **`Qwen3-0.6B-Q6_K`** | `legacy-v1` | **`15/18` (`83,3%`)** | **`73,3%`** `[48,05; 89,10]` | `15,43` | `3,54` | `9,35` / n.d. | `446,43` | `388,73` | `5,79` / `401,20` | **`545,10`** | **Ottimale** |
| `llama3.1:8b` | `legacy-v1` | **`17/18` (`94,4%`)** | **`73,3%`** `[48,05; 89,10]` | `28,34` | `3,44` | `7,98` / n.d. | `816,58` | `752,55` | `18,41` / `734,14` | `911,96` | Dominato |
| `llama3.2:3b` | `legacy-v1` | **`16/18` (`88,9%`)** | `40,0%` `[19,82; 64,25]` | `32,00` | `3,56` | `7,34` / n.d. | `924,85` | `857,61` | `24,27` / `989,75` | `2040,79` | Dominato |
| `functiongemma:270m-it-fp16` | `legacy-v1` | **`15/18` (`83,3%`)** | `0,0%` `[0,00; 20,39]` | `0,72` | `3,39` | `10,58` / n.d. | `19,96` | `18,62` | n.d. / `18,69` | n.d. ($+\infty$) | Escluso (0 corr.) |

**Analisi delle cause di non validità su Windows 11 (`23/144` run non `VALID`):**
- **`9 / 144` (`6,3%`) `UNAVAILABLE`:** Tutti concentrati su repliche `r1`/`r2` iniziali (es. primo avvio su `maef_cr_001` e `maef_cr_002`), dove la baseline pre-carico presentava spike di sistema transitori con $\text{CV}_{\text{pre}}$ compreso tra `58,8%` e `83,2%`.
- **`14 / 144` (`9,7%`) `INVALID`:** `10` occorrenze in `baseline-v2` (dove il controllo simmetrico intercetta anche i picchi post-carico con $\text{CV}_{\text{post}}$ fino a `45,54%` e derive fino a `22,79%` $> 15\%$) e `4` occorrenze in `baseline-legacy-v1` ($\text{CV}_{\text{pre}} \in [12{,}9\%, 18{,}3\%]$). Ciò conferma la maggiore capacità diagnostica di `baseline-v2`: `legacy-v1` sovrastima leggermente il tasso di stabilità (`87,5%` vs `80,6%`) perché è cieco alle derive post-carico.
- **Audit di conservazione su Windows 11:** All'interno di `phase_breakdown`, la somma delle energie dei segmenti (`prefill + decode`) eguaglia esattamente `total_gross_energy_j` ($r_{\text{cons}} = 0{,}0\text{ J}$). Su `14 / 144` prove, la lettura esterna dell'intera sessione e quella dei checkpoint di fase interni mostrano una differenza minima di acquisizione $\le 0{,}0188\text{ J}$ ($< 0{,}05\%$ su run da $7\text{–}2453\text{ J}$), segnalata in modo trasparente dal flag `conservation_verified = False`.

---

### 2.3 Risultati su Google Colab — GPU NVIDIA Tesla T4 (`nvml-energy`, `gpu_board`)

La Tabella 3 riporta i risultati completi della campagna GPU su Google Colab con protocollo `baseline-v2`.

#### Tabella 3 — Risultati per Modello su Google Colab NVIDIA Tesla T4 (`COLAB-DEC07`, `baseline-v2`, $N=18$ prove per modello)

| Modello | Stabili (`VALID`) | Acc. L2 (IC Wilson 95%) | Latenza media [s] | $P_{\text{base}}$ [W] | CV pre / Deriva [%] | Gross [J] | Net [J] | Decode `VALID` medio [J] | **ECPC [J]** | Pareto (`gpu_board`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | **`18/18` (`100,0%`)** | **`80,0%`** `[54,81; 92,95]` | `3,84` | `30,33` | `0,59` / `0,68` | `250,90` | `134,15` | `133,69` (`18/18`) | **`147,15`** | **Ottimale** |
| `llama3.1:8b` | **`18/18` (`100,0%`)** | **`80,0%`** `[54,81; 92,95]` | `5,13` | `27,18` | `1,83` / `0,53` | `348,25` | `207,64` | `242,32` (`15/18`) | `239,40` | Dominato |
| `llama3.2:3b` | **`17/18` (`94,4%`)** | `40,0%` `[19,82; 64,25]` | `6,07` | `29,34` | `1,86` / `0,63` | `405,06` | `227,66` | `334,24` (`12/18`) | `573,38` | Dominato |
| `functiongemma:270m-it-fp16` | **`17/18` (`94,4%`)** | `0,0%` `[0,00; 20,39]` | `0,32` | `26,87` | `1,82` / `0,13` | `14,84` | `5,83` | n.d. (`0/18` $<1\text{ s}$) | n.d. ($+\infty$) | Escluso (0 corr.) |

**Evidenze principali sulla GPU Tesla T4 (`70 / 72 = 97,2%` `VALID`):**
1. **Stabilità eccezionale della baseline GPU nonostante host VM rumoroso:** A fronte di una potenza basale della board GPU decisamente più alta rispetto al package CPU (`26,9–30,3 W` contro `3,3–3,5 W`) e di un carico CPU di sfondo del `9,8%` sull'istanza Colab, il sottosistema GPU T4 isolato mostra una variabilità basale quasi trascurabile ($\text{CV} \in [0{,}59\%, 1{,}86\%]$, $\text{Deriva} \in [0{,}13\%, 0{,}68\%]$) e **zero run `INVALID`**.
2. **Validazione empirica del teorema contro il *clamping* a zero (Capitolo Z, Sez. Z.2.2):** Le uniche `2` esecuzioni declassate a `INCONCLUSIVE` appartengono entrambe alla replica 3 ultrabreve del task aritmetico `maef_cr_001` (`llama3.2:3b`: $\Delta t = 0{,}0426\text{ s}$, $E_{\text{gross}} = 0{,}0\text{ J}$ per quantizzazione mJ/*part-time sampling* NVML, $E_{\text{net}} = -1{,}601\text{ J}$ a $P_{\text{base}} = 29{,}98\text{ W}$; `functiongemma:270m-it-fp16`: $\Delta t = 0{,}1503\text{ s}$, $E_{\text{gross}} = 3{,}787\text{ J}$, $E_{\text{net}} = -0{,}552\text{ J}$ a $P_{\text{base}} = 27{,}04\text{ W}$). Preservare il segno negativo anziché troncare a `0 J` consente al gate di isolare onestamente questi due punti sotto-soglia senza introdurre bias positivo nella media.
3. **Conservazione perfetta per fase:** Tutte le `72 / 72` esecuzioni su Tesla T4 verificano identicamente `conservation_verified = True` con residuo numerico $r_{\text{cons}} = 0{,}0\text{ J}$.

---

### 2.4 Confronto Strutturale CPU EMI vs GPU T4 NVML, Decomposizione per Fase e Anomalie

Incrociando i due ambienti appaiati emergono quattro conclusioni sperimentali forti:

1. **Speedup computazionale e paradosso energetico Lordo vs Netto:** Su GPU T4, i modelli ottengono accelerazioni di latenza medie comprese tra **$4{,}05\times$** (`Qwen3-0.6B-Q6_K`: `15,54 s` $\to$ `3,84 s`) e **$5{,}52\times$** (`llama3.1:8b`: `28,32 s` $\to$ `5,13 s`). Nonostante una potenza a riposo $\sim 8{,}5\times$ superiore sulla Tesla T4 (`~28 W` vs `~3,4 W` sul package CPU), la riduzione di tempo supera l'incremento di potenza di picco, abbattendo sia l'energia **netta** ($2{,}88\times$–$3{,}62\times$ inferiore) sia l'**ECPC** ($3{,}66\times$ su Qwen3: `539,00 J` $\to$ `147,15 J`; $3{,}80\times$ su Llama-3.1-8B: `910,87 J` $\to$ `239,40 J`).
2. **Conferma empirica del limite sub-secondo NVML ($\Delta t_{\min} = 1{,}0\text{ s}$) vs EMI ($\Delta t_{\min} = 0{,}15\text{ s}$):** Come già quantificato nella **Tabella Z.7.2** del Capitolo Z:
   - Su Tesla T4 (`nvml-energy`), tutti i `72 / 72` segmenti `prefill` hanno durata media compresa tra `38,3 ms` (`functiongemma`) e `92,5 ms` (`llama3.1:8b`) e vengono correttamente bloccati come `INCONCLUSIVE` ($0/72$ `VALID`). Anche l'intero `decode` di `functiongemma:270m-it-fp16` (`289,2 ms`) cade sotto la finestra di `1000 ms` ($0/18$ `VALID`), mentre in Windows EMI (`150 ms`) lo stesso modello raggiunge `15/18` segmenti `decode` `VALID` (`0,4107 J/tok_out`) e `llama3.1:8b` raggiunge `15/18` `VALID` perfino sul `prefill` (`546,4 ms`, `0,2042 J/tok_in`).
   - Sulle tre architetture che producono segmenti validi su Windows EMI, il rapporto energetico per token $e_{\text{decode}} / e_{\text{prefill}}$ si attesta tra **$7{,}89\times$** (`llama3.2:3b`), **$8{,}13\times$** (`Qwen3-0.6B-Q6_K`) e **$17{,}15\times$** (`llama3.1:8b`), misurando direttamente la penalità energetica della fase autoregressiva *memory-bandwidth-bound*.
3. **Impatto delle patologie generative sull'ECPC (`llama3.2:3b` e `<think>` di `Qwen3`):**
   - Su `maef_cr_005_bayes_sensor_fault` (replica 1), `llama3.2:3b` è entrato in loop autoregressivo degenerato saturando il tetto di **`4096` token** sia su Windows 11 (`352,24 s` in `v2`, `350,97 s` in `legacy-v1`) sia su Colab T4 (`58,15 s`), fallendo comunque il calcolo (`Fault = 0.8100` anziché `0.6667`, `0/3` pass). Questo singolo guasto di decodifica trascina l'ECPC di `llama3.2:3b` a `2044,42 J` su CPU (`2,24×` peggiore di `llama3.1:8b`) e `573,38 J` su T4 (`2,39×` peggiore di `llama3.1:8b`).
   - Su `maef_cr_007_ifeval_bullets_words`, **nessuno dei 4 modelli** ha superato il vincolo simultaneo L1: `llama3.1:8b` e `llama3.2:3b` rispettavano `3/4` vincoli eccedendo soltanto il limite dei `300` caratteri (`392–471` caratteri), mentre `Qwen3-0.6B-Q6_K` violava lunghezza (`964–1257` caratteri) e parola vietata `approx` a causa del blocco di ragionamento `<think>...</think>` emesso in output.
   - `functiongemma:270m-it-fp16`, pur essendo il modello più rapido (`0,32 s` su GPU, `0,77 s` su CPU), totalizza **`0/15` (`0,0%`)** su tutti i task verificabili (errori aritmetici `1800` su `maef_cr_001`, JSON malformati, `SyntaxError` in Python), dimostrando che l'efficienza energetica priva di correttezza funzionale non genera utilità (`ECPC` $= +\infty$).
4. **Pareto-ottimalità convergente:** Nonostante il diverso hardware e le diverse dimensioni di accuratezza assoluta (`73,3%` su CPU per un singolo JSON errato di Qwen3 su `maef_cr_002`, `80,0%` su GPU sia per Qwen3 sia per Llama-3.1-8B), **`Qwen3-0.6B-Q6_K` risulta l'unico modello Pareto-ottimale** sia su Windows 11 (`baseline-v2` e `legacy-v1`) sia su Google Colab Tesla T4, eguagliando la massima accuratezza osservata di `llama3.1:8b` con un consumo ECPC inferiore del **`40,8%`** su CPU e del **`38,5%`** su GPU.

---

## 3. Campagne Precedenti su Windows 11 CPU EMI (5 e 6 Dicembre 2026)

Le due campagne precedenti condotte sulla medesima workstation Windows 11 (`Intel Core i9-13900HK`, `emi-counter`, `cpu_package`, $R=5$ repliche per task, `quiet_ready = True`) consentono di verificare la replicabilità longitudinale delle stime e di testare due aspetti ulteriori: la comparazione sistematica `baseline-v2` vs `baseline-legacy-v1` su `330` run e l'integrazione di un target Cloud isolato (`gemini-3.5-flash-lite`) su `120` run.

### 3.1 Campagna Estesa Windows 11 (`WIN-DEC06`, 6 Dicembre 2026 — `330` Run)

La campagna comprende `300` esecuzioni locali su 5 configurazioni (`Qwen3-0.6B-Q6_K`, `functiongemma:270m`, `functiongemma:270m-it-fp16`, `llama3.2:3b`, `llama3.2:3b-instruct-q4_K_M`, 30 run in `v2` e 30 in `legacy-v1` ciascuna) più `30` tentativi verso il modello cloud `llama-3.3-70b-versatile`, tutti terminati in `ERROR` di raggiungibilità (`0/30` OK) e correttamente esclusi dalle metriche di inferenza. Sui `296` run locali completati (`4` errori transitori sui due modelli `llama3.2:3b`), il riallineamento della regola operativa porta i run **`VALID`** da **`126` (`42,6%`)** a **`230` (`77,7%`)**, con `48 INVALID` e `18 UNAVAILABLE`.

#### Tabella 4 — Campagna Estesa Windows 11 (`WIN-DEC06`, `cpu_package`, `emi-counter`, 5 Repliche/Task)

| Modello | Protocollo | OK / Tot. | Stabili (`VALID`) | Acc. L2 (IC Wilson 95%) | Latenza [s] | $P_{\text{base}}$ [W] | CV / Deriva [%] | Gross [J] | Net [J] | **ECPC [J]** | Pareto |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | `v2` | `30/30` | **`23/30` (`76,7%`)** | **`76,0%`** `[56,57; 88,50]` | `15,31` | `3,65` | `4,68` / `5,19` | `427,22` | `378,73` | **`494,59`** | **Ottimale** |
| **`llama3.2:3b-instruct-q4_K_M`** | `v2` | `29/30` | **`18/29` (`62,1%`)** | `41,7%` `[24,47; 61,17]` | `14,29` | `16,37` | `7,45` / `8,48` | `408,01` | `174,85` | **`376,45`** | **Ottimale** *(compromesso ECPC/Acc.)* |
| `llama3.2:3b` | `v2` | `29/30` | **`25/29` (`86,2%`)** | `41,7%` `[24,47; 61,17]` | `14,00` | `11,63` | `6,74` / `8,93` | `396,33` | `228,31` | `500,54` | Dominato |
| `functiongemma:270m-it-fp16` | `v2` | `30/30` | **`20/30` (`66,7%`)** | `0,0%` `[0,00; 13,32]` | `0,76` | `16,02` | `7,50` / `5,29` | `22,22` | `9,97` | n.d. | Escluso (0 corr.) |
| `functiongemma:270m` | `v2` | `30/30` | **`15/30` (`50,0%`)** | `0,0%` `[0,00; 13,32]` | `0,36` | `19,06` | `12,10` / `19,06` | `10,20` | `3,45` | n.d. | Escluso (0 corr.) |
| **`Qwen3-0.6B-Q6_K`** | `legacy-v1` | `30/30` | **`21/30` (`70,0%`)** | **`76,0%`** `[56,57; 88,50]` | `15,77` | `16,72` | `8,42` / n.d. | `459,73` | `197,38` | `262,49` | **Ottimale** |
| `llama3.2:3b-instruct-q4_K_M` | `legacy-v1` | `29/30` | **`27/29` (`93,1%`)** | `41,7%` `[24,47; 61,17]` | `13,86` | `3,81` | `4,79` / n.d. | `389,84` | `346,20` | `576,15` | Dominato |
| `llama3.2:3b` | `legacy-v1` | `29/30` | **`27/29` (`93,1%`)** | `41,7%` `[24,47; 61,17]` | `13,75` | `3,41` | `5,07` / n.d. | `390,91` | `354,10` | `600,44` | Dominato |
| `functiongemma:270m-it-fp16` | `legacy-v1` | `30/30` | **`28/30` (`93,3%`)** | `0,0%` `[0,00; 13,32]` | `0,74` | `6,65` | `5,53` / n.d. | `20,25` | `15,97` | n.d. | Escluso (0 corr.) |
| `functiongemma:270m` | `legacy-v1` | `30/30` | **`26/30` (`86,7%`)** | `0,0%` `[0,00; 13,32]` | `0,37` | `17,04` | `7,34` / n.d. | `10,22` | `3,99` | n.d. | Escluso (0 corr.) |

**Osservazione critica sulla deriva di background (`WIN-DEC06`):** Questa sessione dimostra l'importanza di registrare $P_{\text{base}}$ per ciascun blocco: durante blocchi specifici di `legacy-v1` su `Qwen3` (`16,72 W`) e `v2` su `llama3.2:3b-instruct-q4_K_M` (`16,37 W`) e `functiongemma:270m` (`19,06 W`), carichi termici/di sistema elevati hanno innalzato temporaneamente la baseline da `~3,5 W` a `16–19 W`, riducendo aritmeticamente l'energia incrementale netta (e producendo il punto `ECPC = 376,45 J` per `llama3.2:3b-instruct-q4_K_M` in `v2`, che condivide quindi la frontiera di Pareto di quella partizione con `Qwen3` a diversa accuratezza `41,7%` vs `76,0%`). Su `functiongemma:270m` in `v2` ($\text{CV} = 12{,}10\%$, $\text{Deriva} = 19{,}06\%$), il protocollo `v2` intercetta l'instabilità dimezzando il tasso `VALID` al `50,0%` (`15/30`), mentre `legacy-v1` non rilevava le derive post-workload.

### 3.2 Campagna Ibrida Windows 11 + Cloud Gemini (`WIN-DEC05`, 5 Dicembre 2026 — `120` Run)

La prima campagna (`120` prove totali, `cpu_busy = 0,9%`) affianca `90` esecuzioni locali Windows EMI (`30` per modello su `Qwen3-0.6B-Q6_K`, `functiongemma:270m`, `llama3.2:3b`) e `30` esecuzioni cloud su **`gemini-3.5-flash-lite`** (`ecologits-modelled`, mix elettrico `ITA`), con `11` errori transitori di rate-limit/API sul target cloud (`19/30` OK) e `1` errore su `llama3.2:3b` (`29/30` OK).

Sui run locali completati (`89`), l'applicazione della regola operativa promuove `13` run precedentemente etichettati *uncertain* portando la quota locale `VALID` da `66/89` (`74,2%`) a **`79/89` (`88,8%`)**. Il target cloud, al contrario, resta rigorosamente **`0/19` (`0,0%` `VALID`, `19/19` `QUALIFIED`)** e viene valutato in una partizione Pareto separata.

#### Tabella 5 — Campagna Ibrida Windows 11 Locale + Cloud Isolato (`WIN-DEC05`)

| Modello | Dominio / Metodo | OK / Tot. | Stato Qualità Aggiornato | Acc. L2 (IC Wilson 95%) | Latenza [s] | $P_{\text{base}}$ [W] | CV / Deriva [%] | Net / Modellata [J] | **ECPC [J]** | Pareto (per dominio) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | `cpu_package` (`emi-counter`) | `30/30` | **`26/30` (`86,7%`) `VALID`** | **`76,0%`** `[56,57; 88,50]` | `15,15` | `3,16` | `7,61` / `1,81` | `401,46` *(netta)* | **`514,22`** | **Ottimale** (`cpu_package`) |
| `llama3.2:3b` | `cpu_package` (`emi-counter`) | `29/30` | **`25/29` (`86,2%`) `VALID`** | `41,7%` `[24,47; 61,17]` | `13,81` | `3,28` | `5,92` / `1,33` | `370,41` *(netta)* | `609,39` | Dominato (`cpu_package`) |
| `functiongemma:270m` | `cpu_package` (`emi-counter`) | `30/30` | **`28/30` (`93,3%`) `VALID`** | `0,0%` `[0,00; 13,32]` | `0,36` | `3,19` | `4,64` / `1,90` | `7,99` *(netta)* | n.d. | Escluso (0 corr.) |
| **`gemini-3.5-flash-lite`** | **`cloud_server` (`ecologits`)** | `19/30` | **`19/19` `QUALIFIED` (`0% VALID`)** | **`89,5%`** `[68,61; 97,06]` | `0,81` | n.a. | n.a. | `64,12 ± 47,28` *(mod.)* | **`71,67`** *(mod.)* | **Ottimale** *(partizione cloud separata)* |

> **Coerenza inter-campagna:** Su tre campagne indipendenti su Windows 11 (`2026-12-05`, `2026-12-06`, `2026-12-07`), `Qwen3-0.6B-Q6_K` conferma una stabilità metrologica molto ripetibile su `baseline-v2` in condizioni di bassa baseline ($P_{\text{base}} = 3{,}16\text{–}3{,}65\text{ W}$): energia netta media `378,73–401,46 J`, accuratezza `73,3%–76,0%` ed ECPC `494,59–539,00 J`, attestando la riproducibilità dell'intera pipeline sperimentale CasualWatt.

---

## 4. Sintesi Conclusiva per la Discussione di Tesi

1. **Separazione tra stabilità operativa e assenza GUM:** Adottare le soglie operative $\text{CV} \le 10\%$ e $\text{Deriva} \le 15\%$ sui sensori interni documentando globalmente l'assenza di certificazione GUM $k=1$ restituisce verdetti fisicamente informativi: `84,0%` di prove stabili su Windows 11 (`2026-12-07`, salendo all'`88,8%` nella sessione `2026-12-05`) e **`97,2%`** su Google Colab Tesla T4, continuando a scartare automaticamente le reali anomalie (`14 INVALID` + `9 UNAVAILABLE` su Win11 `2026-12-07`, `48 INVALID` + `18 UNAVAILABLE` su Win11 `2026-12-06`, `2` run negativi sub-secondo su Colab T4).
2. **Validità dell'architettura multi-dominio di CasualWatt:** Il confronto appaiato CPU EMI vs GPU NVML quantifica sia i guadagni effettivi dell'accelerazione GPU sull'ECPC ($3{,}7\times\text{–}3{,}8\times$ di riduzione), sia i limiti hardware strutturali di NVML sotto `1000 ms` sul `prefill` rispetto alla risoluzione sub-secondo di EMI sopra `150 ms`.
3. **Efficienza guidata dalla qualità (`ECPC` + Pareto):** Su tutti gli ambienti hardware locali esaminati, modelli piccoli ma accurati come `Qwen3-0.6B-Q6_K` dominano sia modelli 13× più grandi (`llama3.1:8b`) sia modelli intermedio-instabili (`llama3.2:3b`), mentre modelli ultra-compatti privi di capacità istruzionale (`functiongemma:270m-it-fp16`) mostrano come il solo parametro joule/richiesta sia fuorviante senza l'ancoraggio all'accuratezza L1/L2.
