# Bozze Tesi: Considerazioni Metodologiche e Risultati Benchmark Comparativo

## 1. Considerazioni Metodologiche per la Tesi
Dal benchmark energetico su GPU Tesla T4 emergono differenze strutturali chiave tra le varie metodologie analizzate:

### Metodo Nativo NVML (Hardware Lordo)
- **Pro:** Precisione assoluta al millisecondo garantita direttamente dal firmware della scheda grafica NVIDIA.
- **Contro:** Include anche il consumo di baseline (idle) della macchina virtuale di Colab, che falsa la reale impronta computazionale del modello LLM.

### CasualWatt (Metrologia Incrementale Netta)
- **Pro:** Sottrae in modo dinamico la baseline registrata prima dell'esecuzione dell'inferenza, isolando l'esatto contributo energetico del modello di Deep Learning (Joules netti). Include un Quality Gate statistico che certifica come **Stabile / Valido** (`VALID`) le sessioni con $\text{CV} \le 10\%$ e $\text{deriva} \le 15\%$ (documentando separatamente in tesi l'assenza di certificazione di fabbrica ISO/GUM $k=1$ per i contatori hardware interni).
- **Contro:** Sensibile alle micro-latenze se la durata dell'inferenza è inferiore a un secondo.

### CodeCarbon (Stima Software)
- **Pro:** Estremamente facile da integrare in qualsiasi pipeline di training o inferenza; converte direttamente l'energia in emissioni di CO2 equivalente in base al mix energetico geografico.
- **Contro:** Si basa su un campionamento temporale sporadico integrando la potenza istantanea, portando a scostamenti significativi rispetto all'integrale hardware cumulativo su task brevi.

### Stime Analitiche Cloud (EcoLogits / PUE)
- **Pro:** Offre una panoramica macroscopica del costo ecologico reale includendo il raffreddamento dei datacenter (PUE).
- **Contro:** Si tratta di moltiplicatori teorici non utili a comprendere l'efficienza algoritmica specifica dell'architettura neurale.

---

## 2. Risultati del Benchmark Comparativo (GPT-2 vs OPT-350m)

Il benchmark comparativo avanzato è stato completato con successo sulla GPU Tesla T4 di Google Colab, analizzando due modelli di Deep Learning (`gpt2` con 124M parametri e `facebook/opt-350m` con 350M parametri) utilizzando le diverse metodologie.

### Tabella Comparativa Finale dei Risultati
| Modello | Durata Inferenza (s) | NVML Diretto (J) [Lordo] | CasualWatt (J) [Netto] | CodeCarbon (J) [Stima] | Cloud Analytical (J) [PUE 1.15] |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **gpt2 (124M)** | ~1.13s | 39.16 J | 28.43 J | 0.00 J \* | 45.03 J |
| **opt-350m (350M)** | ~1.68s | 63.75 J | 47.79 J | 0.00 J \* | 73.31 J |

*\*Nota su CodeCarbon:* Poiché l'inferenza ha una durata ultra-breve (~1 secondo), l'EmissionsTracker di CodeCarbon non ha registrato variazioni significative (mostrando 0.0 J) a causa del suo intervallo di campionamento standard a livello software (fissato a `measure_power_secs=1`), che non riesce a catturare transitori rapidi. Questo evidenzia l'utilità di approcci ad alta risoluzione temporale.

---

## 3. Analisi Metodologica per la Tesi di Laurea

- **NVML Diretto (Nativo Hardware Lordo):**
  - *Principio:* Interroga direttamente i registri cumulativi del firmware della GPU in millijoule tramite `pynvml`.
  - *Analisi:* Fornisce un dato accurato ma lordo, includendo l'energia consumata dalla GPU in stato di idle (baseline del sistema) durante la finestra di esecuzione.

- **CasualWatt (Metrologia Incrementale Netta):**
  - *Principio:* Applica la tecnica della baseline subtraction, sottraendo dinamicamente il consumo idle (~9.5W su T4 in Colab) durante il tempo di calcolo e verificando la stabilità della sessione ($\text{CV} \le 10\%$, $\text{deriva} \le 15\%$).
  - *Analisi:* Isola l'impronta computazionale pura del modello. Nel benchmark, l'energia netta per l'inferenza scende da 39.16J a 28.43J per GPT-2 e da 63.75J a 47.79J per OPT-350m. L'eventuale assenza di taratura esterna GUM $k=1$ sui contatori interni viene trattata come proprietà strutturale del sensore documentata in sede metodologica, non come anomalia per singola misura.

- **CodeCarbon (Integrazione Software):**
  - *Principio:* Campiona periodicamente la potenza istantanea ed esegue un'integrazione numerica nel tempo.
  - *Analisi:* Ottimo per processi di training di lunga durata, ma del tutto inadeguato per misurare singole inferenze sub-secondarie o brevi (mostrando un valore nullo per via della latenza di polling).

- **Cloud Analytical / EcoLogits (Stima Infrastrutturale):**
  - *Principio:* Applica un moltiplicatore basato sul PUE (Power Usage Effectiveness) medio stimato del datacenter (es. 1.15x per Google Cloud Tier 3).
  - *Analisi:* Estende il confine del sistema includendo l'overhead dell'infrastruttura fisica (raffreddamento, perdite di trasformazione), fondamentale per un bilancio di sostenibilità macroscopico.
