Utilizzo una procedura di revisione guidata per esaminare il repository remoto, distinguendo difetti dimostrabili da semplici rischi o preferenze stilistiche.

Verifico gli strumenti di revisione disponibili e la raggiungibilità del repository prima di scaricarlo in una directory temporanea isolata.

OCR non è installato; non modifico l’ambiente globale e procedo con una revisione diretta dei sorgenti, dei test e degli artefatti di misura. Clono ora il ramo `main` in una directory temporanea separata.

Il repository è piccolo ma tocca aree critiche: provider hardware, baseline, gating, orchestrazione degli esperimenti, stima cloud e interfaccia web. Leggo prima i contratti e i test, poi eseguo le verifiche disponibili senza installare dipendenze globali.

La prima esecuzione dei test Python è fallita prima della raccolta perché il comando è stato lanciato dal worktree corrente, non dalla copia temporanea; ripeto con percorsi assoluti. Bun non è disponibile, quindi uso `npm` solo nella copia temporanea.

I 77 test Python passano. Eseguo ora type-check, build di produzione e i test TypeScript del server e dei contratti Python–TypeScript.

Anche i due script TypeScript sono stati invocati dal worktree sbagliato; li ripunto ai file assoluti della copia temporanea. Il probe hardware reale è già disponibile e mostra EMI attivo, GPU NVIDIA/AMD non disponibili su questo host.

I test di valutazione TypeScript passano quando eseguiti dalla directory corretta. Il test dei contratti Python–TypeScript rivela invece un problema reale di portabilità: invoca hard-coded `python3`, che su questo host Windows è un alias non eseguibile; modifico solo la copia temporanea per completare la verifica del resto del test.

La verifica completa ora arriva al server e fallisce su un caso concreto: `POST /api/cloud/estimate` non restituisce la stima Tier 2 attesa per `Llama-3.3-70B`. Indago sul registro modelli e sulla cascata dei tier per determinare se il difetto è nel test, nel endpoint o nei dati.

Il percorso del test mostra un difetto di portabilità nel server stesso: `runPythonCloudEstimate()` invoca rigidamente `python3`, mentre il test Windows è stato reso eseguibile solo modificando il proprio interprete, non quello del server. Verifico separatamente che il modello sia riconosciuto e che il fallimento nasca dall’avvio del processo.

La causa del test è confermata: il server restituisce HTTP 500 con `spawn python3 EACCES`; la stessa stima eseguita direttamente con Python produce correttamente Tier 2. Proseguo ora la revisione per aree indipendenti — acquisizione e baseline, estimator e incertezza, server e interfaccia — richiedendo soltanto difetti verificabili con righe precise.

Mentre le revisioni di dettaglio procedono, raccolgo evidenze riproducibili su test, build e configurazione CI, senza sovrappormi ai moduli assegnati agli agenti.

È emerso un secondo difetto verificabile nel packaging: il progetto dichiara compatibilità con Python ≥3.10, ma importa `enum.StrEnum`, disponibile soltanto da Python 3.11. La CI prova solo Python 3.12, quindi non rileva l’incompatibilità.

L’agente assegnato alla misura non si è avviato per un limite del modello disponibile; rilancio quell’area con un revisore specializzato, mantenendo la revisione in sola lettura.

La verifica del packaging conferma che Python 3.10 non è installato su questo host, ma il requisito minimo dichiarato è già incompatibile per costruzione: `StrEnum` richiede Python 3.11. Proseguo intanto con artefatti e documentazione, senza sovrappormi alle revisioni di misura e server.

Il difetto di aggregazione è confermato nel codice; ora lo riduco a un caso minimo riproducibile e verifico gli ultimi contratti metrici prima di consolidare la revisione.

Il caso minimo riproduce un errore sostanziale: due righe corrette, ma solo una con energia disponibile, producono comunque ECPC = 140 J; inoltre il riepilogo dichiara `gross_cpu_package` mentre la media netta è 180 J, superiore alla media lorda di 150 J.

La selezione NVML è confermata: il percorso Linux costruisce la fonte senza passare la durata della finestra, quindi usa il contatore cumulativo anche per misure sub-secondo. Verifico ora l’effetto sul gate e la gestione delle letture invariate.

La revisione della baseline ha individuato un secondo problema nel gate: l’incertezza mancante può saltare il controllo del rapporto segnale/rumore. Sto verificando questo caso insieme alla possibile perdita del significato dell’incertezza durante l’esportazione JSON.

Il caso minimo conferma che il gate può restituire `VALID` senza incertezza, senza analisi della baseline e anche con soglie `NaN`; il difetto non resta quindi soltanto teorico. Proseguo con la verifica degli endpoint e degli aggregatori, per distinguere nel rapporto i difetti dimostrati dai semplici rischi.

L’aggregazione delle fasi include effettivamente energie di segmenti `INCONCLUSIVE`; sto completando le prove sul budget parziale e sulla conservazione dei dati esportati.

# Revisione di `SystemOutlier/caasualwattv2`

Ho analizzato il ramo `main` al commit **`5e916c93bdde23fe60442e8e1ef9ab50386ba0f8`**. La revisione è stata eseguita sul clone temporaneo, senza modificare il repository remoto né eseguire commit o push.

**Giudizio sintetico:** il progetto presenta un’architettura ambiziosa e diversi controlli metrologici realmente implementati, ma non è ancora affidabile per pubblicare misure comparative. I problemi principali non sono nel calcolo statistico elementare: riguardano la promozione di risultati incompleti a `VALID`, la perdita di provenienza durante l’esportazione, l’aggregazione di basi energetiche diverse e l’esposizione di endpoint privilegiati.

---

## 1. Difetti ad alta priorità

### 1. Il gate può dichiarare `VALID` senza incertezza, senza analisi della baseline e con soglie `NaN`

Il gate omette i controlli su SNR, deriva e CV quando i dati necessari mancano. Inoltre `MetrologicalGateConfig` non verifica che le soglie siano finite.

Un caso minimo eseguito direttamente ha prodotto

```text
NO_UNCERTAINTY_NO_BASELINE_ANALYSIS
QualityAssessment(
    verdict=<QualityVerdict.VALID: 'valid'>,
    snr=None,
    drift_percent=None,
    cv_percent=None,
    reasons=(),
    raw_status=<RawQualityStatus.VALID: 'VALID'>
)
```

Lo stesso esito è stato ottenuto configurando tutte le soglie a `NaN`.

**Ancoraggi:**

- [gating.py:18-52](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/gating.py#L18)
- [gating.py:227-349](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/gating.py#L227)

**Conseguenza:** l’assenza di evidenza viene trattata come assenza di problemi. Una misura priva di incertezza utilizzabile può essere presentata come metrologicamente valida.

---

### 2. Un’incertezza parziale viene esportata come fosse un’incertezza totale

`MeasurementService` calcola separatamente

- un’incertezza scalare mediante il propagatore legacy;
- un budget duale, che può dichiarare entrambi i totali mancanti.

Quando manca l’incertezza lorda ma è presente quella della baseline, `incremental_energy.uncertainty_j` contiene soltanto il contributo della baseline. Il gate utilizza quel valore per calcolare SNR, mentre i totali GUM e conservativo possono essere contemporaneamente `None`.

**Ancoraggi:**

- [service.py:303-386](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/measurement/service.py#L303)
- [gating.py:189-207](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/gating.py#L189)
- [gating.py:55-186](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/gating.py#L55)

**Conseguenza:** una componente parziale può influenzare il verdetto di qualità come se rappresentasse l’incertezza completa della differenza energetica.

---

### 3. La serializzazione perde i campi che qualificano l’incertezza

`EnergyQuantity` possiede

- `uncertainty_semantics`;
- `coverage_factor_k`;
- `qualified_for_gum`;
- `standard_uncertainty_j`;
- `conservative_bound_j`;
- i tre campi `partial_*`.

`MeasurementResult.as_dict()` esporta soltanto `uncertainty_j`, insieme a energia, metodo, dominio, ingressi e note.

La prova diretta su un risultato con budget parziale ha restituito

```text
SERIALIZED_INCREMENTAL_KEYS
['domain', 'inputs', 'joules', 'kind', 'method', 'notes', 'uncertainty_j']
```

Anche la baseline serializzata perde `standard_uncertainty_w`, `conservative_bound_w`, `uncertainty_semantics`, `standard_uncertainty_reason` e `estimator_se_autocorrelation_accounted`.

**Ancoraggi:**

- [domain.py:139-175](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/domain.py#L139)
- [domain.py:587-599](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/domain.py#L587)
- [domain.py:690-700](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/domain.py#L690)

**Conseguenza:** un consumatore esterno non può ricostruire se l’incertezza sia totale, parziale, GUM o soltanto un bound conservativo. La distinzione resta soltanto nel modello Python interno.

---

### 4. L’aggregatore della tesi mescola basi energetiche e insiemi diversi

`_aggregate_group()`

- attribuisce al riepilogo la base della prima riga;
- calcola la media netta soltanto sulle righe che possiedono energia netta;
- calcola ECPC usando tutta l’energia disponibile, anche se alcune risposte corrette non hanno energia;
- calcola J/token come media di rapporti riga per riga.

Il caso minimo riprodotto era

| Riga | Energia lorda | Energia netta | Corretta | Token |
| ---- | -------------:| -------------:| --------:| -----:|
| A    | 100 J         | assente       | sì       | 10    |
| B    | 200 J         | 180 J         | sì       | 10    |

Output effettivo

```text
energy_basis gross_cpu_package
gross_energy_mean_j 150.0
net_or_modelled_energy_mean_j 180.0
energy_per_token_mean_j 14.0
ecpc_verifiable_j 140.0
```

La media netta supera la media lorda perché gli insiemi non coincidono. Il riepilogo è etichettato come interamente lordo, ma contiene anche valori netti.

**Ancoraggi:**

- [run_thesis_benchmark.py:897-943](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/scripts/run_thesis_benchmark.py#L897)
- [run_thesis_benchmark.py:955-1010](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/scripts/run_thesis_benchmark.py#L955)

Il difetto è osservabile anche nell’artefatto pubblico [thesis_benchmark_20261206_001021_00dabc61.json](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/public/assets/aistudio/thesis_benchmark_20261206_001021_00dabc61.json), dove convivono `energy_basis="gross_cpu_package"` e una media netta non nulla.

---

### 5. L’aggregazione delle fasi include segmenti non validi o non conclusivi

`_phase_energy()` somma i segmenti in base alla sola disponibilità numerica, senza controllare `quality`.

La prova con una fase NVML di 100 ms ha prodotto

```text
unattributed_gap  100 ms   1.0 J   INCONCLUSIVE
decode            100 ms   1.0 J   INCONCLUSIVE
unattributed_gap  800 ms   9.0 J   QUALIFIED
marginal_inference_energy_j = 0.0 J
```

Un secondo caso, con un segmento a energia lorda negativa, ha prodotto

```text
unattributed_gap  -1.0 J   UNAVAILABLE
decode             3.0 J   INCONCLUSIVE
unattributed_gap   9.0 J   QUALIFIED
marginal_inference_energy_j = 2.0 J
conservation_verified = True
```

`conservation_verified` certifica soltanto la chiusura aritmetica delle somme, non la validità metrologica dei segmenti.

**Ancoraggi:**

- [phases.py:453-481](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/measurement/phases.py#L453)
- [phases.py:552-582](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/measurement/phases.py#L552)

Inoltre `prefill_j_per_input_token` e `decode_j_per_output_token` utilizzano soltanto il primo segmento disponibile, ignorando gli eventuali segmenti successivi.

---

### 6. Le letture cumulative non rilevano un registro hardware fermo

Il sampler accetta energia cumulata invariata. Il controllo riguarda soltanto il clock host e il segno del delta.

Lo stesso problema è presente in

- EMI: accetta `ts_100ns == ultimo_timestamp`;
- AMD SMI: il backend restituisce il timestamp device, ma `_GpuBoardEnergySource.read()` lo scarta;
- NVML: non viene conservato alcun timestamp del contatore.

**Ancoraggi:**

- [acquisition.py:24-89](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/acquisition.py#L24)
- [windows_emi.py:449-503](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/windows_emi.py#L449)
- [gpu.py:155-166](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/gpu.py#L155)
- [gpu.py:232-269](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/gpu.py#L232)

**Conseguenza:** due letture dello stesso record, separate da un clock host avanzato, possono essere interpretate come una finestra con potenza media nulla.

---

### 7. Il fallback Linux da RAPL a NVML cambia dominio senza un contratto esplicito

Se RAPL non è disponibile, la factory apre implicitamente la GPU NVIDIA all’indice 0 e restituisce una source GPU.

Problemi connessi

- selezione implicita della GPU 0;
- cambiamento di dominio da CPU package a GPU board;
- mancato passaggio di `expected_window_s`;
- eccezioni NVML soppresse silenziosamente;
- `probe_capabilities()` costruisce anch’esso NVML con indice implicito 0.

**Ancoraggi:**

- [factory.py:33-60](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/factory.py#L33)
- [factory.py:63-85](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/factory.py#L63)
- [gpu.py:281-405](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/gpu.py#L281)

Poiché `expected_window_s` vale 1,0 per default, una finestra sub-secondo può selezionare il contatore cumulativo anche quando la modalità integrale sarebbe più appropriata.

---

### 8. DCGM può dichiararsi disponibile pur avendo letture stub

`NvidiaDcgmBackend` si considera disponibile dopo l’apertura dell’handle, ma

- `read_energy_mj()` restituisce sempre `None`;
- `read_power_w()` restituisce sempre `None`.

`NvidiaDcgmEnergySource.selected_mode` considera il sampler disponibile perché il metodo è `callable` e il backend è disponibile.

**Ancoraggi:**

- [gpu_secondary.py:220-253](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/gpu_secondary.py#L220)
- [gpu_secondary.py:264-345](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/gpu_secondary.py#L264)

**Conseguenza:** la capability matrix può annunciare una capacità che non produce alcun numero.

---

### 9. Il cold-load Ollama non garantisce un caricamento a freddo

La fase `cold_load` esegue un’inferenza completa, ma non scarica preventivamente il modello né verifica che non fosse già residente.

**Ancoraggi:**

- [experiment.py:333-362](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/measurement/experiment.py#L333)
- [experiment.py:381-430](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/measurement/experiment.py#L381)

**Conseguenza:** il caricamento a freddo può essere confuso con un’inferenza warm, rendendo non confrontabili i costi di lifecycle.

---

### 10. Il confronto appaiato cambia silenziosamente base energetica

La costruzione delle osservazioni usa

```python
getattr(res, config.energy_basis, None) or res.gross_energy
```

Quindi

- un’energia incrementale mancante viene sostituita dalla lorda;
- le energie incrementali negative vengono escluse;
- il confronto può contenere basi eterogenee;
- le osservazioni firmate legittime vengono perse.

**Ancoraggio:** [experiment.py:545-546](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/measurement/experiment.py#L545).

---

### 11. Il frontend fabrica campioni cloud grezzi a partire dalla potenza idle locale

Per una richiesta cloud vengono creati due `rawSamples` con

```typescript
watts: hardware.idleWatts
```

Non sono letture del server remoto. In assenza di energie di fase, il phase breakdown introduce inoltre una ripartizione fissa 22%/78%.

**Ancoraggi:**

- [ollamaService.ts:1089-1111](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/src/services/ollamaService.ts#L1089)
- [ollamaService.ts:1211-1225](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/src/services/ollamaService.ts#L1211)
- [RunHistory.tsx:111-120](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/src/components/RunHistory.tsx#L111)

**Conseguenza:** valori sintetici acquistano l’apparenza di osservazioni grezze e possono essere esportati come `raw_sample`.

---

### 12. La sandbox Python non è un isolamento di sicurezza

L’endpoint di valutazione esegue codice candidato dentro il processo server. Su Windows i limiti `resource` non sono disponibili e vengono ignorati. Il blocco di alcuni moduli lascia disponibili `os`, `sys`, `builtins`, `pathlib` e `open()`.

L’esecuzione, inoltre, usa rigidamente `python3` e un PATH Unix.

**Ancoraggi:**

- [server.ts:1880-1924](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L1880)
- [server.ts:1937-2051](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L1937)

Questo meccanismo non deve essere considerato una sandbox per codice non fidato.

---

### 13. Il binding in cloud/container espone endpoint senza autenticazione

In container o cloud il server sceglie automaticamente `0.0.0.0`. Non esiste autenticazione globale per

- `/api/cloud/generate`;
- `/api/cloud/generate-stream`;
- `/api/evaluate/code`;
- `/api/results`.

Esiste un controllo reale `isStrictLocalDesktopRequest()`, ma viene applicato soltanto a `/api/cloud/open-env`.

**Ancoraggi:**

- [server.ts:298-352](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L298)
- [server.ts:1783-1787](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L1783)
- [server.ts:2331-2402](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L2331)
- [server.ts:2595-2817](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L2595)
- [server.ts:2819-2934](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L2819)

**Conseguenza:** se il servizio è raggiungibile, un client non autorizzato può consumare le credenziali cloud dell’operatore, invocare il percorso di esecuzione Python e leggere o sovrascrivere risultati.

Il path traversal sugli identificativi dei risultati è invece bloccato correttamente da [server.ts:220-241](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L220).

---

### 14. Il bridge HTTP accetta CORS arbitrario e private-network requests

Il bridge Python

- usa `Access-Control-Allow-Origin: *`;
- abilita `Access-Control-Allow-Private-Network: true`;
- non limita la dimensione del body;
- non applica autenticazione agli endpoint di sessione e risultati.

**Ancoraggio:** [http_server.py:688-827](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/bridge/http_server.py#L688).

Anche [vite.config.ts:27-35](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/vite.config.ts#L27) imposta `allowedHosts: true`, eliminando una difesa contro Host arbitrari durante lo sviluppo.

---

## 2. Ulteriori difetti confermati

| Ambito     | Difetto                                                                                                                                                                  | Ancoraggio                                                                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows    | `/api/cloud/estimate` fallisce con `spawn python3 EACCES`; la stima Python diretta funziona                                                                              | [server.ts:2529](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L2529)                                                                                                                                                                                                   |
| Windows    | Anche la sandbox Python non è Windows-safe                                                                                                                               | [server.ts:2042-2051](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/server.ts#L2042)                                                                                                                                                                                              |
| Test       | `test_server_and_contracts.ts` assume `python3` e `node_modules/.bin/tsx`, non portabili su Windows                                                                      | [test_server_and_contracts.ts](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/scripts/test_server_and_contracts.ts)                                                                                                                                                                |
| CI         | Il job Windows esegue solo unittest Python e probe EMI, non i test server/TypeScript                                                                                     | [ci.yml](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/.github/workflows/ci.yml)                                                                                                                                                                                                  |
| Packaging  | `requires-python = ">=3.10"`, ma il core importa `StrEnum`, disponibile dalla 3.11                                                                                       | [pyproject.toml](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/pyproject.toml), [domain.py:9](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/domain.py#L9)                                              |
| Versioni   | Package `2.0.0`, `__version__ = "2.0.0a1"`, documentazione MAEF `4.1.0`                                                                                                  | [pyproject.toml](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/pyproject.toml), [__init__.py:61](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/__init__.py#L61)                                        |
| RAPL       | Qualsiasi decremento viene interpretato come wrap se `max_uj` è noto, anche quando potrebbe essere un reset                                                              | [linux_rapl.py:106-120](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/providers/linux_rapl.py#L106)                                                                                                                                                |
| Quiescenza | `quiet_ready=True` è possibile con AC sconosciuto, CPU non misurabile e piano energetico non verificato                                                                  | [quiescence.py:133-178](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/quiescence.py#L133)                                                                                                                                                 |
| Recorder   | `stop()` attende il thread solo 2 secondi e può restituire una tupla mentre il thread continua a mutare i campioni                                                       | [acquisition.py:263-327](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/acquisition.py#L263)                                                                                                                                               |
| Baseline   | La deriva pre/post viene convertita in Type B rettangolare tramite `sqrt(3)`, mentre `gating.py` vieta di dedurre automaticamente la rettangolarità dai semi-range P4.12 | [baseline.py:596-598](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/baseline.py#L596), [gating.py:38-52](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/protocol/gating.py#L38) |
| Statistica | `PARTIALLY_CORRECT` non entra nei denominatori dell’accuratezza, ma i suoi record possono entrare nel calcolo energetico                                                 | [records.py:931-969](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/evaluation/records.py#L931)                                                                                                                                                     |
| Statistica | Confidence diverse da 0,90/0,95/0,99 usano silenziosamente il z del 95%                                                                                                  | [records.py:168-188](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/evaluation/records.py#L168)                                                                                                                                                     |
| Cloud      | Il lookup empirico non verifica quantization, batch policy o calibration scope                                                                                           | [cloud_registry.py:469-487](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/estimators/cloud_registry.py#L469)                                                                                                                                       |
| Cloud      | Il resolver accetta alias come suffisso non delimitato: `xllama-3.3-70b` viene risolto a Llama-3.3-70B                                                                   | [cloud_registry.py:453-466](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/estimators/cloud_registry.py#L453)                                                                                                                                       |
| Cloud      | Il Roofline usa sempre il picco BF16, anche per DeepSeek-V3 registrato come FP8                                                                                          | [roofline_analytical.py:179-182](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/estimators/roofline_analytical.py#L179)                                                                                                                             |
| Cloud      | Per Llama-3.3-70B BF16 su H100 80 GB il calcolo produce TP=3, senza verificare divisibilità di attention head e KV head                                                  | [roofline_analytical.py:427-440](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/estimators/roofline_analytical.py#L427)                                                                                                                             |
| EcoLogits  | `prompt_tokens` compare nella provenienza ma non viene passato al backend                                                                                                | [ecologits.py:132-143](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/estimators/ecologits.py#L132)                                                                                                                                                 |
| Export     | Il CSV può trasformare un profilo network sconosciuto in default `volume_based`/`user_supplied`                                                                          | [export.py:129-209](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/casualwatt_core/src/casualwatt/storage/export.py#L129)                                                                                                                                                          |

---

## 3. Documentazione metrologica da correggere

Due documenti richiedono una revisione prima di essere usati a supporto della tesi.

### Confronto NVML–CasualWatt

Il documento afferma che i contatori cumulativi “garantiscono precisione metrologica assoluta” e presenta NVML come controllo indipendente. CasualWatt e NVML leggono però lo stesso contatore GPU: il loro accordo è coerenza di implementazione, non validazione indipendente della scala.

Sono inoltre attribuite al cumulative una risoluzione “istantanea” e la cattura di ogni micro-picco senza evidenza sperimentale.

**Ancoraggio:** [Analisi_Comparativa_CodeCarbon_vs_CasualWatt.md:6-36](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/docs/Analisi_Comparativa_CodeCarbon_vs_CasualWatt.md#L6).

### Analisi metodologica NVML

Il documento descrive deviazioni e scarti come “certificazione” di affidabilità e afferma che i gate renderebbero bassa la sensibilità ambientale. Un gate può rifiutare una misura instabile, ma non elimina il bias residuo.

**Ancoraggio:** [Analisi_Metodologica_NVML_vs_CasualWatt.md:3-50](file:///C:/Users/Massimo/AppData/Local/Temp/caasualwattv2-review-a8c51264/docs/Analisi_Metodologica_NVML_vs_CasualWatt.md#L3).

---

## 4. Verifiche eseguite

Sul clone temporaneo

```text
PYTHONPATH=casualwatt_core/src python -B -m unittest discover \
  -s casualwatt_core/tests -v

Ran 77 tests in 3.706s
OK
```

È comparso un `ResourceWarning` non bloccante in `test_bridge_http`, relativo a una risposta HTTP 404 non chiusa esplicitamente.

Verifiche TypeScript completate

```text
npm run lint       → superato
npm run build      → superato, 2258 moduli
```

Warning di build

```text
bundle JS: 883.83 kB
soglia consigliata: 500 kB
```

Altri test

- `scripts/test_evaluation_methods.ts`: gruppi 1–19 superati;
- `scripts/test_server_and_contracts.ts`: sezioni 1.1–1.13 e 2.1–2.3 superate dopo adattamenti temporanei per Windows;
- caso 2.3b: fallimento del server cloud confermato come `spawn python3 EACCES`.

Probe hardware reale

- CPU package EMI: disponibile, `emi-counter`, pWh, risoluzione `3.6e-09 J`;
- NVML: libreria condivisa assente;
- DCGM: `pydcgm` assente;
- AMD SMI: `amdsmi` assente;
- AMDGPU hwmon: non disponibile;
- AMD ADL: DLL non trovate.

**Limite della verifica:** non è stato possibile collaudare i backend GPU reali. Non è stato eseguito Python 3.10, perché assente sul computer. Il test server è stato eseguito con dipendenze risolte tramite npm, non con `bun.lock`.

Nel clone temporaneo sono presenti soltanto

```text
M  scripts/test_server_and_contracts.ts
?? package-lock.json
```

Sono modifiche locali di diagnostica Windows; il repository remoto non è stato alterato.

---

## 5. Priorità di intervento consigliate

1. **Rendere fail-closed il gate:** incertezza mancante, baseline non analizzata o soglie non finite non devono produrre `VALID`.
2. **Ripristinare la conservazione della provenienza:** esportare tutti i campi del budget duale e separare esplicitamente totale, parziale e non qualificato.
3. **Correggere gli aggregatori:** una sola base energetica per riepilogo, denominatori completi per ECPC e J/token calcolati come rapporto delle somme.
4. **Escludere i segmenti non validi dalle metriche di fase**, oppure propagarne esplicitamente lo stato fino al riepilogo.
5. **Proteggere il server:** autenticazione, binding loopback predefinito anche nei container e rimozione della sandbox Python interna.
6. **Rendere Windows una piattaforma verificata:** Python selezionabile, avvio di `tsx` portabile e test server/TypeScript nella CI Windows.
7. **Rivedere i documenti NVML e gli artefatti benchmark**, eliminando claims di precisione assoluta e validazione indipendente non dimostrati.

**Conclusione:** il codice contiene buoni elementi contrattuali, in particolare la conservazione dell’energia incrementale firmata e la separazione dei domini. Tuttavia i difetti sopra indicati possono alterare il significato scientifico dei risultati pubblicati. Le configurazioni e gli artefatti generati prima delle correzioni andrebbero trattati come storia datata, non come risultati da riutilizzare nelle metriche definitive.
