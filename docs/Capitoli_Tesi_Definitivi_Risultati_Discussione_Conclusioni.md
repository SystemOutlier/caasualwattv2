# CasualWatt V4 — Capitoli Definitivi e Tabelle per la Tesi (Risultati Sperimentali, Analisi e Discussione, Conclusioni)

> **Stato del documento:** Versione definitiva coordinata al codice **CasualWatt V4 / Network V3.2** e ai pacchetti LaTeX (`/docs/tabelle_tesi_casualwatt_definitive.tex`, `/docs/Capitoli_Tesi_Definitivi_Risultati_Discussione_Conclusioni.tex` e `/docs/Appendice_Tesi_Test_e_Protocolli.tex`).  
> **Principio di tracciabilità metrologica:** Tutti i valori numerici derivano dai file JSON originali raccolti sul campo tra il 5 e il 13 dicembre 2026 senza alterazioni o troncamenti a zero, mantenendo rigorosamente separati i domini fisici (`cpu_package` EMI, `cpu_package` RAPL, `gpu_board` NVML, `cloud_server` Tier 2 Roofline, `cloud_server` Tier 3 EcoLogits, `network` V3.2).

---

# Capitolo A — Risultati Sperimentali della Campagna Multi-Ambiente, Fase 2, Cloud, Rete e Caso di Studio NCAS

Il presente capitolo espone in forma integrale i risultati empirici acquisiti con la piattaforma **CasualWatt** su un corpus principale di **`910` esecuzioni di inferenza**, integrato da una campagna dedicata di **validazione comparativa multi-strumento da `342` record (`270` locali CPU + `72` Cloud)** e dalla **campagna confermativa neuro-simbolica NCAS `held-out` da `128` run certificati** (**`1380` valutazioni complessive**):
- **`360` prove appaiate tri-ambiente (`T = 0.0`)** su Windows 11 EMI (`144`), Linux Mint Live RAPL (`144`) e Google Colab NVIDIA Tesla T4 NVML (`72`);
- **`450` prove estese su Windows 11 (`WIN-DEC06`, `330` run incluse `30` chiamate Groq fallite `404`; `WIN-DEC05`, `120` run incluse `30` chiamate Gemini 3.5 Flash Lite)**;
- **`16` sessioni complete a 5 fasi + `8` burst da $N=10$ richieste (`80` chiamate consecutive)** tra Windows 11 EMI e Linux Live RAPL (**Fase 2**);
- **`30` prove di sensibilità stocastica (`T = 0.7`, `--suite quick`)** su Windows 11 EMI;
- **`54` chiamate Cloud API reali riuscite (`54/54` OK, `0` errori) su OpenRouter** suddivise tra **Tier 2 Roofline analitico** (`36` run) e **Tier 3 EcoLogits** (`18` run), integrate dalla valutazione **Network V3.2** sui `73` payload HTTP reali completati (`54` OpenRouter + `19` Gemini);
- **`342` record della campagna comparativa controllata multi-strumento (8 dicembre 2026, `1h 47m`)** su Windows 11 quiescente (`cpu_idle = 99,2%`, Intel Core i9-13900HK) e Cloud API reali, confrontando fianco a fianco **CasualWatt V4** (EMI), **EnergiBridge v0.0.7** (MSR), **CodeCarbon 3.3.3** (`0,5 s` e `15 s`), **TokenPowerBench Eq. (1)**, **EcoLogits 0.12.0**, **SweetSpot Eq. (5)–(6)**, **ML.ENERGY Pareto** e **Network V3.2**;
- **`128` run della campagna confermativa neuro-simbolica NCAS `held-out` (13 dicembre 2026, `mudilab-oracle/2.3.0`)** su `Qwen3.5-4B` (`Q4_K_M`) con Windows 11 EMI (`baseline_v2_pre_and_post`, profilo `real_world_desktop`), appaiando `Ollama B3`, `Ollama B5`, `llama-server GBNF B5` e `llama-server llguidance B5` su `32` task `held-out` mai usati in sviluppo.

---

## A.1 Definizione Operativa di Stabilità (`VALID` / *Stabile / Valido*) e Nota Metrologica Unica

L'analisi dei log grezzi preliminari ha evidenziato una distorsione dovuta alla sovrapposizione tra **certificazione metrologica dello strumento** e **stabilità operativa della singola prova**. I contatori hardware integrati (`emi-counter`, `rapl`, `nvml-energy`) sono privi di taratura esterna riferibile secondo la guida **JCGM 100:2008 (GUM, $k=1$)** (`qualified_for_gum = False`). Propagando tale assenza nel verdetto di ogni singola prova, il tasso nominale scendeva artificialmente allo **`0,0%`** (`0/144` Windows, `0/144` Linux, `0/72` Colab).

Nella formulazione definitiva adottata in **CasualWatt V4** e nella presente tesi, l'assenza di certificazione GUM viene dichiarata **una sola volta** a livello metodologico e in nota alle tabelle, mentre ciascuna prova locale riceve il verdetto operativo **`VALID` (*Stabile / Valido*)** secondo **due profili di soglia esplicitamente distinti** per regime di misura:

- **Profilo rigoroso di laboratorio (`strict`, campagne MAEF tri-ambiente, Fase 2 e storiche 5–8 dic. 2026):**
  1. **`VALID` (*Stabile / Valido*):** assenza di errori hardware/runtime, continuità monotonica del contatore, durata sopra la risoluzione affidabile del sensore ($\Delta t \ge 0{,}15\text{ s}$ per EMI/RAPL; $\Delta t \ge 1{,}0\text{ s}$ per NVML), energia incrementale non negativa ($E_{\text{inc}} \ge 0$), variabilità basale $\text{CV} \le 10{,}0\%$ e deriva pre/post $\text{Deriva} \le 15{,}0\%$.
  2. **`INVALID` / `UNAVAILABLE`:** violazione di $\text{CV} > 10\%$, $\text{Deriva} > 15\%$, $E_{\text{inc}} < 0$ oppure esclusione *fail-closed* della sottrazione basale.
  3. **`INCONCLUSIVE`:** finestra temporale inferiore al limite minimo $\Delta t_{\min}$ del sensore.
  4. **`QUALIFIED` (`0%` `VALID` fisico):** stato permanente riservato a tutte le grandezze **modellate** (`cloud_server` Tier 2 e Tier 3, `network` V3.2).
- **Profilo operativo desktop (`real_world_desktop`, campagna comparativa multi-strumento dell'8 dic. e campagna confermativa NCAS `held-out` del 13 dic. 2026 su Windows 11):** progettato per host desktop consumer reali con servizi OS in background, adotta $\text{CV}_{\max} \le 25{,}0\%$, $|\text{Deriva}|_{\max} \le 20{,}0\%$ e $\text{SNR}_{\min} \ge 3$, classificando le prove che superano i limiti di CV o deriva (pur mantenendo lettura hardware e baseline pre/post complete) come **`UNCERTAIN`** (distinte da **`UNAVAILABLE`**, riservato all'assenza o fallimento della misura hardware). In entrambi i profili resta invariata l'assenza di qualifica GUM (`qualified_for_gum = False`) e il divieto di *clamping* a zero.

Applicando deterministicamente il profilo `strict` ai dataset grezzi tri-ambiente e storici si ottengono tassi *Stabile / Valido* selettivi e informativi: **`121/144` (`84,0%`)** su Windows 11 EMI (`WIN-DEC07`), **`94/144` (`65,3%`, pari al `100,0%` sui blocchi a baseline quiescente)** su Linux Live RAPL (`LINUX-DEC08`), **`70/72` (`97,2%`)** su Google Colab T4 (`COLAB-DEC07`), **`230/296` (`77,7%`)** su `WIN-DEC06` e **`79/89` (`88,8%`)** sui run locali di `WIN-DEC05`. Con il profilo `real_world_desktop` si ottengono **`47/54` (`87,0%`) `VALID`** nella campagna multi-strumento Windows 11 e **`101/128` (`78,9%`) `VALID`**, **`27/128` (`21,1%`) `UNCERTAIN`** e **`0/128` `UNAVAILABLE`** nella campagna confermativa NCAS `held-out` (Sezione A.8).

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
| **CodeCarbon (v3.3.3)** | CPU (`RAPL`/TDP), GPU (`NVML`), RAM stimata (`20 W` fissi) | *Polling* software (`measure_power_secs=1–15 s`, flush a `stop()`) | Solo energia lorda totale + euristica RAM | Nessun gate basale pre/post | Sessione unica, nessuna metrica di accuratezza | Cieco $\le 1{,}7\text{ s}$ su Colab GPU; inflazione `1,90×–1,94×` con RAM su Win11 |
| **NVML Diretto (`pynvml`)** | Solo GPU NVIDIA (`gpu_board`) | Contatore firmware (`mJ`) | Lordo incluso idle VM (`~9.5–30 W`) | Nessun gate sub-secondo | Totale sessione; *part-time sampling* interno | Controllo lordo GPU, non copre CPU/Cloud |
| **EnergiBridge (v0.0.7)** | CPU (`RAPL`/Win MSR), Apple Silicon | *Polling* CLI MSR ad alta frequenza | Manuale lato utente | Nessun gate statistico | Totale per comando CLI (include spawn processo) | Converge a `+0,83%` mediano vs EMI; bias `+4 J` su run `< 1 s` |
| **PyJoules / Scaphandre** | CPU Intel RAPL / DRAM; NVML parziale | `/sys/class/powercap` o driver MSR | Lordo per processo/PID | PyJoules solo Linux; Scaphandre Win dismesso (2025) | Totale processo/container | Esclusi su Win11 (nessun binario Win) e **bloccati in Colab sandbox** |
| **PowerAPI / SmartWatts** | CPU/RAM Linux multi-tenant (`RAPL` + PMC) | Regressione auto-calibrante su PMC | Disaggregazione PMC | Ricalibrazione su deriva `> 2.0 W` | Per container Linux | Solo Linux bare-metal/server; assente su Win11 e Cloud |
| **EcoLogits (v0.12.0)** | Solo Cloud API (`cloud_server`) | Modello parametrico top-down + PUE | `not_applicable` | Range parametrico | Singola chiamata; lacune su open-weight HF/OR | Integrato in Tier 3; bias latenza `+0,71%` medio (max `+5,68%` su Gemini) |
| **ML.ENERGY / TokenPowerBench** | GPU datacenter multi-GPU / serving batch | Integrazione temporale + Prefill/Decode | Steady-state batching | Integrato *clean-room* in CasualWatt | `EDP`, $e_{\text{pre}}/e_{\text{dec}}$, Pareto 2D | Orientato a cluster datacenter |

### Tabella 8 — Verifica Quantitativa Cross-Strumento su Colab GPU T4 e Corpus MAEF (`360` prove)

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

### A.7.1 Campagna Comparativa Controllata Multi-Strumento su Windows 11 CPU e Cloud (8 Dicembre 2026)

Per estendere il confronto da un'analisi puramente GPU/Colab a una validazione end-to-end controllata sullo stesso silicio consumer (`Intel Core i9-13900HK`, Windows 11 `10.0.26300`, alimentazione AC, `cpu_idle = 99,2%`, `quiet_ready = True`), è stata eseguita una campagna dedicata della durata di `1h 47m` (`suite thesis`, $R=3$, `270` record locali con `0` errori e `72` chiamate Cloud di cui `67` riuscite e `5` fallite per errori transitori DNS/timeout). In fase di *probe* strutturale su Windows 11, **`pyJoules`** e **`PowerAPI/SmartWatts`** risultano esclusi per architettura OS (solo Linux), mentre **`Scaphandre`** risulta indisponibile per la dismissione dei pacchetti binari Windows avvenuta nel 2025.

### Tabella 9 — Confronto Empirico Diretto Multi-Strumento su Windows 11 CPU (`N=18` per modello e strumento, `270` record locali)

| Modello | Strumento | $E_{\text{gross}}$ (J) | $E_{\text{inc}}$ (J) | Idle \% | RAM\textsubscript{mod} (J) | Tot.+RAM / $E_{\text{inc}}$ | $\Delta E_{\text{gross}}$ vs CW (Med.) | $E_{\text{gross}}/\text{tok}$ (J) | Lat. (s) | Acc. \% | V / Q / X |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `functiongemma:270m` | **CasualWatt V4 (EMI)** | `20.11` | `18.94` *(16/18)* | `11.97` | — | — | `0.00%` (`0.00%`) | `0.501` | `0.73` | `0.0` | `13/3/2` |
| `functiongemma:270m` | **EnergiBridge v0.0.7 (MSR)** | `22.01` | — | — | — | — | `+12.10%` (`+7.89%`) | `0.548` | `0.73` | `0.0` | `n/a` |
| `functiongemma:270m` | **CodeCarbon 3.3.3 (`0.5 s`)** | `19.93` | — | — | `14.14` | `1.92×` | `-1.34%` (`-1.37%`) | `0.496` | `0.71` | `0.0` | `n/a` |
| `functiongemma:270m` | **CodeCarbon 3.3.3 (`15 s`)** | `19.93` | — | — | `14.08` | `1.92×` | `-1.09%` (`-1.01%`) | `0.496` | `0.70` | `0.0` | `n/a` |
| `functiongemma:270m` | **TokenPowerBench Eq. (1)** | `20.06` | — | — | — | — | `-0.29%` (`-0.26%`) | `0.500` | `0.73` | `0.0` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **CasualWatt V4 (EMI)** | `399.41` | `347.04` *(17/18)* | `11.36` | — | — | `0.00%` (`0.00%`) | `0.594` | `13.88` | `60.0` | `17/0/1` |
| `Qwen3-0.6B-Q6_K` | **EnergiBridge v0.0.7 (MSR)** | `398.59` | — | — | — | — | `-0.41%` (`+0.83%`) | `0.598` | `13.75` | `53.3` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **CodeCarbon 3.3.3 (`0.5 s`)** | `390.46` | — | — | `269.88` | `1.90×` | `-2.01%` (`+0.26%`) | `0.594` | `13.52` | `60.0` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **CodeCarbon 3.3.3 (`15 s`)** | `396.89` | — | — | `275.54` | `1.94×` | `-0.01%` (`-0.12%`) | `0.593` | `13.78` | `53.3` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **TokenPowerBench Eq. (1)** | `399.24` | — | — | — | — | `-0.04%` (`-0.02%`) | `0.594` | `13.88` | `60.0` | `n/a` |
| `llama3.2:3b` | **CasualWatt V4 (EMI)** | `433.19` | `403.97` *(17/18)* | `11.96` | — | — | `0.00%` (`0.00%`) | `1.886` | `15.18` | `40.0` | `17/0/1` |
| `llama3.2:3b` | **EnergiBridge v0.0.7 (MSR)** | `505.35` | — | — | — | — | `+27.50%` (`+0.83%`) | `1.926` | `17.59` | `40.0` | `n/a` |
| `llama3.2:3b` | **CodeCarbon 3.3.3 (`0.5 s`)** | `433.84` | — | — | `302.57` | `1.93×` | `-0.57%` (`+0.07%`) | `1.889` | `15.16` | `40.0` | `n/a` |
| `llama3.2:3b` | **CodeCarbon 3.3.3 (`15 s`)** | `411.40` | — | — | `287.37` | `1.89×` | `-2.34%` (`-0.20%`) | `1.874` | `14.37` | `40.0` | `n/a` |
| `llama3.2:3b` | **TokenPowerBench Eq. (1)** | `433.15` | — | — | — | — | `-0.01%` (`-0.01%`) | `1.886` | `15.18` | `40.0` | `n/a` |

Evidenze metrologiche principali della Tabella 9:
1. **Convergenza hardware sub-percentuale (EMI vs MSR vs CodeCarbon lordo vs TPB Eq. 1):** sul medesimo host Windows 11, **CasualWatt V4** (EMI) e **EnergiBridge v0.0.7** (MSR diretto) convergono con uno scarto mediano appaiato di appena **`+0,83%`** sia su `Qwen3-0.6B-Q6_K` (`-0,41%` medio) sia su `llama3.2:3b`. Lo scarto medio apparente del `+27,50%` su `llama3.2:3b` e del `+12,10%` (`+7,89%` mediano) su `functiongemma:270m` è interamente spiegato da due fattori fisici documentati: (i) il wrapper CLI di EnergiBridge ingloba lo spawn/teardown del processo worker Python (`~2,5–4,5 J` fissi, raddoppiando la lettura sui `0,16 s` di `maef_cr_001`: `8,04–8,83 J` contro `3,80–4,43 J`); (ii) una singola divergenza stocastica di Ollama in `maef_cr_005` r1 (`1024` token in `72,17 s` / `2067,3 J` nel run EnergiBridge contro `434` token in `28,68 s` / `818,3 J` nel run CasualWatt, ma con intensità specifiche allineate: `2,02` vs `1,89 J/tok`). Parallelamente, la chiusura trapezoidale **TokenPowerBench Eq. (1)** sulle tracce EMI converge a `CasualWatt V4` entro **`-0,01%` – `-0,29%`**, scomponendo le fasi in `Decode 88,9%–99,4%` vs `Prefill 0,6%–11,1%` (`llama3.2:3b`: `1,651 J/tok_out` vs `0,038 J/tok_in`, rapporto **`43×`**).
2. **Doppia inflazione di CodeCarbon 3.3.3 su Windows (`1,12×–1,14×` idle + `1,90×–1,94×` con euristica RAM):** a differenza di Colab GPU (`0,00 J` sui transitori brevi), su Windows CPU CodeCarbon 3.3.3 forza un *flush* al metodo `stop()`, ottenendo letture lorde CPU coerenti con CasualWatt EMI (`-0,01%` – `-2,34%` medio; `41/54` run sotto i `15 s`). Tuttavia, non sottraendo la baseline idle (`3,24–3,36 W`, pari all'**`11,36%–11,97%`** del lordo CPU) sovrastima il lavoro incrementale CPU di **`1,12×–1,14×`**, e vi somma un'euristica statica RAM non misurata di **`20,00 W` fissi** (`+67,6%–+70,4%` del lordo CPU), gonfiando l'energia totale attribuita al modello di **`1,90×–1,94×`** rispetto al reale consumo incrementale netto `E_inc`.
3. **Audit zero-overhead `baseline-v2` vs `baseline-legacy-v1`, Dual-ECPC e prova empirica di inversione di ranking:** sulle `54` prove CasualWatt, il Quality Gate (`CV <= 25%`, `Deriva <= 20%`) classifica **`47/54` (`87,0%`) `VALID`**, **`3/54` (`5,6%`) `QUALIFIED/uncertain`** e **`4/54` (`7,4%`) `UNAVAILABLE`**. L'audit parallelo `v2` vs `v1` dimostra che `baseline-v2` intercetta esattamente **`3` derive pre/post autentiche (`55,9%` su `functiongemma`, `59,4%` su `Qwen3` con bias latente di `-23,80 J`, `71,2%` su `llama3.2:3b`)** che il protocollo legacy solo-pre `v1` avrebbe accettato silenziosamente (`53/54` vs `50/54`). Per non invalidare l'intera metrica di efficienza per una singola deriva preservando al contempo il contratto *fail-closed*, lo schema **Dual-ECPC** mantiene $\text{ECPC}_{\text{net,strict}} = \texttt{null}$ e pubblica contestualmente $\text{ECPC}_{\text{net,avail}}$ sul sottoinsieme omogeneo verificabile (`14/15 = 93,3% >= 80%`, stato `QUALIFIED_PARTIAL`), confermando **`Qwen3-0.6B-Q6_K` (`605,17 J`, $\text{ECPC}_{\text{gross}}=665{,}64\text{ J}$, `60,0%` acc.)** superiore a **`llama3.2:3b` (`695,21 J`, $\text{ECPC}_{\text{gross}}=788{,}71\text{ J}$, `40,0%` acc.)**, mentre la frontiera **ML.ENERGY Pareto 2D** (priva di accuratezza) promuove unicamente `functiongemma:270m` (`0,0%` acc.). Affiancando la metrica separata $\bar{E}_{\text{correct}}$ (energia media delle sole risposte corrette), emerge inoltre una prova empirica diretta contro la sua sostituzione all'ECPC: `llama3.2:3b` ottiene $\bar{E}_{\text{corr,net}} = 224{,}90\text{ J}$ ($\bar{E}_{\text{corr,gross}}=254{,}57\text{ J}$) contro `345,16 J` (`404,38 J` lordi) di `Qwen3`, apparendo del `35%` più efficiente solo perché risolve i due task più brevi (`maef_cr_002`, `maef_cr_003`) sprecando centinaia di Joule sui task falliti (`maef_cr_005`: `728,05 J`; `maef_cr_007`: `210,37 J`).
4. **Verifica SweetSpot Eq. (5)–(6) e diagnosi di condizionamento numerico LOOCV:** sul Cloud Tier 2, il fit SweetSpot conferma una convergenza algebrica pressoché esatta anche in *leave-one-out cross-validation* (**`LOOCV MAPE = 0,0080%`** su `deepseek-chat` e **`0,00017%`** su `llama-3.1-8b`). Sul locale `Qwen3-0.6B` (8 punti distinti), il fit raggiunge `in-sample MAPE = 0,84%` e **`LOOCV MAPE = 7,41%`** (mediana `4,26%`) sul lordo (`31,99%` media / `6,01%` mediana sul netto). Su `llama3.2:3b` (`7` punti distinti), nonostante `in-sample MAPE = 1,34%`, la LOOCV non regolarizzata (`ridge_lambda = 0,0`) diverge (`>17.000%`) a causa di un dipolo di due punti distanti un solo token — `(n_in=88, n_out=129)` a `203,13 J` vs `(n_in=88, n_out=130)` a `224,86 J` (`+10,7%` da cache KV fredda in `rep 1`) — che rende mal condizionata la matrice polinomiale a 6 parametri, confermando la necessità di campionamento *length-sweep* ampio e regolarizzazione *ridge* per il Tier 4 su dataset ridotti.

### Tabella 10 — Confronto Multi-Strumento Cloud (`72` chiamate, `67` OK) e Paradosso dell'Attesa Client-Side

| Target Cloud | Tier CW | OK / Tot. | Acc. \% | $E_{\text{cloud}}$ CW (J) | EcoLogits (J) | Bias Lat. | ECPC (J) | Client CW\textsubscript{net} Med. [Mean] (J) | Client CC\textsubscript{cpu} Med. [Mean] (J) | Client CC\textsubscript{ram} Med. [Mean] (J) | Net CPE 10 W (J) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `deepseek/deepseek-chat` (OR) | Tier 2 | `18/18` | `80.0` | `$1755.60 \pm 838.56$` | `n/a` *(gap HF)* | `n/a` | `1900.27` | `0.48` [`3.94`] | `51.83` [`262.28`] | `327.05` [`1615.32`] | `97.86` |
| `llama-3.1-8b-instruct` (OR) | Tier 2 | `18/18` | `40.0` | `$637.13 \pm 303.16$` | `n/a` *(gap HF)* | `n/a` | `1653.02` | `0.24` [`0.53`] | `56.32` [`112.69`] | `322.08` [`684.53`] | `106.24` |
| `openai/gpt-4o-mini` (OR→OAI) | Tier 3 | `16/18` *(2 err)* | `40.0` | `$19.13 \pm 1.67$` | `19.13` | `+0.00%` | `39.08` | `0.20` [`-0.31`] | `36.62` [`32.34`] | `224.41` [`198.78`] | `91.20` |
| `gemini-3.5-flash-lite` (Google) | Tier 3 | `15/18` *(3 err)* | `76.9` | `$103.84 \pm 76.30$` | `103.84` | `+0.71%` | `69.50` | `1.01` [`0.22`] | `61.60` [`95.41`] | `385.87` [`576.39`] | `220.79` |

La Tabella 10 documenta tre risultati critici in ambito Cloud:
- **Paradosso dell'Attesa Client-Side (Client-Side Wait Paradox):** mentre il PC locale attende passivamente su socket HTTP la risposta del server remoto (`9,1–22,1 s` medi), **CasualWatt V4 EMI** rileva un consumo incrementale reale del client prossimo allo zero (mediana **`0,20–1,01 J`**; media `-0,31–+3,94 J`), laddove **CodeCarbon `0,5 s`** imputa alla chiamata Cloud **`36,6–61,6 J`** mediani di idle CPU più **`224,4–385,9 J`** mediani di RAM statica modellata (che esplodono fino a `909,5 J` CPU e `5600,4 J` RAM nelle repliche interessate da retry HTTP automatico).
- **Copertura Open-Weight e Bias di Latenza di EcoLogits 0.12.0:** sui modelli proprietari (`gpt-4o-mini`, `gemini-3.5-flash-lite`), il fallback canonico di CasualWatt V4 su EcoLogits 0.12.0 converge 1:1 (rilevando un bias di latenza nullo su `gpt-4o-mini` e del `+0,71%` medio / fino a `+5,68%` sui run rapidi di `gemini-3.5-flash-lite`, che consegue il **`100%` di conformità L1** e il `76,9%` di accuratezza); al contrario, sui modelli open-weight instradati via OpenRouter/HuggingFace (`deepseek-chat`, `llama-3.1-8b-instruct`), `EcoLogits 0.12.0` restituisce un oggetto privo dell'attributo `.energy`, lacuna coperta senza interruzioni dal **Tier 2 Roofline** di CasualWatt.
- **Conferma del Paradosso Rete-CPE:** i modelli volumetrici (`CT Fixed 2021`: `0,011–0,019 J`) restano 4–5 ordini di grandezza inferiori al modello temporale `Mytton CPE 10 W` (`91,2–220,8 J`), che in presenza di latenze elevate supera ampiamente l'energia server modellata sia di `gpt-4o-mini` (`91,2` vs `19,1 J`) sia di `gemini-3.5-flash-lite` (`220,8` vs `103,8 J`).

---

## A.8 Caso di Studio Neuro-Simbolico NCAS: Campagna Confermativa `held-out` (128 Run Certificati, `mudilab-oracle/2.3.0`)

A estensione della validazione su benchmark MAEF, la piattaforma **CasualWatt V4** (Windows 11 EMI, Intel Core i9-13900HK, protocollo `baseline_v2_pre_and_post`, profilo `real_world_desktop`: $\text{CV} \le 25\%$, $|\text{Deriva}| \le 20\%$, $\text{SNR} \ge 3$) è stata applicata al caso di studio neuro-simbolico **NCAS / MUDILab** su inferenza causale esatta in Reti Bayesiane (oracolo `mudilab-oracle/2.3.0` certificato in modo indipendente). La campagna confermativa del 13 dicembre 2026 valuta **`Qwen3.5-4B` (`Q4_K_M`, 4,2B)** su **`32` task `held-out` mai usati in fase di sviluppo** (`16` *Insurance*, `8` *Asia*, `8` *Sachs*, bilanciati sui `4` rami causali e su varianti *base* e *perturbate*) lungo **`4` configurazioni appaiate** (`128` run complessivi congelati in `docs/results/ncas_frozen_heldout_summary.json`).

Sul piano metrologico, **tutti i `128/128` run registrano `0` misure `UNAVAILABLE`**, ma la qualità metrologica va tenuta rigorosamente distinta dalla correttezza delle risposte: il gate `real_world_desktop` classifica **`101/128` (`78,9%`) misure `VALID`** e **`27/128` (`21,1%`) misure `UNCERTAIN`** (B3 Ollama `12`, B5 Ollama `10`, GBNF `3`, llguidance `2`) dovute a fluttuazioni o derive del fondo desktop Windows. Inoltre, il flag `--baseline-v2-full` utilizzato in campagna acquisisce entrambe le finestre di baseline pre e post (`128/128`), la deriva pre/post (`128/128`) e un **bound conservativo parziale di baseline** (`128/128`), senza costituire un budget completo di incertezza metrologica GUM (`incertezza standard complessiva = 0/128`, `bound conservativo complessivo = 0/128`).

### Tabella 11 — Campagna Confermativa NCAS `held-out` su `Qwen3.5-4B` (`N = 32` task per braccio, `128` run, Windows 11 EMI)

| Configurazione (Runtime / Strategia) | Corrette | Acc. % (IC Wilson 95%) | $E_{\text{gross}}$ (J) | $E_{\text{inc}}$ (J) | $\text{ECPC}_{\text{gross}}$ (J) | $\text{ECPC}_{\text{inc}}$ (J) | Lat. (s) | `VALID` | `UNCERTAIN` | `VALID`-only $E_{\text{gross}}$ / $E_{\text{inc}}$ (J) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Ollama B3** (*single-pass* JSON) | `28/32` | `87.50 [71.9, 95.0]` | `342.94` | `286.77` | `391.93` | `327.73` | `10.52` | `20/32` | `12/32` | `340.58 / 287.96` (`17/20`) |
| **Ollama B5** (*constrained + verifier*) | **`32/32`** | `100.00 [89.3, 100.0]` | `547.84` | `463.71` | `547.84` | `463.71` | `17.63` | `22/32` | `10/32` | `532.49 / 452.75` (`22/22`) |
| **llama-server GBNF B5** | `31/32` | `96.88 [84.3, 99.5]` | `568.81` | `490.16` | `587.16` | `505.97` | `18.29` | `29/32` | `3/32` | `555.38 / 482.66` (`28/29`) |
| **llama-server llguidance B5** | `31/32` | `96.88 [84.3, 99.5]` | `479.96` | `430.02` | `495.44` | `443.89` | `15.52` | `30/32` | `2/32` | `484.67 / 434.64` (`29/30`) |

Evidenze statistiche appaiate principali della Tabella 11 (`N = 32` coppie per confronto):
1. **Trade-off accuratezza–energia `Ollama B5` vs `Ollama B3`:** B5 corregge integralmente i `4` errori di B3 (`CF07`, `ASIA_COH05`, `SACHS_CF05`, `SACHS_CF04`) senza alcuna regressione (`4–0`), portando l'accuratezza dall'`87,50%` al `100,00%`; tuttavia, con $N=32$ il test esatto di McNemar fornisce **$p = 0{,}125$**, pertanto il guadagno di accuratezza è direzionalmente favorevole ma **non statisticamente significativo** alla soglia $\alpha = 0{,}05$. Sul fronte dei costi, invece, l'aggravio della pipeline verificata B5 è altamente significativo (Wilcoxon appaiato): **`+59,75%` su $E_{\text{gross}}$** ($p = 1{,}11 \cdot 10^{-6}$), **`+61,70%` su $E_{\text{inc}}$** ($p = 1{,}11 \cdot 10^{-6}$) e **`+67,58%` sulla latenza** ($p = 1{,}01 \cdot 10^{-6}$), pienamente confermato sull'intersezione strettamente `VALID` ($n = 15$ coppie: $E_{\text{gross}}$ $+61{,}29\%$, $E_{\text{inc}}$ $+63{,}04\%$, $p = 1{,}22 \cdot 10^{-4}$).
2. **Backend grammaticale `llama-server llguidance` vs `GBNF` (entrambi B5):** a parità esatta di accuratezza (`31/32` = `96,88%`, McNemar $p = 1{,}0$, medesimo residuo su `SACHS_CF04` perturbato), `llguidance` riduce in modo altamente significativo l'energia lorda (**`-15,62%`**, `479,96` vs `568,81 J`, Wilcoxon $p = 1{,}38 \cdot 10^{-5}$) e la latenza (**`-15,15%`**, `15,52` vs `18,29 s`, Wilcoxon $p = 4{,}42 \cdot 10^{-6}$); sull'energia incrementale netta la riduzione media è del **`-12,27%`** (`430,02` vs `490,16 J`), ma il test di Wilcoxon appaiato restituisce **$p = 0{,}0837$** (non significativo a $\alpha = 0{,}05$; analogo andamento sull'intersezione `VALID` di $n = 27$ coppie: $E_{\text{gross}}$ $-9{,}50\%$, $p = 1{,}04 \cdot 10^{-4}$; latenza $-8{,}72\%$, $p = 2{,}76 \cdot 10^{-5}$; $E_{\text{inc}}$ $-7{,}56\%$, $p = 0{,}1904$).
3. **Confronto cross-runtime `llama-server llguidance B5` vs `Ollama B5`:** `llguidance` ottiene un risparmio significativo su energia lorda (**`-12,39%`**, $p = 0{,}00185$) e latenza (**`-11,98%`**, $p = 9{,}03 \cdot 10^{-4}$) con accuratezza statisticamente indistinguibile (`31/32` vs `32/32`, McNemar $p = 1{,}0$) e differenza non significativa sull'energia incrementale (`-7,27%`, $p = 0{,}543$). L'analisi integrale per suite, ramo causale, varianti perturbate e riproducibilità è dettagliata in `docs/ncas_relazione/Relazione_Completa_NCAS_Relatori_e_Tesi.md`, `docs/Capitolo_Tesi_MUDILab_Validita_e_Conclusioni.md` e `docs/Appendice_Tesi_MUDILab_Riproducibilita.md`.

> **Appendici dei Test, Protocolli e Riproducibilità:** L'inventario completo dei **`106` test automatici** di `casualwatt_core` (`casualwatt_core/tests/`), la specifica MAEF v1.0.1, i comandi CLI riproducibili, il dettaglio per-prompt dei `270` record locali e i registri di audit completi (`baseline-v2` vs `v1`, prospetto Dual-ECPC, SweetSpot LOOCV ed eventi Cloud) sono raccolti in **Appendice A** (`/docs/Appendice_Tesi_Test_e_Protocolli.md` e `.tex`). La suite separata di **`27` test automatici NCAS / MUDILab** (`mudilab_sut/tests/`), la certificazione multi-motore dell'oracolo e il protocollo di riproducibilità della campagna `held-out` sono documentati in `/docs/Appendice_Tesi_MUDILab_Riproducibilita.md` e `.tex`.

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

## B.4 Incommensurabilità Cloud Tier 2 vs Tier 3, Paradosso Rete-CPE, Attesa Client-Side e Pareto
- **Tier 2 (`634–1756 J`) vs Tier 3 (`19,1–103,8 J`):** il divario di oltre un ordine di grandezza riflette il passaggio da un modello Roofline fisico bottom-up (HBM/VRAM di `H100_SXM`, `PUE=1.2`, batch conservativo unitario) alle stime top-down EcoLogits con multiplexing implicito; inoltre, la campagna multi-strumento dimostra che `EcoLogits 0.12.0` non restituisce stime energetiche per modelli open-weight instradati via HuggingFace/OpenRouter (`deepseek-chat`, `llama-3.1-8b-instruct`), mentre il Tier 2 di CasualWatt ne garantisce la copertura completa (e blocca in `tier_5_unavailable` i modelli non censiti come `NVIDIA` / `Groq`).
- **Paradosso dell'Attesa Client-Side e Bias RAM di CodeCarbon:** sui carichi CPU Windows, CodeCarbon 3.3.3 coincide sul lordo CPU (`-0,01%` – `-2,34%`), ma inflaziona l'energia incrementale di `1,90×–1,94×` sommando `~11,4%–12,0%` di idle non sottratto e `20,00 W` fissi di RAM euristica; durante l'attesa di chiamate Cloud API, tale errore diviene macroscopico (`36,6–61,6 J` CPU + `224,4–385,9 J` RAM mediani contro `0,20–1,01 J` netti reali rilevati da CasualWatt EMI).
- **Paradosso Rete-CPE:** su payload reali (`405–795 B`, `0,9–4,3 kbps`), i modelli volumetrici restituiscono `< 0,29 J` (`aslan_2018` sovrastima `9,23×` rispetto a `carbon_trust_2021_fixed`), ma includendo la potenza statica di un router CPE da `10 W` (`Mytton 2024`) sulle latenze di streaming (`2,09–22,08 s`) l'energia di rete sale a `20,86–220,79 J` (eguagliando o superando il consumo server modellato di `gpt-4o-mini` e `gemini-3.5-flash-lite`).
- **Dual-ECPC, Pareto e limiti di ML.ENERGY e $\bar{E}_{\text{correct}}$:** `Qwen3-0.6B-Q6_K` è Pareto-ottimo in tutte le `5` partizioni locali appaiate e vince sull'$\text{ECPC}_{\text{net,avail}}$ anche nella campagna comparativa (`605,17 J` vs `695,21 J` di `llama3.2:3b` al `93,3%` di copertura netta). Al contrario, sia la frontiera 2D Latenza–Energia di ML.ENERGY (che promuove `functiongemma:270m` allo `0%` di accuratezza) sia la sola energia media delle risposte corrette $\bar{E}_{\text{correct}}$ (che invertirebbe il ranking premiando `llama3.2:3b` a `224,90 J` vs `345,16 J` di `Qwen3` ignorando il costo degli errori) dimostrano la necessità di contabilizzare integralmente al numeratore dell'ECPC l'energia dei tentativi falliti, relegando $\bar{E}_{\text{correct}}$ a solo indicatore diagnostico complementare.

- **Caso di studio neuro-simbolico NCAS (`held-out`, 128 run):** l'integrazione di CasualWatt V4 nel dominio di inferenza causale bayesiana evidenzia che il costo energetico della garanzia strutturale/semantica (`Ollama B5` vs `B3`: `+59,75%` $E_{\text{gross}}$, `+61,70%` $E_{\text{inc}}$, $p = 1{,}11\cdot 10^{-6}$) è reale e misurabile anche quando il guadagno di accuratezza (`32/32` vs `28/32`, McNemar $p = 0{,}125$) richiede campioni più ampi per raggiungere significatività statistica. Parallelamente, il backend grammaticale `llguidance` abbatte in modo significativo latenza (`-15,15%`) ed energia lorda (`-15,62%`) rispetto a `GBNF` a parità di accuratezza (`31/32`), mentre la non significatività del confronto su $E_{\text{inc}}$ ($p = 0{,}0837$) conferma la necessità di accompagnare sempre le medie energetiche con il filtro di qualità `VALID` (`101/128`) vs `UNCERTAIN` (`27/128`) e con l'intervallo di deriva pre/post.

## B.5 Minacce alla Validità
- **Interne:** assenza taratura esterna GUM $k=1$ (inclusa la campagna NCAS, dove `--baseline-v2-full` fornisce baseline pre/post, deriva e bound conservativo parziale di baseline `128/128`, ma non un budget completo GUM `0/128`); profilo Windows *Bilanciato* e Live USB non quiescente (che producono `27/128` misure `UNCERTAIN` nella campagna NCAS con profilo `real_world_desktop`); coesistenza di due profili di soglia (`strict` `CV<=10%/Deriva<=15%` vs `real_world_desktop` `CV<=25%/Deriva<=20%`), esplicitamente separati per evitare confronti impropri; non-determinismo residuo di Ollama su CPU anche a $T=0{,}0$ (es. `maef_cr_005` r1 nel run EnergiBridge: `1024` vs `434` token); overhead di spawn CLI (`~2,5–4,5 J`) nei wrapper esterni sub-secondo; instabilità numerica LOOCV di SweetSpot Eq. (5) senza regolarizzazione *ridge* su dataset piccoli con punti quasi coincidenti (`llama3.2:3b`); ereditarietà dell'etichetta host nei export Cloud preliminari (corretta in Tabella 5).
- **Esterne:** piattaforma single-socket consumer (i9-13900HK) e GPU T4 vs nodi H100/B200 con *continuous batching*; dimensione campionaria confermativa NCAS ($N=32$ task `held-out` per braccio su un singolo modello `Qwen3.5-4B` `Q4_K_M`, sufficiente per rilevare gli effetti energetici ma sottodimensionata per McNemar su scarti di accuratezza di 4 task); indisponibilità di binari Windows per `Scaphandre` (dismesso nel 2025) ed esclusione OS di `pyJoules`/`PowerAPI` su Windows 11.
- **Di costrutto:** opacità multi-tenant Cloud (inclusi `5/72` errori transitori DNS/timeout nella campagna comparativa e spike di attesa client durante i retry HTTP automatici, gestiti riportando sia mediana sia media) e byte applicativi UTF-8 al netto degli header TLS/TCP/IP.

---

# Capitolo C — Conclusioni e Sviluppi Futuri

1. **Sintesi alle Domande di Ricerca:** CasualWatt V4 dimostra sperimentalmente la cross-validazione multi-sensore su silicio condiviso (Windows EMI vs Linux RAPL entro `±5%` e `-0,88%` in Fase 2; Windows EMI vs EnergiBridge MSR a **`+0,83%` mediano**; chiusura TokenPowerBench Eq. 1 entro **`-0,01%` – `-0,29%`**), la conservazione telescopica esatta su 5 fasi ($\Delta_{\text{tel}}=0{,}0\text{ J}$), l'intercettazione *fail-closed* delle derive pre/post ignorate da `baseline-legacy-v1` (`3` derive `55,9%–71,2%` nella campagna comparativa), lo schema **Dual-ECPC** (Strict `100%` + Available-Subset omogeneo `>= 80%`) con separazione esplicita di $\bar{E}_{\text{correct}}$ per prevenire inversioni di ranking (`Qwen3-0.6B-Q6_K` vincitore a `605,17 J` vs `695,21 J` di `llama3.2:3b`), l'abbattimento dell'overhead sotto lo `0,3%` a $N=100$, la penalità energetica della decodifica stocastica (`+30,8%–+55,3%` ECPC), la coerenza matematica con SweetSpot Eq. (5) (`LOOCV MAPE 0,0002%–0,0080%` sul Tier 2, `7,41%` su `Qwen3` lordo, evidenziando la necessità di *ridge* su griglie ridotte), il superamento della zona cieca GPU (`0,00 J`) e della doppia inflazione CPU/RAM (`1,90×–1,94×` locale e `260–447 J` mediani in attesa Cloud) di CodeCarbon, la copertura analitica Tier 2 dei modelli open-weight non gestiti da EcoLogits 0.12.0, e la trasferibilità metrologica nel caso di studio neuro-simbolico **NCAS `held-out`** (`128` run, `101` `VALID` / `27` `UNCERTAIN` / `0` `UNAVAILABLE`), dove il vincolo grammaticale + verifica semantica `B5` azzera gli errori (`32/32` vs `28/32`, McNemar $p=0{,}125$) al costo di `+59,75%` $E_{\text{gross}}$ (`+61,70%` $E_{\text{inc}}$) e `llguidance` riduce $E_{\text{gross}}$ (`-15,62%`, $p=1{,}38\cdot 10^{-5}$) e latenza (`-15,15%`, $p=4{,}42\cdot 10^{-6}$) rispetto a `GBNF` a parità di accuratezza (`31/32`).
2. **Raccomandazioni Operative:** usare sempre `baseline-v2` simmetrica senza *clamping* a zero dichiarando esplicitamente il profilo di soglia (`strict` vs `real_world_desktop`) e il rapporto `VALID`/`UNCERTAIN`/`UNAVAILABLE`; disaccoppiare i tracker client-side dai retry HTTP e riportare la mediana accanto alla media in ambito Cloud; mantenere i modelli locali *warm* per sessioni multi-richiesta; impostare $T=0{,}0$ per task strutturati/estrattivi; applicare regolarizzazione *ridge* + *length-sweep* nei fit Tier 4; preferire SLM locali Pareto-ottimali (`Qwen3-0.6B-Q6_K`) e, nelle pipeline neuro-simboliche vincolate, adottare motori grammaticali compilati (`llguidance`) rispetto a parser GBNF tradizionali.
3. **Sviluppi Futuri:** (i) taratura esterna con wattmetro AC $\ge 1\text{ kHz}$ per qualifica GUM Type B completa; (ii) benchmark su GPU datacenter H100/L40S con `vLLM` sotto *continuous batching* per calibrare il Tier 1; (iii) micro-batching di solo prefill oltre `1 s` su NVML e campagne *length-sweep* regolarizzate per SweetSpot Tier 4; (iv) telemetria di rete *wire-level* su socket e caratterizzazione empirica di router CPE FTTH/Wi-Fi; (v) estensione del confronto multi-strumento su Linux bare-metal con `pyJoules`, `Scaphandre` e `PowerAPI/SmartWatts`; (vi) ampliamento della campagna confermativa NCAS `held-out` ($N \ge 100$ task e più famiglie di modelli) per aumentare la potenza statistica sui test di accuratezza appaiata (McNemar) e sull'energia incrementale netta.
