# Formule essenziali di CasualWatt

Questa scheda riassume come leggere la misura energetica, l'`ECPC`, l'`EPCL` e la correttezza delle risposte. Le formule operative sono quelle del protocollo e implementate in CasualWatt.

## 1. Misurazione energetica

### Energia lorda

Quando è disponibile un contatore energetico cumulativo, CasualWatt calcola la differenza tra la lettura finale e quella iniziale:

$$
E_{\mathrm{pkg,lorda}} = C(t_1)-C(t_0)
$$

`C(t)` è la lettura del contatore. Il risultato è l'energia del dominio hardware osservato: per la CPU, il package. **Non è l'energia isolata del singolo processo o della singola inferenza.**

Il delta va interpretato solo se la finestra e il contatore sono validi; il metodo di acquisizione e la provenienza del dato devono restare dichiarati.

### Baseline e energia netta

La potenza idle pre-run è la mediana delle tre finestre di calibrazione:

$$
P_{\mathrm{idle,pre}}=\operatorname{mediana}(P_1,P_2,P_3)
$$

L'energia idle attesa durante la finestra è `potenza × durata`; la si sottrae dall'energia lorda:

$$
E_{\mathrm{baseline}}=P_{\mathrm{idle,pre}}\,\Delta t_W
\qquad
E_{\mathrm{netta}}=E_{\mathrm{pkg,lorda}}-E_{\mathrm{baseline}}
$$

La mediana limita l'effetto di una singola finestra anomala. La baseline post-run serve a controllare il drift, non a correggere il risultato. L'energia netta può essere negativa: è un residuo della sottrazione, non energia fisica prodotta. CasualWatt lo conserva invece di trasformarlo in zero.

### Attribuzione al processo

Il contatore CPU misura il package. La quota attribuita ai processi di Ollama è una stima basata sulla quota di tempo CPU:

$$
s_{\mathrm{CPU}}=\frac{\Delta t_{\mathrm{CPU,Ollama}}}{\Delta t_{\mathrm{CPU,busy}}}
\qquad
E_{\mathrm{Ollama,attribuita}}=s_{\mathrm{CPU}}\,E_{\mathrm{netta}}
$$

Questa è un'**attribuzione**, non una lettura diretta dei joule del processo. L'ipotesi è che la quota di tempo CPU approssimi la quota di energia; può non valere se i carichi hanno caratteristiche diverse.

## 2. `ECPC`: energia per risposta corretta

L'`ECPC` aggregato mette in rapporto l'energia eleggibile di tutti i tentativi con il numero di risposte corrette:

$$
ECPC=\frac{\sum_{i\in\mathcal{E}} E_i}{N_{\mathrm{corrette}}}
\qquad [\mathrm{J/risposta\ corretta}]
$$

`𝓔` è l'insieme dei tentativi con energia eleggibile; `N_corrette` è il numero totale di risposte giudicate corrette. Nel numeratore rientra l'energia dei tentativi eleggibili anche quando la risposta è errata o indeterminata: quei tentativi hanno consumato energia, pur senza produrre una risposta corretta.

**Esempio didattico:** tre tentativi consumano complessivamente `100 J`; due risposte sono corrette. L'`ECPC` è `100 / 2 = 50 J` per risposta corretta.

Se manca energia per alcuni tentativi, il totale è parziale e va dichiarato come tale; non va presentato come un totale completo. Se non ci sono risposte corrette, l'`ECPC` non è definito: non vale zero. La copertura energetica e quella dello scoring vanno riportate separatamente.

## 3. `EPCL`: energia per link causale corretto

Nel codice corrente, `epcl_j_per_link` è una metrica **per singola risposta**:

$$
EPCL_i=\frac{E_{\mathrm{end\text{-}to\text{-}end},i}}{N_{\mathrm{link\ corretti},i}}
\qquad [\mathrm{J/link\ causale\ corretto}]
$$

Il denominatore conta le triple causali della risposta abbinate a triple estratte dalla `ground_truth`. Per questo l'`EPCL` è calcolato solo quando il confronto è effettivamente basato su `f1_triples` e l'energia è disponibile. Senza una `ground_truth` con relazioni causali confrontabili, i link corretti non sono determinabili e il campo è `N/A`; se non ci sono link corretti, il rapporto è non definito.

Il confronto delle triple usa precisione, richiamo e `F1`:

$$
\mathrm{precisione}=\frac{TP}{TP+FP},\qquad
\mathrm{richiamo}=\frac{TP}{TP+FN},\qquad
F1=2\,\frac{\mathrm{precisione}\cdot\mathrm{richiamo}}
{\mathrm{precisione}+\mathrm{richiamo}}
$$

`TP` sono i link abbinati al riferimento, `FP` quelli previsti ma non abbinati e `FN` quelli attesi ma mancanti. L'`EPCL` non è l'`ECPC`: il primo divide per i link causali corretti di una risposta; il secondo divide l'energia aggregata per il numero di risposte corrette. L'`EPCL` per riga non va scambiato per un aggregato dell'intera campagna.

**Esempio:** una risposta con `60 J` e tre link causali abbinati ha `EPCL = 60 / 3 = 20 J/link`. È interpretabile solo se il riferimento consente davvero di stabilire quali link sono corretti; l'estrazione automatica delle triple e il loro abbinamento sono euristiche dichiarate, non una verifica causale perfetta.

## 4. Correttezza delle risposte

Per ogni risposta, `is_correct` assume uno di questi valori:

$$
is\_correct\in\{1,0,\mathrm{N/A}\}
$$

- `1`: corretta secondo il criterio applicato;
- `0`: errata secondo quel criterio;
- `N/A`: non valutabile o non determinabile. Non va trasformato automaticamente né in errore né in successo.

Il criterio dipende dal tipo di risposta:

- **Numerica con `ground_truth`:** si estrae il numero e lo si confronta con il riferimento; la tolleranza corrente è `1e-6` relativa, oppure assoluta quando il riferimento è zero.
- **Testo breve con `ground_truth`:** si normalizza il testo e si verifica la presenza di una delle alternative attese. È una regola riproducibile, ma non comprende sempre negazioni o contesto.
- **Testo libero con `ground_truth`:** nel percorso predefinito il verdetto usa una soglia di similarità lessicale `0.85`; il codice la dichiara una stima provvisoria, non una prova di equivalenza semantica. La valutazione con embeddings può essere eseguita separatamente.
- **Senza `ground_truth`:** quando il ramo è attivo e non bloccato dal gate, un `LLM Judge` assegna un punteggio da 1 a 5; almeno 4 produce `is_correct=1`. È un giudizio condizionato al modello giudice e alla rubrica, non una verifica contro una risposta vera nota.

L'accuratezza aggregata è il numero di risposte corrette diviso per il numero di risposte determinate. La copertura è il numero di risposte determinate diviso per il totale. Vanno lette insieme: un'accuratezza alta con copertura bassa può descrivere solo una parte delle risposte. `acc_comp` è un indice descrittivo distinto, non l'accuratezza primaria.

## Riferimenti

- Hähnel et al. (2012), *Measuring Energy Consumption for Short Code Paths Using RAPL*: contesto sui limiti delle misure energetiche su intervalli brevi; non valida CasualWatt.
- JCGM 100:2008, *Guide to the Expression of Uncertainty in Measurement*: riferimento per il linguaggio dell'incertezza; non certifica il framework.
- Reimers e Gurevych (2019), *Sentence-BERT*, e Zheng et al. (2023), *Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena*: riferimenti di contesto per embeddings e giudici LLM, non fonte delle soglie adottate.

**In una frase:** CasualWatt misura energia a livello hardware, sottrae una baseline per stimare il residuo incrementale, collega il consumo ai risultati con `ECPC` e `EPCL` solo nei rispettivi perimetri e dichiara con quale criterio è stato assegnato ogni verdetto di correttezza.