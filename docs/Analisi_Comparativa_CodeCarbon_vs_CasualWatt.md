# Analisi Comparativa Metodologica: CodeCarbon vs CasualWatt

Sulla base dei dati metrologici reali raccolti durante l'esecuzione del workload PyTorch GPU ad alta intensità (multiplicazione di matrici) sulla GPU Tesla T4 di Colab, possiamo tracciare una distinzione netta tra le due filosofie di tracciamento energetico.

## 1. Dati Empirici del Benchmark
- **Consumo Lordo Reale (NVML Hardware / CasualWatt Lordo):** ~675.50 Joules (misurato tramite contatore cumulativo hardware nativo del firmware della GPU sull'intera sessione).
- **Consumo Stimato (CodeCarbon):** ~665.33 Joules (stima calcolata via integrazione software).
- **Consumo Algoritmico Netto (CasualWatt Netto):** ~77.54 Joules (dopo la sottrazione attiva del rumore della baseline idle di Colab su finestra di task mirata).

## 2. Differenze Metodologiche Chiave

### A. Modello di Acquisizione: Integrazione Software Periodica vs Contatore Cumulativo Firmware
- **CodeCarbon (Stima tramite Integrazione Temporale):**
  Interroga la potenza istantanea della GPU (in Watt) a intervalli periodici tramite le API driver (es. NVML) e assume che tale livello di potenza sia rimasto costante nell'intervallo temporale per integrare i kWh. Su workload brevi o con picchi sub-secondari, il campionamento sporadico a intervalli lunghi può sottostimare o perdere del tutto i transitori.
- **CasualWatt (Contatore Cumulativo Hardware/Firmware con Guardrail Temporali):**
  Legge i contatori cumulativi esposti dal firmware/driver (es. `nvmlDeviceGetTotalEnergyConsumption` su GPU NVIDIA, RAPL su CPU Linux, EMI su Windows). L'accumulo in millijoule avviene lato scheda/firmware, riducendo l'errore di discretizzazione da polling software rispetto all'integrazione $W \times \Delta t$; ciò non implica tuttavia "precisione metrologica assoluta", poiché il contatore NVML resta soggetto alla cadenza interna di aggiornamento e al campionamento *part-time* del sensore su finestre sub-secondarie (da cui la soglia conservativa $\Delta t_{\min} = 1.0\text{ s}$ adottata in CasualWatt).

### B. Filosofia Energetica: Consumo Lordo (Gross) vs Consumo Netto (Net)
- **L'Approccio di CodeCarbon (Lordo Totale):**
  Traccia tutto ciò che la GPU consuma mentre il tracciatore è attivo, includendo l'energia per l'algoritmo, l'idle di fondo (baseload) e i processi concorrenti nell'ambiente condiviso.
- **L'Approccio di CasualWatt (Isolamento Incrementale):**
  Tramite il protocollo `baseline-v2`, CasualWatt esegue finestre di quiete prima e dopo il workload per stimare la potenza basale ($P_{\text{idle}}$) e la relativa incertezza/deriva. Sottraendo $P_{\text{idle}} \times \Delta t$ dall'energia lorda, CasualWatt stima l'**Energia Incrementale Netta** (77.54 J nell'esempio su finestra di task mirata), pur restando soggetta a rumore residuo e variabilità di ambiente virtualizzato. Poiché i contatori hardware interni (NVML, RAPL, EMI) non dispongono di certificazione metrologica di fabbrica ISO/GUM $k=1$, il Quality Gate classifica come **Stabile / Valido** (`VALID`) le sessioni che rispettano i limiti operativi ($\text{CV} \le 10\%$, $\text{deriva} \le 15\%$, durata adeguata ed energia netta non negativa), documentando l'assenza di taratura GUM esterna a livello metodologico anziché invalidare ogni prova sana.

## 3. Matrice di Sintesi Comparativa

| Caratteristica Metrologica | CodeCarbon | CasualWatt | NVML Diretto (Cross-check stesso contatore) |
| :--- | :--- | :--- | :--- |
| **Sorgente Metrica** | Integrazione software periodica ($W \times \Delta t$) | Lettura contatore cumulativo hardware/firmware | Lettura diretta dello stesso contatore cumulativo NVML (non ground-truth indipendente) |
| **Risoluzione Temporale** | Bassa (secondi o decine di secondi di polling) | Limitata dalla cadenza del firmware/driver (guardrail $\Delta t_{\min} = 1.0\text{ s}$ su NVML) | Limitata dalla cadenza interna del firmware NVML (non realmente istantanea) |
| **Consumo Rilevato** | Solo Lordo | Lordo + Netto (con propagazione incertezza e Quality Gate) | Solo Lordo |
| **Sensibilità ai Transitori** | Scarsa su finestre brevi (dipende dal periodo di polling) | Buona su finestre $\ge 1\text{ s}$ (soggetta a campionamento *part-time* NVML sotto il secondo) | Equivalente sul lordo (accumulo firmware con gli stessi limiti sub-secondari) |
| **Caso d'Uso Ottimale** | Monitoraggio a lungo termine (ore/giorni) | Benchmarking comparativo di workload con isolamento incrementale e controllo qualità | Verifica di coerenza sul lordo rispetto al wrapper CasualWatt |

---

*Nota di ambiente:* **Scaphandre** e **PyJoules (CPU RAPL)** risultano inaccessibili nell'ambiente sandbox standard di Google Colab a causa delle restrizioni di sicurezza del kernel sui registri MSR e `/sys/class/powercap`, confermando la necessità di ambienti bare-metal o dedicati per il profiling completo CPU+GPU.
