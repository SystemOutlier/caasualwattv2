# Glossario — Tesi CasualWatt & NCAS

> **Coordinamento editoriale:** Versione Markdown speculare al modulo LaTeX `/docs/Glossario_Tesi_CasualWatt_NCAS.tex` (integrabile nel documento principale della tesi tramite `\input{Glossario_Tesi_CasualWatt_NCAS}` ed esteso nei capitoli definitivi e nella relazione NCAS). Le definizioni delle metriche, dei test statistici, delle tecnologie e degli stati operativi (`VALID`, `UNCERTAIN`, `UNAVAILABLE`) sono allineate all'effettivo utilizzo nei capitoli sperimentali e alle regole implementate in `casualwatt_core` e `mudilabService.ts`.

---

## 1. Intelligenza artificiale e valutazione dei modelli

**Benchmark** — Insieme organizzato di prove, domande o compiti utilizzato per valutare e confrontare le prestazioni di modelli o sistemi secondo criteri definiti. *(Nella tesi: suite deterministica **MAEF v1.0.1** per CasualWatt e suite causale **NCAS** su reti bayesiane `.bif` — *Insurance*, *Asia*, *Sachs* — e relative gemelle perturbate.)*

**GGUF** — Formato binario di serializzazione per pesi quantizzati di modelli linguistici, progettato per caricamento rapido ed esecuzione su CPU/GPU tramite `llama.cpp` e runtime derivati. *(Nella tesi caratterizza i profili locali quantizzati `Q4_K_M`, `Q6_K`, `Q8_0` su `Ollama` e `llama-server`.)*

**Ground truth (riferimento di verità)** — Risposta o risultato di riferimento considerato corretto e utilizzato per valutare l'output di un modello. Deve essere definito o verificato con criteri affidabili. *(In MAEF: risposte esatte deterministiche o rubriche calibrate; in NCAS: valore probabilistico o causale esatto calcolato da `mudilab-oracle/2.3.0` con tolleranza numerica `0,0005` e certificazione incrociata indipendente a 4 motori: `Exact-VE`, Enum+LP, `pgmpy`, `pyAgrum`.)*

**Held-out test set (insieme di test indipendente)** — Parte dei dati mantenuta separata dallo sviluppo e dalla regolazione del sistema, utilizzata per la valutazione finale. Serve a ridurre il rischio che le scelte di sviluppo siano adattate alle domande del test. *(Nella campagna confermativa NCAS corrisponde ai `32` task `--split held-out` — `16` *Insurance*, `8` *Asia*, `8` *Sachs* — mai impiegati durante sviluppo, prompt engineering o taratura delle strategie.)*

**Inference (inferenza)** — Fase in cui un modello già addestrato elabora un input e produce un output. Nel caso di un LLM, comprende la generazione della risposta a partire dal prompt. *(Nella profilazione CasualWatt è scomposta in `prefill` — elaborazione parallela del prompt — e `decode` — generazione autoregressiva dei token.)*

**LLM — Large Language Model** — Modello linguistico di grandi dimensioni, addestrato su ampie quantità di dati per svolgere compiti di comprensione e generazione del linguaggio naturale. *(Nella tesi: modelli di riferimento valutati separatamente nel dominio `cloud_server`, es. `Nemotron 3.5 Super 120B MoE`, `command-a-03-2025`, `gpt-4o-mini`, `gemini-3.5-flash-lite`.)*

**MoE — Mixture of Experts** — Architettura nella quale una rete di instradamento seleziona, per ciascun input o token, alcuni sotto-modelli specializzati denominati esperti. È utile distinguere il numero totale di parametri da quello dei parametri attivi durante l'elaborazione. *(Nel modello analitico **Roofline Tier-2** di CasualWatt, i modelli MoE quali `Nemotron 3.5 Super 120B MoE` o `Qwen3-30B-A3B` vengono caratterizzati distinguendo `active_params_b` da `total_params_b` per il calcolo di FLOPs e traffico HBM.)*

**Oracle (oracolo)** — Componente o sistema di riferimento formale che produce o verifica il risultato esatto atteso per ciascun quesito di prova. *(In NCAS implementato in `mudilab-oracle/2.3.0` su reti `.bif` con contrasto controfattuale non binario Li–Pearl 2024 e certificazione indipendente a 4 motori.)*

**Overthinking (sovra-ragionamento)** — Tendenza di alcuni modelli linguistici, soprattutto di grandi dimensioni o addestrati al ragionamento esteso, a generare catene di pensiero prolisse e ridondanti anche per quesiti formali risolvibili con pochi token strutturati. *(Evidenziato in NCAS sui controfattuali: `Nemotron 3.5 Super 120B MoE` consuma `8.983,3 J/query` contro `558,6 J/query` di `Qwen3.5:4b` in locale, rapporto `16,1×`.)*

**Prefill / Decode (fasi dell'inferenza)** — Le due fasi operative dell'inferenza autoregressiva nei *Transformer*: il `prefill` elabora in parallelo i token di input/prompt (tipicamente *compute-bound*) fino alla produzione del primo token (`TTFT`), mentre il `decode` genera sequenzialmente i token di output (tipicamente *memory-bandwidth-bound*). *(Profilate separatamente sia per potenza sia per `throughput` in CasualWatt.)*

**Prompt** — Testo o insieme di istruzioni forniti al modello come input per guidarne la risposta. *(Nella pipeline `B5` di NCAS impiega un prefisso statico deterministico allineato alla **KV-cache**, riducendo il consumo di `prefill` nelle query successive.)*

**Quantization (quantizzazione)** — Tecnica che riduce la precisione numerica con cui sono rappresentati i parametri del modello, per esempio passando da 16 bit a 8 o 4 bit. Può ridurre memoria e costo computazionale, con possibili effetti sulla qualità delle risposte. *(Profili GGUF valutati localmente nella tesi: `Q4_K_M`, `Q6_K`, `Q8_0`.)*

**Semantic Grounding (grounding semantico)** — Processo di ancoraggio tra le espressioni in linguaggio naturale di un quesito e gli identificatori formali, le variabili e gli stati ammessi di un modello o grafo di dominio. *(Nella separazione neuro-simbolica di NCAS costituisce la fase cognitiva affidata all'SLM prima del calcolo deterministico esatto.)*

**SLM — Small Language Model** — Modello linguistico di dimensioni relativamente contenute, progettato per richiedere meno risorse rispetto ai modelli più grandi. Non esiste una soglia dimensionale universalmente condivisa: eventuali limiti in numero di parametri devono essere dichiarati come convenzioni dello studio. *(Convenzione operativa della tesi: modelli locali compatti da `0,6B` a `4B` parametri eseguibili su workstation consumer/CPU, tra cui `Qwen3.5:4b` `Q4_K_M`, `Qwen3-0.6B-Q6_K`, `Qwen2.5-1.5B` e `Nemotron-3-Nano-4B`.)*

**Token** — Unità elementare in cui il modello suddivide il testo durante l'elaborazione. Un token può corrispondere a una parola, a una parte di parola o a un simbolo. *(Tracciati separatamente in `inputTokens` per il prompt/prefill e `outputTokens` per la fase di generazione.)*

---

## 2. Metriche di accuratezza, prestazioni ed efficienza

**Accuracy (accuratezza)** — Proporzione di risposte corrette rispetto al numero totale di quesiti valutati. Si calcola come numero di risposte corrette diviso numero totale di quesiti. *(Riportata nei capitoli sperimentali sempre con denominatore esplicito, es. `32/32 = 100,0%` su `Ollama B5` `held-out`, accompagnata dall'intervallo di confidenza di Wilson al `95%`.)*

**Cost per Correct Answer (costo per risposta corretta)** — Quantità di risorse necessarie per ottenere una risposta corretta. Nel confronto energetico può essere espressa in joule per risposta corretta. *(Nella formulazione sperimentale della tesi coincide con la metrica **ECPC** in $\text{J}/\text{risposta corretta}$, contabilizzando al numeratore l'energia complessiva di tutte le prove, inclusi gli errori.)*

**Dual-ECPC (`Strict` & `Available-Subset`)** — Schema valutativo introdotto in **MAEF v1.0.1** per evitare confronti distorti da misure mancanti: affianca l'`ECPC Strict` (applicabile solo quando la copertura energetica verificabile è del `100%`) all'`ECPC Available-Subset` (calcolato sul sottoinsieme energeticamente verificabile soltanto se la copertura è almeno dell'`80%`, dichiarando sempre il rapporto `verified/total`), mantenendo separato l'indicatore diagnostico $\bar{E}_{\text{correct}}$.

**ECPC — Energy Cost per Correct Answer** — Metrica *quality-adjusted* primaria della tesi: rapporto tra energia totale consumata su tutte le prove (incluse quelle errate) e numero di risposte corrette ($\text{ECPC} = \frac{\sum_{i=1}^{N} E_i}{N_{\text{corrette}}} = \frac{\bar{E}_{\text{query}}}{\text{Accuratezza}}$, in $\text{J}/\text{risposta corretta}$). *(Coincide operativamente con **Energy per Correct Answer** ed è distinta da $\bar{E}_{\text{correct}}$, che media la sola energia delle risposte esatte.)*

**EDP — Energy-Delay Product** — Prodotto tra energia consumata e latenza di elaborazione ($\text{EDP} = E \cdot \Delta t$, espresso in $\text{J}\cdot\text{s}$; variante quadratica $\text{ED}^2\text{P} = E \cdot \Delta t^2$), utilizzato per valutare congiuntamente efficienza energetica e rapidità di risposta. *(Impiegato nei confronti CPU vs GPU NVIDIA T4 e nei benchmark TokenPowerBench: su `Qwen3-0.6B` la T4 riduce l'EDP di `11,9×` rispetto a Windows CPU.)*

**Energy per Request (energia per richiesta)** — Energia consumata durante l'elaborazione di una singola richiesta, espressa in joule per richiesta. *(Distinta sistematicamente in **energia lorda** $E_{\text{gross}}$ ed **energia incrementale** $E_{\text{inc}}$ al netto della baseline idle `baseline-v2`.)*

**Energy per Correct Answer (energia per risposta corretta)** — Energia totale attribuita alle inferenze divisa per il numero di risposte corrette. Esprime il costo energetico necessario a ottenere un risultato corretto. *(Vedi **ECPC** e schema **Dual-ECPC**.)*

**Energy Efficiency (efficienza energetica)** — Rapporto tra risultati corretti ed energia utilizzata. Nel protocollo può essere espresso come numero di risposte corrette per joule. *(Grandezza reciproca dell'ECPC: $\text{Accuratezza} / \bar{E}_{\text{query}}$.)*

**Energy per Token ($e_{\text{tok,tot}}$ / $e_{\text{tok,out}}$ / $E_{\text{tok,corr}}$)** — Rapporto tra energia consumata e numero di token elaborati, disambiguato in CasualWatt tra energia per token totale ($e_{\text{tok,tot}}$, su input + output), energia per token generato ($e_{\text{tok,out}}$) ed energia per token utile su risposte verificate ($E_{\text{tok,corr}}$).

**Exact Match (corrispondenza esatta)** — Metrica che considera corretta una risposta soltanto quando coincide con il riferimento atteso, dopo le eventuali operazioni di normalizzazione definite dal protocollo. *(Utilizzata nei task deterministici della suite MAEF `clean-room` — modalità `exact_match` / `json_exact_matched` — e, con tolleranza numerica unificata `0,0005`, nel confronto delle probabilità causali in `mudilab-oracle/2.3.0`.)*

**F1-score** — Media armonica di *precision* e *recall*. È utilizzata soprattutto nei compiti di classificazione ed estrazione quando occorre considerare contemporaneamente falsi positivi e falsi negativi. *(Nella piattaforma CasualWatt è impiegata anche come **Macro F1 a 3 classi** nella validazione di calibrazione del giudice semantico rispetto alle annotazioni umane, con soglia minima operativa `0,82`.)*

**Instruction Compliance (rispetto delle istruzioni)** — Percentuale di risposte che rispettano le istruzioni e i vincoli specificati nel prompt. *(Verificata automaticamente nei formati JSON/regex di MAEF e, in NCAS, attraverso la decodifica vincolata da grammatica formale e il verificatore simbolico a 8 invarianti.)*

**Latency (latenza)** — Tempo che intercorre tra l'avvio di una richiesta e il completamento della risposta. Può essere espresso in millisecondi o secondi. *(Misurata end-to-end includendo prefisso, inferenza ed eventuale micro-repair.)*

**Memory Peak (memoria di picco)** — Quantità massima di memoria occupata durante l'esecuzione di un modello o di un processo, generalmente espressa in MB o GB. *(Picco RAM o VRAM allocato per pesi quantizzati e KV-cache durante l'inferenza.)*

**MFU / MBU — Model FLOPs / Memory Bandwidth Utilization** — Indici adimensionali di utilizzo hardware che rappresentano la frazione della capacità di picco di calcolo (`MFU`, dominante in `prefill`) o di banda di memoria HBM (`MBU`, dominante in `decode`) effettivamente sfruttata durante l'esecuzione. *(Parametri fisici chiave nel modello analitico **Roofline Tier-2**.)*

**Pareto Frontier (frontiera di Pareto)** — Insieme delle configurazioni non dominate rispetto a obiettivi multipli quali accuratezza, energia e latenza. *(Costruita in CasualWatt e NCAS mantenendo rigorosamente isolati i domini fisici `cpu_package`, `gpu_board`, `cloud_server` e `network`.)*

**Pass@1** — Metrica utilizzata soprattutto nella generazione di codice. Indica la percentuale di problemi risolti correttamente al primo tentativo. *(Nei benchmark deterministici a $T=0{,}0$ della tesi corrisponde concettualmente alla quota di quesiti risolti correttamente alla prima esecuzione, tenuta distinta dalle iterazioni interne di micro-repair orchestrato.)*

**Robustness (robustezza)** — Capacità di un modello di mantenere prestazioni adeguate quando l'input subisce variazioni controllate, come parafrasi, modifiche linguistiche o cambiamenti nella formulazione. *(In NCAS valutata specificamente tramite le reti bayesiane gemelle perturbate $\text{Dirichlet}(1)$ anti-memorizzazione, dove `Ollama B5` `held-out` registra scarto `0,0 pp` tra reti canoniche `16/16` e perturbate `16/16`.)*

**Throughput** — Quantità di lavoro completata nell'unità di tempo. Nei modelli linguistici è spesso espresso in token generati al secondo. *(Tracciato in `token/s` separatamente per la valutazione del prompt `prefill` e la generazione `decode`.)*

**TPOT — Time Per Output Token** — Tempo medio necessario a generare ciascun token successivo al primo nella fase di `decode` ($\text{TPOT} = (\text{Latenza} - \text{TTFT}) / \max(N_{\text{out}} - 1, 1)$, in $\text{ms}/\text{token}$). *(Distinto da `TTFT` e impiegato nel confronto di efficienza tra `Ollama`, `GBNF` e `llguidance`.)*

**TTFT — Time To First Token** — Tempo che intercorre tra l'invio della richiesta e la generazione del primo token della risposta. *(Nella decomposizione a fasi di CasualWatt segna il confine temporale ed energetico tra `prefill` e `decode`.)*

**VerifiedAccuracy** — Tasso di accuratezza calcolato sul sottoinsieme di risposte dotate di verdetto conclusivo dai livelli oggettivi o calibrati (`L2` deterministici e `L4` annotazione umana) del protocollo **MAEF v1.0.1**, mantenuto indipendente dalla disponibilità della misura energetica.

---

## 3. Analisi statistica e confronto sperimentale

**Bootstrap** — Metodo statistico che stima la variabilità di una statistica attraverso ripetuti ricampionamenti dei dati osservati. Può essere utilizzato per stimare intervalli di confidenza di energia e latenza. *(Nella tesi e in NCAS è applicato nella variante **task-cluster bootstrap** con ricampionamento per unità di task per stimare intervalli di confidenza su energia, latenza ed ECPC anche in presenza di repliche ripetute.)*

**Clopper-Pearson Confidence Interval (intervallo esatto di Clopper-Pearson)** — Intervallo di confidenza binomiale esatto derivato dai quantili della distribuzione Beta, garantendo copertura almeno pari al livello nominale senza approssimazioni asintotiche. *(Utilizzato nella validazione predittiva di CasualWatt per gli intervalli al `95%` della copertura empirica `PICP`.)*

**Confidence Interval (intervallo di confidenza)** — Intervallo calcolato a partire dai dati campionari che, secondo il metodo adottato, esprime l'incertezza della stima di un parametro. Nel lavoro è opportuno indicare il livello di confidenza utilizzato, ad esempio 95%. *(Nella tesi si utilizza sistematicamente il livello `95%`: intervallo di **Wilson** per i tassi di accuratezza, **Clopper-Pearson** esatto per la copertura empirica `PICP` nella validazione dei modelli predittivi, e **bootstrap** per grandezze energetiche e latenze.)*

**Effect Size (dimensione dell'effetto)** — Misura dell'entità di una differenza o relazione osservata. Completa il *p-value*, perché aiuta a valutare quanto sia grande la differenza, non soltanto se risulti statisticamente significativa. *(Nei capitoli sperimentali è espressa tramite variazione percentuale relativa $\Delta\%$, differenza mediana appaiata in joule o secondi e bilancio delle coppie discordanti $(b, c)$.)*

**GLMM — Generalized Linear Mixed Model** — Modello lineare generalizzato a effetti misti, che combina effetti fissi ed effetti casuali. Può essere utilizzato per analizzare la correttezza delle risposte tenendo conto della variabilità tra quesiti e, quando il disegno sperimentale lo consente, tra modelli. *(Nella campagna confermativa corrente su singolo modello `Qwen3.5:4b` e $N=32$ task `held-out`, l'inferenza primaria impiega test esatti/appaiati non parametrici — McNemar e Wilcoxon — e *task-cluster bootstrap*; il GLMM rappresenta l'estensione statistica di riferimento prevista per campagne multi-modello e multi-fattoriali su scala estesa $N \ge 100$.)*

**LOOCV — Leave-One-Out Cross-Validation** — Tecnica di validazione incrociata che esclude a turno una singola osservazione (o gruppo distinto) come insieme di test, addestrando il modello sulle restanti osservazioni. *(Impiegata nella diagnostica fuori campione del modello **SweetSpot Eq. (5)–(6)** su `11` gruppi, evidenziando i rischi di mal-condizionamento in assenza di regolarizzazione.)*

**MAD — Median Absolute Deviation (deviazione mediana assoluta)** — Stimatore robusto di dispersione statistica definito come mediana degli scarti assoluti dalla mediana ($\text{MAD} = \text{median}(|x_i - \text{median}(x)|)$). *(Utilizzato in `baseline-v2` e nell'audit di autocorrelazione per attenuare la sensibilità agli outlier rispetto alla deviazione standard classica.)*

**MAE / MAPE / RMSE (metriche di errore predittivo)** — Indicatori standard di discrepanza tra valori predetti $\hat{y}_i$ e valori osservati $y_i$: errore assoluto medio (`MAE`), errore percentuale assoluto medio (`MAPE`) e radice dell'errore quadratico medio (`RMSE`). *(Utilizzati per valutare l'accuratezza dei modelli predittivi `Tier 1`–`Tier 4` e la concordanza tra strumenti hardware.)*

**McNemar Test (test di McNemar)** — Test statistico per confrontare due sistemi valutati sugli stessi elementi, quando l'esito è binario, ad esempio risposta corretta o errata. Si basa in particolare sulle coppie di risultati discordanti. *(Utilizzato nella forma esatta bilaterale sotto $H_0: b = c$, es. `Ollama B5` vs `Ollama B3` `4–0`, $p = 0{,}125$ su $N=32$, e `Track B` vs `Track A` su $N=48$; automaticamente soppresso in favore del *task-cluster bootstrap* quando esistono repliche multiple sullo stesso task.)*

**MPIW — Mean Prediction Interval Width** — Ampiezza media degli intervalli di predizione stimati da un modello, analizzata congiuntamente alla copertura `PICP` per bilanciare affidabilità statistica della banda di incertezza e precisione informativa.

**Multiple Comparisons (confronti multipli)** — Situazione in cui vengono eseguiti numerosi test statistici. Aumenta il rischio di ottenere risultati apparentemente significativi per caso; può rendere necessarie correzioni o strategie di controllo dell'errore. *(Mitigata nella tesi isolando nettamente i confronti primari appaiati della campagna confermativa `held-out` dalle ablazioni esplorative storiche e riportando sempre i *p-value* esatti insieme alle dimensioni dell'effetto.)*

**Null Hypothesis (ipotesi nulla)** — Ipotesi statistica di riferimento, generalmente formulata come assenza di differenza o di effetto. Il test valuta quanto i dati siano compatibili con tale ipotesi. *(Nei confronti appaiati della tesi: simmetria degli errori $H_0: b = c$ per McNemar; mediana delle differenze nulla per Wilcoxon; uguale copertura nominale ed empirica nel test binomiale esatto su `PICP`.)*

**Paired Samples (campioni appaiati)** — Osservazioni raccolte sugli stessi elementi sperimentali in condizioni differenti. Nel confronto tra modelli linguistici, si verifica quando i modelli ricevono gli stessi quesiti. *(Protocollo standard di MAEF — 360 prove tri-ambiente e 342 record comparativi — e della campagna confermativa NCAS su $N=32$ identici task `held-out`.)*

**PICP — Prediction Interval Coverage Probability** — Proporzione empirica di osservazioni reali che ricadono all'interno degli intervalli di predizione prodotti da un modello a un livello nominale prefissato (es. `95%`). *(Valutata in CasualWatt mediante intervallo esatto di Clopper-Pearson e test binomiale.)*

**p-value** — Probabilità, assumendo vera l'ipotesi nulla e le condizioni del test, di osservare un risultato almeno altrettanto estremo di quello ottenuto. Non rappresenta la probabilità che l'ipotesi nulla sia vera. *(Riportato sempre accanto a denominatore, intervallo di confidenza e dimensione dell'effetto; ad es. in NCAS distingue l'evidenza netta di `llguidance` vs `GBNF` su $E_{\text{gross}}$ con $p = 1{,}38 \cdot 10^{-5}$ dall'evidenza non significativa su $E_{\text{inc}}$ con $p = 0{,}0837$ e su `B5` vs `B3` con $p = 0{,}125$.)*

**Statistical Power (potenza statistica)** — Probabilità che un test individui una differenza reale di una determinata entità, quando questa esiste. Dipende, tra gli altri fattori, dalla numerosità del campione, dalla variabilità e dalla dimensione dell'effetto. *(Evidenziata nei capitoli su NCAS: $N=32$ offre elevata potenza per gli effetti continui di energia e latenza, ma potenza limitata per rilevare statisticamente scarti binari di 4 task in accuratezza — McNemar $p=0{,}125$ — motivando l'ampliamento futuro a $N \ge 100$.)*

**Wilcoxon Signed-Rank Test (test dei ranghi con segno di Wilcoxon)** — Test non parametrico utilizzato per confrontare due serie di misure appaiate. Può essere applicato, per esempio, alle differenze di energia o latenza rilevate sugli stessi quesiti. *(Impiegato sistematicamente in `analyze_ncas_frozen_heldout.py` sia su tutti i `32` task sia sull'intersezione `VALID`-only per $E_{\text{gross}}$, $E_{\text{inc}}$ e latenza.)*

**Wilson Confidence Interval (intervallo di Wilson)** — Metodo per calcolare un intervallo di confidenza di una proporzione, come l'*accuracy*. È particolarmente utile quando il campione è limitato o la proporzione è vicina a 0 o 1. *(Adottato sistematicamente nella tesi su campioni finiti $N=15, 24, 32, 48$, evitando le distorsioni dell'approssimazione normale di Wald; es. `32/32` $\equiv$ `[89,3%–100,0%]`.)*

---

## 4. Misurazione energetica e metrologia — CasualWatt

**Baseline (consumo di riferimento)** — Consumo energetico osservato durante una condizione di riferimento, ad esempio quando il sistema è inattivo o non sta eseguendo il carico sperimentale. Serve a caratterizzare il comportamento del sistema prima o al di fuori dell'inferenza. *(Implementata in CasualWatt tramite protocollo simmetrico **`baseline-v2`** con acquisizioni dedicate pre-load e post-load, attivato integralmente in NCAS con `--baseline-v2-full`.)*

**Baseline Stability (stabilità della baseline)** — Valutazione della stabilità del consumo energetico durante la finestra di riferimento. Può essere descritta attraverso media, deviazione standard e coefficiente di variazione. *(Valutata su entrambe le finestre pre/post con media, deviazione standard, MAD, $\text{CV}\%$ e deriva relativa pre/post.)*

**Calibration (calibrazione)** — Insieme delle operazioni che stabiliscono la relazione tra i valori indicati da un sistema di misura e i valori di riferimento, nelle condizioni specificate. *(Nella tesi si distingue nettamente l'assenza di taratura esterna ISO/IEC GUM dei contatori consumer integrati — `qualified_for_gum = False` — dalla calibrazione empirica dei modelli predittivi `Tier 1`/`Tier 4` e dalla calibrazione statistica di copertura `PICP`.)*

**Coefficient of Variation — CV (coefficiente di variazione)** — Rapporto tra deviazione standard e media, generalmente espresso in percentuale. Consente di descrivere la variabilità relativa delle misure rispetto al loro valore medio. *(Soglia primaria del gate metrologico: $\text{CV} \le 10{,}0\%$ nel profilo `strict` e $\text{CV} \le 25{,}0\%$ nel profilo `real_world_desktop`.)*

**Direct Measurement (misura diretta)** — Misura ottenuta attraverso una sorgente hardware che espone un contatore energetico o una grandezza fisica pertinente. Il risultato riguarda il dominio effettivamente misurato e non necessariamente il singolo processo. *(Corrisponde a `EnergyKind.MEASURED` su `cpu_package` e `gpu_board`; la lettura copre l'intero dominio hardware misurato, non il solo processo isolato.)*

**DRAM — Dynamic Random Access Memory** — Memoria principale del computer. Alcune piattaforme possono esporre contatori energetici relativi al dominio DRAM; la disponibilità e la copertura dipendono dall'hardware. *(Su Windows 11 `windows_emi.py` accede al canale `PKG` quando disponibile e non sintetizza letture DRAM assenti.)*

**Drift (deriva della baseline)** — Variazione relativa tra la potenza media di riferimento acquisita prima dell'inferenza (`baseline_pre`) e quella misurata al termine (`baseline_post`), espressa in percentuale. *(Registrata su `128/128` run `held-out` NCAS tramite `--baseline-v2-full` e sottoposta ai limiti di gate $|\text{Deriva}| \le 15\%$ in `quiet_lab_strict` e $\le 20\%$ in `real_world_desktop`.)*

**Energy (energia)** — Grandezza fisica che rappresenta il lavoro o il consumo energetico accumulato in un intervallo. Nel contesto del progetto è generalmente espressa in joule (J). *(Distinta tra energia lorda $E_{\text{gross}}$ ed energia incrementale $E_{\text{inc}}$, sempre associata al rispettivo dominio fisico.)*

**Energy Meter Interface — EMI** — Interfaccia utilizzabile su configurazioni Windows 11 compatibili per accedere a informazioni energetiche esposte dall'hardware. La disponibilità dipende dal supporto della piattaforma. *(In CasualWatt il provider `windows_emi.py` supporta esclusivamente **EMI v2** e richiede un canale driver con identificativo **`PKG`** su hardware compatibile.)*

**Incremental Energy (energia incrementale)** — Differenza tra l'energia rilevata durante l'esecuzione di un'attività e quella associata alla condizione di riferimento, secondo il metodo di sottrazione della baseline adottato. *(Calcolata come $E_{\text{inc}} = E_{\text{gross}} - P_{\text{base}} \cdot \Delta t$; CasualWatt vieta per costruzione il *clamping* a zero e conserva anche i valori negativi di rumore per prevenire bias positivi nelle statistiche aggregate.)*

**Measurement Domain (dominio di misura)** — Parte del sistema hardware coperta da una specifica sorgente energetica, ad esempio CPU package, GPU o DRAM. Identificare il dominio è essenziale per interpretare correttamente il risultato. *(CasualWatt isola rigorosamente `cpu_package`, `gpu_board`, `cloud_server` e `network`, vietando qualsiasi somma o classifica aggregata cross-dominio.)*

**Measurement Uncertainty (incertezza di misura)** — Parametro che caratterizza la dispersione dei valori attribuibili al misurando sulla base delle informazioni disponibili. Comprende le componenti di incertezza associate al metodo, alla sorgente, alla risoluzione e alle condizioni sperimentali. *(Implementata in `gating.py` tramite doppio canale separato: incertezza standard GUM $k=1$ per somma quadratica RSS e bound prudenziale P4.12 lineare; `--baseline-v2-full` produce un bound conservativo parziale di baseline senza promuovere componenti parziali a incertezza GUM completa.)*

**MSR — Model-Specific Register** — Registri interni di controllo e telemetria dei processori x86 accessibili via driver kernel per leggere contatori RAPL e stati hardware. *(Impiegati su Windows dallo strumento comparativo esterno `EnergiBridge v0.0.7`, a differenza di CasualWatt che utilizza l'interfaccia utente ufficiale Windows **EMI v2**.)*

**NVML — NVIDIA Management Library** — Libreria che consente di accedere a informazioni di gestione e telemetria delle GPU NVIDIA, tra cui dati di potenza e, sui dispositivi compatibili, contatori energetici. *(Utilizzata su Google Colab NVIDIA Tesla T4 tramite `nvml-energy` nel dominio `gpu_board`, con soglia minima affidabile di durata $\Delta t \ge 1{,}0\text{ s}$.)*

**PKG (Package Domain)** — Identificativo del dominio energetico dell'intero *package/socket* del processore (comprensivo di core CPU, cache condivisa e logica uncore/iGPU sul medesimo silicio) esposto da RAPL ed EMI v2 (es. `RAPL_Package0_PKG`). *(In `windows_emi.py` costituisce il token di canale verificato richiesto per validare la lettura hardware.)*

**Power (potenza)** — Energia trasferita o consumata nell'unità di tempo. Si misura in watt (W). *(Usata per caratterizzare la potenza di baseline $P_{\text{base}}$ e il profilo di carico delle fasi, ad esempio `32,7 W` in `prefill` vs `28,0 W` in `decode` su i9-13900HK.)*

**Power Capping / Powercap** — Infrastruttura del kernel Linux che espone informazioni e controlli relativi ai domini energetici supportati dall'hardware. *(Sorgente letta dal provider `linux_rapl.py` attraverso `/sys/class/powercap/intel-rapl`.)*

**Quality Gate Metrologico (`evaluate_quality_gate`)** — Controllo deterministico implementato in `casualwatt_core/protocol/gating.py` che verifica continuità monotonica del contatore, identità sensore/dominio/unità, durata minima, validità di campionamento, $\text{SNR} \ge 3{,}0$, assenza di interferenze e stabilità pre/post della baseline, governando la classificazione nei profili `quiet_lab_strict` e `real_world_desktop`.

**Quiescence (quiescenza del sistema)** — Stato operativo controllato in cui processi in background, servizi non essenziali e carichi concorrenti su CPU/GPU sono ridotti al minimo prima dell'acquisizione, condizione necessaria per contenere la deriva della baseline e massimizzare la quota di prove `VALID`.

**RAPL — Running Average Power Limit** — Tecnologia Intel che espone informazioni energetiche relative a specifici domini del processore. Su Linux i relativi contatori possono essere accessibili attraverso l'interfaccia Powercap. *(Letta in `cpu_package` tramite `powercap/intel-rapl:0` su Linux e tramite canale `RAPL_Package0_PKG` di EMI v2 su Windows 11, con convergenza empirica entro `±5%` a parità di idle.)*

**Repeatability (ripetibilità)** — Grado di concordanza tra misure ripetute nelle medesime condizioni, con lo stesso metodo, strumento e sistema di misura, in un intervallo temporale definito. *(Verificata nella tesi tramite sessioni ripetute a $T=0{,}0$ distinguendo cache fredda `rep 1` da cache calda `rep 2 == rep 3`, e confrontata con la varianza a $T=0{,}7$.)*

**RSS — Root Sum of Squares (somma quadratica)** — Metodo di propagazione dell'incertezza standard composta per contributi non correlati ($u_c = \sqrt{\sum u_i^2}$) secondo la guida **ISO/IEC GUM** (JCGM 100:2008). *(Mantenuto separato in `gating.py` dal bound conservativo lineare P4.12.)*

**Sampling (campionamento)** — Acquisizione di valori di una grandezza a intervalli temporali. Nel monitoraggio energetico può consistere nella lettura periodica della potenza o dei contatori hardware. *(Acquisito continuamente in pre/post baseline e durante le fasi d'inferenza, con risoluzione tipica `~150 ms` su EMI/RAPL.)*

**SNR — Signal-to-Noise Ratio (rapporto segnale/rumore)** — Rapporto tra l'incremento energetico misurato durante l'inferenza e il livello di rumore della baseline stimato nella finestra di riferimento. *(Soglia minima implementata in `gating.py`: $\text{SNR} \ge 3{,}0$; valori inferiori classificano la prova come `INCONCLUSIVE` / `UNCERTAIN`.)*

**Telemetry (telemetria)** — Acquisizione automatizzata di dati forniti da componenti hardware o software, come potenza, temperatura, utilizzo CPU e contatori energetici. *(Validata nella decomposizione in 5 fasi con chiusura telescopica esatta $\Delta_{\text{tel}} = 0{,}0\text{ J}$.)*

**Telescopic Conservation (conservazione telescopica a 5 fasi)** — Proprietà matematica verificata nella scomposizione del ciclo di vita LLM (`cold_load`, `warm_up`, `prefill`, `decode`, `teardown`): leggendo il contatore cumulativo ai checkpoint $C_0 \dots C_5$, la somma delle energie di fase eguaglia esattamente l'energia lorda complessiva ($\Delta_{\text{tel}} = E_{\text{totale}} - \sum_{k=1}^{5} E_k = 0{,}0\text{ J}$).

**Trapezoidal Integration (integrazione trapezoidale)** — Metodo numerico per stimare l'integrale di una grandezza a partire da campioni discreti. Nel progetto può essere utilizzato per ricavare l'energia integrando nel tempo i campioni di potenza. *(Adottata in assenza di un contatore energetico cumulativo nativo leggibile direttamente dal driver.)*

---

## 5. Metodi di calcolo e stima energetica

**Amortization (ammortamento energetico su $N$ richieste)** — Riduzione del costo energetico medio per richiesta ottenuta ripartendo l'overhead iniziale di caricamento e warm-up ($E_{\text{overhead}}$) su $N$ inferenze consecutive a modello residente in memoria ($E_{\text{eff}}(N) = E_{\text{marginal}} + E_{\text{overhead}}/N$).

**Energy Attribution (attribuzione energetica)** — Procedura con cui una parte del consumo rilevato a livello hardware viene associata a un processo o a un'attività specifica. L'attribuzione può richiedere un modello e non equivale necessariamente a una misura diretta. *(Distingue misure di dominio `cpu_package`, ripartizione temporale per fase `prefill`/`decode` e stime a livello di processo.)*

**Fallback Model (modello di ripiego)** — Metodo alternativo utilizzato quando la sorgente di misura preferenziale non è disponibile. Il risultato deve essere identificato come stima e accompagnato dalle ipotesi utilizzate. *(In CasualWatt e NCAS qualsiasi fallback analitico o su token+latenza è etichettato `MODELLED`, classificato `QUALIFIED` nello stato grezzo e **`UNCERTAIN`** nel badge operativo, senza poter mai assumere stato `VALID`.)*

**Hardware Counter (contatore hardware)** — Registro o interfaccia del componente che espone una grandezza cumulativa, come l'energia consumata da un determinato dominio. *(Es. `emi-counter`, `intel-rapl`, `nvml-energy`, sottoposti a verifica di identità del dispositivo, unità e continuità monotonica.)*

**ML.ENERGY / TokenPowerBench** — Metodologie di letteratura per la profilazione energetica dell'inferenza LLM (frontiere Pareto 2D su GPU serving e modello per fase/batching `Eq. (1)` basato su `EDP`), re-implementate in *clean-room* in `casualwatt_core` per il confronto sperimentale multi-strumento.

**Model-Based Estimation (stima modellistica)** — Calcolo di una grandezza attraverso un modello matematico e parametri assunti o calibrati, anziché tramite una misura diretta della grandezza stessa. *(Include la cascata Cloud **Roofline Tier-2**, **EcoLogits Tier-3**, **SweetSpot Tier-4** e i modelli di trasporto di rete (**Network Energy Model**), tutti classificati `MODELLED` / `UNCERTAIN`.)*

**Network Energy Model (modello energetico di rete)** — Modulo opzionale di stima del consumo di trasporto dati in rete implementato in CasualWatt con default rigorosamente esclusivo (`disabled` $\neq 0\text{ J}$, mai sommato al silicio locale): supporta profili volumetrici attribuzionali (`kWh/GB`, tra cui *Carbon Trust 2021*, *Aslan 2018*, *SWDM v4 2024*, *Baliga 2011*) e il *Power Model time-based* (Mytton, Lundén & Malmodin 2024, inclusa eventuale quota router domestico **CPE**).

**Power Integration (integrazione della potenza)** — Calcolo dell'energia accumulata integrando la potenza nel tempo. Può essere effettuato numericamente a partire da campioni periodici. *(Equivalente discreto $E \approx \sum \frac{P_i + P_{i+1}}{2}\,\Delta t_i$ sui campioni di telemetria.)*

**Process-Level Attribution (attribuzione a livello di processo)** — Stima della quota di energia associabile a uno specifico processo software. Deve essere distinta dalla misura del dominio hardware, che può includere anche altri processi. *(Centralità emersa nel confronto con CodeCarbon 3.3.3, la cui euristica fissa per RAM e CPU durante attese Cloud amplifica l'energia attribuita rispetto al segnale fisico reale.)*

**PUE — Power Usage Effectiveness** — Fattore infrastrutturale dei data center definito come rapporto tra l'energia totale assorbita dall'impianto e l'energia effettivamente erogata alle apparecchiature IT ($\text{PUE} \ge 1{,}0$). *(Nelle stime **Roofline Tier-2** sui modelli Cloud di frontiera è assunto $\text{PUE} = 1{,}2$ come parametro esplicitato.)*

**Roofline Model (`Tier 2`)** — Modello fisico analitico usato da CasualWatt per stimare il consumo di inferenza dei modelli Cloud (densi e **MoE**) combinando il conteggio di **FLOPs** (`prefill` *compute-bound*), il traffico di memoria **HBM** (`decode` *memory-bandwidth-bound*), `MFU`/`MBU`, specifiche acceleratore (es. NVIDIA H100 SXM5) e `PUE`. *(Classificato sempre `MODELLED` / `UNCERTAIN`.)*

**SweetSpot Model (`Tier 4`)** — Modello empirico di regressione quadratica (`Eq. (5)–(6)`) tra energia e conteggio token di input/output impiegato per individuare configurazioni operative ottimali, sottoposto nella tesi a validazione `LOOCV` e verifica di regolarizzazione.

**TDP — Thermal Design Power** — Potenza termica massima di progetto che il sistema di raffreddamento di un processore o acceleratore è dimensionato a dissipare sotto carico sostenuto. *(Parametro di riferimento nei modelli statici o hardware di contesto, non sostitutivo di una misura diretta EMI/RAPL/NVML.)*

**Wrap-around** — Condizione in cui un contatore cumulativo raggiunge il proprio valore massimo e riparte da zero. Nel calcolo della differenza tra letture occorre correggere il superamento del limite. *(Implementato in `linux_rapl.py` tramite `max_energy_range_uj`, con filtro anti-reset spurio che rigetta falsi wrap qualora la potenza implicita di salto superi `5000 W` con lettura precedente inferiore al `50%` del fondo scala.)*

---

## 6. Tecnologie, architetture e termini specifici del sistema

**AST Sandbox (sandbox AST `B4`)** — Ambiente di esecuzione Python ristretto basato su analisi dell'albero sintattico astratto (*Abstract Syntax Tree*) che consente esclusivamente operazioni matematiche sicure e invocazioni controllate all'oracolo causale, bloccando import arbitrari, I/O e codice non sicuro nella strategia `B4` (*Program of Thoughts*).

**CasualWatt** — Piattaforma full-stack di misurazione hardware, decomposizione energetica a 5 fasi e valutazione multi-livello **MAEF v1.0.1** sviluppata nella tesi, composta dal core metrologico Python (`casualwatt_core`), dai provider di telemetria locale (Windows EMI v2, Linux RAPL, Colab NVML) e dall'interfaccia web TypeScript/React.

**CodeCarbon / EnergiBridge** — Strumenti esterni di monitoraggio energetico confrontati con CasualWatt nella campagna comparativa multi-strumento su Windows 11 e GPU T4 (`CodeCarbon 3.3.3` con polling `0,5 s` e `15 s`; `EnergiBridge v0.0.7` su registri **MSR**).

**EcoLogits** — Framework utilizzabile per stimare gli impatti energetici e ambientali dei sistemi di intelligenza artificiale, in particolare nei servizi di inferenza. Il risultato dipende dai parametri e dalle ipotesi del modello adottato. *(Valutato in versione `0.12.0` come **Tier 3** top-down nella campagna multi-strumento Cloud, documentandone lo scarto di un ordine di grandezza rispetto a Roofline Tier-2 e l'assenza di copertura per modelli open-weight instradati su OpenRouter.)*

**FLOPs — Floating Point Operations** — Numero di operazioni in virgola mobile eseguite durante un calcolo. È una misura del lavoro computazionale, non una misura diretta dell'energia consumata. *(Base aritmetica del modello analitico **Roofline Tier-2** per stimare i regimi *compute-bound* del `prefill` rispetto a quelli *memory-bandwidth-bound* del `decode`.)*

**FLOPs/J (FLOPs per joule)** — Rapporto tra operazioni in virgola mobile e energia consumata. Esprime l'efficienza computazionale-energetica, purché il perimetro di calcolo e quello energetico siano definiti in modo coerente.

**GUM — Guide to the Expression of Uncertainty in Measurement** — Guida internazionale che definisce principi e procedure per valutare ed esprimere l'incertezza di misura. *(Riferimento **JCGM 100:2008** adottato in `gating.py`: i sensori integrati recano `qualified_for_gum = False` per assenza di taratura primaria esterna, e la propagazione separa il canale standard GUM $k=1$ dal canale conservativo P4.12.)*

**HBM — High Bandwidth Memory** — Memoria impilata ad altissima larghezza di banda utilizzata dalle GPU da data center (es. NVIDIA H100 SXM5), la cui saturazione in lettura di pesi e KV-cache governa il costo energetico e temporale della fase di `decode` nel modello **Roofline Tier-2**.

**KV-cache (Key-Value Cache)** — Struttura di memoria che conserva i tensori chiave e valore dei token già processati durante la generazione autoregressiva, evitando il ricalcolo dell'attenzione sull'intero prefisso. *(Nella pipeline `B5`/`B6` di NCAS l'allineamento deterministico del prefisso statico consente il riutilizzo della KV-cache, riducendo del `41,4%` il consumo su *Insurance* e scendendo fino a `261,5 J/query` in `B6`.)*

**MAEF v1.0.1 (Multi-Level Accuracy and Energy Evaluation Framework)** — Protocollo di valutazione adottato in CasualWatt che separa in modo indipendente la valutazione dell'accuratezza (livelli `L0`–`L5`: task deterministici, regex/JSON, *Semantic Judge* con guardia post-giudice e calibrazione umana `L4`) dalla qualità energetica (**Dual-ECPC** e contabilizzazione isolata di `judge_energy_j`).

**Runtime** — Ambiente software che gestisce l'esecuzione del modello, incluse operazioni di caricamento, allocazione delle risorse e generazione delle risposte. *(Runtime locali confrontati nella tesi: **Ollama** e **`llama.cpp` / `llama-server`** con backend `GBNF` e `llguidance`, separati dai runtime Cloud API.)*

**Sensor Bridge (Bridge Hardware Locale)** — Servizio locale (`casualwatt_core.bridge`) che espone in loopback HTTP le letture privilegiate dei contatori hardware (`Windows EMI v2`, `Linux Powercap/RAPL`, `NVIDIA NVML`) verso il backend TypeScript, corredate da metadati di provenienza e stato del quality gate.

**SSE — Server-Sent Events** — Protocollo di streaming HTTP unidirezionale impiegato per ricevere i token incrementali dalle API locali e Cloud, permettendo di rilevare esattamente il `TTFT` e di separare temporalmente la fase di `prefill` dalla fase di `decode`.

---

## 7. Termini specifici della metodologia NCAS

**`.bif` (Bayesian Interchange Format) & `bnlearn`** — Formato testuale canonico per rappresentare la struttura a grafo aciclico diretto (`DAG`) e le tabelle di probabilità condizionata (`CPT`) di reti bayesiane discrete, utilizzato per le tre reti ufficiali *Insurance*, *Asia* e *Sachs* tratte dal repository `bnlearn`.

**Causal Ladder (Gerarchia Causale di Pearl)** — Classificazione formale in tre livelli di ragionamento: livello 1 *associativo* ($P(Y \mid X)$), livello 2 *interventivo* ($P(Y \mid \text{do}(X))$) e livello 3 *controfattuale* (quesiti retrospettivi e probabilità di causazione `PNS`).

**Constrained Generation (generazione vincolata)** — Modalità di generazione in cui l'output del modello deve rispettare una struttura o un insieme di vincoli prestabiliti, ad esempio una grammatica o uno schema. *(Cuore della pipeline **`B5`** / **`B6`** di NCAS per forzare la traduzione esatta nello schema JSON dell'interrogazione causale su grafo `.bif`, azzerando gli errori sintattici e di vocabolario.)*

**Dirichlet(1) Perturbed Twin Networks (reti bayesiane gemelle perturbate)** — Copie topologicamente identiche delle reti canoniche `.bif` le cui `CPT` vengono ricampionate mediante distribuzione $\text{Dirichlet}(1)$ per impedire la memorizzazione parametrica dei valori noti in letteratura.

**GBNF — GBNF Grammar** — Formato grammaticale utilizzabile per descrivere regole che vincolano la struttura degli output generati. Nel contesto della generazione vincolata, consente di definire quali sequenze siano ammissibili. *(Backend grammaticale nativo di `llama.cpp` / `llama-server` e `Ollama`, valutato nella campagna `held-out` su `Qwen3.5:4b`: `31/32` accuratezza, `568,81 J` energia lorda media, `18,29 s` latenza media.)*

**Independent Certifier (certificatore indipendente a 4 motori)** — Modulo di verifica offline (`independent_certifier.py`) che certifica la verità di riferimento dell'oracolo `mudilab-oracle/2.3.0` incrociando quattro motori algoritmici indipendenti: `Exact-VE` (Variable Elimination), `Enum+LP` (enumerazione e Simplex LP a 2 fasi), `pgmpy` e `pyAgrum`.

**llguidance** — Libreria per la generazione vincolata, utilizzabile per applicare vincoli strutturali agli output dei modelli linguistici. *(Backend compilato su grammatica Lark in `llama-server`; nella campagna `held-out` consegue identica accuratezza di `GBNF` (`31/32`), riducendo significativamente l'energia lorda del `-15,62%` — `479,96 J`, Wilcoxon $p = 1{,}38 \cdot 10^{-5}$ — e la latenza del `-15,15%` — `15,52 s`, $p = 4{,}42 \cdot 10^{-6}$.)*

**Micro-Repair Selettivo** — Meccanismo di correzione limitata (al più `1–2` tentativi mirati) attivato dall'orchestratore `B5` solo in caso di violazione rilevata dal **Verificatore Simbolico**, fornendo feedback deterministico sullo schema e sui vincoli violati prima di invocare l'oracolo.

**NCAS — Neuro-Symbolic Causal Assessment Suite** — Suite di valutazione causale ed energetica (evoluzione certificata del nucleo accademico **MUDILab**) che integra traduzione strutturata tramite SLM, *soft schema-linking*, decodifica vincolata, verifica simbolica, solver causale esatto e misurazione hardware **CasualWatt**.

**PNS — Probability of Necessity and Sufficiency (Li & Pearl 2024)** — Misura controfattuale che quantifica la probabilità che un trattamento sia contemporaneamente necessario e sufficiente a produrre un esito; per trattamenti/esiti non binari è definita dal contrasto esplicito a coppia di Li & Pearl (2024) e risolta in NCAS tramite intervalli esatti `[lower, upper]` con programmazione lineare (`Simplex LP` a 2 fasi).

**SCM — Structural Causal Model (Modello Causale Strutturale Continuo)** — Sistema deterministico o stocastico di equazioni strutturali continue (anche non lineari) su un grafo aciclico diretto che formalizza interventi `do(X=x)`, effetti di mediazione e controfattuali per abduzione–azione–predizione. *(Valutato nell'estensione cross-dominio `scm_continuous_24` — 24 task, oracolo `ncas-scm-oracle/1.0.0` — dove `B5` su `Qwen3.5:4b` consegue `24/24 = 100,0%` a `407,3 J`, riducendo l'ECPC di `51,0×` rispetto a `C0`.)*

**SMT — Satisfiability Modulo Theories** — Formalismo logico-matematico per decidere la soddisfacibilità (`SAT`/`UNSAT`) e l'ottimizzazione di formule booleane combinate con teorie aritmetiche lineari/intere e vincoli disgiuntivi (`OR`/`XOR`/implicazioni). *(Valutato nell'estensione cross-dominio `smt_constraints_24` — 24 task base + isomorfi, oracolo `ncas-smt-oracle/1.0.0` — dove `B5` raggiunge `23/24 = 95,8%` rispetto allo `0/24` di `B3` e all'`11/24` di `C0`.)*

**Soft Schema-Linker** — Componente deterministico a costo trascurabile (`< 1 ms`, `0 J`) che allinea i concetti estratti dal testo naturale e dall'output SLM ai nomi canonici dei nodi e degli stati della rete `.bif`, riducendo drasticamente le allucinazioni lessicali.

**Symbolic Verifier (verificatore simbolico a 8 invarianti)** — Modulo deterministico di controllo (`semantic_verifier.py`) che valida otto invarianti formali sulla query causale estratta prima dell'esecuzione nell'oracolo (esistenza nodi, validità stati, disgiunzione evidenza/intervento `do()`, coerenza del contrasto controfattuale Li–Pearl, assenza di attributi estranei).

**Track A vs Track B (`C0`, `A1..A3`, `B1..B6`)** — Tassonomia sperimentale delle strategie confrontate in NCAS: rispetto alla baseline senza strumenti (`C0`), la **Track A** (`A1`–`A3`) affida al modello un ciclo autonomo *ReAct* con invocazioni a tool, mentre la **Track B** (`B1`–`B6`) delega l'orchestrazione a Python unendo estrazione strutturata, *soft schema-linking*, decodifica vincolata (`B5`/`B6`), verifica simbolica e calcolo deterministico.

**VALID** — Etichetta operativa del protocollo (badge a 3 stati `QualityBadge3` / `QualityVerdict`, mappato deterministicamente dal gate a 5 stati `RawQualityStatus` di `casualwatt_core/protocol/gating.py` e applicato ai run NCAS da `mapBridgeQualityBadge` in `src/server/mudilabService.ts`). Viene assegnata **esclusivamente** quando concorrono tutte le seguenti condizioni implementate: (1) dominio hardware fisico misurato (mai `cloud_server`, `network` o stime `MODELLED`); (2) provenienza hardware verificabile (`hasVerifiableHardwareProvenance`: metodo e identificativo sensore/contatore hardware non euristico né modellato); (3) superamento integrale dei controlli di `evaluate_quality_gate` (`raw_status == VALID`): continuità monotonica del contatore, identità dispositivo/dominio/unità verificata, durata $\Delta t \ge \Delta t_{\min}$ (`0,01 s` di base; `0,15 s` EMI/RAPL e `1,0 s` NVML nei profili sperimentali), campionamento valido, $\text{SNR} \ge 3{,}0$, $E_{\text{inc}} \ge 0$, assenza di interferenze, e stabilità della baseline pre/post entro le soglie del profilo attivo (`quiet_lab_strict`: $\text{CV} \le 10\%$, $|\text{Deriva}| \le 15\%$; **`real_world_desktop`**: $\text{CV} \le 25\%$, $|\text{Deriva}| \le 20\%$, usato nella campagna NCAS `held-out` con `101/128` run `VALID`). Attesta la validità operativa interna del segnale energetico, **non** la taratura esterna ISO/IEC GUM né la correttezza della risposta causale.

**UNCERTAIN** — Etichetta operativa *fail-closed* assegnata da `map_raw_status_to_ui_badge` e `mapBridgeQualityBadge` quando una misura o stima energetica è presente ma non soddisfa i requisiti per `VALID`. Scatta automaticamente in presenza di: (1) domini non misurati direttamente (`cloud_server`, `network`, fallback token+latenza `MODELLED`); (2) assenza di telemetria bridge o di provenienza hardware verificabile; (3) esito di `evaluate_quality_gate` negli stati grezzi **`QUALIFIED`** (stima modellistica, stabilità di baseline non `stable`, fallback euristico o $\text{CV}$ / deriva moderati), **`INCONCLUSIVE`** ($\text{SNR} < 3{,}0$, `baseline_analysis` mancante, intervallo di campionamento non valido o $E_{\text{inc}} < 0$ preservato senza clamping a zero) oppure **`INVALID`** (violazione dei limiti massimi di $\text{CV}$ o $|\text{Deriva}|$, anomalia/interferenza, rottura di continuità o incoerenza dispositivo/dominio/unità). Nella campagna confermativa NCAS `held-out` (`real_world_desktop`) classifica `27/128` run (`12` Ollama B3, `10` Ollama B5, `3` GBNF, `2` llguidance).

**UNAVAILABLE** — Etichetta operativa assegnata da `evaluate_quality_gate`, `normalizeRawQualityStatus` e `mapBridgeQualityBadge` quando la misura o il risultato energetico richiesto non è disponibile secondo le condizioni del protocollo (`domain == "unavailable"` o `raw_status == "UNAVAILABLE"`). Scatta quando mancano energia lorda, durata o baseline/energia incrementale, quando la finestra di esecuzione è inferiore alla soglia minima o alla risoluzione temporale del sensore (`window_below_sensor_resolution`), quando nessun sensore hardware è accessibile (es. assenza di canale `PKG` in EMI v2 o Powercap RAPL), in caso di errore/skip di esecuzione o di modelli cloud non censiti (`tier_5_unavailable`). Nella campagna confermativa NCAS `held-out` registra `0/128` run `UNAVAILABLE`.
