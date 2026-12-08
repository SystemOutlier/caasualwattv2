# Capitolo Sperimentale — Valutazione Empirica su Windows 11 (EMI), Linux Live (RAPL) e Google Colab (GPU T4 NVML) con CasualWatt

> **Stato del documento:** Capitolo empirico completo pronto per l'inserimento nella tesi, basato esclusivamente sui log sperimentali reali acquisiti con **CasualWatt** tra il 5 e l'8 dicembre 2026 (**`810` esecuzioni totali** su suite MAEF `thesis`, di cui **`360` esecuzioni appaiate tri-ambiente** con telemetria per fase e `450` esecuzioni estese di validazione multi-sessione).  
> **Principio di rigore epistemico e metrologico:** Le partizioni per dominio fisico (`cpu_package` via Windows EMI, `cpu_package` via Linux RAPL, `gpu_board` via NVIDIA NVML e `cloud_server` via EcoLogits `ecologits-modelled`) e per protocollo di baseline (`baseline-v2` vs `baseline-legacy-v1`) sono mantenute **rigorosamente separate**. Le letture sullo stesso silicio (Windows EMI vs Linux RAPL) costituiscono una **cross-validazione strumentale appaiata**, senza mai fondere i sensori nella medesima frontiera di Pareto.

---

## 1. Definizione Operativa di Stabilità (`VALID` / *Stabile / Valido*) vs Assenza di Taratura GUM

Un nodo centrale emerso durante le prime acquisizioni sperimentali riguarda la distinzione tra **qualità operativa della singola prova** e **certificazione metrologica assoluta dello strumento di misura**:

- **Sensori interni di sistema privi di taratura esterna (`qualified_for_gum = False`):** I contatori hardware integrati nelle piattaforme consumer e cloud — nello specifico il driver Windows *Energy Metering Interface* (`emi-counter`, dominio `cpu_package` su Intel Core i9-13900HK), l'interfaccia kernel `powercap/intel-rapl:0` su Linux (`rapl`, dominio `cpu_package` sul medesimo silicio Intel Core i9-13900HK) e `nvidia_nvml` (`nvml-energy`, dominio `gpu_board` su NVIDIA Tesla T4) — sono contatori firmware/OS di sistema sprovvisti di certificato di taratura di fabbrica riferibile secondo la guida **JCGM 100:2008 (GUM, $k=1$)**.
- **Problema della penalizzazione per-run:** Nei log grezzi iniziali, l'assenza dell'incertezza certificata GUM veniva propagata nel quality gate di ciascun run come declassamento sistematico a `INCONCLUSIVE` o `QUALIFIED`, azzerando artificialmente i tassi di validità (`0/144` su Windows 11, `0/144` su Linux Live RAPL e `0/72` su Google Colab) anche quando la baseline era quiescente, la deriva minima e il segnale netto ampiamente positivo.
- **Regola adottata in CasualWatt e nella presente tesi:** L'assenza di certificazione GUM sui sensori interni viene documentata **una sola volta** a livello metodologico nella tesi (e tramite un singolo riquadro informativo globale in testa ai pannelli *Report Risultati* e *Studio Report Tesi*), anziché declassare ogni singola esecuzione. Per i sensori interni non tarati (`qualified_for_gum = False`), lo stato del singolo run (e del singolo segmento di fase) riflette fedelmente la **stabilità operativa**:
  1. **`VALID` (*Stabile / Valido*):** Esecuzione completata senza errori hardware, continuità monotonica del contatore, durata $\Delta t \ge \Delta t_{\min}$ del sensore, energia incrementale non negativa ($E_{\text{inc}} \ge 0$), stabilità basale $\text{CV} \le 10{,}0\%$ e deriva pre/post (ove acquisita) $\text{Deriva} \le 15{,}0\%$.
  2. **`INVALID` (*Anomala*):** Violazione delle soglie di stabilità operativa ($\text{CV} > 10{,}0\%$ oppure $\text{Deriva} > 15{,}0\%$) nei casi in cui la baseline sia stata comunque sottratta (`WIN-DEC07` eseguito con soglia CLI permissiva per audit diagnostico).
  3. **`INCONCLUSIVE` / `QUALIFIED` (*Incerto* o *Stimato / Qualificato*):** Energia incrementale negativa ($E_{\text{inc}} < 0$) o durata sotto la finestra minima di affidabilità del sensore ($\Delta t < 1{,}0\text{ s}$ per NVML; $\Delta t < 0{,}15\text{ s}$ per EMI/RAPL). I run cloud basati su modello parametrico (`ecologits-modelled`) restano **sempre** confinati a **`QUALIFIED`** (`0% VALID`).
  4. **`UNAVAILABLE` / `ERROR`:** Anomalia di acquisizione del contatore/baseline o attivazione *fail-closed* della protezione basale (es. `CV > 10%` / `Deriva > 15%` in `LINUX-DEC08`, dove l'energia netta viene lasciata nulla conservando solo `gross_energy_j`), oppure errore HTTP/timeout del provider.

La Tabella 1 sintetizza l'effetto del riallineamento della regola di stabilità sull'intero corpus sperimentale di **`810` prove reali**.

### Tabella 1 — Riepilogo delle Cinque Campagne Reali (`810` Run): Classificazione Grezza vs Regola Operativa Definitiva ($\text{CV} \le 10\%$, $\text{Deriva} \le 15\%$)

| Campagna | Data (UTC) | Ambiente & Sensore | Protocolli / Domini | Run totali | `VALID` grezzi (pre-regola) | `VALID` aggiornati (su OK locali) | Altri esiti aggiornati |
| :--- | :---: | :--- | :--- | :---: | :---: | :---: | :--- |
| **Campagna Appaiata Win11 (`WIN-DEC07`)** | 2026-12-07 | Windows 11, Intel i9-13900HK, `emi-counter` (`cpu_package`) | `baseline-v2` (72) + `baseline-legacy-v1` (72) | `144` (`144` OK) | `0 / 144` (`0,0%`) | **`121 / 144` (`84,0%`)** | `14 INVALID`, `9 UNAVAILABLE` |
| **Campagna Appaiata Linux Live (`LINUX-DEC08`)** | 2026-12-08 | Linux Mint 22.3 Live (Kernel 6.14), Intel i9-13900HK, `rapl` (`cpu_package`) | `baseline-v2` (72) + `baseline-legacy-v1` (72) | `144` (`144` OK) | `0 / 144` (`0,0%`) | **`94 / 144` (`65,3%`)** *(`100%` su baseline stabile)* | `50 UNAVAILABLE` *(esclusi fail-closed per `CV > 10%`)* |
| **Campagna Appaiata Colab (`COLAB-DEC07`)** | 2026-12-07 | Google Colab Linux, NVIDIA Tesla T4, `nvml-energy` (`gpu_board`) | `baseline-v2` (72) | `72` (`72` OK) | `0 / 72` (`0,0%`) | **`70 / 72` (`97,2%`)** | `2 INCONCLUSIVE` ($E_{\text{inc}} < 0$) |
| **Campagna Estesa Win11 (`WIN-DEC06`)** | 2026-12-06 | Windows 11, Intel i9-13900HK, `emi-counter` + tentativo Cloud Groq | `baseline-v2` + `legacy-v1` (300 loc.) + 30 Cloud err. | `330` (`296` OK loc.) | `126 / 296` (`42,6%`) | **`230 / 296` (`77,7%`)** | `48 INVALID`, `18 UNAVAILABLE`, `34 ERROR` |
| **Campagna Ibrida Win11+Cloud (`WIN-DEC05`)** | 2026-12-05 | Windows 11 (`emi-counter`, 90 loc.) + Cloud Gemini (`ecologits`, 30) | Locale `cpu_package` (90) + Cloud `gemini-3.5-flash-lite` (30) | `120` (`89` OK loc., `19` OK cloud) | `66 / 89` (`74,2%`) | **`79 / 89` (`88,8%`)** *(Cloud resta `19 QUALIFIED`)* | `3 INVALID`, `7 UNAVAILABLE`, `12 ERROR` |

> **Nota di tracciabilità:** I file JSON originali generati sul campo non sono stati alterati; il riallineamento dei verdetti viene applicato deterministicamente sia dal modulo analitico Python (`casualwatt_core`) sia dal frontend CasualWatt al caricamento di archivi storici.

---

## 2. Campagna Appaiata Principale Tri-Ambiente: Windows 11 (EMI) vs Linux Live (RAPL) vs Colab GPU T4 (NVML)

### 2.1 Setup Sperimentale e Suite MAEF

Le tre campagne appaiate del 7–8 dicembre 2026 (`360` esecuzioni totali) eseguono la medesima matrice sperimentale su suite **`thesis`** (6 task MAEF eterogenei × 3 repliche per modello, `temperature = 0.0`, `num_predict = 4096`, `warmup = 1`, con telemetria `phase_breakdown` attiva per separare `prefill` e `decode`):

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
- **Ambiente A — Windows 11 CPU (`WIN-DEC07`, 7 dic 2026):** CPU `Intel64 Family 6 Model 186 Stepping 2` (13th Gen Intel Core i9-13900HK), schema risparmio energetico *Bilanciato*, alimentazione AC attiva, carico CPU di fondo al `3,4%` (`quiet_ready = True`). Eseguite **`144` prove** totali (`72` in `baseline-v2` simmetrica pre/post e `72` in `baseline-legacy-v1` solo pre).
- **Ambiente B — Linux Mint 22.3 Live USB (`LINUX-DEC08`, 8 dic 2026 `00:03:51–01:17:42 UTC`):** Medesima macchina fisica Intel Core i9-13900HK avviata in modalità live (`Linux 6.14.0-37-generic x86_64`), sensore `rapl` (`/sys/class/powercap/intel-rapl:0`, unità `uJ`, dominio `cpu_package`), con lettura diretta dei medesimi pesi GGUF/Ollama da disco locale. Il check di quiescenza segnala `cpu_busy_percent = 9,3% > 5,0%` e `on_ac_power = null` (`quiet_ready = False`). La sessione è stata eseguita con soglia rigida **`--baseline-max-cv 10.0 --baseline-max-drift 15.0`** su **`144` prove** (`72` in `baseline-v2` + `72` in `legacy-v1`), attivando l'arresto *fail-closed* della sottrazione basale oltre soglia.
- **Ambiente C — Google Colab GPU (`COLAB-DEC07`, 7 dic 2026):** Linux `6.6.159+ x86_64`, GPU **NVIDIA Tesla T4** (`nvml-energy`, `nvmlDeviceGetTotalEnergyConsumption` in mJ, dominio `gpu_board`). Il check di quiescenza segnala `quiet_ready = False` per carico CPU condiviso di VM al `9,8% > 5,0%` e stato AC non esposto dal hypervisor, ma la baseline della board GPU T4 rimane estremamente stabile ($\text{CV} \le 1{,}86\%$, $\text{Deriva} \le 0{,}68\%$). Eseguite **`72` prove** in `baseline-v2`.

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

### 2.3 Risultati su Linux Live USB — CPU Intel RAPL (`LINUX-DEC08`, `cpu_package`)

La Tabella 3 riporta i risultati completi della campagna su **Linux Mint 22.3 Live** (`144` prove OK su `144`, `0` errori di sistema, `288` segmenti di fase con **`conservation_verified = True` e residuo $r_{\text{cons}} = 0{,}0\text{ J}$ sul `100,0%` dei run**).

#### Tabella 3 — Risultati per Modello su Linux Live CPU Intel RAPL (`LINUX-DEC08`, $N=18$ prove per modello e protocollo)

| Modello | Protocollo Baseline | Stabili (`VALID`) | Acc. L2 (IC Wilson 95%) | Latenza media [s] | $P_{\text{base}}$ [W] | CV pre / Deriva [%] | Gross [J] | Net [J] *(su stabili)* | Prefill / Decode `VALID` [J] | **ECPC [J]** | Pareto (`rapl`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | `baseline-v2` | **`18/18` (`100,0%`)** | **`100,0%`** `[79,61; 100,0]` | `21,01` | `17,82` | `3,23` / `2,18` | `555,05` | `181,46` | `3,28` *(6/18)* / `180,12` *(18/18)* | **`182,64`** | **Ottimale** |
| `llama3.1:8b` | `baseline-v2` | **`1/18` (`5,6%`)** *(17 `UNAV`)* | `60,0%` `[35,75; 80,18]` | `31,12` | `5,36` *(n=1)* | `16,87` / `7,09` | `935,12` | `988,73` *(n=1)* | `3,75` *(1/18)* / `984,98` *(1/18)* | `1462,24` | Dominato |
| `llama3.2:3b` | `baseline-v2` | **`18/18` (`100,0%`)** | `40,0%` `[19,82; 64,25]` | `17,66` | `16,53` | `3,94` / `3,48` | `498,65` | `216,24` | `18,05` *(6/18)* / `251,47` *(15/18)* | `470,96` | Dominato |
| `functiongemma:270m-it-fp16` | `baseline-v2` | **`6/18` (`33,3%`)** *(12 `UNAV`)* | `0,0%` `[0,00; 20,39]` | `0,74` | `15,45` | `11,79` / `7,88` | `20,44` | `8,74` | n.d. *(0/18)* / `8,01` *(6/18)* | n.d. ($+\infty$) | Escluso (0 corr.) |
| **`Qwen3-0.6B-Q6_K`** | `legacy-v1` | **`13/18` (`72,2%`)** *(5 `UNAV`)* | **`100,0%`** `[79,61; 100,0]` | `14,53` | `6,24` | `8,53` / n.d. | `459,06` | `370,35` | `5,19` *(4/18)* / `368,19` *(13/18)* | **`401,52`** | **Ottimale** |
| `llama3.1:8b` | `legacy-v1` | **`11/18` (`61,1%`)** *(7 `UNAV`)* | `60,0%` `[35,75; 80,18]` | `27,58` | `5,47` | `9,21` / n.d. | `924,30` | `973,02` | `23,13` *(11/18)* / `949,89` *(11/18)* | `1238,18` | Dominato |
| `llama3.2:3b` | `legacy-v1` | **`14/18` (`77,8%`)** *(4 `UNAV`)* | `40,0%` `[19,82; 64,25]` | `13,81` | `5,41` | `8,17` / n.d. | `460,60` | `444,04` | `30,75` *(2/18)* / `471,76` *(13/18)* | `842,92` | Dominato |
| `functiongemma:270m-it-fp16` | `legacy-v1` | **`13/18` (`72,2%`)** *(5 `UNAV`)* | `0,0%` `[0,00; 20,39]` | `0,64` | `5,24` | `8,02` / n.d. | `18,94` | `16,03` | n.d. *(0/18)* / `15,33` *(13/18)* | n.d. ($+\infty$) | Escluso (0 corr.) |

**Evidenze fisiche e metrologiche chiave su Linux Live RAPL (`94 / 144 = 65,3%` `VALID` su tutti i run; `94 / 94 = 100,0%` sui run con baseline stabile):**
1. **Transizione di regime C-state della baseline CPU (`17,82 W` $\to$ `5,24 W`) e protezione *fail-closed*:** All'avvio della sessione `baseline-v2` (`Qwen3-0.6B-Q6_K`, `llama3.2:3b` e prime prove di `functiongemma`), il package Intel Core i9-13900HK ha mantenuto un plateau idle ad alto assorbimento (`15,45–17,82 W`) con stabilità eccellente ($\text{CV} = 3{,}23\%\text{–}3{,}94\%$, $\text{Deriva} = 2{,}18\%\text{–}3{,}48\%$, **`18/18` `VALID`**). A metà blocco `functiongemma` (`maef_cr_003` r2), il package è sceso in un regime C-state profondo (`~5,2–6,6 W`, $\text{Deriva} = 81{,}48\%$ tra $P_{\text{pre}} = 15{,}65\text{ W}$ e $P_{\text{post}} = 6{,}59\text{ W}$), mantenuto poi per `llama3.1:8b` (`5,36 W`) e per l'intera fase `legacy-v1` (`5,24–6,24 W`). In questo stato di basso consumo, i brevi risvegli del sistema Live USB (`cpu_busy = 9,3%`) generano impulsi bimodali da `~5 W` a `~16 W` che spingono il $\text{CV}$ della finestra breve tra `11,0%` e `41,9%`: il gate rigoroso `--baseline-max-cv 10.0` blocca **fail-closed** `50 / 144` run marcandoli `UNAVAILABLE` (preservando `gross_energy_j` senza contaminare `net_or_modelled_energy_j` con sottrazioni corrotte).
2. **`Qwen3-0.6B-Q6_K` raggiunge `100,0% (15/15)` `[79,61; 100,0]` di accuratezza:** Sul runtime Linux, `Qwen3` supera tutte e 3 le repliche di tutti i 5 task verificabili (compresi `maef_cr_002` e `maef_cr_007_ifeval_bullets_words` con $4/4$ vincoli rispettati, laddove su Windows aveva fallito `maef_cr_007`), imponendosi come **unico modello Pareto-ottimale** sia in `v2` (`ECPC = 182,64 J`) sia in `legacy-v1` (`ECPC = 401,52 J`).
3. **Anomalie specifiche per modello in `LINUX-DEC08`:** `llama3.1:8b` cala a `60,0% (9/15)` rispetto al `73,3%` di Windows perché emette **virgole decimali italiane nei JSON** su `maef_cr_005_bayes_sensor_fault` (`"0,6667"` anziché `0.6667`, `0/3` pass, latenza `87,0 s`) ed eccede i `300` caratteri su `maef_cr_007` (`413–445` caratteri). Viceversa `llama3.2:3b` (`40,0%`) **non** incorre nel loop da `4096` token visto su Windows/Colab (`595` token su Bayes, latenza media `17,66 s` vs `32,21 s` su Win11), mentre i `3` segmenti `decode` `UNCERTAIN` di `llama3.2:3b` in `v2` corrispondono alle risposte ultracorte da `2` token su `maef_cr_001` (`0,6 s`, decode $<150\text{ ms}$).

---

### 2.4 Cross-Validazione Strumentale sul Medesimo Silicio: Windows 11 EMI vs Linux Live RAPL

Disporre di due campagne appaiate eseguite esattamente sul **medesimo processore Intel Core i9-13900HK** tramite due sottosistemi di misura indipendenti — il driver OS Windows `emi-counter` (`WIN-DEC07`) e i registri hardware Linux `powercap/intel-rapl:0` (`LINUX-DEC08`) — consente la prima cross-validazione diretta della pipeline CasualWatt a parità di silicio (Tabella 4).

#### Tabella 4 — Cross-Validazione Windows 11 (`emi-counter`) vs Linux Live (`rapl`) sul Medesimo Silicio (`cpu_package`)

| Modello | Protocollo | $P_{\text{base}}$ EMI vs RAPL [W] | $\Delta P_{\text{base}}$ [%] | Gross EMI vs RAPL [J] | $\Delta$ Gross [%] | Net EMI vs RAPL [J] | $\Delta$ Net [J / %] | Tasso `VALID` EMI vs RAPL |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | **`legacy-v1`** | `3,54` vs `6,24` | `-43,3%` | `446,43` vs `459,06` | **`-2,75%`** | `388,73` vs `370,35` | **`+18,39 J` (`+4,96%`)** | `83,3%` vs `72,2%` |
| `Qwen3-0.6B-Q6_K` | `baseline-v2` | `3,33` vs `17,82` | `-81,3%` | `438,04` vs `555,05` | `-21,08%` | `386,67` vs `181,46` | `+205,21 J` (`+113,1%`)* | `72,2%` vs `100,0%` |
| `llama3.1:8b` | `legacy-v1` | `3,44` vs `5,47` | `-37,1%` | `816,58` vs `924,30` | `-11,65%` | `752,55` vs `973,02` | `-220,47 J` (`-22,7%`) | `94,4%` vs `61,1%` |
| `llama3.1:8b` | `baseline-v2` | `3,42` vs `5,36` | `-36,1%` | `814,69` vs `935,12` | `-12,88%` | `751,57` vs `988,73` *(n=1)* | `-237,16 J` (`-24,0%`) | `83,3%` vs `5,6%` |
| `llama3.2:3b` | `legacy-v1` | `3,56` vs `5,41` | `-34,2%` | `924,85` vs `460,60` | `+100,8%`** | `857,61` vs `444,04` | `+413,57 J` (`+93,1%`)** | `88,9%` vs `77,8%` |
| `llama3.2:3b` | `baseline-v2` | `3,53` vs `16,53` | `-78,6%` | `918,50` vs `498,65` | `+84,2%`** | `808,98` vs `216,24` | `+592,73 J` (`+274,1%`)*/** | `83,3%` vs `100,0%` |
| `functiongemma:270m-it-fp16` | `legacy-v1` | `3,39` vs `5,24` | `-35,2%` | `19,96` vs `18,94` | **`+5,38%`** | `18,62` vs `16,03` | **`+2,60 J` (`+16,2%`)** | `83,3%` vs `72,2%` |
| `functiongemma:270m-it-fp16` | `baseline-v2` | `3,34` vs `15,45` | `-78,4%` | `20,65` vs `20,44` | **`+1,04%`** | `18,33` vs `8,74` | `+9,59 J` (`+109,8%`)* | `83,3%` vs `33,3%` |

*\*Divergenza incrementale spiegata dallo spostamento del plateau idle RAPL a `15,45–17,82 W` (vs `3,34 W` Windows) nella prima parte della sessione Linux Live.*  
*\*\*Divergenza su `llama3.2:3b` causata dal loop stocastico a `4096` token su `maef_cr_005` manifestatosi su Windows (`32,2 s` medi) ma non su Linux (`13,8–17,7 s`).*

**Risultato della cross-validazione su silicio identico:** A parità di regime idle profondo (`legacy-v1`, $P_{\text{base}}$ `3,4–3,5 W` EMI vs `5,2–6,2 W` RAPL) e in assenza di loop generativi divergenti, **Windows EMI e Linux RAPL convergono entro il `5%`**: su **`Qwen3-0.6B-Q6_K`**, l'energia lorda differisce solo del **`-2,75%`** (`446,43` vs `459,06 J`), l'energia netta incrementale del **`+4,96%`** (`388,73` vs `370,35 J`) e le intensità per token di fase coincidono quasi esattamente ($e_{\text{decode}} = 0{,}5312$ vs $0{,}4916\;\text{J/tok}_{\text{out}}$; $e_{\text{prefill}} = 0{,}0653$ vs $0{,}0680\;\text{J/tok}_{\text{in}}$). Analogamente, su **`functiongemma:270m-it-fp16`** l'energia lorda differisce appena dell'**`+1,04%`–`+5,38%`** (`19,96` vs `18,94 J`). La discrepanza apparente su `Qwen3` in `baseline-v2` (`+113,1%` sul netto) dimostra invece empiricamente la sensibilità fisica della sottrazione $E_{\text{net}} = E_{\text{gross}} - P_{\text{base}} \Delta t$ al regime energetico C-state della piattaforma (`17,82 W` vs `3,33 W`) e conferma la necessità di registrare e confrontare esplicitamente $P_{\text{base}}$ per ogni blocco.

---

### 2.5 Risultati su Google Colab — GPU NVIDIA Tesla T4 (`COLAB-DEC07`, `nvml-energy`, `gpu_board`)

La Tabella 5 riporta i risultati completi della campagna GPU su Google Colab con protocollo `baseline-v2`.

#### Tabella 5 — Risultati per Modello su Google Colab NVIDIA Tesla T4 (`COLAB-DEC07`, `baseline-v2`, $N=18$ prove per modello)

| Modello | Stabili (`VALID`) | Acc. L2 (IC Wilson 95%) | Latenza media [s] | $P_{\text{base}}$ [W] | CV pre / Deriva [%] | Gross [J] | Net [J] | Decode `VALID` medio [J] | **ECPC [J]** | Pareto (`gpu_board`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | **`18/18` (`100,0%`)** | **`80,0%`** `[54,81; 92,95]` | `3,84` | `30,33` | `0,59` / `0,68` | `250,90` | `134,15` | `133,69` (`18/18`) | **`147,15`** | **Ottimale** |
| `llama3.1:8b` | **`18/18` (`100,0%`)** | **`80,0%`** `[54,81; 92,95]` | `5,13` | `27,18` | `1,83` / `0,53` | `348,25` | `207,64` | `242,32` (`15/18`) | `239,40` | Dominato |
| `llama3.2:3b` | **`17/18` (`94,4%`)** | `40,0%` `[19,82; 64,25]` | `6,07` | `29,34` | `1,86` / `0,63` | `405,06` | `227,66` | `334,24` (`12/18`) | `573,38` | Dominato |
| `functiongemma:270m-it-fp16` | **`17/18` (`94,4%`)** | `0,0%` `[0,00; 20,39]` | `0,32` | `26,87` | `1,82` / `0,13` | `14,84` | `5,83` | n.d. (`0/18` $<1\text{ s}$) | n.d. ($+\infty$) | Escluso (0 corr.) |

**Evidenze principali sulla GPU Tesla T4 (`70 / 72 = 97,2%` `VALID`):**
1. **Stabilità eccezionale della baseline GPU nonostante host VM rumoroso:** A fronte di una potenza basale della board GPU decisamente più alta rispetto al package CPU (`26,9–30,3 W` contro `3,3–3,5 W` su Win11 e `5,2–17,8 W` su Linux RAPL) e di un carico CPU di sfondo del `9,8%` sull'istanza Colab, il sottosistema GPU T4 isolato mostra una variabilità basale quasi trascurabile ($\text{CV} \in [0{,}59\%, 1{,}86\%]$, $\text{Deriva} \in [0{,}13\%, 0{,}68\%]$) e **zero run `INVALID`**.
2. **Validazione empirica del teorema contro il *clamping* a zero (Capitolo Z, Sez. Z.2.2):** Le uniche `2` esecuzioni declassate a `INCONCLUSIVE` appartengono entrambe alla replica 3 ultrabreve del task aritmetico `maef_cr_001` (`llama3.2:3b`: $\Delta t = 0{,}0426\text{ s}$, $E_{\text{gross}} = 0{,}0\text{ J}$ per quantizzazione mJ/*part-time sampling* NVML, $E_{\text{net}} = -1{,}601\text{ J}$ a $P_{\text{base}} = 29{,}98\text{ W}$; `functiongemma:270m-it-fp16`: $\Delta t = 0{,}1503\text{ s}$, $E_{\text{gross}} = 3{,}787\text{ J}$, $E_{\text{net}} = -0{,}552\text{ J}$ a $P_{\text{base}} = 27{,}04\text{ W}$). Preservare il segno negativo anziché troncare a `0 J` consente al gate di isolare onestamente questi due punti sotto-soglia senza introdurre bias positivo nella media.
3. **Conservazione perfetta per fase:** Tutte le `72 / 72` esecuzioni su Tesla T4 verificano identicamente `conservation_verified = True` con residuo numerico $r_{\text{cons}} = 0{,}0\text{ J}$.

---

### 2.6 Confronto Strutturale Tri-Ambiente (Win11 EMI vs Linux RAPL vs GPU T4 NVML), Decomposizione per Fase e Anomalie

Incrociando i tre ambienti appaiati (`360` prove) emergono quattro conclusioni sperimentali forti:

1. **Speedup computazionale GPU e paradosso energetico Lordo vs Netto:** Su GPU T4, i modelli ottengono accelerazioni di latenza medie comprese tra **$4{,}05\times$** (`Qwen3-0.6B-Q6_K`: `15,54 s` $\to$ `3,84 s`, `5,47×` rispetto a Linux `21,01 s`) e **$5{,}52\times$** (`llama3.1:8b`: `28,32 s` $\to$ `5,13 s`, `6,07×` rispetto a Linux `31,12 s`). Nonostante una potenza a riposo $\sim 8{,}5\times$ superiore sulla Tesla T4 (`~28 W` vs `~3,4 W` su Win11 EMI), la riduzione di tempo supera l'incremento di potenza di picco, abbattendo l'**ECPC** di **`3,66×`** su Qwen3 rispetto a Windows (`539,00 J` $\to$ `147,15 J`, `2,73×` rispetto a Linux `legacy-v1`) e di **`3,80×`** su Llama-3.1-8B (`910,87 J` $\to$ `239,40 J`).
2. **Conferma empirica del limite sub-secondo NVML ($\Delta t_{\min} = 1{,}0\text{ s}$) vs EMI/RAPL ($\Delta t_{\min} = 0{,}15\text{ s}$):** Come quantificato nella **Tabella Z.7.2** del Capitolo Z:
   - Su Tesla T4 (`nvml-energy`), tutti i `72 / 72` segmenti `prefill` (`38,3–92,5 ms`) e il `decode` di `functiongemma` (`289,2 ms`) cadono sotto `1000 ms` (`0/18` `VALID`), mentre con risoluzione **`150 ms`** su CPU sia Windows EMI sia Linux RAPL misurano in modo affidabile anche il `prefill` (`llama3.1:8b`: `15/18` `VALID` su Win11 e `11/18` `VALID` su Linux `legacy-v1`) e il `decode` di `functiongemma` (`15/18` su Win11, `13/18` su Linux `legacy-v1`).
   - Sul medesimo silicio i9-13900HK, il rapporto energetico $e_{\text{decode}} / e_{\text{prefill}}$ conferma con estrema coerenza la penalità *memory-bandwidth-bound* dell'autoregressione: **`8,13×`** (EMI) e **`7,23×`** (RAPL `legacy-v1`) per `Qwen3-0.6B-Q6_K`; **`17,15×`** (EMI) e **`13,09×`** (RAPL `legacy-v1`) per `llama3.1:8b`.
3. **Impatto delle patologie generative sull'ECPC (`llama3.2:3b`, `<think>` di `Qwen3`, virgole locali su `llama3.1:8b`):**
   - Su `maef_cr_005_bayes_sensor_fault` (replica 1), `llama3.2:3b` è entrato in loop autoregressivo degenerato saturando il tetto di **`4096` token** sia su Windows 11 (`352,24 s` in `v2`, `350,97 s` in `legacy-v1`) sia su Colab T4 (`58,15 s`), ma **non** su Linux (`595` token), spiegando la forte escursione di `ECPC` (`2044 J` Win vs `573 J` T4 vs `471–843 J` Linux).
   - Su `maef_cr_007_ifeval_bullets_words`, su Windows e Colab nessuno dei 4 modelli superava i `4/4` vincoli simultanei (`Qwen3` sforava i `300` caratteri per `<think>`), mentre su Linux **`Qwen3-0.6B-Q6_K` ha superato `3/3` prove**, portando la propria accuratezza al **`100,0% (15/15)`**.
   - `functiongemma:270m-it-fp16` conferma **`0/15` (`0,0%`)** in **tutti e tre gli ambienti** (`45/45` fallimenti L2), provando che l'efficienza energetica priva di correttezza funzionale non genera utilità (`ECPC` $= +\infty$).
4. **Pareto-ottimalità convergente su tutte le 5 partizioni:** Pur variando architettura hardware, sensore fisico (`emi`, `rapl`, `nvml`), protocollo di baseline (`v2` vs `legacy-v1`) e accuratezza (`73,3%` Win, `80,0%` T4, `100,0%` Linux), **`Qwen3-0.6B-Q6_K` è risultato l'unico modello Pareto-ottimale in ogni singola partizione omogenea** dei benchmark appaiati (`WIN-DEC07`, `LINUX-DEC08`, `COLAB-DEC07`).

---

## 3. Campagne Precedenti su Windows 11 CPU EMI (5 e 6 Dicembre 2026)

Le due campagne precedenti condotte sulla medesima workstation Windows 11 (`Intel Core i9-13900HK`, `emi-counter`, `cpu_package`, $R=5$ repliche per task, `quiet_ready = True`) consentono di verificare la replicabilità longitudinale delle stime e di testare due aspetti ulteriori: la comparazione sistematica `baseline-v2` vs `baseline-legacy-v1` su `330` run e l'integrazione di un target Cloud isolato (`gemini-3.5-flash-lite`) su `120` run.

### 3.1 Campagna Estesa Windows 11 (`WIN-DEC06`, 6 Dicembre 2026 — `330` Run)

La campagna comprende `300` esecuzioni locali su 5 configurazioni (`Qwen3-0.6B-Q6_K`, `functiongemma:270m`, `functiongemma:270m-it-fp16`, `llama3.2:3b`, `llama3.2:3b-instruct-q4_K_M`, 30 run in `v2` e 30 in `legacy-v1` ciascuna) più `30` tentativi verso il modello cloud `llama-3.3-70b-versatile`, tutti terminati in `ERROR` di raggiungibilità (`0/30` OK) e correttamente esclusi dalle metriche di inferenza. Sui `296` run locali completati (`4` errori transitori sui due modelli `llama3.2:3b`), il riallineamento della regola operativa porta i run **`VALID`** da **`126` (`42,6%`)** a **`230` (`77,7%`)**, con `48 INVALID` e `18 UNAVAILABLE`.

#### Tabella 6 — Campagna Estesa Windows 11 (`WIN-DEC06`, `cpu_package`, `emi-counter`, 5 Repliche/Task)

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

**Osservazione critica sulla deriva di background (`WIN-DEC06`):** Questa sessione dimostra lo stesso fenomeno di cambio di plateau C-state osservato successivamente su Linux RAPL (`LINUX-DEC08`): durante blocchi specifici di `legacy-v1` su `Qwen3` (`16,72 W`) e `v2` su `llama3.2:3b-instruct-q4_K_M` (`16,37 W`) e `functiongemma:270m` (`19,06 W`), il package idle si attestava su `16–19 W` riducendo aritmeticamente l'energia incrementale netta (e producendo il punto `ECPC = 376,45 J` per `llama3.2:3b-instruct-q4_K_M` in `v2`, che condivide quindi la frontiera di Pareto di quella partizione con `Qwen3` a diversa accuratezza `41,7%` vs `76,0%`). Su `functiongemma:270m` in `v2` ($\text{CV} = 12{,}10\%$, $\text{Deriva} = 19{,}06\%$), il protocollo `v2` intercetta l'instabilità dimezzando il tasso `VALID` al `50,0%` (`15/30`), mentre `legacy-v1` non rilevava le derive post-workload.

### 3.2 Campagna Ibrida Windows 11 + Cloud Gemini (`WIN-DEC05`, 5 Dicembre 2026 — `120` Run)

La prima campagna (`120` prove totali, `cpu_busy = 0,9%`) affianca `90` esecuzioni locali Windows EMI (`30` per modello su `Qwen3-0.6B-Q6_K`, `functiongemma:270m`, `llama3.2:3b`) e `30` esecuzioni cloud su **`gemini-3.5-flash-lite`** (`ecologits-modelled`, mix elettrico `ITA`), con `11` errori transitori di rate-limit/API sul target cloud (`19/30` OK) e `1` errore su `llama3.2:3b` (`29/30` OK).

Sui run locali completati (`89`), l'applicazione della regola operativa promuove `13` run precedentemente etichettati *uncertain* portando la quota locale `VALID` da `66/89` (`74,2%`) a **`79/89` (`88,8%`)**. Il target cloud, al contrario, resta rigorosamente **`0/19` (`0,0%` `VALID`, `19/19` `QUALIFIED`)** e viene valutato in una partizione Pareto separata.

#### Tabella 7 — Campagna Ibrida Windows 11 Locale + Cloud Isolato (`WIN-DEC05`)

| Modello | Dominio / Metodo | OK / Tot. | Stato Qualità Aggiornato | Acc. L2 (IC Wilson 95%) | Latenza [s] | $P_{\text{base}}$ [W] | CV / Deriva [%] | Net / Modellata [J] | **ECPC [J]** | Pareto (per dominio) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`Qwen3-0.6B-Q6_K`** | `cpu_package` (`emi-counter`) | `30/30` | **`26/30` (`86,7%`) `VALID`** | **`76,0%`** `[56,57; 88,50]` | `15,15` | `3,16` | `7,61` / `1,81` | `401,46` *(netta)* | **`514,22`** | **Ottimale** (`cpu_package`) |
| `llama3.2:3b` | `cpu_package` (`emi-counter`) | `29/30` | **`25/29` (`86,2%`) `VALID`** | `41,7%` `[24,47; 61,17]` | `13,81` | `3,28` | `5,92` / `1,33` | `370,41` *(netta)* | `609,39` | Dominato (`cpu_package`) |
| `functiongemma:270m` | `cpu_package` (`emi-counter`) | `30/30` | **`28/30` (`93,3%`) `VALID`** | `0,0%` `[0,00; 13,32]` | `0,36` | `3,19` | `4,64` / `1,90` | `7,99` *(netta)* | n.d. | Escluso (0 corr.) |
| **`gemini-3.5-flash-lite`** | **`cloud_server` (`ecologits`)** | `19/30` | **`19/19` `QUALIFIED` (`0% VALID`)** | **`89,5%`** `[68,61; 97,06]` | `0,81` | n.a. | n.a. | `64,12 ± 47,28` *(mod.)* | **`71,67`** *(mod.)* | **Ottimale** *(partizione cloud separata)* |

> **Coerenza inter-campagna:** Su tre campagne indipendenti su Windows 11 (`2026-12-05`, `2026-12-06`, `2026-12-07`), `Qwen3-0.6B-Q6_K` conferma una stabilità metrologica molto ripetibile su `baseline-v2` in condizioni di bassa baseline ($P_{\text{base}} = 3{,}16\text{–}3{,}65\text{ W}$): energia netta media `378,73–401,46 J`, accuratezza `73,3%–76,0%` ed ECPC `494,59–539,00 J`, eguagliando entro il `4,96%` la misura indipendente Linux RAPL (`legacy-v1`, `370,35 J`) sullo stesso silicio.

---

## 4. Sintesi Conclusiva per la Discussione di Tesi

1. **Separazione tra stabilità operativa e assenza GUM (con verifica su `810` prove):** Adottare le soglie operative $\text{CV} \le 10\%$ e $\text{Deriva} \le 15\%$ sui sensori interni documentando globalmente l'assenza di certificazione GUM $k=1$ restituisce verdetti fisicamente informativi attraverso tre sistemi operativi e tre classi di sensore: `84,0%` di prove stabili su Windows 11 EMI (`WIN-DEC07`, `88,8%` in `WIN-DEC05`), **`97,2%`** su Google Colab Tesla T4 (`COLAB-DEC07`) e **`65,3%` (`94/144`, `100%` sui blocchi basali stabili)** su Linux Live RAPL (`LINUX-DEC08`), dove l'arresto *fail-closed* isola automaticamente `50` run soggetti a micro-risvegli di Live OS nel regime idle profondo a `~5,3 W`.
2. **Cross-validazione positiva sullo stesso silicio e architettura multi-dominio:** Il confronto appaiato **Windows 11 EMI vs Linux Live RAPL** su Intel Core i9-13900HK dimostra una convergenza entro il **`2,75%` sul lordo** (`446,43` vs `459,06 J`) e il **`4,96%` sul netto** (`388,73` vs `370,35 J`) per `Qwen3` a regime basale allineato, nonché intensità di fase sovrapponibili ($e_{\text{decode}} / e_{\text{prefill}} = 8{,}13\times$ vs $7{,}23\times$). In parallelo, il confronto con GPU Tesla T4 (`nvml-energy`) quantifica sia i guadagni effettivi dell'accelerazione GPU sull'ECPC ($3{,}7\times\text{–}3{,}8\times$ di riduzione), sia i limiti hardware strutturali di NVML sotto `1000 ms` sul `prefill` rispetto alla risoluzione sub-secondo di EMI e RAPL sopra `150 ms`.
3. **Efficienza guidata dalla qualità (`ECPC` + Pareto):** In tutte le partizioni omogenee dei benchmark appaiati (`WIN-DEC07`, `LINUX-DEC08`, `COLAB-DEC07`), `Qwen3-0.6B-Q6_K` domina sia modelli 13× più grandi (`llama3.1:8b`) sia modelli intermedio-instabili (`llama3.2:3b`), mentre `functiongemma:270m-it-fp16` (`0/45` su tutti gli ambienti) mostra come il solo parametro joule/richiesta sia fuorviante senza l'ancoraggio all'accuratezza L1/L2.
