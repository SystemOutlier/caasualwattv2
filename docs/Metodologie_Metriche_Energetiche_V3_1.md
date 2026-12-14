# Metodologie e Metriche Energetiche — CasualWatt (Revisione Metrologica: Propagazione Duale e Baseline)

**Stato documento:** Specifica metodologica consolidata (estensione rispetto al documento preliminare `Metodologie_Metriche_Energetiche_19ab4f9e.md`, preservato integralmente senza modifiche).  
**Ambito:** CasualWatt (`casualwatt_core` Python, Sensor Bridge HTTP, Express Server `server.ts`, Frontend TypeScript `src/utils/energyCalculator.ts`).  
**Principio di tracciabilità:** Ogni equazione, costante e procedura in questo documento è classificata in modo netto in una di tre categorie mutuamente esclusive:
1. **Implementato e verificato nel codice CasualWatt** (con verifica numerica e di parità Python↔TypeScript tramite test automatici);
2. **Modellato o stimato** (modelli analitici, euristiche o fattori di letteratura non validati sperimentalmente su hardware locale);
3. **Progettato ma non ancora implementato né validato** (estensioni metodologiche aperte per sviluppi futuri).

---

## 1. Formule e Procedure Implementate e Verificate in CasualWatt

### 1.1 Potenza Media, Energia Lorda e Metriche Composte di Efficienza Temporale (EDP, ED²P)

Sia $E_{\text{gross}}$ [J] l'energia lorda misurata sull'intervallo temporale attivo $\Delta t > 0$ [s] dell'inferenza.

- **Potenza media durante l'inferenza:**
  $$\bar{P} = \frac{E_{\text{gross}}}{\Delta t} \quad [\text{W}]$$
  Implementata in Python (`casualwatt_core/src/casualwatt/measurement/service.py`) e TypeScript (`src/utils/energyCalculator.ts`).

- **Energy-Delay Product (EDP) ed Energy-Delay² Product (ED²P):**
  $$\text{EDP} = E_{\text{gross}} \cdot \Delta t \quad [\text{J}\cdot\text{s}], \qquad \text{ED}^2\text{P} = E_{\text{gross}} \cdot (\Delta t)^2 \quad [\text{J}\cdot\text{s}^2]$$
  Definite positivamente per $E_{\text{gross}} \ge 0$ e $\Delta t > 0$, calcolate con identica formula in Python (`measurement/service.py`, `storage/export.py`) e TypeScript (`energyCalculator.ts`, `ollamaService.ts`, `server.ts`), ed esportate nelle colonne CSV `edp_j_s` e `ed2p_j_s2`.

### 1.2 Energia per Token Disambiguata ($e_{\text{tok,tot}}$ vs $e_{\text{tok,out}}$)

Per eliminare ogni ambiguità tra denominatore basato sui token totali e denominatore basato sui soli token di output generati, CasualWatt espone entrambe le grandezze separatamente:

- **Energia per token totale** ($N_{\text{tot}} = N_{\text{in}} + N_{\text{out}} > 0$):
  $$e_{\text{tok,tot}} = \frac{E}{N_{\text{in}} + N_{\text{out}}} \quad [\text{J/token}]$$
  Campo JSON/TS: `joulesPerTotalToken` (mantenuto `joulesPerToken` come alias retrocompatibile); colonna CSV: `joules_per_total_token`.

- **Energia per token di output** ($N_{\text{out}} > 0$, altrimenti `null`/`None`):
  $$e_{\text{tok,out}} = \frac{E}{N_{\text{out}}} \quad [\text{J/token\_out}]$$
  Campo JSON/TS: `joulesPerOutputToken`; colonna CSV: `joules_per_output_token`.

### 1.3 Energia Incrementale e Protocollo di Baseline P1.3/v2 con Gate P4.12

Sia $P_{\text{base}}$ [W] la stima robusta (mediana su campioni dopo warm-up e rimozione degli outlier tramite filtro MAD) della potenza a riposo acquisita secondo il protocollo **P1.3/v2** (`pre_only` oppure `pre_post` simmetrico a blocchi).

- **Energia incrementale (attribuibile al carico d'inferenza):**
  $$E_{\text{inc}} = E_{\text{gross}} - P_{\text{base}} \cdot \Delta t \quad [\text{J}]$$

- **Gate di stabilità P4.12 (invariati):**
  - Per acquisizione `pre_post` (blocchi multipli):
    - $\text{drift} = |P_{\text{post}} - P_{\text{pre}}|$ confrontato con la soglia $\max(\delta_{\text{abs}}, \delta_{\text{rel}} \cdot P_{\text{base}})$ (default $\delta_{\text{abs}} = 1.0\text{ W}$, $\delta_{\text{rel}} = 0.05$);
    - $B_{\text{base,W}} = \max(\text{SE}_{\text{MAD}}, 0.5 \cdot |P_{\text{post}} - P_{\text{pre}}|)$ registrato come `conservative_bound_w` (e nel campo legacy `uncertainty_w` per retrocompatibilità);
  - Per acquisizione `pre_only`:
    - $B_{\text{base,W}} = \text{SE}_{\text{MAD}} = \frac{1.4826 \cdot \text{MAD}}{\sqrt{n}}$ registrato come `conservative_bound_w` (e `uncertainty_w`).

#### Audit Statistico sull'Autocorrelazione della Baseline

Il calcolo dell'errore standard robusto $\text{SE}_{\text{MAD}} = 1.4826 \cdot \text{MAD} / \sqrt{n}$ in `casualwatt_core/src/casualwatt/protocol/baseline.py` e in `src/utils/energyCalculator.ts` assume campioni consecutivi indipendenti e identicamente distribuiti (i.i.d.). Poiché le serie temporali di telemetria di potenza campionato ad alta frequenza presentano generalmente autocorrelazione seriale positiva (inerzia termica, finestre di integrazione firmware RAPL/EMI, gestione P-state), l'uso di $\sqrt{n}$ senza correzione per la dimensione campionaria effettiva $n_{\text{eff}}$ può sottostimare la vera incertezza standard di Tipo A.

Di conseguenza, in CasualWatt:
- I gate di stabilità **P4.12** restano **invariati** e non viene introdotta alcuna correzione arbitraria non validata;
- Il campo `standard_uncertainty_w` / `standardUncertaintyW` della baseline restituisce rigorosamente **`None` / `null`** con motivo esplicito:
  - `standard_uncertainty_reason = "autocorrelation_unverified_iid_mad_se_not_gum_qualified"`
  - `estimator_se_autocorrelation_accounted = False`
- Il limite prudenziale resta esposto esclusivamente sul canale `conservative_bound_w` / `conservativeBoundW`.

### 1.4 Propagazione Duale dell'Incertezza dell'Energia Incrementale (GUM $k=1$ vs Bound Conservativo)

CasualWatt separa rigorosamente due canali metrologici che **non vengono mai mescolati** né promossi da componenti parziali a totali:

1. **Canale 1 — Incertezza Standard GUM ($k=1$, `standard_uncertainty_j` / `standardUncertaintyJ`):**
   Applicabile tramite somma in quadratura (RSS) **esclusivamente** quando:
   - $u_{\text{std}}(E_{\text{gross}})$ è certificata GUM $k=1$ (`gross_qualified_for_gum == True`), **E**
   - $u_{\text{std}}(P_{\text{base}})$ è certificata GUM $k=1$ (`baseline_qualified_for_gum == True`), **E**
   - l'indipendenza statistica tra rumore della misura lorda e stima di baseline è esplicitamente assunta/documentata (`independence_assumed == True`).
   Solo al verificarsi simultaneo di tutte e tre le condizioni:
   $$u_{\text{std}}(E_{\text{inc}}) = \sqrt{\,u_{\text{std}}(E_{\text{gross}})^2 + \left(\Delta t \cdot u_{\text{std}}(P_{\text{base}})\right)^2\,} \quad [\text{J}]$$
   In **tutti gli altri casi** (incluso il caso attuale in cui uno o entrambi i contributi sono assenti o non qualificati GUM), **`standard_uncertainty_j = None` (`null`)**.

2. **Canale 2 — Limite Conservativo Prudenziale (`conservative_bound_j` / `conservativeBoundJ`):**
   Per limiti non probabilistici / conservativi P4.12 **non** si applica RSS automatica; si usa la somma lineare prudenziale (worst-case, valida senza ipotesi di indipendenza né di distribuzione):
   $$B(E_{\text{inc}}) = B(E_{\text{gross}}) + \Delta t \cdot B(P_{\text{base}}) \quad [\text{J}]$$
   Calcolata **esclusivamente** quando **entrambi** i bound $B(E_{\text{gross}})$ e $B(P_{\text{base}})$ sono disponibili. Se manca il contributo dell'energia lorda (come nei provider hardware attuali) o il bound della baseline, **`conservative_bound_j = None` (`null`)**.

3. **Divieto di promozione di contributi parziali a totali:**
   Quando un solo componente è disponibile (tipicamente il contributo isolato della baseline $\Delta t \cdot B(P_{\text{base}})$), esso viene conservato **esclusivamente** nei campi parziali nominali:
   - `partial_baseline_standard_uncertainty_j` / `partialBaselineStandardUncertaintyJ`
   - `partial_baseline_conservative_bound_j` / `partialBaselineConservativeBoundJ`
   - `partial_gross_uncertainty_j` / `partialGrossUncertaintyJ`
   e **non viene mai riportato né aggregato come incertezza totale dell'energia incrementale**.

4. **Conversione opt-in da semi-range rettangolare ($a / \sqrt{3}$):**
   La funzione esplicita `rectangular_semi_range_to_standard_u(semi_range, documented_distribution)` (Python `protocol/gating.py`) e `rectangularSemiRangeToStandardU(semiRange, documentedDistribution)` (TS `energyCalculator.ts`) esegue:
   $$u_{\text{std}} = \frac{a}{\sqrt{3}}$$
   **esclusivamente** quando `documented_distribution == "rectangular"` è fornito esplicitamente dal chiamante (es. risoluzione di quantizzazione o tolleranza di specifica da datasheet). Non viene **mai** applicata automaticamente ai semi-range P4.12 (`0.5 * |P_post - P_pre|`).

### 1.5 Provenienza e Qualificazione dell'Incertezza Lorda (Sensor Bridge e Provider Hardware)

Dalla verifica diretta dei provider hardware nativi in `casualwatt_core/src/casualwatt/providers/` (`windows_emi.py`, `linux_rapl.py`, `windows_pawnio.py`, `gpu.py`, `gpu_secondary.py`), tutti i provider emettono attualmente `uncertainty_j = None`.

Di conseguenza, il bridge HTTP (`/session/{id}/finish`) e il frontend applicano la seguente tassonomia di provenienza (`gross_uncertainty_semantics`):
- `unavailable`: nessun dato di incertezza riportato dal sensore né richiesto fallback euristico (`qualified_for_gum = False`);
- `sensor_reported_unqualified`: valore `gross_uncertainty_j` presente dal Sensor Bridge privo di fattore di copertura $k$ e metodo certificato GUM; conservato integralmente in `partial_gross_uncertainty_j` con `coverage_factor_k = None` e `qualified_for_gum = False`;
- `sensor_reported_gum_k1`: riservato esclusivamente a sensori con certificazione esplicita $k=1$ e metodo documentato (`qualified_for_gum = True`);
- `heuristic_assumed_percent`: stime euristiche frontend (`2%` per hardware reale in assenza di incertezza del bridge, `12%` per stime analitiche/cloud), esplicitamente marcate `qualified_for_gum = False` e `coverage_factor_k = None`.

**Nota di revisione — Separazione tra Stabilità Operativa e Certificazione GUM ($k=1$) sui Sensori Interni:** Poiché i contatori di sistema (`windows_emi`, `linux_rapl`, `nvidia_nvml`, `windows_pawnio`) non dispongono di certificato metrologico di fabbrica GUM $k=1$ (`qualified_for_gum = False`), il Quality Gate (`protocol/gating.py`) separa la validazione operativa della sessione dalla taratura esterna: quando la sessione rispetta i limiti operativi ($\text{CV} \le 10\%$, $\text{deriva} \le 15\%$, baseline stabile, $E_{\text{inc}} \ge 0$ e contatori continui), la prova viene classificata **`VALID` (`Stabile / Valido`)**, mentre il superamento delle soglie di stabilità produce **`INVALID` (`Anomala`)**. L'assenza di certificazione GUM di fabbrica resta documentata in sede metodologica e nell'avviso globale in cima a *Report Risultati* e *Studio Report Tesi*, mentre eventuali strumenti esterni qualificati (`qualified_for_gum = True`) continuano a richiedere $\text{SNR} \ge 3.0$ e incertezza GUM completa (fail-closed `INCONCLUSIVE`).

### 1.6 ECPC, Energia per Token Output su Risposte Corrette e Dominanza di Pareto 3D

- **Energy Cost Per Correct Answer (ECPC)** (`casualwatt_core/src/casualwatt/evaluation/metrics.py`, `src/utils/energyCalculator.ts`):
  $$\text{ECPC}_{\text{gross}} = \frac{\sum_{i=1}^{N} E_{\text{gross},i}}{N_{\text{correct}}}, \qquad \text{ECPC}_{\text{inc}} = \frac{\sum_{i=1}^{N} E_{\text{inc},i}}{N_{\text{correct}}}$$
  definite per $N_{\text{correct}} > 0$ (altrimenti `null`/`None`).

- **Energia per token di output sulle sole risposte corrette** (sostituisce la vecchia ambiguità terminologica di "EPCL"):
  $$e_{\text{tok,out,corr}} = \frac{\sum_{i \in \mathcal{C}} E_{\text{gross},i}}{\sum_{i \in \mathcal{C}} N_{\text{out},i}} \quad [\text{J/token\_out}]$$
  dove $\mathcal{C}$ è l'insieme dei run validi con risposta corretta (`is_correct == True`). Esposto come `energy_per_output_token_correct_responses_j` (Python) e `energyPerOutputTokenCorrectResponsesJ` (TS), mantenendo `epclJPerToken` esclusivamente come lettura di fallback per vecchi export JSON.

- **Frontiera di Pareto 3D (Qualità, Copertura, Energia):**
  Un modello $A$ domina un modello $B$ ($A \succ B$) rispetto a $(\text{Accuracy } Q \uparrow, \text{Coverage } C \uparrow, \text{Energia } E \downarrow)$ se e solo se:
  $$Q_A \ge Q_B \;\land\; C_A \ge C_B \;\land\; E_A \le E_B \;\land\; \bigl(Q_A > Q_B \;\lor\; C_A > C_B \;\lor\; E_A < E_B\bigr)$$
  Implementata con verifica esplicita della copertura $C$ in entrambi i runtime (`evaluation/pareto.py` e `energyCalculator.ts`).

### 1.7 Emissioni di CO₂ Locali

Per l'inferenza eseguita in locale su workstation (`PUE = 1.0`, nessun overhead di data center):
$$\text{CO}_2\,[\text{g}] = \frac{E\,[\text{J}]}{3.6 \times 10^6} \cdot \text{CI}\,[\text{gCO}_2\text{eq/kWh}]$$
dove $\text{CI}$ è l'intensità carbonica della rete elettrica (configurabile per zona/regione).

---

## 2. Formule Modellate o Stimate (Non Validate Sperimentalmente su Hardware)

Le grandezze di questa sezione **non** sono misurate da sensori fisici locali e sono sempre contrassegnate come stime modellate (`modeled` / `heuristic`) nei metadati e nell'interfaccia.

### 2.1 Stima Energetica del Trasferimento di Rete (Profili Versionati con Default `disabled`)

In CasualWatt, la stima energetica WAN/trasporto di rete:
- ha **unico default `disabled`** (`DEFAULT_NETWORK_PROFILE_ID = "disabled"`), che restituisce **`None` / `null`** (*non stimata / esclusa dal confine di misura*, **mai** `0.0 J`);
- **non** applica alcun offset fisso di `0.05 J` lato NIC;
- distingue esplicitamente due profili verificati da letteratura primaria con perimetri **non intercambiabili** (la differenza di un ordine di grandezza `0.000216` vs `0.0000216 J/byte` riflette confini di sistema differenti, non un errore di conversione):

| `profile_id` | Fonte Primaria e DOI | Anno Dati | Valore Originale | Conversione esatta in J/byte | Perimetro Incluso | Perimetro Escluso | Limiti di Applicabilità |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- | :--- |
| `disabled` *(default)* | — | — | — | `None` / `null` | Nessuno (trasferimento rete escluso dal confine) | Rete locale, accesso, metro, core | Nessuna stima prodotta; non equivale a `0 J` |
| `aslan_2018_fixed_2015` | Aslan, Mayers, Koomey, France (2018), *J. Ind. Ecol.* 22(4):785–798, DOI `10.1111/jiec.12630` | 2015 | `0.06 kWh/GB` (GB decimale $= 10^9$ B) | $\frac{0.06 \times 3.6 \times 10^6}{10^9} = 0.000216\text{ J/byte}$ | Rete fissa di accesso, reti metro e core Internet | Dispositivi utente finale, data center, reti mobili cellulari (3G/4G/5G) | Media rappresentativa rete fissa 2015; intensità energetica storicamente in calo (~dimezzamento ogni ~2 anni fino al 2015). **Non intercambiabile** con Baliga 2011 |
| `baliga_2011_public_cloud` | Baliga, Ayre, Hinton, Tucker (2011), *Proc. IEEE* 99(1):149–167, DOI `10.1109/JPROC.2010.2060451` | 2010–2011 | `2.7 µJ/bit` (public cloud transport & switching) | $2.7 \times 10^{-6} \times 8 = 0.0000216\text{ J/byte}$ ($\approx 0.006\text{ kWh/GB}$) | Trasporto e switching public cloud (routing/core/edge verso data center) | **Rete di accesso PON** (espressamente esclusa dai calcoli energetici di Baliga perché considerata indipendente dal volume di traffico), PC client, calcolo e storage del data center | Modello tecnologico 2010–2011, escluso accesso PON. **Non intercambiabile** con Aslan 2018 |
| `custom_explicit` | Fornita dall'utente | Dichiarato dall'utente | Valore esplicito | `joulesPerByte` fornito | Dichiarato dall'utente | Dichiarato dall'utente | Richiede citazione e perimetro espliciti a carico dell'utente |

**Formula applicata quando un profilo attivo è selezionato:**
$$E_{\text{net}} = (B_{\text{req}} + B_{\text{res}}) \cdot c_{\text{profile}} \quad [\text{J}]$$
dove $B_{\text{req}}$ e $B_{\text{res}}$ sono i byte UTF-8 del payload di richiesta e risposta e $c_{\text{profile}}$ è il coefficiente [J/byte] del profilo esplicitamente selezionato.

**Nota metodologica sull'omissione di IEA (2022):** Il rapporto *IEA — Data Centres and Data Transmission Networks (2022)* riporta consumi globali aggregati delle reti di trasmissione dati (`260–360 TWh`) e avverte esplicitamente che l'energia delle reti fisse dipende in larga misura dalla capacità installata e poco dal singolo byte incrementale, sconsigliando l'uso di un singolo coefficiente globale statico `kWh/GB`. Pertanto **non** viene inserito alcun profilo numerico "IEA 2022".

### 2.2 Stima Euristica dell'Incertezza Lorda nel Frontend (`2%` / `12%`)

Quando il Sensor Bridge non fornisce un valore `gross_uncertainty_j` certificato, il frontend calcola un indicatore euristico unicamente informativo (`2%` per run hardware locale, `12%` per modelli analitici/cloud) sempre classificato come:
- `uncertaintySemantics = "heuristic_assumed_percent"`
- `coverageFactorK = null`
- `qualifiedForGum = false`

Tali percentuali **non** sono incertezze standard GUM, **non** alimentano `standardUncertaintyJ` e **non** devono essere presentate come errori strumentali calibrati.

### 2.3 Stima Cloud Analitica (Classe C5 / EcoLogits)

Per modelli eseguiti via API cloud remota (senza accesso ai sensori fisici del data center), CasualWatt applica il modello analitico di classe C5 (ispirato a EcoLogits):
- stima dell'energia GPU attiva scalata su parametri attivi e token di output + latenza, con fattore infrastrutturale $\text{PUE}$ di data center (`~1.2` per hyperscaler);
- **Avvertenza anti-doppio-conteggio PUE:** quando l'energia server/GPU già include il fattore $\text{PUE}$ del data center (`E_dc = E_it * PUE`), il calcolo delle emissioni CO₂ deve applicare la sola intensità carbonica $\text{CI}$ su $E_{\text{dc}}$ senza moltiplicare una seconda volta per $\text{PUE}$.

### 2.4 Decomposizione Analitica Prefill / Decode (Frontend TypeScript)

Nel frontend TypeScript, quando è noto il tempo al primo token ($\text{TTFT}$) con $0 < \text{TTFT} < \Delta t$:
$$E_{\text{prefill,est}} = E_{\text{gross}} \cdot \frac{\text{TTFT}}{\Delta t}, \qquad E_{\text{decode,est}} = E_{\text{gross}} \cdot \frac{\Delta t - \text{TTFT}}{\Delta t}$$
Questa ripartizione assume potenza istantanea costante tra fase *compute-bound* (prefill) e fase *memory-bandwidth-bound* (decode) ed è pertanto classificata come **stima modellata**, non come misura hardware separata. Inoltre il primo token generato viene convenzionalmente emesso al termine del `TTFT`, creando una sovrapposizione di 1 token tra fase di prefill e generazione.

---

## 3. Estensioni Progettate ma Non Ancora Implementate né Validate

Le seguenti estensioni metodologiche restano esplicitamente fuori dal perimetro implementato/validato della presente revisione e sono tracciate come lavori futuri:

1. **Acquisizione hardware a 3 istanti ($t_0, t_{\text{TTFT}}, t_{\text{end}}$) in `casualwatt_core`:** campionamento diretto dei contatori RAPL/EMI/NVML all'istante di emissione del primo token per misurare fisicamente $E_{\text{prefill}}$ ed $E_{\text{decode}}$ senza ipotesi di potenza media costante.
2. **Stima dell'autocorrelazione seriale e dimensione campionaria effettiva $n_{\text{eff}}$ per la baseline:** implementazione e validazione statistica (es. stimatore di varianza a lungo termine Newey-West / Bartlet o block-bootstrap) su tracce reali EMI/RAPL/NVML per poter eventualmente qualificare $u_{\text{std}}(P_{\text{base}})$ secondo GUM.
3. **Calibrazione metrologica e certificazione $k=1$ dei sensori hardware (`windows_emi`, `linux_rapl`, `windows_pawnio`, `gpu`):** caratterizzazione sperimentale tramite wattmetro esterno calibrato (AC/DC) per ottenere budget di incertezza di Tipo B (risoluzione, bias, deriva termica) con fattore di copertura documentato.
4. **EPCL su grafi causali con gating Precision/F1:** metrica energetica dedicata a task di estrazione di grafi causali (dove il denominatore conta link/archi causali corretti con soglia di precisione/F1), distinta dall'attuale `energy_per_output_token_correct_responses_j`.
5. **Calibrazione dell'incertezza decisionale (`decision_margin` vs UQ conforme):** sostituzione o affiancamento di euristiche di margine con metodi di *Conformal Prediction* o calibrazione probabilistica validata.
6. **Verifica empirica del modello energetico CPU di CodeCarbon:** confronto controllato tra versione specifica di CodeCarbon (modello TDP/RAPL) e contatori nativi CasualWatt.

---

## 4. Changelog dello Schema Canonico JSON / CSV (Estensioni Additive Retrocompatibili)

Tutte le estensioni introdotte per il supporto metrologico sono **strettamente additive**: nessuna colonna storica né alcun campo JSON preesistente è stato rimosso o rinominato.

### 4.1 Nuove Colonne CSV (Python `storage/export.py`, Express `server.ts`, Frontend `energyCalculator.ts`)

- `edp_j_s` — Energy-Delay Product ($E_{\text{gross}} \cdot \Delta t$, J·s)
- `ed2p_j_s2` — Energy-Delay² Product ($E_{\text{gross}} \cdot \Delta t^2$, J·s²)
- `joules_per_total_token` — $E / (N_{\text{in}} + N_{\text{out}})$ [J/token]
- `joules_per_output_token` — $E / N_{\text{out}}$ [J/token_out] (vuoto se $N_{\text{out}} \le 0$)
- `gross_uncertainty_semantics` — `unavailable | sensor_reported_unqualified | sensor_reported_gum_k1 | heuristic_assumed_percent`
- `gross_uncertainty_qualified_for_gum` — `true | false`
- `incremental_standard_uncertainty_j` — $u_{\text{std}}(E_{\text{inc}})$ GUM $k=1$ (vuoto/`null` se non pienamente qualificato)
- `incremental_conservative_bound_j` — $B(E_{\text{inc}})$ somma lineare prudenziale (vuoto/`null` se manca uno dei due bound)
- `partial_baseline_conservative_bound_j` — contributo isolato della sola baseline $\Delta t \cdot B(P_{\text{base}})$ (mai promosso a totale)
- `network_profile_id` — `disabled | aslan_2018_fixed_2015 | baliga_2011_public_cloud | custom_explicit` *(Express & Frontend)*
- `network_source_doi` — DOI verificato della fonte del profilo di rete attivo (vuoto per `disabled`) *(Express & Frontend)*

### 4.2 Tracciabilità Bibliografica Completa

1. **Aslan, J., Mayers, K., Koomey, J. G., & France, C. (2018).** *Electricity Intensity of Internet Data Transmission: Untangling the Estimates.* Journal of Industrial Ecology, 22(4), 785–798. DOI: `10.1111/jiec.12630`. (Anno dati: 2015; valore: `0.06 kWh/GB` su GB decimale $= 10^9$ byte $\rightarrow 0.000216\text{ J/byte}$; perimetro: fixed-line access + metro/core; esclusi end-user devices, data centers, mobile cellular).
2. **Baliga, J., Ayre, R. W. A., Hinton, K., & Tucker, R. S. (2011).** *Green Cloud Computing: Balancing Energy in Processing, Storage, and Transport.* Proceedings of the IEEE, 99(1), 149–167. DOI: `10.1109/JPROC.2010.2060451`. (Anno dati/modello: 2010–2011; valore public cloud transport & switching: `2.7 µJ/bit` $\rightarrow 0.0000216\text{ J/byte}$; perimetro: public-cloud transport & switching; **esclusa esplicitamente la rete di accesso PON** in quanto considerata indipendente dal volume di traffico, nonché PC client e compute/storage del data center).
3. **IEA (2022).** *Data Centres and Data Transmission Networks.* International Energy Agency, Paris. (Citato esclusivamente come riferimento di contesto per i consumi aggregati globali `260–360 TWh` e per la raccomandazione contro l'uso di un singolo coefficiente statico globale `kWh/GB`; **non** incluso come profilo numerico).
4. **JCGM 100:2008 (GUM).** *Evaluation of measurement data — Guide to the expression of uncertainty in measurement.* BIPM. (Riferimento per propagazione RSS $k=1$ con indipendenza documentata, separazione da bound conservativi e conversione $a/\sqrt{3}$ limitata a distribuzioni rettangolari documentate).
