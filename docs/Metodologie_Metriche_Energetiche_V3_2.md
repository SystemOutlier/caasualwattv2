# Metodologie e Metriche Energetiche — CasualWatt (Modelli di Rete Post-2020 e Power Model 2024)

**Stato documento:** Specifica metodologica di rete (estensione rispetto a `Metodologie_Metriche_Energetiche_V3_1.md` e al documento allegato originale `Metodologie_Metriche_Energetiche_19ab4f9e.md`, entrambi preservati integralmente senza modifiche).  
**Ambito di questa revisione:** Aggiornamento temporale e metodologico dei modelli energetici di trasferimento dati in rete (WAN / accesso / core) per superare l'obsolescenza dei soli coefficienti storici 2010–2015, introducendo fonti primarie post-2020, il **Power Model 2024** basato su potenza e durata temporale, i 5 presidi anti-misinterpretazione e il blocco canonico ordinato di 6 colonne CSV condiviso tra Python, Express e Frontend.  
**Nota di continuità:** Tutte le equazioni verificate nella specifica metrologica precedente (potenza media, EDP/ED²P, $e_{\text{tok,tot}}$ vs $e_{\text{tok,out}}$, protocollo baseline P1.3/v2 con gate P4.12 invariati e audit autocorrelazione MAD SE, propagazione duale GUM $k=1$ vs bound conservativo lineare prudenziale, helper opt-in $a/\sqrt{3}$, provenienza incertezza lorda, ECPC, Pareto 3D e CO₂ locale) restano pienamente valide e invariate.

---

## 1. Critica Metodologica all'Obsolescenza e alla Proporzionalità Lineare (`kWh/GB`)

La letteratura peer-reviewed del periodo 2021–2024 converge su due limiti strutturali dei modelli di rete basati su un singolo coefficiente statico `kWh/GB`:

1. **Obsolescenza temporale dei coefficienti pre-2020:** L'intensità energetica media delle reti fisse si è storicamente dimezzata circa ogni 2 anni fino al 2015 (Aslan et al., 2018) e ha continuato a calare con la transizione a fibra ottica (FTTH/GPON) e apparati core più efficienti. Usare coefficienti del 2010–2015 come stime contemporanee sovrastima o distorce sistematicamente il consumo del trasporto fisso moderno.
2. **Distinzione tra allocazione media attribuzionale ed energia marginale di breve periodo:** Come formalizzato da **Coroamă (2021)** (*Swiss Federal Office of Energy — SFOE*), **Malmodin et al. (2024)** (*Telecommunications Policy*, DOI `10.1016/j.telpol.2023.102701`, 272 TWh globali di rete nel 2020) e **Mytton, Lundén & Malmodin (2024)** (*Journal of Industrial Ecology*, DOI `10.1111/jiec.13512`), la potenza assorbita da router, switch, nodi di accesso e stazioni radio base (RAN) è dominata da una **quota statica di baseload** necessaria a mantenere la rete attiva e dimensionata al picco. Ne consegue che:
   - un rapporto `kWh/GB` (top-down o estrapolato) rappresenta un'**allocazione media attribuzionale** dell'infrastruttura sul volume annuo, **non** l'energia marginale risparmiata o aggiunta dal singolo byte di una chiamata API;
   - per stime operazionali realistiche su finestre temporali definite, il **Power Model** (potenza statica allocata + pendenza dinamica sul bitrate, integrati sulla durata attiva) separa fisicamente la dipendenza dal tempo da quella dal traffico.

---

## 2. Architettura Duale dei Modelli Energetici di Rete in CasualWatt

Tutte le stime di rete rimangono **strettamente modellate** (`kind = "modelled"`, `domain = "network"` / `"network_nic"`, `experimentally_validated = False`, `qualified_for_gum = False`, `uncertainty_semantics = "unavailable"`), **non validate sperimentalmente su hardware locale**, e hanno come **unico default `disabled`** (`None` / `null`, mostrato in UI come `N/A (non stimata)` e serializzato in CSV come cella vuota `""`, **mai `0 J`**).

### 2.1 Famiglia 1 — Profili Volume-Based Post-2020 (`model_family = "volume_based"`)

Quando l'utente attiva esplicitamente un profilo volumetrico:
$$E_{\text{net}} = (B_{\text{req}} + B_{\text{res}}) \cdot c_{\text{profile}} \quad [\text{J}]$$
con conversione basata su gigabyte decimale ($1\text{ GB} = 10^9\text{ B}$, $1\text{ kWh} = 3.6 \times 10^6\text{ J}$):

| `profile_id` | Stato Temporale | Valore Originale | Conversione in J/byte | Fonte Primaria e DOI | Perimetro Incluso | Perimetro Escluso | Limiti e Presidi Obbligatori |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| `disabled` *(default unico)* | `default_disabled` | — | `None` / `null` | — | Nessuno (rete esclusa dal confine) | Tutti i livelli di rete | UI: `N/A (non stimata)`; CSV: cella vuota `""`, mai `0` |
| `carbon_trust_2021_fixed` | `contemporary_post_2020` | `0.0065 kWh/GB` (dati 2020, estrapolazione regressione Aslan) | `0.0000234 J/byte` | The Carbon Trust & DIMPACT (Giu. 2021), *Carbon impact of video streaming* (White Paper) | Rete fissa cablata di accesso, metro e core (UK/EU 2020) | **Router domestico CPE** (`0.025 kWh/GB` separato su base ~10 W), reti mobili, data center, dispositivi utente | Allocazione media attribuzionale estrapolata al 2020, non energia marginale. Non intercambiabile con mobile, SWDM v4 o Baliga 2011 |
| `carbon_trust_2021_mobile` | `contemporary_post_2020` | `0.1 kWh/GB` (2017–2020) | `0.00036 J/byte` | The Carbon Trust & DIMPACT (2021), da Pihkola et al. (2018), *Sustainability* 10(7):2494, DOI `10.3390/su10072494` | Rete cellulare RAN (stazioni radio base) + core/backhaul mobile | Rete fissa, router CPE domestico, data center, dispositivi utente | Allocazione media dominata dalla potenza base delle celle RAN; varia fortemente tra 4G e maturità 5G. Non intercambiabile con rete fissa |
| `swdm_v4_2024_global_network` | `contemporary_post_2020` | `0.059 kWh/GB` (`310 TWh / 5.29 ZB`, dati 2022) | `0.0002124 J/byte` | Sustainable Web Design Model v4 (2024, Green Web Foundation), da IEA 2022, ITU 2022 e Malmodin et al. (2024), *Telecomm. Policy* 48(3):102701, DOI `10.1016/j.telpol.2023.102701` | Media globale operativa mista (fisso + Wi-Fi + mobile 3G/4G/5G) | Data center (`0.055`), user devices (`0.080`), energia embodied rete (`0.013`) | **`technology_specific = False` — Media globale mista: NON utilizzabile per isolare fibra o rete mobile 4G/5G** |
| `aslan_2018_fixed_2015` | `historical_legacy` | `0.06 kWh/GB` (dati 2015) | `0.000216 J/byte` | Aslan et al. (2018), *J. Ind. Ecol.* 22(4):785–798, DOI `10.1111/jiec.12630` | Rete fissa accesso + metro + core (2015) | Dispositivi utente, data center, reti cellulari | **Tag `historical_legacy`:** mantenuto solo per retrocompatibilità e confronti storici 2015→2020 |
| `baliga_2011_public_cloud` | `historical_legacy` | `2.7 µJ/bit` (modello 2010–2011) | `0.0000216 J/byte` | Baliga et al. (2011), *Proc. IEEE* 99(1):149–167, DOI `10.1109/JPROC.2010.2060451` | Trasporto e switching public cloud (edge/core) | **Rete di accesso PON espressamente esclusa** (traffic-independent), PC client, data center | **Tag `historical_legacy`:** mantenuto solo per retrocompatibilità; non intercambiabile con Aslan 2018 |
| `custom_explicit` | `user_supplied` | `joulesPerByte` esplicito | `B * joulesPerByte` | Dichiarata dall'utente | Dichiarato dall'utente | Dichiarato dall'utente | Richiede valore finito $\ge 0$ e citazione a carico dell'utente |

### 2.2 Famiglia 2 — Power Model 2024 (`model_family = "power_model"`, `profile_id = "mytton_2024_power_model"`)

Implementa il formalismo proposto da **Mytton, Lundén & Malmodin (2024)** (*Journal of Industrial Ecology*, Vol. 28, Issue 4, pp. 966–980, DOI `10.1111/jiec.13512`):

$$R_{\text{Mbps}} = \frac{8 \cdot (B_{\text{req}} + B_{\text{res}})}{\Delta t \cdot 10^6} \quad [\text{Mbit/s}]$$

$$E_{\text{net}} = \bigl(P_b + P_u \cdot R_{\text{Mbps}}\bigr) \cdot \Delta t = \underbrace{P_b \cdot \Delta t}_{E_{\text{base,net}}\;[\text{J}]} + \underbrace{P_u \cdot \frac{8 \cdot (B_{\text{req}} + B_{\text{res}})}{10^6}}_{E_{\text{dyn,net}}\;[\text{J}]} \quad [\text{J}]$$

dove:
- $P_b \ge 0$ [W] è la potenza statica di baseload allocata alla connessione / apparato (esplicitamente fornita dall'utente con nota di perimetro, es. inclusione o esclusione del router domestico CPE);
- $P_u \ge 0$ [W/(Mbit/s)] è la pendenza dinamica di potenza per Mbit/s di traffico attivo (default `0`, fornita dall'utente);
- $\Delta t > 0$ [s] è la durata attiva della sessione/inferenza;
- **Assenza di preset Watt arbitrari:** Poiché $P_b$ e $P_u$ dipendono dalla tecnologia di accesso (FTTH vs xDSL vs 4G/5G), dal numero di utenti concorrenti e dalla presenza o meno del router CPE, CasualWatt **non** introduce costanti Watt universali non estratte da una misura calibrata dell'operatore dell'utente.
- **Etichettatura persistente:** Ogni output del Power Model reca permanentemente `kind = "modelled"`, `experimentally_validated = False`, `qualified_for_gum = False` e l'etichetta UI **`Modello, non validato su hardware`**, unitamente alla decomposizione esplicita $E_{\text{base,net}}$ vs $E_{\text{dyn,net}}$.

---

## 3. Presidi di Mitigazione dei Rischi e Schema CSV Bloccato

Per prevenire interpretazioni errate o disallineamenti fra i tre runtime di esportazione (Python `casualwatt_core`, server Express `server.ts`, Frontend `energyCalculator.ts`), il modulo di rete introduce:

1. **Blocco di coda CSV ordinato identico (`NETWORK_CSV_TAIL_COLUMNS`):**
   ```text
   1. network_profile_id
   2. network_source_doi
   3. network_model_family
   4. network_temporal_status
   5. network_baseload_energy_j
   6. network_dynamic_energy_j
   ```
   Tutte le colonne preesistenti restano nella loro posizione storica; questo blocco di 6 colonne è appeso nello **stesso identico ordine** in Python, Express e Frontend ed è verificato tramite test automatici su intestazioni, ordine relativo e valori serializzati. *(Nota di continuità — Capitolo Z: l'estensione per la misurazione energetica per fase documentata in `docs/Capitolo_Tesi_Misurazione_Energetica_Per_Fase.md` preserva integralmente la posizione e la semantica di questo blocco di 6 colonne di rete, appendendo le 8 nuove colonne di fase esclusivamente in coda ad esso nell'esportazione CSV canonica del frontend.)*
2. **Separazione `null`/`N/A` vs `0 J`:** Per `disabled`, le colonne `network_energy_j`, `network_source_doi`, `network_baseload_energy_j` e `network_dynamic_energy_j` serializzano rigorosamente stringa vuota `""` (mai `"0"`), mentre l'interfaccia mostra `N/A (non stimata)`.
3. **Presidi UI nel Live Test Bench e nel Results Viewer:**
   - Separazione in `<optgroup>` distinti nel selettore (`Predefinito`, `Post-2020`, `Power Model 2024`, `Personalizzato & Storici / Legacy (pre-2020)`);
   - Etichetta persistente `Modello, non validato su hardware` e `qualifiedForGum = false` su tutti gli estimandi di rete e in particolare sul Power Model;
   - Tag `historical_legacy` visibile sia nel selettore sia nel Results Viewer per `aslan_2018_fixed_2015` e `baliga_2011_public_cloud`;
   - Avviso esplicito su `swdm_v4_2024_global_network` che segnala la natura di **media globale mista** non idonea a isolare singole tecnologie (fibra vs mobile).

---

## 4. Riferimenti Bibliografici Aggiuntivi (Modulo di Rete)

1. **Mytton, D., Lundén, D., & Malmodin, J. (2024).** *Network energy use not directly proportional to data volume: The power model approach for more reliable network energy consumption calculations.* Journal of Industrial Ecology, 28(4), 966–980. DOI: `10.1111/jiec.13512`.
2. **Malmodin, J., Lövehagen, N., Bergmark, P., & Lundén, D. (2024).** *ICT sector electricity consumption and greenhouse gas emissions – 2020 outcome.* Telecommunications Policy, 48(3), 102701. DOI: `10.1016/j.telpol.2023.102701`.
3. **The Carbon Trust & DIMPACT (June 2021).** *Carbon impact of video streaming.* White Paper (fixed `0.0065 kWh/GB`, mobile `0.1 kWh/GB`, home router CPE `0.025 kWh/GB`).
4. **Pihkola, H., Hongisto, M., Apilo, O., Lasanen, M., & Vatanen, S. (2018).** *Evaluating the Energy Consumption of Mobile Data Transfer—From Technology Development to Consumer Behaviour and Life Cycle Thinking.* Sustainability, 10(7), 2494. DOI: `10.3390/su10072494`.
5. **Sustainable Web Design Model Version 4 (SWDM v4, 2024).** The Green Web Foundation / Wholegrain Digital. Operational Networks Segment (`0.059 kWh/GB`, derived from `310 TWh / 5.29 ZB`, synthesizing IEA 2022, ITU 2022 & Malmodin et al. 2024).
6. **Coroamă, V. C. (2021).** *Investigating the Inconsistencies among Energy and Energy Intensity Estimates of the Internet — Metrics and Harmonising Values.* Technical Report, Swiss Federal Office of Energy (SFOE), Bern, Switzerland.
