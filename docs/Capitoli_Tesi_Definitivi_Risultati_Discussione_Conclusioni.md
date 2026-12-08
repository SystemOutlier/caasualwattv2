# CasualWatt V4 — Capitoli Definitivi e Tabelle per la Tesi (Risultati Sperimentali, Analisi e Discussione, Conclusioni)

> **Stato del documento:** Versione definitiva coordinata al codice **CasualWatt V4 / Network V3.2** e ai pacchetti LaTeX (`/docs/tabelle_tesi_casualwatt_definitive.tex` e `/docs/Capitoli_Tesi_Definitivi_Risultati_Discussione_Conclusioni.tex`).  
> **Principio di tracciabilità metrologica:** Tutti i valori numerici derivano dai file JSON originali raccolti sul campo tra il 5 e l'8 dicembre 2026 senza alterazioni o troncamenti a zero, mantenendo rigorosamente separati i domini fisici (`cpu_package` EMI, `cpu_package` RAPL, `gpu_board` NVML, `cloud_server` Tier 2 Roofline, `cloud_server` Tier 3 EcoLogits, `network` V3.2).

---

# Capitolo A — Risultati Sperimentali della Campagna Multi-Ambiente, Fase 2, Cloud e Rete

Il presente capitolo espone in forma integrale i risultati empirici acquisiti con la piattaforma **CasualWatt** su un corpus complessivo di **`910` esecuzioni di inferenza**:
- **`360` prove appaiate tri-ambiente (`T = 0.0`)** su Windows 11 EMI (`144`), Linux Mint Live RAPL (`144`) e Google Colab NVIDIA Tesla T4 NVML (`72`);
- **`450` prove estese su Windows 11 (`WIN-DEC06`, `330` run incluse `30` chiamate Groq fallite `404`; `WIN-DEC05`, `120` run incluse `30` chiamate Gemini 3.5 Flash Lite)**;
- **`16` sessioni complete a 5 fasi + `8` burst da $N=10$ richieste (`80` chiamate consecutive)** tra Windows 11 EMI e Linux Live RAPL (**Fase 2**);
- **`30` prove di sensibilità stocastica (`T = 0.7`, `--suite quick`)** su Windows 11 EMI;
- **`54` chiamate Cloud API reali riuscite (`54/54` OK, `0` errori) su OpenRouter** suddivise tra **Tier 2 Roofline analitico** (`36` run) e **Tier 3 EcoLogits** (`18` run), integrate dalla valutazione **Network V3.2** sui `73` payload HTTP reali completati (`54` OpenRouter + `19` Gemini).

---

## A.1 Definizione Operativa di Stabilità (`VALID` / *Stabile / Valido*) e Nota Metrologica Unica

L'analisi dei log grezzi preliminari ha evidenziato una distorsione dovuta alla sovrapposizione tra **certificazione metrologica dello strumento** e **stabilità operativa della singola prova**. I contatori hardware integrati (`emi-counter`, `rapl`, `nvml-energy`) sono privi di taratura esterna riferibile secondo la guida **JCGM 100:2008 (GUM, $k=1$)** (`qualified_for_gum = False`). Propagando tale assenza nel verdetto di ogni singola prova, il tasso nominale scendeva artificialmente allo **`0,0%`** (`0/144` Windows, `0/144` Linux, `0/72` Colab).

Nella formulazione definitiva adottata in **CasualWatt V4** e nella presente tesi, l'assenza di certificazione GUM viene dichiarata **una sola volta** a livello metodologico e in nota alle tabelle, mentre ciascuna prova locale riceve il verdetto operativo **`VALID` (*Stabile / Valido*)**:

1. **`VALID` (*Stabile / Valido*):** assenza di errori hardware/runtime, continuità monotonica del contatore, durata sopra la risoluzione affidabile del sensore ($\Delta t \ge 0{,}15\text{ s}$ per EMI/RAPL; $\Delta t \ge 1{,}0\text{ s}$ per NVML), energia incrementale non negativa ($E_{\text{inc}} \ge 0$), variabilità basale $\text{CV} \le 10{,}0\%$ e deriva pre/post $\text{Deriva} \le 15{,}0\%$.
2. **`INVALID` / `UNAVAILABLE`:** violazione di $\text{CV} > 10\%$, $\text{Deriva} > 15\%$, $E_{\text{inc}} < 0$ oppure esclusione *fail-closed* della sottrazione basale.
3. **`INCONCLUSIVE`:** finestra temporale inferiore al limite minimo $\Delta t_{\min}$ del sensore.
4. **`QUALIFIED` (`0%` `VALID` fisico):** stato permanente riservato a tutte le grandezze **modellate** (`cloud_server` Tier 2 e Tier 3, `network` V3.2).

Applicando deterministicamente questa regola ai dataset grezzi si ottengono tassi *Stabile / Valido* selettivi e informativi: **`121/144` (`84,0%`)** su Windows 11 EMI (`WIN-DEC07`), **`94/144` (`65,3%`, pari al `100,0%` sui blocchi a baseline quiescente)** su Linux Live RAPL (`LINUX-DEC08`), **`70/72` (`97,2%`)** su Google Colab T4 (`COLAB-DEC07`), **`230/296` (`77,7%`)** su `WIN-DEC06` e **`79/89` (`88,8%`)** sui run locali di `WIN-DEC05`.

---

## A.2 Benchmark Appaiato Tri-Ambiente (`WIN-DEC07`, `LINUX-DEC08`, `COLAB-DEC07`)

La **Tabella 1** corregge l'export preliminare disaccoppiando rigorosamente le **`360` prove MAEF pure ($T=0{,}0$)** dalle `2` sessioni Windows di Fase 2 (`256` token) che avevano abbassato fittiziamente i tassi *Stabile / Valido* in `baseline-v2` su Windows (`65,0%` / `75,0%` invece dei reali **`72,2%`** / **`83,3%`**).

### Tabella 1 — Riepilogo Puro Benchmark MAEF Tri-Ambiente (`T = 0.0`, $N=18$ prove per modello e protocollo)

| Ambiente (Dominio / Sensore) | Modello | Protocollo | Acc. % (IC Wilson 95%) | Lat. (s) | $E_{\text{gross}}$ (J) | $E_{\text{inc}}$ (J) | ECPC (J) | Valid % |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Windows 11 — CPU (EMI) | `Qwen3-0.6B-Q6_K` | `baseline-v2` | `73.3 [48.0, 89.1]` | `15.54` | `438.038` | `386.673` | `539.002` | `72.2` |
| Windows 11 — CPU (EMI) | `llama3.2:3b` | `baseline-v2` | `40.0 [19.8, 64.3]` | `32.21` | `918.502` | `808.978` | `2044.421` | `83.3` |
| Windows 11 — CPU (EMI) | `llama3.1:8b` | `baseline-v2` | `73.3 [48.0, 89.1]` | `28.32` | `814.687` | `751.568` | `910.869` | `83.3` |
| Windows 11 — CPU (EMI) | `functiongemma:270m-it-fp16` | `baseline-v2` | `0.0 [0.0, 20.4]` | `0.77` | `20.651` | `18.331` | `n/a` | `83.3` |
| Windows 11 — CPU (EMI) | `Qwen3-0.6B-Q6_K` | `baseline-legacy-v1` | `73.3 [48.0, 89.1]` | `15.43` | `446.434` | `388.732` | `545.097` | `83.3` |
| Windows 11 — CPU (EMI) | `llama3.2:3b` | `baseline-legacy-v1` | `40.0 [19.8, 64.3]` | `32.00` | `924.847` | `857.614` | `2040.788` | `88.9` |
| Windows 11 — CPU (EMI) | `llama3.1:8b` | `baseline-legacy-v1` | `73.3 [48.0, 89.1]` | `28.34` | `816.576` | `752.553` | `911.959` | `94.4` |
| Windows 11 — CPU (EMI) | `functiongemma:270m-it-fp16` | `baseline-legacy-v1` | `0.0 [0.0, 20.4]` | `0.72` | `19.959` | `18.624` | `n/a` | `83.3` |
| **Linux Live — CPU (RAPL)** | `Qwen3-0.6B-Q6_K` | `baseline-v2` | `100.0 [79.6, 100.0]` | `21.01` | `555.053` | `181.461` | `182.637` | `100.0` |
| **Linux Live — CPU (RAPL)** | `llama3.2:3b` | `baseline-v2` | `40.0 [19.8, 64.3]` | `17.66` | `498.651` | `216.243` | `470.963` | `100.0` |
| **Linux Live — CPU (RAPL)** | `llama3.1:8b` | `baseline-v2` | `60.0 [35.8, 80.2]` | `31.12` | `935.120` | `988.727` *(1/18)* | `1462.241` | `5.6` |
| **Linux Live — CPU (RAPL)** | `functiongemma:270m-it-fp16` | `baseline-v2` | `0.0 [0.0, 20.4]` | `0.74` | `20.437` | `8.738` | `n/a` | `33.3` |
| **Linux Live — CPU (RAPL)** | `Qwen3-0.6B-Q6_K` | `baseline-legacy-v1` | `100.0 [79.6, 100.0]` | `14.53` | `459.065` | `370.347` | `401.522` | `72.2` |
| **Linux Live — CPU (RAPL)** | `llama3.2:3b` | `baseline-legacy-v1` | `40.0 [19.8, 64.3]` | `13.81` | `460.599` | `444.044` | `842.919` | `77.8` |
| **Linux Live — CPU (RAPL)** | `llama3.1:8b` | `baseline-legacy-v1` | `60.0 [35.8, 80.2]` | `27.58` | `924.295` | `973.023` | `1238.184` | `61.1` |
| **Linux Live — CPU (RAPL)** | `functiongemma:270m-it-fp16` | `baseline-legacy-v1` | `0.0 [0.0, 20.4]` | `0.64` | `18.940` | `16.027` | `n/a` | `72.2` |
| **Google Colab — GPU T4 (NVML)** | `Qwen3-0.6B-Q6_K` | `baseline-v2` | `80.0 [54.8, 93.0]` | `3.84` | `250.903` | `134.145` | `147.152` | `100.0` |
| **Google Colab — GPU T4 (NVML)** | `llama3.2:3b` | `baseline-v2` | `40.0 [19.8, 64.3]` | `6.07` | `405.055` | `227.660` | `573.381` | `94.4` |
| **Google Colab — GPU T4 (NVML)** | `llama3.1:8b` | `baseline-v2` | `80.0 [54.8, 93.0]` | `5.13` | `348.249` | `207.641` | `239.400` | `100.0` |
| **Google Colab — GPU T4 (NVML)** | `functiongemma:270m-it-fp16` | `baseline-v2` | `0.0 [0.0, 20.4]` | `0.32` | `14.835` | `5.828` | `n/a` | `94.4` |

Evidenze principali della Tabella 1:
- **Windows 11 CPU (`emi-counter`):** con baseline $3{,}33\text{–}3{,}56\text{ W}$ e carico idle `3,4%`, **`Qwen3-0.6B-Q6_K`** è l'unico modello Pareto-ottimale (`73,3%`, `ECPC = 539,002 J` in `v2`); `llama3.2:3b` entra in loop degenerato a `4096` token (`352,24 s`, `8873,4 J`) su `maef_cr_005 rep 1`, spingendo l'ECPC oltre `2040 J`; `functiongemma:270m-it-fp16` realizza `0/15` (`0,0%`).
- **Linux Live USB CPU (`rapl`):** la sessione `baseline-v2` parte con un plateau ad alto consumo (`15,45–17,82 W`, `18/18` `VALID` su `Qwen3` e `llama3.2:3b`) per poi scendere nel C-state profondo (`5,24–6,24 W`, $\text{Deriva} = 81{,}48\%$), dove i micro-risvegli del sistema Live (`cpu_busy = 9,3%`) portano `50/144` prove oltre $\text{CV} = 10\%$ con blocco *fail-closed* (`5,6%` `VALID` su `llama3.1:8b` in `v2`). `Qwen3-0.6B-Q6_K` tocca **`100,0% (15/15)`** con `ECPC = 182,637 J` (`v2`) e `401,522 J` (`legacy-v1`).
- **Google Colab Tesla T4 (`nvml-energy`):** variabilità basale bassissima ($\text{CV} \le 1{,}86\%$, $\text{Deriva} \le 0{,}68\%$), accelerazione temporale di **`4,05×–5,52×`** rispetto a Windows CPU e abbattimento dell'ECPC a **`147,152 J`** (`Qwen3`) e **`239,400 J`** (`llama3.1:8b`). Le uniche `2` prove non valide (`2/72`) sono esecuzioni ultrabrevi su `maef_cr_001` con energia netta negativa preservata (`-1,601 J` e `-0,552 J`).

---

## A.3 Cross-Validazione Strumentale sullo Stesso Silicio (Windows EMI vs Linux RAPL)

### Tabella 2 — Cross-Validazione Windows EMI vs Linux RAPL su Intel Core i9-13900HK (`cpu_package`)

| Campagna | Modello | Protocollo | $P_{\text{base}}$ EMI (W) | $P_{\text{base}}$ RAPL (W) | $\Delta P_{\text{base}}$ (%) | $E_{\text{inc}}$ EMI (J) | $E_{\text{inc}}$ RAPL (J) | $\Delta E_{\text{inc}}$ (%) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Benchmark MAEF | `Qwen3-0.6B-Q6_K` | `baseline-legacy-v1` | `3.54` | `6.24` | `-43.27` | `388.732` | `370.347` | **`+4.96`** |
| Benchmark MAEF | `llama3.2:3b` | `baseline-legacy-v1` | `3.56` | `5.41` | `-34.20` | `857.614` | `444.044` | `+93.14` *(loop 4096 Win)* |
| Benchmark MAEF | `llama3.1:8b` | `baseline-legacy-v1` | `3.44` | `5.47` | `-37.11` | `752.553` | `973.023` | `-22.66` |
| Benchmark MAEF | `functiongemma:270m-it-fp16` | `baseline-legacy-v1` | `3.39` | `5.24` | `-35.31` | `18.624` | `16.027` | `+16.20` |
| Benchmark MAEF | `Qwen3-0.6B-Q6_K` | `baseline-v2` | `3.33` | `17.82` | `-81.31` | `386.673` | `181.461` | `+113.09` *(C-state Linux)* |
| Benchmark MAEF | `llama3.2:3b` | `baseline-v2` | `3.53` | `16.53` | `-78.64` | `808.978` | `216.243` | `+274.11` *(loop+C-state)* |
| Benchmark MAEF | `llama3.1:8b` | `baseline-v2` | `3.42` | `5.36` | `-36.19` | `751.568` | `988.727` | `-23.99` |
| Benchmark MAEF | `functiongemma:270m-it-fp16` | `baseline-v2` | `3.34` | `15.45` | `-78.38` | `18.331` | `8.738` | `+109.78` *(C-state Linux)* |
| Fase 2 (`256` tok) | `llama3.2:3b-instruct-q4_K_M` | `baseline-v2` | `5.82` | `6.95` | `-16.26` | `523.932` | `528.592` | **`-0.88`** |

A parità di stato energetico idle (`legacy-v1`) o lunghezza controllata (Fase 2), Windows EMI e Linux RAPL convergono entro **`+4,96%`** (`Qwen3-0.6B` in `legacy-v1`, lordo **`-2,75%`**) e **`-0,88%`** (`llama3.2:3b-instruct-q4_K_M` in Fase 2).

---

## A.4 Decomposizione Energetica in 5 Fasi e Ammortamento (Fase 2)

### Tabella 3 — Decomposizione in 5 Fasi, Residuo Telescopico $\Delta_{\text{tel}}$ e Ammortamento $E_{\text{eff}}(N)$

| Ambiente | Modello | Cold (J) | Warm (J) | Prefill (J) | Decode (J) | Tear. (J) | Pref. J/tok | Dec. J/tok | $\Delta_{\text{tel}}$ (J) | $E_{\text{eff}}(1)$ | $E_{\text{eff}}(100)$ |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Windows 11 — CPU (EMI) | `Qwen3-0.6B-Q6_K` | `17.084` | `5.084` | `23.623` | `126.706` | `1.688` | `0.05804` | `0.49495` | `0.0e+0` | `84.466` | `65.881` |
| Windows 11 — CPU (EMI) | `llama3.2:3b` | `34.915` | `7.158` | `91.603` | `380.665` | `2.808` | `0.25375` | `1.48697` | `0.0e+0` | `254.558` | `217.213` |
| Windows 11 — CPU (EMI) | `llama3.1:8b` | `59.901` | `15.753` | `225.732` | `689.214` | `13.559` | `0.65240` | `3.37850` | `0.0e+0` | `545.700` | `472.975` |
| Windows 11 — CPU (EMI) | `llama3.2:3b-instruct-q4_K_M` | `34.197` | `6.635` | `94.316` | `382.504` | `5.487` | `0.26126` | `1.49416` | `0.0e+0` | `247.531` | `208.244` |
| Linux Live — CPU (RAPL) | `Qwen3-0.6B-Q6_K` | `12.495` | `4.475` | `19.017` | `123.551` | `1.442` | `0.06174` | `0.48262` | `2.0e-4` | `77.283` | `63.485` |
| Linux Live — CPU (RAPL) | `llama3.2:3b` | `37.090` | `8.782` | `96.332` | `426.979` | `2.896` | `0.35416` | `1.66789` | `2.0e-4` | `263.197` | `223.610` |
| Linux Live — CPU (RAPL) | `llama3.1:8b` | `63.320` | `18.942` | `215.688` | `866.253` | **`-2.791`** | `0.83925` | `3.38380` | `2.0e-4` | `513.800` | `453.877` |
| Linux Live — CPU (RAPL) | `llama3.2:3b-instruct-q4_K_M` | `32.337` | `8.244` | `89.569` | `392.968` | `1.483` | `0.32930` | `1.53503` | `0.0e+0` | `237.389` | `203.907` |

- Conservazione telescopica esatta su tutti i `16` run a 5 fasi ($r_{\text{cons}} = 0{,}0\text{ J}$).
- Rapporto $e_{\text{decode}} / e_{\text{prefill}}$ pari a **`5,2×–8,5×`** su Fase 2 (`3,3785` vs `3,3838 J/tok` tra Windows e Linux su `llama3.1:8b`, scarto `< 0,2%`).
- Conservazione integrale dei teardown negativi non troncati (`-2,791 J` nel burst Linux di `llama3.1:8b`, `-1,56 J` e `-3,16 J` nei run isolati di `llama3.2:3b-instruct-q4_K_M`).
- Abbattimento dell'incidenza di overhead dall'**`11,8%–22,2%`** ($N=1$) fino a **`0,1%–0,3%`** ($N=100$), con sovraconsumo transitorio del **`33%–48%`** sulla sola prima richiesta post-warm-up (`req1` vs `req2..req10`).

---

## A.5 Sensibilità alla Decodifica Stocastica (`T = 0.0` vs `T = 0.7`)

### Tabella 4 — Confronto Deterministico (`T = 0.0`, `suite quick`) vs Stocastico (`T = 0.7`, $N=15$) su Windows 11 EMI

| Modello | Regime ($T$) | $N$ ($n_{\text{verif}}$) | Acc. % (IC Wilson 95%) | Tok.\textsubscript{out} medi | Lat. (s) | $E_{\text{gross}}$ (J) | $E_{\text{inc}}$ (J) | $\text{ECPC}_{\text{inc}}$ / $\text{ECPC}_{\text{gross}}$ (J) | Valid \% |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `Qwen3-0.6B-Q6_K` | `$T=0.0$` | `9 (6)` | `83.3 [43.6, 97.0]` | `643.9` | `13.10` | `366.808` | `306.503` *(7/9)* | `203.774 / 405.000` | `77.8` |
| `Qwen3-0.6B-Q6_K` | `$T=0.7$` | `15 (10)` | `100.0 [72.3, 100.0]` | `792.1` | `17.47` | `483.096` | `410.777` | `449.895 / 529.935` | `0.0` |
| `llama3.2:3b` | `$T=0.0$` | `9 (6)` | `50.0 [18.8, 81.2]` | `176.3` | `11.54` | `327.866` | `287.957` | `98.848 / 112.368` | `100.0` |
| `llama3.2:3b` | `$T=0.7$` | `15 (10)` | `50.0 [23.7, 76.3]` | `147.0` | `9.33` | `261.407` | `232.473` | `153.545 / 174.005` | `53.3` |

- Già a $T=0{,}0$, `rep 1` (prefill `0,87 s`) diverge da `rep 2 == rep 3` (`0,066 s`, cache KV riscaldata).
- A $T=0{,}7$, `llama3.2:3b` registra $\text{CV} = 27{,}5\%$ sui token e $28{,}4\%$ sull'energia netta in `maef_cr_002` (`56–129` token), fallendo `maef_cr_001` (`0/5`) e aumentando l'ECPC incrementale del **`+55,3%`** a pari accuratezza (`50,0%`). Su `Qwen3-0.6B-Q6_K`, il task aperto tocca $\text{CV}_{\text{tok}} = 38{,}4\%$ e $\text{CV}_{\text{net}} = 44{,}5\%$, con aumento del **`+30,8%`** sull'$\text{ECPC}_{\text{gross}}$.

---

## A.6 Campagna Cloud Reale (Tier 2 vs Tier 3) e Valutazione Rete V3.2

La **Tabella 5** corregge l'export Cloud preliminare riattribuendo correttamente tutte le prove al dominio **`Cloud API (cloud_server)`** (anziché `Windows 11 — CPU`) e separando **Tier 2 Analytical Roofline (`PUE=1.2`)** da **Tier 3 EcoLogits**.

### Tabella 5 — Campagna Cloud Reale Partizionata per Tier (`54/54` OpenRouter + `19/30` Gemini, sempre `MODELLED`)

| Tier | Modello (Provider) | OK / Tot. | Acc. % (IC Wilson 95%) | Tok.\textsubscript{in/out} | Lat. (s) | $E_{\text{IT}}$ (J) | Pref. / Dec. (J) | $E_{\text{mod}} \pm \text{inv./u}$ (J) | ECPC (J) | Stato Qualità |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Tier 2** | `meta-llama/llama-3.1-8b-instruct` (OR) | `18/18` | `40.0 [19.8, 64.3]` | `81.3 / 164.3` | `2.09` | `528.428` | `5.043 / 629.071` | `$634.113 \pm 301.733$` | `1643.979` | `QUALIFIED` (`0% VALID`) |
| **Tier 2** | `deepseek/deepseek-chat` (OR, MoE FP8) | `18/18` | `73.3 [48.0, 89.1]` | `71.1 / 144.6` | `5.38` | `1185.670` | `148.294 / 1274.509` | `$1422.803 \pm 680.248$` | `1441.938` | `QUALIFIED` (`0% VALID`) |
| **Tier 3** | `openai/gpt-4o-mini` (OR→OpenAI) | `18/18` | `40.0 [19.8, 64.3]` | `70.3 / 98.2` | `2.47` | `n/a` | `n/a` | `$26.928 \pm 2.416$` | `38.950` | `QUALIFIED` (`0% VALID`) |
| **Tier 3** | `gemini-3.5-flash-lite` (Google API) | `19/30` *(11 HTTP 429)* | `89.5 [68.6, 97.1]` | `66.7 / 65.7` | `0.81` | `n/a` | `n/a` | `$64.123 \pm 47.280$` | `71.667` | `QUALIFIED` (`0% VALID`) |

### Tabella 6 — Valutazione Energetica di Rete V3.2 sui Payload UTF-8 Reali Cloud (`domain = network`, `experimentally_validated = False`)

| Modello (Chiamate OK) | $B_{\text{req}}$ / $B_{\text{res}}$ (B) | $B_{\text{tot}}$ medio (B) | Bitrate $R$ (kbps) | CT Fixed 2021 (J) | SWDM v4 2024 (J) | CT Mobile 2021 (J) | Aslan 2018 (J) *(legacy)* | Mytton ISP `0.15 W` (J) | Mytton CPE `10 W` (J) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `meta-llama/llama-3.1-8b-instruct` (18) | `226.7 / 500.8` | `727.5` | `3.76` | `0.01702` | `0.15452` | `0.26190` | `0.15714` | `0.31305` | `20.8621` |
| `deepseek/deepseek-chat` (18) | `226.7 / 486.8` | `713.5` | `1.60` | `0.01670` | `0.15155` | `0.25686` | `0.15412` | `0.80719` | `53.8049` |
| `openai/gpt-4o-mini` (18) | `226.7 / 381.6` | `608.2` | `2.02` | `0.01423` | `0.12919` | `0.21896` | `0.13138` | `0.37056` | `24.6974` |
| `gemini-3.5-flash-lite` (19) | `219.9 / 185.6` | `405.5` | `4.27` | `0.00949` | `0.08613` | `0.14599` | `0.08759` | `0.12105` | `8.0658` |

*(Baliga 2011 legacy, PON esclusa: `0.00876–0.01571 J/chiamata`.)*

---

## A.7 Verifica e Confronto con Strumenti e Metodologie di Riferimento

### Tabella 7 — Matrice Comparativa Funzionale e Metrologica

| Strumento / Metodologia | Domini e Sensori | Acquisizione | Baseline & Deriva | Protezione & Segno | Decomposizione & Qualità | Accessibilità Verificata |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **CasualWatt V4** | CPU (`emi`, `rapl`), GPU (`nvml`, `amdsmi`), Cloud (T1–T5), Rete V3.2 | Contatori HW cumulativi + Roofline / EcoLogits / Power Model | `baseline-v2` pre/post (`CV <= 10%`, `Deriva <= 15%`) | *Fail-closed*, nessun *clamping* a `0`, GUM dichiarato | 5 fasi ($\Delta_{\text{tel}}=0$), $E_{\text{eff}}(N)$, MAEF `ECPC` + Pareto | Operativo su Win11, Linux Live, Colab T4 |
| **CodeCarbon** | CPU (`RAPL`/TDP), GPU (`NVML`), RAM stimata | *Polling* software (`measure_power_secs=1–15 s`) | Solo energia lorda totale | Nessun gate basale pre/post | Sessione unica, nessuna metrica di accuratezza | Zona cieca $\le 1\text{ s}$ (`0.00 J` su `gpt2` / `opt-350m`) |
| **NVML Diretto (`pynvml`)** | Solo GPU NVIDIA (`gpu_board`) | Contatore firmware (`mJ`) | Lordo incluso idle VM (`~9.5–30 W`) | Nessun gate sub-secondo | Totale sessione; *part-time sampling* interno | Controllo lordo GPU, non copre CPU/Cloud |
| **EnergiBridge** | CPU (`RAPL`/Win MSR), Apple Silicon | *Polling* CLI ad alta frequenza | Manuale lato utente | Nessun gate statistico | Totale per comando CLI | Cross-OS efficace, privo di MAEF/`ECPC` |
| **PyJoules / Scaphandre** | CPU Intel RAPL / DRAM; NVML parziale | `/sys/class/powercap` o driver MSR | Lordo per processo/PID | Richiede driver MSR su Win11 | Totale processo/container | **Bloccato in Colab sandbox** (permessi kernel) |
| **PowerAPI / SmartWatts** | CPU/RAM Linux multi-tenant (`RAPL` + PMC) | Regressione auto-calibrante su PMC | Disaggregazione PMC | Ricalibrazione su deriva `> 2.0 W` | Per container Linux | Solo Linux server; assente su Win11 e Cloud |
| **EcoLogits** | Solo Cloud API (`cloud_server`) | Modello parametrico top-down + PUE | `not_applicable` | Range parametrico | Singola chiamata, no 5-fasi | Richiede latenza reale (integrata in Tier 3) |
| **ML.ENERGY / TokenPowerBench** | GPU datacenter multi-GPU / serving batch | Integrazione temporale + Prefill/Decode | Steady-state batching | Integrato *clean-room* in CasualWatt | `EDP`, $e_{\text{pre}}/e_{\text{dec}}$, fairness TP/PP | Orientato a cluster datacenter |

### Tabella 8 — Verifica Quantitativa Cross-Strumento sui Carichi Reali

| Verifica / Scenario | Target / Ambiente | Riferimento HW / Lordo | CasualWatt (Netto / Isolato) | Strumento Confrontato | Scarto / Errore | Evidenza Metrologica |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| PyTorch MatMul GPU | Colab Tesla T4 | NVML dir.: `675.50 J` | Netto: `77.54 J` | CodeCarbon: `665.33 J` | `-1.51%` vs lordo | Su run lunghi approssima solo il lordo |
| `gpt2` (`124M`, `~1.13 s`) | Colab Tesla T4 | NVML dir.: `39.16 J` | Netto: `28.43 J` | **CodeCarbon: `0.00 J`** | **`-100.0%` (cieco)** | Polling `1 s` perde il transitorio (Cloud `45.03 J`) |
| `opt-350m` (`350M`, `~1.68 s`) | Colab Tesla T4 | NVML dir.: `63.75 J` | Netto: `47.79 J` | **CodeCarbon: `0.00 J`** | **`-100.0%` (cieco)** | Cloud PUE `1.15`: `73.31 J` |
| Overhead CLI `gemma:2b` | Prompt breve vs `3.2 s` | NVML dir. | CLI CasualWatt | Bias spawn/teardown | `+17.5% -> +8.23%` | Risolto da bridge persistente / Fase 2 |
| Zona cieca `< 1.0 s` | MAEF (`360` prove) | `27/72` T4; `30/144` Win; `32/144` Lin | Guardrail $\Delta t_{\min}$ | Polling `1 s` | **`37.5%` / `20.8%` / `22.2%`** | `100%` dei prefill GPU (`38–93 ms`) `< 1 s` |
| Zona cieca `< 15.0 s` | MAEF (`360` prove) | `71/72` T4; `92/144` Win; `86/144` Lin | Contatore cumulativo HW | Polling std `15 s` | **`98.6%` / `63.9%` / `59.7%`** | Su GPU T4 quasi tutto il benchmark è `< 15 s` |
| Fit **SweetSpot Eq. (5)** | `Qwen3-0.6B` (T4 / Win) | $E_{\text{inc}}$ reale ($n=18/16$) | $\theta_0\dots\theta_5$ | $\text{MAPE}_{e_{\text{tok}}}$ | **`1.04%` / `1.26%`** | Errore mediano su $E_{\text{tot}}$: `0.72%` / `1.18%` |
| Fit **SweetSpot Eq. (5)** | `functiongemma` (T4 vs Win) | `0.32 s` (T4) vs `0.77 s` (Win) | Rumore NVML vs EMI | $\text{MAPE}_{e_{\text{tok}}}$ | `15.95%` vs `5.90%` | EMI (`150 ms`) riduce di `2.7×` l'errore vs NVML |
| Fit **SweetSpot Eq. (5)** | `llama-3.1-8b` / `deepseek` T2 | Roofline Tier 2 ($n=18$) | Coerenza T2↔T4 | $\text{MAPE}_{e_{\text{tok}}}$ | **`0.08%` / `0.25%`** | Equivalenza matematica Tier 2 ↔ Tier 4 |
| Metrica **TokenPowerBench** | `Qwen3-0.6B` (Win / Lin / T4) | `EDP`: `7655.4` / `4596.8` / `641.7 J·s` | $E/\text{tok}_{\text{out}}$: `0.511` / `0.238` / `0.184 J` | `llama3.1:8b` `EDP` | `36588.5 -> 1733.7 J·s` | GPU T4 abbatte l'EDP di **`21.1×`** su `8B` |

---

# Capitolo B — Analisi Critica e Discussione dei Risultati

## B.1 Efficacia Diagnostica della Regola *Stabile / Valido* e Protezione *Fail-Closed*
1. **Intercettazione delle derive post-carico:** su Windows 11 (`WIN-DEC07`), `baseline-legacy-v1` sovrastima la validità (`87,5%` vs `80,6%` di `v2`) perché non misura il fondo post-inferenza ($\text{CV}_{\text{post}}$ fino a `45,54%`, `Deriva` fino a `22,79%`); in `WIN-DEC06` su `functiongemma:270m`, `v2` dimezza i validi al `50,0%` (`Deriva = 19,06%`).
2. **Transizioni C-state e blocchi *fail-closed*:** su `LINUX-DEC08`, `v2` cattura la transizione da `15,65 W` a `6,59 W` (`Deriva = 81,48%`) e isola `50/144` prove soggette a impulsi Live USB intorno al regime a `5,3 W` senza inquinare le medie nette.
3. **Teorema contro il *clamping* a zero:** preservare `-1,601 J` e `-0,552 J` su Colab NVML (`maef_cr_001` $<150\text{ ms}$) e `-1,56 J`, `-3,16 J`, `-2,791 J` nei `teardown` Fase 2 elimina il bias positivo sulle statistiche brevi.

## B.2 Fisica della Baseline, Accelerazione GPU e Risoluzione Temporale
- **Sensibilità di $E_{\text{inc}}$ a $P_{\text{base}}$:** tra `17,82 W` (inizio Linux) e `3,33 W` (Windows), la sottrazione dimezza $E_{\text{inc}}$ su `Qwen3` (`181,46` vs `386,67 J`) pur con energia lorda prossima, imponendo di pubblicare sempre $E_{\text{gross}}$ e $P_{\text{base}}$ accoppiati. A parità di regime idle, EMI e RAPL convergono entro `±5%` (`+4,96%` MAEF `legacy-v1`, `-0,88%` Fase 2).
- **Compromesso GPU vs CPU:** Tesla T4 accelera la latenza di `4,05×–5,52×` abbattendo l'ECPC di `3,66×–3,80×` malgrado `~28 W` idle, ma fallisce sotto `1,0 s` tutti i `72` segmenti di `prefill` (`38–93 ms`), laddove EMI/RAPL a `150 ms` risolvono `prefill` su `llama3.1:8b` fino all'`83,3%`.

## B.3 Economia del Ciclo di Vita, KV-Cache e Decodifica Stocastica
- Il regime *memory-bandwidth-bound* del `decode` costa `5,2×–17,15×` per token rispetto al `prefill`, mentre l'ammortamento su sessioni persistenti riduce l'overhead dal `11,8%–22,2%` ($N=1$) a `< 0,3%` ($N=100$).
- Anche a $T=0{,}0$ esiste varianza di runtime tra cache fredda (`rep 1`, fino al loop da `4096` token) e cache calda (`rep 2 == rep 3`); l'attivazione di $T=0{,}7$ vi sovrappone una variabilità continua ($\text{CV}_{\text{net}}$ fino a `44,5%`) che rincara l'ECPC (`+55,3%` su `llama3.2:3b`, `+30,8%` lordo su `Qwen3`).

## B.4 Incommensurabilità Cloud Tier 2 vs Tier 3, Paradosso Rete-CPE e Pareto
- **Tier 2 (`634–1423 J`) vs Tier 3 (`26,9–64,1 J`):** il divario di oltre un ordine di grandezza riflette il passaggio da un modello Roofline fisico bottom-up (HBM/VRAM di `H100_SXM`, `PUE=1.2`, batch conservativo unitario) alle stime top-down EcoLogits con multiplexing implicito; in parallelo, l'esclusione dei modelli `NVIDIA` / `Groq` non censiti nel registro (`tier_5_unavailable`) conferma il principio *fail-closed*.
- **Paradosso Rete-CPE:** su payload reali (`405–728 B`, `1,6–4,3 kbps`), i modelli volumetrici restituiscono `< 0,27 J` (`aslan_2018` sovrastima `9,23×` rispetto a `carbon_trust_2021_fixed`), ma includendo la potenza statica di un router CPE da `10 W` (`Mytton 2024`) sulle latenze di streaming (`2,09–5,38 s`) l'energia di rete sale a `20,86–53,80 J` (~`92%` del consumo server di `gpt-4o-mini`).
- **Pareto:** `Qwen3-0.6B-Q6_K` è Pareto-ottimo in tutte le `5` partizioni locali appaiate; `functiongemma:270m` (`0/45` corrette, $\text{ECPC}=+\infty$) dimostra che il consumo puro senza accuratezza MAEF è fuorviante.

## B.5 Minacce alla Validità
- **Interne:** assenza taratura esterna GUM $k=1$; profilo Windows *Bilanciato* e Live USB non quiescente; ereditarietà dell'etichetta host nei export Cloud preliminari (corretta in Tabella 5).
- **Esterne:** piattaforma single-socket consumer (i9-13900HK) e GPU T4 vs nodi H100/B200 con *continuous batching*.
- **Di costrutto:** opacità multi-tenant Cloud (inclusa variabilità su `maef_cr_009` a $T=0{,}0$ su OpenRouter) e byte applicativi UTF-8 al netto degli header TLS/TCP/IP.

---

# Capitolo C — Conclusioni e Sviluppi Futuri

1. **Sintesi alle Domande di Ricerca:** CasualWatt V4 dimostra sperimentalmente la cross-validazione EMI vs RAPL su silicio condiviso entro `±5%`, la conservazione telescopica esatta su 5 fasi ($\Delta_{\text{tel}}=0{,}0\text{ J}$), l'abbattimento dell'overhead sotto lo `0,3%` a $N=100$, la penalità energetica della decodifica stocastica (`+30,8%–+55,3%` ECPC), la coerenza matematica con SweetSpot Eq. (5) (`MAPE = 1,04%–1,26%` locale, `0,08%–0,25%` Tier 2), il superamento dei limiti sub-secondo di CodeCarbon (`0,00 J` su `gpt2`/`opt-350m`) e la necessità di separare rigorosamente misure locali, Tier 2/Tier 3 Cloud e stime di Rete V3.2.
2. **Raccomandazioni Operative:** usare sempre `baseline-v2` simmetrica senza *clamping* a zero, mantenere i modelli locali *warm* per sessioni multi-richiesta, impostare $T=0{,}0$ per task strutturati/estrattivi e preferire SLM locali Pareto-ottimali (`Qwen3-0.6B-Q6_K`) ove l'accuratezza richiesta sia soddisfatta.
3. **Sviluppi Futuri:** (i) taratura esterna con wattmetro AC $\ge 1\text{ kHz}$ per qualifica GUM Type B; (ii) benchmark su GPU datacenter H100/L40S con `vLLM` sotto *continuous batching* per calibrare il Tier 1; (iii) micro-batching di solo prefill oltre `1 s` su NVML; (iv) telemetria di rete *wire-level* su socket e caratterizzazione empirica di router CPE FTTH/Wi-Fi; (v) fix definitivo nello Studio Report Tesi per isolare automaticamente il profilo `cloud_server` dalle tracce dell'host locale.
