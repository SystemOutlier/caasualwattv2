<div align="center">
<div align="center">
<pre>
<code style="color: #2ea043;">
 ██████╗ █████╗ ███████╗██╗   ██╗ █████╗ ██╗     ██╗    ██╗ █████╗ ████████╗████████╗
██╔════╝██╔══██╗██╔════╝██║   ██║██╔══██╗██║     ██║    ██║██╔══██╗╚══██╔══╝╚══██╔══╝
██║     ███████║███████╗██║   ██║███████║██║     ██║ █╗ ██║███████║   ██║      ██║   
██║     ██╔══██║╚════██║██║   ██║██╔══██║██║     ██║███╗██║██╔══██║   ██║      ██║   
╚██████╗██║  ██║███████║╚██████╔╝██║  ██║███████╗╚███╔███╔╝██║  ██║   ██║      ██║   
 ╚═════╝╚═╝  ╚═╝╚══════╝ ╚═════╝ ╚═╝  ╚═╝╚══════╝ ╚══╝╚══╝ ╚═╝  ╚═╝   ╚═╝      ╚═╝   
    misura i joule · attribuisci i costi    ⚡ metrologia riproducibile dell'energia AI
</code>
</pre>

<p>
  <a href="#prerequisites">
    <img src="https://img.shields.io/badge/Python-3.11%2B-blue?logo=python&logoColor=white" alt="Python 3.11+">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-Custom-green" alt="License">
  </a>
</p>

<p>
  <strong>Italiano</strong> | <a href="README.md">English</a>
</p>

</div>

**Un ambiente di lavoro modulare per la profilazione, il benchmarking e l'analisi dei consumi energetici dell'inferenza AI.**

CasualWatt rende i costi energetici trasparenti e riproducibili. Anziché restituire un unico valore aggregato, il sistema distingue i diversi domini hardware, separa le misurazioni fisiche dalle stime modellistiche e scompone l'esecuzione in cinque fasi distinte.

<div align="center">
  <img src="https://github.com/user-attachments/assets/0ffdf153-b225-4c23-bac7-510dc34062d9" width="75%">
</div>

<div align="center"> <img src="https://github.com/user-attachments/assets/0ffdf153-b225-4c23-bac7-510dc34062d9" width="75%"> </div>

---

## Funzionalità principali

- **Sensori multipiattaforma:** acquisisce i contatori energetici di CPU e GPU su Linux, Windows e hardware NVIDIA e AMD.

- **Scomposizione in cinque fasi:** monitora il consumo energetico durante `cold_load`, `warm_up`, `prefill`, `decode` e `teardown`.

- **Metrologia con controlli di qualità:** utilizza verifiche della baseline prima e dopo l'esecuzione e cinque stati di validazione per identificare misurazioni potenzialmente disturbate.

- **Separazione dei domini energetici:** mantiene rigorosamente distinti i dati provenienti dai sensori fisici, le allocazioni energetiche dei servizi cloud e le stime ottenute tramite modelli analitici.

- **Metriche congiunte di efficienza:** valuta i modelli considerando sia l'accuratezza delle risposte sia il consumo energetico, attraverso la metrica Energy Cost per Correct Answer (ECPC) e le frontiere di Pareto.

---

## Avvio rapido

### Prerequisiti

- **Python 3.11 o superiore** e **Node.js**.

- **Ollama** (facoltativo, per eseguire modelli linguistici locali).

- **Permessi elevati** (facoltativi, necessari per alcuni contatori energetici del sistema operativo, come Windows EMI o Linux RAPL).

### 1. Clonazione del repository e configurazione dell'applicazione Web

```
git clone https://github.com/SystemOutlier/casualwattcd casualwattnpm install
```

*(Facoltativo)* Copiare il file `.env.example` in `.env` per configurare le credenziali API dei servizi cloud.

### 2. Creazione dell'ambiente Python e installazione del Core

**Linux / macOS:**

```
python3 -m venv .venvsource .venv/bin/activatepython -m pip install -e "./casualwatt_core[system,gpu-nvidia]"
```

**Windows (PowerShell):**

```
python -m venv .venv.\.venv\Scripts\Activate.ps1python -m pip install -e ".\casualwatt_core[system,gpu-nvidia]"
```

### 3. Rilevamento dei sensori e avvio

```
# Verifica dei contatori hardware disponibilicasualwatt probe# Terminale 1: avvio del bridge locale dei sensori# Eseguire come amministratore/sudo se richiesto dai sensoricasualwatt bridge --host 127.0.0.1 --port 8765# Terminale 2: avvio dell'ambiente di lavoro Webnpm run dev
```

Aprire il browser all'indirizzo:

`http://localhost:3000`

---

## Architettura del sistema

```
                  ┌──────────────────────────────────────┐                  │          Ambiente Web                │                  │   (React + TypeScript + Express)     │                  └──────┬───────────┬────────────┬──────┘                         │           │            │          ┌──────────────┘           │            └──────────────┐          ▼ HTTP REST                ▼ API locale                ▼ Proxy server┌──────────────────┐       ┌──────────────────┐        ┌──────────────────┐│  Sensor Bridge   │       │ Local Runtime    │        │ Cloud Estimators ││ (127.0.0.1:8765) │       │    (Ollama)      │        │   (EcoLogits)    │└────────┬─────────┘       └──────────────────┘        └──────────────────┘         │         ▼┌──────────────────────────────────────┐│       Python Metrological Core       ││          (casualwatt_core)           │└──────────────────┬───────────────────┘                   │                   ▼┌──────────────────────────────────────┐│          Hardware Counters           ││       (RAPL / EMI / NVML / AMD)      │└──────────────────────────────────────┘
```

I componenti principali sono:

- **Core metrologico:** gestisce l'acquisizione dei contatori, la calibrazione della baseline, i controlli di qualità delle misurazioni e l'esportazione dei dati statistici.

- **Sensor Bridge:** espone le informazioni rilevate dai sensori hardware e gli endpoint per la gestione del ciclo di vita delle sessioni attraverso un'API HTTP locale.

- **Ambiente Web:** interfaccia interattiva che consente di eseguire benchmark, analizzare le diverse fasi dell'inferenza e visualizzare le curve di Pareto.

---

## Metodologia e metriche

### Energia incrementale per fase

L'energia associata a ciascuna fase (k) viene calcolata a partire dai valori cumulativi dei contatori hardware, acquisiti nei diversi punti di controllo (C(t)).

L'energia lorda della fase è definita come:

$$  
E_{\mathrm{gross},k} = C(t_k) - C(t_{k-1})  

$$
L'energia incrementale, ottenuta sottraendo il contributo energetico della baseline, è definita come:
$$

E_{\mathrm{inc},k} = E_{\mathrm{gross},k} - P_{\mathrm{base}}\Delta t_k  

$$
I valori incrementali con segno vengono conservati senza applicare un troncamento a zero (*zero-clamping*), al fine di evitare l'introduzione di una distorsione positiva artificiale nei risultati.

Ogni misurazione conserva inoltre informazioni sulla propria provenienza, distinguendo tra dati fisici e valori modellizzati, e viene associata a uno dei seguenti stati di qualità:

- `VALID`
  
- `QUALIFIED`
  
- `INCONCLUSIVE`
  
- `INVALID`
  
- `UNAVAILABLE`
  

Questa distinzione permette di interpretare i risultati considerando sia la natura della misurazione sia il livello di affidabilità attribuito dal sistema.

### Energy Cost per Correct Answer (ECPC)

Per valutare congiuntamente l'efficienza energetica e l'accuratezza delle risposte generate dai modelli, CasualWatt utilizza la metrica **Energy Cost per Correct Answer (ECPC)**.
$$

\text{ECPC} =  
\frac{\text{Total Energy (J)}}{\text{Correct Answers}}  
$$

La metrica esprime il consumo energetico necessario per ottenere una risposta corretta.

In questo modo, l'efficienza di un modello non viene valutata esclusivamente in termini di velocità o consumo energetico assoluto, ma anche in relazione alla qualità del risultato prodotto.

---

### Scomposizione del ciclo di inferenza in cinque fasi

CasualWatt suddivide l'esecuzione dell'inferenza in cinque fasi canoniche, con l'obiettivo di isolare i costi energetici dell'inizializzazione e della terminazione da quelli associati alla generazione effettiva dei token.

| Fase        | Descrizione                                                                        | Obiettivo della misurazione                                                 |
| ----------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `cold_load` | Caricamento del modello e trasferimento in RAM/VRAM                                | Quantificare il costo energetico e le risorse coinvolte nell'avvio a freddo |
| `warm_up`   | Inizializzazione del runtime, preparazione dei kernel e configurazione delle cache | Isolare i costi transitori di avvio                                         |
| `prefill`   | Elaborazione del prompt in ingresso e popolamento della KV-cache                   | Misurare il consumo energetico dell'elaborazione dell'input                 |
| `decode`    | Generazione autoregressiva dei token di output                                     | Misurare il consumo energetico associato alla generazione dei token         |
| `teardown`  | Scaricamento del modello e consumo energetico residuo dopo l'esecuzione            | Quantificare i costi di rilascio delle risorse                              |

**Nota:** nelle API cloud remote, le fasi `cold_load`, `warm_up` e `teardown` non sono osservabili direttamente dal client. Quando sono disponibili metadati sufficienti da parte del provider, soltanto le fasi `prefill` e `decode` possono essere stimate analiticamente.

---

## Ambito scientifico e limitazioni

Per garantire un'interpretazione trasparente dei benchmark sperimentali, CasualWatt applica una rigorosa distinzione tra telemetria fisica e stime ottenute mediante modelli.

Le principali limitazioni da considerare sono:

- **Variabilità dei contatori hardware:** le interfacce di acquisizione (Intel RAPL, Windows EMI, NVML e AMD) differiscono per frequenza di campionamento, domini energetici monitorati (ad esempio package e DRAM) e requisiti di autorizzazione dei driver.

- **Validità operativa e validità metrologica:** il superamento dei controlli automatici di qualità (`VALID`) conferma la stabilità della baseline e la coerenza dei sensori, ma non equivale a una calibrazione metrologica certificata e riferibile a campioni di laboratorio.

- **Limiti di osservabilità del cloud:** i contatori energetici dei server remoti non sono accessibili direttamente dal client. I valori relativi ai servizi cloud si basano pertanto su proxy analitici, come EcoLogits, e su ipotesi relative all'hardware utilizzato.

- **Risoluzione temporale:** un'attribuzione energetica accurata a livello di singola fase richiede una durata sufficientemente elevata rispetto all'intervallo di aggiornamento dei contatori hardware utilizzati.

- **Comparabilità tra hardware differenti:** i risultati ottenuti su architetture diverse devono essere interpretati considerando le informazioni sulla provenienza dei dati e i confini dei domini energetici effettivamente misurati.

---

## Caso di studio: NCAS

Il repository include workload sperimentali dedicati a **NCAS**, una suite neuro-simbolica esterna che combina modelli linguistici di piccole dimensioni (*Small Language Models*) con inferenza bayesiana e verifica simbolica.

CasualWatt utilizza NCAS come workload a scatola nera (*black-box workload*) per confrontarne l'impronta energetica con quella delle modalità standard di prompting.

La documentazione completa e i dettagli sperimentali sono disponibili nella cartella `docs/`.

---

## Test e struttura del repository

Per eseguire la suite di test e verificare la compilazione dell'applicazione Web:

```
# Test Python (Linux e Windows)python -m pytest casualwatt_core/tests -v# Compilazione dell'applicazione Webnpm run build
```

### Struttura principale

| Percorso             | Descrizione                                                |
| -------------------- | ---------------------------------------------------------- |
| `casualwatt_core/`   | Motore Python di misurazione, CLI e suite di test          |
| `src/` e `server.ts` | Ambiente Web React e proxy API Express                     |
| `docs/`              | Documentazione tecnica e note sui casi di studio           |
| `tesi_latex/`        | Sorgenti LaTeX della tesi accademica associata al progetto |
| `casualwatt.ipynb`   | Notebook per l'analisi esplorativa dei dati                |

---

## Contesto accademico e doppio regime di licenza

CasualWatt è stato sviluppato nell'ambito di un progetto di ricerca accademica e di una tesi di laurea. I relativi sorgenti LaTeX sono disponibili nella cartella `tesi_latex/`.

Il software viene distribuito secondo un modello di **doppia licenza (Dual Licensing)**.

- **Utilizzo accademico e open source (AGPLv3):** gratuito per studenti, ricercatori e progetti open source, secondo i termini della GNU Affero General Public License versione 3.0. Qualsiasi opera derivata o servizio accessibile tramite rete che incorpori CasualWatt deve rispettare gli obblighi di distribuzione del codice sorgente previsti dalla AGPLv3.

- **Utilizzo commerciale:** l'integrazione di CasualWatt in software proprietario, flussi di lavoro aziendali a codice chiuso o servizi cloud commerciali senza la divulgazione del codice sorgente richiede una licenza commerciale.

Per informazioni sulle licenze commerciali è possibile contattare l'autore all'indirizzo:

[**systemoutlier.mind@gmail.com**](mailto:systemoutlier.mind@gmail.com)

---

<p align="center">
 <strong>CasualWatt — Misurare l'energia. Attribuire i costi. Rendere riproducibili i risultati.</strong>
</p>
