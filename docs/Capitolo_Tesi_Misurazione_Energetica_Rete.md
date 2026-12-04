# Capitolo X — Modellazione e Stima del Consumo Energetico di Rete nell'Inferenza di Sistemi Software e AI

> **Stato del documento:** Bozza strutturata pronta per l'inserimento nella tesi (allineata all'implementazione verificata di **CasualWatt V3.2**).  
> **Principio di tracciabilità metrologica:** Tutte le grandezze di rete trattate in questo capitolo sono **stime modellate** (`kind = "modelled"`, `experimentally_validated = False`, `qualified_for_gum = False`) e **non** misure strumentali dirette su hardware locale. Ogni costante numerica riportata è verificata rispetto alla fonte primaria citata.

---

## X.1 Introduzione e Definizione del Confine di Misura

Nella valutazione sperimentale del consumo energetico di applicazioni software e modelli di intelligenza artificiale — in particolare nel confronto tra inferenza eseguita localmente su workstation e inferenza invocata tramite API cloud remote — il trasferimento dei dati su rete geografica (WAN, reti di accesso fisse o mobili, reti metropolitane e dorsali *core*) costituisce un contributo distinto rispetto sia al consumo dell'elaboratore client sia a quello del data center remoto.

Tuttavia, a differenza dell'energia assorbita dalla CPU o dalla GPU locale — direttamente accessibile tramite contatori hardware integrati (Intel/AMD RAPL, Windows Energy Metering Interface, NVIDIA NVML, AMD SMI) o wattmetri esterni — l'energia consumata dall'infrastruttura di rete distribuita tra il client e il server remoto **non è osservabile con un sensore fisico locale**. Il dispositivo dell'utente può misurare al più la potenza assorbita dalla propria scheda di rete locale (NIC / modulo Wi-Fi) o dal router domestico (*Customer Premises Equipment*, CPE) se collegato a un misuratore esterno, ma non l'energia dissipata negli apparati condivisi degli operatori di telecomunicazioni (OLT, DSLAM, stazioni radio base, switch metropolitani e router *core*).

Per questa ragione, l'architettura metrologica di **CasualWatt V3** adotta una rigorosa **separazione dei domini energetici**:
1. **`client_hardware`:** energia misurata fisicamente sull'host locale (CPU, GPU, piattaforma) durante l'esecuzione del carico;
2. **`cloud_server`:** energia analiticamente modellata per il calcolo lato data center remoto (es. classe C5 / EcoLogits);
3. **`network` / `network_nic`:** energia **modellata** attribuita al trasporto dei dati in rete.

In conformità al principio di non-additività tra misure fisiche certificate e modelli analitici eterogenei, le stime appartenenti al dominio `network` sono mantenute in canali separati e **non vengono mai sommate automaticamente** né all'energia lorda locale ($E_{\text{gross}}$) né all'energia incrementale locale ($E_{\text{inc}}$), né tanto meno incorporate nei budget di incertezza metrologica secondo la guida GUM (JCGM 100:2008).

---

## X.2 Stato dell'Arte e Critica Metodologica ai Modelli Volumetrici (`kWh/GB`)

Per oltre un decennio, la pratica prevalente nella valutazione dell'impatto energetico dei servizi digitali si è basata sull'applicazione di un singolo **fattore di intensità energetica volumetrico** espresso in $\text{kWh/GB}$ (o equivalentemente in $\mu\text{J/bit}$ o $\text{J/byte}$), moltiplicato linearmente per il volume di dati scambiati. L'analisi critica della letteratura peer-reviewed recente (2018–2024) evidenzia però **tre criticità metodologiche fondamentali** che rendono scientificamente inadeguato l'uso acritico di una costante universale.

### X.2.1 Obsolescenza Temporale dei Coefficienti Pre-2020

Nello studio meta-analitico di **Aslan et al. (2018)** (*Journal of Industrial Ecology*, DOI `10.1111/jiec.12630`), condotto su dati storici delle reti fisse nei paesi sviluppati, emerge che l'intensità energetica media della trasmissione Internet su rete fissa si è approssimativamente **dimezzata ogni due anni** nel periodo 2000–2015, attestandosi su un valore rappresentativo di $0.06\text{ kWh/GB}$ al 2015. Tale andamento riflette la combinazione tra crescita esponenziale del traffico dati e transizione tecnologica verso apparati ottici ad alta efficienza (FTTH/GPON, router *core* di nuova generazione).

Di conseguenza, utilizzare oggi (post-2020) coefficienti riferiti al 2010–2015 come se rappresentassero reti contemporanee introduce una **distorsione sistematica per obsolescenza temporale**, sovrastimando drasticamente il consumo della rete fissa moderna. Già l'estrapolazione della curva di regressione di Aslan al 2020 pubblicata da **The Carbon Trust & DIMPACT (2021)** colloca la rete fissa di accesso e *core* a $0.0065\text{ kWh/GB}$ — quasi un ordine di grandezza inferiore rispetto al riferimento 2015.

### X.2.2 Allocazione Media Attribuzionale contro Energia Marginale di Breve Periodo

Una seconda critica, di natura strutturale e fisica, riguarda la **non proporzionalità tra consumo energetico della rete e volume di traffico nel breve periodo**. Come dimostrato da **Coroamă (2021)** (*Swiss Federal Office of Energy — SFOE*), ribadito dall'**International Energy Agency (IEA, 2022)** e quantificato su scala globale da **Malmodin et al. (2024)** (*Telecommunications Policy*, DOI `10.1016/j.telpol.2023.102701`, che stimano $272\text{ TWh}$ per le reti di telecomunicazione nel 2020) e da **Mytton, Lundén & Malmodin (2024)** (*Journal of Industrial Ecology*, DOI `10.1111/jiec.13512`):

- la potenza elettrica assorbita da router, switch, apparati di accesso domestico (CPE) e stazioni radio base cellulari (RAN) è fortemente dominata da una **potenza statica di base (*baseload*)**, necessaria a mantenere l'infrastruttura accesa, sincronizzata e dimensionata per i picchi di traffico;
- la variazione istantanea di potenza dovuta al singolo megabyte aggiuntivo (pendenza dinamica) è contenuta rispetto alla componente statica.

Ne deriva una distinzione concettuale essenziale per l'interpretazione dei risultati sperimentali:
1. Un fattore espresso in $\text{kWh/GB}$ (ottenuto *top-down* dividendo il consumo elettrico annuo di un'infrastruttura per il volume annuo totale di dati trasportati, oppure per estrapolazione storica) rappresenta una **allocazione media attribuzionale** dell'infrastruttura condivisa sul traffico complessivo. Esso **non** misura l'energia marginale fisicamente aggiunta o risparmiata inviando un singolo payload API in più o in meno.
2. Per descrivere in modo fisicamente più fedele il consumo durante una finestra di esecuzione di durata finita $\Delta t$, la letteratura recente (Mytton, Lundén & Malmodin, 2024) raccomanda l'impiego di un **modello basato su potenza e tempo (*Power Model*)**, che separa esplicitamente la quota statica proporzionale alla durata dalla quota dinamica proporzionale al throughput.

### X.2.3 Non Intercambiabilità dei Perimetri di Sistema: il Caso Aslan (2018) vs Baliga (2011)

Un errore frequente nella modellazione software del consumo di rete consiste nel trattare coefficienti tratti da studi diversi come numeri direttamente confrontabili o addirittura nel confondere differenze di **confine del sistema** con errori di conversione di unità di misura. Un caso emblematico, emerso direttamente durante la revisione metrologica di CasualWatt V3, riguarda il confronto tra `0.000216 J/byte` e `0.0000216 J/byte`:

- **Aslan et al. (2018)** riportano $0.06\text{ kWh/GB}$ (dati 2015, rete fissa), che su gigabyte decimale ($1\text{ GB} = 10^9\text{ B}$) corrisponde esattamente a:
  $$\frac{0.06 \times 3.6 \times 10^6\text{ J}}{10^9\text{ B}} = 0.000216\text{ J/byte}$$
  Questo perimetro **include** sia la rete fissa di accesso sia la trasmissione metropolitana e *core* (escludendo data center, dispositivi finali e reti mobili).
- **Baliga et al. (2011)** (*Proceedings of the IEEE*, DOI `10.1109/JPROC.2010.2060451`) riportano $2.7\ \mu\text{J/bit}$ per il trasporto e lo switching del *public cloud*, che equivale esattamente a:
  $$2.7 \times 10^{-6}\text{ J/bit} \times 8\text{ bit/byte} = 21.6\ \mu\text{J/byte} = 0.0000216\text{ J/byte} \quad (\approx 0.006\text{ kWh/GB})$$
  Tuttavia, la lettura rigorosa della fonte primaria mostra che il modello analitico di Baliga et al. descrive la rete di accesso ottica passiva (PON), ma **la esclude espressamente dai calcoli energetici per bit** perché considerata indipendente dal volume di traffico.

La differenza di un ordine di grandezza tra `0.000216 J/byte` e `0.0000216 J/byte` non costituisce dunque un mero errore aritmetico di fattore 10, bensì la conseguenza di **due perimetri di sistema e due ipotesi modellistiche differenti** (inclusione vs esclusione della rete di accesso, metodologia top-down 2015 vs modello bottom-up di apparati 2010–2011). Analogamente, l'eventuale aggiunta di un offset fisso arbitrario per chiamata (quale un termine costante di $0.05\text{ J}$ presente in prototipi preliminari) è stata rimossa in CasualWatt V3 poiché priva di giustificazione sperimentale e fonte di bias sistematico su payload ridotti.

---

## X.3 Architettura Metodologica e Formulazione Matematica in CasualWatt V3.2

Per superare simultaneamente l'obsolescenza temporale dei profili pre-2020 e la rigidità dei soli modelli volumetrici, senza tuttavia introdurre costanti arbitrarie o non verificabili, CasualWatt V3.2 adotta un'**architettura ibrida e versionata** incentrata su tre pilastri: (i) esclusione esplicita di default, (ii) catalogo versionato di profili volumetrici post-2020 affiancati da profili storici marcati come *legacy*, e (iii) supporto opzionale al *Power Model* parametrico del 2024.

### X.3.1 Principio del Default Esclusivo (`disabled` $\neq 0\text{ J}$)

In tutti i componenti della piattaforma (core Python `casualwatt_core`, calcolatore TypeScript, server Express e interfaccia utente), l'unico profilo predefinito è:
$$\texttt{DEFAULT\_NETWORK\_PROFILE\_ID} = \texttt{"disabled"}$$

Quando il profilo è `disabled`, lo stimatore restituisce rigorosamente **`None` / `null`** (rappresentato in interfaccia come `N/A (non stimata)` e serializzato nei file CSV come cella vuota `""`), **mai il valore numerico `0.0 J`**. La scelta è motivata da un principio metrologico fondamentale: un consumo fisico nullo (`0 J`) sarebbe un'affermazione fisicamente falsa per qualunque chiamata su rete remota, mentre `null` / `N/A` dichiara con trasparenza che il trasferimento di rete è **escluso dal confine di stima** della prova corrente. L'attivazione di un qualsiasi modello di rete richiede pertanto una scelta deliberata e documentata dell'operatore.

### X.3.2 Famiglia 1 — Modello Volumetrico Attribuzionale (`model_family = "volume_based"`)

Quando l'operatore seleziona esplicitamente un profilo volumetrico verificato (o un profilo personalizzato `custom_explicit`), l'energia di rete attribuita a una singola transazione di inferenza è definita da:

$$E_{\text{net}} = B_{\text{tot}} \cdot c_{\text{profile}} = (B_{\text{req}} + B_{\text{res}}) \cdot c_{\text{profile}} \quad [\text{J}]$$

dove:
- $B_{\text{req}} \ge 0$ e $B_{\text{res}} \ge 0$ indicano rispettivamente i byte UTF-8 del payload di richiesta e di risposta scambiati nella chiamata;
- $c_{\text{profile}} \ge 0$ [J/byte] è il coefficiente di intensità energetica associato al profilo selezionato.

#### Convenzione di Conversione Dimensionale

Tutti i profili espressi in letteratura in $\text{kWh/GB}$ sono convertiti in $\text{J/byte}$ adottando la **convenzione del gigabyte decimale SI** ($1\text{ GB} = 10^9\text{ byte}$, coerente con le statistiche di traffico di telecomunicazione ITU, IEA, Aslan et al. e SWDM) e l'identità esatta $1\text{ kWh} = 3.6 \times 10^6\text{ J}$:

$$c_{\text{profile}}\;[\text{J/byte}] = I_{\text{kWh/GB}} \cdot \frac{3.6 \times 10^6\text{ J/kWh}}{10^9\text{ byte/GB}} = I_{\text{kWh/GB}} \cdot 3.6 \times 10^{-3}$$

Per fonti espresse in energia per bit ($e_{\mu\text{J/bit}}$), la conversione in $\text{J/byte}$ è data da:

$$c_{\text{profile}}\;[\text{J/byte}] = e_{\mu\text{J/bit}} \cdot 10^{-6}\text{ J/}\mu\text{J} \cdot 8\text{ bit/byte} = e_{\mu\text{J/bit}} \cdot 8 \times 10^{-6}$$

#### Catalogo Verificato dei Profili Volumetrici e Motivazione delle Scelte

Ogni profilo inserito nel catalogo di CasualWatt V3.2 deriva da fonti primarie verificate e porta metadati immutabili di perimetro, stato temporale e non-intercambiabilità:

1. **`carbon_trust_2021_fixed` (`contemporary_post_2020`, rete fissa):**
   - *Valore originale:* $0.0065\text{ kWh/GB}$ (estrapolazione della regressione di Aslan et al. 2018 all'anno 2020 nel White Paper *Carbon impact of video streaming*, The Carbon Trust & DIMPACT, giugno 2021).
   - *Conversione esatta:* $0.0065 \times 3.6 \times 10^{-3} = 0.0000234\text{ J/byte}$.
   - *Perimetro:* rete fissa cablata di accesso, rete metropolitana e *core* (contesto UK/EU 2020). **Esclude espressamente il router Wi-Fi domestico (CPE)**, che Carbon Trust modella separatamente a $0.025\text{ kWh/GB}$ su base di ~10 W di potenza costante, oltre a reti mobili, data center e dispositivi utente.
   - *Motivazione della scelta:* rappresenta il riferimento post-2020 tecnologicamente specifico per reti fisse più trasparente sui propri confini, superando l'obsolescenza del valore 2015 ($0.06\text{ kWh/GB}$).

2. **`carbon_trust_2021_mobile` (`contemporary_post_2020`, rete mobile cellulare):**
   - *Valore originale:* $0.1\text{ kWh/GB}$ (The Carbon Trust & DIMPACT, 2021, basato sui dati empirici di rete mobile di **Pihkola et al., 2018**, *Sustainability* 10(7):2494, DOI `10.3390/su10072494`).
   - *Conversione esatta:* $0.1 \times 3.6 \times 10^{-3} = 0.00036\text{ J/byte}$.
   - *Perimetro:* rete di accesso radio cellulare (stazioni radio base RAN) + *backhaul* e *core* mobile (media 3G/4G/primo 5G). Esclude rete fissa, CPE domestico, data center e terminali utente.
   - *Motivazione della scelta:* evidenzia l'ordine di grandezza più elevato dell'allocazione media cellulare rispetto alla rete fissa ($\approx 15.4\times$ rispetto a `carbon_trust_2021_fixed`), dominato dalla potenza di base delle celle radio, rendendo esplicita l'impossibilità di scambiare profili fissi e mobili.

3. **`swdm_v4_2024_global_network` (`contemporary_post_2020`, media globale operativa):**
   - *Valore originale:* $0.059\text{ kWh/GB}$ per il solo segmento *Operational Networks* del **Sustainable Web Design Model Version 4 (SWDM v4, 2024)**, ottenuto come rapporto top-down globale:
     $$\frac{310\text{ TWh}}{5.29\text{ ZB}} = \frac{310 \times 10^9\text{ kWh}}{5.29 \times 10^{12}\text{ GB}} \approx 0.0586 \approx 0.059\text{ kWh/GB}$$
     sintetizzando i dati 2022 di IEA (2022), ITU (2022) e **Malmodin et al. (2024)** (DOI `10.1016/j.telpol.2023.102701`).
   - *Conversione esatta:* $0.059 \times 3.6 \times 10^{-3} = 0.0002124\text{ J/byte}$.
   - *Perimetro:* media globale mista di reti fisse, Wi-Fi e mobili cellulari (3G/4G/5G). Esclude il segmento data center ($0.055\text{ kWh/GB}$), i dispositivi utente ($0.080\text{ kWh/GB}$) e l'energia *embodied* di rete ($0.013\text{ kWh/GB}$), evitando doppi conteggi con `client_hardware` e `cloud_server`.
   - *Vincolo di applicabilità (`technology_specific = False`):* proprio perché aggrega tecnologie con intensità energetiche distanti di oltre un ordine di grandezza, questo profilo **non può essere utilizzato per isolare o confrontare singole tecnologie** (es. fibra FTTH contro rete mobile 4G/5G), ma solo come benchmark macro-globale attribuzionale.

4. **Profili storici pre-2020 (`aslan_2018_fixed_2015` e `baliga_2011_public_cloud`, `historical_legacy`):**
   - Conservati esclusivamente per **riproducibilità retrocompatibile** e studi comparativi storici (es. analisi dell'evoluzione 2015$\rightarrow$2020). Sono segregati visivamente e marcati dal tag immutabile `historical_legacy`, con avviso esplicito contro l'uso come stima contemporanea.

5. **Profilo esplicito utente (`custom_explicit`, `user_supplied`):**
   - Permette al ricercatore di iniettare un coefficiente `joulesPerByte` $\ge 0$ calibrato per una specifica infrastruttura o campagna sperimentale, con citazione e perimetro dichiarati esplicitamente dal chiamante.

6. **Motivazione dell'omissione di un profilo numerico "IEA 2022":**
   - Il rapporto *IEA — Data Centres and Data Transmission Networks (2022)* riporta il consumo elettrico globale aggregato delle reti di trasmissione ($260\text{–}360\text{ TWh}$) e mette esplicitamente in guardia contro l'uso di un singolo coefficiente statico globale `kWh/GB` per valutazioni marginali. Non fornendo un fattore unitario validato per singola tecnologia, l'IEA 2022 è citata come fonte di contesto e input macro di SWDM v4, ma **non** è stata fabbricata alcuna costante "IEA 2022" autonoma.

#### Tabella Sinottica dei Profili Volumetrici Verificati

| `profile_id` | Stato Temporale | Valore Originale | Conversione $[\text{J/B}]$ | Fonte Primaria / DOI | Perimetro Incluso | Perimetro Escluso | Specificità Tecnologica |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- | :---: |
| `disabled` *(default)* | `default_disabled` | — | `None` / `null` | — | Nessuno | Tutti i livelli di rete | N/A |
| `carbon_trust_2021_fixed` | `contemporary_post_2020` | `0.0065 kWh/GB` (2020) | `0.0000234` | Carbon Trust & DIMPACT (2021) | Rete fissa accesso + metro + core | Router CPE (`0.025 kWh/GB`), mobile, DC, client | Sì (fisso) |
| `carbon_trust_2021_mobile` | `contemporary_post_2020` | `0.1 kWh/GB` (2017–2020) | `0.00036` | Carbon Trust (2021); Pihkola et al. (2018), `10.3390/su10072494` | RAN cellulare + mobile core/backhaul | Rete fissa, CPE, DC, client | Sì (mobile) |
| `swdm_v4_2024_global_network` | `contemporary_post_2020` | `0.059 kWh/GB` (`310 TWh / 5.29 ZB`, 2022) | `0.0002124` | SWDM v4 (2024); Malmodin et al. (2024), `10.1016/j.telpol.2023.102701` | Media globale mista operativa (fisso + Wi-Fi + mobile) | DC (`0.055`), device (`0.080`), embodied rete (`0.013`) | **No** (media globale mista) |
| `aslan_2018_fixed_2015` | `historical_legacy` | `0.06 kWh/GB` (2015) | `0.000216` | Aslan et al. (2018), `10.1111/jiec.12630` | Rete fissa accesso + metro + core (2015) | Dispositivi utente, DC, mobile | Sì (storico 2015) |
| `baliga_2011_public_cloud` | `historical_legacy` | `2.7 µJ/bit` (2010–2011) | `0.0000216` | Baliga et al. (2011), `10.1109/JPROC.2010.2060451` | Trasporto e switching public cloud (edge/core) | **Accesso PON (escluso)**, PC client, DC compute/storage | Sì (storico 2011, no PON) |
| `custom_explicit` | `user_supplied` | Esplicito | `joulesPerByte` | Dichiarata dall'utente | Dichiarato dall'utente | Dichiarato dall'utente | Definita dall'utente |

---

### X.3.3 Famiglia 2 — Power Model Time-Based (`model_family = "power_model"`, Mytton, Lundén & Malmodin, 2024)

Per superare il limite concettuale della proporzionalità pura ai byte, CasualWatt V3.2 implementa il modello parametrico basato su potenza e tempo proposto da **Mytton, Lundén & Malmodin (2024)** (*Journal of Industrial Ecology*, Vol. 28, Issue 4, pp. 966–980, DOI `10.1111/jiec.13512`, profilo `mytton_2024_power_model`).

#### Derivazione Matematica e Scomposizione Energetica

Siano $B_{\text{tot}} = B_{\text{req}} + B_{\text{res}} \ge 0$ [byte] il volume totale scambiato e $\Delta t > 0$ [s] la durata attiva misurata della finestra di comunicazione/inferenza. Il *bitrate* effettivo medio della transazione in megabit al secondo (unità SI decimali, $1\text{ Mbit} = 10^6\text{ bit}$) è:

$$R_{\text{Mbps}} = \frac{8 \cdot B_{\text{tot}}}{\Delta t \cdot 10^6} \quad [\text{Mbit/s}]$$

Assumendo una curva lineare di potenza di rete caratterizzata da una **potenza statica di baseload** $P_b \ge 0$ [W] allocata alla sessione/connessione e da una **pendenza dinamica** $P_u \ge 0$ [W/(Mbit/s)] associata al throughput attivo, la potenza istantanea modellata è $P_{\text{net}} = P_b + P_u \cdot R_{\text{Mbps}}$. Integrando sulla durata attiva $\Delta t$ si ottiene l'energia totale di rete decomposta in due contributi fisicamente distinti:

$$E_{\text{net}} = \bigl(P_b + P_u \cdot R_{\text{Mbps}}\bigr) \cdot \Delta t = \underbrace{P_b \cdot \Delta t}_{E_{\text{base,net}}\;[\text{J}]} + \underbrace{P_u \cdot \frac{8 \cdot B_{\text{tot}}}{10^6}}_{E_{\text{dyn,net}}\;[\text{J}]} \quad [\text{J}]$$

Questa forma esplicita chiarisce due proprietà strutturali di grande rilevanza per il benchmarking di modelli LLM (spesso caratterizzati da payload testuali relativamente piccoli — pochi kilobyte — ma da tempi di generazione/streaming di diversi secondi):
1. **Componente statica ($E_{\text{base,net}} = P_b \cdot \Delta t$):** dipende esclusivamente dalla **durata attiva** $\Delta t$ della connessione e dalla quota di potenza di baseload $P_b$ attribuita all'infrastruttura (es. router CPE e/o quota di accesso); non varia al variare del numero di byte scambiati a parità di latenza.
2. **Componente dinamica ($E_{\text{dyn,net}} = P_u \cdot 8 B_{\text{tot}} / 10^6$):** grazie alla cancellazione algebrica di $\Delta t$ nel prodotto $R_{\text{Mbps}} \cdot \Delta t$, la quota dinamica dipende linearmente dal volume di bit effettivamente trasferiti tramite la pendenza $P_u$.

#### Motivazione dell'Assenza di Preset Watt Universali

In linea con la disciplina anti-fabbricazione adottata nella tesi, CasualWatt V3.2 **non** fornisce valori predefiniti universali di $P_b$ e $P_u$. Infatti, la potenza di baseload allocabile dipende criticamente da:
- il confine scelto dal ricercatore (es. inclusione del router Wi-Fi domestico da ~8–12 W rispetto alla sola quota di rete d'accesso ISP);
- la tecnologia fisica di accesso (FTTH/GPON, xDSL, cavo coax, 4G LTE, 5G NSA/SA);
- il fattore di condivisione multi-utente (*contention ratio*) degli apparati aggregati.

Pertanto, l'uso del Power Model richiede che l'operatore dichiari esplicitamente $P_b \ge 0$ [W], $P_u \ge 0$ [W/Mbps] (default $0$) e una nota testuale di perimetro (`scopeNote`, es. `"FTTH, CPE escluso"` oppure `"Router domestico misurato 9.5 W + quota accesso"`). Ogni parametro non valido ($\Delta t \le 0$, $P_b < 0$, $P_u < 0$ o valori non finiti) viene rifiutato *fail-closed* sia in Python sia in TypeScript.

#### Esempio Numerico Svolto (Vettore di Verifica di Riferimento)

Si consideri una chiamata con volume totale $B_{\text{tot}} = 1\,000\,000\text{ byte}$ ($1\text{ MB}$ decimale, es. $400\text{ kB}$ di richiesta e $600\text{ kB}$ di risposta), durata attiva $\Delta t = 2.0\text{ s}$, potenza di baseload allocata $P_b = 5.0\text{ W}$ e pendenza dinamica $P_u = 0.02\text{ W/Mbps}$:

1. **Bitrate effettivo medio:**
   $$R_{\text{Mbps}} = \frac{8 \times 1\,000\,000}{2.0 \times 10^6} = 4.0\text{ Mbit/s}$$
2. **Energia statica di baseload:**
   $$E_{\text{base,net}} = 5.0\text{ W} \times 2.0\text{ s} = 10.0\text{ J}$$
3. **Energia dinamica dipendente dal traffico:**
   $$E_{\text{dyn,net}} = 0.02\text{ W/Mbps} \times 4.0\text{ Mbps} \times 2.0\text{ s} = 0.16\text{ J}$$
4. **Energia totale modellata di rete:**
   $$E_{\text{net}} = 10.0 + 0.16 = 10.16\text{ J}$$

L'esempio mette in luce un risultato qualitativamente cruciale: anche a fronte di un trasferimento relativamente consistente di $1\text{ MB}$ in $2\text{ s}$, oltre il **$98.4\%$** dell'energia modellata ($10.0\text{ J}$ su $10.16\text{ J}$) è imputabile alla componente statica temporale ($E_{\text{base,net}}$), mentre solo l'$1.6\%$ ($0.16\text{ J}$) deriva dal traffico dinamico. In un tipico prompt/risposta LLM di pochi kilobyte che impegna il collegamento in streaming per più secondi, questa asimmetria risulta ancora più pronunciata — spiegando perché un modello puramente volumetrico (`kWh/GB`) tende a sottostimare il ruolo della durata rispetto a un modello basato su potenza e tempo.

---

## X.4 Statuto Metrologico, Incertezza (GUM) e Presidi Anti-Misinterpretazione

Un aspetto centrale della validità scientifica di una piattaforma di benchmarking energetico è impedire che l'utente — o una successiva analisi statistica automatizzata — scambi una stima parametrica di letteratura per una misura sperimentale calibrata.

### X.4.1 Qualificazione GUM e Separazione dal Budget di Incertezza

Secondo la guida **JCGM 100:2008 (GUM)**, la propagazione dell'incertezza standard composta mediante somma in quadratura (RSS, $k=1$) richiede stime metrologicamente qualificate di Tipo A o Tipo B con ipotesi di indipendenza documentate. Poiché nessuna stima di rete in CasualWatt V3.2 deriva da un sensore fisico calibrato con budget d'incertezza certificato, **tutti** gli estimandi di rete (sia `volume_based` sia `power_model`) impongono strutturalmente i seguenti invarianti:

- `kind = "modelled"` (mai `"measured"`);
- `experimentally_validated = False`;
- `qualified_for_gum = False`;
- `uncertainty_semantics = "unavailable"`, `uncertainty_j = None`, `coverage_factor_k = None`.

Di conseguenza, le stime di rete non possono mai alimentare i canali di incertezza standard GUM o di limite conservativo P4.12 dell'energia incrementale locale ($E_{\text{inc}}$).

### X.4.2 I Cinque Presidi Progettuali Implementati

Al fine di presidiare i principali rischi di interpretazione errata in fase di utilizzo e analisi dei dati esportati, CasualWatt V3.2 incorpora cinque mitigazioni strutturali verificate automaticamente:

| Rischio Metodologico | Mitigazione Implementata nel Codice, nell'UI e negli Export |
| :--- | :--- |
| **1. Interpretazione del Power Model come misura hardware reale** | Etichetta persistente **`Modello, non validato su hardware`** esposta sia nei metadati (`modelLabel` / `model_label` / `notes`) sia nelle schede Live Test Bench e Results Viewer, unitamente a `qualifiedForGum = false` ed `experimentallyValidated = false`. |
| **2. Confusione tra profilo disabilitato (`null`) e consumo fisico pari a `0 J`** | Il profilo `disabled` restituisce sempre `None` / `null`, viene renderizzato in UI come **`N/A (non stimata)`** ed esportato nei CSV come stringa vuota `""`, **mai** come `"0"`. |
| **3. Uso di profili pre-2020 come se fossero stime contemporanee** | I profili `aslan_2018_fixed_2015` e `baliga_2011_public_cloud` recano `temporal_status = "historical_legacy"`, sono isolati in un `<optgroup>` separato nel selettore e mostrano un badge/avviso esplicito sia in fase di configurazione sia nel Results Viewer. |
| **4. Uso improprio di SWDM v4 per isolare fibra o rete mobile** | Il profilo `swdm_v4_2024_global_network` reca il flag booleano `technology_specific = False` e mostra un avviso persistente che ne dichiara la natura di **media globale mista** (fisso + Wi-Fi + mobile), indirizzando l'utente ai profili specifici Carbon Trust o al Power Model per analisi per singola tecnologia. |
| **5. Disallineamento di schema CSV tra Python, Express e Frontend** | Definizione di un blocco bloccato di 6 colonne in coda identico in tutti e tre i runtime (`NETWORK_CSV_TAIL_COLUMNS`), verificato da test automatici di parità a tre vie su intestazioni, ordine esatto e valori serializzati. |

---

## X.5 Tracciabilità dei Dati, Schema CSV Bloccato e Verifica Cross-Runtime

Per garantire piena riproducibilità delle analisi statistiche condotte sui dataset esportati dalla piattaforma, tutti e tre gli esportatori canonici — `casualwatt_core/src/casualwatt/storage/export.py` (Python), `server.ts` (Express) e `src/utils/energyCalculator.ts` (Frontend TypeScript) — appendono al termine del record CSV lo **stesso identico blocco ordinato di 6 colonne** (`NETWORK_CSV_TAIL_COLUMNS`), preservando invariate tutte le colonne storiche precedenti:

1. `network_profile_id`: identificatore univoco del profilo (`disabled`, `carbon_trust_2021_fixed`, `carbon_trust_2021_mobile`, `swdm_v4_2024_global_network`, `mytton_2024_power_model`, `aslan_2018_fixed_2015`, `baliga_2011_public_cloud`, `custom_explicit`);
2. `network_source_doi`: DOI verificato della fonte primaria (vuoto per `disabled` o fonti non provviste di DOI come il White Paper Carbon Trust);
3. `network_model_family`: famiglia modellistica (`none`, `volume_based`, `power_model`);
4. `network_temporal_status`: qualificazione temporale (`default_disabled`, `contemporary_post_2020`, `parametric_2024`, `historical_legacy`, `user_supplied`);
5. `network_baseload_energy_j`: energia statica di baseload $E_{\text{base,net}}$ [J] (valorizzata per `power_model`, stringa vuota `""` per `disabled` e profili `volume_based`);
6. `network_dynamic_energy_j`: energia dinamica legata al traffico $E_{\text{dyn,net}}$ [J] (valorizzata per `power_model`, stringa vuota `""` per `disabled` e profili `volume_based`).

La coerenza matematica e di serializzazione tra Python, Express e TypeScript è presidiata continuativamente dalla suite di test automatici di unità e di contratto (`casualwatt_core/tests/test_workloads_evaluation.py` e `scripts/test_server_and_contracts.ts`), che verificano:
- la parità numerica di tutti i profili post-2020, legacy e del Power Model (incluso il vettore di riferimento $10.16\text{ J} = 10.0\text{ J} + 0.16\text{ J}$);
- l'esclusione rigorosa della rete di accesso PON nei metadati di Baliga 2011 e il flag `technology_specific = False` su SWDM v4;
- l'identità esatta delle 6 intestazioni di coda e dei valori serializzati sui tre runtime, inclusa l'assenza di zeri spuri (`""` e mai `"0"`) per il profilo `disabled`.

---

## X.6 Limiti Attuali e Sviluppi Futuri

La modellazione di rete implementata in CasualWatt V3.2 risolve l'obsolescenza temporale e introduce il paradigma *Power Model* con rigore metodologico, ma lascia aperti alcuni filoni di estensione sperimentale per sviluppi futuri:

1. **Caratterizzazione sperimentale del router domestico (CPE) e della NIC locale:** misurazione controllata tramite wattmetro esterno calibrato (AC/DC) della potenza di baseload $P_b$ e della pendenza dinamica $P_u$ di router FTTH/Wi-Fi e interfacce locali, così da fornire parametri empiricamente validati con budget d'incertezza di Tipo B (GUM) per il segmento di accesso locale.
2. **Conteggio dei byte a livello di trasporto/rete:** nella configurazione attuale, $B_{\text{req}}$ e $B_{\text{res}}$ misurano i byte UTF-8 del payload applicativo (prompt/risposta), escludendo l'overhead di protocollo TLS/HTTP/TCP/IP e le eventuali ritrasmissioni; l'integrazione con contatori OS per socket consentirebbe di catturare il traffico *wire-level* effettivo.
3. **Allocazione dinamica multi-utente nelle reti condivise:** raffinamento del parametro $P_b$ per tenere conto della concorrenza di sessioni sullo stesso collegamento domestico o sulla stessa cella radio 4G/5G durante l'esecuzione del benchmark.
4. **Aggiornamento periodico dei profili post-2024:** integrazione di nuovi set di dati empirici peer-reviewed dedicati specificamente a reti 5G Standalone (SA) e reti ottiche passive ad alta velocità (XGS-PON) man mano che diverranno disponibili in letteratura.

---

## X.7 Riferimenti Bibliografici del Capitolo

1. **Aslan, J., Mayers, K., Koomey, J. G., & France, C. (2018).** *Electricity Intensity of Internet Data Transmission: Untangling the Estimates.* Journal of Industrial Ecology, 22(4), 785–798. DOI: `10.1111/jiec.12630`.
2. **Baliga, J., Ayre, R. W. A., Hinton, K., & Tucker, R. S. (2011).** *Green Cloud Computing: Balancing Energy in Processing, Storage, and Transport.* Proceedings of the IEEE, 99(1), 149–167. DOI: `10.1109/JPROC.2010.2060451`.
3. **Coroamă, V. C. (2021).** *Investigating the Inconsistencies among Energy and Energy Intensity Estimates of the Internet — Metrics and Harmonising Values.* Technical Report, Swiss Federal Office of Energy (SFOE), Bern, Switzerland.
4. **IEA — International Energy Agency (2022).** *Data Centres and Data Transmission Networks.* International Energy Agency, Paris.
5. **JCGM 100:2008 (GUM).** *Evaluation of measurement data — Guide to the expression of uncertainty in measurement.* Bureau International des Poids et Mesures (BIPM).
6. **Malmodin, J., Lövehagen, N., Bergmark, P., & Lundén, D. (2024).** *ICT sector electricity consumption and greenhouse gas emissions – 2020 outcome.* Telecommunications Policy, 48(3), 102701. DOI: `10.1016/j.telpol.2023.102701`.
7. **Mytton, D., Lundén, D., & Malmodin, J. (2024).** *Network energy use not directly proportional to data volume: The power model approach for more reliable network energy consumption calculations.* Journal of Industrial Ecology, 28(4), 966–980. DOI: `10.1111/jiec.13512`.
8. **Pihkola, H., Hongisto, M., Apilo, O., Lasanen, M., & Vatanen, S. (2018).** *Evaluating the Energy Consumption of Mobile Data Transfer—From Technology Development to Consumer Behaviour and Life Cycle Thinking.* Sustainability, 10(7), 2494. DOI: `10.3390/su10072494`.
9. **Sustainable Web Design Model Version 4 (SWDM v4, 2024).** The Green Web Foundation / Wholegrain Digital. *Operational Networks Methodology (`0.059 kWh/GB`, derived from `310 TWh / 5.29 ZB`, synthesizing IEA 2022, ITU 2022 and Malmodin et al. 2024).*
10. **The Carbon Trust & DIMPACT (June 2021).** *Carbon impact of video streaming.* White Paper (fixed-line transmission `0.0065 kWh/GB`, mobile cellular `0.1 kWh/GB`, home Wi-Fi router CPE `0.025 kWh/GB`).
