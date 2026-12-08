# Capitolo Z — Decomposizione Energetica per Fase del Ciclo di Vita dell'Inferenza LLM: Checkpoint Hardware, Qualità Indipendente e Ammortamento in CasualWatt

> **Stato del documento:** Capitolo strutturato pronto per l'inserimento nella tesi, allineato integralmente all'implementazione verificata di **CasualWatt** (estensione *per-phase lifecycle measurement* sul core Python `casualwatt_core`, Sensor Bridge HTTP, proxy Express e interfaccia web).  
> **Principio di rigore metrologico ed epistemico:** Ogni equazione, soglia e scelta architetturale esposta in questo capitolo è ricondotta esplicitamente al proprio fondamento: *(i)* dimostrazione matematica o standard metrologico internazionale (**JCGM 100:2008 GUM**), *(ii)* documentazione tecnica ufficiale di hardware/API o letteratura peer-reviewed con identificativo verificato, oppure *(iii)* **guardia ingegneristica conservativa parametrica** dichiarata apertamente come tale. Le verifiche numeriche su contatore deterministico (Sezione Z.6) sono rigorosamente separate dalle campagne sperimentali fisiche di laboratorio su Linux RAPL, Windows EMI e NVIDIA NVML (Sezione Z.7).

---

## Z.1 Introduzione: Limiti delle Misure Aggregate e Fisica delle Cinque Fasi dell'Inferenza LLM

La maggior parte degli studi empirici e degli strumenti di profiling energetico per *Large Language Models* (LLM) riporta un singolo scalare di energia per richiesta ($E_{\text{tot}}$ [J]) oppure una media globale espressa in joule per token ($E_{\text{tot}} / N_{\text{tok}}$). Sebbene utili per stime di primo livello, tali metriche aggregate fondono in un unico valore fenomeni fisici, regimi architetturali e orizzonti temporali radicalmente disomogenei:

1. **Sovrapposizione tra regimi computazionali opposti (*prefill* vs *decode*):** Come formalizzato dal **modello Roofline** di **Williams, Waterman & Patterson (2009)** (*Communications of the ACM*, DOI `10.1145/1498765.1498785`), il regime operativo di un kernel hardware dipende dalla sua *intensità operazionale* $I = \text{FLOP} / \text{Byte}$ rispetto al punto di ginocchio architetturale $I^* = F_{\text{peak}} / \text{BW}_{\text{mem}}$. Nell'inferenza autoregressiva su Transformer:
   - la fase di ***prefill*** elabora in parallelo l'intero prompt di $N_{\text{in}}$ token tramite moltiplicazioni matrice–matrice (GEMM), raggiungendo un'elevata intensità aritmetica ($I_{\text{prefill}} \gg I^*$) e operando tipicamente in regime ***compute-bound*** con picchi di potenza prossimi al TDP;
   - la fase di ***decode*** genera un token alla volta in modo autoregressivo tramite moltiplicazioni matrice–vettore (GEMV), richiedendo la rilettura dall'HBM/DRAM dei pesi del modello e della *KV-cache* crescente ad ogni passo ($I_{\text{decode}} \ll I^*$), operando quindi in regime ***memory-bandwidth-bound*** con potenza media inferiore ma durata frequentemente dominante.
   Questa dicotomia fisica ed energetica è stata dimostrata sperimentalmente in letteratura da **Samsi et al. (2023)** (*IEEE HPEC*, DOI `10.1109/HPEC58863.2023.10363447`), **Patel et al. (2024)** (*Splitwise*, *ISCA 2024*, DOI `10.1109/ISCA59077.2024.00019`), **Zhong et al. (2024)** (*DistServe*, *USENIX OSDI 2024*, `arXiv:2401.09670`) e **Niu et al. (2025)** (*TokenPowerBench*, `arXiv:2512.03024`).
2. **Confusione tra costo marginale di inferenza e overhead di ciclo di vita (*cold-load* e *teardown*):** In un'esecuzione locale isolata (es. invocazione singola di un *Small Language Model* su workstation), il caricamento dei pesi da SSD/RAM verso VRAM (*cold-load*) e lo scaricamento finale con decadimento termico/elettrico (*teardown*) possono rappresentare una frazione rilevante dell'energia misurata. Mescolare tali costi *una tantum* con il costo marginale di elaborazione dei token distorce sia il confronto tra modelli sia la proiezione su scenari di servizio continuativo ($N \gg 1$ richieste).
3. **Contaminazione da stato transitorio (*warm-up bias*):** Come dimostrato nella metodologia di valutazione statistica rigorosa delle prestazioni di **Georges, Buytaert & Eeckhout (2007)** (*ACM OOPSLA*, DOI `10.1145/1297027.1297033`), la prima esecuzione di un runtime incorpora costi transitori non ripetibili a regime (compilazione/caching dei kernel CUDA/ROCm/Metal, allocazione dei buffer della *KV-cache*, salita delle frequenze DVFS/P-state). Includere tale transitorio nell'energia media per richiesta sovrastima il costo in stato stazionario (*steady-state*).

### Z.1.1 Tassonomia delle Cinque Fasi del Ciclo di Vita in CasualWatt

Per superare l'opacità delle misure aggregate senza rinunciare alla conservazione fisica dell'energia, CasualWatt modella il ciclo di vita dell'inferenza mediante cinque fasi canoniche (`InferencePhase` in `casualwatt/measurement/phases.py`), cui si aggiunge il segmento di audit `unattributed_gap` qualora sussistano intervalli temporali non marcati tra checkpoint espliciti:

| Fase canonica (`InferencePhase`) | Fenomeno fisico e architetturale prevalente | Regime dominante | Ruolo nel bilancio energetico |
| :--- | :--- | :--- | :--- |
| **`cold_load`** | Lettura dei pesi quantizzati/densi da storage/RAM, deserializzazione e trasferimento su VRAM | I/O storage + PCIe/DRAM + CPU | **Overhead fisso di avvio** (ammortizzabile su $N$ richieste) |
| **`warm_up`** | Compilazione/caching kernel, allocazione buffer KV-cache, rampa frequenze DVFS e stabilizzazione | Transitorio misto CPU/GPU | **Diagnostico / transitorio** (escluso dal costo marginale e dall'ammortamento stazionario) |
| **`prefill`** | Valutazione parallela dei $N_{\text{in}}$ token di prompt fino all'emissione del primo token (TTFT) | *Compute-bound* (GEMM, alta intensità aritmetica) | **Costo marginale di input** ($e_{\text{prefill}}$ [$\text{J/token}_{\text{in}}$]) |
| **`decode`** | Generazione autoregressiva sequenziale dei $N_{\text{out}}$ token di output | *Memory-bandwidth-bound* (GEMV + traffico KV-cache) | **Costo marginale di output** ($e_{\text{decode}}$ [$\text{J/token}_{\text{out}}$]) |
| **`teardown`** | Scaricamento esplicito del modello dalla VRAM (`keep_alive: 0`) + finestra di coda di potenza (*power-tail*) prima della `baseline_post` | Rilascio memoria + decadimento termico/capacitivo | **Overhead fisso di chiusura** (ammortizzabile su $N$ richieste) |

### Z.1.2 Matrice di Fattibilità e Statuto Epistemico per Modalità di Esecuzione

In coerenza con la tassonomia epistemica e l'isolamento dei domini introdotti nei Capitoli X e Y, non tutte le cinque fasi sono fisicamente osservabili in ogni modalità di esecuzione. CasualWatt applica pertanto un principio *fail-closed* per provenienza (`provenance`):

| Modalità di esecuzione | `cold_load` | `warm_up` | `prefill` | `decode` | `teardown` | Provenienza & Limite di Qualità |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Locale strumentata (Sensor Bridge RAPL / EMI / NVML / AMD-SMI)** | Misurabile | Misurabile | Misurabile (con gate su durata) | Misurabile | Misurabile (`keep_alive=0` + tail) | `measured_counter_checkpoint` — fino a `VALID` se supera tutti i gate |
| **Simulazione fisica locale (`simulated_physics`)** | Modellata | Modellata | Modellata | Modellata | Modellata | `modelled_timing_split` — **mai `VALID`** (tetto massimo `QUALIFIED`) |
| **API Cloud remota (streaming SSE + motore V4)** | `not_applicable` | `not_applicable` | `modelled_timing_split` (solo se Tier 1–4 fornisce $E_{\text{prefill}}$) | `modelled_timing_split` (solo se Tier 1–4 fornisce $E_{\text{decode}}$) | `not_applicable` | `not_applicable` / `modelled_timing_split` — **mai `VALID`** (`qualified_for_gum = False`) |

La non applicabilità di `cold_load`, `warm_up` e `teardown` sulle API cloud discende dall'opacità infrastrutturale dei sistemi *multi-tenant* descritta nel Capitolo Y e analizzata in **Chung et al. (2025)** (*The ML.ENERGY Benchmark*, `arXiv:2505.06371`): il client non può osservare né forzare il caricamento o lo scaricamento dei pesi sui nodi remoti del provider.

---

## Z.2 Formalismo Matematico: Conservazione Telescopica, Non Distorsione, Incertezza e Ammortamento

### Z.2.1 Checkpoint Cumulativi Diretti e Teorema di Conservazione Telescopica

Un errore frequente negli strumenti di profiling consiste nel stimare l'energia di ciascuna fase integrando numericamente campioni periodici di potenza istantanea $P(t_i)$ (es. polling software a $1\text{–}10\text{ Hz}$). Come già evidenziato nell'analisi comparativa con CodeCarbon, il campionamento software introduce errori di quadratura, *aliasing* sui transitori brevi e una discrepanza strutturale tra la somma delle energie di fase e l'energia totale di sessione.

CasualWatt adotta invece una **partizione a checkpoint su contatore hardware cumulativo diretto**. Sia $C(t)$ [J] la lettura di un contatore energetico cumulativo monotonico hardware — quale `nvmlDeviceGetTotalEnergyConsumption` (mJ, NVIDIA NVML API), `MSR_PKG_ENERGY_STATUS` (Intel SDM Vol. 3B RAPL) oppure `IOCTL_EMI_GET_MEASUREMENT` (`AbsoluteEnergy` in pWh, Microsoft WDK EMI) — dotato di medesima identità di dispositivo (`counter_id`, `method`, `domain`).

Data una sessione compresa tra gli istanti monotonici $t_0$ (inizio carico) e $t_m$ (fine carico) e una sequenza ordinata di checkpoint di transizione $t_0 \le t_1 \le \dots \le t_m$ dove ogni transizione contigua chiude la fase $k$ e apre la fase $k+1$ sulla **medesima lettura istantanea** $C(t_k)$:

$$E_{\text{gross},k} = C(t_k) - C(t_{k-1}) \quad [\text{J}], \qquad \Delta t_k = t_k - t_{k-1} > 0 \quad [\text{s}], \qquad \bar{P}_k = \frac{E_{\text{gross},k}}{\Delta t_k} \quad [\text{W}]$$

**Proprietà di conservazione esatta (identità delle somme telescopiche):** Per il teorema fondamentale del calcolo discreto (additività finita della misura su intervalli disgiunti contigui $[t_{k-1}, t_k)$ con $\bigcup_{k=1}^{m}[t_{k-1}, t_k) = [t_0, t_m)$), la somma delle energie lorde di tutti i segmenti (inclusi eventuali `unattributed_gap` tra un `end` e il successivo `start`) soddisfa identicamente:

$$\sum_{k=1}^{m} E_{\text{gross},k} = \sum_{k=1}^{m} \bigl(C(t_k) - C(t_{k-1})\bigr) = C(t_m) - C(t_0) = E_{\text{gross,tot}} \quad [\text{J}]$$

L'implementazione (`aggregate_phase_breakdown`) verifica esplicitamente a valle il residuo numerico di conservazione:

$$r_{\text{cons}} = \left|\sum_{k=1}^{m} E_{\text{gross},k} - E_{\text{gross,tot}}\right| \le \varepsilon_{\text{cons}}, \qquad \varepsilon_{\text{cons}} = 10^{-6}\;\text{J}$$

dove la tolleranza $\varepsilon_{\text{cons}} = 10^{-6}\text{ J}$ copre esclusivamente l'errore di arrotondamento in virgola mobile IEEE 754 (*double precision*) e garantisce che **nessun joule venga perso né contato due volte** alle frontiere tra fasi.

### Z.2.2 Energia Incrementale Firmata e Dimostrazione contro il *Clamping* a Zero

Sia $P_{\text{base}}$ [W] la potenza mediana robusta di baseline acquisita secondo il protocollo **P1.3/v2** della sessione (congelato e invariato rispetto ai capitoli precedenti). Per ciascun segmento $k$, l'energia di baseline attribuita all'intervallo $\Delta t_k$ e l'energia incrementale firmata sono definite come:

$$E_{\text{base},k} = P_{\text{base}} \cdot \Delta t_k \quad [\text{J}], \qquad E_{\text{inc},k} = E_{\text{gross},k} - E_{\text{base},k} = E_{\text{gross},k} - P_{\text{base}} \cdot \Delta t_k \quad [\text{J}]$$

Poiché $\sum_{k=1}^{m} \Delta t_k = \Delta t_{\text{tot}}$, la conservazione si estende linearmente anche all'energia incrementale:

$$\sum_{k=1}^{m} E_{\text{inc},k} = \sum_{k=1}^{m} E_{\text{gross},k} - P_{\text{base}} \sum_{k=1}^{m} \Delta t_k = E_{\text{gross,tot}} - P_{\text{base}} \cdot \Delta t_{\text{tot}} = E_{\text{inc,tot}} \quad [\text{J}]$$

**Teorema (Distorsione introdotta dal *clamping* a zero via Disuguaglianza di Jensen):** Su fasi a basso assorbimento o elevato rumore di fondo (tipicamente `teardown` o un `prefill` brevissimo), le fluttuazioni stocastiche attorno alla baseline possono produrre $E_{\text{gross},k} < P_{\text{base}} \Delta t_k$, ovvero $E_{\text{inc},k} < 0$. Sia $X = E_{\text{inc},k}$ una variabile aleatoria reale con $\mathbb{P}(X < 0) > 0$. Poiché la funzione di troncamento $g(x) = \max(0, x)$ è convessa su $\mathbb{R}$ e soddisfa $g(x) \ge x$ ovunque con disuguaglianza stretta per $x < 0$, per la **disuguaglianza di Jensen** e la monotonia dell'attesa matematica risulta:

$$\mathbb{E}\bigl[\max(0, X)\bigr] = \mathbb{E}[X] + \mathbb{E}\bigl[(-X)\,\mathbb{I}(X < 0)\bigr] > \mathbb{E}[X]$$

Ne consegue che troncare artificialmente a $0\text{ J}$ i segmenti con energia incrementale negativa produrrebbe due violazioni gravi: *(a)* introdurrebbe un **bias sistematico positivo** sulla media stimata attraverso più repliche sperimentali, e *(b)* romperebbe l'identità additiva $\sum_k E_{\text{inc},k} = E_{\text{inc,tot}}$. Pertanto CasualWatt **preserva sempre il valore firmato** $E_{\text{inc},k}$ (anche negativo), affidando al quality gate di segmento il compito di qualificarlo come `INCONCLUSIVE` quando il segnale netto non è distinguibile dal rumore di fondo.

### Z.2.3 Propagazione Duale dell'Incertezza per Segmento (JCGM 100:2008 GUM vs Bound Conservativo)

Per ciascuna fase $k$, l'incertezza della differenza di due letture del contatore $E_{\text{gross},k} = C(t_k) - C(t_{k-1})$ dotate di incertezza strumentale $u(C_k)$ viene combinata in quadratura come $u(E_{\text{gross},k}) = \sqrt{u^2(C(t_{k-1})) + u^2(C(t_k))}$. Per l'energia incrementale $E_{\text{inc},k} = E_{\text{gross},k} - P_{\text{base}} \Delta t_k$ (con $\Delta t_k$ misurato da orologio monotonico ad alta risoluzione con incertezza trascurabile rispetto ai termini energetici), CasualWatt applica la **propagazione duale** già introdotta nella V3.1 (`propagate_dual_incremental_uncertainty`):

1. **Incertezza composta standard GUM ($k=1$)** — secondo **JCGM 100:2008 (GUM, Eq. 10)** sotto ipotesi di indipendenza tra la lettura lorda e la stima di baseline ($\rho = 0$), calcolata **solo** quando entrambe le componenti in ingresso risultano formalmente qualificate GUM (`qualified_for_gum = True`):
   $$u_c(E_{\text{inc},k}) = \sqrt{u^2(E_{\text{gross},k}) + \bigl(\Delta t_k \cdot u(P_{\text{base}})\bigr)^2} \quad [\text{J}]$$
2. **Bound lineare conservativo prudenziale** — derivato dalla **disuguaglianza triangolare** (caso peggiore di correlazione positiva massima $\rho = +1$ nella disuguaglianza di Cauchy–Schwarz), sempre calcolabile anche quando la baseline presenta autocorrelazione seriale o incertezza di Tipo B non qualificata GUM:
   $$B_{\text{cons}}(E_{\text{inc},k}) = B(E_{\text{gross},k}) + \Delta t_k \cdot B_{\text{base,W}} \quad [\text{J}]$$

In questo modo, l'incertezza della baseline scala proporzionalmente alla durata effettiva $\Delta t_k$ della singola fase, riflettendo fisicamente il fatto che una fase lunga (`decode`) accumula maggiore incertezza da drift della baseline rispetto a una fase breve (`prefill`).

### Z.2.4 Metriche Disambiguate per Token e Modello di Ammortamento su $N$ Richieste

Separando le fasi `prefill` e `decode`, CasualWatt supera la limitazione delle metriche aggregate definendo due intensità energetiche fisicamente ortogonali (espresse sia su base incrementale sia su base lorda):

$$e_{\text{prefill}} = \frac{E_{\text{inc,prefill}}}{N_{\text{in}}} \quad \left[\frac{\text{J}}{\text{token}_{\text{in}}}\right] \quad (N_{\text{in}} > 0), \qquad e_{\text{decode}} = \frac{E_{\text{inc,decode}}}{N_{\text{out}}} \quad \left[\frac{\text{J}}{\text{token}_{\text{out}}}\right] \quad (N_{\text{out}} > 0)$$

Per valutare l'impatto operativo di un modello servito localmente lungo una sessione di $N \ge 1$ richieste consecutive mantenendo i pesi residenti in memoria, definiamo l'**overhead fisso di ciclo di vita** e l'**energia marginale di inferenza**:

$$E_{\text{overhead}} = E_{\text{cold-load}} + E_{\text{teardown}} \quad [\text{J}], \qquad E_{\text{marg}} = E_{\text{prefill}} + E_{\text{decode}} \quad [\text{J}]$$

L'energia effettiva ammortizzata per richiesta è modellata dalla funzione iperbolica di ammortamento dei costi fissi:

$$E_{\text{eff}}(N) = E_{\text{marg}} + \frac{E_{\text{overhead}}}{N} = \bigl(E_{\text{prefill}} + E_{\text{decode}}\bigr) + \frac{E_{\text{cold-load}} + E_{\text{teardown}}}{N} \quad [\text{J/richiesta}], \qquad N \in \mathbb{N}^+$$

con comportamento asintotico rigoroso:

$$\lim_{N \to 1} E_{\text{eff}}(N) = E_{\text{cold-load}} + E_{\text{prefill}} + E_{\text{decode}} + E_{\text{teardown}}, \qquad \lim_{N \to \infty} E_{\text{eff}}(N) = E_{\text{prefill}} + E_{\text{decode}} = E_{\text{marg}}$$

**Giustificazione dell'esclusione del `warm_up`:** In aderenza alla metodologia di **Georges, Buytaert & Eeckhout (2007)** sulla separazione tra fase transitoria (*start-up*) e regime stazionario (*steady-state*), `warm_up` è misurato e riportato separatamente come dato diagnostico, ma è **escluso** da $E_{\text{marg}}$ e da $E_{\text{overhead}}$ nella curva di ammortamento $E_{\text{eff}}(N)$: esso non è una fase funzionale dell'elaborazione dei token della richiesta e la sua entità dipende dallo stato di compilazione/cache del runtime piuttosto che dal solo caricamento dei pesi.

---

## Z.3 Fisica dei Sensori Hardware e Quality Gating Indipendente per Fase

Misurare energia su intervalli brevi (come un *prefill* da $30\text{–}200\text{ ms}$) espone lo sperimentatore a limiti fisici e firmware specifici di ciascun sensore. Applicare ciecamente la stessa fiducia statistica a un *prefill* di $25\text{ ms}$ e a un *decode* di $4\text{ s}$ costituirebbe una fallacia metrologica.

### Z.3.1 Evidenza dalla Letteratura e Specifiche Hardware per Classe di Sensore

1. **GPU NVIDIA via NVML / DCGM ($\Delta t_{\min} = 1.0\text{ s}$):**
   - Secondo la documentazione ufficiale **NVIDIA Management Library (NVML API Reference)**, `nvmlDeviceGetTotalEnergyConsumption` espone sulle architetture **Volta e successive** un contatore cumulativo monotonico in millijoule (mJ) aggiornato dal firmware a partire dal caricamento del driver.
   - Tuttavia, **Yang, Adámek & Armour (2024)** (*Part-time Power Measurements: nvidia-smi's Lack of Attention*, *SC24*, DOI `10.1109/SC41406.2024.00028`) hanno dimostrato sperimentalmente che i sensori integrati delle GPU NVIDIA moderne (es. A100/H100) effettuano un **campionamento *part-time*** (fino al solo $25\%$ del tempo di esecuzione effettivamente campionato, con finestre di media *box-car* non continue), causando errori significativi di sottostima o sovrastima su carichi brevi o impulsivi (*bursty*).
   - Per proteggere l'interpretazione scientifica da tali artefatti sub-secondo, CasualWatt assegna ai metodi NVML/DCGM una finestra minima conservativa di affidabilità pari a $\Delta t_{\min} = 1.0\text{ s}$.
2. **CPU / Piattaforma via Intel/AMD RAPL, Windows EMI e AMDGPU hwmon/ADL ($\Delta t_{\min} = 0.15\text{ s}$):**
   - Secondo l'**Intel® 64 and IA-32 Architectures Software Developer's Manual (Vol. 3B)**, i registri MSR di RAPL aggiornano i contatori di energia con periodo di circa $\sim 1\text{ ms}$. **Hähnel et al. (2012)** (*ACM SIGMETRICS PER*, DOI `10.1145/2425248.2425252`) e **Khan et al. (2018)** (*ACM TOMPECS*, DOI `10.1145/3177754`) hanno verificato sperimentalmente la validità di RAPL su percorsi di codice brevi nell'ordine delle decine/centinaia di millisecondi, evidenziando al contempo la necessità di integrare un numero sufficiente di cicli di aggiornamento per contenere il rumore di quantizzazione.
   - Su Windows, il **Microsoft Windows Driver Kit (WDK) — Energy Metering Interface (`emi.h`)** espone tramite `IOCTL_EMI_GET_MEASUREMENT` la struttura `EMI_CHANNEL_MEASUREMENT_DATA` con `AbsoluteEnergy` in picowatt-ora (pWh) e `AbsoluteTime` a risoluzione di $100\text{ ns}$ (cui CasualWatt associa anche il supporto hwmon/ADL per piattaforme AMD).
   - CasualWatt imposta quindi $\Delta t_{\min} = 0.15\text{ s}$ ($150\text{ ms}$, pari a circa $150$ cicli di aggiornamento RAPL) come soglia conservativa per alta affidabilità.
3. **Inerzia dei Sensori GPU e Fenomeno del *Power-Tail* nel `teardown`:**
   - **Burtscher et al. (2014)** (*Measuring GPU Power with the K20 Built-in Sensor*, *ACM GPGPU-7*, DOI `10.1145/2588768.2576783`) hanno mostrato che i sensori integrati su GPU presentano ritardo di risposta, filtraggio interno e una coda di decadimento di potenza (*power-tail*) che persiste dopo il termine del calcolo.
   - Se la finestra `baseline_post` venisse acquisita immediatamente dopo l'ultimo token senza un `teardown` esplicito e una coda di assestamento, la *power-tail* innalzerebbe artificialmente $P_{\text{post}}$, inducendo falsi fallimenti del gate di drift P4.12 o sovrastimando la baseline. CasualWatt isola pertanto lo scaricamento del modello (tramite `keep_alive: 0` della specifica **Ollama REST API**) seguito da una finestra osservabile configurabile (`teardown_power_tail_s`, valore predefinito `2.0 s`).

### Z.3.2 Regole di Quality Gating Indipendente per Fase e Trasparenza delle Soglie

Ogni segmento $k$ viene sottoposto **indipendentemente** al quality gate metrologico (`evaluate_quality_gate`) e a due verifiche aggiuntive specifiche per fase (`_evaluate_phase_segment`). Un aspetto architetturale cruciale è che **il declassamento di una fase breve (es. *prefill*) non invalida la fase contigua affidabile (es. *decode*) né corrompe la conservazione totale della sessione**.

La tabella seguente classifica con totale trasparenza ogni soglia e regola implementata, distinguendo i fondamenti fisici/bibliografici dalle guardie ingegneristiche conservative parametriche:

| Regola / Soglia Implementata | Valore nel Codice (`phases.py`) | Effetto sullo Stato del Segmento | Classificazione Epistemica e Fondamento |
| :--- | :--- | :--- | :--- |
| Identità e continuità contatore | `counter_id`, `method`, `domain` identici; $C(t_k) \ge C(t_{k-1})$, $t_k > t_{k-1}$ | Se violata $\to$ `INVALID` / `UNAVAILABLE` | **Vincolo fisico-metrologico** (impedisce delta cross-dispositivo o non monotonici) |
| Conservazione telescopica | $\left|\sum E_{\text{gross},k} - E_{\text{gross,tot}}\right| \le 10^{-6}\text{ J}$ | Flag booleano `conservation_verified` | **Teorema algebrico** (somma telescopica) + tolleranza IEEE 754 |
| Finestra minima NVML / DCGM | $\Delta t_{\min} = 1.0\text{ s}$ | Se $\Delta t_k < \Delta t_{\min}$: `VALID` $\to$ `QUALIFIED` | **Evidenza peer-reviewed + datasheet** (Yang et al., SC24 2024; NVML Docs) + scelta conservativa |
| Finestra minima RAPL / EMI / hwmon / ADL | $\Delta t_{\min} = 0.15\text{ s}$ | Se $\Delta t_k < \Delta t_{\min}$: `VALID` $\to$ `QUALIFIED` | **Evidenza peer-reviewed + datasheet** (Intel SDM; Hähnel et al., 2012; Khan et al., 2018; WDK EMI) |
| Finestra minima generica di fallback | $\Delta t_{\min} = 0.20\text{ s}$ | Se $\Delta t_k < \Delta t_{\min}$: `VALID` $\to$ `QUALIFIED` | **Guardia ingegneristica conservativa dichiarata** (per sensori generici non classificati) |
| Soglia severa di sotto-risoluzione | $\Delta t_k < 0.25 \cdot \Delta t_{\min}$ | Declassa a `INCONCLUSIVE` (con motivo `phase_duration_below_sensor_reliability_window`) | **Guardia ingegneristica conservativa dichiarata** (es. $<250\text{ ms}$ su NVML, $<37.5\text{ ms}$ su RAPL/EMI) |
| Cross-check temporale TTFT / Ollama | $\frac{|\Delta t_k - \Delta t_{\text{srv}}|}{\max(\Delta t_k, \Delta t_{\text{srv}})} > 0.35 \;\wedge\; |\Delta t_k - \Delta t_{\text{srv}}| > 0.05\text{ s}$ (su $\Delta t_k, \Delta t_{\text{srv}} > 0.05\text{ s}$) | Declassa `VALID` $\to$ `QUALIFIED` (motivo `ttft_ollama_timing_mismatch`) | **Specifica Ollama API + guardia ingegneristica dichiarata** (doppio criterio relativo+assoluto anti-rumore su denominatori piccoli) |
| Coda di assestamento teardown | `teardown_power_tail_s = 2.0 s` (configurabile da UI/CLI) | Finestra osservata dopo `keep_alive=0` prima di `baseline_post` | **Evidenza fisica** (*power-tail*, Burtscher et al., 2014) + **parametro configurabile di laboratorio** |
| Soglia di stabilità operativa (sensori interni) | $\text{CV} \le 10\%,\; \text{Deriva} \le 15\%,\; E_{\text{inc}} \ge 0$ (`qualified_for_gum = False`) | Entro soglia $\to$ `VALID` (`Stabile / Valido`); oltre soglia $\to$ `INVALID` (`Anomala`) | **Separazione stabilità operativa vs taratura GUM** (contatori OS/firmware EMI, RAPL, NVML privi di certificato di fabbrica $k=1$: l'assenza GUM è documentata globalmente in tesi e in un unico avviso UI, mentre gli strumenti certificati `qualified_for_gum = True` continuano a richiedere $\text{SNR} \ge 3.0$ e incertezza GUM completa) |
| Tetto epistemico per stime non misurate | `provenance != "measured_counter_checkpoint"` | Non può **mai** produrre `raw_status = "VALID"` | **Principio epistemico non aggirabile** (coerente con Capitoli X e Y) |

---

## Z.4 Architettura Full-Stack e Protocollo di Sincronizzazione del Ciclo di Vita

L'acquisizione affidabile dei checkpoint richiede sincronizzazione stretta tra il client/orchestratore che guida il runtime di inferenza e il processo che legge i contatori hardware locali. In CasualWatt questa sincronizzazione attraversa l'intero stack senza introdurre dipendenze esterne nel core Python:

```text
┌────────────────────────────┐   POST /api/bridge/session/{id}/mark   ┌───────────────────────────┐
│  Web Workbench (React/TS)  │ ─────────────────────────────────────► │   Express Proxy Server    │
│  o CLI Orchestrator (Py)   │ ◄───────────────────────────────────── │   (server.ts allowlist)   │
└─────────────┬──────────────┘   finish -> JSON + phase_breakdown     └─────────────┬─────────────┘
              │                                                                     │
              │ 1. cold_load / warm_up (opz.)                                       │ allowlist:
              │ 2. POST /api/generate (stream=True)                                 │ /session/{id}/mark
              │    └─ 1° chunk non vuoto (TTFT) ─► mark(decode, start)              │ /session/{id}/finish
              │ 3. POST /api/generate {keep_alive:0} + power-tail                   ▼
              ▼                                                       ┌───────────────────────────┐
┌────────────────────────────┐                                        │   HTTP Sensor Bridge      │
│   Runtime Locale Ollama    │                                        │ (bridge/http_server.py)   │
│ (load/prompt_eval/eval ns) │                                        │  • mark_phase() -> C(t_k) │
└────────────────────────────┘                                        │  • finish_session()       │
                                                                      └─────────────┬─────────────┘
                                                                                    │
                                                                                    ▼
                                                                      ┌───────────────────────────┐
                                                                      │   Phase Aggregator Core   │
                                                                      │  (measurement/phases.py)  │
                                                                      │  • Telescoping Sum Audit  │
                                                                      │  • Signed E_inc (no clamp)│
                                                                      │  • Dual GUM / Cons. Bound │
                                                                      │  • Independent Phase Gate │
                                                                      │  • Amortization E_eff(N)  │
                                                                      └───────────────────────────┘
```

### Z.4.1 Meccanismi Chiave Implementati nei Quattro Livelli

1. **Core Metrologico Python (`casualwatt/measurement/phases.py`):** Espone `InferencePhase`, `PhaseCheckpoint`, `PhaseEnergySegment`, `PhaseBreakdownSummary`, `resolve_min_reliable_phase_duration_s`, `normalize_phase_name` e `aggregate_phase_breakdown`. Supporta sia coppie esplicite `start`/`end` sia transizioni contigue implicite: l'invio di `mark("decode", "start")` chiude istantaneamente il segmento `prefill` aperto e avvia `decode` sulla **medesima lettura hardware $C(t_{\text{TTFT}})$**, garantendo continuità a zero perdita.
2. **HTTP Sensor Bridge (`casualwatt/bridge/http_server.py`) e Proxy Express (`server.ts`):**
   - Ogni `_ActiveBridgeSession` accumula una lista ordinata di `PhaseCheckpoint`.
   - La nuova rotta `POST /session/{id}/mark` (abilitata esplicitamente nell'allowlist `isAllowedBridgeSubpath` del proxy Express per la comunicazione sicura dal browser) acquisisce immediatamente una lettura diretta dal sensore attivo (`EnergySource.read()`) al momento della chiamata.
   - La rotta `POST /session/{id}/finish` accetta un body JSON opzionale contenente `token_counts` (`prompt_tokens`, `completion_tokens`) e `ollama_durations_s` (`load_duration_s`, `prompt_eval_duration_s`, `eval_duration_s`) e allega nella risposta l'oggetto completo `phase_breakdown` (schema `casualwatt.phase-breakdown/1`).
3. **Integrazione Runtime Ollama e Orchestratore CLI (`workloads/ollama.py`, `measurement/experiment.py`):**
   - `OllamaBackend.run` supporta la modalità streaming (`stream=True`) con callback `on_first_token` per catturare l'esatto istante TTFT, e il nuovo metodo `OllamaBackend.unload_model(model)` invia `{ "model": model, "prompt": "", "keep_alive": 0 }` secondo la documentazione ufficiale Ollama per forzare il rilascio deterministico della VRAM.
   - `PairedExperimentOrchestrator` (`ExperimentConfig`) integra `include_isolated_teardown: bool = False` e `teardown_power_tail_s: float = 2.0`, registrando i risultati di scaricamento in `ExperimentSummary.teardown_results` dopo le repliche.
4. **Servizi Frontend (`src/services/ollamaService.ts`, `src/utils/energyCalculator.ts`):**
   - Il client emette chiamate *fail-safe* `markBridgePhase` all'ingresso di ciascuna fase abilitata (`cold_load`, `warm_up`, `prefill`, `decode` al primo chunk non vuoto, `teardown`), così che un eventuale ritardo o indisponibilità temporanea della marcatura non interrompa mai la misura principale di sessione.
   - In modalità simulata o cloud, `buildModelledPhaseBreakdown` costruisce un breakdown esplicitamente qualificato come `modelled_timing_split` / `not_applicable` senza mai attribuire stato `VALID`.

---

## Z.5 Visualizzazione Interattiva, Esportazione e Tracciabilità dei Dati

### Z.5.1 Pannello Interattivo *Per-Phase Energy Breakdown* e Curva Live

Nel workbench web (`LiveTestBench.tsx` e `ResultsViewer.tsx`), la decomposizione per fase è presentata tramite il componente dedicato `PhaseBreakdownPanel.tsx`, progettato per massimizzare la leggibilità metrologica senza sovraccaricare l'operatore:

- **Controlli di Ciclo di Vita nel Live Test Bench:** Toggle espliciti per attivare `Cold-Load isolato`, `Warm-up diagnostico` e `Teardown + Tail` (con durata *power-tail* configurabile in secondi). In modalità Cloud API, tali toggle risultano disabilitati con nota esplicativa sulla non osservabilità del ciclo di vita remoto.
- **Bande di Fase sulla Curva di Potenza Live:** Il grafico SVG della potenza istantanea evidenzia le regioni temporali delle cinque fasi in tempo reale.
- **Vista Proporzionale Multi-Metrica:** Un selettore segmentato (`Incremental (J)` | `Gross (J)` | `Duration`) aggiorna simultaneamente la barra proporzionale impilata e l'evidenziazione incrociata con la tabella analitica sottostante.
- **KPI Ortogonali e Simulatore di Ammortamento:** Espone affiancati `Prefill J/in-tok` e `Decode J/out-tok`, seguiti da un selettore interattivo $N \in \{1, 10, 50, 100, 1000\}$ che calcola in tempo reale $E_{\text{eff}}(N)$ mostrando il calo progressivo dell'incidenza percentuale di `cold_load + teardown`.
- **Glifi Testuali di Qualità e Audit di Conservazione:** Ogni riga della tabella riporta provenienza, durata, potenza media, energia lorda/incrementale, incertezza e stato di qualità indipendente con glifi semantici non ambigui (`● Stabile / Valido`, `▲ Stimato / Qualificato` o `▲ Incerto`, `✖ Anomala` o `✖ Non disponibile`), accompagnati dal riepilogo di audit della conservazione ($\sum E_{\text{gross},k} = E_{\text{gross,tot}}$, residuo $r_{\text{cons}}$) e dai motivi diagnostici reali per le fasi declassate (sopprimendo le segnalazioni ripetitive di assenza certificato GUM, riassunte in un unico riquadro informativo in cima a *Report Risultati* e *Studio Report Tesi*). I risultati archiviati privi di telemetria per fase visualizzano uno stato vuoto esplicito e retrocompatibile.

### Z.5.2 Estensione Non Distruttiva dello Schema CSV e Report HTML

Per preservare integralmente la retrocompatibilità con il blocco canonico di 6 colonne di rete V3.2 (`NETWORK_CSV_TAIL_COLUMNS`, Capitolo X), l'esportatore CSV frontend (`exportCanonicalRunsToCsv` in `src/utils/energyCalculator.ts`) appende in coda un blocco ordinato di **8 nuove colonne di fase** senza spostare né rinominare alcuna colonna storica:

1. `cold_load_energy_j`: energia incrementale (o lorda se baseline assente) della fase `cold_load` [J] (cella vuota `""` se assente o `not_applicable`);
2. `warm_up_energy_j`: energia della fase diagnostica `warm_up` [J];
3. `prefill_energy_j`: energia della fase `prefill` [J];
4. `decode_energy_j`: energia della fase `decode` [J];
5. `teardown_energy_j`: energia della fase `teardown` [J];
6. `prefill_j_per_input_token`: intensità $e_{\text{prefill}}$ [$\text{J/token}_{\text{in}}$];
7. `decode_j_per_output_token`: intensità $e_{\text{decode}}$ [$\text{J/token}_{\text{out}}$];
8. `phase_conservation_verified`: esito booleano (`true` / `false`) dell'audit di conservazione telescopica.

Analogamente, `buildStandaloneHtmlReport` include una tabella dedicata *Per-Phase Energy Breakdown* con stato di qualità e residuo di conservazione per ciascun run che disponga del breakdown.

---

## Z.6 Verifica Ingegneristica e Validazione Formale (Test Automatici Verificati)

L'estensione per fase è stata verificata nell'ambiente di sviluppo corrente mediante l'esecuzione integrale della suite automatica multi-stack:

- **Suite Python (`casualwatt_core/tests`):** **91/91 test `unittest` superati** (`OK`, codice di uscita `0`), comprendenti i test sui contratti hardware, baseline, gating operativo e GUM, rete V3.2, motore cloud V4, compatibilità storica dei report tesi, **7 test unitari e di integrazione** dedicati alle fasi in `casualwatt_core/tests/test_phase_measurement.py` e i test end-to-end sullo script di studio Fase 2 in `casualwatt_core/tests/test_phase2_study.py`:
  1. `test_five_phase_exact_counter_conservation_and_amortization`: verifica della conservazione esatta su 5 fasi ($r_{\text{cons}} < 10^{-9}\text{ J}$), dei rapporti $\text{J/tok}_{\text{in}}$ e $\text{J/tok}_{\text{out}}$, dell'esclusione del `warm_up` e della curva $E_{\text{eff}}(N)$ per $N \in \{1, 10, 100\}$;
  2. `test_short_prefill_below_sensor_window_is_flagged_without_invalidating_decode`: verifica che un `prefill` di $25\text{ ms}$ su RAPL ($< 0.25 \times 150\text{ ms} = 37.5\text{ ms}$) venga marcato `INCONCLUSIVE` mentre il `decode` contiguo di $2.5\text{ s}$ rimanga `VALID` a conservazione intatta;
  3. `test_negative_incremental_phase_energy_is_never_clamped_to_zero`: verifica che un `teardown` con potenza media inferiore alla baseline ($15\text{ W} < 20\text{ W}$ per $2.0\text{ s}$) conservi $E_{\text{inc}} = -10.0\text{ J}$ senza clamping e venga qualificato `INCONCLUSIVE`;
  4. `test_nvml_threshold_and_ollama_timing_mismatch`: verifica delle soglie per sensore (`1.0 s` NVML vs `0.15 s` RAPL) e del declassamento a `QUALIFIED` con motivo `ttft_ollama_timing_mismatch` in presenza di divergenza tra durata misurata ($1.0\text{ s}$) e server Ollama ($0.25\text{ s}$);
  5. `test_http_bridge_mark_and_finish_returns_conserved_phase_breakdown`: test end-to-end su server HTTP Bridge reale locale (`POST /session/begin` $\to$ `/mark` $\to$ `/finish`) con verifica del JSON `phase_breakdown` e della conservazione;
  6. `test_ollama_backend_unload_and_first_token_hook`: verifica dell'invocazione del callback `on_first_token` in streaming e dell'invio di `keep_alive: 0` con `prompt: ""` in `unload_model`;
  7. `test_orchestrator_isolated_teardown`: verifica dell'esecuzione isolata di `cold_load`, `warmup` e `teardown` con *power-tail* in `PairedExperimentOrchestrator`.
- **Verifica Frontend & TypeScript:** Superamento completo dei **21 gruppi di test unitari** (`scripts/test_evaluation_methods.ts`), di `tsc --noEmit` (`0` errori di tipo) e della compilazione di produzione Vite (`npm run build`).

### Z.6.1 Tabella di Verifica Deterministica su Contatore Controllato (Test 1)

> **Avvertenza metodologica:** I valori riportati nella tabella seguente appartengono al vettore deterministico di verifica software (`test_five_phase_exact_counter_conservation_and_amortization`, sensore simulato `linux_rapl`, baseline $P_{\text{base}} = 20.0\text{ W}$, $N_{\text{in}} = 350$, $N_{\text{out}} = 160$). Essi certificano la correttezza algebrica dell'implementazione e **non** costituiscono una misura empirica su hardware fisico.

| Fase | Intervallo [s] | $\Delta t_k$ [s] | $\bar{P}_k$ [W] | $E_{\text{gross},k}$ [J] | $E_{\text{base},k}$ [J] | $E_{\text{inc},k}$ [J] | Intensità per token | Qualità (`raw_status`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `cold_load` | $[0.0,\; 2.0]$ | $2.0$ | $55.0$ | $110.0$ | $40.0$ | $70.0$ | — | `VALID` |
| `warm_up` | $[2.0,\; 3.0]$ | $1.0$ | $45.0$ | $45.0$ | $20.0$ | $25.0$ | — *(escluso da $E_{\text{eff}}$)* | `VALID` |
| `prefill` | $[3.0,\; 3.5]$ | $0.5$ | $90.0$ | $45.0$ | $10.0$ | $35.0$ | $0.100\;\text{J/tok}_{\text{in}}$ | `VALID` |
| `decode` | $[3.5,\; 7.5]$ | $4.0$ | $60.0$ | $240.0$ | $80.0$ | $160.0$ | $1.000\;\text{J/tok}_{\text{out}}$ | `VALID` |
| `teardown` | $[7.5,\; 9.5]$ | $2.0$ | $28.0$ | $56.0$ | $40.0$ | $16.0$ | — | `VALID` |
| **Totale / Audit** | $[0.0,\; 9.5]$ | **$9.5$** | **$52.21$** | **$496.0$** | **$190.0$** | **$306.0$** | **$r_{\text{cons}} < 10^{-9}\text{ J}$** | **Conservato (`true`)** |

Dal medesimo vettore di verifica risultano $E_{\text{overhead}} = 70.0 + 16.0 = 86.0\text{ J}$, $E_{\text{marg}} = 35.0 + 160.0 = 195.0\text{ J}$ e la curva di ammortamento verificata: $E_{\text{eff}}(1) = 281.00\text{ J}$, $E_{\text{eff}}(10) = 203.60\text{ J}$, $E_{\text{eff}}(100) = 195.86\text{ J}$.

---

## Z.7 Protocollo Sperimentale Riproducibile e Tabelle Pronte per Campagne Reali

Per guidare la futura campagna di misurazione fisica in laboratorio senza mescolare congetture ai dati, si definisce il protocollo operativo standard eseguibile integralmente tramite CasualWatt (CLI o Live Test Bench collegato al Sensor Bridge).

### Z.7.1 Procedura Operativa di Laboratorio

1. **Precondizioni e Quiescenza:** Disabilitare aggiornamenti automatici, processi di indicizzazione e risparmio energetico dinamico non documentato; verificare lo stato di alimentazione AC e registrare modello CPU/GPU, driver, versione Ollama, sensore attivo (`linux_rapl`, `windows_emi` o `nvidia_nvml`) e temperatura iniziale.
2. **Baseline Pre/Post Simmetrica (`baseline-v2`):** Utilizzare la configurazione congelata P1.3/v2 con verifica automatica di CV% e drift P4.12.
3. **Matrice Fattoriale $N_{\text{in}} \times N_{\text{out}}$:** Eseguire almeno $R \ge 5$ repliche indipendenti per ciascuna combinazione di:
   - *Prompt breve* ($\sim 64\text{ token}$, per stressare la soglia di risoluzione sub-secondo del `prefill`) vs *Prompt lungo* ($\sim 1024\text{–}2048\text{ token}$, per portare il `prefill` sopra $\Delta t_{\min}$ anche su NVML);
   - *Output breve* ($\sim 64\text{ token}$) vs *Output lungo* ($\sim 256\text{–}512\text{ token}$).
4. **Sequenza di Isolamento Completo:** Per ciascun modello candidato, eseguire: *(a)* scaricamento preventivo (`keep_alive: 0`) e attesa di stabilizzazione; *(b)* sessione con `Cold-Load isolato` + `Warm-up diagnostico` + inferenza strumentata (`prefill` $\to$ `decode` con frontiera TTFT) + `Teardown + Tail` (`teardown_power_tail_s` $\ge 2.0\text{ s}$); *(c)* serie di $N$ richieste consecutive a modello caldo (*warm*) per confrontare $E_{\text{eff}}(N)$ predetto con l'energia media empirica su $N$ richieste.
5. **Criteri di Accettazione:** Riportare integralmente anche i segmenti `QUALIFIED` o `INCONCLUSIVE` senza filtrarli silenziosamente, preservare eventuali $E_{\text{inc},k} < 0$ e allegare sempre `conservation_verified` e `conservation_residual_j`.

### Z.7.2 Risultati Sperimentali Raccolti (5 Fasi Isolate, Prefill vs Decode e Ammortamento)

Le tabelle seguenti raccolgono i risultati empirici acquisiti sul campo tra il 7 e l'8 dicembre 2026 mantenendo rigorosamente separati i domini hardware/OS: **Linux Live USB (`linux-rapl`, CPU Intel Core i9-13900HK, $\Delta t_{\min} = 150\text{ ms}$)**, **Windows 11 (`emi-counter`, medesimo silicio Core i9-13900HK, $\Delta t_{\min} = 150\text{ ms}$)** e **Google Colab NVIDIA Tesla T4 (`nvml-energy`, $\Delta t_{\min} = 1000\text{ ms}$)**. Le **Tabelle Z.7.1 e Z.7.3** documentano le due campagne complete di Fase 2 eseguite con lo script `run_phase2_lifecycle_study.py` ($4$ modelli locali, $R=2$ repliche complete a 5 fasi con `num_predict=256` e burst di ammortamento a $N=10$ richieste consecutive con `num_predict=128`, `teardown_tail=2.0 s`), mentre la **Tabella Z.7.2** sintetizza il confronto *prefill vs decode* sulle `720` segmentazioni delle campagne appaiate complete (`810` esecuzioni totali, trattate a livello di sessione in `docs/Capitolo_Tesi_Campagna_Sperimentale_Windows_Colab.md`).

#### Tabella Z.7.1 — Profilazione Energetica a 5 Fasi con `cold_load` e `teardown` Isolati (Core i9-13900HK, Media su $R=2$ repliche per OS/sensore)

La tabella riporta le medie aritmetiche sulle $R=2$ repliche di `E_inc` e durata per ciascuna fase. Secondo il principio *fail-closed*, lo stato riportato riflette fedelmente il verdetto del gate per i singoli run (`INC` = `INCONCLUSIVE` per assenza di taratura GUM $k=1$ o moderato drift/CV; `INV` = `INVALID` quando $\text{CV} > 10\%$ o $\text{Deriva} > 15\%$ della baseline). Su **entrambi** i sistemi operativi il residuo di conservazione telescopica lordo è identicamente $r_{\text{cons}} = 0.0\text{ J}$ su tutti i 16 run ($8$ Linux + $8$ Windows): il flag `conservation_verified` su `five_phase_runs` risulta `False` nei run marcati `INVALID` esclusivamente perché `aggregate_phase_breakdown` richiede sia $r_{\text{cons}} \le 10^{-6}\text{ J}$ sia l'assenza di segmenti `INVALID`.

| Modello (Quant.) | Ambiente & Sensore | $N_{\text{in}} / N_{\text{out}}$ | $E_{\text{cold}}$ [J] | $E_{\text{warm}}$ [J] | $E_{\text{prefill}}$ [J] ($\Delta t$, $e_{\text{pre}}$) | $E_{\text{decode}}$ [J] ($\Delta t$, $e_{\text{dec}}$) | $E_{\text{teardown}}$ [J] | Stato Gate & $r_{\text{cons}}$ |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `Qwen3-0.6B-Q6_K` | Linux Live — RAPL ($150\text{ ms}$) | $308 / 256$ | $12.66$ | $4.48$ | $19.02$ ($0.58\text{ s}$, $0.0617$) | $123.55$ ($4.43\text{ s}$, $0.4826$) | $1.16$ | `INC` / `INV` ($0.0\text{ J}$) |
| `llama3.2:3b` | Linux Live — RAPL ($150\text{ ms}$) | $272 / 256$ | $40.63$ | $8.69$ | $96.33$ ($2.78\text{ s}$, $0.3542$) | $426.98$ ($14.62\text{ s}$, $1.6679$) | $1.75$ | `INC` su baseline stabile ($0.0\text{ J}$, `True`) |
| `llama3.1:8b` | Linux Live — RAPL ($150\text{ ms}$) | $257 / 256$ | $59.33$ | $18.53$ | $215.69$ ($7.73\text{ s}$, $0.8393$) | $866.25$ ($41.72\text{ s}$, $3.3838$) | $2.57$ | `INV` *(drift $20\text{–}28\%$)* ($0.0\text{ J}$) |
| `llama3.2:3b-instruct-q4_K_M` | Linux Live — RAPL ($150\text{ ms}$) | $272 / 256$ | $37.57$ | $8.12$ | $89.57$ ($3.11\text{ s}$, $0.3293$) | $392.97$ ($16.92\text{ s}$, $1.5350$) | $0.36$ *($-1.56$ / $+2.29$)* | `INV` *(drift $50\text{–}68\%$)* ($0.0\text{ J}$) |
| `Qwen3-0.6B-Q6_K` | Windows 11 — EMI ($150\text{ ms}$) | $407 / 256$ | $20.12$ | $4.84$ | $23.62$ ($0.86\text{ s}$, $0.0580$) | $126.71$ ($5.50\text{ s}$, $0.4949$) | $1.96$ | `INV` *(CV pre $14\text{–}27\%$)* ($0.0\text{ J}$) |
| `llama3.2:3b` | Windows 11 — EMI ($150\text{ ms}$) | $361 / 256$ | $37.63$ | $7.21$ | $91.60$ ($3.01\text{ s}$, $0.2537$) | $380.66$ ($17.17\text{ s}$, $1.4870$) | $9.69$ | `INV` *(CV/drift `Bilanciato`)* ($0.0\text{ J}$) |
| `llama3.1:8b` | Windows 11 — EMI ($150\text{ ms}$) | $346 / 204$ | $69.99$ | $16.30$ | $225.73$ ($7.00\text{ s}$, $0.6524$) | $689.21$ ($29.37\text{ s}$, $3.3785$) | $4.52$ | `INV` *(CV/drift `Bilanciato`)* ($0.0\text{ J}$) |
| `llama3.2:3b-instruct-q4_K_M` | Windows 11 — EMI ($150\text{ ms}$) | $361 / 256$ | $35.06$ | $7.01$ | $94.32$ ($3.10\text{ s}$, $0.2613$) | $382.50$ ($17.35\text{ s}$, $1.4942$) | $5.05$ *($-3.16$ / $+13.25$)* | `INV` *(CV/drift `Bilanciato`)* ($0.0\text{ J}$) |

**Osservazioni chiave dalla Tabella Z.7.1:** *(i)* Su entrambi gli OS sono documentati empiricamente segmenti di `teardown` con energia incrementale negativa (`-1.56 J` su Linux RAPL e `-3.16 J` su Windows EMI, entrambi nella replica 1 di `llama3.2:3b-instruct-q4_K_M` con baseline post-carico elevata), preservati integralmente senza *clamping* a zero in aderenza al teorema della Sezione Z.2.2; *(ii)* su Windows 11 (profilo energetico `Bilanciato`, pur con `cpu_idle = 99.2%` al pre-check), brevi risvegli di background del sistema operativo producono `CV` di baseline tra `14.2%` e `53.1%` rispetto al regime più quieto di Linux Live (`CV` fino a `3.0%` su `llama3.2:3b`), dimostrando in campo la sensibilità diagnostica del gate di stabilità; *(iii)* nonostante la diversa dispersione del fondo, le intensità marginali per token convergono fortemente sullo stesso silicio (`Qwen3-0.6B`: $e_{\text{dec}} = 0.4949$ vs $0.4826\;\text{J/tok}_{\text{out}}$, rapporto $e_{\text{dec}}/e_{\text{pre}} = 8.53\times$ su Windows vs $7.82\times$ su Linux; `llama3.1:8b`: $e_{\text{dec}} = 3.3785$ vs $3.3838\;\text{J/tok}_{\text{out}}$, scarto $<0.2\%$).

#### Tabella Z.7.2 — Confronto Empirico di Intensità Energetica (*Prefill* vs *Decode*) e Sensibilità alla Finestra del Sensore (Campagne 2026-12-07/08, `baseline-v2`, $R=18$ run/modello)

I valori medi di durata, energia incrementale e intensità ponderata sui token ($\sum E_{\text{inc}} / \sum N_{\text{tok}}$) sono calcolati sui segmenti `VALID` (`Stabile / Valido`); per i regimi completamente sotto finestra ($\Delta t < \Delta t_{\min}$) vengono riportati la durata media osservata su tutti i 18 segmenti e il conteggio esatto dei verdetti. Su `LINUX-DEC08` (`linux-rapl`, `--baseline-max-cv 10.0`), i blocchi che non superano il gate rigido sulla baseline vengono esclusi *fail-closed* come `UNAVAILABLE` senza sottrarre una baseline instabile.

| Modello | Sensore ($\Delta t_{\min}$) | $\Delta t_{\text{prefill}}$ medio [ms] | Segmenti `prefill` `VALID` | $e_{\text{prefill}}$ [$\text{J/tok}_{\text{in}}$] | $\Delta t_{\text{decode}}$ medio [ms] | Segmenti `decode` `VALID` | $e_{\text{decode}}$ [$\text{J/tok}_{\text{out}}$] | Rapporto $e_{\text{decode}} / e_{\text{prefill}}$ |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `Qwen3-0.6B-Q6_K` | Colab Tesla T4 — NVML ($1000\text{ ms}$) | $68.4$ *(tutti $<1000\text{ ms}$)* | $0 / 18$ (`18 INCONCLUSIVE`) | n.d. *(sub-finestra)* | $3772.8$ | **$18 / 18$ (`VALID`)** | $0.1860$ | n.d. *(`prefill` sub-soglia)* |
| `llama3.1:8b` | Colab Tesla T4 — NVML ($1000\text{ ms}$) | $92.5$ *(tutti $<1000\text{ ms}$)* | $0 / 18$ (`18 INCONCLUSIVE`) | n.d. *(sub-finestra)* | $5911.9$ *(su 15 validi)* | **$15 / 18$ (`VALID`)** *(3 `INCONCLUSIVE`)* | $1.0653$ | n.d. *(`prefill` sub-soglia)* |
| `llama3.2:3b` | Colab Tesla T4 — NVML ($1000\text{ ms}$) | $74.3$ *(tutti $<1000\text{ ms}$)* | $0 / 18$ (`18 INCONCLUSIVE`) | n.d. *(sub-finestra)* | $8800.9$ *(su 12 validi)* | **$12 / 18$ (`VALID`)** *(6 `INCONCLUSIVE`)* | $0.5189$ | n.d. *(`prefill` sub-soglia)* |
| `functiongemma:270m-it-fp16` | Colab Tesla T4 — NVML ($1000\text{ ms}$) | $38.3$ *(tutti $<1000\text{ ms}$)* | $0 / 18$ (`18 INCONCLUSIVE`) | n.d. *(sub-finestra)* | $289.2$ *(tutti $<1000\text{ ms}$)* | $0 / 18$ (`18 INCONCLUSIVE`) | n.d. *(sub-finestra)* | n.d. |
| `Qwen3-0.6B-Q6_K` | Windows 11 — EMI ($150\text{ ms}$) | $222.2$ *(su 4 validi)* | **$4 / 18$ (`VALID`)** *(9 `INC`, 3 `INV`, 2 `UNAV`)* | $0.0653$ | $16747.9$ *(su 13 validi)* | **$13 / 18$ (`VALID`)** *(3 `INV`, 2 `UNAV`)* | $0.5312$ | **$8.13\times$** |
| `llama3.1:8b` | Windows 11 — EMI ($150\text{ ms}$) | $546.4$ *(su 15 validi)* | **$15 / 18$ (`VALID`)** *(2 `INV`, 1 `UNAV`)* | $0.2042$ | $26277.7$ *(su 15 validi)* | **$15 / 18$ (`VALID`)** *(2 `INV`, 1 `UNAV`)* | $3.5018$ | **$17.15\times$** |
| `llama3.2:3b` | Windows 11 — EMI ($150\text{ ms}$) | $716.4$ *(su 5 validi)* | **$5 / 18$ (`VALID`)** *(10 `INC`, 3 `INV`)* | $0.2427$ | $41736.2$ *(su 13 validi)* | **$13 / 18$ (`VALID`)** *(2 `INC`, 3 `INV`)* | $1.9147$ | **$7.89\times$** |
| `functiongemma:270m-it-fp16` | Windows 11 — EMI ($150\text{ ms}$) | $87.9$ *(tutti $<150\text{ ms}$)* | $0 / 18$ (`18 non validi`: 15 `INC`, 2 `INV`, 1 `UNAV`) | n.d. *(sub-finestra)* | $738.6$ *(su 15 validi)* | **$15 / 18$ (`VALID`)** *(2 `INV`, 1 `UNAV`)* | $0.4107$ | n.d. *(`prefill` sub-soglia)* |
| `Qwen3-0.6B-Q6_K` | Linux Live — RAPL ($150\text{ ms}$) | $332.7$ *(su 6 validi)* | **$6 / 18$ (`VALID`)** *(12 `INC`)* | $0.0401$ | $20841.4$ | **$18 / 18$ (`VALID`)** | $0.2421$ | **$6.04\times$** |
| `llama3.1:8b` | Linux Live — RAPL ($150\text{ ms}$) | $184.1$ *(1 valido; $\Delta t_{\text{all}}=876.1$)* | **$1 / 18$ (`VALID`)** *(17 `UNAV`)* | $0.0560$ | $35353.7$ *(1 valido)* | **$1 / 18$ (`VALID`)** *(17 `UNAV`)* | $3.5948$ | $64.19\times$ *(n=1)* |
| `llama3.2:3b` | Linux Live — RAPL ($150\text{ ms}$) | $1408.7$ *(su 6 validi)* | **$6 / 18$ (`VALID`)** *(12 `INC`)* | $0.1930$ | $20520.8$ *(su 15 validi)* | **$15 / 18$ (`VALID`)** *(3 `INC`)* | $0.8968$ | **$4.65\times$** |
| `functiongemma:270m-it-fp16` | Linux Live — RAPL ($150\text{ ms}$) | $69.4$ *(tutti $<150\text{ ms}$)* | $0 / 18$ (`12 UNAV`, 6 `INC`) | n.d. *(sub-finestra)* | $673.9$ *(su 6 validi)* | **$6 / 18$ (`VALID`)** *(12 `UNAV`)* | $0.2027$ | n.d. *(`prefill` sub-soglia)* |

**Evidenza empirica dalla Tabella Z.7.2 (3 ambienti, `720` segmenti complessivi):** I dati confermano sperimentalmente il modello Roofline (Sezione Z.1) e il limite fisico di **Yang et al. (SC24, 2024)** (Sezione Z.8.1): *(i)* su GPU T4 via NVML (`1000 ms`), **nessuno dei 72 segmenti di `prefill`** sui task MAEF standard ($N_{\text{in}} \approx 75\text{–}94$ token, $\Delta t = 38\text{–}93\text{ ms}$) supera la soglia conservativa e viene onestamente trattenuto come `INCONCLUSIVE`, mentre su Windows 11 EMI (`150 ms`) `llama3.1:8b` raggiunge **`15/18` segmenti `prefill` `VALID`** ($0.2042\;\text{J/tok}_{\text{in}}$); *(ii)* nel regime stazionario su CPU Windows 11, il costo marginale per token di `decode` risulta da **$7.89\times$ a $17.15\times$** superiore rispetto a quello di `prefill`; *(iii)* su **Linux Live RAPL (`150 ms`)**, nel partizionamento `baseline-legacy-v1` (dove il processore rientra nel regime C-state profondo $P_{\text{base}} \approx 5.2\text{–}6.2\text{ W}$ prossimo ai $3.4\text{ W}$ di Windows 11), le intensità per fase convergono quantitativamente con Windows 11 EMI sul medesimo silicio: **`Qwen3-0.6B-Q6_K`** registra $e_{\text{prefill}} = 0.0680$ vs $0.0653\;\text{J/tok}_{\text{in}}$, $e_{\text{decode}} = 0.4916$ vs $0.5312\;\text{J/tok}_{\text{out}}$ e rapporto **`7.23×`** (vs `8.13×`), mentre **`llama3.1:8b`** (`11/18` `VALID`) ottiene $e_{\text{prefill}} = 0.2766$ vs $0.2042\;\text{J/tok}_{\text{in}}$, $e_{\text{decode}} = 3.6218$ vs $3.5018\;\text{J/tok}_{\text{out}}$ e rapporto **`13.09×`** (vs `17.15×`). Su tutti i `288` segmenti acquisiti con RAPL (`144` run × 2 fasi), `conservation_verified` risulta **`True` (`r_cons = 0.0 J`) al `100,0%`**.

#### Tabella Z.7.3 — Verifica Empirica dell'Ammortamento dell'Overhead di Ciclo di Vita $E_{\text{eff}}(N)$ (Linux Live RAPL vs Windows 11 EMI sul medesimo Core i9-13900HK, burst $N=10$, `num_predict=128`)

Nella tabella seguente, il valore teorico $E_{\text{eff}}(1)_{\text{Mod.}} = E_{\text{overhead}} + \bar{E}_{\text{marg}}$ (dove $\bar{E}_{\text{marg}}$ è la media delle $N=10$ richieste a caldo successive al `warm_up`) è affiancato al valore empirico isolato della sola prima richiesta post-warm-up ($E_{\text{overhead}} + E_{\text{req},1}$). Tutte le sessioni su Windows 11 EMI hanno raggiunto `conservation_verified = True` con residuo esatto $r_{\text{cons}} = 0.0\text{ J}$ (su Linux Live RAPL, il residuo di $\le 2 \times 10^{-4}\text{ J}$ nei primi tre burst riflette il solo arrotondamento a 4 decimali prima della correzione in virgola mobile esatta).

| Modello & Ambiente | $E_{\text{overhead}}$ [J] | $\bar{E}_{\text{marg}}$ [J] | $E_{\text{eff}}(1)$ [J] (Mod. / Emp. req1) | $E_{\text{eff}}(10)$ [J] (Mod. = Emp.) | $E_{\text{eff}}(50)$ [J] (Mod.) | $E_{\text{eff}}(100)$ [J] (Mod.) | Quota Overhead $N=1 \to N=100$ [%] |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `Qwen3-0.6B-Q6_K` (Linux RAPL) | $13.94$ | $63.35$ | $77.28$ / $93.01$ | $64.74$ | $63.62$ | $63.49$ | $18.0\% \to 0.2\%$ |
| `llama3.2:3b` (Linux RAPL) | $39.99$ | $223.21$ | $263.20$ / $345.26$ | $227.21$ | $224.01$ | $223.61$ | $15.2\% \to 0.2\%$ |
| `llama3.1:8b` (Linux RAPL) | $60.53$ | $453.27$ | $513.80$ / $700.18$ | $459.32$ | $454.48$ | $453.88$ | $11.8\% \to 0.1\%$ |
| `llama3.2:3b-instruct-q4_K_M` (Linux RAPL) | $33.82$ | $203.57$ | $237.39$ / $314.74$ | $206.95$ | $204.25$ | $203.91$ | $14.2\% \to 0.2\%$ |
| `Qwen3-0.6B-Q6_K` (Windows 11 EMI) | $18.77$ | $65.69$ | $84.47$ / $103.15$ | $67.57$ | $66.07$ | $65.88$ | $22.2\% \to 0.3\%$ |
| `llama3.2:3b` (Windows 11 EMI) | $37.72$ | $216.84$ | $254.56$ / $350.01$ | $220.61$ | $217.59$ | $217.21$ | $14.8\% \to 0.2\%$ |
| `llama3.1:8b` (Windows 11 EMI) | $73.46$ | $472.24$ | $545.70$ / $742.36$ | $479.59$ | $473.71$ | $472.97$ | $13.5\% \to 0.2\%$ |
| `llama3.2:3b-instruct-q4_K_M` (Windows 11 EMI) | $39.68$ | $207.85$ | $247.53$ / $320.16$ | $211.82$ | $208.64$ | $208.24$ | $16.0\% \to 0.2\%$ |

**Convergenza cross-OS e transitorio residuo post-warm-up (Tabella Z.7.3):** Confrontando le due campagne sul medesimo processore Core i9-13900HK, l'energia marginale media $\bar{E}_{\text{marg}}$ misurata via **Windows 11 EMI** differisce da **Linux Live RAPL** solo del **$+3.7\%$** su `Qwen3-0.6B` ($65.69$ vs $63.35\text{ J}$), **$-2.9\%$** su `llama3.2:3b` ($216.84$ vs $223.21\text{ J}$), **$+4.2\%$** su `llama3.1:8b` ($472.24$ vs $453.27\text{ J}$) e **$+2.1\%$** su `llama3.2:3b-instruct-q4_K_M` ($207.85$ vs $203.57\text{ J}$). Su entrambi i sistemi operativi si osservano due fenomeni convergenti: *(a)* l'incidenza dell'overhead fisso (`cold_load + teardown`) cala dal **$11.8\%\text{–}22.2\%$** a $N=1$ fino allo **$0.1\%\text{–}0.3\%$** a $N=100$, e *(b)* la prima richiesta estesa dopo un breve `warm_up` (`req1`) consuma sistematicamente il **$33\%\text{–}48\%$** in più rispetto al plateau stazionario `req2..req10` (es. su Windows EMI `312.29 J` vs `206.22 J` medi su `llama3.2:3b`; `668.90 J` vs `450.39 J` su `llama3.1:8b`), confermando empiricamente l'importanza della separazione del regime transitorio formulata da Georges, Buytaert & Eeckhout (2007).

---

## Z.8 Limiti Metodologici Residui e Sviluppi Futuri

In linea con i principi di trasparenza scientifica di CasualWatt, si evidenziano quattro limiti strutturali della decomposizione per fase e le corrispondenti direzioni di ricerca futura:

1. **Risoluzione sub-secondo di NVML su *prefill* brevi:** Sulle GPU NVIDIA moderne, un *prefill* di pochi millisecondi cade inevitabilmente sotto $\Delta t_{\min} = 1.0\text{ s}$ (Yang et al., 2024) e viene onestamente declassato a `QUALIFIED` o `INCONCLUSIVE`. Sviluppi futuri includono protocolli a *micro-batching ripetuto* del solo prefill (a `num_predict=1` in ciclo controllato) e la sincronizzazione hardware con wattmetri esterni ad alta frequenza ($\ge 1\text{ kHz}$).
2. **Latenza di loopback HTTP sul confine TTFT:** Nel flusso web (`LiveTestBench` $\to$ Express $\to$ Sensor Bridge), la ricezione del primo chunk streaming sul client introduce un piccolo ritardo di trasporto locale rispetto all'istante interno al runtime Ollama. Tale scostamento è oggi diagnosticato automaticamente tramite `ttft_ollama_timing_mismatch`, ma un'integrazione nativa in-process con runtime C++/Python (es. `llama.cpp` / `vLLM`) consentirebbe marcature a livello sub-millisecondo.
3. **Caratterizzazione empirica della costante di tempo del *power-tail*:** La durata ottimale della coda di `teardown` varia in funzione della massa termica e delle curve delle ventole della GPU/workstation (Burtscher et al., 2014); un'estensione futura potrà stimare automaticamente l'istante di ritorno stazionario alla baseline invece di affidarsi a un parametro fisso configurabile (`teardown_power_tail_s`).
4. **Opacità del ciclo di vita su API cloud:** Finché i provider cloud non esporranno telemetria energetica verificata per richiesta e per fase, le fasi `cold_load`, `warm_up` e `teardown` rimarranno strutturalmente `not_applicable` lato client, mentre `prefill` e `decode` in ambito cloud resteranno confinate allo statuto `MODELLED` (Capitolo Y).

---

## Z.9 Riferimenti Bibliografici e Documentazione Primaria

1. **Williams, S., Waterman, A., & Patterson, D. (2009).** *Roofline: An Insightful Visual Performance Model for Multicore Architectures.* Communications of the ACM, 52(4), 65–76. DOI: `10.1145/1498765.1498785`.
2. **Patel, P., Choukse, E., Zhang, C., Shah, A., Goiri, Í., Maleki, S., & Bianchini, R. (2024).** *Splitwise: Efficient Generative LLM Inference Using Phase Splitting.* Proceedings of the 51st ACM/IEEE Annual International Symposium on Computer Architecture (ISCA 2024). DOI: `10.1109/ISCA59077.2024.00019` (`arXiv:2311.18677`).
3. **Zhong, Y., Liu, S., Chen, J., Hu, J., Zhu, Y., Liu, X., Jin, X., & Zhang, H. (2024).** *DistServe: Disaggregating Prefill and Decoding for Goodput-optimized Large Language Model Serving.* Proceedings of the 18th USENIX Symposium on Operating Systems Design and Implementation (OSDI 2024). DOI: `10.48550/arXiv.2401.09670` (`arXiv:2401.09670`).
4. **Samsi, S., Zhao, D., McDonald, J., Li, B., Michaleas, A., Jones, M., Bergeron, W., Kepner, J., Tiwari, D., & Gadepally, V. (2023).** *From Words to Watts: Benchmarking the Energy Costs of Large Language Model Inference.* 2023 IEEE High Performance Extreme Computing Conference (HPEC). DOI: `10.1109/HPEC58863.2023.10363447`.
5. **Yang, Z., Adámek, K., & Armour, W. (2024).** *Part-time Power Measurements: nvidia-smi's Lack of Attention.* Proceedings of the International Conference for High Performance Computing, Networking, Storage and Analysis (SC24). DOI: `10.1109/SC41406.2024.00028` (`arXiv:2312.02741`).
6. **Burtscher, M., Zecena, I., & Zong, Z. (2014).** *Measuring GPU Power with the K20 Built-in Sensor.* Proceedings of the 7th Workshop on General Purpose Processing Using GPUs (ACM GPGPU-7). DOI: `10.1145/2588768.2576783`.
7. **Hähnel, M., Döbel, B., Völp, M., & Härtig, H. (2012).** *Measuring Energy Consumption for Short Code Paths Using RAPL.* ACM SIGMETRICS Performance Evaluation Review, 40(3), 13–17. DOI: `10.1145/2425248.2425252`.
8. **Khan, K. N., Hirki, M., Niemi, T., Nurminen, J. K., & Ou, Z. (2018).** *RAPL in Action: Experiences in Using RAPL for Power Measurements.* ACM Transactions on Modeling and Performance Evaluation of Computing Systems (TOMPECS), 3(2), Article 9. DOI: `10.1145/3177754`.
9. **Georges, A., Buytaert, D., & Eeckhout, L. (2007).** *Statistically Rigorous Java Performance Evaluation.* Proceedings of the 22nd Annual ACM SIGPLAN Conference on Object-Oriented Programming, Systems, Languages, and Applications (OOPSLA 2007). DOI: `10.1145/1297027.1297033`.
10. **JCGM 100:2008 (GUM).** *Evaluation of Measurement Data — Guide to the Expression of Uncertainty in Measurement.* Joint Committee for Guides in Metrology (BIPM).
11. **Chung, J.-W., Ma, J. J., Wu, R., Liu, J., Kweon, O. J., Xia, Y., Wu, Z., & Chowdhury, M. (2025).** *The ML.ENERGY Benchmark: Toward Automated Inference Energy Measurement and Optimization.* `arXiv:2505.06371v2`, DOI: `10.48550/arXiv.2505.06371`.
12. **Niu, C., Zhang, W., Li, J., Zhao, Y., Wang, T., Wang, X., & Chen, Y. (2025 / AAAI '26).** *TokenPowerBench: Benchmarking the Power Consumption of LLM Inference.* `arXiv:2512.03024v1`, DOI: `10.48550/arXiv.2512.03024`.
13. **Pizzini Cavagna, H., Proia, A., Madella, G., Esposito, G. B., Antici, F., Cesarini, D., Kiziltan, Z., & Bartolini, A. (2026).** *SweetSpot: An Analytical Model for Predicting Energy Efficiency of LLM Inference.* `arXiv:2602.05695v2`, DOI: `10.48550/arXiv.2602.05695`.
14. **NVIDIA Corporation.** *NVIDIA Management Library (NVML) API Reference — `nvmlDeviceGetTotalEnergyConsumption`.* Documentazione ufficiale NVIDIA Developer.
15. **Intel Corporation.** *Intel® 64 and IA-32 Architectures Software Developer's Manual, Volume 3B: System Programming Guide — Running Average Power Limit (RAPL) Interfaces.*
16. **Microsoft Corporation.** *Windows Driver Kit (WDK) — Energy Metering Interface (`emi.h`, `IOCTL_EMI_GET_MEASUREMENT`, `EMI_CHANNEL_MEASUREMENT_DATA`).* Microsoft Learn Documentation.
17. **Ollama.** *Ollama REST API Reference (`/api/generate`: streaming NDJSON, `keep_alive`, `load_duration`, `prompt_eval_duration`, `eval_duration`).* Documentazione ufficiale Ollama.
