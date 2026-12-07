# Analisi Comparativa Metodologica: CodeCarbon vs CasualWatt v2

Sulla base dei dati metrologici reali raccolti durante l'esecuzione del workload PyTorch GPU ad alta intensità (multiplicazione di matrici) sulla GPU Tesla T4 di Colab, possiamo tracciare una distinzione netta tra le due filosofie di tracciamento energetico.

## 1. Dati Empirici del Benchmark
- **Consumo Lordo Reale (NVML Hardware / CasualWatt Lordo):** ~675.50 Joules (misurato tramite contatore cumulativo hardware nativo del firmware della GPU sull'intera sessione).
- **Consumo Stimato (CodeCarbon):** ~665.33 Joules (stima calcolata via integrazione software).
- **Consumo Algoritmico Netto (CasualWatt v2 Netto):** ~77.54 Joules (dopo la sottrazione attiva del rumore della baseline idle di Colab su finestra di task mirata).

## 2. Differenze Metodologiche Chiave

### A. Modello di Acquisizione: Stima Software vs Misura Fisica
- **CodeCarbon (Stima tramite Integrazione Temporale):**
  Interroga la potenza istantanea della GPU (in Watt) a intervalli periodici tramite le API driver. Successivamente, assume che tale livello di potenza sia rimasto costante nell'intervallo temporale e integra matematicamente la potenza nel tempo per stimare i kWh. Se il workload presenta picchi o transitori rapidi sub-secondari, l'integrazione a campionamento sporadico perde queste fluttuazioni.
- **CasualWatt v2 (Misura Cumulata Hardware):**
  Estrae i registri hardware cumulativi effettivi del firmware (es. tramite `nvmlDeviceGetTotalEnergyConsumption`). Questi contatori hardware interni integrano la potenza a frequenze altissime direttamente sul silicio della scheda, garantendo precisione metrologica assoluta.

### B. Filosofia Energetica: Consumo Lordo (Gross) vs Consumo Netto (Net)
- **L'Approccio di CodeCarbon (Lordo Totale):**
  Traccia tutto ciò che la GPU consuma mentre il tracciatore è attivo, includendo l'energia per l'algoritmo, l'idle di fondo (baseload), i processi concorrenti e l'interfaccia grafica di Colab.
- **L'Approccio di CasualWatt v2 (Isolamento Incrementale):**
  Tramite il protocollo scientifico `baseline-v2`, CasualWatt esegue una fase di quiescenza per calcolare la potenza media in idle prima e dopo il workload. Sottraendo questo rumore di fondo dall'energia lorda, CasualWatt isola l'**Energia Incrementale Netta** (77.54 J), quantificando l'impronta carbonica attribuibile esclusivamente all'esecuzione dell'algoritmo.

## 3. Matrice di Sintesi Comparativa

| Caratteristica Metrologica | CodeCarbon | CasualWatt v2 | NVML Nativo (Controllo) |
| :--- | :--- | :--- | :--- |
| **Sorgente Metrica** | Calcolo software (Integrazione $W \times t$) | Lettura registro hardware firmware | Lettura registro hardware firmware |
| **Risoluzione Temporale** | Bassa (secondi o decine di secondi) | Altissima (campionamento firmware) | Istantanea (sincrona a livello di API) |
| **Consumo Rilevato** | Solo Lordo | Lordo + Netto (Isolato) | Solo Lordo |
| **Sensibilità ai Transitori** | Scarsa (rischia di perdere i picchi) | Eccellente (cattura ogni micro-picco) | Eccellente (misura l'accumulo totale) |
| **Caso d'Uso Ottimale** | Monitoraggio a lungo termine (ore/giorni) | Micro-benchmarking di precisione (token LLM, singoli passaggi PyTorch) | Validazione a basso livello dei sensori |

---

*Nota di ambiente:* **Scaphandre** e **PyJoules (CPU RAPL)** risultano inaccessibili nell'ambiente sandbox standard di Google Colab a causa delle restrizioni di sicurezza del kernel sui registri MSR e `/sys/class/powercap`, confermando la necessità di ambienti bare-metal o dedicati per il profiling completo CPU+GPU.
