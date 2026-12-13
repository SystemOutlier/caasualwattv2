# Archivio & Audit Critico — Ricerca sull'Ottimizzazione degli SLM e Progettazione della Pipeline B5 (CasualWatt × MUDILab)

> **Documento di riferimento archiviato** — Contiene (Sezione A) l'**Audit Critico di Allineamento** con il sistema reale CasualWatt × MUDILab e le campagne RAPL/Roofline Tier-2, seguito (Sezione B) dalla **sintesi strutturata integrale della ricerca esterna** con separazione esplicita tra contributi peer-reviewed validati, correzioni necessarie per MUDILab e sviluppi futuri.

---

## Sezione A — Audit Critico di Allineamento con CasualWatt × MUDILab

### A.1 Mappa di Validazione (Cosa Conferma, Cosa Corregge, Cosa Aggiunge)

| Tema della Ricerca | Stato rispetto a CasualWatt × MUDILab | Azione Adottata |
| :--- | :--- | :--- |
| **KV-Cache Prefix Alignment** (prefisso statico byte-stabile in testa, candidati dinamici in coda) | **Pienamente confermato empiricamente** dalle nostre misure Intel RAPL (`qwen3.5:4b` B5: `934,6 J → 548,1 J`, `-41,4%`; `qwen3:14b` B5: `2.703,5 J → 1.607,5 J`, `-40,5%`, 0 timeout). | Esteso anche al prompt di `micro-repair` in `mudilabService.ts`. |
| **Soft Schema Linking vs Hard Pruning** (*Maamari et al.*, 2024) | **Pienamente allineato**: la rete *Insurance* (27 nodi) entra interamente nel prefisso statico cachato; l'hard pruning rischierebbe falsi negativi e invaliderebbe la KV-cache. | Integrato con citazione formale nei capitoli Markdown e LaTeX della tesi. |
| **Reasoning-First Key Ordering** (*Tam et al.*, EMNLP 2024; *CRANE*, ICML 2025) | **Pienamente confermato**: collocare `"reasoning"` come prima chiave JSON evita il crollo di ragionamento dello schema rigido senza esplodere in catene `<think>` da 2.400+ token. | Aggiunta citazione formale *CRANE* (ICML 2025) e *GCD* (EMNLP 2023) in tesi. |
| **Micro-Repair guidato solo da verificatore esterno + Rollback deterministico** (*Huang et al.*, ICLR 2024; *Kamoi et al.*, TACL 2024) | **Miglioramento concreto identificato**: la nostra v1 di `B5` sovrascriveva l'output dopo il repair anche se il numero di warning non diminuiva. | Implementato **rollback deterministico** in `mudilabService.ts` (la patch è accettata solo se risolve un errore bloccante o riduce strettamente i warning). |
| **Controllo anti-variabili extra allucinate e duplicati/contraddizioni** | **Miglioramento mirato su errore reale osservato**: l'unico errore residuo di `nemotron-3-nano:4b` su *Insurance* (`INT02`, 15/16) era l'aggiunta spuria di `"Theft": "False"` mai citato nella query. | Aggiunti al verificatore simbolico `semantic_verifier.py` gli invarianti `extra_ungrounded_variable` e `duplicate_or_conflicting_evidence`. |
| **Motori di Constrained Decoding: Ollama (GBNF) vs `llama-server` + `llguidance`** (*JSONSchemaBench*, Geng et al., 2025) | **Opportunità di micro-benchmark isolato**: `llguidance` supporta grammatiche Lark con accoppiamento stretto `(node_id, allowed_states)` e *fast-forward tokens* senza toccare Ollama. | Aggiunto supporto **opzionale e isolato** `local_llamacpp` + generatore automatico di grammatica Lark `%llguidance` dal `.bif` per confronti 1:1 sotto Windows EMI/RAPL. |
| **Blocco dei controfattuali Rung 3** | **ERRATO per MUDILab — NON ADOTTARE**: la ricerca assume che i controfattuali richiedano sempre SCM completi, ignorando che MUDILab valuta i **bound esatti di Tian–Pearl (PNS)**, che sono **matematicamente identificabili** dalle sole distribuzioni osservazionali e interventistiche di una rete `.bif`. Bloccare Rung 3 distruggerebbe il ramo `counterfactual` (dove `B5` ottiene 4/4 = 100%). | Mantenuti attivi i bound Tian–Pearl PNS in `B5`/`B6`; aggiunta nota teorica in tesi sulla distinzione tra *bound PNS identificabili su BN* e *controfattuali puntuali non identificabili*. |
| **Dati numerici di baseline citati nella ricerca** (`5,1–5,6 W`, `22,84 J`, tetto 150 token) | **Dati pilota storici non omogenei** (hardware e protocollo diversi rispetto alla campagna finale Intel Core i9-13900HK RAPL `VALID` da 28–33 W). | **Mai mescolare** nelle tabelle finali MUDILab; tenuti separati come riferimento archivistico. |
| **Igiene bibliografica** (alcuni preprint 2026 privi di autori o link spuri nella bibliografia grezza) | **Richiede bonifica prima della tesi**: nella bibliografia della ricerca compaiono alcuni riferimenti incompleti o non pertinenti (es. link estranei al dominio). | In tesi sono integrate **esclusivamente** fonti peer-reviewed verificate e preprint canonici controllati; i preprint 2026 non peer-reviewed (es. *PhantomFill*) sono citati solo con esplicita etichetta di preprint nella sezione sui limiti/sviluppi futuri. |
| **Conformal Risk Control (CRC), Temperature Scaling, QLoRA, Ablation su 300 query OOD** | **Sviluppi futuri validi e ben fondati** (*Angelopoulos et al.*, ICLR 2024; *Xiong et al.*, ICLR 2024; *Dettmers et al.*, NeurIPS 2023). | Documentati in tesi come **Sviluppi Futuri** (da attivare solo su corpus estesi con query OOD/incomplete e dopo aver raccolto log reali di errore residuo). |

---

## Sezione B — Sintesi Integrale Archiviata della Ricerca Esterna

### 1. Executive Summary della Ricerca
La ricerca analizza la transizione dalla baseline congelata `B3` alla pipeline neuro-simbolica `B5` per trasformare domande in linguaggio naturale in inferenze formali su una rete bayesiana `.bif` (~27 nodi), individuando quattro pilastri architetturali:
1. **Constrained decoding con spazio di ragionamento breve e astensione esterna allo schema**: il decoding vincolato azzera errori sintattici e allucinazioni fuori ontologia (Geng et al., EMNLP 2023), ma schemi rigidi privi di spazio di analisi degradano il ragionamento (Tam et al., EMNLP 2024; Banerjee et al., ICML 2025 *CRANE*) e su input OOD/privi di evidenza inducono fabbricazione forzata.
2. **Soft Schema Linking + Prefisso Statico Cached**: per una rete da 27 nodi (~400–700 token compatti), l'hard pruning rischia falsi negativi non recuperabili (Maamari et al., 2024) e rompe la KV-cache; l'intero catalogo va mantenuto in un prefisso statico byte-stabile, iniettando in coda solo suggerimenti mirati (*candidate hints*).
3. **Verifica Simbolica & Micro-Riparazione Chirurgica (Max 1 Step con Rollback)**: la self-correction intrinseca senza verificatore esterno fallisce o peggiora le prestazioni (Huang et al., ICLR 2024; Kamoi et al., TACL 2024). Ogni riparazione deve essere innescata solo da diagnostiche deterministiche localizzate e protetta da rollback se la patch non supera la ri-verifica.
4. **Calibrazione & Motori di Decoding Efficienti**: la confidenza verbalizzata dagli SLM è sistematicamente sovrastimata (Xiong et al., ICLR 2024); per scenari futuri di astensione/cascata servono log-probabilità calibrate (*Temperature Scaling*, Guo et al., ICML 2017; *Conformal Risk Control*, Angelopoulos et al., ICLR 2024). Sul lato runtime locale, `llama.cpp` (`llama-server`) con backend `llguidance` offre grammatiche Lark accoppiate nodo–stato e *fast-forward tokens* (6,37 ms TPOT su *JSONSchemaBench* contro ~30 ms di GBNF).

### 2. Confronto Sintetico dei Motori di Constrained Decoding

| Soluzione | Engine sottostante | Formati supportati | Prestazioni / Note (JSONSchemaBench 2025) | Ruolo in CasualWatt × MUDILab |
| :--- | :--- | :--- | :--- | :--- |
| **Ollama Structured Outputs** | `llama.cpp` (GBNF) | JSON Schema | Integrazione immediata via API `/api/chat`; ~30 ms TPOT, nessun fast-forward avanzato | **Motore principale** della campagna comparativa `B3`–`B6` (continuità RAPL). |
| **`llama-server` + `llguidance`** | `llama.cpp` + core Rust `llguidance` | JSON Schema, Regex, **Lark CFG** | ~50 µs CPU/token, 6,37 ms TPOT (più rapido del decoding libero via *fast-forward tokens*), 1 sola categoria under-constrained | **Micro-benchmark isolato opzionale** (`local_llamacpp`) con grammatica accoppiata `(node_id, allowed_states)`. |
| **XGrammar / XGrammar-2** | C++/Python (vLLM, SGLang, TensorRT-LLM) | EBNF, JSON Schema, TagDispatch | <6% overhead su GPU server dedicati; assente nativamente in Ollama/`llama.cpp` | Riferimento architetturale per future migrazioni su server GPU dedicati. |
| **Outlines / LM Format Enforcer** | FSM/Regex Python | JSON Schema, Pydantic | Overhead compilazione/token superiore ai motori C++/Rust | Riferimento comparativo in letteratura. |

### 3. Quantizzazione e Tecniche di Inferenza su Richieste Brevi
- **Quantizzazione** (*Kurtic et al.*, ACL 2025): W4A16-INT / GGUF `Q4_K_M` e `Q5_K_M` offrono il miglior compromesso accuratezza–energia su carichi sincroni; evitare quantizzazioni sub-4-bit (`Q2`/`Q3`) e la compressione della KV-cache (che degrada i modelli weight-only).
- **Tecniche consigliate su output brevi**: `cache_prompt` (prefix caching), *fast-forward tokens*, budget token compatto per il campo di ragionamento.
- **Tecniche sconsigliate su output strutturati brevi (30–120 token)**: *speculative decoding* (Leviathan et al., ICML 2023 — overhead memoria del draft model su sequenze corte) e compressione statistica del prompt (es. LLMLingua-2 — altera i nomi canonici dei nodi BIF).

### 4. Protocollo Metrologico e Statistico (Sintesi Validata)
- **Separazione a quattro livelli**: (1) Telemetria hardware diretta (Intel/AMD RAPL Linux, Windows 11 EMI `IOCTL_EMI_GET_MEASUREMENT`, NVIDIA NVML `nvmlDeviceGetTotalEnergyConsumption` — evitando il polling di `nvidia-smi`, Yang et al., 2024, e il doppio conteggio dei domini RAPL sovrapposti, Khan et al., 2018); (2) Energia incrementale al netto della baseline idle (documentando il gap rispetto al wattmetro a muro, Jay et al., CCGrid 2023); (3) Stime parametriche cloud esplicitamente etichettate (`UNCERTAIN`, ISO/IEC 21031:2024 SCI, Luccioni et al., ACM FAccT 2024); (4) Energia di rete separata (Aslan et al., J. Ind. Ecol. 2018).
- **Statistica rigorosa**: Intervalli di confidenza di **Wilson al 95%** (Brown, Cai & DasGupta, *Statistical Science* 2001), test appaiato di **McNemar** (versione esatta se coppie discordanti < 25; dimensionamento di Connor, *Biometrics* 1987), test di **Wilcoxon** con bootstrap appaiato per distribuzioni continue asimmetriche (energia/latenza) e correzione di **Holm–Bonferroni** su confronti multipli.

### 5. Selezione Bibliografica Bonificata (Fonti Peer-Reviewed e Preprint Verificati)
1. **Geng, S., Josifoski, M., Peyrard, M., & West, R. (2023).** *Grammar-Constrained Decoding for Structured NLP Tasks without Finetuning*. Proc. EMNLP 2023, pp. 10932–10952.
2. **Truong, T. H., Baldwin, T., Verspoor, K., & Cohn, T. (2023).** *Language models are not naysayers: an analysis of language models on negation benchmarks*. Proc. *SEM 2023 (Best Paper Award), pp. 101–114.
3. **Jin, Z., Chen, Y., Leeb, F., et al. (2023).** *CLadder: Assessing Causal Reasoning in Language Models*. NeurIPS 2023.
4. **Tam, Z. R., Wu, C.-K., Tsai, Y.-L., Lin, C.-Y., Lee, H.-y., & Chen, Y.-N. (2024).** *Let Me Speak Freely? A Study on the Impact of Format Restrictions on Performance of Large Language Models*. Proc. EMNLP 2024 Industry Track, pp. 1218–1236.
5. **Huang, J., Chen, X., Mishra, S., et al. (2024).** *Large Language Models Cannot Self-Correct Reasoning Yet*. Proc. ICLR 2024.
6. **Kamoi, R., Zhang, Y., Zhang, N., Han, J., & Zhang, R. (2024).** *When Can LLMs Actually Correct Their Own Mistakes? A Critical Survey of Self-Correction of LLMs*. TACL, 12, 1417–1440.
7. **Xiong, M., Hu, Z., Lu, X., et al. (2024).** *Can LLMs Express Their Uncertainty? An Empirical Evaluation of Confidence Elicitation in LLMs*. Proc. ICLR 2024.
8. **Angelopoulos, A. N., Bates, S., Fisch, A., Lei, L., & Schuster, T. (2024).** *Conformal Risk Control*. Proc. ICLR 2024.
9. **Aggarwal, P., Madaan, A., et al. (2024).** *AutoMix: Automatically Mixing Language Models*. NeurIPS 2024.
10. **Chen, L., Zaharia, M., & Zou, J. (2024).** *FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance*. TMLR.
11. **Banerjee, D., Suresh, T., Ugare, S., Misailovic, S., & Singh, G. (2025).** *CRANE: Reasoning with Constrained LLM Generation*. Proc. ICML 2025.
12. **Suzgun, M., Gur, T., Bianchi, F., et al. (2025).** *Language models cannot reliably distinguish belief from knowledge and fact*. Nature Machine Intelligence, 7(11), 1780–1790.
13. **Kurtic, E., Marques, A. N., Pandit, S., Kurtz, M., & Alistarh, D. (2025).** *"Give Me BF16 or Give Me Death"? Accuracy-Performance Trade-Offs in LLM Quantization*. Proc. ACL 2025, pp. 26872–26886.
14. **Wen, B., Yao, J., Feng, S., et al. (2025).** *Know Your Limits: A Survey of Abstention in Large Language Models*. TACL, 13, 529–556.
15. **Wilhelm, P., Wittkopp, T., & Kao, O. (2025).** *Beyond Test-Time Compute Strategies: Advocating Energy-per-Token in LLM Inference*. Proc. EuroMLSys '25, pp. 208–215.
16. **Luccioni, A. S., Jernite, Y., & Strubell, E. (2024).** *Power Hungry Processing: Watts Driving the Cost of AI Deployment?* Proc. ACM FAccT 2024, pp. 85–99.
17. **Jay, M., Ostapenco, V., Lefèvre, L., et al. (2023).** *An Experimental Comparison of Software-Based Power Meters: Focus on CPU and GPU*. Proc. IEEE/ACM CCGrid 2023, pp. 106–118.
18. **Khan, K. N., Hirki, M., Niemi, T., et al. (2018).** *RAPL in Action: Experiences in Using RAPL for Power Measurements*. ACM TOMPECS, 3(2), 1–26.
19. **Brown, L. D., Cai, T. T., & DasGupta, A. (2001).** *Interval Estimation for a Binomial Proportion*. Statistical Science, 16(2), 101–133.
20. **ISO/IEC 21031:2024.** *Information technology — Software Carbon Intensity (SCI) specification*.
21. **Geng, S., Cooper, H., Moskal, M., et al. (2025).** *JSONSchemaBench: A Rigorous Benchmark of Structured Outputs for Language Models*. Preprint arXiv:2501.10868.
22. **Maamari, K., Abubaker, F., Jaroslawicz, D., & Mhedhbi, A. (2024).** *The Death of Schema Linking? Text-to-SQL in the Age of Well-Reasoned Language Models*. Preprint arXiv:2408.07702.
23. **Yang, Z., Adamek, K., & Armour, W. (2024).** *Part-time Power Measurements: nvidia-smi's Lack of Attention*. Preprint arXiv:2312.02741.
