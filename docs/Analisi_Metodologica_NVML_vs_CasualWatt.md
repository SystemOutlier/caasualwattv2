# Sintesi Metrologica ed Energetica dei Risultati per la Tesi

## 1. Ottimizzazione dell'Overhead (Stabilità e Bias Sistematico su gemma:2b)
- **Ammortamento dell'overhead CLI:** Nei test con prompt brevi, lo scostamento sistematico medio di CasualWatt rispetto al cross-check NVML diretto (legato allo spawn/teardown del sottoprocesso CLI) si attestava al 17.5%. Nel test con prompt più lunghi (3.2 secondi di inferenza), questo overhead fisso si è parzialmente ammortizzato riducendo lo scostamento medio all'8.23% (valore comunque non trascurabile, che motiva l'uso della sessione persistente / decomposizione per fase).
- **Ripetibilità vs Accuratezza:** La bassa dispersione tra repliche (deviazione standard 1.64%) indica una buona **ripetibilità** del setup nella sessione esaminata, ma non certifica di per sé l'accuratezza assoluta: l'accuratezza resta vincolata sia al bias sistematico residuo (8.23% in modalità CLI non persistente) sia ai limiti di calibrazione del sensore NVML e dell'ambiente virtualizzato.

## 2. Confronto Comparativo delle Architetture (gpt2 vs facebook/opt-350m)
- **Isolamento del Consumo Netto:** Lo script evidenzia la differenza operativa tra il consumo Lordo letto da NVML (comprensivo dell'idle basale di ~9.5W della Tesla T4 in Colab) e il consumo Incrementale Netto stimato da CasualWatt. Si precisa che NVML diretto rappresenta un *cross-check sul medesimo contatore hardware*, non una ground-truth metrologica indipendente (che richiederebbe un wattmetro esterno tarato).
- **Inefficacia del Polling Temporale (CodeCarbon):** Durante le inferenze brevi dei modelli HuggingFace (pari a circa 1.1-1.6 secondi), CodeCarbon ha registrato un consumo approssimato di 0.0 J a causa dell'intervallo di campionamento standard troppo lungo rispetto alla durata del task. Questo elemento evidenzia il vantaggio dei contatori cumulativi hardware rispetto al polling software a bassa frequenza.

---

# Analisi Metodologica: NVML Diretto vs CasualWatt

Nel contesto del monitoraggio energetico dei carichi di lavoro computazionali associati ai modelli di Deep Learning (come i Large Language Models), la scelta dello strumento e del protocollo di misura è determinante per rendere trasparenti incertezze, overhead e limiti di validità dei dati raccolti.

Di seguito vengono analizzate le differenze metodologiche, i vantaggi e i limiti derivanti dall'uso diretto dei registri NVML rispetto al framework CasualWatt (che sul lordo GPU legge gli stessi contatori NVML, aggiungendo baseline, incertezza e gate di qualità).

## 1. NVML Diretto (Nativo Hardware Lordo)
La NVIDIA Management Library (NVML) è l'API C-based nativa fornita da NVIDIA per il monitoraggio e la gestione diretta degli stati delle proprie GPU.

- **Metodologia di Acquisizione:** NVML interroga i contatori energetici cumulativi integrati nel firmware della scheda video (tramite funzioni quali `nvmlDeviceGetTotalEnergyConsumption`).
- **Risoluzione e Limiti di Campionamento:** La risoluzione nominale è al millijoule (mJ) con overhead software trascurabile per la chiamata API, ma la lettura **non è istantanea** nel senso metrologico stretto: come documentato in letteratura (Yang, Adámek & Armour, *SC24* 2024), i sensori NVML adottano campionamento interno *part-time* e cadenze di aggiornamento finite che rendono inaffidabili le finestre sub-secondarie.
- **Il Limite Metodologico (Il "Lordo"):** NVML restituisce il consumo energetico complessivo della board della GPU. La misura include sia l'energia attribuibile all'esecuzione dell'algoritmo (es. inferenza LLM), sia la potenza basale della GPU in stato di idle, oltre a eventuali processi concorrenti di sistema. In ambienti virtualizzati o cloud condivisi (come Google Colab), questo valore basale (~9.5 W su Tesla T4) domina il lordo soprattutto su esecuzioni brevi.

## 2. CasualWatt (Metrologia Incrementale Netta)
CasualWatt è un framework metrologico progettato per stimare l'impronta energetica incrementale di uno specifico carico di lavoro e renderne esplicita la qualità statistica.

- **Metodologia di Acquisizione (Baseline Subtraction):** Per separare l'energia del task dal baseload, CasualWatt applica il protocollo statistico di baseline: rileva la potenza basale in finestre di quiete pre/post-workload ($P_{\text{idle}}$), ne quantifica dispersione e deriva e calcola l'energia incrementale netta:
  $$E_{\text{incrementale (Netto)}} = E_{\text{lordo}} - (P_{\text{idle}} \times \Delta t)$$
- **Quality Gate e Controllo della Stabilità Operativa vs Taratura GUM:** Introduce controlli su durata minima ($\Delta t_{\min}$), stabilità della baseline ($\text{CV} \le 10\%$) e deriva pre/post ($\text{Drift} \le 15\%$). Poiché i sensori hardware interni (NVML, Linux RAPL, Windows EMI) sono contatori di sistema privi di certificazione metrologica di fabbrica ISO/GUM $k=1$ (`qualified_for_gum = False`), CasualWatt separa la **stabilità operativa** della prova dalla certificazione GUM di laboratorio: le misure che soddisfano i vincoli operativi ($\text{CV} \le 10\%$, $\text{Drift} \le 15\%$, $E_{\text{inc}} \ge 0$, contatori continui) ricevono lo stato **`VALID` (`Stabile / Valido`)**, mentre l'assenza di taratura certificata esterna viene documentata nella metodologia della tesi e in un unico avviso globale nell'interfaccia. Le finestre con varianza o deriva oltre soglia vengono invece marcate fail-closed come **`INVALID` (`Anomala`)**, e le finestre sotto soglia di affidabilità temporale come **`QUALIFIED` / `INCONCLUSIVE`**.
- **Overhead di Misura:** Quando invocato in modalità sottoprocesso/CLI per isolare il benchmark, CasualWatt introduce un overhead fisso di spawn e teardown (~0.1–0.3 s):
  - Su prompt brevi (generazioni sub-secondarie), tale overhead fisso produce uno scostamento sistematico elevato (fino a $\sim 17.5\%$ nei test iniziali).
  - Su carichi più lunghi (es. > 250 token su `gemma:2b`), l'overhead si attenua (~8.23%), ma per eliminarlo quasi del tutto occorre usare il bridge persistente o il runner in-process con decomposizione per fase.

---

## Tabella Comparativa per la Tesi

| Dimensione Metodologica | NVML Diretto (Nativo Hardware) | CasualWatt (Metrologia Incrementale) |
| :--- | :--- | :--- |
| **Tipo di Misura** | Consumo energetico Lordo della board (stesso contatore firmware). | Consumo Lordo + stima Incrementale Netta (con incertezza). |
| **Sottrazione Idle** | No (include la potenza basale della GPU). | Sì (sottrae la baseline stimata pre/post-workload). |
| **Sensibilità all'ambiente** | Alta (non filtrata; include rumore di fondo e processi concorrenti). | Alta in acquisizione, ma **rilevata e filtrata** dal Quality Gate (rifiuto delle finestre instabili, non eliminazione del bias residuo). |
| **Overhead Software** | Trascurabile (chiamata diretta alle API). | Dipendente dalla modalità: fisso (~0.1–0.3 s) via sottoprocesso CLI; trascurabile via sessione persistente/in-process. |
| **Target Ideale di Analisi** | Monitoraggio infrastrutturale complessivo e cross-check del lordo. | Benchmarking comparativo di efficienza algoritmica con tracciabilità di incertezza e validità. |

---

> **Rimandi ai Capitoli di Tesi:** L'analisi dell'overhead di ciclo di vita, dell'ammortamento su $N$ richieste ($E_{\text{eff}}(N)$), dei limiti di campionamento *part-time* sub-secondo di NVML (Yang, Adámek & Armour, *SC24* 2024; soglia conservativa $\Delta t_{\min} = 1.0\text{ s}$ contro $0.15\text{ s}$ su RAPL/EMI) e del fenomeno *power-tail* nel `teardown` (Burtscher et al., *ACM GPGPU-7* 2014) è formalizzata e implementata nel **Capitolo Z** (`docs/Capitolo_Tesi_Misurazione_Energetica_Per_Fase.md`). Tutti i risultati empirici acquisiti su Windows 11 (`emi-counter`, 5–7 dicembre 2026) e Google Colab NVIDIA Tesla T4 (`nvml-energy`, 7 dicembre 2026) con la regola di stabilità operativa aggiornata sono invece raccolti in `docs/Capitolo_Tesi_Campagna_Sperimentale_Windows_Colab.md`.
