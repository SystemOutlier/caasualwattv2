# Metodologia scientifica, definizione della baseline e architettura di validazione per la misurazione energetica del software e dei sistemi di intelligenza artificiale in CasualWatt

## 1. Sintesi esecutiva

Il metodo scientificamente più affidabile per misurare l'energia incrementale consumata da un'applicazione software su un sistema il cui consumo di fondo varia nel tempo consiste nell'abbinare la lettura differenziale di contatori energetici cumulativi a livello di dominio hardware (validati contro wattmetri esterni calibrati) a una baseline adattiva a finestre accoppiate prima e dopo il carico (*bracketed pre/post baseline*), integrata con il controllo della stazionarietà termica ed elettrica, la randomizzazione delle ripetizioni e un meccanismo di gating *fail-closed*<sup>1</sup>. Nei sistemi multitasking moderni, una singola misurazione della baseline prima del test non è scientificamente sufficiente al di fuori di ambienti di laboratorio strettamente isolati, poiché derive termiche, processi in background, transizioni degli stati di riposo (C-state) e scalatura dinamica di tensione e frequenza (DVFS) alterano il consumo di fondo durante l'esecuzione<sup>1</sup>.

Le evidenze sperimentali raccolte mostrano che la sottrazione della baseline è soggetta a un effetto leva critico: nel caso preliminare su Windows 11 analizzato in questo rapporto, una variazione della baseline di appena +4,28 W (+28,18% tra due sessioni) su un carico da 2445,69 J in 84,558 s determina una variazione del +45,28% sull'energia incrementale stimata per token (da 0,833 J/token a 1,210 J/token) e un rapporto segnale/rumore di appena 3,12<sup>7</sup>. Per sostenere un impiego di ricerca, CasualWatt deve quindi separare rigorosamente le **misure elettriche dirette** (analizzatori di potenza, Power Distribution Unit di rack, smart plug), la **telemetria hardware integrata** (Linux Powercap/RAPL, Windows EMI, NVIDIA NVML cumulativo) e le **stime modellistiche** (modelli TDP, modelli statici della RAM per-DIMM, attribuzioni proporzionali per processo e stimatori cloud come EcoLogits e SweetSpot)<sup>1</sup>. Quando la risoluzione temporale del sensore, la stabilità della baseline o l'assenza di driver affidabili non rispettano criteri minimi verificabili, il sistema deve evitare di emettere stime puntuali mascherate da misure e dichiarare esplicitamente lo stato UNCERTAIN oppure UNAVAILABLE<sup>3</sup>.

## 2. Fondamenti scientifici della misurazione energetica

In fisica computazionale, l'energia elettrica assorbita da un componente o da un intero nodo nell'intervallo <img src="./immagini/media/image21.png" style="width:0.54091in;height:0.21166in" /> di durata <img src="./immagini/media/image73.png" style="width:1.12974in;height:0.20964in" /> è l'integrale nel tempo della potenza istantanea <img src="./immagini/media/image89.png" style="width:0.41142in;height:0.21159in" /> espressa in watt (1 W = 1 J/s), misurata in joule (J) o wattora (1 Wh = 3600 J)<sup>1</sup>:

<img src="./immagini/media/image74.png" style="width:6.45833in;height:0.70717in" />

Nei circuiti integrati CMOS contemporanei, la potenza totale assorbita risulta dalla somma della potenza dinamica di commutazione e della potenza statica dovuta alle correnti di dispersione (*leakage*)<sup>1</sup>:

<img src="./immagini/media/image72.png" style="width:6.45833in;height:0.51234in" />

dove <img src="./immagini/media/image80.png" style="width:0.13798in;height:0.22579in" /> rappresenta il fattore di attività di commutazione, <img src="./immagini/media/image77.png" style="width:0.16855in;height:0.2167in" /> la capacità effettiva, <img src="./immagini/media/image83.png" style="width:0.41667in;height:0.21429in" /> la tensione di alimentazione, <img src="./immagini/media/image76.png" style="width:0.37218in;height:0.20935in" /> la frequenza operativa e <img src="./immagini/media/image81.png" style="width:0.36748in;height:0.21337in" /> la corrente di dispersione dipendente dalla temperatura <img src="./immagini/media/image79.png" style="width:0.1548in;height:0.21434in" /><sup>1</sup>. Questa legge spiega due comportamenti dimostrati sperimentalmente nella letteratura metrologica: la relazione non lineare tra carico CPU e potenza sotto DVFS (che rende inaccurate le stime lineari basate sul Thermal Design Power, TDP) e l'aumento sistematico del consumo al crescere della temperatura del silicio, per cui un'esecuzione a hardware freddo appare artificialmente più efficiente rispetto a un'esecuzione a regime termico<sup>1</sup>.

A livello di sistema, l'hardware moderno è caratterizzato da forte **non proporzionalità energetica**: anche in assenza di carico applicativo o con un modello di intelligenza artificiale semplicemente caricato in memoria (*resident floor*), il sistema assorbe una quota rilevante di potenza fissa dovuta ai regolatori di tensione (VRM), alle perdite dell'alimentatore (PSU), alle memorie, al chipset, alle ventole e ai livelli di *idle* attivi dei core<sup>1</sup>. Una misurazione scientificamente difendibile richiede pertanto la definizione esplicita dell'**unità funzionale** (ad esempio joule per richiesta di inferenza o joule per token generato) e dei **confini di sistema**<sup>1</sup>. È metodologicamente vietato sommare tra loro domini hardware sovrapposti (come il dominio dei core PP0 e l'intero socket PKG in Intel RAPL, oppure le letture interne di CPU/GPU con la potenza letta alla presa elettrica) per evitare errori di doppio conteggio<sup>1</sup>. Nei contesti cloud e datacenter, l'energia dei dispositivi IT va inoltre distinta dall'energia infrastrutturale di raffreddamento e conversione rappresentata dal Power Usage Effectiveness (<img src="./immagini/media/image87.png" style="width:2.0374in;height:0.20837in" />) e dalle emissioni incorporate (*embodied*) nella fabbricazione dell'hardware<sup>1</sup>.

Per garantire trasparenza epistemica lungo l'intero sviluppo di CasualWatt, ogni affermazione tecnica e metrica adottata nel presente rapporto viene classificata in cinque categorie distinte.

|  |  |  |
|----|----|----|
| **Livello epistemico** | **Significato metodologico** | **Esempi verificati nel dominio di CasualWatt** |
| Risultato dimostrato scientificamente | Evidenza empirica da studi peer-reviewed o benchmark controllati | Errore dei modelli lineari per sottosistema fino al 150%<sup>15</sup>; ritardi SMM in RAPL ogni ~1,6–1,7 s<sup>1</sup>; stabilità RAPL per intervalli ≥10 ms<sup>4</sup>; insensibilità di AMD Zen 2 RAPL al peso degli operandi<sup>6</sup>; accuratezza di SweetSpot (1,79% MAPE)<sup>16</sup> |
| Indicazione da documentazione tecnica | Specifiche architetturali dichiarate dai produttori o nei manuali dei tool | Unità in picowattora e IOCTL di Windows EMI<sup>1</sup>; media su 1 s di nvmlDeviceGetPowerUsage e contatore cumulativo nvmlDeviceGetTotalEnergyConsumption<sup>1</sup>; modello per-DIMM in CodeCarbon<sup>10</sup> |
| Ipotesi e assunzioni | Semplificazioni operative impiegate in assenza di telemetria diretta | Additività tra consumo di baseline e carico applicativo<sup>1</sup>; assunzione di GPU A100 quantizzate e PUE medio in EcoLogits<sup>1</sup>; proporzionalità lineare rispetto al tempo CPU nei processi concorrenti<sup>11</sup> |
| Proposta progettuale | Scelte architetturali e criteri operativi formulati per CasualWatt | Architettura *fail-closed* a tre stati (VALID, UNCERTAIN, UNAVAILABLE), soglia di deriva baseline δ_B ≤ 5% e SNR ≥ 3,0, selezione automatica gerarchica dei backend |
| Questione aperta | Aspetti privi di validazione sperimentale indipendente nelle fonti disponibili | Errore assoluto e latenza di aggiornamento di Windows 11 EMI, AMD AMDSMI e Apple powermetrics rispetto a wattmetri fisici; attribuzione causale dell'energia marginale di rete per singole chiamate LLM<sup>18</sup> |

## 3. Definizione e metodi di baseline

Sia <img src="./immagini/media/image86.png" style="width:0.58558in;height:0.21081in" /> la potenza assorbita da un dominio hardware durante l'esecuzione del software analizzato nell'intervallo <img src="./immagini/media/image21.png" style="width:0.54091in;height:0.21166in" /> di durata <img src="./immagini/media/image46.png" style="width:0.2559in;height:0.20937in" />, con energia totale misurata <img src="./immagini/media/image90.png" style="width:1.76559in;height:0.20908in" />. Definita la funzione di baseline <img src="./immagini/media/image61.png" style="width:0.67636in;height:0.2099in" /> come la potenza che il medesimo dominio avrebbe assorbito nell'intervallo <img src="./immagini/media/image21.png" style="width:0.54091in;height:0.21166in" /> in assenza del carico target, l'energia incrementale netta è:

<img src="./immagini/media/image88.png" style="width:6.45833in;height:0.70717in" />

La correttezza di <img src="./immagini/media/image71.png" style="width:0.3606in;height:0.20938in" /> dipende dalla capacità di <img src="./immagini/media/image61.png" style="width:0.67636in;height:0.2099in" /> di catturare il reale stato termico, elettrico e software del computer durante la finestra attiva<sup>1</sup>. Esistono sei approcci principali alla definizione della baseline, ciascuno caratterizzato da specifici compromessi metrologici.

### Baseline statica misurata prima dell'esecuzione

Questo approccio stima una potenza di riferimento costante <img src="./immagini/media/image56.png" style="width:0.43222in;height:0.21611in" /> misurando una o più finestre di riposo prima dell'avvio del workload e moltiplicandola per la durata del test<sup>1</sup>:

<img src="./immagini/media/image64.png" style="width:6.45833in;height:0.68552in" />

È implementata nel Green Metrics Tool (fase \[BASELINE\] precedente all'avvio dei container)<sup>2</sup> e nello schema iniziale di CasualWatt basato sulla mediana di tre finestre da almeno 30 s<sup>1</sup>. Risulta appropriata esclusivamente in ambienti di laboratorio controllati, con climatizzazione stabile, frequenze CPU fissate e servizi in background disattivati, dove il Green Metrics Tool ha ottenuto su Windows 11 un coefficiente di variazione dell'1,6% su 10 ripetizioni<sup>2</sup>. Non richiede hardware aggiuntivo oltre al sensore di dominio e introduce zero overhead durante il test, ma presenta una grave vulnerabilità alle derive termiche, ai servizi periodici del sistema operativo e al riscaldamento indotto dal test stesso<sup>1</sup>. L'implementazione software è immediata su qualsiasi OS dotato di contatori energetici.

### Baseline dinamica aggiornata durante l'esperimento

Aggiorna ricorsivamente la stima del fondo durante la sessione di test campionando gli intervalli in cui il processo target risulta inattivo (ad esempio tramite media mobile esponenziale <img src="./immagini/media/image67.png" style="width:4.1361in;height:0.20854in" /> negli istanti in cui la coda di esecuzione è vuota). Tale metodo è teoricamente appropriato solo per carichi intermittenti intervallati da pause lunghe. Il vantaggio potenziale è l'adattamento continuo alle derive lente; lo svantaggio critico è la contaminazione sistematica dovuta ai *power tail states* (l'hardware impiega secondi a rientrare negli stati di risparmio energetico dopo un picco di lavoro, motivo per cui i protocolli rigorosi impongono almeno 10 s di pausa tra una misura e l'altra)<sup>1</sup> e al consumo della memoria allocata dal modello residente<sup>1</sup>. Richiede una sincronizzazione fine tra scheduler applicativo e telemetria; nelle fonti esaminate non risultano studi peer-reviewed che ne validino l'accuratezza su carichi di inferenza LLM ravvicinati.

### Baseline condizionale adattata alle condizioni operative

Modella la baseline come funzione parametrica dello stato operativo osservato durante il workload, <img src="./immagini/media/image65.png" style="width:4.64374in;height:0.20845in" />, valutata a carico applicativo nullo:

<img src="./immagini/media/image59.png" style="width:6.45833in;height:0.62058in" />

È appropriata quando l'esecuzione del software altera inevitabilmente condizioni condivise come la temperatura del package o la frequenza dei core sullo stesso dominio. Il vantaggio consiste nel tenere conto dell'accoppiamento fisico tra temperatura, tensione e dispersione; lo svantaggio risiede nell'elevata complessità di calibrazione per ogni coppia hardware/OS e nell'errore intrinseco dei modelli parametrici di potenza (McCullough et al. hanno dimostrato errori medi del 10–14% e picchi fino al 150% per singoli sottosistemi con regressioni lineari su variabili di stato e contatori)<sup>15</sup>. Richiede sensori termici e di frequenza affidabili oltre a una fase preventiva di profilazione *idle* su più punti operativi.

### Baseline calcolata mediante finestre temporali precedenti e successive

Acquisisce il consumo di riferimento sia prima (<img src="./immagini/media/image22.png" style="width:0.35699in;height:0.21419in" /> su <img src="./immagini/media/image70.png" style="width:0.54525in;height:0.21336in" />) sia dopo (<img src="./immagini/media/image23.png" style="width:0.42408in;height:0.21204in" /> su <img src="./immagini/media/image68.png" style="width:0.53024in;height:0.2121in" />, trascorso un tempo di raffreddamento/esaurimento dei *tail states*) interpolando linearmente sull'intervallo attivo:

<img src="./immagini/media/image20.png" style="width:6.45833in;height:0.62779in" />

Questa tecnica (*bracketed baseline*) è particolarmente appropriata su workstation generiche e test di durata breve o media (decine di secondi o pochi minuti). Oltre a compensare derive monotone di temperatura o di carico di fondo, fornisce un criterio diagnostico oggettivo: una discrepanza elevata tra <img src="./immagini/media/image22.png" style="width:0.35699in;height:0.21419in" /> e <img src="./immagini/media/image23.png" style="width:0.42408in;height:0.21204in" /> rivela immediatamente una contaminazione della sessione sperimentale. Lo svantaggio principale è il raddoppio del tempo dedicato alle misure di riposo e l'incapacità di rilevare disturbi transitori che iniziano e finiscono interamente all'interno della finestra attiva <img src="./immagini/media/image21.png" style="width:0.54091in;height:0.21166in" />. Non richiede hardware speciale ed è coerente con i protocolli a fasi multiple documentati in letteratura per benchmark applicativi e per la caratterizzazione energetica dell'inferenza su GPU<sup>1</sup>.

### Baseline controfattuale

Stima l'energia che sarebbe stata consumata nello stesso intervallo temporale eseguendo un controllo identico privo del lavoro computazionale analizzato (*sham/no-op control* o *resident floor*):

<img src="./immagini/media/image24.png" style="width:6.45833in;height:0.51955in" />

In ambito LLM su GPU NVIDIA, questa logica è applicata rigorosamente misurando la potenza di *resident floor* (<img src="./immagini/media/image25.png" style="width:1.98585in;height:0.20904in" />) dopo aver caricato il modello in VRAM e sincronizzato CUDA senza lanciare kernel di calcolo<sup>1</sup>. Isola perfettamente il costo dell'infrastruttura di misura e dello stato residente in memoria; richiede tuttavia run di controllo dedicati in ordine randomizzato ed è esposta alla varianza stocastica tra esecuzioni distinte se il numero di ripetizioni è basso<sup>1</sup>.

### Modelli statistici capaci di prevedere il consumo di fondo

Ricostruiscono in tempo reale la quota di potenza attribuibile a tutti i processi diversi dal target tramite regressione regolarizzata o serie storiche alimentate da contatori prestazionali (perf, TSC, APERF, MPERF, utilizzo CPU/I-O dei PID concorrenti):

<img src="./immagini/media/image27.png" style="width:6.45833in;height:0.70717in" />

Rappresentano la soluzione d'elezione su server multi-tenant non isolabili. Il sistema **SmartWatts** (basato su PowerAPI) implementa questo paradigma auto-calibrando continuamente i modelli lineari rispetto al contatore RAPL di riferimento ogni volta che l'errore di stima supera la soglia di 2,0 W<sup>19</sup>. I limiti scientifici includono l'impossibilità di impiego nativo su Windows, macOS o macchine virtuali (richiede perf_event e RAPL su Linux bare-metal)<sup>21</sup> e le distorsioni dovute alla colinearità tra eventi microarchitetturali e stati energetici nascosti dei dispositivi evidenziate da McCullough et al.<sup>15</sup>.

|  |  |  |  |  |  |
|----|----|----|----|----|----|
| **Metodo di baseline** | **Definizione sintetica** | **Contesto appropriato** | **Fonti di errore principali** | **Requisiti HW/SW e implementabilità** | **Evidenza scientifica nelle fonti** |
| Statica pre-run | Mediana pre-run × Δt<sup>1</sup> | Laboratorio isolato a T e clock fissi<sup>1</sup> | Derive termiche, servizi OS, cambio stato<sup>1</sup> | Solo sensore energetico; implementazione banale | Usata in GMT (CV 1,6% su n=10)<sup>2</sup> |
| Dinamica in-run | Aggiornamento nelle pause di coda | Carichi sparsi con lunghe pause | *Power tail states*, memoria allocata<sup>1</sup> | Sync fine scheduler-sensore; complessa | Nessuna validazione peer-reviewed su LLM nel corpus |
| Condizionale | Funzione di clock, T, C-state, bg | Hardware con forte accoppiamento T/DVFS | Non linearità, errori regressione<sup>15</sup> | Sensori T/clock + matrice calibrazione | Evidenza indiretta di limiti lineari<sup>15</sup> |
| Pre/Post (*bracketed*) | Media/interpolazione pre e post<sup>1</sup> | Workstation e benchmark brevi/medi | Picchi interni che terminano prima della fine | Solo sensore energetico; raddoppia tempo idle | Coerente con protocolli a fasi<sup>1</sup> |
| Controfattuale | Trattamento meno controllo *no-op*<sup>1</sup> | Confronti randomizzati e *resident floor* | Varianza stocastica inter-run | Richiede harness di controllo gemello | Applicata come *resident floor* su GPU<sup>1</sup> |
| Statistica / ML | Regressione su PMC dei PID estranei<sup>19</sup> | Server Linux multi-processo / container | Colinearità PMC, stati nascosti<sup>15</sup> | Linux bare-metal + perf + RAPL<sup>19</sup> | SmartWatts (\<2 W soglia ricalibrazione)<sup>19</sup> |

### Gestione delle condizioni operative e dei fattori confondenti

Per mantenere valida la baseline al mutare delle condizioni operative, il protocollo di misura deve gestire tredici fattori fisici e di sistema. Le **variazioni del carico di sistema**, i **processi in background** e le **attività periodiche del sistema operativo** (indicizzazione, antivirus, aggiornamenti, gestione interrupt dei driver) introducono rumore asincrono che altera la baseline<sup>1</sup>; in laboratorio si applica l'isolamento deterministico del carico, mentre sulle workstation occorre registrare continuamente i PID estranei tramite psutil e scartare le finestre contaminate<sup>1</sup>. Gli interrupt di sistema e la **System Management Mode (SMM)** causano inoltre sospensioni periodiche dell'aggiornamento dei contatori RAPL (documentate su Haswell ogni circa 1,6–1,7 s)<sup>1</sup>, mentre su Windows il timer predefinito da 15,6 ms degrada la precisione delle finestre se non viene forzato a 1 ms con timeBeginPeriod(1)<sup>2</sup>.

I meccanismi di **frequenza e tensione della CPU**, **DVFS e Turbo Boost** modificano simultaneamente <img src="./immagini/media/image26.png" style="width:0.12804in;height:0.23047in" /> e <img src="./immagini/media/image29.png" style="width:0.17253in;height:0.20703in" />, impedendo di assumere una potenza costante per unità di utilizzo<sup>1</sup>. Su AMD Zen 2, Schöne et al. hanno misurato latenze di transizione dei P-state fino a 1 ms più 390 µs di attuazione (con asimmetrie fino a 1 µs se la transizione precedente non era completa) e riduzioni automatiche del clock dei core quando altri core nello stesso CCX richiedono frequenze boost<sup>6</sup>. Nei test controllati il governor userspace blocca la frequenza<sup>1</sup>; nei test realistici con Turbo Boost attivo, le frequenze effettive vanno loggate continuamente come covariate<sup>19</sup>. La **temperatura** accresce le perdite resistive e statiche fino al raggiungimento del **thermal throttling**, momento in cui il firmware taglia tensione e clock invalidando il confronto energetico<sup>5</sup>; il monitoraggio continuo dei sensori termici e un adeguato **warm-up** (1–5 minuti di carico preparatorio su CPU o almeno 10 iterazioni preliminari di inferenza LLM per scaldare il silicio, popolare le **cache** e completare l'allocazione e la **gestione della memoria**) sono quindi imprescindibili<sup>1</sup>.

Particolare cautela richiedono gli **stati energetici e sleep states (C-state)**: su AMD Zen 2, l'uscita di un singolo core dallo stato C2 allo stato C1 fa salire il consumo di sistema di 81,2 W (portandolo a 180,3 W), mentre ogni core aggiuntivo in C1 aggiunge appena 0,09 W<sup>6</sup>. Una baseline rilevata a CPU dormiente sottostima dunque il costo fisso dell'uncore attivo durante l'esecuzione. Analogamente, l'**utilizzo contemporaneo della GPU** aumenta il calore nel telaio, impegna il controller PCIe/memoria e, sui SoC a memoria unificata, condivide il budget termico con la CPU<sup>1</sup>. L'**alimentazione da rete elettrica o batteria** altera i limiti di potenza firmware (PL1/PL2) e l'efficienza di conversione, rendendo non confrontabili test condotti in modalità diverse. Infine, le **variazioni nel tempo del consumo in idle** (*idle drift*) impongono di sostituire la singola lettura pre-test con finestre ravvicinate pre/post<sup>1</sup>.

### Quando la sottrazione della baseline è non valida o fuorviante

Sottrarre la baseline produce risultati fisicamente errati in quattro situazioni specifiche:

1.  **Saturazione del limite di potenza (TDP / power capping)**: quando CPU o GPU raggiungono il tetto termico o di potenza, l'energia misurata resta bloccata al limite massimo mentre i carichi concorrenti rallentano (come documentato su AMD Zen 2, dove l'attivazione del secondo thread hardware aumenta la potenza alla presa da 489 W a 509 W mentre il package RAPL rimane fermo a 170 W<sup>6</sup>); sottrarre la baseline in regime saturo sottostima drasticamente il lavoro svolto.

2.  **Transizioni non lineari dei C-state (*C-state cliff*)**: se il carico target è l'unico processo a risvegliare il socket dal sonno profondo, l'energia incrementale assorbe interamente il gradino di attivazione dell'uncore (fino a decine di watt) e non è additiva rispetto a un secondo carico eseguito in parallelo<sup>6</sup>.

3.  **Confusione tra *idle* di sistema e *resident floor***: per un LLM già residente in VRAM, sottrarre la baseline a sistema vuoto imputa all'inferenza l'energia di mantenimento della memoria, mentre sottrarre il *resident floor* isola il costo attivo dei kernel; mescolare i due riferimenti rende incompatibili i joule per token tra prompt brevi e lunghi<sup>1</sup>.

4.  **Basso rapporto segnale/rumore**: quando la baseline supera il 60–70% del consumo totale e presenta una deriva comparabile all'energia incrementale attesa, la sottrazione amplifica l'errore relativo fino a rendere il risultato indistinguibile dal rumore statistico<sup>7</sup>.

## 4. Metodi di misurazione hardware

### CPU: Intel RAPL, Linux Powercap, Windows EMI e campionamento

Sui processori x86, il meccanismo di riferimento integrato è **Running Average Power Limit (RAPL)**, introdotto da Intel con l'architettura Sandy Bridge e adottato in seguito da AMD a partire dall'architettura Zen<sup>1</sup>. Su Intel, i contatori RAPL non derivano da shunt fisici su ogni pista, ma da un modello energetico hardware basato su eventi microarchitetturali, tensione e temperatura, esposto tramite Machine-Specific Registers (MSR) con fattore di conversione definito in MSR_RAPL_POWER_UNIT (0x606, tipicamente ~15,3 µJ per incremento)<sup>1</sup>. I domini Intel comprendono PKG (intero package, inclusivo dei core PP0), PP1 (uncore/iGPU su client), DRAM (disponibile soprattutto su piattaforme server Xeon) e PSys (piattaforma complessiva da Skylake in poi, se supportato dal firmware)<sup>1</sup>. Studi sperimentali citati in letteratura riportano per Intel RAPL un'accuratezza tipica entro ±5–10% rispetto a wattmetri esterni (e inferiore al 2% su architettura Haswell in test specifici), con una correlazione di Spearman ρ = 0,9858 rispetto alle linee di alimentazione ATX CPU rilevata da Goel<sup>1</sup>.

Su **Linux**, l'interfaccia standard è il sottosistema **Powercap** (/sys/class/powercap/intel-rapl\*, modulo intel_rapl_common), accessibile anche tramite librerie come PAPI (linux-powercap.c) o perf<sup>1</sup>. A seguito della vulnerabilità side-channel PLATYPUS (CVE-2020-8694), le distribuzioni Linux moderne limitano la lettura di Powercap all'utente root (o richiedono la capability cap_sys_rawio per l'accesso diretto a /dev/cpu/\*/msr)<sup>11</sup>. Su processori **AMD Zen (Zen 1–Zen 4)**, sebbene Powercap esponga i contatori in forma apparentemente analoga a Intel, esistono differenze critiche dimostrate da Schöne et al.: AMD espone soltanto i domini package e per-core, manca del dominio DRAM (non incluso adeguatamente nel package) e i test con istruzioni vxorps dimostrano che una variazione reale alla presa di 21 W (7,6%) legata al peso degli operandi produce una variazione di appena lo 0,08% nei contatori RAPL AMD<sup>6</sup>.

Su **Windows 10 e 11**, l'accesso diretto agli MSR da spazio utente è bloccato dal kernel e ulteriormente ristretto su sistemi recenti con protezioni di virtualizzazione<sup>1</sup>. Sono disponibili due strade tecniche:

1.  **Windows Energy Metering Interface (EMI)**: introdotta in Windows 10 (V1, estesa a V2 nella versione 1809), espone contatori cumulativi integrati tramite device interface GUID_DEVICE_ENERGY_METER ({45BD8344-7ED6-49cf-A440-C276C933B053}) e chiamate IOCTL (IOCTL_EMI_GET_VERSION, IOCTL_EMI_GET_METADATA, IOCTL_EMI_GET_MEASUREMENT)<sup>1</sup>. Secondo la documentazione Microsoft Learn, il campo AbsoluteEnergy restituisce l'energia cumulativa in picowattora (EmiMeasurementUnitPicowattHours) accoppiata al timestamp AbsoluteTime<sup>1</sup>. Poiché 1 Wh = 3600 J<sup>1</sup>, la conversione fisicamente corretta in joule è <img src="./immagini/media/image63.png" style="width:2.56383in;height:0.20882in" /> (una moltiplicazione diretta per <img src="./immagini/media/image1.png" style="width:0.49172in;height:0.21074in" />, talvolta erroneamente riportata in prototipi software, sottostima l'energia di un fattore 3600). L'effettiva esposizione dei canali EMI dipende tuttavia dai driver della scheda madre/CPU e nel corpus scientifico esaminato mancano benchmark indipendenti che ne certifichino l'accuratezza e la latenza di aggiornamento rispetto a wattmetri esterni.

2.  **Driver kernel dedicati per la lettura MSR**: strumenti come EnergiBridge, Scaphandre e l'integrazione Windows del Green Metrics Tool aggirano il blocco ricorrendo a driver kernel specifici (ScaphandreDrv.sys, LibreHardwareMonitor, PawnIO) in modalità amministratore, evitando il driver obsoleto WinRing0 affetto da note vulnerabilità di sicurezza<sup>2</sup>.

Per quanto riguarda la **risoluzione temporale e l'integrazione**, sebbene Intel specifichi un aggiornamento interno di RAPL intorno a 1 ms, indagini sperimentali su Xeon Gold 6326 e Ryzen 9 5950X dimostrano che RAPL rimane stabile per intervalli di campionamento ≥10 ms (≤100 Hz), mentre il polling sub-millisecondo produce letture stantie (*stale reads*) e overhead inutile senza guadagno di accuratezza<sup>1</sup>. CasualWatt deve quindi privilegiare sempre la differenza tra due letture del contatore cumulativo (gestendo il *wraparound* rispetto a max_energy_range_uj) rispetto al campionamento di potenza istantanea<sup>1</sup>; solo quando un sensore fornisce esclusivamente potenza campionata <img src="./immagini/media/image2.png" style="width:0.20001in;height:0.21178in" /> si applica l'integrazione numerica tramite regola dei trapezi:

<img src="./immagini/media/image4.png" style="width:6.45833in;height:0.78655in" />

La verifica automatica di disponibilità e affidabilità richiede quattro controlli: presenza di privilegi/driver e assenza di errori IOCTL su 5 letture canary consecutive, controllo di non monotonicità decrescente sotto carico sintetico (per escludere sensori bloccati), disattivazione dei domini non supportati e verifica della risoluzione del timer di sistema su Windows tramite timeBeginPeriod(1)<sup>2</sup>.

### GPU: NVIDIA NVML, AMD AMDSMI e altre piattaforme

Sulle GPU **NVIDIA**, la libreria **NVML** (interrogabile in Python tramite nvidia-ml-py/pynvml evitando il sovraccarico di avvio di processi nvidia-smi ripetuti) mette a disposizione due interfacce con significato metrologico opposto<sup>1</sup>:

- **Energia cumulativa letta da contatore** (nvmlDeviceGetTotalEnergyConsumption): disponibile dall'architettura Volta (2018), restituisce l'energia totale in millijoule (mJ) dall'avvio del driver<sup>1</sup>. Consente il calcolo diretto <img src="./immagini/media/image9.png" style="width:2.6076in;height:0.20954in" /> senza integrazione temporale, sebbene un recente studio sperimentale su A100 e RTX 4090 segnali anomalie dipendenti dall'intervallo di campionamento e raccomandi di non utilizzare il contatore cumulativo NVML senza validazione preventiva sul modello specifico di GPU<sup>4</sup>.

- **Energia stimata tramite potenza campionata** (nvmlDeviceGetPowerUsage): restituisce la potenza in milliwatt (mW) letta dall'unità di gestione potenza della GPU (accuratezza tipica ±5–10% secondo la documentazione di riferimento<sup>9</sup>). Su architetture moderne come Hopper e nei benchmark TokenPowerBench, questa lettura rappresenta una **media mobile su una finestra di 1 secondo**<sup>1</sup>. Integrare numericamente campioni letti ogni 50 ms su finestre di durata inferiore a 1 secondo non misura l'energia istantanea reale del carico, ma produce una **stima distorta dal filtro temporale interno**<sup>1</sup>. Per questo motivo, quando è disponibile solo nvmlDeviceGetPowerUsage, TokenPowerBench impone finestre minime ≥1 s e restituisce null per intervalli più brevi<sup>3</sup>. Va inoltre ricordato che anche le letture NVML derivano dalla telemetria interna di scheda e da modelli di potenza hardware<sup>9</sup>.

Per GPU **AMD**, librerie moderne come CodeCarbon utilizzano **AMDSMI** per raccogliere letture dirette di potenza/energia di dispositivo<sup>10</sup>, mentre EnergiBridge dichiara il supporto per GPU AMD, Intel e Apple Silicon<sup>23</sup>; su **macOS Apple Silicon**, powermetrics espone i consumi dei domini integrati<sup>10</sup>. Nel corpus di fonti esaminato mancano tuttavia studi sperimentali indipendenti che quantifichino l'errore rispetto a shunt fisici su riser PCIe o su parete per AMDSMI e powermetrics, rendendo necessaria una validazione sperimentale dedicata prima di considerarli equivalenti a NVML o RAPL.

### RAM e DRAM: limiti fisici e modelli di stima

La misurazione diretta del consumo della memoria RAM è possibile solo su un sottoinsieme ristretto di piattaforme: i processori server Intel (Xeon) dotati del dominio MSR_DRAM_ENERGY_STATUS e sistemi embedded specifici dotati di PMIC sui rail di memoria come il Raspberry Pi 5<sup>1</sup>. Su quasi tutte le workstation desktop e laptop Intel e AMD consumer, il dominio DRAM in RAPL è assente o disabilitato<sup>1</sup>, e su piattaforme a memoria unificata (Apple M-series, LPDDR saldata) l'assorbimento della memoria è condiviso all'interno del SoC. I moduli DIMM discreti ricevono alimentazione separata sulla scheda madre (tipicamente dai rail ATX da 5 V o 12 V, come verificato nelle misure hardware di Goel<sup>1</sup>) e il loro consumo fisico dipende principalmente dal numero di banchi installati e dal traffico di attivazione/refresh, non dalla capacità nominale in gigabyte<sup>10</sup>.

In assenza di contatori DRAM, i software ricorrono a **stime statiche** che CasualWatt non deve mai spacciare per misure reali. Strumenti come Eco2AI, Green Algorithms e le versioni legacy di CodeCarbon applicano un coefficiente costante di 0,375 W/GB (o 0,3725 W/GB) alla memoria allocata o usata letta via psutil<sup>29</sup>. Nelle versioni attuali, CodeCarbon ha sostituito tale approccio con un modello per-DIMM che assegna 5 W per slot su x86 (1,5 W su ARM) con fattori di riduzione per moduli multipli (100% per 1–4 DIMM, 90% per 5–8, 80% per 9–16, 70% oltre 17, minimo 10 W su x86)<sup>10</sup>. Entrambi i modelli ignorano le variazioni dinamiche dovute al traffico di banda effettivo (es. fase di *decoding* memory-bound degli LLM).

### Sistema complessivo e validazione tramite riferimento esterno

La misurazione esterna a monte dell'alimentatore (smart plug come Shelly o APC, PDU di rack come Rittal, IPMI a livello di nodo, interfacce da banco come PowerGoblin/SmartPower 3 a 100 Hz con compensazione termica PAC, oppure analizzatori di laboratorio come ZES LMG670 con accuratezza ±(0,015% + 0,0625 W) e sonde sui rail ATX a 10 kHz) rappresenta l'unico riferimento fisico indipendente per validare i contatori software<sup>1</sup>. La relazione fisica tra la potenza letta alla presa (<img src="./immagini/media/image5.png" style="width:0.41486in;height:0.21336in" />) e la somma dei domini software interni (<img src="./immagini/media/image7.png" style="width:2.78338in;height:0.20875in" />) è espressa da:

<img src="./immagini/media/image8.png" style="width:6.45833in;height:0.6783in" />

dove <img src="./immagini/media/image60.png" style="width:0.41504in;height:0.21345in" /> è il rendimento di conversione dell'alimentatore in funzione del carico <img src="./immagini/media/image6.png" style="width:0.39008in;height:0.21277in" /> e <img src="./immagini/media/image3.png" style="width:1.09809in;height:0.21027in" /> include scheda madre, VRM, chipset, storage, interfaccia di rete e ventole<sup>1</sup>. Per utilizzare la misura esterna come validazione, si eseguono carichi controllati a regime di ventilazione stabile confrontando gli incrementi <img src="./immagini/media/image41.png" style="width:1.18381in;height:0.20891in" /> con <img src="./immagini/media/image37.png" style="width:0.58485in;height:0.21055in" />: l'analisi di correlazione di rango (Spearman), la linearità della pendenza e il residuo costante consentono di verificare l'assenza di errori di scala o derive temporali nei sensori software<sup>1</sup>.

|  |  |  |  |  |
|----|----|----|----|----|
| **Sottosistema** | **Metodo / Interfaccia** | **Tipo epistemico** | **Risoluzione / Campionamento** | **Principali limiti tecnici** |
| CPU | Linux Powercap / MSR (Intel) | Telemetria HW modellata | Aggiornamento ~1 ms; stabile ≥10 ms<sup>4</sup> | Richiede root (CVE-2020-8694); solo bare-metal o VM passthrough<sup>1</sup> |
| CPU | AMD Zen Powercap / MSR | Telemetria HW modellata | ~1 ms<sup>6</sup> | Assenza DRAM; insensibile al peso degli operandi; copertura ridotta<sup>6</sup> |
| CPU | Windows EMI (IOCTL_EMI\_\*) | Telemetria cumulativa OS/HW | Dipendente da driver piattaforma | Disponibilità non garantita; accuratezza non validata in letteratura<sup>1</sup> |
| CPU | Driver MSR Windows (PawnIO, ScaphandreDrv) | Telemetria HW modellata | ~10–100 ms con timeBeginPeriod(1)<sup>2</sup> | Richiede privilegi Admin e driver sicuro (evitare WinRing0)<sup>2</sup> |
| GPU | NVIDIA nvmlDeviceGetTotalEnergyConsumption | Telemetria cumulativa HW | Volta+ (2018) | Sensibilità alla frequenza di polling su alcune schede<sup>1</sup> |
| GPU | NVIDIA nvmlDeviceGetPowerUsage | Potenza mediata (stima se integrata) | Media mobile 1 s; polling 50–100 ms<sup>1</sup> | Non risolve finestre \<1 s<sup>1</sup> |
| GPU | AMD AMDSMI / Apple powermetrics | Telemetria HW | Variabile per OS | Scarsa validazione indipendente vs wattmetro nelle fonti |
| RAM | Intel Server MSR_DRAM_ENERGY_STATUS / RPi5 PMIC | Telemetria HW / rail fisico | ~10 ms (RAPL)<sup>1</sup> | Assente su quasi tutte le CPU consumer<sup>1</sup> |
| RAM | Modello per-DIMM / 0,375 W/GB | Stima parametrica statica | Statico | Non cattura il traffico di memoria dinamico<sup>10</sup> |
| Intero nodo | Analizzatori lab / SmartPower 3 / PDU / Shelly / IPMI | Misura elettrica diretta | 10 kHz (lab) – 100 Hz – 1 Hz (Shelly/IPMI)<sup>1</sup> | Nessuna attribuzione diretta a singoli componenti o PID<sup>1</sup> |

## 5. Attribuzione energetica ai singoli processi

Poiché i registri RAPL, NVML e i wattmetri misurano interi domini fisici condivisi da decine di processi del sistema operativo<sup>1</sup>, l'assegnazione di una quota energetica a uno specifico Process ID (PID) richiede metodi di disaggregazione con diverso statuto scientifico.

La **misurazione diretta per processo** produce una misura reale soltanto quando un singolo processo monopolizza in via esclusiva il dominio hardware su nodo bare-metal isolato; sui sistemi multitasking generici non esistono contatori hardware nativi per PID<sup>1</sup>. In alternativa, la **misurazione differenziale rispetto a un controllo senza workload** produce una misura differenziale affidabile a patto che l'ambiente sia stazionario tra test e controllo<sup>1</sup>.

Tutti gli approcci basati sulla ripartizione software di un dominio condiviso producono invece **attribuzioni modellistiche o stime**. L'attribuzione **basata sul tempo CPU** (usata da Scaphandre<sup>11</sup> e dal fallback process di CodeCarbon<sup>10</sup>) divide l'energia del package in proporzione alla frazione di tempo CPU usata dal processo; pur essendo portabile ovunque, ignora la frequenza operativa effettiva e tratta in modo identico istruzioni a basso consumo e operazioni vettoriali o stalli di memoria<sup>6</sup>. L'attribuzione **basata sull'utilizzo dei core** o sui **cicli CPU** (sfruttando i registri APERF/MPERF per pesare i cicli effettivi sotto DVFS) corregge le distorsioni legate alle frequenze asincrone tra core, ma resta cieca alla natura delle istruzioni eseguite. I metodi basati su **istruzioni, workload e contatori microarchitetturali (PMC)** accoppiati a **modelli di regressione** (come il modello temperatura+PMC di Goel con errori mediani 0,3–10,1% su SPEC2006<sup>1</sup> o la regressione auto-calibrante di **SmartWatts**<sup>19</sup>) migliorano la sensibilità al carico reale, ma scontano due limiti fisici dimostrati: la maggior parte dei processori consente di leggere simultaneamente solo 2–8 contatori PMC imponendo un multiplexing che riduce la precisione<sup>1</sup>, e le relazioni tra PMC e potenza sono spesso non lineari con errori per sottosistema fino al 10–14% in media secondo McCullough et al.<sup>15</sup>. Infine, i **modelli di machine learning** (come Random Forest per la classificazione di hotspot<sup>1</sup> o GNN come LLMCO2 sui grafi dei kernel<sup>1</sup>) e la scomposizione per **isolated kernel replay** su GPU NVIDIA (<img src="./immagini/media/image54.png" style="width:3.13404in;height:0.20894in" />) costituiscono stime interpretative utili a spiegare i trend, ma presentano residui non additivi dovuti alla concorrenza dei kernel in produzione<sup>1</sup>.

|  |  |  |
|----|----|----|
| **Metodo di attribuzione** | **Classificazione epistemica** | **Difendibilità scientifica e condizioni d'uso** |
| Diretta per processo (su nodo dedicato esclusivo) | Misura di dominio | Massima difendibilità quando un solo workload occupa il nodo bare-metal isolato<sup>1</sup> |
| Differenziale vs controllo senza workload | Misura differenziale | Molto difendibile per benchmark controllati con baseline pre/post stazionaria<sup>1</sup> |
| Regressione auto-calibrante su PMC (SmartWatts) | Stima modellistica calibrata | Difendibile su server Linux multi-tenant/container dove l'isolamento è impossibile<sup>19</sup> |
| Modelli basati su istruzioni / ML / kernel replay | Stima modellistica | Utile per analisi diagnostica per fase/operatore; richiede calibrazione locale e dichiarazione del residuo<sup>1</sup> |
| Cicli CPU effettivi / utilizzo core (APERF/MPERF) | Attribuzione modellistica | Accettabile con cautela se DVFS è attivo e manca perf completo; ignora intensità microarchitetturale |
| Proporzionale al tempo CPU | Attribuzione modellistica euristica | Bassa fedeltà scientifica su carichi eterogenei (AVX, stalli I/O, DRAM); accettabile solo come stima grossolana dichiarata<sup>10</sup> |

## 6. Disegno sperimentale e statistica

Un protocollo sperimentale rigoroso per CasualWatt deve prevenire il confondimento sistematico prima ancora dell'analisi statistica<sup>1</sup>. Per quanto riguarda il **numero di ripetizioni**, i protocolli empirici in letteratura indicano 5 ripetizioni come soglia minima esplorativa (usata in campagne su larga scala con CodeCarbon<sup>1</sup> e per il contatore cumulativo NVML sulle ultime 5 iterazioni profilate<sup>1</sup>), 10 ripetizioni per benchmark ingegneristici controllati (come il Green Metrics Tool su Windows 11<sup>2</sup>) e **30 ripetizioni** come standard raccomandato per validazioni scientifiche robuste (come nei protocolli didattici e di ricerca di EnergiBridge e sui testbed di laboratorio a 100 Hz<sup>1</sup>). Le **finestre di misurazione** devono rispettare il sensore più lento della catena: ≥10 ms (preferibilmente multipli di secondi) per RAPL campionando tra 10 ms e 100 ms<sup>4</sup>, ≥1 s per letture basate su nvmlDeviceGetPowerUsage o IPMI<sup>3</sup>, e almeno 30 s per ciascuna delle tre finestre di calibrazione della baseline<sup>1</sup>. L'intervallo predefinito di 15 s di CodeCarbon<sup>10</sup> va ridotto a 50–200 ms per evitare sottocampionamento<sup>1</sup>.

La **sincronizzazione tra contatori** ed eventi applicativi deve poggiare su un singolo clock monotono ad alta risoluzione (CLOCK_MONOTONIC su Linux, QueryPerformanceCounter() abbinato a timeBeginPeriod(1) su Windows<sup>2</sup>). Ogni campagna deve iniziare con un **warm-up** termico e software (1–5 minuti di carico preparatorio CPU<sup>5</sup> o almeno 10 richieste preliminari di inferenza LLM scartate dal computo<sup>1</sup>), seguito da 10 s di pausa tra ripetizioni consecutive per l'estinzione dei *power tail states*<sup>1</sup>. Quando si confrontano alternative software o modelli, l'**ordine degli esperimenti** va randomizzato o alternato a blocchi (ABAB) includendo **test di controllo** (*no-op* o *resident floor*<sup>1</sup>) per separare la deriva temporale dagli effetti reali. Le **condizioni ambientali** (temperatura ambiente e dei package CPU/GPU) vanno registrate continuamente per garantire **stabilità termica** ed escludere run affetti da throttling<sup>5</sup>. Per il **rilevamento delle anomalie** e la **gestione dei dati mancanti**, CasualWatt deve intercettare e scartare letture negative da doppio overflow RAPL<sup>1</sup>, campioni duplicati *stale*<sup>4</sup> e outlier esterni a ±2σ dovuti a picchi di sistema<sup>1</sup>, registrando esplicitamente null con codice di errore senza mai interpolare silenziosamente finestre invalide<sup>3</sup>.

Poiché le tracce energetiche reali presentano code asimmetriche verso l'alto<sup>1</sup>, l'analisi statistica deve affiancare alla **media** e **deviazione standard (**<img src="./immagini/media/image10.png" style="width:0.10055in;height:0.22624in" />**)** indicatori non parametrici quali **mediana** e **intervallo interquartile (IQR)**, oltre al coefficiente di variazione (<img src="./immagini/media/image40.png" style="width:0.93822in;height:0.2111in" />)<sup>1</sup>. Gli **intervalli di confidenza al 95%** su campioni finiti vanno calcolati tramite **bootstrap** non parametrico (10.000 ricampionamenti) evitando assunzioni di normalità non verificate. Nei confronti tra configurazioni o rispetto al controllo si impiegano test appaiati (t-test appaiato o Wilcoxon con p \< 0,05) insieme alla dimensione dell'effetto (**Cohen's d \> 0,8**<sup>1</sup>) e all'**analisi della varianza (ANOVA)** per scomporre l'influenza di modello, quantizzazione, contesto e hardware, oltre a modelli di **regressione** non lineare per curve parametriche<sup>1</sup>.

Per distinguere una reale differenza energetica dal rumore di fondo e quantificare la precisione complessiva, occorre propagare analiticamente le varianze sull'energia incrementale <img src="./immagini/media/image43.png" style="width:1.95837in;height:0.20858in" />:

<img src="./immagini/media/image45.png" style="width:6.45833in;height:0.59171in" />

Questa relazione dimostra che l'incertezza della baseline <img src="./immagini/media/image42.png" style="width:0.72157in;height:0.20949in" /> si moltiplica linearmente per la durata <img src="./immagini/media/image46.png" style="width:0.2559in;height:0.20937in" /> della misura<sup>7</sup>. Un effetto misurato è distinguibile dal rumore soltanto quando il rapporto segnale/rumore <img src="./immagini/media/image44.png" style="width:1.84118in;height:0.20844in" /> supera almeno la soglia minima 3,0 e la differenza osservata supera l'errore sistematico strumentale noto del sensore. L'analisi deve infine separare la **ripetibilità** (CV delle repliche nella stessa sessione/macchina) dalla **riproducibilità** (coerenza delle mediane su macchine, OS e giornate differenti)<sup>1</sup>.

## 7. Misurazione di LLM locali e cloud

L'inferenza dei Large Language Models presenta una struttura bifasica con profili elettrici opposti<sup>1</sup>. Durante la fase di **prefill**, l'intero prompt di ingresso (<img src="./immagini/media/image35.png" style="width:0.2644in;height:0.21632in" /> token) è elaborato in parallelo in un regime *compute-bound* con complessità quadratica nell'attenzione (senza *prefix caching*); durante la fase di **decoding**, ogni token di uscita (<img src="./immagini/media/image31.png" style="width:0.3559in;height:0.21354in" />) è generato autoregressivamente in regime *memory-bandwidth-bound*, leggendo ad ogni passo i pesi e la KV-cache<sup>1</sup>. Ne consegue che l'energia per token generato è fortemente non lineare: il modello analitico **SweetSpot** (ICPE 2026), derivato dalla complessità di calcolo e traffico memoria del Transformer (<img src="./immagini/media/image33.png" style="width:2.91143in;height:0.20879in" /> nella forma base FLOPs-only, poi estesa ai movimenti di memoria) raggiunge un MAPE dell'1,79% e dimostra che richieste sbilanciate (4096 token di prompt con 64 token di risposta) risultano fino a 33,41 volte meno efficienti per token rispetto al regime ottimale (*sweet spot*)<sup>8</sup>. Analogamente, **ENERGYLENS** mostra come i modelli lineari producano un MAPE del 127,6% su Mistral-7B rispetto all'11,3–13,0% di modelli parametrici chiusi che separano parallelismo tensoriale (TP), parallelismo di pipeline (PP), batch size e lunghezza di sequenza<sup>1</sup>. Inoltre, l'aumento del batch size ammortizza il *resident floor* migliorando l'efficienza per token fino a 11,2× su Llama-3.2-1B a contesto 512, ma tale vantaggio si riduce a 3,7× a contesto 4096<sup>1</sup>. I benchmark di **TokenPowerBench** confermano che motori ottimizzati come TensorRT-LLM e vLLM consumano circa 3× in più in prefill rispetto a DeepSpeed/Transformers ma riducono l'energia totale per token del 25–40%, mentre i modelli Mixture-of-Experts (Mixtral-8×7B) riducono l'energia per token di 2–3× rispetto a modelli densi di qualità comparabile<sup>12</sup>.

Nei **modelli locali** (es. Ollama, vLLM), CasualWatt può misurare direttamente i domini GPU/CPU/DRAM dell'host; tuttavia, la separazione tra prefill e decoding mediante l'evento di ricezione del primo token (Time-To-First-Token, TTFT) è metodologicamente valida soltanto per esecuzioni seriali (batch_size = 1), poiché nel batching continuo richieste diverse si sovrappongono tra fasi, e comunque rappresenta un proxy lato host subordinato alla risoluzione minima ≥1 s quando si usa nvmlDeviceGetPowerUsage<sup>3</sup>. Nei **modelli cloud e API**, l'hardware remoto è inaccessibile<sup>1</sup>: CasualWatt deve separare il modesto consumo locale del client dal consumo remoto stimato tramite metadati (token, modello, latenza, PUE, intensità di rete). Per quanto riguarda il **trasferimento dati in rete**, Aslan et al. (2018) hanno documentato un dimezzamento storico dell'intensità elettrica media (kWh/GB) ogni ~2 anni nelle reti fisse dei paesi sviluppati<sup>18</sup>; tuttavia, studi più recenti (citati nella letteratura di ecologia industriale 2024–2026) evidenziano che l'uso di moltiplicatori lineari per byte trasferito sovrastima il consumo marginale reale delle reti core e dei datacenter<sup>18</sup>. Per richieste testuali API (pochi kilobyte), la componente di rete è trascurabile rispetto al calcolo GPU remoto e va riportata separatamente come stima incerta.

|  |  |  |  |  |  |  |
|----|----|----|----|----|----|----|
| **Strumento / Modello** | **Cosa misura realmente** | **Cosa stima / modella** | **Dati richiesti** | **Hardware / OS supportati** | **Assunzioni e limiti scientifici** | **Idoneità per CasualWatt** |
| **EcoLogits**<sup>1</sup> | Nessuna misura hardware | Energia GPU/server API, PUE, impatti GWP, ADPe, PE e *embodied* (Boavizta) | Provider, nome modello, token input/output | Indipendente (solo API cloud) | Stima speculativa (*guesstimate*) per architetture proprietarie; assume A100 quantizzate; ignora rete, device utente e variabilità oraria della rete elettrica<sup>1</sup> | **Alta** come modulo isolato esclusivo per chiamate API remote |
| **SweetSpot**<sup>8</sup> | Tracce reali GPU usate in calibrazione | Energia per token e totale in funzione non lineare di <img src="./immagini/media/image35.png" style="width:0.2644in;height:0.21632in" /> e <img src="./immagini/media/image31.png" style="width:0.3559in;height:0.21354in" /> | Parametri <img src="./immagini/media/image32.png" style="width:0.16294in;height:0.2095in" /> calibrati, <img src="./immagini/media/image38.png" style="width:0.7156in;height:0.20776in" /> | Modello analitico (calibrato su GPU datacenter) | Richiede fitting empirico per coppia modello/GPU; valido entro il range di sequenza campionato<sup>8</sup> | **Molto alta** come modello predittivo locale calibrabile |
| **TokenPowerBench**<sup>3</sup> | GPU (NVML), CPU/DRAM (RAPL), nodo (IPMI) | Proxy TTFT prefill/decode su batch=1 | Prompt, motore (vLLM, TRT-LLM, ecc.), permessi root | Linux, GPU NVIDIA, Intel RAPL, IPMI | Restituisce null sotto 1 s per NVML power/IPMI; confini TTFT sono proxy host, non confini esatti dei kernel<sup>3</sup> | **Riferimento architetturale primario** per LLM locali |
| **CodeCarbon**<sup>1</sup> | Linux RAPL, Windows 11 EMI, RPi5 PMIC, powermetrics, NVML, AMDSMI | Fallback TDP×carico (curva cubica/lineare), RAM per-DIMM (5 W x86), PUE, CO₂ | Modello CPU o carico psutil, regione | Linux, Windows, macOS (Intel, AMD, ARM, NVIDIA, AMD GPU) | Campionamento default 15 s inadatto a inferenze brevi; fallback TDP soggetto a errori 15–20%; RAM statica; no rete/disco<sup>1</sup> | **Media** per fallback cross-platform, da correggere su timing e gating |
| **EnergiBridge**<sup>5</sup> | MSR CPU, NVML, clock, temp., RAM usata a intervallo fisso | Integrazione energia da campioni per comando eseguito | Privilegi root/cap_sys_rawio o Admin+driver | Linux, Windows, macOS (x86, Apple M, NVIDIA/AMD/Intel GPU) | Dipende su Windows da driver kernel (PawnIO/LibreHardwareMonitor); misura l'intero dominio durante il comando<sup>5</sup> | **Alta** come backend multipiattaforma locale |
| **pyJoules**<sup>1</sup> | Linux Intel RAPL, NVIDIA NVML (Volta+) | Compensazione singolo overflow RAPL | Linux, CPU Intel, GPU NVIDIA Volta+ | Solo GNU/Linux | Nessun supporto Windows/macOS; fallisce in caso di doppio overflow nella medesima finestra<sup>1</sup> | **Bassa** per CasualWatt (solo riferimento Linux) |
| **Scaphandre**<sup>2</sup> | Linux Powercap, Windows ScaphandreDrv, QEMU virtiofs | Attribuzione per PID proporzionale al tempo CPU | Root / Admin | Linux (Intel/AMD Zen), Windows | Non misura GPU né periferiche; su AMD manca DRAM e core; assunzione lineare sul tempo CPU<sup>11</sup> | **Media** per riferimento driver Windows e monitoraggio CPU |
| **PowerAPI / SmartWatts**<sup>19</sup> | RAPL (PKG, DRAM) + perf PMCs | Consumo CPU/DRAM per container/processo via modello auto-calibrante | hwpc-sensor, perf_event, DB (MongoDB/InfluxDB) | Solo Linux bare-metal | Limiti di linearità locale dei PMC<sup>15</sup>; complessità infrastrutturale elevata<sup>19</sup> | **Alta** su server Linux multi-tenant per disaggregazione PID |

In virtù del divieto assoluto di doppio conteggio, CasualWatt non deve mai sommare stime di **EcoLogits** con misure locali di **CodeCarbon** o **EnergiBridge** riferite alla stessa richiesta (poiché EcoLogits modella il datacenter remoto e il client locale rileva solo l'overhead di chiamata)<sup>1</sup>, né sommare PP0 con PKG, né aggregare valori disaggregati da **SmartWatts** con i contatori RAPL grezzi<sup>1</sup>.

## 8. Analisi critica del caso sperimentale

Il test preliminare eseguito su **Windows 11** mediante lettura energetica del package CPU ha registrato <img src="./immagini/media/image34.png" style="width:1.54984in;height:0.20819in" /> in <img src="./immagini/media/image39.png" style="width:1.31058in;height:0.20877in" /> (potenza media lorda 28,923 W) per elaborare 30 richieste e generare 960 token (media 32 token/richiesta)<sup>1</sup>. Il confronto tra la baseline impiegata nel test (<img src="./immagini/media/image36.png" style="width:1.33193in;height:0.20848in" /> su finestra di ~60 s) e una baseline misurata in precedenza (<img src="./immagini/media/image28.png" style="width:1.33193in;height:0.20848in" />) evidenzia la fragilità critica del risultato<sup>7</sup>.

|  |  |  |  |
|----|----|----|----|
| **Grandezza calcolata** | **Con baseline test B1=19,47 WB_1 = 19,47\text{ W}B1​=19,47 W** | **Con baseline precedente B0=15,19 WB_0 = 15,19\text{ W}B0​=15,19 W** | **Effetto dello scarto** |
| Energia lorda per token (<img src="./immagini/media/image30.png" style="width:0.79065in;height:0.20929in" />) | 2,548 J/token | 2,548 J/token | Invariata (include intero fondo di sistema)<sup>7</sup> |
| Energia di baseline (<img src="./immagini/media/image55.png" style="width:0.58413in;height:0.21029in" />) | 1646,34 J (67,32% di <img src="./immagini/media/image85.png" style="width:0.36205in;height:0.21022in" />) | 1284,44 J (52,52% di <img src="./immagini/media/image85.png" style="width:0.36205in;height:0.21022in" />) | Scarto baseline ΔB = +4,28 W (+28,18% su <img src="./immagini/media/image52.png" style="width:0.24848in;height:0.21298in" />)<sup>7</sup> |
| Energia incrementale (<img src="./immagini/media/image71.png" style="width:0.3606in;height:0.20938in" />) | 799,35 J (799,63 J riportati)\* | 1161,25 J | Scarto relativo **+45,28%** (+361,90 J)<sup>7</sup> |
| Energia netta per token | 0,833 J/token (0,8327) | 1,210 J/token (1,2096) | Scarto **+45,28%** (+0,377 J/token)<sup>7</sup> |
| Energia netta per richiesta | 26,64 J/req | 38,71 J/req | Fattore di amplificazione <img src="./immagini/media/image57.png" style="width:2.02366in;height:0.20934in" /><sup>7</sup> |

\*Nota di calcolo: il valore esatto <img src="./immagini/media/image66.png" style="width:2.41681in;height:0.20915in" /> è 799,35 J; la differenza di 0,28 J rispetto al valore di 799,63 J riportato nei dati preliminari è attribuibile ad arrotondamenti intermedi di <img src="./immagini/media/image49.png" style="width:0.24848in;height:0.21298in" /> o <img src="./immagini/media/image46.png" style="width:0.2559in;height:0.20937in" /><sup>7</sup>.

La baseline non è affatto stabile: una variazione di +4,28 W (+28,18% rispetto a <img src="./immagini/media/image52.png" style="width:0.24848in;height:0.21298in" />, pari a −21,98% rispetto a <img src="./immagini/media/image49.png" style="width:0.24848in;height:0.21298in" />) è incompatibile con un esperimento scientifico controllato, specialmente se confrontata con lo scarto tipo riportato in letteratura per Windows 11 in ambiente quieto (baseline 4,1 W con CV dell'1,6% su 10 run nel Green Metrics Tool)<sup>2</sup>. Trattando <img src="./immagini/media/image52.png" style="width:0.24848in;height:0.21298in" /> e <img src="./immagini/media/image49.png" style="width:0.24848in;height:0.21298in" /> come due campioni indipendenti del fondo, la deviazione standard campionaria stimata è <img src="./immagini/media/image53.png" style="width:3.42321in;height:0.20817in" />, che propagata su 84,558 s produce un'incertezza della sola baseline pari a <img src="./immagini/media/image47.png" style="width:1.89724in;height:0.20951in" /> (±0,267 J/token), riducendo il rapporto segnale/rumore <img src="./immagini/media/image51.png" style="width:0.43764in;height:0.21291in" /> a 3,12<sup>7</sup>. In presenza di tale variabilità, raggiungere una semi-ampiezza dell'intervallo di confidenza al 95% pari al ±5% richiederebbe circa 158 ripetizioni<sup>7</sup>. L'effetto della variazione è amplificato di 2,06× perché la baseline assorbe oltre due terzi (67,32%) dell'energia totale misurata<sup>7</sup>.

Oltre all'instabilità del fondo, il caso preliminare presenta quattro potenziali errori strutturali: l'origine esatta del dato su Windows 11 non è certificata (su CPU recenti dove l'accesso a RAPL è bloccato, librerie come CodeCarbon ripiegano su stime TDP×carico con errori del 15–20%<sup>1</sup>; inoltre un *idle* di package vicino a 19,5 W suggerisce processi Windows attivi o C-state inibiti); i confini hardware escludono DRAM discreta ed eventuale GPU/iGPU esterna al package<sup>1</sup>; manca una finestra di controllo post-test che escluda una variazione del fondo durante gli 84,56 s; infine, non risultano verificati il *warm-up* termico né l'impostazione del timer di Windows a 1 ms<sup>2</sup>.

Per correggere il test occorre eseguire una diagnostica di stabilità *idle* (10 finestre consecutive da 30–60 s con tracciamento di processi concorrenti, temperature e frequenze) e progettare una nuova campagna con backend certificato (driver MSR sicuro o EMI verificato, escludendo fallback TDP), monitoraggio parallelo di GPU e stima/misura RAM, *warm-up* iniziale (almeno 60 s o 10 richieste<sup>1</sup>), 10–30 ripetizioni randomizzate intervallate da 10 s di raffreddamento, finestre di baseline pre e post da 30 s per ciascun run e una sessione di controllo *resident floor* con il modello caricato ma inattivo<sup>1</sup>. Dai numeri attuali è lecito concludere soltanto che il package CPU ha registrato 2445,69 J lordi in 84,56 s e che la stima incrementale è inaffidabile per instabilità della baseline; è metodologicamente scorretto dichiarare un consumo di 0,833 J/token o validare la metodologia.

## 9. Architettura metodologica raccomandata

CasualWatt deve implementare un motore decisionale deterministico in dodici fasi sequenziali governato da un principio **fail-closed**: nessun valore numerico può essere presentato come misura sperimentale attendibile se i prerequisiti fisici e statistici non sono soddisfatti<sup>1</sup>.

1.  **Identificazione hardware e sistema operativo**: rilevamento automatico di OS, kernel, stato bare-metal vs VM/container, famiglia CPU (Intel, AMD Zen, Apple ARM, ARM/SBC), GPU discrete/integrate, slot DIMM (via DMI/SMBIOS ove accessibile) e sorgente di alimentazione (rete AC vs batteria)<sup>1</sup>.

2.  **Scoperta dei contatori energetici disponibili**: ispezione gerarchica di Powercap/MSR su Linux, driver MSR o EMI su Windows, powermetrics su macOS, NVML/AMDSMI per GPU e interfacce esterne (Shelly/PDU/IPMI)<sup>2</sup>.

3.  **Verifica di leggibilità e affidabilità**: controllo dei privilegi (root/cap_sys_rawio/Admin), verifica di 5 letture IOCTL consecutive prive di errori (*canary*), lettura di max_energy_range_uj e unità di misura, test di avanzamento non nullo sotto micro-carico e verifica che il sensore non restituisca valori congelati o medie a 1 s usate impropriamente sotto 1 s<sup>2</sup>.

4.  **Selezione automatica del metodo più affidabile**: assegnazione della classe epistemica per ciascun componente (DIRECT_COUNTER, POWER_INTEGRATION, ANALYTICAL_CALIBRATED, HEURISTIC_ESTIMATE, UNAVAILABLE) e configurazione del campionamento (≥10 ms per RAPL; ≥1 s finestra per nvmlDeviceGetPowerUsage/IPMI; timeBeginPeriod(1) su Windows)<sup>2</sup>.

5.  **Misurazione della baseline adattiva**: stabilizzazione e acquisizione di 3 finestre *idle* pre-test da 30 s (o *resident floor* per il solo costo attivo di kernel LLM) calcolandone mediana, IQR e CV<sup>1</sup>.

6.  **Monitoraggio continuo delle condizioni operative**: campionamento parallelo di temperature CPU/GPU, frequenze effettive, processi concorrenti estranei all'albero PID target e stato AC/batteria<sup>10</sup>.

7.  **Rilevamento di interferenze e anomalie**: controllo automatico di *thermal throttling*, picchi di carico di background superiori a soglia, letture duplicate *stale* e overflow multipli dei registri<sup>1</sup>.

8.  **Misurazione del workload e baseline post-run**: acquisizione sincronizzata su clock monotono durante l'esecuzione del target (marcando l'evento TTFT per LLM locali seriali con batch_size=1<sup>3</sup>), seguita da 10 s di raffreddamento e dalla finestra *idle* post-test<sup>1</sup>.

9.  **Calcolo dell'energia incrementale**: applicazione della sottrazione *bracketed* <img src="./immagini/media/image50.png" style="width:2.25442in;height:0.20917in" /> esclusivamente se la baseline è stazionaria e in assenza di saturazione TDP/throttling<sup>1</sup>.

10. **Stima dell'incertezza**: propagazione dell'incertezza strumentale, di durata e di deriva della baseline (<img src="./immagini/media/image19.png" style="width:0.64996in;height:0.21271in" />), e calcolo degli intervalli di confidenza al 95% via bootstrap su repliche multiple<sup>1</sup>.

11. **Registrazione di provenienza e limitazioni**: generazione automatica di metadati immutabili (capabilities.json, runtime.json, environment.json) con indicazione esplicita dei domini misurati, stimati o esclusi<sup>3</sup>.

12. **Verdetto *fail-closed* a tre stati**:

    - VALID: sensori verificati, baseline pre/post stazionaria (δ_B ≤ 5%), assenza di throttling/interferenze, finestra conforme alla risoluzione del sensore, SNR ≥ 3,0;

    - UNCERTAIN: misura completata ma con deriva moderata della baseline (5% \< δ_B ≤ 15% con SNR ≥ 3,0), fallback modellistici dichiarati (es. RAM stimata o fallback TDP) o residui non trascurabili; l'output numerico è sempre vincolato alla stampa dell'intervallo di incertezza e del flag di stima;

    - UNAVAILABLE (null): permessi insufficienti, fallimento driver/IOCTL, finestra inferiore alla risoluzione del sensore (es. \<1 s con sola nvmlDeviceGetPowerUsage), doppio overflow, cambio alimentazione AC/batteria o interferenza severa (δ_B \> 15% o throttling)<sup>1</sup>. In questo stato CasualWatt **non emette alcun valore numerico puntuale**, restituendo null e la causale diagnostica<sup>3</sup>.

### Gerarchia dei metodi per componente

|  |  |  |  |  |
|----|----|----|----|----|
| **Dominio** | **Livello 1 (Massima affidabilità)** | **Livello 2 (Alta/Media affidabilità)** | **Livello 3 (Stima dichiarata)** | **Livello 4 (Fail-closed -\> UNAVAILABLE)** |
| **CPU** | Wattmetro/shunt ATX esterno (lab) + Linux Powercap/MSR su Intel bare-metal (≥10 ms)<sup>1</sup> | Driver MSR validato su Windows (PawnIO/ScaphandreDrv + timeBeginPeriod(1))<sup>2</sup>; AMD RAPL (con nota assenza DRAM/operandi)<sup>6</sup>; Windows EMI verificato<sup>1</sup> | Regressione PMC auto-calibrante (SmartWatts su Linux multi-tenant)<sup>19</sup>; fallback TDP×carico (errore ~15–20%+, flag UNCERTAIN)<sup>1</sup> | Costante fissa 85 W senza carico CPU<sup>10</sup>; misure sub-10 ms non validate<sup>4</sup> |
| **GPU** | Sonda fisica su rail/riser (lab) o nvmlDeviceGetTotalEnergyConsumption validato sulla GPU target<sup>1</sup> | nvmlDeviceGetPowerUsage / AMDSMI su finestre ≥1 s integrate con trapezi<sup>1</sup> | powermetrics (SoC unificato Apple); modello calibrato (**SweetSpot** / **ENERGYLENS**) su parametri noti<sup>1</sup> | nvmlDeviceGetPowerUsage su finestre \<1 s<sup>3</sup>; stima TDP costante senza profiling (errore fino a 4,1×)<sup>1</sup> |
| **RAM** | Sonda su rail 5 V/12 V (lab)<sup>1</sup>; Intel Server MSR_DRAM_ENERGY_STATUS<sup>1</sup>; PMIC DRAM RPi5<sup>10</sup> | Modello per-DIMM con numero reale di slot letto da SMBIOS/DMI (CodeCarbon v3)<sup>10</sup> | Modello a slot stimato (minimo 10 W x86) o 0,375 W/GB via psutil (flag ESTIMATED_STATIC)<sup>10</sup> | Attribuzione dinamica al traffico di banda in assenza di sensore |
| **Rete** | Wattmetro su NIC/switch locale (solo segmento locale in lab) | Byte trasferiti × intensità aggiornata con ampio intervallo LCA (Aslan et al.<sup>18</sup>) | Omesso esplicitamente (trascurabile per richieste testuali brevi<sup>1</sup>) | Somma di fattori kWh/GB obsoleti spacciati per misura diretta |
| **Cloud / API** | Telemetria diretta certificata esposta dal provider (attualmente proprietaria/opaca<sup>1</sup>) | Modello **SweetSpot** calibrato su modello/GPU noti + PUE noto<sup>8</sup> | **EcoLogits** / **LLMCarbon** su metadata API (token, modello, regione)<sup>1</sup> | Modello sconosciuto privo di conteggio token |

## 10. Protocollo operativo dettagliato

Il seguente protocollo operativo standard è progettato per essere implementato direttamente come ciclo di esecuzione automatizzato in CasualWatt:

1.  **Fase 0 — Verifica ambiente e sensori**: accertare l'alimentazione da rete elettrica AC (bloccando i benchmark rigorosi su batteria); eseguire il probe dei backend secondo la gerarchia di Sezione 9; impostare timeBeginPeriod(1) su Windows<sup>2</sup>; disabilitare i domini assenti o non validati registrando capabilities.json<sup>2</sup>; avviare il monitoraggio di temperatura, clock e carico dei processi estranei a 2–10 Hz.

2.  **Fase 1 — Stabilizzazione e *warm-up***: per modelli locali (Ollama/vLLM), avviare il runtime e caricare i pesi in memoria; eseguire un *warm-up* termico e software di 60–300 s (o 10 inferenze complete scartate)<sup>1</sup>; attendere 10 s a riposo per estinguere i *power tail states*<sup>1</sup>.

3.  **Fase 2 — Baseline pre-run (**<img src="./immagini/media/image22.png" style="width:0.35699in;height:0.21419in" />**)**: acquisire 3 finestre consecutive da 30 s ciascuna in stato *idle* (o *resident floor* se si isola l'energia attiva dei kernel LLM)<sup>1</sup>; calcolare la mediana <img src="./immagini/media/image22.png" style="width:0.35699in;height:0.21419in" /> e verificare che il coefficiente di variazione intra-finestra sia inferiore al 5% e che nessun processo esterno generi picchi di carico.

4.  **Fase 3 — Esecuzione e acquisizione del workload (**<img src="./immagini/media/image85.png" style="width:0.36205in;height:0.21022in" />**)**: leggere il contatore cumulativo iniziale <img src="./immagini/media/image48.png" style="width:0.23908in;height:0.21517in" /> al timestamp monotono <img src="./immagini/media/image84.png" style="width:0.16312in;height:0.20973in" /><sup>1</sup>; eseguire il workload in ordine randomizzato rispetto ad eventuali configurazioni di confronto (almeno 10 ripetizioni per studi ingegneristici, 30 per validazione scientifica<sup>1</sup>); campionare ogni 50–100 ms (mai \<10 ms su RAPL<sup>4</sup>) gestendo i *wraparound*<sup>2</sup>; per LLM seriali (batch_size=1), marcare il timestamp del primo token (TTFT) separando prefill e decoding solo se la durata di fase rispetta la risoluzione del sensore<sup>3</sup>; leggere <img src="./immagini/media/image75.png" style="width:0.23908in;height:0.21517in" /> a <img src="./immagini/media/image78.png" style="width:0.16312in;height:0.20973in" /> e attendere 10 s di raffreddamento<sup>1</sup>.

5.  **Fase 4 — Baseline post-run (**<img src="./immagini/media/image23.png" style="width:0.42408in;height:0.21204in" />**) e controllo di stazionarietà**: acquisire una finestra di controllo post-test da 30 s ottenendo <img src="./immagini/media/image23.png" style="width:0.42408in;height:0.21204in" />; calcolare la deriva <img src="./immagini/media/image82.png" style="width:2.13922in;height:0.20927in" />, la variazione termica <img src="./immagini/media/image12.png" style="width:1.13733in;height:0.2089in" />, l'energia di baseline interpolata <img src="./immagini/media/image14.png" style="width:1.72273in;height:0.20952in" /> e l'incertezza propagata <img src="./immagini/media/image19.png" style="width:0.64996in;height:0.21271in" />.

6.  **Fase 5 — Gating *fail-closed* e reportistica**: applicare i criteri di Sezione 9 per classificare l'esito in VALID, UNCERTAIN o UNAVAILABLE (null), esportando in JSON/CSV sia l'energia lorda sia l'energia incrementale, il metodo per ciascun dominio, mediana, IQR, media, deviazione standard e intervallo di confidenza al 95% calcolato via bootstrap.

## 11. Criteri di validazione e accettazione

La validazione sperimentale di CasualWatt deve dimostrare la correttezza delle letture attraverso quattro campagne comparative incrociate: confronto simultaneo tra contatori software (Powercap, Windows driver MSR/EMI, NVML) e strumentazione fisica esterna calibrata a monte dell'alimentatore (smart plug Shelly a 1 Hz, PDU di rack o analizzatori ad alta frequenza a 100 Hz come SmartPower 3 / ZES LMG670<sup>1</sup>) su microbenchmark CPU, carichi GPU CUDA e inferenza LLM; confronto tra sistemi operativi (Linux vs Windows 11 in dual-boot sul medesimo hardware); confronto tra configurazioni hardware (Intel vs AMD Zen per verificare l'impatto della DRAM mancante su AMD<sup>25</sup>, e diverse GPU NVIDIA); analisi di ripetibilità intra-giorno e riproducibilità inter-giorno su 30 ripetizioni.

|  |  |  |  |
|----|----|----|----|
| **Metrica** | **Definizione quantitativa** | **Soglia di accettazione proposta** | **Origine della soglia** |
| Errore assoluto (<img src="./immagini/media/image18.png" style="width:0.33131in;height:0.21298in" />) | <img src="./immagini/media/image17.png" style="width:1.12775in;height:0.20927in" /> o <img src="./immagini/media/image15.png" style="width:1.08652in;height:0.21029in" /> | Deriva di ricalibrazione modelli per processo ≤ 2,0 W | **Da documentazione tecnica**: soglia predefinita di ricalibrazione SmartWatts<sup>19</sup> |
| Errore relativo (MAPE) | <img src="./immagini/media/image16.png" style="width:1.83503in;height:0.20905in" /> | ≤ 5–10% per RAPL/NVML su delta attivi; ≤ 15% per modelli LLM calibrati; 15–20% per fallback TDP marcato UNCERTAIN | **Da letteratura**: RAPL/NVML ±5–10% (\<2% Haswell)<sup>1</sup>, IrEne \<10%<sup>1</sup>, SweetSpot 1,79%<sup>16</sup>, ENERGYLENS 11,3–13,0%<sup>1</sup>, fallback TDP 15–20%<sup>1</sup>; Windows EMI **da determinare sperimentalmente** |
| Bias sistematico | <img src="./immagini/media/image13.png" style="width:1.76541in;height:0.20906in" /> | Bias costante di PSU/scheda madre caratterizzato via regressione e monotonia preservata | **Da letteratura / Sperimentale**: l'offset di fondo non telemetrato va **determinato sperimentalmente** per macchina contro wattmetro<sup>1</sup> |
| Accuratezza (correlazione e vicinanza al riferimento) | Correlazione di rango ρ di Spearman e scarto dal riferimento calibrato | ρ ≥ 0,95 rispetto al wattmetro esterno sui delta di carico | **Da letteratura**: Goel misura ρ = 0,9858 tra RAPL e ATX CPU<sup>1</sup> |
| Precisione (dispersione delle repliche) | Deviazione standard <img src="./immagini/media/image10.png" style="width:0.10055in;height:0.22624in" /> o IQR su <img src="./immagini/media/image11.png" style="width:0.12858in;height:0.23145in" /> repliche identiche | Dispersione compatibile con rilevabilità di variazioni ≥ 10–15% (Cohen's d \> 0,8; p \< 0,05) | **Da letteratura**: soglie adottate nella validazione empirica software<sup>1</sup> |
| Ripetibilità | Coefficiente di variazione intra-sessione <img src="./immagini/media/image69.png" style="width:1.58113in;height:0.20927in" /> | CV ≤ 5% (obiettivo ≤ 2% in ambiente controllato) | **Da letteratura**: GMT su Windows 11 raggiunge CV = 1,6%<sup>2</sup>; soglia ≤ 5% tra finestre nel protocollo replay GPU<sup>1</sup> |
| Riproducibilità | Scarto relativo tra mediane di sessioni, giorni o OS differenti | Scarto ≤ 10% a parità di hardware (test di equivalenza) | **Da determinare sperimentalmente** nella campagna multi-OS di CasualWatt |
| Incertezza | Incertezza propagata <img src="./immagini/media/image19.png" style="width:0.64996in;height:0.21271in" /> e IC 95% bootstrap | Rapporto segnale/rumore <img src="./immagini/media/image62.png" style="width:2.43671in;height:0.20886in" /> (consigliato ≥ 5,0) | **Proposta progettuale** derivata dall'analisi di propagazione sul caso preliminare (SNR = 3,12 insufficiente)<sup>7</sup> |
| Stabilità della baseline | Deriva relativa <img src="./immagini/media/image58.png" style="width:1.80085in;height:0.20913in" /> | δ_B ≤ 5% per VALID; 5% \< δ_B ≤ 15% per UNCERTAIN; \> 15% per UNAVAILABLE | **Proposta progettuale / Da determinare sperimentalmente** alla luce dell'amplificazione 2,06× nel caso preliminare<sup>7</sup> |

## 12. Limiti, rischi e questioni aperte

L'affidabilità di CasualWatt è vincolata da limiti tecnologici e questioni ancora aperte nella ricerca sui sistemi informatici. In primo luogo, le restrizioni di sicurezza dei sistemi operativi ostacolano l'accesso diretto ai registri: su Linux la lettura di Powercap richiede root per mitigare CVE-2020-8694<sup>11</sup>, mentre su Windows 11 l'uso di driver kernel di terze parti per gli MSR incontra blocchi di firma, Windows Defender e protezioni VBS/HVCI dopo la deprecazione di WinRing0<sup>2</sup>. In secondo luogo, i registri RAPL costituiscono modelli proprietari non documentati nei dettagli interni<sup>1</sup>: su AMD Zen mancano il dominio DRAM e la sensibilità ai dati degli operandi<sup>6</sup>, mentre su GPU NVIDIA il contatore cumulativo NVML mostra sensibilità non trascurabili alla frequenza di polling<sup>4</sup> e la lettura di potenza a 1 s impedisce l'analisi di singoli step di decoding sub-secondo<sup>1</sup>.

Restano inoltre **questioni aperte** prive di sufficiente copertura nella letteratura sperimentale esaminata: manca una caratterizzazione metrologica indipendente dell'errore e della latenza di aggiornamento di **Windows 11 EMI**, **AMD AMDSMI** e **Apple powermetrics** rispetto a wattmetri di laboratorio; manca un protocollo unificato di calibrazione incrociata tra componenti interni ed esterni su architetture eterogenee<sup>1</sup>; nei sistemi cloud, l'opacità su hardware, quantizzazione, batching multi-tenant e mix elettrico orario limita strumenti come EcoLogits a stime d'ordine di grandezza<sup>1</sup>; infine, l'attribuzione causale del consumo energetico di rete tramite coefficienti kWh/GB rimane scientificamente dibattuta<sup>18</sup>.

## 13. Roadmap di implementazione

1.  **Fase 1 — Motore di acquisizione e probing hardware**: sviluppo del modulo di campionamento a basso overhead (Rust o C++ con interfaccia Python, seguendo l'architettura di EnergiBridge e TokenPowerBench<sup>3</sup>), implementando timeBeginPeriod(1) su Windows<sup>2</sup>, gestione di overflow RAPL<sup>2</sup>, probing automatico per CPU/GPU/RAM e generazione del manifesto capabilities.json con stato UNAVAILABLE per sensori assenti o sub-risoluzione.

2.  **Fase 2 — Baseline adattiva e motore statistico *fail-closed***: implementazione della sequenza *warm-up*, 3 finestre pre-run da 30 s, monitoraggio processi di background/temperature/frequenze, controllo post-run, calcolo di <img src="./immagini/media/image19.png" style="width:0.64996in;height:0.21271in" />, bootstrap non parametrico per IC 95% e classificazione automatica VALID/UNCERTAIN/UNAVAILABLE.

3.  **Fase 3 — Modulo LLM locale e API Cloud**: integrazione dei parser per runtime locali (Ollama/vLLM) con supporto al *resident floor* e alla marcatura TTFT seriale<sup>1</sup>; integrazione separata e non sommativa di EcoLogits per API remote e di un modulo di fitting non lineare basato su SweetSpot per la previsione per token su configurazioni calibrate<sup>1</sup>.

4.  **Fase 4 — Campagna di validazione con wattmetro esterno**: esecuzione di test comparativi su almeno due piattaforme reali (workstation Windows 11/Linux Intel+NVIDIA e nodo AMD) accoppiate a misuratore elettrico esterno calibrato (smart plug o analizzatore a 100 Hz<sup>1</sup>), ripetendo il caso sperimentale preliminare su 30 run randomizzati per determinare empiricamente accuratezza e soglie di Windows EMI e dei fallback.

## 14. Bibliografia scientifica e documentazione tecnica

1.  McCullough, J. C., Agarwal, Y., Chandrashekar, J., Kuppuswamy, S., Snoeren, A. C., & Gupta, R. K. (2011). Evaluating the Effectiveness of Model-Based Power Characterization. *Proceedings of the 2011 USENIX Annual Technical Conference (USENIX ATC 11)*<sup>15</sup>.

2.  Hähnel, M. et al. (2012). Studio sull'utilizzo dei sensori Intel RAPL per brevi percorsi di codice (framework HAECER), citato in<sup>1</sup>.

3.  Goel, B. (2014). *Measurement, Modeling, and Characterization for Power-Aware Computing*. Division of Computer Engineering, Chalmers University of Technology, Göteborg, Sweden<sup>1</sup>.

4.  Aslan, J., Mayers, K., Koomey, J. G., & France, C. (2018). Electricity Intensity of Internet Data Transmission: Untangling the Estimates. *Journal of Industrial Ecology*, 22(4), 785–798, DOI: 10.1111/jiec.12630<sup>18</sup>.

5.  Khan et al. (2018). *RAPL in Action: Experiences in Using RAPL for Power Measurements* (studio su accuratezza, frequenza di aggiornamento e overhead di RAPL), citato in<sup>14</sup>.

6.  Progetto SmartWatts / Spirals (University of Lille & Inria) (2020). *SmartWatts: Self-Calibrating Software-Defined Power Meter for Containers*, arXiv:2001.02505<sup>19</sup>.

7.  Schöne, R., Ilsche, T., Bielert, M., Velten, M., Schmidl, M., & Hackenberg, D. (2021). Energy Efficiency Aspects of the AMD Zen 2 Architecture. *IEEE Cluster*, pp. 562–571, DOI: 10.1109/Cluster48925.2021.00087, arXiv:2108.00808<sup>6</sup>.

8.  Jay, M., Ostapenco, V., Lefèvre, L., Trystram, D., Orgerie, A.-C., & Fichel, B. (2023). An experimental comparison of software-based power meters: focus on CPU and GPU. *23rd IEEE/ACM International Symposium on Cluster, Cloud and Internet Computing (CCGrid 2023)*, pp. 1–13, DOI: 10.1109/CCGrid57682.2023.00020<sup>28</sup>.

9.  Sallou, J., Cruz, L., & Durieux, T. (2023). EnergiBridge: Empowering Software Sustainability through Cross-Platform Energy Measurement. *arXiv:2312.13897*, DOI: 10.48550/ARXIV.2312.13897<sup>23</sup>.

10. Brandt, C., & Barba Roque, E. (2026). Reliable cross-platform energy measurements with EnergiBridge. *Tutorial EASE 2026*, Glasgow<sup>5</sup>.

11. Pizzini Cavagna, H., Proia, A., Madella, G., Esposito, G. B., Antici, F., Cesarini, D., Kiziltan, Z., & Bartolini, A. (2026). SweetSpot: An Analytical Model for Predicting Energy Efficiency of LLM Inference. *Proceedings of the 17th ACM/SPEC International Conference on Performance Engineering (ICPE '26)*, Florence, DOI: 10.1145/3777884.3797011, arXiv:2602.05695<sup>8</sup>.

12. Niu, C., Zhang, W., Li, J., Zhao, Y., Wang, T., Wang, X., & Chen, Y. (2026). TokenPowerBench: Benchmarking the Power Consumption of LLM Inference. *Fortieth AAAI Conference on Artificial Intelligence (AAAI-26)*, arXiv:2512.03024<sup>3</sup>.

13. Özcan, M., Wiesner, P., Weiß, P., & Kao, O. *Quantifying the Energy Consumption and Carbon Emissions of LLM Inference via Simulations*. Minerva University & TU Berlin<sup>1</sup>.

14. *Windows Integration into the Green Metrics Tool: Energy Measurement of Native Windows Applications via RAPL*<sup>2</sup>.

15. *Evaluating the Influence of Measurement Frequency on Energy Readings Using Intel RAPL and NVIDIA NVML*<sup>4</sup>.

16. Documentazione tecnica ufficiale: Microsoft Learn *Energy Metering Interface (EMI)* (emi.h, GUID_DEVICE_ENERGY_METER)<sup>1</sup>; NVIDIA *NVML API Reference Guide*<sup>17</sup>; CodeCarbon (docs.codecarbon.io)<sup>1</sup>; EcoLogits (ecologits.ai)<sup>1</sup>; PowerAPI / SmartWatts (powerapi.org)<sup>19</sup>; Scaphandre (casrai.org/guides/scaphandre)<sup>11</sup>; pyJoules<sup>1</sup>.

## Conclusione esplicita

**Qual è il metodo scientificamente più affidabile per misurare l'energia aggiuntiva consumata da un'applicazione software, quando il consumo di fondo del computer varia nel tempo?**

Il metodo scientificamente più affidabile consiste nell'integrare tre pilastri complementari piuttosto che affidarsi a una singola lettura di riposo o a un modello statistico isolato. In primo luogo, occorre acquisire **contatori energetici cumulativi di dominio validati** (Linux Powercap/RAPL per Intel CPU con campionamento ≥10 ms, contatore cumulativo NVML validato per GPU, e wattmetro fisico esterno come riferimento indipendente dell'intero nodo), evitando l'integrazione di campioni di potenza filtrati su finestre troppo brevi<sup>1</sup>. In secondo luogo, dopo un adeguato *warm-up* termico e software, bisogna impiegare una **baseline adattiva a finestre accoppiate pre e post esecuzione (*bracketed baseline*)**, combinata con un **controllo controfattuale del *resident floor*** per i sistemi AI, con il monitoraggio continuo di temperatura, frequenza e processi estranei e con **ripetizioni randomizzate** (10–30 run) separate da pause di raffreddamento di 10 s; su sistemi Linux multi-tenant dove il fondo varia per carichi concorrenti non arrestabili, tale schema va affiancato alla disaggregazione auto-calibrante basata su contatori architetturali rispetto a RAPL (modello SmartWatts)<sup>1</sup>. In terzo luogo, l'intero processo deve essere protetto da un **gating *fail-closed* con propagazione dell'incertezza**: ogni volta che la deriva pre/post della baseline, la saturazione del TDP, il *thermal throttling* o un rapporto segnale/rumore inferiore a 3 invalidano la sottrazione lineare, CasualWatt deve rifiutare di presentare un valore incrementale come misura certa, restituendo l'energia lorda accompagnata dall'intervallo di incertezza o dichiarando il risultato non disponibile<sup>1</sup>.

#### Bibliografia

1.  Tesi, uploaded:Tesi

2.  Energy Measurement of Native Windows Applications via RAPL, [<u>https://www.researchgate.net/publication/414085285_Windows_Integration_into_the_Green_Metrics_Tool_Energy_Measurement_of_Native_Windows_Applications_via_RAPL</u>](https://www.researchgate.net/publication/414085285_Windows_Integration_into_the_Green_Metrics_Tool_Energy_Measurement_of_Native_Windows_Applications_via_RAPL)

3.  TokenPowerBench: Benchmarking the power consumption of LLM, [<u>https://github.com/chenxuniu/TokenPowerBench</u>](https://github.com/chenxuniu/TokenPowerBench)

4.  Evaluating the Influence of Measurement Frequency on Energy, [<u>https://www.researchgate.net/publication/408416791_Evaluating_the_Influence_of_Measurement_Frequency_on_Energy_Readings_Using_Intel_RAPL_and_NVIDIA_NVML</u>](https://www.researchgate.net/publication/408416791_Evaluating_the_Influence_of_Measurement_Frequency_on_Energy_Readings_Using_Intel_RAPL_and_NVIDIA_NVML)

5.  Reliable cross-platform energy measurements with EnergiBridge, [<u>https://ebarba.com/files/EASE-Tutorial-EnergiBridge.pdf</u>](https://ebarba.com/files/EASE-Tutorial-EnergiBridge.pdf)

6.  Energy Efficiency Aspects of the AMD Zen 2 Architecture - arXiv, [<u>https://arxiv.org/html/2108.00808v2</u>](https://arxiv.org/html/2108.00808v2)

7.  [<u>unknown_url</u>](http://docs.google.com/unknown_url)

8.  An Analytical Model for Predicting Energy Efficiency of LLM Inference, [<u>https://cris.unibo.it/retrieve/d30adbf1-c135-4454-8207-b13beed79d07/3777884.3797011.pdf</u>](https://cris.unibo.it/retrieve/d30adbf1-c135-4454-8207-b13beed79d07/3777884.3797011.pdf)

9.  HPC HW POWER MONITORING: POWER MONITORING SYSTEMS, [<u>https://power-monitoring-e38d4d.pages.code.europa.eu/episodes/PowerMonitoring-1-PowerMonitoringSystems/</u>](https://power-monitoring-e38d4d.pages.code.europa.eu/episodes/PowerMonitoring-1-PowerMonitoringSystems/)

10. Methodology - CodeCarbon, [<u>https://docs.codecarbon.io/latest/explanation/methodology/</u>](https://docs.codecarbon.io/latest/explanation/methodology/)

11. Scaphandre: Energy Consumption Metrology Guide - CASRAI, [<u>https://casrai.org/guides/scaphandre</u>](https://casrai.org/guides/scaphandre)

12. TokenPowerBench: Benchmarking the Power Consumption of LLM, [<u>https://ojs.aaai.org/index.php/AAAI/article/view/40535/44496</u>](https://ojs.aaai.org/index.php/AAAI/article/view/40535/44496)

13. Benchmarking the Power Consumption of LLM Inference, [<u>https://www.semanticscholar.org/paper/TokenPowerBench%3A-Benchmarking-the-Power-Consumption-Niu-Zhang/dc3c631e95a31ecd1f6e674861fd8b1dbf350ac9</u>](https://www.semanticscholar.org/paper/TokenPowerBench%3A-Benchmarking-the-Power-Consumption-Niu-Zhang/dc3c631e95a31ecd1f6e674861fd8b1dbf350ac9)

14. Does GCC Compiler Development Pay for Itself? GCC Versions, [<u>https://drops.dagstuhl.de/storage/00lipics/lipics-vol394-esem2026/LIPIcs.ESEM.2026.38/LIPIcs.ESEM.2026.38.pdf</u>](https://drops.dagstuhl.de/storage/00lipics/lipics-vol394-esem2026/LIPIcs.ESEM.2026.38/LIPIcs.ESEM.2026.38.pdf)

15. Evaluating the Effectiveness of Model-Based Power Characterization, [<u>https://www.usenix.org/events/atc11/tech/final_files/McCullough.pdf</u>](https://www.usenix.org/events/atc11/tech/final_files/McCullough.pdf)

16. An Analytical Model for Predicting Energy Efficiency of LLM Inference, [<u>https://www.growkudos.com/publications/10.1145%252F3777884.3797011/reader</u>](https://www.growkudos.com/publications/10.1145%252F3777884.3797011/reader)

17. Device Queries — NVML API Reference Guide, [<u>https://docs.nvidia.com/deploy/nvml-api/latest/api/group\_\_nvmlDeviceQueries.html</u>](https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlDeviceQueries.html)

18. Electricity Intensity of Internet Data Transmission: Untangl, [<u>https://ideas.repec.org/a/bla/inecol/v22y2018i4p785-798.html</u>](https://ideas.repec.org/a/bla/inecol/v22y2018i4p785-798.html)

19. SmartWatts Formula - PowerAPI, [<u>https://powerapi.org/reference/formulas/smartwatts/</u>](https://powerapi.org/reference/formulas/smartwatts/)

20. Self-Calibrating Software-Defined Power Meter for Containers - arXiv, [<u>https://arxiv.org/html/2001.02505v1</u>](https://arxiv.org/html/2001.02505v1)

21. SmartWatts is a formula for a self-adaptive software-defined power, [<u>https://github.com/powerapi-ng/smartwatts-formula</u>](https://github.com/powerapi-ng/smartwatts-formula)

22. Energy Efficiency Aspects of the AMD Zen 2 Architecture - arXiv, [<u>https://arxiv.org/pdf/2108.00808</u>](https://arxiv.org/pdf/2108.00808)

23. tdurieux/EnergiBridge - GitHub, [<u>https://github.com/tdurieux/EnergiBridge</u>](https://github.com/tdurieux/EnergiBridge)

24. Dissecting the software-based measurement of CPU energy ... - HAL, [<u>https://hal.science/hal-04420527v3/file/TPDS3492336-accepted-after-peer-review%20%28not%20corrected%2C%20but%20shareable%29.pdf</u>](https://hal.science/hal-04420527v3/file/TPDS3492336-accepted-after-peer-review%20%28not%20corrected%2C%20but%20shareable%29.pdf)

25. Energy Efficiency Aspects of the AMD Zen 2 Architecture, [<u>https://www.computer.org/csdl/proceedings-article/cluster/2021/966600a562/1xFuTadydY4</u>](https://www.computer.org/csdl/proceedings-article/cluster/2021/966600a562/1xFuTadydY4)

26. NVML API Reference Guide - NVIDIA Documentation Hub, [<u>https://docs.nvidia.com/deploy/nvml-api/latest/pdf/NVML_API_Reference_Guide.pdf</u>](https://docs.nvidia.com/deploy/nvml-api/latest/pdf/NVML_API_Reference_Guide.pdf)

27. Can Power Draw Constrain Covert Compute? Limits of Analogue, [<u>https://arxiv.org/html/2610.07476v2</u>](https://arxiv.org/html/2610.07476v2)

28. An experimental comparison of software-based power meters - HAL, [<u>https://inria.hal.science/hal-04030223v2/file/\_CCGrid23\_\_An_experimental_comparison_of_software_based_power_meters\_\_from_CPU_to_GPU.pdf</u>](https://inria.hal.science/hal-04030223v2/file/_CCGrid23__An_experimental_comparison_of_software_based_power_meters__from_CPU_to_GPU.pdf)

29. How to estimate carbon footprint when training deep learning ... - HAL, [<u>https://hal.science/hal-04120582/document</u>](https://hal.science/hal-04120582/document)

30. An Analytical Model for Predicting Energy Efficiency of LLM Inference, [<u>https://arxiv.org/abs/2602.05695</u>](https://arxiv.org/abs/2602.05695)

31. Benchmarking the Power Consumption of LLM Inference - arXiv, [<u>https://arxiv.org/abs/2512.03024</u>](https://arxiv.org/abs/2512.03024)

32. EnergiBridge: Empowering Software Sustainability through Cross, [<u>https://arxiv.org/abs/2312.13897</u>](https://arxiv.org/abs/2312.13897)

33. Evaluating the Effectiveness of Model-Based Power Characterization, [<u>https://www.usenix.org/conference/usenixatc11/evaluating-effectiveness-model-based-power-characterization-0</u>](https://www.usenix.org/conference/usenixatc11/evaluating-effectiveness-model-based-power-characterization-0)

34. John C. McCullough - Computer Science, [<u>https://cseweb.ucsd.edu/~jmccullo/</u>](https://cseweb.ucsd.edu/~jmccullo/)

35. [<u>https://api.repository.cam.ac.uk/server/api/core/bitstreams/8ee4bacd-2113-41db-b16f-7f866e8c02d3/content</u>](https://api.repository.cam.ac.uk/server/api/core/bitstreams/8ee4bacd-2113-41db-b16f-7f866e8c02d3/content)

36. Energy-Aware Interface for Memory Allocation in Linux, [<u>https://projekter.aau.dk/projekter/files/422795221/P10.pdf</u>](https://projekter.aau.dk/projekter/files/422795221/P10.pdf)

37. Self-Calibrating Software-Defined Power Meter for Containers, [<u>https://www.researchgate.net/publication/342933263_SmartWatts_Self-Calibrating_Software-Defined_Power_Meter_for_Containers</u>](https://www.researchgate.net/publication/342933263_SmartWatts_Self-Calibrating_Software-Defined_Power_Meter_for_Containers)

38. \[2108.00808\] Energy Efficiency Aspects of the AMD Zen 2 Architecture, [<u>https://arxiv.org/abs/2108.00808</u>](https://arxiv.org/abs/2108.00808)

39. \[PDF\] An experimental comparison of software-based power meters, [<u>https://www.semanticscholar.org/paper/An-experimental-comparison-of-software-based-power-Jay-Ostapenco/db5c242551b6a7c75327565afa9c3c9f841e0930</u>](https://www.semanticscholar.org/paper/An-experimental-comparison-of-software-based-power-Jay-Ostapenco/db5c242551b6a7c75327565afa9c3c9f841e0930)

40. Mathilde Jay \| OpenReview, [<u>https://openreview.net/profile?id=~Mathilde_Jay1</u>](https://openreview.net/profile?id=~Mathilde_Jay1)

41. An experimental comparison of software-based power meters - HAL, [<u>https://inria.hal.science/hal-04030223</u>](https://inria.hal.science/hal-04030223)

42. EnergiBridge: Empowering Software Sustainability through Cross, [<u>https://dblp.org/rec/journals/corr/abs-2312-13897</u>](https://dblp.org/rec/journals/corr/abs-2312-13897)

43. Reliable cross-platform energy measurements with EnergiBridge, [<u>https://ebarba.com/talks/2026-06-10-energibridge-tutorial</u>](https://ebarba.com/talks/2026-06-10-energibridge-tutorial)

44. Giovanni B. Esposito \| alphaXiv, [<u>https://www.alphaxiv.org/@giovanni-b-esposito</u>](https://www.alphaxiv.org/@giovanni-b-esposito)

45. Benchmarking the Power Consumption of LLM Inference, [<u>https://www.researchgate.net/publication/398269622_TokenPowerBench_Benchmarking_the_Power_Consumption_of_LLM_Inference</u>](https://www.researchgate.net/publication/398269622_TokenPowerBench_Benchmarking_the_Power_Consumption_of_LLM_Inference)
