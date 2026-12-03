# Misurazione della baseline energetica e stabilizzazione operativa su Windows 11

La misurazione scientificamente difendibile del consumo energetico incrementale di un processo software richiede di sostituire la singola lettura pre-test con una baseline stimata mediante finestre multiple stabilizzate, validata da controlli di deriva post-esecuzione e integrata da prove appaiate di controllo senza carico (*load-versus-control*)<sup>1</sup>. Quando il consumo di fondo varia nel tempo a causa di transizioni termiche, stati di risparmio energetico del processore o processi in background del sistema operativo, la semplice sottrazione di una costante statica amplifica l'errore relativo in proporzione diretta al rapporto tra energia di base ed energia incrementale<sup>1</sup>. Nel caso sperimentale analizzato su Windows 11 (2445,69 J misurati in 84,558 s su 960 token), lo scostamento di +4,28 W tra due baseline (da 15,19 W a 19,47 W, pari a +28,18%) determina una variazione del +45,28% sull'energia incrementale stimata (da 799,35 J a 1161,25 J, ovvero da 0,833 a 1,210 J/token) e abbatte il rapporto segnale-rumore a 3,12, rendendo statisticamente fragile qualsiasi conclusione in assenza di un protocollo di stabilizzazione<sup>1</sup>.

Su sistemi desktop e portatili con Windows 11, l'isolamento della componente di calcolo richiede interventi reversibili su manutenzione programmata, indicizzazione, sincronizzazione cloud, criteri energetici della CPU (DVFS, Turbo Boost, C-states e Core Parking), composizione grafica (DWM) e stabilizzazione termica, senza disabilitare permanentemente la protezione antivirus, gli aggiornamenti o l'integrità della memoria (HVCI)<sup>1</sup>. La distinzione operativa tra modalità Quiet Lab (massima ripetibilità interna per isolare le leggi di scala algoritmiche) e Real-world idle (rappresentatività dell'uso reale con Turbo e stati dinamici attivi) consente di governare il compromesso tra varianza strumentale e validità ecologica, mentre il confronto con Linux evidenzia un rumore di fondo strutturalmente inferiore e l'accesso nativo ai contatori RAPL via sysfs, pur con note asimmetrie di dominio tra CPU Intel e AMD<sup>1</sup>.

## Fondamenti e definizioni della baseline energetica

In metrologia energetica del software, il concetto di *idle* non corrisponde a un'unica condizione fisica universale, ma dipende dallo stato operativo mantenuto dal sistema e dal confine di misura scelto<sup>1</sup>. La metodologia standard SPEC (*SPEC Power and Performance Methodology*) definisce *active idle* lo stato in cui il sistema sotto test (*System Under Test*, SUT) resta pienamente pronto a eseguire tutte le transazioni applicative a throughput nullo, misurato dopo il completamento del carico e di un intervallo di stabilizzazione prestabilito<sup>11</sup>. Nell'ambito del profiling su GPU per l'inferenza di modelli linguistici, un concetto parallelo è il *resident floor power*, ovvero la potenza stazionaria assorbita dopo aver caricato il modello in VRAM e inizializzato il runtime (es. CUDA) in assenza di kernel attivi<sup>1</sup>.

La *quiescenza operativa* (*system quiescence*) costituisce invece una precondizione sperimentale dinamica: indica l'assenza di attività sostenute di CPU, disco, GPU o rete generate da processi estranei all'esperimento<sup>7</sup>. Nei protocolli di qualificazione energetica Microsoft per dispositivi Windows, la quiescenza viene verificata ispezionando i processi prima del test per escludere carichi residui di sistema, mentre le linee guida di Windows Performance Recorder (WPR) fissano una soglia operativa di utilizzo CPU inferiore al 5% prima di avviare la registrazione<sup>7</sup>. Nelle suite SPECvirt e SERT, la quiescenza è garantita inserendo intervalli dedicati di *quiesce* o *sleep* (ad esempio 10 s tra un livello di carico e il successivo) per esaurire le code di I/O e gli stati energetici di coda (*power tail states*) prima della finestra di raccolta dati<sup>1</sup>.

Il *consumo minimo* fisico di un processore a riposo è determinato dalla potenza statica o di dispersione (*leakage power*), dovuta alle correnti di perdita dei transistor in assenza di commutazione logica, che nei nodi tecnologici moderni può superare il 30% del consumo totale e cresce esponenzialmente con la temperatura del silicio<sup>16</sup>. Tuttavia, le evidenze raccolte non supportano l'adozione del minimo campionario istantaneo come stimatore di baseline per il calcolo dell'energia incrementale: un minimo istantaneo può catturare brevi transizioni nei C-states più profondi non rappresentative del pavimento medio durante l'esecuzione, oppure artefatti di lettura dei registri RAPL dovuti a ritardi di aggiornamento quando la CPU entra in *System Management Mode* (SMM)<sup>1</sup>. I protocolli metrologici più solidi, come quello adottato da CasualWatt, sostituiscono pertanto il minimo istantaneo con stimatori robusti di tendenza centrale su finestre multiple<sup>1</sup>.

## Analisi comparativa dei metodi di stima della baseline

L'energia incrementale netta attribuibile a una finestra di esecuzione di durata <img src="./immagini/media/image6.png" style="width:1.12974in;height:0.20964in" /> è definita dalla sottrazione lineare rispetto alla potenza di base stimata <img src="./immagini/media/image4.png" style="width:0.38158in;height:0.20814in" /><sup>1</sup>:

<img src="./immagini/media/image2.png" style="width:6.45833in;height:0.51234in" />

In questa formulazione, <img src="./immagini/media/image3.png" style="width:0.40636in;height:0.20898in" /> rappresenta l'energia totale letta dal contatore cumulativo del dominio hardware (es. CPU Package) oppure integrata numericamente dalla serie temporale di potenza tramite regola dei trapezi<sup>1</sup>. Il comportamento dell'errore dipende criticamente dalla strategia adottata per stimare <img src="./immagini/media/image4.png" style="width:0.38158in;height:0.20814in" />.

|  |  |  |  |  |
|----|----|----|----|----|
| **Metodo di baseline** | **Definizione operativa** | **Condizioni di applicabilità** | **Fonti di errore principali** | **Stato nelle fonti di riferimento** |
| Statica pre-esecuzione | Unica finestra di durata fissa misurata prima del carico | Ambienti isolati (server Linux dedicati), assenza di deriva termica | Vulnerabile a picchi transitori iniziali e a deriva termica successiva | Usata nei framework di base ma sconsigliata su workstation Windows<sup>1</sup> |
| Multi-finestra robusta (pre) | Mediana delle potenze medie di almeno 3 finestre (≥ 30 s ciascuna) dopo stabilizzazione | Workstation consumer e Windows 11 con possibili micro-picchi OS | Non rileva derive lente o salti di regime insorti durante il test | Implementata nel protocollo P1 di CasualWatt contro picchi antivirus/indicizzazione<sup>1</sup> |
| Pre / Post con audit di deriva | Finestre di quiete prima e dopo il blocco attivo (diagnostica dP = P_post − P_pre) | Campagne medie e lunghe soggette a riscaldamento progressivo | Assume una variazione approssimativamente monotona tra inizio e fine | Previsto da SPEC SERT (15 s pre/post) e CasualWatt P1 (controllo dP)<sup>1</sup> |
| Dinamica / Rolling adattiva | Finestra mobile storica con ricalibrazione continua al superamento di una soglia | Carichi continui eterogenei su container o nodi multi-tenant | Rischio di contaminazione della finestra mobile da carichi residui | Implementata in PowerAPI/SmartWatts (finestra 10–60 campioni, soglia 2,0 W)<sup>17</sup>; mancano benchmark dedicati alla sola sottrazione idle |
| Condizionata / Controfattuale | Stima di P_idle condizionata a temperatura, DVFS, C-states o coppie di controllo | Sistemi con forte accoppiamento termico, DVFS dinamico o rumore di fondo residuo | Complessità di calibrazione; la regressione lineare fallisce su multi-core | Giustificata fisicamente<sup>10</sup>; attuata tramite coppie load-vs-control<sup>1</sup>; modelli parametrici completi non standardizzati |

Una singola misurazione statica prima del test è scientificamente insufficiente su sistemi Windows 11 non dedicati, poiché un evento transitorio di indicizzazione o scansione altera l'intero denominatore energetico della campagna<sup>1</sup>. La mediana su almeno tre finestre da 30 s adottata in CasualWatt filtra efficacemente gli outlier brevi pre-esecuzione, ma richiede l'affiancamento di una finestra post-esecuzione per rilevare derive termiche o cambi di regime durante la run (<img src="./immagini/media/image5.png" style="width:1.60753in;height:0.20968in" />) e di blocchi sperimentali appaiati senza workload (*load-versus-control*, ad esempio 6 coppie di controllo) per separare il segnale del processo dal rumore di fondo<sup>1</sup>.

Per i metodi *rolling* puri di sottrazione dell'idle e per i modelli *condizionati* controfattuali basati su temperatura, frequenza e stati di inattività, le fonti esaminate non forniscono formulazioni standardizzate né confronti sperimentali diretti dedicati alla sola baseline a vuoto, oltre alla logica adattiva di SmartWatts che ricalibra i propri modelli di potenza rispetto a RAPL su una finestra storica di 10–60 campioni ogni volta che l'errore supera 2,0 W<sup>17</sup>. Sul fronte della modellistica predittiva, McCullough et al. hanno mostrato sperimentalmente che i modelli basati su regressione lineare di contatori hardware producono errori medi relativi dell'1–3% a livello di intero sistema su singolo core (2–6% su multi-core), ma salgono al 10–14% sui singoli sottosistemi come la CPU, con picchi fino al 150% su alcuni carichi<sup>20</sup>; di conseguenza, la lettura diretta di sensori hardware fisici o RAPL/EMI calibrati resta nettamente preferibile alla ricostruzione puramente modellistica della baseline<sup>1</sup>.

La sottrazione della baseline produce infine risultati non validi o fuorvianti in tre scenari ben definiti<sup>1</sup>. In primo luogo, quando il carico applicativo impedisce al package condiviso di entrare nei deep C-states: la quota fissa di risveglio del socket viene scaricata interamente sull'energia incrementale, violando l'additività in presenza di più processi<sup>1</sup>. In secondo luogo, quando il segnale incrementale è inferiore o comparabile all'incertezza della baseline e genera differenze negative: il troncamento sistematico a zero (max(0, ...)) introduce un bias positivo nelle medie aggregate, ragione per cui i protocolli più rigorosi conservano gli incrementi negativi firmati ai fini diagnostici distinguendoli dall'energia netta assoluta<sup>1</sup>. In terzo luogo, quando si sottrae o si somma su domini hardware sovrapposti (ad esempio sommando la lettura di una GPU integrata a quella del CPU Package RAPL che già la contiene), producendo doppi conteggi<sup>1</sup>.

## Gestione di autocorrelazione, deriva, changepoint e criteri quantitativi

L'analisi delle serie temporali di potenza richiede di distinguere la deriva lenta (*drift*), la correlazione seriale tra campioni ravvicinati e le discontinuità di regime (*changepoint*). La deriva è causata principalmente dall'accumulo termico nel package e nel sistema di dissipazione: l'aumento di temperatura incrementa la resistenza elettrica e le correnti di leakage statico in modo non lineare, elevando la potenza assorbita a parità di inattività logica<sup>12</sup>. Il contenimento della deriva si ottiene attraverso un warm-up preventivo (1–5 minuti secondo le linee guida EnergiBridge/EASE<sup>22</sup>), il controllo della temperatura ambiente (23 °C ±2 °C nei protocolli Microsoft<sup>7</sup>), pause di raffreddamento di 10 s tra esecuzioni consecutive<sup>1</sup> e la verifica quantitativa dello scarto tra finestre pre e post-run<sup>1</sup>.

L'autocorrelazione dei campioni deriva sia dall'inerzia termica sia dalla frequenza di aggiornamento dei contatori hardware. Uno studio sperimentale sull'influenza della frequenza di campionamento su RAPL e NVML mostra che i contatori Intel RAPL restano stabili a intervalli di 10 ms o più radi, mentre il polling sub-millisecondo introduce overhead senza guadagno di accuratezza<sup>23</sup>; inoltre, la transizione della CPU in SMM ogni circa 1,6–1,7 s può sospendere temporaneamente l'aggiornamento del registro RAPL generando campioni a incremento nullo seguiti da un recupero cumulativo<sup>1</sup>. Sul fronte GPU, nvmlDeviceGetPowerUsage restituisce su alcune architetture recenti (es. Hopper) una potenza mediata su 1 s, causando letture replicate (*stale reads*) se campionata ad alta frequenza senza verificare l'effettivo aggiornamento, motivo per cui i benchmark LLM privilegiano il contatore cumulativo nvmlDeviceGetTotalEnergyConsumption su finestre di almeno 1 s<sup>1</sup>. Nei protocolli statistici esaminati, l'autocorrelazione intra-esecuzione viene gestita integrando l'intera finestra per singola run e applicando bootstrap a cluster per task o bootstrap dei residui pesati<sup>1</sup>. Va precisato tuttavia che la letteratura raccolta non documenta l'impiego standardizzato di test formali sui residui (quali Durbin-Watson o Ljung-Box) né di algoritmi specifici di *changepoint detection* (quali CUSUM o PELT) sulle tracce idle: l'individuazione dei cambi di regime è affidata alla mediana multi-finestra, alla rimozione degli outlier a ±2σ e al superamento delle soglie di errore dei modelli adattivi<sup>1</sup>.

I criteri quantitativi di validazione della baseline e della precisione sperimentale documentati nelle fonti tecniche e scientifiche si riassumono nella tabella seguente.

|  |  |  |  |
|----|----|----|----|
| **Parametro o criterio** | **Soglia quantitativa documentata** | **Contesto e fonte di riferimento** | **Razionale metrologico** |
| Utilizzo CPU in quiescenza | \< 5% prima di avviare la misura | Microsoft WPR e linee guida DUT<sup>7</sup> | Limita interferenze OS e rumore sulla traccia |
| Stabilità inter-finestra | Scarto inter-finestra ≤ 5% (su ≥ 2 finestre valide); CV = 1,6% osservato su Windows 11 quieto | Replay energetico su GPU<sup>1</sup>; GMT su Windows 11<sup>8</sup> | Verifica l'assenza di processi parassiti variabili |
| Durata finestra idle e campionamento | Active idle ≥ 240 s in SPECpower (medie 1 s); ≥ 3 × 30 s in CasualWatt; RAPL ≥ 10 ms (50 ms / 20 Hz in CasualWatt) | SPEC Power<sup>12</sup>; CasualWatt<sup>1</sup>; studio frequenza RAPL/NVML<sup>23</sup> | Smorza eventi brevi OS ed evita artefatti SMM e overhead sub-ms |
| Significatività statistica ed effetto | Test appaiati p \< 0,05; Cohen's d \> 0,8; variazione pratica ≥ 10–15%; n = 30 ripetizioni consigliate (n ≥ 10 min) | Protocolli sperimentali Green SE ed EASE/EnergiBridge<sup>1</sup> | Separa differenze reali dal rumore di misura |
| Soglia di deriva e outlier | Errore max modello CPU/DRAM 2,0 W prima della ricalibrazione; filtraggio outlier ±2σ | PowerAPI SmartWatts<sup>17</sup>; protocollo profiling workstation<sup>1</sup> | Previene distorsioni da cambio di regime |
| Strumentazione esterna di riferimento | Wattmetro AC: incertezza \< 1%; DC: \< 1,5%; Crest Factor ≥ 3×; auto-ranging vietato; taratura ≤ 1 anno (NIST/PTB) | SPEC Power Methodology (PTDaemon)<sup>12</sup> | Garantisce validazione assoluta tracciabile alla presa |

## Tecniche reversibili per quietare Windows 11 e confronto con Linux

Su Windows 11, l'abbattimento del rumore di fondo deve rimanere reversibile e preservare l'integrità della memoria (HVCI) e la sicurezza del sistema: l'accesso ai contatori energetici della CPU tramite l'interfaccia nativa Microsoft *Energy Metering Interface* (EMI) o driver firmati aggiornati come PawnIO è infatti compatibile con HVCI/VBS attivi, evitando di dover indebolire il kernel<sup>1</sup>.

### Applicazioni, servizi e task di sistema senza disattivare sicurezza e aggiornamenti

La strategia più efficace non consiste nello spegnimento permanente dei sottosistemi di sicurezza, bensì nel loro completamento preventivo seguito da un contenimento temporaneo e reversibile<sup>7</sup>. Le linee guida ufficiali Microsoft per la preparazione del *Device Under Test* (DUT) prescrivono di installare tutti gli aggiornamenti di Windows Update, dei driver OEM/IHV (chipset, Intel Management Engine, Dynamic Tuning/DPTF, grafica), delle app del Microsoft Store e dei pacchetti gestiti tramite winget prima della campagna di misura, verificando l'assenza di riavvii pendenti e congelando gli aggiornamenti tra ripetizioni mediante la pausa temporanea di Windows Update nelle Impostazioni<sup>7</sup>. Prima dell'inizio dei test occorre eseguire una scansione completa di Microsoft Defender e avviare manualmente la Manutenzione Automatica (mschedexe.exe Start), attendendone la conclusione (che su installazioni fresche può superare 1,5 ore) affinché non venga pianificata durante le finestre di misura<sup>7</sup>.

Per evitare che Defender avvii scansioni di recupero in background pur mantenendo attiva la protezione comportamentale (DisableBehaviorMonitoring \$false), il cmdlet Set-MpPreference consente di limitare il carico CPU massimo consentito durante le scansioni (-ScanAvgCPULoadFactor), pianificarle fuori dalle giornate di laboratorio (-ScanScheduleDay), restringerle ai soli momenti di reale inattività (-ScanOnlyIfIdleEnabled) e disabilitare i *catchup scan* immediati (-DisableCatchupFullScan \$true, -DisableCatchupQuickScan \$true)<sup>27</sup>. Tutte le preferenze impostate sono reversibili tramite Remove-MpPreference<sup>30</sup>. Vanno inoltre sospesi temporaneamente la sincronizzazione di OneDrive e di eventuali account cloud secondari, verificato che BitLocker non stia cifrando attivamente il disco e completata l'indicizzazione di Windows Search (SearchHost.exe e SearchIndexer.exe / servizio WSearch) o arrestato temporaneamente il servizio durante la sessione controllata<sup>7</sup>.

### Gestione energetica CPU, DVFS, Turbo Boost, C-states e Core Parking

Il comportamento energetico del processore su Windows 11 dipende dal piano di alimentazione attivo e dai parametri del sottogruppo SUB_PROCESSOR configurabili con powercfg (diversi dei quali sono nascosti di default, come PERFBOOSTMODE e PERFEPP)<sup>4</sup>. Prima di modificare qualsiasi parametro, è buona norma duplicare il piano *Bilanciato* predefinito (381b4222-f694-41f0-9685-ff5bb260df2e) mediante powercfg /duplicatescheme per garantire il ripristino istantaneo al termine dell'esperimento<sup>34</sup>.

|  |  |  |  |
|----|----|----|----|
| **Parametro powercfg (SUB_PROCESSOR)** | **Valori chiave** | **Effetto su DVFS, stati energetici e baseline** | **Impostazione consigliata per Quiet Lab** |
| Piano base (SCHEME\_\*) | SCHEME_BALANCED (381b4222...), SCHEME_MIN (8c5e7fda...), SCHEME_MAX (a1841308...) | SCHEME_MIN (Prestazioni elevate) blocca i core a stati e frequenze alte sbloccando tutti i core; SCHEME_BALANCED scala capacità su domanda; SCHEME_MAX limita la frequenza massima<sup>5</sup> | Duplicare SCHEME_BALANCED<sup>34</sup> |
| PERFBOOSTMODE (Hidden) | 0 = Disabled, 1 = Enabled, 2 = Aggressive | Disabilitare (0) impedisce frequenze Turbo sopra la frequenza nominale, eliminando picchi transitori di tensione/potenza dovuti a micro-risvegli OS<sup>4</sup> | 0 in Quiet Lab; 1 in Real-world<sup>4</sup> |
| PERFEPP (Hidden) | 0 (prestazioni) – 100 (risparmio), default 50 | Bilancia la preferenza tra frequenza/prestazioni e risparmio energetico a livello CPPC/PEP; valori bassi alzano il pavimento idle sotto micro-carichi<sup>5</sup> | 50 (o valore documentato ≥ 50)<sup>5</sup> |
| CPMINCORES (Core Parking) | 0 – 100 (%) | Percentuale minima di core non parcheggiati; 100 (come in Prestazioni elevate) impedisce il parcheggio dei core inattivi<sup>5</sup> | 0 per consentire il parcheggio dei core<sup>36</sup> |
| IDLEDISABLE | 0 = C-states attivi, 1 = C-states disabilitati | Disabilitare i C-states (1) mantiene i core attivi aumentando drasticamente l'idle (su server multi-core forzare C1 invece di C2 aggiunge decine di Watt<sup>10</sup>)<sup>38</sup> | 0 (C-states obbligatoriamente attivi)<sup>40</sup> |

### Sottosistema GPU, DWM, rete, periferiche, display e stabilizzazione termica

Su Windows 11, il processo *Desktop Window Manager* (dwm.exe) gestisce la composizione grafica dell'interfaccia: sfondi ad alta risoluzione, animazioni, *Variable Refresh Rate* (VRR), *Windowed Game Mode* o applicazioni in background che invocano attese su WaitForVBlank (Microsoft-Windows-Dxgkrnl) generano risvegli continui della GPU e della CPU<sup>6</sup>. Sui sistemi con GPU integrata (come Intel Iris Xe nei processori mobile), il consumo della iGPU ricade all'interno del dominio energetico del *CPU Package* misurato da RAPL/EMI, per cui ogni risveglio grafico si somma direttamente ai Watt del package<sup>1</sup>. È quindi necessario chiudere browser, lettori video o finestre con rendering continuo e verificare, in caso di idle anomalo, l'assenza di eventi WaitForVsync in background<sup>1</sup>.

Per display, periferiche e rete, il protocollo Microsoft DUT richiede di fissare la luminosità dello schermo (es. 150 nits), disattivare la luminosità adattiva basata su sensore ambientale, disabilitare i controlli adattivi del contenuto (Intel DPST, AMD Vari-Bright, Qualcomm CABL), mantenere spenti HDR, Night Light e illuminazione di tastiera e chassis, fissare il refresh rate (es. 60 Hz) e disattivare il *Presence Sensing* (HUPRVIDEOIDLE 0)<sup>7</sup>. Tutti i dispositivi USB non indispensabili vanno scollegati<sup>7</sup>: i report di powercfg /energy mostrano infatti che un singolo dispositivo USB che non entra in *USB Selective Suspend* impedisce al processore di raggiungere gli stati di risparmio energetico più profondi<sup>43</sup>. L'interfaccia di rete deve restare su configurazione coerente senza traffico di sincronizzazione parallelo (poiché i contatori NIC di psutil rilevano l'intero traffico dell'host escluso il loopback)<sup>1</sup>. Per quanto riguarda l'audio, i test Microsoft su batteria raccomandano di mantenere impostazioni coerenti (senza silenziare gli altoparlanti interni o inserire cuffie se si confrontano dispositivi, poiché l'amplificatore influisce sul carico di base)<sup>7</sup>. Infine, la stabilizzazione termica impone di lavorare a temperatura ambiente controllata (23 °C ±2 °C), su superficie piana rigida con prese d'aria libere e angolo dello schermo costante<sup>7</sup>, preceduta da un warm-up CPU di 1–5 minuti<sup>22</sup>.

### Alimentazione AC rispetto a batteria

Windows applica profili separati per alimentazione da rete elettrica (setacvalueindex) e a batteria (setdcvalueindex)<sup>34</sup>. In modalità batteria intervengono spesso il *Risparmio batteria*, soglie dedicate di *Presence Sensing* e limitazioni termiche o di potenza del firmware OEM<sup>7</sup>. Inoltre, quando si valida il sistema con un wattmetro alla presa mentre la batteria non è completamente carica, l'assorbimento rilevato include la corrente di ricarica e le perdite dell'alimentatore<sup>1</sup>. Per campagne di benchmarking computazionale riproducibili (come l'inferenza locale con Ollama), è preferibile operare su alimentazione AC con batteria al 100%, disabilitando *Fast Startup* (*Avvio rapido*) affinché ogni riavvio produca un azzeramento pulito degli stati energetici<sup>1</sup>. Se l'obiettivo sperimentale riguarda invece l'autonomia a batteria, occorre disattivare eventuali limiti di carica OEM ("battery health" cap), caricare al 100% su AC, attendere un breve periodo di assestamento su AC e scollegare l'alimentazione avviando la misura su DC con *Battery Saver* disabilitato<sup>7</sup>.

### Confronto secondario con Linux

Il confronto tra Windows 11 e Linux evidenzia differenze strutturali nell'accesso ai contatori energetici, nella granularità temporale e nel rumore di fondo di sistema.

|  |  |  |
|----|----|----|
| **Dimensione tecnica** | **Windows 11** | **Linux** |
| Accesso ai contatori CPU (RAPL/MSR) | Richiede Microsoft EMI (SetupAPI/IOCTL) o driver kernel firmato compatibile con HVCI (es. PawnIO, ScaphandreDrv.sys); driver legacy come WinRing0 hanno vulnerabilità note<sup>1</sup> | Nativo tramite powercap (/sys/class/powercap/intel-rapl o amd_energy) o modulo msr; richiede privilegi root o CAP_SYS_RAWIO dopo CVE-2020-8694 (PLATYPUS)<sup>9</sup> |
| Risoluzione timer e campionamento | Timer di sistema predefinito a 15,6 ms se non portato a 1 ms tramite timeBeginPeriod(1) con QueryPerformanceCounter()<sup>8</sup> | Accesso diretto ad alta risoluzione (campionamento stabile a ≥ 10 ms; turbostat a precisione di microsecondo)<sup>9</sup> |
| Controllo DVFS, Turbo e C-states | Gestibile via powercfg (PERFBOOSTMODE, PERFEPP, CPMINCORES, IDLEDISABLE), soggetto a driver/policy OEM e DPTF<sup>4</sup> | Controllo diretto via sysfs: governor cpufreq (userspace), /sys/devices/system/cpu/intel_pstate/no_turbo, /sys/.../cpuidle/stateX/disable<sup>46</sup> |
| Rumore di fondo OS (baseline idle) | Elevato senza preparazione (DWM, SearchIndexer, Defender, OneDrive, Maintenance); scende a ~4,1–4,5 W se quietato<sup>1</sup> | Strutturalmente inferiore e più deterministico in configurazioni server/headless prive di compositore grafico<sup>1</sup> |
| Copertura Intel vs AMD | Dipende dai registri MSR esposti; GPU NVIDIA via NVML (nvmlDeviceGetTotalEnergyConsumption / PowerUsage)<sup>1</sup> | Intel RAPL espone PKG, PP0, PP1 e DRAM (server); AMD Zen 1–4 espone solo package e core, senza dominio DRAM completo né sensibilità al peso degli operandi<sup>1</sup> |

## Strumenti diagnostici Windows 11 e comandi verificati

Windows 11 offre strumenti nativi per diagnosticare l'origine di una baseline elevata senza introdurre agenti di terze parti invasivi<sup>14</sup>. In particolare, powercfg /energy esegue un audit di 60 secondi rilevando dispositivi USB che non entrano in *Selective Suspend* e processi con utilizzo anomalo<sup>34</sup>; powercfg /requests identifica i driver e le applicazioni che impediscono l'ingresso negli stati di riposo<sup>34</sup>; powercfg /sleepstudy e /systempowerreport analizzano i tassi di residenza negli stati a basso consumo (DRIPS)<sup>34</sup>; Windows Performance Recorder (wpr) e Windows Performance Analyzer (wpa) tracciano via ETW gli stack di risveglio della CPU (CPU Usage (Precise) e conteggio Cswitch) nonché eventuali chiamate WaitForVsync della GPU tramite eventi Microsoft-Windows-Dxgkrnl<sup>14</sup>.

Di seguito sono raccolti i comandi diagnostici e di configurazione reversibile verificati nella documentazione ufficiale Microsoft e nei benchmark esaminati<sup>4</sup>.

> PowerShell
>
> \# 1. Diagnostica di base powercfg (eseguire in PowerShell/CMD come Amministratore)\
> powercfg /list\
> powercfg /getactivescheme\
> powercfg /requests\
> powercfg /waketimers\
> powercfg /lastwake\
> powercfg /energy\
> powercfg /sleepstudy /duration 7\
> powercfg /systempowerreport\
> \
> \# 2. Acquisizione tracce ETW CPU e GPU in idle (5 minuti) con WPR/WPA\
> wpr -start power -filemode\
> \# ... lasciare il PC in idle per 5 minuti ...\
> wpr -stop idletrace.etl\
> wpa.exe idletrace.etl\
> \
> wpr -start gpu -filemode\
> \# ... lasciare il PC in idle per 5 minuti ...\
> wpr -stop gputrace.etl\
> wpa.exe gputrace.etl\
> \
> \# 3. Manutenzione automatica, task attivi, log di sistema e sensore termico ACPI\
> mschedexe.exe Start\
> Get-ScheduledTask\
> Get-WinEvent -FilterHashtable @{Logname='System'}\
> wmic /namespace:\\root\wmi PATH MSAcpi_ThermalZoneTemperature get CurrentTemperature /value

Per configurare in modo reversibile il profilo CPU (su copia duplicata del piano Bilanciato) e contenere le scansioni di Microsoft Defender senza disattivare il monitoraggio comportamentale, si utilizzano i comandi seguenti; per il ripristino completo delle preferenze Defender modificate si ricorre a Remove-MpPreference<sup>4</sup>.

> PowerShell
>
> \# 4. Duplicazione sicura del piano Bilanciato e configurazione Quiet Lab su AC\
> powercfg /duplicatescheme 381b4222-f694-41f0-9685-ff5bb260df2e\
> \# Sostituire \<GUID_QUIET\> con il GUID restituito dal comando precedente\
> powercfg /setactive \<GUID_QUIET\>\
> \
> powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 0\
> powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR IDLEDISABLE 0\
> powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PERFEPP 50\
> powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR CPMINCORES 0\
> powercfg /setactive SCHEME_CURRENT\
> \
> \# Se in test a batteria (DC), disattivare Presence Sensing\
> powercfg /setdcvalueindex scheme_current sub_presence HUPRVIDEOIDLE 0\
> \
> \# 5. Contenimento reversibile Defender (protezione in tempo reale mantenuta attiva)\
> Set-MpPreference -DisableBehaviorMonitoring \$false -Force\
> Set-MpPreference -DisableCatchupFullScan \$true -Force\
> Set-MpPreference -DisableCatchupQuickScan \$true -Force\
> Set-MpPreference -ScanOnlyIfIdleEnabled \$true\
> Set-MpPreference -ScanAvgCPULoadFactor 20\
> Set-MpPreference -ScanScheduleDay Wednesday\
> \
> \# 6. Ripristino completo a fine campagna sperimentale\
> powercfg /setactive 381b4222-f694-41f0-9685-ff5bb260df2e\
> Remove-MpPreference -ScanAvgCPULoadFactor -ScanOnlyIfIdleEnabled -ScanScheduleDay

Su Linux, per confronto, l'accesso ai registri MSR, la lettura di riferimento con turbostat e la disabilitazione reversibile del Turbo Boost su intel_pstate impiegano i comandi seguenti<sup>9</sup>.

> Bash
>
> sudo chgrp -R msr /dev/cpu/\*/msr && sudo chmod g+r /dev/cpu/\*/msr\
> sudo turbostat --Summary --interval 1\
> echo 1 \| sudo tee /sys/devices/system/cpu/intel_pstate/no_turbo

## Confronto tra modalità Quiet Lab e Real-world idle

La progettazione sperimentale deve scegliere in modo esplicito tra due modalità operative che ottimizzano criteri metodologici differenti<sup>1</sup>.

|  |  |  |
|----|----|----|
| **Dimensione** | **Modalità Quiet Lab** | **Modalità Real-world idle** |
| Obiettivo scientifico | Massima validità interna: isolare leggi di scala, impatto della quantizzazione o lunghezza di contesto | Validità ecologica: stimare l'energia assorbita in condizioni d'uso realistiche |
| Piano energetico e Turbo | Piano duplicato su AC; PERFBOOSTMODE 0 (su Linux no_turbo=1 / governor fisso) per eliminare varianza DVFS/Turbo<sup>4</sup> | Piano SCHEME_BALANCED di default; PERFBOOSTMODE 1 o 2, Turbo Boost e scaling dinamico attivi<sup>4</sup> |
| C-states e Core Parking | C-states attivi (IDLEDISABLE 0), CPMINCORES 0<sup>36</sup> | Impostazioni predefinite OEM/Windows |
| Servizi, periferiche e schermo | Aggiornamenti in pausa, sync e indicizzazione fermi, USB scollegati, luminosità fissa, Defender limitato<sup>7</sup> | Protezione attiva standard, avviso all'utente di evitare carichi pesanti concorrenti, verifica CPU \< 5%<sup>1</sup> |
| Variabilità attesa della baseline | Molto bassa (es. 4,1 W con CV = 1,6% su Windows 11 quieto<sup>8</sup>; 4,463 W di idle in test CasualWatt su llama3<sup>1</sup>) | Elevata e asimmetrica (esposizione a salti di 4 W o oltre come nel caso 15,19 W vs 19,47 W, o fino a ~65,54 W su sistemi non quietati<sup>1</sup>) |
| Requisiti statistici | Mediana su 3 finestre ≥ 30 s, controllo deriva post-run, n ≥ 10–30 ripetizioni<sup>1</sup> | Obbligatori blocchi appaiati *load-versus-control*, finestre pre/post, bootstrap a cluster e dichiarazione incertezza<sup>1</sup> |

La modalità Quiet Lab rappresenta la scelta primaria per studi comparativi rigorosi perché comprime il rumore di fondo e consente di verificare modelli analitici di efficienza<sup>1</sup>. Tuttavia, disabilitare il Turbo Boost altera il bilanciamento tra potenza dinamica di picco e durata di esecuzione (*race-to-idle*), motivo per cui i risultati in Joule assoluti ottenuti in Quiet Lab vanno affiancati, ove rilevante per il deployment reale, a una verifica campionaria in modalità Real-world idle<sup>1</sup>.

## Diagnosi quantitativa del caso sperimentale 15.19 W rispetto a 19.47 W

L'analisi matematica del test preliminare su Windows 11 (contatore del package CPU) rivela perché una variazione di baseline di +4,28 W compromette l'affidabilità della stima per token<sup>1</sup>. I dati acquisiti durante il carico attivo sono E_meas = 2445,69 J in Δt = 84,558 s, pari a una potenza media lorda P_avg = 28,9232 W su 30 richieste e 960 token generati (costo lordo senza sottrazione pari a 2,5476 J/token)<sup>1</sup>. La lieve differenza di 0,28 J tra il valore riportato nel test originario (799,63 J) e il calcolo aritmetico dai valori arrotondati (799,35 J) deriva dall'arrotondamento a due decimali della potenza di baseline<sup>1</sup>.

|  |  |  |  |
|----|----|----|----|
| **Grandezza calcolata** | **Con baseline B₀ = 15,19 W** | **Con baseline B₁ = 19,47 W** | **Scarto e impatto relativo** |
| Energia di baseline (B · Δt) | 1284,44 J | 1646,34 J | +361,90 J (+28,18% rispetto a B₀)<sup>3</sup> |
| Quota di baseline su E_meas | 52,52% | 67,32% | +14,80 punti percentuali<sup>3</sup> |
| Energia incrementale (E_inc) | 1161,25 J | 799,35 J (799,63 J nel log) | −361,90 J (−31,16% da B₀ a B₁; +45,28% da B₁ a B₀)<sup>1</sup> |
| Energia per richiesta | 38,71 J/req | 26,64 J/req | +45,28% di divergenza<sup>3</sup> |
| Energia per token (E_inc / 960) | 1,2096 J/token (~1,21) | 0,8327 J/token (~0,833) | +0,3769 J/token (+45,28%)<sup>1</sup> |

Il meccanismo responsabile di questa instabilità risiede nel fattore di leva della baseline (*baseline-to-incremental leverage*)<sup>3</sup>. Con B₁ = 19,47 W, la sola baseline assorbe il 67,32% dell'energia totale misurata, determinando un rapporto E_base,1 / E_inc,1 = 2,06× rispetto al segnale utile<sup>3</sup>. Per la legge lineare di propagazione dell'incertezza:

<img src="./immagini/media/image1.png" style="width:6.45833in;height:0.51234in" />

assumendo i due valori osservati (15,19 W e 19,47 W) come campione empirico della dispersione di baseline (deviazione standard campionaria s_B = 3,026 W), l'incertezza standard propagata su E_inc ammonta a ±255,91 J, pari a ±0,2666 J/token (32,0% di incertezza relativa)<sup>3</sup>. Il rapporto segnale-rumore scende a SNR = 799,35 / 255,91 = 3,12; in un regime così rumoroso, per ottenere un intervallo di confidenza al 95% con semi-ampiezza relativa entro il ±5%, occorrerebbero teoricamente circa 158 ripetizioni indipendenti<sup>3</sup>.

Dal punto di vista diagnostico, il caso mostra quattro criticità strutturali che impediscono qualsiasi validazione scientifica del dato. In primo luogo, entrambi i valori (15,19 W e 19,47 W) risultano molto superiori ai pavimenti di idle documentati su Windows 11 opportunamente quietato (4,1 W nel test GMT<sup>8</sup> e 4,463 W nella successiva validazione CasualWatt su i9-13900HK<sup>1</sup>), segnalando la presenza di carichi parassiti persistenti quali servizi in background, composizione DWM attiva, periferiche USB non sospese o attività della iGPU all'interno del package CPU<sup>1</sup>. In secondo luogo, la misura su un'unica finestra pre-test da 60 s è priva di robustezza contro picchi transitori di sistema e non permette di calcolare la varianza intra-sessione<sup>1</sup>. In terzo luogo, l'assenza di una finestra di idle post-esecuzione e del monitoraggio termico impedisce di distinguere tra una deriva di leakage da riscaldamento e l'avvio di un processo concorrente durante gli 84,558 s<sup>1</sup>. Infine, mancando sia la quota di tempo CPU occupata dal processo di inferenza sia una prova appaiata di controllo senza workload, non è possibile escludere che lo scarto di 4,28 W abbia contaminato anche i 2445,69 J misurati sotto carico<sup>1</sup>. Pertanto, da questo esperimento non è lecito dedurre né l'efficienza reale per token del modello (0,833 contro 1,21 J/token), né la validità del confronto rispetto ad altre configurazioni: il dato attesta soltanto una potenza media lorda di package pari a 28,92 W in condizioni di baseline non stazionaria<sup>1</sup>.

## Protocollo operativo finale a 13 punti e checklist

Per trasformare una macchina Windows 11 in un ambiente di misura ripetibile, si applica il seguente protocollo sequenziale a 13 punti, associato alla checklist di verifica operativa sottostante.

1.  Completare preventivamente tutti gli aggiornamenti di Windows Update, driver OEM/IHV, app del Microsoft Store e pacchetti winget, eseguire mschedexe.exe Start e una scansione completa di Defender fino al termine, quindi mettere in pausa gli aggiornamenti per l'intera durata della campagna<sup>7</sup>.

2.  Sospendere temporaneamente la sincronizzazione OneDrive e gli account secondari, verificare l'assenza di cifratura BitLocker attiva, completare o sospendere temporaneamente l'indicizzazione di Windows Search (WSearch) e applicare i limiti reversibili di Set-MpPreference mantenendo attivo il monitoraggio comportamentale<sup>7</sup>.

3.  Standardizzare l'ambiente fisico e le periferiche posizionando il PC su superficie rigida e piana a 23 °C (±2 °C) con angolo dello schermo costante, scollegare i dispositivi USB non essenziali, fissare luminosità, refresh rate e illuminazione chassis/tastiera e disattivare HDR, luminosità adattiva, DPST/Vari-Bright e Presence Sensing<sup>7</sup>.

4.  Collegare l'alimentazione AC con batteria al 100%, disabilitare l'Avvio Rapido (*Fast Startup*) e disattivare timeout di sospensione, ibernazione e spegnimento dello schermo per l'intera sessione<sup>7</sup>.

5.  Duplicare il piano SCHEME_BALANCED con powercfg /duplicatescheme e applicare la modalità scelta: PERFBOOSTMODE 0, IDLEDISABLE 0, CPMINCORES 0 e PERFEPP 50 in Quiet Lab, oppure PERFBOOSTMODE 1 in Real-world idle<sup>4</sup>.

6.  Eseguire la diagnostica di quiescenza tramite powercfg /requests e powercfg /energy, chiudere le applicazioni grafiche e i browser non necessari e verificare che l'utilizzo CPU sia inferiore al 5% (ricorrendo a tracce WPR/WPA se il pavimento resta elevato)<sup>7</sup>.

7.  Verificare l'accesso diretto ai contatori hardware cumulativi (Microsoft EMI o PawnIO su Windows; powercap su Linux; NVML su GPU NVIDIA), impostare il campionamento stabile (≥ 10 ms, es. 50 ms / 20 Hz) evitando stime statiche su TDP e doppi conteggi tra CPU Package e iGPU<sup>1</sup>.

8.  Eseguire un warm-up termico controllato di 1–5 minuti con carico CPU/GPU rappresentativo seguito da una pausa di stabilizzazione di almeno 10–30 s per portare il silicio e il raffreddamento in equilibrio stazionario<sup>1</sup>.

9.  Calibrare la baseline pre-test acquisendo almeno 3 finestre consecutive di idle da ≥ 30 s ciascuna senza interazioni utente, calcolando la mediana delle tre potenze medie e verificando una dispersione inter-finestra ≤ 5%<sup>1</sup>.

10. Eseguire il benchmark randomizzando l'ordine delle configurazioni con almeno 10–30 ripetizioni per condizione, inserendo 10 s di pausa di raffreddamento tra esecuzioni consecutive e affiancando prove appaiate *load-versus-control*<sup>1</sup>.

11. Eseguire l'audit post-test acquisendo una finestra di idle finale dopo il ramp-down e registrando la temperatura di package per quantificare la deriva dP = P_post − P_pre<sup>1</sup>.

12. Applicare la pipeline di post-processing *fail-closed* gestendo eventuali overflow/wraparound dei contatori RAPL e finestre NVML \< 1 s, conservando i dati mancanti come None/N/A senza convertirli in 0.0, separando l'energia di package dalla quota CPU attribuita al processo, propagando l'incertezza della baseline e invalidando i blocchi con SNR o deriva fuori soglia<sup>1</sup>.

13. Ripristinare il piano energetico predefinito (SCHEME_BALANCED), rimuovere gli override temporanei di Defender tramite Remove-MpPreference, riattivare sincronizzazioni e aggiornamenti e archiviare nei metadati provenienza della baseline, modalità operativa, temperatura e criteri di attribuzione<sup>1</sup>.

|  |  |  |  |  |
|----|----|----|----|----|
| **Punto** | **Fase operativa** | **Controllo o comando chiave** | **Criterio di verifica** | **Esito** |
| 1 | Aggiornamenti e manutenzione | mschedexe.exe Start; pausa Windows Update | Zero aggiornamenti o task pendenti<sup>7</sup> | \[ \] |
| 2 | Servizi e sicurezza | Set-MpPreference; pausa OneDrive e WSearch | DisableBehaviorMonitoring \$false; zero I/O sync<sup>7</sup> | \[ \] |
| 3 | Ambiente, display e USB | 23 °C (±2 °C), luminosità fissa, USB rimossi | HUPRVIDEOIDLE 0; nessuna periferica superflua<sup>7</sup> | \[ \] |
| 4 | Alimentazione AC | AC 100%, Fast Startup off, timeout off | Nessuna transizione AC/DC o sleep<sup>7</sup> | \[ \] |
| 5 | Profilo CPU | Piano duplicato; PERFBOOSTMODE, IDLEDISABLE | Regime esplicito (Quiet Lab vs Real-world)<sup>4</sup> | \[ \] |
| 6 | Diagnostica quiescenza | powercfg /requests e /energy; Task Manager | CPU \< 5%; nessun blocco USB Selective Suspend<sup>7</sup> | \[ \] |
| 7 | Telemetria hardware | Check EMI/PawnIO/RAPL/NVML e confini dominio | Campionamento ≥ 10 ms; zero double-counting iGPU<sup>1</sup> | \[ \] |
| 8 | Warm-up termico | Carico 1–5 min + pausa ≥ 10–30 s | Temperatura di package stabilizzata<sup>15</sup> | \[ \] |
| 9 | Baseline pre-test | Mediana su 3 finestre ≥ 30 s | Scarto inter-finestra ≤ 5% (obiettivo CV \< 2%)<sup>1</sup> | \[ \] |
| 10 | Esecuzione controllata | Randomizzazione, n ≥ 10–30, pausa 10 s, controlli | Parità condizioni; assenza di carichi sovrapposti<sup>1</sup> | \[ \] |
| 11 | Audit post-test | Finestra idle finale + check termico | Deriva dP entro i limiti di incertezza dichiarati<sup>1</sup> | \[ \] |
| 12 | Post-processing fail-closed | Filtro overflow RAPL, quota CPU s, stima u | Nessun None convertito in 0.0; SNR accettabile<sup>1</sup> | \[ \] |
| 13 | Ripristino ambiente | powercfg /setactive 381b4222-...; Remove-MpPreference | Ripristino integrale di piano, sicurezza e sync<sup>30</sup> | \[ \] |

In sintesi, la strategia scientificamente più affidabile per isolare il consumo aggiuntivo di un'applicazione quando il fondo varia nel tempo consiste nel combinare la stabilizzazione preventiva e reversibile dell'ambiente (modalità Quiet Lab su AC dopo warm-up termico e verifica di quiescenza \< 5% CPU), la stima della baseline tramite mediana su almeno tre finestre pre-run (≥ 30 s), il controllo di deriva su finestre post-run e l'impiego di prove appaiate *load-versus-control* con propagazione esplicita dell'incertezza e validazione *fail-closed*<sup>1</sup>.

#### Bibliografia

1.  Tesi, uploaded:Tesi

2.  EnergiBridge: Empowering Software Sustainability through Cross, [<u>https://arxiv.org/abs/2312.13897</u>](https://arxiv.org/abs/2312.13897)

3.  [<u>unknown_url</u>](http://docs.google.com/unknown_url)

4.  PERFBOOSTMODE \| Microsoft Learn, [<u>https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/options-for-perf-state-engine-perfboostmode</u>](https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/options-for-perf-state-engine-perfboostmode)

5.  Gestione dell'energia e ottimizzazione delle prestazioni, [<u>https://learn.microsoft.com/it-it/windows-server/administration/performance-tuning/hardware/power/power-performance-tuning</u>](https://learn.microsoft.com/it-it/windows-server/administration/performance-tuning/hardware/power/power-performance-tuning)

6.  DWM.exe: che cos'è e come risolvere l'elevato uso della CPU, [<u>https://recoverit.wondershare.it/windows-computer-tips/what-is-dwm-exe.html</u>](https://recoverit.wondershare.it/windows-computer-tips/what-is-dwm-exe.html)

7.  Device under test setup for battery-life measurements - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/windows-hardware/test/assessments/device-under-test-setup-for-battery-life</u>](https://learn.microsoft.com/en-us/windows-hardware/test/assessments/device-under-test-setup-for-battery-life)

8.  Energy Measurement of Native Windows Applications via RAPL, [<u>https://www.researchgate.net/publication/414085285_Windows_Integration_into_the_Green_Metrics_Tool_Energy_Measurement_of_Native_Windows_Applications_via_RAPL</u>](https://www.researchgate.net/publication/414085285_Windows_Integration_into_the_Green_Metrics_Tool_Energy_Measurement_of_Native_Windows_Applications_via_RAPL)

9.  Scaphandre: Energy Consumption Metrology Guide - CASRAI, [<u>https://casrai.org/guides/scaphandre</u>](https://casrai.org/guides/scaphandre)

10. Energy Efficiency Aspects of the AMD Zen 2 Architecture - arXiv, [<u>https://arxiv.org/html/2108.00808v2</u>](https://arxiv.org/html/2108.00808v2)

11. SPEC Glossary, [<u>https://www.spec.org/spec/glossary/</u>](https://www.spec.org/spec/glossary/)

12. [<u>https://www.spec.org/power/docs/SPEC-Power_and_Performance_Methodology.pdf</u>](https://www.spec.org/power/docs/SPEC-Power_and_Performance_Methodology.pdf)

13. SPEC virt_sc ® 2013 V1.1 Design Overview, [<u>https://www.spec.org/virt_sc2013/docs/SPECvirt_DesignOverview.html</u>](https://www.spec.org/virt_sc2013/docs/SPECvirt_DesignOverview.html)

14. Power consumption improvements and Windows Application, [<u>https://learn.microsoft.com/en-us/windows/apps/develop/performance/power</u>](https://learn.microsoft.com/en-us/windows/apps/develop/performance/power)

15. The implementation of the server efficiency rating tool, [<u>https://research.spec.org/icpe_proceedings/2012/proceedings/p133.pdf</u>](https://research.spec.org/icpe_proceedings/2012/proceedings/p133.pdf)

16. Thermal Modeling and Management of Microprocessors, [<u>https://www.cs.virginia.edu/~skadron/Papers/sankaranarayanan_dissertation.pdf</u>](https://www.cs.virginia.edu/~skadron/Papers/sankaranarayanan_dissertation.pdf)

17. SmartWatts Formula - PowerAPI, [<u>https://powerapi.org/reference/formulas/smartwatts/</u>](https://powerapi.org/reference/formulas/smartwatts/)

18. Self-Calibrating Software-Defined Power Meter for Containers - arXiv, [<u>https://arxiv.org/html/2001.02505v1</u>](https://arxiv.org/html/2001.02505v1)

19. and Energy-Aware Architecture for Containerized Cloud–Edge, [<u>https://espace.etsmtl.ca/id/eprint/3923/1/BELLAL_Zouhir.pdf</u>](https://espace.etsmtl.ca/id/eprint/3923/1/BELLAL_Zouhir.pdf)

20. Evaluating the Effectiveness of Model-Based Power Characterization, [<u>https://www.usenix.org/events/atc11/tech/final_files/McCullough.pdf</u>](https://www.usenix.org/events/atc11/tech/final_files/McCullough.pdf)

21. Does GCC Compiler Development Pay for Itself? GCC Versions, [<u>https://drops.dagstuhl.de/storage/00lipics/lipics-vol394-esem2026/LIPIcs.ESEM.2026.38/LIPIcs.ESEM.2026.38.pdf</u>](https://drops.dagstuhl.de/storage/00lipics/lipics-vol394-esem2026/LIPIcs.ESEM.2026.38/LIPIcs.ESEM.2026.38.pdf)

22. Reliable cross-platform energy measurements with EnergiBridge, [<u>https://ebarba.com/files/EASE-Tutorial-EnergiBridge.pdf</u>](https://ebarba.com/files/EASE-Tutorial-EnergiBridge.pdf)

23. Evaluating the Influence of Measurement Frequency on Energy, [<u>https://www.researchgate.net/publication/408416791_Evaluating_the_Influence_of_Measurement_Frequency_on_Energy_Readings_Using_Intel_RAPL_and_NVIDIA_NVML</u>](https://www.researchgate.net/publication/408416791_Evaluating_the_Influence_of_Measurement_Frequency_on_Energy_Readings_Using_Intel_RAPL_and_NVIDIA_NVML)

24. TokenPowerBench: Benchmarking the power consumption of LLM, [<u>https://github.com/chenxuniu/TokenPowerBench</u>](https://github.com/chenxuniu/TokenPowerBench)

25. Severe battery drain after Windows 11 25H2 update (build, [<u>https://learn.microsoft.com/en-us/answers/questions/5764407/severe-battery-drain-after-windows-11-25h2-update</u>](https://learn.microsoft.com/en-us/answers/questions/5764407/severe-battery-drain-after-windows-11-25h2-update)

26. File Explorer and Microsoft app login has stopped working after, [<u>https://learn.microsoft.com/en-us/answers/questions/3879520/file-explorer-and-microsoft-app-login-has-stopped</u>](https://learn.microsoft.com/en-us/answers/questions/3879520/file-explorer-and-microsoft-app-login-has-stopped)

27. Pianificare l'analisi antivirus con PowerShell - Microsoft Learn, [<u>https://learn.microsoft.com/it-it/defender-endpoint/schedule-antivirus-scans-powershell</u>](https://learn.microsoft.com/it-it/defender-endpoint/schedule-antivirus-scans-powershell)

28. Set-MpPreference (Defender) - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/powershell/module/defender/set-mppreference?view=windowsserver2025-ps</u>](https://learn.microsoft.com/en-us/powershell/module/defender/set-mppreference?view=windowsserver2025-ps)

29. Malware not found in scan/memory integrity shut off - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/answers/questions/4165491/malware-not-found-in-scan-memory-integrity-shut-of?forum=windows-all&referrer=answers&page=3</u>](https://learn.microsoft.com/en-us/answers/questions/4165491/malware-not-found-in-scan-memory-integrity-shut-of?forum=windows-all&referrer=answers&page=3)

30. Remove-MpPreference (Defender) - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/powershell/module/defender/remove-mppreference?view=windowsserver2025-ps</u>](https://learn.microsoft.com/en-us/powershell/module/defender/remove-mppreference?view=windowsserver2025-ps)

31. SearchHost.exe High CPU, Memory, or GPU: Safe or Virus?, [<u>https://blog.gridinsoft.com/searchhost-high-memory-cpu-gpu/</u>](https://blog.gridinsoft.com/searchhost-high-memory-cpu-gpu/)

32. Changing the processor performance boost mode on a laptop via, [<u>https://learn.microsoft.com/en-za/answers/questions/5889318/changing-the-processor-performance-boost-mode-on-a</u>](https://learn.microsoft.com/en-za/answers/questions/5889318/changing-the-processor-performance-boost-mode-on-a)

33. PerfEnergyPreference - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/options-for-perf-state-engine-perfenergypreference</u>](https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/options-for-perf-state-engine-perfenergypreference)

34. Powercfg command-line options - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/powercfg-command-line-options</u>](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/powercfg-command-line-options)

35. Power Plans missing in Windows 10 - Microsoft Q&A, [<u>https://learn.microsoft.com/en-us/answers/questions/2796763/power-plans-missing-in-windows-10</u>](https://learn.microsoft.com/en-us/answers/questions/2796763/power-plans-missing-in-windows-10)

36. Set "Processor Performance Energy Preference Policy" in Windows, [<u>https://learn.microsoft.com/en-us/answers/questions/3966055/set-processor-performance-energy-preference-policy</u>](https://learn.microsoft.com/en-us/answers/questions/3966055/set-processor-performance-energy-preference-policy)

37. CPMinCores - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/options-for-core-parking-cpmincores</u>](https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/options-for-core-parking-cpmincores)

38. Static configuration options for the performance state engine overview, [<u>https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/static-configuration-options-for-the-performance-state-engine</u>](https://learn.microsoft.com/en-us/windows-hardware/customize/power-settings/static-configuration-options-for-the-performance-state-engine)

39. Come configurare un dispositivo per le prestazioni in tempo reale, [<u>https://learn.microsoft.com/it-it/windows/iot/iot-enterprise/soft-real-time/soft-real-time-device</u>](https://learn.microsoft.com/it-it/windows/iot/iot-enterprise/soft-real-time/soft-real-time-device)

40. How can I fix CPU 100 % usage by opening a program?, [<u>https://learn.microsoft.com/en-us/answers/questions/4075977/how-can-i-fix-cpu-100-usage-by-opening-a-program</u>](https://learn.microsoft.com/en-us/answers/questions/4075977/how-can-i-fix-cpu-100-usage-by-opening-a-program)

41. dwm.exe ram usage in Windows 11 24H2, [<u>https://www.elevenforum.com/t/dwm-exe-ram-usage-in-windows-11-24h2.33361/</u>](https://www.elevenforum.com/t/dwm-exe-ram-usage-in-windows-11-24h2.33361/)

42. \[SOLVED\] Micro Stutters on Windows 11 25H2/24H2 — Final Fix, [<u>https://www.reddit.com/r/pcmasterrace/comments/1q7t81t/solved_micro_stutters_on_windows_11_25h224h2/</u>](https://www.reddit.com/r/pcmasterrace/comments/1q7t81t/solved_micro_stutters_on_windows_11_25h224h2/)

43. Server 2022 powercfg /requests hangs - Microsoft Q&A, [<u>https://learn.microsoft.com/en-us/answers/questions/1189016/server-2022-powercfg-requests-hangs</u>](https://learn.microsoft.com/en-us/answers/questions/1189016/server-2022-powercfg-requests-hangs)

44. An experimental comparison of software-based power meters - HAL, [<u>https://inria.hal.science/hal-04030223v2/file/\_CCGrid23\_\_An_experimental_comparison_of_software_based_power_meters\_\_from_CPU_to_GPU.pdf</u>](https://inria.hal.science/hal-04030223v2/file/_CCGrid23__An_experimental_comparison_of_software_based_power_meters__from_CPU_to_GPU.pdf)

45. tdurieux/EnergiBridge - GitHub, [<u>https://github.com/tdurieux/EnergiBridge</u>](https://github.com/tdurieux/EnergiBridge)

46. Energy Efficiency Aspects of the AMD Zen 2 Architecture - arXiv, [<u>https://arxiv.org/pdf/2108.00808</u>](https://arxiv.org/pdf/2108.00808)

47. 109051 – cstates: intel_idle.max_cstate=1 required to prevent crashes, [<u>https://bugzilla.kernel.org/show_bug.cgi?id=109051</u>](https://bugzilla.kernel.org/show_bug.cgi?id=109051)

48. HPC HW POWER MONITORING: POWER MONITORING SYSTEMS, [<u>https://power-monitoring-e38d4d.pages.code.europa.eu/episodes/PowerMonitoring-1-PowerMonitoringSystems/</u>](https://power-monitoring-e38d4d.pages.code.europa.eu/episodes/PowerMonitoring-1-PowerMonitoringSystems/)

49. Dissecting the software-based measurement of CPU energy ... - HAL, [<u>https://hal.science/hal-04420527v3/file/TPDS3492336-accepted-after-peer-review%20%28not%20corrected%2C%20but%20shareable%29.pdf</u>](https://hal.science/hal-04420527v3/file/TPDS3492336-accepted-after-peer-review%20%28not%20corrected%2C%20but%20shareable%29.pdf)

50. Energy Efficiency Aspects of the AMD Zen 2 Architecture, [<u>https://www.computer.org/csdl/proceedings-article/cluster/2021/966600a562/1xFuTadydY4</u>](https://www.computer.org/csdl/proceedings-article/cluster/2021/966600a562/1xFuTadydY4)

51. Introduction to WPR \| Microsoft Learn, [<u>https://learn.microsoft.com/en-us/windows-hardware/test/wpt/introduction-to-wpr</u>](https://learn.microsoft.com/en-us/windows-hardware/test/wpt/introduction-to-wpr)

52. Modern standby SleepStudy - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/modern-standby-sleepstudy</u>](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/modern-standby-sleepstudy)

53. Dell Latitude 7490 battery jumps from ~50% to 7% / 0% even after, [<u>https://learn.microsoft.com/en-us/answers/questions/6085867/dell-latitude-7490-battery-jumps-from-50-to-7-0-ev</u>](https://learn.microsoft.com/en-us/answers/questions/6085867/dell-latitude-7490-battery-jumps-from-50-to-7-0-ev)

54. Using Windows Performance Analyzer to analyze Modern Standby, [<u>https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/using-windows-performance-analyzer-to-analyze-modern-standby-issues</u>](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/using-windows-performance-analyzer-to-analyze-modern-standby-issues)

55. Dell Latitude 7490 battery jumps from ~50% to 7% / 0% even after, [<u>https://learn.microsoft.com/en-us/answers/questions/6077329/dell-latitude-7490-battery-jumps-from-50-to-7-0-ev</u>](https://learn.microsoft.com/en-us/answers/questions/6077329/dell-latitude-7490-battery-jumps-from-50-to-7-0-ev)

56. Get-WinEvent (Microsoft.PowerShell.Diagnostics) - Microsoft Learn, [<u>https://learn.microsoft.com/it-it/powershell/module/microsoft.powershell.diagnostics/get-winevent?view=powershell-7.6</u>](https://learn.microsoft.com/it-it/powershell/module/microsoft.powershell.diagnostics/get-winevent?view=powershell-7.6)

57. Get-ScheduledTask - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/get-scheduledtask?view=windowsserver2025-ps</u>](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/get-scheduledtask?view=windowsserver2025-ps)

58. How do I get exact CPU temps using CMD/WMIC? - Microsoft Learn, [<u>https://learn.microsoft.com/en-us/answers/questions/4323807/how-do-i-get-exact-cpu-temps-using-cmd-wmic</u>](https://learn.microsoft.com/en-us/answers/questions/4323807/how-do-i-get-exact-cpu-temps-using-cmd-wmic)

59. Get-WinEvent - Cannot query provider Microsoft-Windows-Kerberos, [<u>https://learn.microsoft.com/en-us/answers/questions/1110349/get-winevent-cannot-query-provider-microsoft-windo</u>](https://learn.microsoft.com/en-us/answers/questions/1110349/get-winevent-cannot-query-provider-microsoft-windo)
