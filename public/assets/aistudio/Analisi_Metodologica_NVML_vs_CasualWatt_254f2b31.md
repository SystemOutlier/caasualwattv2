# Sintesi Metrologica ed Energetica dei Risultati per la Tesi

## 1. Ottimizzazione dell'Overhead (Stabilità ed Errore su gemma:2b)
- **Ammortamento dell'errore:** Nei test con prompt brevi, l'errore sistematico medio di CasualWatt v2 (legato allo spawn/teardown del sottoprocesso CLI) si attestava al 17.5%. Nel test con prompt complessi a lungo spettro computazionale (3.2 secondi di inferenza), questo overhead si è ammortizzato riducendo l'errore sistematico medio ad appena l'8.23%.
- **Ripetibilità:** Una deviazione standard estremamente bassa (1.64%) certifica l'eccellente affidabilità metrologica del framework in ambiente virtualizzato.

## 2. Confronto Comparativo delle Architetture (gpt2 vs facebook/opt-350m)
- **Isolamento del Consumo Netto:** Lo script ha calcolato ed evidenziato la differenza fondamentale tra il consumo Lordo (NVML nativo, comprensivo dell'idle basale di ~9.5W della Tesla T4 in Colab) e il consumo Netto (elaborato da CasualWatt v2).
- **Inefficacia del Polling Temporale (CodeCarbon):** Durante le inferenze ultra-rapide dei modelli HuggingFace (pari a circa 1.1-1.6 secondi), CodeCarbon ha registrato un consumo approssimato di 0.0 J a causa dell'inadeguatezza del suo intervallo di campionamento standard. Questo elemento avvalora la tesi sull'importanza dell'uso di metriche cumulative hardware dirette.

---

# Analisi Metodologica: NVML vs CasualWatt v2

Nel contesto del monitoraggio energetico dei carichi di lavoro computazionali associati ai modelli di Deep Learning (come i Large Language Models), la scelta dello strumento e della metodologia di rilevamento è cruciale per garantire la validità scientifica e la precisione metrologica dei dati raccolti.

Di seguito vengono analizzate le differenze metodologiche, i vantaggi e i limiti derivanti dall'uso dei registri nativi NVML rispetto al framework CasualWatt v2.

## 1. NVML Diretto (Nativo Hardware Lordo)
La NVIDIA Management Library (NVML) è l'API C-based nativa fornita da NVIDIA per il monitoraggio e la gestione diretta degli stati delle proprie GPU.

- **Metodologia di Acquisizione:** NVML interroga direttamente i contatori energetici hardware integrati nel firmware della scheda video (tramite funzioni quali `nvmlDeviceGetTotalEnergyConsumption`).
- **Risoluzione e Precisione:** Estremamente elevata (precisione al millijoule, mJ). Consente un campionamento istantaneo senza software overhead apprezzabile, in quanto l'integrazione dell'energia viene eseguita a livello hardware/firmware.
- **Il Limite Metodologico (Il "Lordo"):** NVML restituisce il consumo energetico complessivo della board della GPU. Questo significa che la misura include sia l'energia spesa per l'esecuzione dell'algoritmo (es. l'inferenza del LLM), sia l'energia consumata dalla GPU in stato di idle (baseline energetica), oltre a eventuali processi concorrenti di sistema. In ambienti virtualizzati o cloud condivisi (come Google Colab), questo valore basale (che su una Tesla T4 si attesta intorno ai 9.5 W) altera significativamente la stima della reale efficienza energetica del singolo algoritmo, specialmente su esecuzioni brevi.

## 2. CasualWatt v2 (Metrologia Incrementale Netta)
CasualWatt v2 è un framework metrologico progettato per isolare l'impronta energetica netta di uno specifico carico di lavoro computazionale in ambienti non controllati.

- **Metodologia di Acquisizione (Baseline Subtraction):** Per superare il problema del consumo lordo, CasualWatt v2 introduce il protocollo statistico di baseline. Prima di avviare il carico computazionale, lo strumento esegue una fase di audit energetico dell'ambiente in stato di quiete (pre-window o system idle) per calcolare la potenza basale della GPU. Al termine dell'esecuzione (post-window), sottrae matematicamente questa baseline dal consumo lordo registrato durante il task:
  $$E_{\text{incrementale (Netto)}} = E_{\text{lordo}} - (P_{\text{idle}} \times \Delta t)$$
- **Quality Gate e Robustezza:** Introduce controlli rigorosi (es. coefficiente di variazione $CV\%$ e analisi del drift termico) per validare lo stato di quiete del sistema. Se l'ambiente è troppo rumoroso o instabile, il dato viene marcato come non idoneo, garantendo l'affidabilità scientifica del benchmark.
- **Overhead di Misura:** Poiché CasualWatt opera spesso come sottoprocesso o CLI per garantire l'isolamento del codice di benchmark, introduce un minimo ritardo fisiologico (overhead costante di spawn e teardown della chiamata di circa 0.1 - 0.3 secondi).
  - Su prompt brevi (generazioni sub-secondarie), questo overhead si traduce in un errore sistematico più marcato (fino alla $\sim 17.5\%$ sui test iniziali).
  - Su carichi intensivi e prolungati (es. prompt lunghi con generazione di oltre 250 token su gemma:2b), l'effetto di questo tempo fisso viene ammortizzato rapidamente, riducendo l'errore sistematico a valori eccellenti ($< 8.2\%$).

---

## Tabella Comparativa per la Tesi

| Dimensione Metodologica | NVML Diretto (Nativo Hardware) | CasualWatt v2 (Metrologia Incrementale) |
| :--- | :--- | :--- |
| **Tipo di Misura** | Consumo energetico Lordo della board. | Consumo energetico Netto (algoritmico). |
| **Sottrazione Idle** | No (include la potenza basale della GPU). | Sì (sottrae dinamicamente la baseline di idle). |
| **Sensibilità all'ambiente** | Alta (influenzata da rumore di fondo e processi concorrenti). | Bassa (filtrata tramite protocollo statistico e Quality Gate). |
| **Overhead Software** | Trascurabile (chiamata diretta alle API di sistema). | Minimo/Fisso (overhead di spawn del sottoprocesso CLI). |
| **Target Ideale di Analisi** | Monitoraggio infrastrutturale complessivo della GPU. | Benchmarking comparativo di efficienza algoritmica di modelli neurali. |

---

> **Rimando al Capitolo Z (`docs/Capitolo_Tesi_Misurazione_Energetica_Per_Fase.md`):** L'analisi dell'overhead di ciclo di vita, dell'ammortamento su $N$ richieste ($E_{\text{eff}}(N)$), dei limiti di campionamento *part-time* sub-secondo di NVML (Yang, Adámek & Armour, *SC24* 2024; soglia conservativa $\Delta t_{\min} = 1.0\text{ s}$ contro $0.15\text{ s}$ su RAPL/EMI) e del fenomeno *power-tail* nel `teardown` (Burtscher et al., *ACM GPGPU-7* 2014) è formalizzata e implementata in modo completo nella decomposizione a cinque fasi (`cold_load`, `warm_up`, `prefill`, `decode`, `teardown`) trattata nel **Capitolo Z**.
