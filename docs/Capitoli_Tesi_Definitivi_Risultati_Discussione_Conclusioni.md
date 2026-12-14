# CasualWatt — Capitoli Definitivi e Tabelle per la Tesi (Risultati Sperimentali, Analisi e Discussione, Conclusioni)

> **Stato del documento:** Versione definitiva coordinata al codice **CasualWatt** (incluso il modulo di stima del trasporto di rete) e ai pacchetti LaTeX (`/docs/tabelle_tesi_casualwatt_definitive.tex`, `/docs/Capitoli_Tesi_Definitivi_Risultati_Discussione_Conclusioni.tex`, `/docs/Appendice_Tesi_Test_e_Protocolli.tex` e `/docs/Glossario_Tesi_CasualWatt_NCAS.tex`).  
> **Principio di tracciabilità metrologica:** Tutti i valori numerici derivano dai file JSON originali raccolti sul campo tra il 5 e il 13 dicembre 2026 senza alterazioni o troncamenti a zero, mantenendo rigorosamente separati i domini fisici (`cpu_package` EMI, `cpu_package` RAPL, `gpu_board` NVML, `cloud_server` Tier 2 Roofline, `cloud_server` Tier 3 EcoLogits, `network`).

---

# Capitolo A — Risultati Sperimentali della Campagna Multi-Ambiente, Fase 2, Cloud, Rete e Caso di Studio NCAS

Il presente capitolo espone in forma integrale i risultati empirici acquisiti con la piattaforma **CasualWatt** su un corpus principale di **`910` esecuzioni di inferenza**, integrato da una campagna dedicata di **validazione comparativa multi-strumento da `342` record (`270` locali CPU + `72` Cloud)** e dalla **campagna confermativa neuro-simbolica NCAS `held-out` da `128` run certificati** (**`1380` valutazioni complessive**):
- **`360` prove appaiate tri-ambiente (`T = 0.0`)** su Windows 11 EMI (`144`), Linux Mint Live RAPL (`144`) e Google Colab NVIDIA Tesla T4 NVML (`72`);
- **`450` prove estese su Windows 11 (`WIN-DEC06`, `330` run incluse `30` chiamate Groq fallite `404`; `WIN-DEC05`, `120` run incluse `30` chiamate Gemini 3.5 Flash Lite)**;
- **`16` sessioni complete a 5 fasi + `8` burst da $N=10$ richieste (`80` chiamate consecutive)** tra Windows 11 EMI e Linux Live RAPL (**Fase 2**);
- **`30` prove di sensibilità stocastica (`T = 0.7`, `--suite quick`)** su Windows 11 EMI;
- **`54` chiamate Cloud API reali riuscite (`54/54` OK, `0` errori) su OpenRouter** suddivise tra **Tier 2 Roofline analitico** (`36` run) e **Tier 3 EcoLogits** (`18` run), integrate dalla valutazione del **modello energetico di rete (`Network Energy Model`)** sui `73` payload HTTP reali completati (`54` OpenRouter + `19` Gemini);
- **`342` record della campagna comparativa controllata multi-strumento (8 dicembre 2026, `1h 47m`)** su Windows 11 quiescente (`cpu_idle = 99,2%`, Intel Core i9-13900HK) e Cloud API reali, confrontando fianco a fianco **CasualWatt** (EMI), **EnergiBridge v0.0.7** (MSR), **CodeCarbon 3.3.3** (`0,5 s` e `15 s`), **TokenPowerBench Eq. (1)**, **EcoLogits 0.12.0**, **SweetSpot Eq. (5)–(6)**, **ML.ENERGY Pareto** e **Network Energy Model**;
- **`128` run della campagna confermativa neuro-simbolica NCAS `held-out` (13 dicembre 2026, `mudilab-oracle/2.3.0`)** su `Qwen3.5-4B` (`Q4_K_M`) con Windows 11 EMI (`baseline_v2_pre_and_post`, profilo `real_world_desktop`), appaiando `Ollama B3`, `Ollama B5`, `llama-server GBNF B5` e `llama-server llguidance B5` su `32` task `held-out` mai usati in sviluppo.

---

## A.1 Definizione Operativa di Stabilità (`VALID` / *Stabile / Valido*) e Nota Metrologica Unica

L'analisi dei log grezzi preliminari ha evidenziato una distorsione dovuta alla sovrapposizione tra **certificazione metrologica dello strumento** e **stabilità operativa della singola prova**. I contatori hardware integrati (`emi-counter`, `rapl`, `nvml-energy`) sono privi di taratura esterna riferibile secondo la guida **JCGM 100:2008 (GUM, $k=1$)** (`qualified_for_gum = False`). Propagando tale assenza nel verdetto di ogni singola prova, il tasso nominale scendeva artificialmente allo **`0,0%`** (`0/144` Windows, `0/144` Linux, `0/72` Colab).

Nella formulazione definitiva adottata in **CasualWatt** e nella presente tesi, l'assenza di certificazione GUM viene dichiarata **una sola volta** a livello metodologico e in nota alle tabelle, mentre ciascuna prova locale riceve il verdetto operativo **`VALID` (*Stabile / Valido*)** secondo **due profili di soglia esplicitamente distinti** per regime di misura:

- **Profilo rigoroso di laboratorio (`strict`, campagne MAEF tri-ambiente, Fase 2 e storiche 5–8 dic. 2026):**
  1. **`VALID` (*Stabile / Valido*):** assenza di errori hardware/runtime, continuità monotonica del contatore, durata sopra la risoluzione affidabile del sensore ($\Delta t \ge 0{,}15\text{ s}$ per EMI/RAPL; $\Delta t \ge 1{,}0\text{ s}$ per NVML), energia incrementale non negativa ($E_{\text{inc}} \ge 0$), variabilità basale $\text{CV} \le 10{,}0\%$ e deriva pre/post $\text{Deriva} \le 15{,}0\%$.
  2. **`INVALID` / `UNAVAILABLE`:** violazione di $\text{CV} > 10\%$, $\text{Deriva} > 15\%$, $E_{\text{inc}} < 0$ oppure esclusione *fail-closed* della sottrazione basale.
  3. **`INCONCLUSIVE`:** finestra temporale inferiore al limite minimo $\Delta t_{\min}$ del sensore.
  4. **`QUALIFIED` (`0%` `VALID` fisico):** stato permanente riservato a tutte le grandezze **modellate** (`cloud_server` Tier 2 e Tier 3, `network`).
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

## A.6 Campagna Cloud Reale (Tier 2 vs Tier 3) e Valutazione Energetica di Rete

La **Tabella 5** corregge l'export Cloud preliminare riattribuendo correttamente tutte le prove al dominio **`Cloud API (cloud_server)`** (anziché `Windows 11 — CPU`) e separando **Tier 2 Analytical Roofline (`PUE=1.2`)** da **Tier 3 EcoLogits**.

### Tabella 5 — Campagna Cloud Reale Partizionata per Tier (`54/54` OpenRouter + `19/30` Gemini, sempre `MODELLED`)

| Tier | Modello (Provider) | OK / Tot. | Acc. % (IC Wilson 95%) | Tok.\textsubscript{in/out} | Lat. (s) | $E_{\text{IT}}$ (J) | Pref. / Dec. (J) | $E_{\text{mod}} \pm \text{inv./u}$ (J) | ECPC (J) | Stato Qualità |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Tier 2** | `meta-llama/llama-3.1-8b-instruct` (OR) | `18/18` | `40.0 [19.8, 64.3]` | `81.3 / 164.3` | `2.09` | `528.428` | `5.043 / 629.071` | `$634.113 \pm 301.733$` | `1643.979` | `QUALIFIED` (`0% VALID`) |
| **Tier 2** | `deepseek/deepseek-chat` (OR, MoE FP8) | `18/18` | `73.3 [48.0, 89.1]` | `71.1 / 144.6` | `5.38` | `1185.670` | `148.294 / 1274.509` | `$1422.803 \pm 680.248$` | `1441.938` | `QUALIFIED` (`0% VALID`) |
| **Tier 3** | `openai/gpt-4o-mini` (OR→OpenAI) | `18/18` | `40.0 [19.8, 64.3]` | `70.3 / 98.2` | `2.47` | `n/a` | `n/a` | `$26.928 \pm 2.416$` | `38.950` | `QUALIFIED` (`0% VALID`) |
| **Tier 3** | `gemini-3.5-flash-lite` (Google API) | `19/30` *(11 HTTP 429)* | `89.5 [68.6, 97.1]` | `66.7 / 65.7` | `0.81` | `n/a` | `n/a` | `$64.123 \pm 47.280$` | `71.667` | `QUALIFIED` (`0% VALID`) |

### Tabella 6 — Valutazione Energetica di Rete sui Payload UTF-8 Reali Cloud (`domain = network`, `experimentally_validated = False`)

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
| **CasualWatt** | CPU (`emi`, `rapl`), GPU (`nvml`, `amdsmi`), Cloud (T1–T5), Rete | Contatori HW cumulativi + Roofline / EcoLogits / Power Model | `baseline-v2` pre/post (`CV <= 10%`, `Deriva <= 15%`) | *Fail-closed*, nessun *clamping* a `0`, GUM dichiarato | 5 fasi ($\Delta_{\text{tel}}=0$), $E_{\text{eff}}(N)$, MAEF `ECPC` + Pareto | Operativo su Win11, Linux Live, Colab T4 |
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
| `functiongemma:270m` | **CasualWatt (EMI)** | `20.11` | `18.94` *(16/18)* | `11.97` | — | — | `0.00%` (`0.00%`) | `0.501` | `0.73` | `0.0` | `13/3/2` |
| `functiongemma:270m` | **EnergiBridge v0.0.7 (MSR)** | `22.01` | — | — | — | — | `+12.10%` (`+7.89%`) | `0.548` | `0.73` | `0.0` | `n/a` |
| `functiongemma:270m` | **CodeCarbon 3.3.3 (`0.5 s`)** | `19.93` | — | — | `14.14` | `1.92×` | `-1.34%` (`-1.37%`) | `0.496` | `0.71` | `0.0` | `n/a` |
| `functiongemma:270m` | **CodeCarbon 3.3.3 (`15 s`)** | `19.93` | — | — | `14.08` | `1.92×` | `-1.09%` (`-1.01%`) | `0.496` | `0.70` | `0.0` | `n/a` |
| `functiongemma:270m` | **TokenPowerBench Eq. (1)** | `20.06` | — | — | — | — | `-0.29%` (`-0.26%`) | `0.500` | `0.73` | `0.0` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **CasualWatt (EMI)** | `399.41` | `347.04` *(17/18)* | `11.36` | — | — | `0.00%` (`0.00%`) | `0.594` | `13.88` | `60.0` | `17/0/1` |
| `Qwen3-0.6B-Q6_K` | **EnergiBridge v0.0.7 (MSR)** | `398.59` | — | — | — | — | `-0.41%` (`+0.83%`) | `0.598` | `13.75` | `53.3` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **CodeCarbon 3.3.3 (`0.5 s`)** | `390.46` | — | — | `269.88` | `1.90×` | `-2.01%` (`+0.26%`) | `0.594` | `13.52` | `60.0` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **CodeCarbon 3.3.3 (`15 s`)** | `396.89` | — | — | `275.54` | `1.94×` | `-0.01%` (`-0.12%`) | `0.593` | `13.78` | `53.3` | `n/a` |
| `Qwen3-0.6B-Q6_K` | **TokenPowerBench Eq. (1)** | `399.24` | — | — | — | — | `-0.04%` (`-0.02%`) | `0.594` | `13.88` | `60.0` | `n/a` |
| `llama3.2:3b` | **CasualWatt (EMI)** | `433.19` | `403.97` *(17/18)* | `11.96` | — | — | `0.00%` (`0.00%`) | `1.886` | `15.18` | `40.0` | `17/0/1` |
| `llama3.2:3b` | **EnergiBridge v0.0.7 (MSR)** | `505.35` | — | — | — | — | `+27.50%` (`+0.83%`) | `1.926` | `17.59` | `40.0` | `n/a` |
| `llama3.2:3b` | **CodeCarbon 3.3.3 (`0.5 s`)** | `433.84` | — | — | `302.57` | `1.93×` | `-0.57%` (`+0.07%`) | `1.889` | `15.16` | `40.0` | `n/a` |
| `llama3.2:3b` | **CodeCarbon 3.3.3 (`15 s`)** | `411.40` | — | — | `287.37` | `1.89×` | `-2.34%` (`-0.20%`) | `1.874` | `14.37` | `40.0` | `n/a` |
| `llama3.2:3b` | **TokenPowerBench Eq. (1)** | `433.15` | — | — | — | — | `-0.01%` (`-0.01%`) | `1.886` | `15.18` | `40.0` | `n/a` |

Evidenze metrologiche principali della Tabella 9:
1. **Convergenza hardware sub-percentuale (EMI vs MSR vs CodeCarbon lordo vs TPB Eq. 1):** sul medesimo host Windows 11, **CasualWatt** (EMI) e **EnergiBridge v0.0.7** (MSR diretto) convergono con uno scarto mediano appaiato di appena **`+0,83%`** sia su `Qwen3-0.6B-Q6_K` (`-0,41%` medio) sia su `llama3.2:3b`. Lo scarto medio apparente del `+27,50%` su `llama3.2:3b` e del `+12,10%` (`+7,89%` mediano) su `functiongemma:270m` è interamente spiegato da due fattori fisici documentati: (i) il wrapper CLI di EnergiBridge ingloba lo spawn/teardown del processo worker Python (`~2,5–4,5 J` fissi, raddoppiando la lettura sui `0,16 s` di `maef_cr_001`: `8,04–8,83 J` contro `3,80–4,43 J`); (ii) una singola divergenza stocastica di Ollama in `maef_cr_005` r1 (`1024` token in `72,17 s` / `2067,3 J` nel run EnergiBridge contro `434` token in `28,68 s` / `818,3 J` nel run CasualWatt, ma con intensità specifiche allineate: `2,02` vs `1,89 J/tok`). Parallelamente, la chiusura trapezoidale **TokenPowerBench Eq. (1)** sulle tracce EMI converge a `CasualWatt` entro **`-0,01%` – `-0,29%`**, scomponendo le fasi in `Decode 88,9%–99,4%` vs `Prefill 0,6%–11,1%` (`llama3.2:3b`: `1,651 J/tok_out` vs `0,038 J/tok_in`, rapporto **`43×`**).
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
- **Paradosso dell'Attesa Client-Side (Client-Side Wait Paradox):** mentre il PC locale attende passivamente su socket HTTP la risposta del server remoto (`9,1–22,1 s` medi), **CasualWatt EMI** rileva un consumo incrementale reale del client prossimo allo zero (mediana **`0,20–1,01 J`**; media `-0,31–+3,94 J`), laddove **CodeCarbon `0,5 s`** imputa alla chiamata Cloud **`36,6–61,6 J`** mediani di idle CPU più **`224,4–385,9 J`** mediani di RAM statica modellata (che esplodono fino a `909,5 J` CPU e `5600,4 J` RAM nelle repliche interessate da retry HTTP automatico).
- **Copertura Open-Weight e Bias di Latenza di EcoLogits 0.12.0:** sui modelli proprietari (`gpt-4o-mini`, `gemini-3.5-flash-lite`), il fallback canonico di CasualWatt su EcoLogits 0.12.0 converge 1:1 (rilevando un bias di latenza nullo su `gpt-4o-mini` e del `+0,71%` medio / fino a `+5,68%` sui run rapidi di `gemini-3.5-flash-lite`, che consegue il **`100%` di conformità L1** e il `76,9%` di accuratezza); al contrario, sui modelli open-weight instradati via OpenRouter/HuggingFace (`deepseek-chat`, `llama-3.1-8b-instruct`), `EcoLogits 0.12.0` restituisce un oggetto privo dell'attributo `.energy`, lacuna coperta senza interruzioni dal **Tier 2 Roofline** di CasualWatt.
- **Conferma del Paradosso Rete-CPE:** i modelli volumetrici (`CT Fixed 2021`: `0,011–0,019 J`) restano 4–5 ordini di grandezza inferiori al modello temporale `Mytton CPE 10 W` (`91,2–220,8 J`), che in presenza di latenze elevate supera ampiamente l'energia server modellata sia di `gpt-4o-mini` (`91,2` vs `19,1 J`) sia di `gemini-3.5-flash-lite` (`220,8` vs `103,8 J`).

---

## A.8 Caso di Studio Neuro-Simbolico NCAS: Campagna Confermativa `held-out` (128 Run Certificati, `mudilab-oracle/2.3.0`)

A estensione della validazione su benchmark MAEF, la piattaforma **CasualWatt** (Windows 11 EMI, Intel Core i9-13900HK, protocollo `baseline_v2_pre_and_post`, profilo `real_world_desktop`: $\text{CV} \le 25\%$, $|\text{Deriva}| \le 20\%$, $\text{SNR} \ge 3$) è stata applicata al caso di studio neuro-simbolico **NCAS / MUDILab** su inferenza causale esatta in Reti Bayesiane (oracolo `mudilab-oracle/2.3.0` certificato in modo indipendente). La campagna confermativa del 13 dicembre 2026 valuta **`Qwen3.5-4B` (`Q4_K_M`, 4,2B)** su **`32` task `held-out` mai usati in fase di sviluppo** (`16` *Insurance*, `8` *Asia*, `8` *Sachs*, bilanciati sui `4` rami causali e su varianti *base* e *perturbate*) lungo **`4` configurazioni appaiate** (`128` run complessivi congelati in `docs/results/ncas_frozen_heldout_summary.json`).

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

### A.8.1 Estensione di Generalizzazione Cross-Dominio NCAS: SCM Continui e Vincoli SMT (144 Run Hardware)

Per verificare sperimentalmente se l'architettura neuro-simbolica **`B5`** generalizzi oltre le reti bayesiane discrete `.bif`, il 14 dicembre 2026 è stata condotta una campagna di generalizzazione cross-dominio sullo stesso modello locale **`Qwen3.5-4B` (`Q4_K_M`)** tramite `llama-server` (`llamacpp`) e ponte hardware **CasualWatt** (Windows 11 EMI v2, `cpu_package`, **`0/144 UNAVAILABLE`**, **`135/144 = 93,8% VALID`**, `9/144 UNCERTAIN`) su due nuovi domini formali dotati di oracoli deterministici indipendenti e varianti anti-memorizzazione (`docs/results/ncas_gen_scm_continuous_all_qwen35_4b.json` e `docs/results/ncas_gen_smt_constraints_all_qwen35_4b.json`):
- **SCM Continui (`scm_continuous_24`, oracolo `ncas-scm-oracle/1.0.0`, `24` task = `12` base + `12` parametri perturbati; `8` `dev` + `16` `held-out`):** inferenza su Modelli Causali Strutturali continui non lineari (osservazione, interventi `do(X=x)`, coerenza/soglie e controfattuali esatti *Abduction–Action–Prediction* di Pearl Rung 3).
- **Vincoli Logico-Aritmetici SMT (`smt_constraints_24`, oracolo `ncas-smt-oracle/1.0.0`, `24` task = `12` base + `12` varianti isomorfe alpha-renamed/riscalate; `8` `dev` + `16` `held-out`):** formalizzazione da zero di variabili, vincoli (`linear`, `implies`, `and`, `or`, `xor`, `all_different`) e obiettivi (`check_sat`, `find_model`, `optimize`, `verify_assignment`) risolti e verificati formalmente da solver SMT esatto (`stdlib_smt_exact`).

#### Tabella 11b — Campagna di Generalizzazione Cross-Dominio NCAS su `Qwen3.5-4B` (`llama-server`, Windows 11 EMI `cpu_package`, `N = 24` task/braccio, `144` run)

| Suite / Dominio | Strategia | Corrette | Acc. % (IC Wilson 95%) | Base / Anti-Mem. | $E_{\text{gross}}$ (J) | $E_{\text{inc}}$ (J) | $\text{ECPC}_{\text{gross}}$ (J) | $\text{ECPC}_{\text{inc}}$ (J) | Lat. (s) | Repair | `VALID` |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **SCM Continui** (`24` task) | **`C0`** (*direct LLM*) | `2/24` | `8.3 [2.3, 25.8]` | `1/12` / `1/12` | `1.730,03` | `1.352,88` | `20.760,39` | `16.234,60` | `59,27` | `0` | `20/24` |
| **SCM Continui** (`24` task) | **`B3`** (*single-pass*) | `22/24` | `91.7 [74.2, 97.7]` | `11/12` / `11/12` | `443,64` | `366,01` | `483,97` | `399,28` | `14,78` | `0` | `22/24` |
| **SCM Continui** (`24` task) | **`B5`** (*constrained+ver.*) | **`24/24`** | **`100.0 [86.2, 100.0]`** | **`12/12` / `12/12`** | **`407,30`** | **`326,20`** | **`407,30`** | **`326,20`** | **`13,45`** | `0` | **`24/24`** |
| **Vincoli SMT** (`24` task) | **`C0`** (*direct LLM*) | `11/24` | `45.8 [27.9, 64.9]` | `6/12` / `5/12` | `138,27` | `112,69` | `301,67` | `245,87` | `4,28` | `0` | `23/24` |
| **Vincoli SMT** (`24` task) | **`B3`** (*single-pass*) | `0/24` | `0.0 [0.0, 13.8]` | `0/12` / `0/12` | `1.142,21` | `923,31` | $\infty$ | $\infty$ | `37,53` | `0` | `23/24` |
| **Vincoli SMT** (`24` task) | **`B5`** (*constrained+ver.*) | **`23/24`** | **`95.8 [79.8, 99.3]`** | **`11/12` / `12/12`** | `1.240,07` | `997,25` | `1.293,99` | `1.040,61` | `41,73` | `2` | `23/24` |

Evidenze statistiche appaiate principali della Tabella 11b (`N = 24` coppie per suite):
1. **SCM Continui — superiorità simultanea in accuratezza ed energia:** `B5` raggiunge **`24/24` (`100,0%`, `16/16` su `held-out`, `12/12` base + `12/12` perturbati, `0` repair, `24/24 VALID`)** contro `2/24` (`8,3%`) di `C0` (McNemar esatto `22–0`, **$p < 10^{-6}$**), riducendo contestualmente $E_{\text{gross}}$ del **`-76,46%`** (Wilcoxon $p = 1{,}94 \cdot 10^{-5}$), $E_{\text{inc}}$ del **`-75,89%`** e la latenza del **`-77,30%`**, per un abbattimento dell'ECPC di **`51,0×`** (`20.760,4 J → 407,3 J`). Rispetto a `B3` (`22/24`, `2` `mapping_error`), `B5` azzera gli errori (`2–0`, McNemar $p = 0{,}50$) senza aggravio energetico (`-8,19%` $E_{\text{gross}}$, Wilcoxon $p = 0{,}338$; ECPC `-15,8%`).
2. **Vincoli SMT — indispensabilità della decodifica vincolata + verifica semantica:** senza vincolo grammaticale e invarianti, `B3` collassa a **`0/24` (`0,0%`)** (`23` `solver_execution_error`, `1` `constraint_violation_error`, ECPC $\infty$ pur spendendo `1.142,2 J/query`). Al contrario, `B5` raggiunge **`23/24` (`95,8%`, `15/16` `held-out`, `12/12` isomorfe anti-memorizzazione)** superando significativamente sia `C0` (`11/24 = 45,8%`, McNemar `12–0`, **$p = 0{,}000488$**) sia `B3` (`0/24`, McNemar `23–0`, **$p < 10^{-6}$**), a parità statistica di energia rispetto a `B3` (`+8,57%`, Wilcoxon $p = 0{,}966$). I `2` micro-repair attivati su vincoli disgiuntivi `OR` (`smt_05_base`, `smt_12_base`) sono entrambi recuperati; l'unico errore residuo reale è un `constraint_violation_error` sul vincolo `XOR` in `smt_09_base` (mentre il gemello isomorfo `smt_09_iso` riesce al primo tentativo). Complessivamente, sui 2 nuovi domini `B5` consegue **`47/48` (`97,9%`, IC Wilson `[89,1%, 99,6%]`)**, con **`24/24` (`100,0%`)** sulle varianti anti-memorizzazione.

> **Appendici dei Test, Protocolli e Riproducibilità:** L'inventario completo dei **`106` test automatici** di `casualwatt_core` (`casualwatt_core/tests/`), la specifica MAEF v1.0.1, i comandi CLI riproducibili, il dettaglio per-prompt dei `270` record locali e i registri di audit completi (`baseline-v2` vs `v1`, prospetto Dual-ECPC, SweetSpot LOOCV ed eventi Cloud) sono raccolti in **Appendice A** (`/docs/Appendice_Tesi_Test_e_Protocolli.md` e `.tex`). La suite separata di **`42` test automatici NCAS / MUDILab** (`27` nucleo BIF certificato + `15` estensioni SCM/SMT in `mudilab_sut/tests/`), la certificazione multi-motore dell'oracolo e il protocollo di riproducibilità delle campagne `held-out` e cross-dominio sono documentati in `/docs/Appendice_Tesi_MUDILab_Riproducibilita.md` e `.tex`.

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

- **Caso di studio neuro-simbolico NCAS (`held-out` BIF `128` run + generalizzazione SCM/SMT `144` run):** l'integrazione di CasualWatt su reti bayesiane evidenzia che il costo energetico della garanzia strutturale/semantica (`Ollama B5` vs `B3`: `+59,75%` $E_{\text{gross}}$, `+61,70%` $E_{\text{inc}}$, $p = 1{,}11\cdot 10^{-6}$) è reale e misurabile anche quando il guadagno di accuratezza (`32/32` vs `28/32`, McNemar $p = 0{,}125$) richiede campioni più ampi per la significatività statistica, mentre `llguidance` abbatte latenza (`-15,15%`) ed energia lorda (`-15,62%`) rispetto a `GBNF` a parità di accuratezza (`31/32`). L'estensione cross-dominio su **SCM continui** (`24/24` vs `2/24` `C0`, McNemar $p < 10^{-6}$, ECPC `-51,0×`) e **vincoli SMT** (`23/24` vs `11/24` `C0`, $p = 0{,}000488$, e vs `0/24` `B3`, $p < 10^{-6}$, `135/144` `VALID`) dimostra infine due regimi distinti: nei compiti numerici continui (SCM), `B5` migliora drasticamente sia l'accuratezza sia l'energia rispetto al ragionamento diretto `C0` (`-76,46%` $E_{\text{gross}}$); nei compiti di sintesi di specifiche formali (SMT), `B5` richiede più energia di una risposta diretta errata (`C0`, ~26 token), ma trasforma uno `0%` inutilizzabile della pipeline non vincolata `B3` nel `95,8%` di soluzioni formalmente verificate allo stesso costo energetico di `B3` ($p = 0{,}966$).

## B.5 Minacce alla Validità
- **Interne:** assenza taratura esterna GUM $k=1$ (inclusa la campagna NCAS, dove `--baseline-v2-full` fornisce baseline pre/post, deriva e bound conservativo parziale di baseline `128/128`, ma non un budget completo GUM `0/128`); profilo Windows *Bilanciato* e Live USB non quiescente (che producono `27/128` misure `UNCERTAIN` nella campagna NCAS BIF e `9/144` nella campagna SCM/SMT con profilo `real_world_desktop`); coesistenza di due profili di soglia (`strict` `CV<=10%/Deriva<=15%` vs `real_world_desktop` `CV<=25%/Deriva<=20%`), esplicitamente separati per evitare confronti impropri; non-determinismo residuo di Ollama su CPU anche a $T=0{,}0$ (es. `maef_cr_005` r1 nel run EnergiBridge: `1024` vs `434` token); overhead di spawn CLI (`~2,5–4,5 J`) nei wrapper esterni sub-secondo; instabilità numerica LOOCV di SweetSpot Eq. (5) senza regolarizzazione *ridge* su dataset piccoli con punti quasi coincidenti (`llama3.2:3b`); ereditarietà dell'etichetta host nei export Cloud preliminari (corretta in Tabella 5).
- **Esterne:** piattaforma single-socket consumer (i9-13900HK) e GPU T4 vs nodi H100/B200 con *continuous batching*; sebbene l'estensione su SCM continui (`24` task) e vincoli SMT (`24` task) superi il confinamento alle sole reti bayesiane discrete, tutte le campagne confermative NCAS (`128` run BIF `held-out` + `144` run SCM/SMT) insistono su un singolo SLM locale (`Qwen3.5-4B` `Q4_K_M`) e su taglie campionarie contenute (`N=32` su BIF `held-out`, `N=24` per suite SCM/SMT); indisponibilità di binari Windows per `Scaphandre` (dismesso nel 2025) ed esclusione OS di `pyJoules`/`PowerAPI` su Windows 11.
- **Di costrutto:** opacità multi-tenant Cloud (inclusi `5/72` errori transitori DNS/timeout nella campagna comparativa e spike di attesa client durante i retry HTTP automatici, gestiti riportando sia mediana sia media) e byte applicativi UTF-8 al netto degli header TLS/TCP/IP.

## B.6 Validazione degli Strumenti, Contributo Scientifico e Limiti di Generalizzazione

Per inquadrare con rigore il valore scientifico dei risultati presentati in questa tesi è necessario mantenere una distinzione metodologica netta tra **validazione sperimentale dei risultati entro un protocollo definito** e **validità universale dello strumento in ogni condizione d'uso**. Alla luce delle evidenze raccolte, sia **CasualWatt** sia **NCAS** risultano *sperimentalmente validati nel rispettivo perimetro di prova*, ma non sarebbe scientificamente corretto presentarli come strumenti universalmente certificati o generalizzabili senza qualificazione a qualunque hardware, modello linguistico o dominio applicativo.

### B.6.1 CasualWatt: perimetro di validazione sperimentale e limiti di riferibilità

Nel perimetro effettivamente testato, **CasualWatt** dispone di una validazione sperimentale ampia e documentata:
- **`360` prove appaiate** su tre ambienti fisici e software eterogenei (Windows 11 EMI, Linux RAPL e Google Colab NVIDIA T4 NVML);
- **`342` record di confronto controllato multi-strumento** contro strumenti e metodologie di riferimento (`EnergiBridge`, `CodeCarbon`, `TokenPowerBench`, `EcoLogits`, `SweetSpot`, `ML.ENERGY`);
- **cross-validazione strumentale su silicio condiviso** (Windows EMI vs Linux RAPL e Windows EMI vs EnergiBridge MSR), verifica esatta della conservazione energetica nella decomposizione in cinque fasi ($\Delta_{\text{tel}} = 0{,}0\text{ J}$), protocollo simmetrico di baseline pre/post (`baseline-v2`), analisi della deriva e classificazione esplicita della qualità di ogni singola prova (`VALID`, `UNCERTAIN`, `INCONCLUSIVE`, `UNAVAILABLE`, `QUALIFIED`).

Restano tuttavia tre qualificazioni metrologiche imprescindibili:
1. **Assenza di taratura esterna riferibile ISO/IEC GUM:** i contatori hardware integrati non dispongono di calibrazione verso un campione primario esterno (`qualified_for_gum = False`); l'etichetta `VALID` attesta che la singola acquisizione supera i controlli interni di stabilità, continuità e risoluzione temporale, e **non** equivale a una misura metrologica certificata ISO/IEC GUM (anche con `--baseline-v2-full` viene prodotto un bound conservativo parziale di baseline, non un budget completo GUM).
2. **Dipendenza da hardware e driver di piattaforma:** su Windows 11 l'acquisizione tramite `windows_emi.py` richiede **EMI v2** e un canale driver compatibile che esponga il contatore `PKG`; su Linux la disponibilità e la granularità dipendono dal supporto CPU e dai domini energetici esposti da `powercap/intel-rapl`.
3. **Natura modellistica dei domini remoti:** le stime Cloud (`Tier 2` Roofline e `Tier 3` EcoLogits) e di Rete sono grandezze puramente **`MODELLED`**, mai misurazioni elettriche dirette del consumo del server remoto.

Di conseguenza, la definizione scientificamente corretta di **CasualWatt** è:

> *Un framework sperimentale di misurazione, profilazione e valutazione energetica con validazione comparativa multi-ambiente e multi-strumento, dotato di controlli metrologici interni e limiti di riferibilità esplicitamente dichiarati* — non ancora uno strumento metrologico universalmente certificato.

### B.6.2 NCAS: validazione nel ragionamento formale strutturato e confini di generalizzazione

Nel dominio del ragionamento causale e logico-simbolico strutturato, **NCAS** ha dimostrato sperimentalmente di essere uno strumento valido per valutare, confrontare e guidare l'ottimizzazione di Small Language Models (SLM) su **tre famiglie formali eterogenee**:
- **Reti Bayesiane discrete `.bif` (campagna confermativa congelata `held-out`, `128` run, `32` task/braccio, `0/128 UNAVAILABLE`, `101/128 VALID`, `27/128 UNCERTAIN`):** NCAS rende misurabili il recupero integrale di **`Ollama B5`** (`32/32`) rispetto a **`Ollama B3`** (`28/32`, costo `+59,75%` $E_{\text{gross}}$, `+61,70%` $E_{\text{inc}}$, `+67,58%` latenza) e il vantaggio del motore grammaticale **`llguidance`** rispetto a **`GBNF`** a parità esatta di accuratezza (`31/32` entrambi): **`-15,62%`** $E_{\text{gross}}$ (Wilcoxon $p = 1{,}38 \cdot 10^{-5}$) e **`-15,15%`** latenza ($p = 4{,}42 \cdot 10^{-6}$), distinguendolo rigorosamente da $E_{\text{inc}}$ (`-12,27%`, $p = 0{,}0837$).
- **Generalizzazione cross-dominio (`144` run hardware su `Qwen3.5-4B` `llama-server`, `135/144 VALID`, `9/144 UNCERTAIN`, `0 UNAVAILABLE`):** su **SCM continui non lineari** (`24` task) `B5` raggiunge **`24/24` (`100,0%`)** contro `2/24` (`8,3%`) di `C0` (McNemar $p < 10^{-6}$, ECPC ridotto di `51,0×`: `20.760,4 → 407,3 J`) e `22/24` (`91,7%`) di `B3`; su **vincoli logico-aritmetici SMT** (`24` task) `B5` raggiunge **`23/24` (`95,8%`, `12/12` su varianti isomorfe)** contro `11/24` (`45,8%`) di `C0` (McNemar $p = 0{,}000488$) e **`0/24` (`0,0%`) di `B3`** (McNemar $p < 10^{-6}$), provando sperimentalmente che l'architettura `B5` (decodifica vincolata + verificatore a invarianti + micro-repair) si trasferisce efficacemente anche fuori dalle reti bayesiane discrete (`47/48 = 97,9%` complessivo, `24/24 = 100%` sulle varianti anti-memorizzazione).

In particolare, NCAS ha provato la propria efficacia su sei funzioni operative chiave:
1. confrontare sistematicamente strategie di orchestrazione e prompting su oracoli formali indipendenti (certificatore a 4 motori per BN, solver SCM *Abduction–Action–Prediction* e solver/verificatore SMT esatto);
2. misurare congiuntamente il compromesso tra accuratezza, energia e latenza;
3. identificare configurazioni Pareto-efficienti rispetto alla metrica $\text{ECPC}$;
4. valutare quantitativamente decodifica grammaticalmente vincolata, *schema-linking* e verifica simbolica a invarianti;
5. individuare le condizioni architetturali e di scala in cui un SLM raggiunge prestazioni elevate delegando il calcolo esatto a strumenti esterni;
6. distinguere il reale *grounding* simbolico dalla memorizzazione parametrica mediante gemelle perturbate ($\text{Dirichlet}(1)$ su BN, parametri perturbati su SCM e copie isomorfe alpha-renamed/riscalate su SMT).

Anche per NCAS vanno tuttavia dichiarati due limiti rigorosi:
1. **Potenza statistica su piccoli scarti binari:** mentre su SCM (`B5 vs C0`: $p < 10^{-6}$) e SMT (`B5 vs C0`: $p = 0{,}000488$; `B5 vs B3`: $p < 10^{-6}$) la superiorità di accuratezza di `B5` è fortemente significativa, nei confronti con pochi casi discordanti (es. `Ollama B5` vs `Ollama B3` su BN `held-out`: `4–0`, McNemar $p = 0{,}125$; `B5` vs `B3` su SCM: `2–0`, $p = 0{,}50$) la taglia campionaria finita ($N=24\text{--}32$) limita la potenza statistica.
2. **Perimetro di generalizzazione residuo:** le campagne confermative (`128` run BN `held-out` + `144` run SCM/SMT) valutano un **singolo SLM locale (`Qwen3.5-4B`, `Q4_K_M`)** su domini dotati di specifica formale verificabile; i risultati non dimostrano che NCAS ottimizzi automaticamente qualunque famiglia di SLM o compiti linguistici aperti privi di oracolo formale. L'estensione a più famiglie di modelli ($3\text{B}\text{--}14\text{B}$), reti/istanze industriali di grande scala e compiti multi-step resta oggetto degli sviluppi futuri.

### Tabella 12 — Distinzione Scientifica e Perimetro di Validazione (CasualWatt vs NCAS)

| Aspetto | CasualWatt | NCAS (*Neuro-Symbolic Causal Assessment Suite*) |
| :--- | :--- | :--- |
| **Funzione** | Misurare energia, potenza di baseline e prestazioni per fase | Valutare, certificare e confrontare strategie neuro-simboliche SLM/LLM |
| **Validazione sperimentale** | **Sì**, nel perimetro hardware/software testato (`360` prove MAEF + `342` record comparativi) | **Sì**, su **3 famiglie formali**: BN discrete (`128` run `held-out`), SCM continui (`72` run) e vincoli SMT (`72` run) + ablazioni |
| **Confronto indipendente** | Multi-strumento (`EnergiBridge`, `CodeCarbon`, `TokenPowerBench`, `EcoLogits`, `SweetSpot`) e cross-sensore (`EMI` vs `RAPL`) | Oracolo BN a 4 motori (`Exact-VE`, Enum+LP, `pgmpy`, `pyAgrum`), oracolo SCM esatto, solver/verificatore SMT + varianti anti-memorizzazione |
| **Riproducibilità** | Protocolli CLI/API, export JSON strutturati, `baseline-v2`, manifest e hash SHA-256 | Dataset `.bif`/JSON, split `held-out`, hash SHA-256, `42/42` test automatici e `128/128 [ALIGNED_CERTIFIED]` |
| **Validità universale** | **Non dimostrata** (dipende da hardware, driver EMI/RAPL/NVML e modelli Cloud/Rete) | **Non dimostrata** (`1` SLM `Qwen3.5-4B` nelle campagne confermative, soli domini con oracolo formale verificabile) |
| **Certificazione metrologica GUM** | **No** (`qualified_for_gum = False`; `VALID` = conformità ai controlli interni di qualità) | **Non è il suo scopo** (eredita integralmente il regime metrologico di CasualWatt) |

### B.6.3 Contributo Scientifico Congiunto (`CasualWatt × NCAS`) e Sintesi Difendibile

L'elemento scientificamente più rilevante della tesi non risiede nei due sistemi presi isolatamente, bensì nella loro integrazione metodologica:

```
┌─────────────────────────────────────────┐       ┌─────────────────────────────────────────┐
│                  NCAS                   │       │               CasualWatt                │
│ Valuta la qualità del ragionamento      │   ×   │ Misura il costo energetico e temporale  │
│ causale e individua le strategie        │       │ con baseline-v2 e controlli di qualità  │
│ neuro-simboliche più efficaci           │       │ (VALID / UNCERTAIN / domini isolati)    │
└────────────────────┬────────────────────┘       └────────────────────┬────────────────────┘
                     └────────────────────────┬────────────────────────┘
                                              ▼
               ┌─────────────────────────────────────────────────────────────┐
               │           OTTIMIZZAZIONE QUALITY-ADJUSTED (ECPC)            │
               │   Selezione empirica di configurazioni neuro-simboliche     │
               │   su frontiera congiunta di accuratezza, energia e latenza  │
               └─────────────────────────────────────────────────────────────┘
```

Il contributo scientifico della tesi non consiste quindi nell'affermazione generica che uno SLM consuma meno di un LLM, bensì nella dimostrazione che **una metodologia sperimentale integrata può cercare, misurare e confrontare configurazioni neuro-simboliche in grado di raggiungere un livello di qualità prefissato con un costo computazionale ed energetico sensibilmente inferiore**.

In conclusione, **CasualWatt** è sperimentalmente validato nel proprio perimetro di misurazione e profilazione energetica, e **NCAS** è sperimentalmente validato nel proprio perimetro di valutazione e ottimizzazione del ragionamento causale strutturato: insieme costituiscono una piattaforma di ricerca coerente, riproducibile e scientificamente difendibile, purché vengano sempre dichiarati con trasparenza i limiti di generalizzazione e di riferibilità metrologica.

---

# Capitolo C — Conclusioni e Sviluppi Futuri

1. **Sintesi alle Domande di Ricerca:** CasualWatt dimostra sperimentalmente la cross-validazione multi-sensore su silicio condiviso (Windows EMI vs Linux RAPL entro `±5%` e `-0,88%` in Fase 2; Windows EMI vs EnergiBridge MSR a **`+0,83%` mediano**; chiusura TokenPowerBench Eq. 1 entro **`-0,01%` – `-0,29%`**), la conservazione telescopica esatta su 5 fasi ($\Delta_{\text{tel}}=0{,}0\text{ J}$), l'intercettazione *fail-closed* delle derive pre/post ignorate da `baseline-legacy-v1` (`3` derive `55,9%–71,2%` nella campagna comparativa), lo schema **Dual-ECPC** (Strict `100%` + Available-Subset omogeneo `>= 80%`) con separazione esplicita di $\bar{E}_{\text{correct}}$ per prevenire inversioni di ranking (`Qwen3-0.6B-Q6_K` vincitore a `605,17 J` vs `695,21 J` di `llama3.2:3b`), l'abbattimento dell'overhead sotto lo `0,3%` a $N=100$, la penalità energetica della decodifica stocastica (`+30,8%–+55,3%` ECPC), la coerenza matematica con SweetSpot Eq. (5) (`LOOCV MAPE 0,0002%–0,0080%` sul Tier 2, `7,41%` su `Qwen3` lordo, evidenziando la necessità di *ridge* su griglie ridotte), il superamento della zona cieca GPU (`0,00 J`) e della doppia inflazione CPU/RAM (`1,90×–1,94×` locale e `260–447 J` mediani in attesa Cloud) di CodeCarbon, la copertura analitica Tier 2 dei modelli open-weight non gestiti da EcoLogits 0.12.0, e la trasferibilità metrologica e architetturale nel caso di studio neuro-simbolico **NCAS** su tre domini formali: (a) **Reti Bayesiane `held-out`** (`128` run, `101` `VALID` / `27` `UNCERTAIN` / `0` `UNAVAILABLE`), dove `B5` azzera gli errori (`32/32` vs `28/32`, McNemar $p=0{,}125$) al costo di `+59,75%` $E_{\text{gross}}$ e `llguidance` riduce $E_{\text{gross}}$ (`-15,62%`, $p=1{,}38\cdot 10^{-5}$) e latenza (`-15,15%`, $p=4{,}42\cdot 10^{-6}$) rispetto a `GBNF` (`31/32`); (b) **SCM continui non lineari** (`72` run, `66/72` `VALID`), dove `B5` ottiene **`24/24` (`100,0%`)** contro `2/24` di `C0` (McNemar $p < 10^{-6}$, ECPC ridotto di `51,0×` da `20.760,4 J` a `407,3 J`); (c) **Vincoli SMT** (`72` run, `69/72` `VALID`), dove `B5` raggiunge **`23/24` (`95,8%`, `12/12` isomorfe)** contro `11/24` di `C0` ($p=0{,}000488$) e **`0/24` di `B3`** ($p < 10^{-6}$).
2. **Raccomandazioni Operative:** usare sempre `baseline-v2` simmetrica senza *clamping* a zero dichiarando esplicitamente il profilo di soglia (`strict` vs `real_world_desktop`) e il rapporto `VALID`/`UNCERTAIN`/`UNAVAILABLE`; disaccoppiare i tracker client-side dai retry HTTP e riportare la mediana accanto alla media in ambito Cloud; mantenere i modelli locali *warm* per sessioni multi-richiesta; impostare $T=0{,}0$ per task strutturati/estrattivi; applicare regolarizzazione *ridge* + *length-sweep* nei fit Tier 4; preferire SLM locali Pareto-ottimali (`Qwen3-0.6B-Q6_K`) e, nelle pipeline neuro-simboliche vincolate, adottare motori grammaticali compilati (`llguidance`) con verificatore simbolico a invarianti (`B5`) rispetto a JSON libero (`B3`) o parser GBNF tradizionali.
3. **Sviluppi Futuri:** (i) taratura esterna con wattmetro AC $\ge 1\text{ kHz}$ per qualifica GUM Type B completa; (ii) benchmark su GPU datacenter H100/L40S con `vLLM` sotto *continuous batching* per calibrare il Tier 1; (iii) micro-batching di solo prefill oltre `1 s` su NVML e campagne *length-sweep* regolarizzate per SweetSpot Tier 4; (iv) telemetria di rete *wire-level* su socket e caratterizzazione empirica di router CPE FTTH/Wi-Fi; (v) estensione del confronto multi-strumento su Linux bare-metal con `pyJoules`, `Scaphandre` e `PowerAPI/SmartWatts`; (vi) ampliamento della campagna confermativa NCAS su più famiglie di modelli ($3\text{B}\text{--}14\text{B}$), GPU consumer/NPU con NVML e istanze industriali di grande scala ($N \ge 100$ task `held-out` per dominio).

---

# Glossario dei Termini Chiave (CasualWatt & NCAS)

> Versione integrata completa del modulo `/docs/Glossario_Tesi_CasualWatt_NCAS.md` (speculare a `/docs/Glossario_Tesi_CasualWatt_NCAS.tex`). Le definizioni delle metriche, dei test statistici, delle tecnologie e degli stati operativi (`VALID`, `UNCERTAIN`, `UNAVAILABLE`) sono allineate ai capitoli sperimentali e alle regole implementate in `casualwatt_core` e `mudilabService.ts`.

## 1. Intelligenza artificiale e valutazione dei modelli

**Benchmark** — Insieme organizzato di prove, domande o compiti utilizzato per valutare e confrontare le prestazioni di modelli o sistemi secondo criteri definiti. *(Nella tesi: suite deterministica **MAEF v1.0.1** per CasualWatt e suite causale **NCAS** su reti bayesiane `.bif` — *Insurance*, *Asia*, *Sachs* — e relative gemelle perturbate.)*

**GGUF** — Formato binario di serializzazione per pesi quantizzati di modelli linguistici, progettato per caricamento rapido ed esecuzione su CPU/GPU tramite `llama.cpp` e runtime derivati. *(Nella tesi caratterizza i profili locali quantizzati `Q4_K_M`, `Q6_K`, `Q8_0` su `Ollama` e `llama-server`.)*

**Ground truth (riferimento di verità)** — Risposta o risultato di riferimento considerato corretto e utilizzato per valutare l'output di un modello. Deve essere definito o verificato con criteri affidabili. *(In MAEF: risposte esatte deterministiche o rubriche calibrate; in NCAS: valore probabilistico o causale esatto calcolato da `mudilab-oracle/2.3.0` con tolleranza numerica `0,0005` e certificazione incrociata indipendente a 4 motori: `Exact-VE`, Enum+LP, `pgmpy`, `pyAgrum`.)*

**Held-out test set (insieme di test indipendente)** — Parte dei dati mantenuta separata dallo sviluppo e dalla regolazione del sistema, utilizzata per la valutazione finale. Serve a ridurre il rischio che le scelte di sviluppo siano adattate alle domande del test. *(Nella campagna confermativa NCAS corrisponde ai `32` task `--split held-out` — `16` *Insurance*, `8` *Asia*, `8` *Sachs* — mai impiegati durante sviluppo, prompt engineering o taratura delle strategie.)*

**Inference (inferenza)** — Fase in cui un modello già addestrato elabora un input e produce un output. Nel caso di un LLM, comprende la generazione della risposta a partire dal prompt. *(Nella profilazione CasualWatt è scomposta in `prefill` — elaborazione parallela del prompt — e `decode` — generazione autoregressiva dei token.)*

**LLM — Large Language Model** — Modello linguistico di grandi dimensioni, addestrato su ampie quantità di dati per svolgere compiti di comprensione e generazione del linguaggio naturale. *(Nella tesi: modelli di riferimento valutati separatamente nel dominio `cloud_server`, es. `Nemotron 3.5 Super 120B MoE`, `command-a-03-2025`, `gpt-4o-mini`, `gemini-3.5-flash-lite`.)*

**MoE — Mixture of Experts** — Architettura nella quale una rete di instradamento seleziona, per ciascun input o token, alcuni sotto-modelli specializzati denominati esperti. È utile distinguere il numero totale di parametri da quello dei parametri attivi durante l'elaborazione. *(Nel modello analitico **Roofline Tier-2** di CasualWatt, i modelli MoE quali `Nemotron 3.5 Super 120B MoE` o `Qwen3-30B-A3B` distinguono `active_params_b` da `total_params_b` per il calcolo di FLOPs e traffico HBM.)*

**Oracle (oracolo)** — Componente o sistema di riferimento formale che produce o verifica il risultato esatto atteso per ciascun quesito di prova. *(In NCAS implementato in `mudilab-oracle/2.3.0` su reti `.bif` con contrasto controfattuale non binario Li–Pearl 2024 e certificazione indipendente a 4 motori.)*

**Overthinking (sovra-ragionamento)** — Tendenza di alcuni modelli linguistici, soprattutto di grandi dimensioni o addestrati al ragionamento esteso, a generare catene di pensiero prolisse e ridondanti anche per quesiti formali risolvibili con pochi token strutturati. *(Evidenziato in NCAS sui controfattuali: `Nemotron 3.5 Super 120B MoE` consuma `8.983,3 J/query` contro `558,6 J/query` di `Qwen3.5:4b` in locale, rapporto `16,1×`.)*

**Prefill / Decode (fasi dell'inferenza)** — Le due fasi operative dell'inferenza autoregressiva nei *Transformer*: il `prefill` elabora in parallelo i token di input/prompt (tipicamente *compute-bound*) fino alla produzione del primo token (`TTFT`), mentre il `decode` genera sequenzialmente i token di output (tipicamente *memory-bandwidth-bound*). *(Profilate separatamente sia per potenza sia per `throughput` in CasualWatt.)*

**Prompt** — Testo o insieme di istruzioni forniti al modello come input per guidarne la risposta. *(Nella pipeline `B5` di NCAS impiega un prefisso statico deterministico allineato alla **KV-cache**, riducendo il consumo di `prefill` nelle query successive.)*

**Quantization (quantizzazione)** — Tecnica che riduce la precisione numerica con cui sono rappresentati i parametri del modello, per esempio passando da 16 bit a 8 o 4 bit. Può ridurre memoria e costo computazionale, con possibili effetti sulla qualità delle risposte. *(Profili GGUF valutati localmente nella tesi: `Q4_K_M`, `Q6_K`, `Q8_0`.)*

**Semantic Grounding (grounding semantico)** — Processo di ancoraggio tra le espressioni in linguaggio naturale di un quesito e gli identificatori formali, le variabili e gli stati ammessi di un modello o grafo di dominio. *(Nella separazione neuro-simbolica di NCAS costituisce la fase cognitiva affidata all'SLM prima del calcolo deterministico esatto.)*

**SLM — Small Language Model** — Modello linguistico di dimensioni relativamente contenute, progettato per richiedere meno risorse rispetto ai modelli più grandi. Non esiste una soglia dimensionale universalmente condivisa: eventuali limiti in numero di parametri devono essere dichiarati come convenzioni dello studio. *(Convenzione operativa della tesi: modelli locali compatti da `0,6B` a `4B` parametri eseguibili su workstation consumer/CPU, tra cui `Qwen3.5:4b` `Q4_K_M`, `Qwen3-0.6B-Q6_K`, `Qwen2.5-1.5B` e `Nemotron-3-Nano-4B`.)*

**Token** — Unità elementare in cui il modello suddivide il testo durante l'elaborazione. Un token può corrispondere a una parola, a una parte di parola o a un simbolo. *(Tracciati separatamente in `inputTokens` per il prompt/prefill e `outputTokens` per la fase di generazione.)*

## 2. Metriche di accuratezza, prestazioni ed efficienza

**Accuracy (accuratezza)** — Proporzione di risposte corrette rispetto al numero totale di quesiti valutati. Si calcola come numero di risposte corrette diviso numero totale di quesiti. *(Riportata nei capitoli sperimentali sempre con denominatore esplicito, es. `32/32 = 100,0%` su `Ollama B5` `held-out`, accompagnata dall'intervallo di confidenza di Wilson al `95%`.)*

**Cost per Correct Answer (costo per risposta corretta)** — Quantità di risorse necessarie per ottenere una risposta corretta. Nel confronto energetico può essere espressa in joule per risposta corretta. *(Nella formulazione sperimentale della tesi coincide con la metrica **ECPC** in $\text{J}/\text{risposta corretta}$, contabilizzando al numeratore l'energia complessiva di tutte le prove, inclusi gli errori.)*

**Dual-ECPC (`Strict` & `Available-Subset`)** — Schema valutativo introdotto in **MAEF v1.0.1** per evitare confronti distorti da misure mancanti: affianca l'`ECPC Strict` (applicabile solo con copertura energetica verificabile del `100%`) all'`ECPC Available-Subset` (calcolato sul sottoinsieme energeticamente verificabile soltanto se la copertura è almeno dell'`80%`, dichiarando sempre `verified/total`), mantenendo separato l'indicatore diagnostico $\bar{E}_{\text{correct}}$.

**ECPC — Energy Cost per Correct Answer** — Metrica *quality-adjusted* primaria della tesi: rapporto tra energia totale consumata su tutte le prove (incluse quelle errate) e numero di risposte corrette ($\text{ECPC} = \frac{\sum_{i=1}^{N} E_i}{N_{\text{corrette}}} = \frac{\bar{E}_{\text{query}}}{\text{Accuratezza}}$, in $\text{J}/\text{risposta corretta}$). *(Coincide operativamente con **Energy per Correct Answer** ed è distinta da $\bar{E}_{\text{correct}}$, che media la sola energia delle risposte esatte.)*

**EDP — Energy-Delay Product** — Prodotto tra energia consumata e latenza di elaborazione ($\text{EDP} = E \cdot \Delta t$, espresso in $\text{J}\cdot\text{s}$; variante quadratica $\text{ED}^2\text{P} = E \cdot \Delta t^2$), utilizzato per valutare congiuntamente efficienza energetica e rapidità di risposta. *(Impiegato nei confronti CPU vs GPU NVIDIA T4 e nei benchmark TokenPowerBench: su `Qwen3-0.6B` la T4 riduce l'EDP di `11,9×` rispetto a Windows CPU.)*

**Energy per Request (energia per richiesta)** — Energia consumata durante l'elaborazione di una singola richiesta, espressa in joule per richiesta. *(Distinta sistematicamente in **energia lorda** $E_{\text{gross}}$ ed **energia incrementale** $E_{\text{inc}}$ al netto della baseline idle `baseline-v2`.)*

**Energy per Correct Answer (energia per risposta corretta)** — Energia totale attribuita alle inferenze divisa per il numero di risposte corrette. Esprime il costo energetico necessario a ottenere un risultato corretto. *(Vedi **ECPC** e schema **Dual-ECPC**.)*

**Energy Efficiency (efficienza energetica)** — Rapporto tra risultati corretti ed energia utilizzata. Nel protocollo può essere espresso come numero di risposte corrette per joule. *(Grandezza reciproca dell'ECPC: $\text{Accuratezza} / \bar{E}_{\text{query}}$.)*

**Energy per Token ($e_{\text{tok,tot}}$ / $e_{\text{tok,out}}$ / $E_{\text{tok,corr}}$)** — Rapporto tra energia consumata e numero di token elaborati, disambiguato in CasualWatt tra energia per token totale ($e_{\text{tok,tot}}$, su input + output), energia per token generato ($e_{\text{tok,out}}$) ed energia per token utile su risposte verificate ($E_{\text{tok,corr}}$).

**Exact Match (corrispondenza esatta)** — Metrica che considera corretta una risposta soltanto quando coincide con il riferimento atteso, dopo le eventuali operazioni di normalizzazione definite dal protocollo. *(Utilizzata nei task deterministici della suite MAEF `clean-room` — modalità `exact_match` / `json_exact_matched` — e, con tolleranza numerica unificata `0,0005`, nel confronto delle probabilità causali in `mudilab-oracle/2.3.0`.)*

**F1-score** — Media armonica di *precision* e *recall*. È utilizzata soprattutto nei compiti di classificazione ed estrazione quando occorre considerare contemporaneamente falsi positivi e falsi negativi. *(Nella piattaforma CasualWatt è impiegata anche come **Macro F1 a 3 classi** nella validazione di calibrazione del giudice semantico rispetto alle annotazioni umane, con soglia minima operativa `0,82`.)*

**Instruction Compliance (rispetto delle istruzioni)** — Percentuale di risposte che rispettano le istruzioni e i vincoli specificati nel prompt. *(Verificata automaticamente nei formati JSON/regex di MAEF e, in NCAS, attraverso la decodifica vincolata da grammatica formale e il verificatore simbolico a 8 invarianti.)*

**Latency (latenza)** — Tempo che intercorre tra l'avvio di una richiesta e il completamento della risposta. Può essere espresso in millisecondi o secondi. *(Misurata end-to-end includendo prefisso, inferenza ed eventuale micro-repair.)*

**Memory Peak (memoria di picco)** — Quantità massima di memoria occupata durante l'esecuzione di un modello o di un processo, generalmente espressa in MB o GB. *(Picco RAM o VRAM allocato per pesi quantizzati e KV-cache durante l'inferenza.)*

**MFU / MBU — Model FLOPs / Memory Bandwidth Utilization** — Indici adimensionali di utilizzo hardware che rappresentano la frazione della capacità di picco di calcolo (`MFU`, dominante in `prefill`) o di banda di memoria HBM (`MBU`, dominante in `decode`) effettivamente sfruttata durante l'esecuzione. *(Parametri fisici chiave nel modello analitico **Roofline Tier-2**.)*

**Pareto Frontier (frontiera di Pareto)** — Insieme delle configurazioni non dominate rispetto a obiettivi multipli quali accuratezza, energia e latenza. *(Costruita in CasualWatt e NCAS mantenendo rigorosamente isolati i domini fisici `cpu_package`, `gpu_board`, `cloud_server` e `network`.)*

**Pass@1** — Metrica utilizzata soprattutto nella generazione di codice. Indica la percentuale di problemi risolti correttamente al primo tentativo. *(Nei benchmark deterministici a $T=0{,}0$ della tesi corrisponde concettualmente alla quota di quesiti risolti correttamente alla prima esecuzione, tenuta distinta dalle iterazioni interne di micro-repair orchestrato.)*

**Robustness (robustezza)** — Capacità di un modello di mantenere prestazioni adeguate quando l'input subisce variazioni controllate, come parafrasi, modifiche linguistiche o cambiamenti nella formulazione. *(In NCAS valutata specificamente tramite le reti bayesiane gemelle perturbate $\text{Dirichlet}(1)$ anti-memorizzazione, dove `Ollama B5` `held-out` registra scarto `0,0 pp` tra reti canoniche `16/16` e perturbate `16/16`.)*

**Throughput** — Quantità di lavoro completata nell'unità di tempo. Nei modelli linguistici è spesso espresso in token generati al secondo. *(Tracciato in `token/s` separatamente per la valutazione del prompt `prefill` e la generazione `decode`.)*

**TPOT — Time Per Output Token** — Tempo medio necessario a generare ciascun token successivo al primo nella fase di `decode` ($\text{TPOT} = (\text{Latenza} - \text{TTFT}) / \max(N_{\text{out}} - 1, 1)$, in $\text{ms}/\text{token}$). *(Distinto da `TTFT` e impiegato nel confronto di efficienza tra `Ollama`, `GBNF` e `llguidance`.)*

**TTFT — Time To First Token** — Tempo che intercorre tra l'invio della richiesta e la generazione del primo token della risposta. *(Nella decomposizione a fasi di CasualWatt segna il confine temporale ed energetico tra `prefill` e `decode`.)*

**VerifiedAccuracy** — Tasso di accuratezza calcolato sul sottoinsieme di risposte dotate di verdetto conclusivo dai livelli oggettivi o calibrati (`L2` deterministici e `L4` annotazione umana) del protocollo **MAEF v1.0.1**, mantenuto indipendente dalla disponibilità della misura energetica.

## 3. Analisi statistica e confronto sperimentale

**Bootstrap** — Metodo statistico che stima la variabilità di una statistica attraverso ripetuti ricampionamenti dei dati osservati. Può essere utilizzato per stimare intervalli di confidenza di energia e latenza. *(Nella tesi e in NCAS è applicato nella variante **task-cluster bootstrap** con ricampionamento per unità di task per stimare intervalli di confidenza su energia, latenza ed ECPC anche in presenza di repliche ripetute.)*

**Clopper-Pearson Confidence Interval (intervallo esatto di Clopper-Pearson)** — Intervallo di confidenza binomiale esatto derivato dai quantili della distribuzione Beta, garantendo copertura almeno pari al livello nominale senza approssimazioni asintotiche. *(Utilizzato nella validazione predittiva di CasualWatt per gli intervalli al `95%` della copertura empirica `PICP`.)*

**Confidence Interval (intervallo di confidenza)** — Intervallo calcolato a partire dai dati campionari che, secondo il metodo adottato, esprime l'incertezza della stima di un parametro. Nel lavoro è opportuno indicare il livello di confidenza utilizzato, ad esempio 95%. *(Nella tesi si utilizza sistematicamente il livello `95%`: intervallo di **Wilson** per i tassi di accuratezza, **Clopper-Pearson** esatto per la copertura empirica `PICP` nella validazione dei modelli predittivi, e **bootstrap** per grandezze energetiche e latenze.)*

**Effect Size (dimensione dell'effetto)** — Misura dell'entità di una differenza o relazione osservata. Completa il *p-value*, perché aiuta a valutare quanto sia grande la differenza, non soltanto se risulti statisticamente significativa. *(Nei capitoli sperimentali è espressa tramite variazione percentuale relativa $\Delta\%$, differenza mediana appaiata in joule o secondi e bilancio delle coppie discordanti $(b, c)$.)*

**GLMM — Generalized Linear Mixed Model** — Modello lineare generalizzato a effetti misti, che combina effetti fissi ed effetti casuali. Può essere utilizzato per analizzare la correttezza delle risposte tenendo conto della variabilità tra quesiti e, quando il disegno sperimentale lo consente, tra modelli. *(Nella campagna confermativa corrente su singolo modello `Qwen3.5:4b` e $N=32$ task `held-out`, l'inferenza primaria impiega test esatti/appaiati non parametrici — McNemar e Wilcoxon — e *task-cluster bootstrap*; il GLMM costituisce l'estensione statistica di riferimento prevista per campagne multi-modello e multi-fattoriali su scala estesa $N \ge 100$.)*

**LOOCV — Leave-One-Out Cross-Validation** — Tecnica di validazione incrociata che esclude a turno una singola osservazione (o gruppo distinto) come insieme di test, addestrando il modello sulle restanti osservazioni. *(Impiegata nella diagnostica fuori campione del modello **SweetSpot Eq. (5)–(6)** su `11` gruppi, evidenziando i rischi di mal-condizionamento in assenza di regolarizzazione.)*

**MAD — Median Absolute Deviation (deviazione mediana assoluta)** — Stimatore robusto di dispersione statistica definito come mediana degli scarti assoluti dalla mediana ($\text{MAD} = \text{median}(|x_i - \text{median}(x)|)$). *(Utilizzato in `baseline-v2` e nell'audit di autocorrelazione per attenuare la sensibilità agli outlier rispetto alla deviazione standard classica.)*

**MAE / MAPE / RMSE (metriche di errore predittivo)** — Indicatori standard di discrepanza tra valori predetti $\hat{y}_i$ e valori osservati $y_i$: errore assoluto medio (`MAE`), errore percentuale assoluto medio (`MAPE`) e radice dell'errore quadratico medio (`RMSE`). *(Utilizzati per valutare l'accuratezza dei modelli predittivi `Tier 1`–`Tier 4` e la concordanza tra strumenti hardware.)*

**McNemar Test (test di McNemar)** — Test statistico per confrontare due sistemi valutati sugli stessi elementi, quando l'esito è binario, ad esempio risposta corretta o errata. Si basa in particolare sulle coppie di risultati discordanti. *(Utilizzato nella forma esatta bilaterale sotto $H_0: b = c$, es. `Ollama B5` vs `Ollama B3` `4–0`, $p = 0{,}125$ su $N=32$, e `Track B` vs `Track A` su $N=48$; automaticamente soppresso in favore del *task-cluster bootstrap* quando esistono repliche multiple sullo stesso task.)*

**MPIW — Mean Prediction Interval Width** — Ampiezza media degli intervalli di predizione stimati da un modello, analizzata congiuntamente alla copertura `PICP` per bilanciare affidabilità statistica della banda di incertezza e precisione informativa.

**Multiple Comparisons (confronti multipli)** — Situazione in cui vengono eseguiti numerosi test statistici. Aumenta il rischio di ottenere risultati apparentemente significativi per caso; può rendere necessarie correzioni o strategie di controllo dell'errore. *(Mitigata nella tesi isolando nettamente i confronti primari appaiati della campagna confermativa `held-out` dalle ablazioni esplorative storiche e riportando sempre i *p-value* esatti insieme alle dimensioni dell'effetto.)*

**Null Hypothesis (ipotesi nulla)** — Ipotesi statistica di riferimento, generalmente formulata come assenza di differenza o di effetto. Il test valuta quanto i dati siano compatibili con tale ipotesi. *(Nei confronti appaiati della tesi: simmetria degli errori $H_0: b = c$ per McNemar; mediana delle differenze nulla per Wilcoxon; uguale copertura nominale ed empirica nel test binomiale esatto su `PICP`.)*

**Paired Samples (campioni appaiati)** — Osservazioni raccolte sugli stessi elementi sperimentali in condizioni differenti. Nel confronto tra modelli linguistici, si verifica quando i modelli ricevono gli stessi quesiti. *(Protocollo standard di MAEF — 360 prove tri-ambiente e 342 record comparativi — e della campagna confermativa NCAS su $N=32$ identici task `held-out`.)*

**PICP — Prediction Interval Coverage Probability** — Proporzione empirica di osservazioni reali che ricadono all'interno degli intervalli di predizione prodotti da un modello a un livello nominale prefissato (es. `95%`). *(Valutata in CasualWatt mediante intervallo esatto di Clopper-Pearson e test binomiale.)*

**p-value** — Probabilità, assumendo vera l'ipotesi nulla e le condizioni del test, di osservare un risultato almeno altrettanto estremo di quello ottenuto. Non rappresenta la probabilità che l'ipotesi nulla sia vera. *(Riportato sempre accanto a denominatore, intervallo di confidenza e dimensione dell'effetto; ad es. in NCAS distingue l'evidenza netta di `llguidance` vs `GBNF` su $E_{\text{gross}}$ con $p = 1{,}38 \cdot 10^{-5}$ dall'evidenza non significativa su $E_{\text{inc}}$ con $p = 0{,}0837$ e su `B5` vs `B3` con $p = 0{,}125$.)*

**Statistical Power (potenza statistica)** — Probabilità che un test individui una differenza reale di una determinata entità, quando questa esiste. Dipende, tra gli altri fattori, dalla numerosità del campione, dalla variabilità e dalla dimensione dell'effetto. *(Evidenziata nei capitoli su NCAS: $N=32$ offre elevata potenza per gli effetti continui di energia e latenza, ma potenza limitata per rilevare statisticamente scarti binari di 4 task in accuratezza — McNemar $p=0{,}125$ — motivando l'ampliamento futuro a $N \ge 100$.)*

**Wilcoxon Signed-Rank Test (test dei ranghi con segno di Wilcoxon)** — Test non parametrico utilizzato per confrontare due serie di misure appaiate. Può essere applicato, per esempio, alle differenze di energia o latenza rilevate sugli stessi quesiti. *(Impiegato sistematicamente in `analyze_ncas_frozen_heldout.py` sia su tutti i `32` task sia sull'intersezione `VALID`-only per $E_{\text{gross}}$, $E_{\text{inc}}$ e latenza.)*

**Wilson Confidence Interval (intervallo di Wilson)** — Metodo per calcolare un intervallo di confidenza di una proporzione, come l'*accuracy*. È particolarmente utile quando il campione è limitato o la proporzione è vicina a 0 o 1. *(Adottato sistematicamente nella tesi su campioni finiti $N=15, 24, 32, 48$, evitando le distorsioni dell'approssimazione normale di Wald; es. `32/32` $\equiv$ `[89,3%–100,0%]`.)*

## 4. Misurazione energetica e metrologia — CasualWatt

**Baseline (consumo di riferimento)** — Consumo energetico osservato durante una condizione di riferimento, ad esempio quando il sistema è inattivo o non sta eseguendo il carico sperimentale. Serve a caratterizzare il comportamento del sistema prima o al di fuori dell'inferenza. *(Implementata in CasualWatt tramite protocollo simmetrico **`baseline-v2`** con acquisizioni dedicate pre-load e post-load, attivato integralmente in NCAS con `--baseline-v2-full`.)*

**Baseline Stability (stabilità della baseline)** — Valutazione della stabilità del consumo energetico durante la finestra di riferimento. Può essere descritta attraverso media, deviazione standard e coefficiente di variazione. *(Valutata su entrambe le finestre pre/post con media, deviazione standard, MAD, $\text{CV}\%$ e deriva relativa pre/post.)*

**Calibration (calibrazione)** — Insieme delle operazioni che stabiliscono la relazione tra i valori indicati da un sistema di misura e i valori di riferimento, nelle condizioni specificate. *(Nella tesi si distingue nettamente l'assenza di taratura esterna ISO/IEC GUM dei contatori consumer integrati — `qualified_for_gum = False` — dalla calibrazione empirica dei modelli predittivi `Tier 1`/`Tier 4` e dalla calibrazione statistica di copertura `PICP`.)*

**Coefficient of Variation — CV (coefficiente di variazione)** — Rapporto tra deviazione standard e media, generalmente espresso in percentuale. Consente di descrivere la variabilità relativa delle misure rispetto al loro valore medio. *(Soglia primaria del gate metrologico: $\text{CV} \le 10{,}0\%$ nel profilo `strict` e $\text{CV} \le 25{,}0\%$ nel profilo `real_world_desktop`.)*

**Direct Measurement (misura diretta)** — Misura ottenuta attraverso una sorgente hardware che espone un contatore energetico o una grandezza fisica pertinente. Il risultato riguarda il dominio effettivamente misurato e non necessariamente il singolo processo. *(Corrisponde a `EnergyKind.MEASURED` su `cpu_package` e `gpu_board`; la lettura copre l'intero dominio hardware misurato, non il solo processo isolato.)*

**DRAM — Dynamic Random Access Memory** — Memoria principale del computer. Alcune piattaforme possono esporre contatori energetici relativi al dominio DRAM; la disponibilità e la copertura dipendono dall'hardware. *(Su Windows 11 `windows_emi.py` accede al canale `PKG` quando disponibile e non sintetizza letture DRAM assenti.)*

**Drift (deriva della baseline)** — Variazione relativa tra la potenza media di riferimento acquisita prima dell'inferenza (`baseline_pre`) e quella misurata al termine (`baseline_post`), espressa in percentuale. *(Registrata su `128/128` run `held-out` NCAS tramite `--baseline-v2-full` e sottoposta ai limiti di gate $|\text{Deriva}| \le 15\%$ in `quiet_lab_strict` e $\le 20\%$ in `real_world_desktop`.)*

**Energy (energia)** — Grandezza fisica che rappresenta il lavoro o il consumo energetico accumulato in un intervallo. Nel contesto del progetto è generalmente espressa in joule (J). *(Distinta tra energia lorda $E_{\text{gross}}$ ed energia incrementale $E_{\text{inc}}$, sempre associata al rispettivo dominio fisico.)*

**Energy Meter Interface — EMI** — Interfaccia utilizzabile su configurazioni Windows 11 compatibili per accedere a informazioni energetiche esposte dall'hardware. La disponibilità dipende dal supporto della piattaforma. *(In CasualWatt il provider `windows_emi.py` supporta esclusivamente **EMI v2** e richiede un canale driver con identificativo **`PKG`** su hardware compatibile.)*

**Incremental Energy (energia incrementale)** — Differenza tra l'energia rilevata durante l'esecuzione di un'attività e quella associata alla condizione di riferimento, secondo il metodo di sottrazione della baseline adottato. *(Calcolata come $E_{\text{inc}} = E_{\text{gross}} - P_{\text{base}} \cdot \Delta t$; CasualWatt vieta per costruzione il *clamping* a zero e conserva anche i valori negativi di rumore per prevenire bias positivi nelle statistiche aggregate.)*

**Measurement Domain (dominio di misura)** — Parte del sistema hardware coperta da una specifica sorgente energetica, ad esempio CPU package, GPU o DRAM. Identificare il dominio è essenziale per interpretare correttamente il risultato. *(CasualWatt isola rigorosamente `cpu_package`, `gpu_board`, `cloud_server` e `network`, vietando qualsiasi somma o classifica aggregata cross-dominio.)*

**Measurement Uncertainty (incertezza di misura)** — Parametro che caratterizza la dispersione dei valori attribuibili al misurando sulla base delle informazioni disponibili. Comprende le componenti di incertezza associate al metodo, alla sorgente, alla risoluzione e alle condizioni sperimentali. *(Implementata in `gating.py` tramite doppio canale separato: incertezza standard GUM $k=1$ per somma quadratica RSS e bound prudenziale P4.12 lineare; `--baseline-v2-full` produce un bound conservativo parziale di baseline senza promuovere componenti parziali a incertezza GUM completa.)*

**MSR — Model-Specific Register** — Registri interni di controllo e telemetria dei processori x86 accessibili via driver kernel per leggere contatori RAPL e stati hardware. *(Impiegati su Windows dallo strumento comparativo esterno `EnergiBridge v0.0.7`, a differenza di CasualWatt che utilizza l'interfaccia utente ufficiale Windows **EMI v2**.)*

**NVML — NVIDIA Management Library** — Libreria che consente di accedere a informazioni di gestione e telemetria delle GPU NVIDIA, tra cui dati di potenza e, sui dispositivi compatibili, contatori energetici. *(Utilizzata su Google Colab NVIDIA Tesla T4 tramite `nvml-energy` nel dominio `gpu_board`, con soglia minima affidabile di durata $\Delta t \ge 1{,}0\text{ s}$.)*

**PKG (Package Domain)** — Identificativo del dominio energetico dell'intero *package/socket* del processore (comprensivo di core CPU, cache condivisa e logica uncore/iGPU sul medesimo silicio) esposto da RAPL ed EMI v2 (es. `RAPL_Package0_PKG`). *(In `windows_emi.py` costituisce il token di canale verificato richiesto per validare la lettura hardware.)*

**Power (potenza)** — Energia trasferita o consumata nell'unità di tempo. Si misura in watt (W). *(Usata per caratterizzare la potenza di baseline $P_{\text{base}}$ e il profilo di carico delle fasi, ad esempio `32,7 W` in `prefill` vs `28,0 W` in `decode` su i9-13900HK.)*

**Power Capping / Powercap** — Infrastruttura del kernel Linux che espone informazioni e controlli relativi ai domini energetici supportati dall'hardware. *(Sorgente letta dal provider `linux_rapl.py` attraverso `/sys/class/powercap/intel-rapl`.)*

**Quality Gate Metrologico (`evaluate_quality_gate`)** — Controllo deterministico implementato in `casualwatt_core/protocol/gating.py` che verifica continuità monotonica del contatore, identità sensore/dominio/unità, durata minima, validità di campionamento, $\text{SNR} \ge 3{,}0$, assenza di interferenze e stabilità pre/post della baseline, governando la classificazione nei profili `quiet_lab_strict` e `real_world_desktop`.

**Quiescence (quiescenza del sistema)** — Stato operativo controllato in cui processi in background, servizi non essenziali e carichi concorrenti su CPU/GPU sono ridotti al minimo prima dell'acquisizione, condizione necessaria per contenere la deriva della baseline e massimizzare la quota di prove `VALID`.

**RAPL — Running Average Power Limit** — Tecnologia Intel che espone informazioni energetiche relative a specifici domini del processore. Su Linux i relativi contatori possono essere accessibili attraverso l'interfaccia Powercap. *(Letta in `cpu_package` tramite `powercap/intel-rapl:0` su Linux e tramite canale `RAPL_Package0_PKG` di EMI v2 su Windows 11, con convergenza empirica entro `±5%` a parità di idle.)*

**Repeatability (ripetibilità)** — Grado di concordanza tra misure ripetute nelle medesime condizioni, con lo stesso metodo, strumento e sistema di misura, in un intervallo temporale definito. *(Verificata nella tesi tramite sessioni ripetute a $T=0{,}0$ distinguendo cache fredda `rep 1` da cache calda `rep 2 == rep 3`, e confrontata con la varianza a $T=0{,}7$.)*

**RSS — Root Sum of Squares (somma quadratica)** — Metodo di propagazione dell'incertezza standard composta per contributi non correlati ($u_c = \sqrt{\sum u_i^2}$) secondo la guida **ISO/IEC GUM** (JCGM 100:2008). *(Mantenuto separato in `gating.py` dal bound conservativo lineare P4.12.)*

**Sampling (campionamento)** — Acquisizione di valori di una grandezza a intervalli temporali. Nel monitoraggio energetico può consistere nella lettura periodica della potenza o dei contatori hardware. *(Acquisito continuamente in pre/post baseline e durante le fasi d'inferenza, con risoluzione tipica `~150 ms` su EMI/RAPL.)*

**SNR — Signal-to-Noise Ratio (rapporto segnale/rumore)** — Rapporto tra l'incremento energetico misurato durante l'inferenza e il livello di rumore della baseline stimato nella finestra di riferimento. *(Soglia minima implementata in `gating.py`: $\text{SNR} \ge 3{,}0$; valori inferiori classificano la prova come `INCONCLUSIVE` / `UNCERTAIN`.)*

**Telemetry (telemetria)** — Acquisizione automatizzata di dati forniti da componenti hardware o software, come potenza, temperatura, utilizzo CPU e contatori energetici. *(Validata nella decomposizione in 5 fasi con chiusura telescopica esatta $\Delta_{\text{tel}} = 0{,}0\text{ J}$.)*

**Telescopic Conservation (conservazione telescopica a 5 fasi)** — Proprietà matematica verificata nella scomposizione del ciclo di vita LLM (`cold_load`, `warm_up`, `prefill`, `decode`, `teardown`): leggendo il contatore cumulativo ai checkpoint $C_0 \dots C_5$, la somma delle energie di fase eguaglia esattamente l'energia lorda complessiva ($\Delta_{\text{tel}} = E_{\text{totale}} - \sum_{k=1}^{5} E_k = 0{,}0\text{ J}$).

**Trapezoidal Integration (integrazione trapezoidale)** — Metodo numerico per stimare l'integrale di una grandezza a partire da campioni discreti. Nel progetto può essere utilizzato per ricavare l'energia integrando nel tempo i campioni di potenza. *(Adottata in assenza di un contatore energetico cumulativo nativo leggibile direttamente dal driver.)*

## 5. Metodi di calcolo e stima energetica

**Amortization (ammortamento energetico su $N$ richieste)** — Riduzione del costo energetico medio per richiesta ottenuta ripartendo l'overhead iniziale di caricamento e warm-up ($E_{\text{overhead}}$) su $N$ inferenze consecutive a modello residente in memoria ($E_{\text{eff}}(N) = E_{\text{marginal}} + E_{\text{overhead}}/N$).

**Energy Attribution (attribuzione energetica)** — Procedura con cui una parte del consumo rilevato a livello hardware viene associata a un processo o a un'attività specifica. L'attribuzione può richiedere un modello e non equivale necessariamente a una misura diretta. *(Distingue misure di dominio `cpu_package`, ripartizione temporale per fase `prefill`/`decode` e stime a livello di processo.)*

**Fallback Model (modello di ripiego)** — Metodo alternativo utilizzato quando la sorgente di misura preferenziale non è disponibile. Il risultato deve essere identificato come stima e accompagnato dalle ipotesi utilizzate. *(In CasualWatt e NCAS qualsiasi fallback analitico o su token+latenza è etichettato `MODELLED`, classificato `QUALIFIED` nello stato grezzo e **`UNCERTAIN`** nel badge operativo, senza poter mai assumere stato `VALID`.)*

**Hardware Counter (contatore hardware)** — Registro o interfaccia del componente che espone una grandezza cumulativa, come l'energia consumata da un determinato dominio. *(Es. `emi-counter`, `intel-rapl`, `nvml-energy`, sottoposti a verifica di identità del dispositivo, unità e continuità monotonica.)*

**ML.ENERGY / TokenPowerBench** — Metodologie di letteratura per la profilazione energetica dell'inferenza LLM (frontiere Pareto 2D su GPU serving e modello per fase/batching `Eq. (1)` basato su `EDP`), re-implementate in *clean-room* in `casualwatt_core` per il confronto sperimentale multi-strumento.

**Model-Based Estimation (stima modellistica)** — Calcolo di una grandezza attraverso un modello matematico e parametri assunti o calibrati, anziché tramite una misura diretta della grandezza stessa. *(Include la cascata Cloud **Roofline Tier-2**, **EcoLogits Tier-3**, **SweetSpot Tier-4** e i modelli di trasporto di rete (**Network Energy Model**), tutti classificati `MODELLED` / `UNCERTAIN`.)*

**Network Energy Model (modello energetico di rete)** — Modulo opzionale di stima del consumo di trasporto dati in rete implementato in CasualWatt con default rigorosamente esclusivo (`disabled` $\neq 0\text{ J}$, mai sommato al silicio locale): supporta profili volumetrici attribuzionali (`kWh/GB`, tra cui *Carbon Trust 2021*, *Aslan 2018*, *SWDM v4 2024*, *Baliga 2011*) e il *Power Model time-based* (Mytton, Lundén & Malmodin 2024, inclusa eventuale quota router domestico **CPE**).

**Power Integration (integrazione della potenza)** — Calcolo dell'energia accumulata integrando la potenza nel tempo. Può essere effettuato numericamente a partire da campioni periodici. *(Equivalente discreto $E \approx \sum \frac{P_i + P_{i+1}}{2}\,\Delta t_i$ sui campioni di telemetria.)*

**Process-Level Attribution (attribuzione a livello di processo)** — Stima della quota di energia associabile a uno specifico processo software. Deve essere distinta dalla misura del dominio hardware, che può includere anche altri processi. *(Centralità emersa nel confronto con CodeCarbon 3.3.3, la cui euristica fissa per RAM e CPU durante attese Cloud amplifica l'energia attribuita rispetto al segnale fisico reale.)*

**PUE — Power Usage Effectiveness** — Fattore infrastrutturale dei data center definito come rapporto tra l'energia totale assorbita dall'impianto e l'energia effettivamente erogata alle apparecchiature IT ($\text{PUE} \ge 1{,}0$). *(Nelle stime **Roofline Tier-2** sui modelli Cloud di frontiera è assunto $\text{PUE} = 1{,}2$ come parametro esplicitato.)*

**Roofline Model (`Tier 2`)** — Modello fisico analitico usato da CasualWatt per stimare il consumo di inferenza dei modelli Cloud (densi e **MoE**) combinando il conteggio di **FLOPs** (`prefill` *compute-bound*), il traffico di memoria **HBM** (`decode` *memory-bandwidth-bound*), `MFU`/`MBU`, specifiche acceleratore (es. NVIDIA H100 SXM5) e `PUE`. *(Classificato sempre `MODELLED` / `UNCERTAIN`.)*

**SweetSpot Model (`Tier 4`)** — Modello empirico di regressione quadratica (`Eq. (5)–(6)`) tra energia e conteggio token di input/output impiegato per individuare configurazioni operative ottimali, sottoposto nella tesi a validazione `LOOCV` e verifica di regolarizzazione.

**TDP — Thermal Design Power** — Potenza termica massima di progetto che il sistema di raffreddamento di un processore o acceleratore è dimensionato a dissipare sotto carico sostenuto. *(Parametro di riferimento nei modelli statici o hardware di contesto, non sostitutivo di una misura diretta EMI/RAPL/NVML.)*

**Wrap-around** — Condizione in cui un contatore cumulativo raggiunge il proprio valore massimo e riparte da zero. Nel calcolo della differenza tra letture occorre correggere il superamento del limite. *(Implementato in `linux_rapl.py` tramite `max_energy_range_uj`, con filtro anti-reset spurio che rigetta falsi wrap qualora la potenza implicita di salto superi `5000 W` con lettura precedente inferiore al `50%` del fondo scala.)*

## 6. Tecnologie, architetture e termini specifici del sistema

**AST Sandbox (sandbox AST `B4`)** — Ambiente di esecuzione Python ristretto basato su analisi dell'albero sintattico astratto (*Abstract Syntax Tree*) che consente esclusivamente operazioni matematiche sicure e invocazioni controllate all'oracolo causale, bloccando import arbitrari, I/O e codice non sicuro nella strategia `B4` (*Program of Thoughts*).

**CasualWatt** — Piattaforma full-stack di misurazione hardware, decomposizione energetica a 5 fasi e valutazione multi-livello **MAEF v1.0.1** sviluppata nella tesi, composta dal core metrologico Python (`casualwatt_core`), dai provider di telemetria locale (Windows EMI v2, Linux RAPL, Colab NVML) e dall'interfaccia web TypeScript/React.

**CodeCarbon / EnergiBridge** — Strumenti esterni di monitoraggio energetico confrontati con CasualWatt nella campagna comparativa multi-strumento su Windows 11 e GPU T4 (`CodeCarbon 3.3.3` con polling `0,5 s` e `15 s`; `EnergiBridge v0.0.7` su registri **MSR**).

**EcoLogits** — Framework utilizzabile per stimare gli impatti energetici e ambientali dei sistemi di intelligenza artificiale, in particolare nei servizi di inferenza. Il risultato dipende dai parametri e dalle ipotesi del modello adottato. *(Valutato in versione `0.12.0` come **Tier 3** top-down nella campagna multi-strumento Cloud, documentandone lo scarto di un ordine di grandezza rispetto a Roofline Tier-2 e l'assenza di copertura per modelli open-weight instradati su OpenRouter.)*

**FLOPs — Floating Point Operations** — Numero di operazioni in virgola mobile eseguite durante un calcolo. È una misura del lavoro computazionale, non una misura diretta dell'energia consumata. *(Base aritmetica del modello analitico **Roofline Tier-2** per stimare i regimi *compute-bound* del `prefill` rispetto a quelli *memory-bandwidth-bound* del `decode`.)*

**FLOPs/J (FLOPs per joule)** — Rapporto tra operazioni in virgola mobile e energia consumata. Esprime l'efficienza computazionale-energetica, purché il perimetro di calcolo e quello energetico siano definiti in modo coerente.

**GUM — Guide to the Expression of Uncertainty in Measurement** — Guida internazionale che definisce principi e procedure per valutare ed esprimere l'incertezza di misura. *(Riferimento **JCGM 100:2008** adottato in `gating.py`: i sensori integrati recano `qualified_for_gum = False` per assenza di taratura primaria esterna, e la propagazione separa il canale standard GUM $k=1$ dal canale conservativo P4.12.)*

**HBM — High Bandwidth Memory** — Memoria impilata ad altissima larghezza di banda utilizzata dalle GPU da data center (es. NVIDIA H100 SXM5), la cui saturazione in lettura di pesi e KV-cache governa il costo energetico e temporale della fase di `decode` nel modello **Roofline Tier-2**.

**KV-cache (Key-Value Cache)** — Struttura di memoria che conserva i tensori chiave e valore dei token già processati durante la generazione autoregressiva, evitando il ricalcolo dell'attenzione sull'intero prefisso. *(Nella pipeline `B5`/`B6` di NCAS l'allineamento deterministico del prefisso statico consente il riutilizzo della KV-cache, riducendo del `41,4%` il consumo su *Insurance* e scendendo fino a `261,5 J/query` in `B6`.)*

**MAEF v1.0.1 (Multi-Level Accuracy and Energy Evaluation Framework)** — Protocollo di valutazione adottato in CasualWatt che separa in modo indipendente la valutazione dell'accuratezza (livelli `L0`–`L5`: task deterministici, regex/JSON, *Semantic Judge* con guardia post-giudice e calibrazione umana `L4`) dalla qualità energetica (**Dual-ECPC** e contabilizzazione isolata di `judge_energy_j`).

**Runtime** — Ambiente software che gestisce l'esecuzione del modello, incluse operazioni di caricamento, allocazione delle risorse e generazione delle risposte. *(Runtime locali confrontati nella tesi: **Ollama** e **`llama.cpp` / `llama-server`** con backend `GBNF` e `llguidance`, separati dai runtime Cloud API.)*

**Sensor Bridge (Bridge Hardware Locale)** — Servizio locale (`casualwatt_core.bridge`) che espone in loopback HTTP le letture privilegiate dei contatori hardware (`Windows EMI v2`, `Linux Powercap/RAPL`, `NVIDIA NVML`) verso il backend TypeScript, corredate da metadati di provenienza e stato del quality gate.

**SSE — Server-Sent Events** — Protocollo di streaming HTTP unidirezionale impiegato per ricevere i token incrementali dalle API locali e Cloud, permettendo di rilevare esattamente il `TTFT` e di separare temporalmente la fase di `prefill` dalla fase di `decode`.

## 7. Termini specifici della metodologia NCAS

**`.bif` (Bayesian Interchange Format) & `bnlearn`** — Formato testuale canonico per rappresentare la struttura a grafo aciclico diretto (`DAG`) e le tabelle di probabilità condizionata (`CPT`) di reti bayesiane discrete, utilizzato per le tre reti ufficiali *Insurance*, *Asia* e *Sachs* tratte dal repository `bnlearn`.

**Causal Ladder (Gerarchia Causale di Pearl)** — Classificazione formale in tre livelli di ragionamento: livello 1 *associativo* ($P(Y \mid X)$), livello 2 *interventivo* ($P(Y \mid \text{do}(X))$) e livello 3 *controfattuale* (quesiti retrospettivi e probabilità di causazione `PNS`).

**Constrained Generation (generazione vincolata)** — Modalità di generazione in cui l'output del modello deve rispettare una struttura o un insieme di vincoli prestabiliti, ad esempio una grammatica o uno schema. *(Cuore della pipeline **`B5`** / **`B6`** di NCAS per forzare la traduzione esatta nello schema JSON dell'interrogazione causale su grafo `.bif`, azzerando gli errori sintattici e di vocabolario.)*

**Dirichlet(1) Perturbed Twin Networks (reti bayesiane gemelle perturbate)** — Copie topologicamente identiche delle reti canoniche `.bif` le cui `CPT` vengono ricampionate mediante distribuzione $\text{Dirichlet}(1)$ per impedire la memorizzazione parametrica dei valori noti in letteratura.

**GBNF — GBNF Grammar** — Formato grammaticale utilizzabile per descrivere regole che vincolano la struttura degli output generati. Nel contesto della generazione vincolata, consente di definire quali sequenze siano ammissibili. *(Backend grammaticale nativo di `llama.cpp` / `llama-server` e `Ollama`, valutato nella campagna `held-out` su `Qwen3.5:4b`: `31/32` accuratezza, `568,81 J` energia lorda media, `18,29 s` latenza media.)*

**Independent Certifier (certificatore indipendente a 4 motori)** — Modulo di verifica offline (`independent_certifier.py`) che certifica la verità di riferimento dell'oracolo `mudilab-oracle/2.3.0` incrociando quattro motori algoritmici indipendenti: `Exact-VE` (Variable Elimination), `Enum+LP` (enumerazione e Simplex LP a 2 fasi), `pgmpy` e `pyAgrum`.

**llguidance** — Libreria per la generazione vincolata, utilizzabile per applicare vincoli strutturali agli output dei modelli linguistici. *(Backend compilato su grammatica Lark in `llama-server`; nella campagna `held-out` consegue identica accuratezza di `GBNF` (`31/32`), riducendo significativamente l'energia lorda del `-15,62%` — `479,96 J`, Wilcoxon $p = 1{,}38 \cdot 10^{-5}$ — e la latenza del `-15,15%` — `15,52 s`, $p = 4{,}42 \cdot 10^{-6}$.)*

**Micro-Repair Selettivo** — Meccanismo di correzione limitata (al più `1–2` tentativi mirati) attivato dall'orchestratore `B5` solo in caso di violazione rilevata dal **Verificatore Simbolico**, fornendo feedback deterministico sullo schema e sui vincoli violati prima di invocare l'oracolo.

**NCAS — Neuro-Symbolic Causal Assessment Suite** — Suite di valutazione causale ed energetica (evoluzione certificata del nucleo accademico **MUDILab**) che integra traduzione strutturata tramite SLM, *soft schema-linking*, decodifica vincolata, verifica simbolica, solver causale esatto e misurazione hardware **CasualWatt**.

**PNS — Probability of Necessity and Sufficiency (Li & Pearl 2024)** — Misura controfattuale che quantifica la probabilità che un trattamento sia contemporaneamente necessario e sufficiente a produrre un esito; per trattamenti/esiti non binari è definita dal contrasto esplicito a coppia di Li & Pearl (2024) e risolta in NCAS tramite intervalli esatti `[lower, upper]` con programmazione lineare (`Simplex LP` a 2 fasi).

**SCM — Structural Causal Model (Modello Causale Strutturale Continuo)** — Sistema deterministico o stocastico di equazioni strutturali continue (anche non lineari) su un grafo aciclico diretto che formalizza interventi `do(X=x)`, effetti di mediazione e controfattuali per abduzione–azione–predizione. *(Valutato nell'estensione cross-dominio `scm_continuous_24` — 24 task, oracolo `ncas-scm-oracle/1.0.0` — dove `B5` su `Qwen3.5:4b` consegue `24/24 = 100,0%` a `407,3 J`, riducendo l'ECPC di `51,0×` rispetto a `C0`.)*

**SMT — Satisfiability Modulo Theories** — Formalismo logico-matematico per decidere la soddisfacibilità (`SAT`/`UNSAT`) e l'ottimizzazione di formule booleane combinate con teorie aritmetiche lineari/intere e vincoli disgiuntivi (`OR`/`XOR`/implicazioni). *(Valutato nell'estensione cross-dominio `smt_constraints_24` — 24 task base + isomorfi, oracolo `ncas-smt-oracle/1.0.0` — dove `B5` raggiunge `23/24 = 95,8%` rispetto allo `0/24` di `B3` e all'`11/24` di `C0`.)*

**Soft Schema-Linker** — Componente deterministico a costo trascurabile (`< 1 ms`, `0 J`) che allinea i concetti estratti dal testo naturale e dall'output SLM ai nomi canonici dei nodi e degli stati della rete `.bif`, riducendo drasticamente le allucinazioni lessicali.

**Symbolic Verifier (verificatore simbolico a 8 invarianti)** — Modulo deterministico di controllo (`semantic_verifier.py`) che valida otto invarianti formali sulla query causale estratta prima dell'esecuzione nell'oracolo (esistenza nodi, validità stati, disgiunzione evidenza/intervento `do()`, coerenza del contrasto controfattuale Li–Pearl, assenza di attributi estranei).

**Track A vs Track B (`C0`, `A1..A3`, `B1..B6`)** — Tassonomia sperimentale delle strategie confrontate in NCAS: rispetto alla baseline senza strumenti (`C0`), la **Track A** (`A1`–`A3`) affida al modello un ciclo autonomo *ReAct* con invocazioni a tool, mentre la **Track B** (`B1`–`B6`) delega l'orchestrazione a Python unendo estrazione strutturata, *soft schema-linking*, decodifica vincolata (`B5`/`B6`), verifica simbolica e calcolo deterministico.

**VALID** — Etichetta operativa del protocollo (badge a 3 stati `QualityBadge3` / `QualityVerdict`, mappato deterministicamente dal gate a 5 stati `RawQualityStatus` di `casualwatt_core/protocol/gating.py` e applicato ai run NCAS da `mapBridgeQualityBadge` in `src/server/mudilabService.ts`). Viene assegnata **esclusivamente** quando concorrono tutte le seguenti condizioni implementate: (1) dominio hardware fisico misurato (mai `cloud_server`, `network` o stime `MODELLED`); (2) provenienza hardware verificabile (`hasVerifiableHardwareProvenance`: metodo e identificativo sensore/contatore hardware non euristico né modellato); (3) superamento integrale dei controlli di `evaluate_quality_gate` (`raw_status == VALID`): continuità monotonica del contatore, identità dispositivo/dominio/unità verificata, durata $\Delta t \ge \Delta t_{\min}$ (`0,01 s` di base; `0,15 s` EMI/RAPL e `1,0 s` NVML nei profili sperimentali), campionamento valido, $\text{SNR} \ge 3{,}0$, $E_{\text{inc}} \ge 0$, assenza di interferenze, e stabilità della baseline pre/post entro le soglie del profilo attivo (`quiet_lab_strict`: $\text{CV} \le 10\%$, $|\text{Deriva}| \le 15\%$; **`real_world_desktop`**: $\text{CV} \le 25\%$, $|\text{Deriva}| \le 20\%$, usato nella campagna NCAS `held-out` con `101/128` run `VALID`). Attesta la validità operativa interna del segnale energetico, **non** la taratura esterna ISO/IEC GUM né la correttezza della risposta causale.

**UNCERTAIN** — Etichetta operativa *fail-closed* assegnata da `map_raw_status_to_ui_badge` e `mapBridgeQualityBadge` quando una misura o stima energetica è presente ma non soddisfa i requisiti per `VALID`. Scatta automaticamente in presenza di: (1) domini non misurati direttamente (`cloud_server`, `network`, fallback token+latenza `MODELLED`); (2) assenza di telemetria bridge o di provenienza hardware verificabile; (3) esito di `evaluate_quality_gate` negli stati grezzi **`QUALIFIED`** (stima modellistica, stabilità di baseline non `stable`, fallback euristico o $\text{CV}$ / deriva moderati), **`INCONCLUSIVE`** ($\text{SNR} < 3{,}0$, `baseline_analysis` mancante, intervallo di campionamento non valido o $E_{\text{inc}} < 0$ preservato senza clamping a zero) oppure **`INVALID`** (violazione dei limiti massimi di $\text{CV}$ o $|\text{Deriva}|$, anomalia/interferenza, rottura di continuità o incoerenza dispositivo/dominio/unità). Nella campagna confermativa NCAS `held-out` (`real_world_desktop`) classifica `27/128` run (`12` Ollama B3, `10` Ollama B5, `3` GBNF, `2` llguidance).

**UNAVAILABLE** — Etichetta operativa assegnata da `evaluate_quality_gate`, `normalizeRawQualityStatus` e `mapBridgeQualityBadge` quando la misura o il risultato energetico richiesto non è disponibile secondo le condizioni del protocollo (`domain == "unavailable"` o `raw_status == "UNAVAILABLE"`). Scatta quando mancano energia lorda, durata o baseline/energia incrementale, quando la finestra di esecuzione è inferiore alla soglia minima o alla risoluzione temporale del sensore (`window_below_sensor_resolution`), quando nessun sensore hardware è accessibile (es. assenza di canale `PKG` in EMI v2 o Powercap RAPL), in caso di errore/skip di esecuzione o di modelli cloud non censiti (`tier_5_unavailable`). Nella campagna confermativa NCAS `held-out` registra `0/128` run `UNAVAILABLE`.

