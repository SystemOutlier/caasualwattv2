# Validazione Sperimentale, Studio di Ablazione e Analisi di Robustezza della Strategia B5

## 1. Introduzione e Risultato Osservato nella Campagna Storica del 12 Dicembre
La campagna sperimentale condotta sullo Small Language Model (SLM) locale **Qwen 3.5 (4B)** eseguito tramite `llama-server` in ambiente Windows 11 con lettura dei contatori hardware CPU (`cpu_package`, Windows EMI v2 / Intel RAPL, quality gate interno `VALID` — non taratura esterna ISO/IEC GUM) ha valutato l'architettura neuro-simbolica **Strategia B5** (Decodifica Vincolata tramite `GBNF` nativo o Grammatica Lark `llguidance` + Verificatore Semantico Pre-Solver a 8 invarianti).

Su una batteria di **32 task di ragionamento causale** suddivisi su tre reti bayesiane discrete (*Insurance* 16 task, *Asia* 8 task, *Sachs* 8 task), nella campagna storica del 12 dicembre l'architettura `B5` ha osservato **`32/32` (`100,0%`, IC 95% Wilson `[89,3%–100,0%]`)** sia con `GBNF` nativo (`b5_llamacpp_gbnf_qwen35_4b_ablation_fc73d141.json`, `471,01 J`, `14,58 s`) sia con `llguidance` (`b5_llamacpp_llguidance_qwen35_4b_e138ba0b.json`, `543,84 J`, `16,51 s`), con 0 errori di etichettatura e mapping sul campione osservato.

> **Avvertenze metodologiche obbligatorie (Audit di Tracciabilità):**
> 1. **Split `dev` su *Asia* e *Sachs* e riallineamento crittografico:** i 16 task *Insurance* della campagna del 12 dicembre sono allineati al benchmark corrente, mentre i 16 task *Asia* + *Sachs* appartenevano allo split `dev` e precedevano l'adozione dei bound PNS non binari a coppia **Li & Pearl (2024)** (`mudilab-oracle/2.3.0`). Per sostenere il `32/32` come validazione indipendente nella tesi definitiva occorre rieseguire la campagna su split `--split held-out` verificando l'allineamento SHA-256 tramite `scripts/verify_ncas_campaign_alignment.py`.
> 2. **Tracciabilità completa degli artefatti grezzi `GBNF`/`llguidance`:** prima delle correzioni finali di prompt/verificatore, i run preliminari avevano registrato `28/32` (`87,5%`, IC 95% `[71,9%–95,0%]`) sia su `GBNF` (`b5_llamacpp_gbnf_qwen35_4b_5809cac9.json`, `463,84 J`, `14,49 s`) sia su `llguidance` (`b5_llamacpp_llguidance_qwen35_4b_6c6f3e76.json`, `543,23 J`, `16,68 s`). I `32/32` delle figure corrispondono ai file aggiornati `fc73d141` e `e138ba0b`.
> 3. **Baseline energetico pre-load e compatibilità Windows EMI:** nei JSON del 12 dicembre è stato acquisito il solo baseline idle pre-carico (`postMedianW = null`, `driftPercent = null`); la verifica sperimentale del protocollo `baseline-v2` completo richiede `--baseline-v2-full`. Inoltre `windows_emi.py` richiede EMI v2 e canale esposto con token `PKG` (non garantito su tutti gli host Windows 11).

---

## 2. Studio di Ablazione (Ablation Study) e Validazione Causale
Per distinguere il contributo del vincolo grammaticale e del verificatore simbolico rispetto alle capacità intrinseche dell'LLM, la tabella seguente riporta i risultati effettivamente misurati dai file JSON archiviati (senza mescolare domini né sostituire cifre stimate):

| Strategia / Configurazione | Modello | Vincolo / Verificatore | Accuratezza Osservata (IC 95% Wilson) | Fonte Artefatto JSON |
| :--- | :--- | :--- | :---: | :--- |
| **`C0` (Baseline senza tool)** | SLM locali 0,6B–7B (`n=32` ciascuno) / Cloud 7B–111B (`n=24`) | Nessun tool, nessun vincolo | **`0/32` (`0,0%`)** locale; **`0/24` (`0,0%`)** `command-a`; **`1/24` (`4,2%`)** `command-r7b` | `mudilab_live_local_pc.json`, `mudilab_paired_summary.json` |
| **`B3` (Single-Pass senza verificatore B5)** | `Qwen 3.5:4B` (*Insurance*, `n=16`) | Nessun verificatore 8 invarianti | **`14/16` (`87,5%`, `[64,0%–96,5%]`)** | `b4_b5_b6_local_all_14ec4ce6.json` *(confronto appaiato B3/B5 su 32 task `held-out` da completare)* |
| **`B5` preliminare (pre-fix)** | `Qwen 3.5:4B` (`GBNF` / `llguidance`, `n=32`) | Grammatica + verificatore v1 | **`28/32` (`87,5%`, `[71,9%–95,0%]`)** | `5809cac9.json` (`463,84 J`), `6c6f3e76.json` (`543,23 J`) |
| **`B5` aggiornata (`GBNF` / `llguidance`)** | `Qwen 3.5:4B` (`n=32`, campagne 12 Dic.*) | Grammatica + verificatore simbolico | **`32/32` (`100,0%`, `[89,3%–100,0%]`)** | `fc73d141.json` (`471,01 J`), `e138ba0b.json` (`543,84 J`) |

### Interpretazione dei Risultati dell'Ablazione:
1. **Inadeguatezza di `C0`:** senza oracolo simbolico, l'inferenza numerica diretta entro tolleranza `0.0005` fallisce quasi sistematicamente (`0%–4,2%`), non al `68%–75%`.
2. **Riduzione degli errori sintattici e di mapping:** la decodifica vincolata (`GBNF` o `llguidance`) impedisce nomi di variabili inesistenti e formati JSON invalidi, mentre i controlli simbolici pre-solver (inclusi gli invarianti sui controfattuali PNS non binari Li & Pearl 2024 e sulla coerenza target/evidenze) intercettano i residui errori semantici osservati nel confronto preliminare (`28/32 -> 32/32`).

---

## 3. Robustezza su Reti Base vs Perturbate (`Dirichlet(1)`)
Il benchmark include varianti strutturali canoniche (`base`) e gemelle con CPT perturbate tramite distribuzione di Dirichlet (`perturbed`):
* **Stabilità sul campione osservato (`12 Dic.`):** `B5` su `Qwen3.5:4B` mantiene `16/16` sulle reti canoniche e `16/16` sulle reti perturbate, e `8/8` su ciascuno dei quattro rami di Pearl (`cond_prob`, `inter`, `coherence`, `counterfactual`), coerente con la delega del calcolo numerico all'oracolo certificato piuttosto che alla memorizzazione delle CPT.
* **Validazione finale richiesta:** la conferma su split `held-out` e sul benchmark riallineato `mudilab-oracle/2.3.0` (`asia_benchmark.json` e `sachs_benchmark.json` con PNS a coppia Li & Pearl 2024) va eseguita con `scripts/run_mudilab_live_campaign.py --split held-out --baseline-v2-full`.

---

## 4. Efficienza Energetica (Dominio Locale `cpu_package`)
Dai contatori hardware Windows EMI v2 / Intel RAPL (`cpu_package`, badge interno `VALID`, baseline pre-load):
* **`GBNF` nativo (`fc73d141`):** energia lorda media / ECPC **`471,01 J`** (incrementale **`379,36 J`**), latenza media **`14,58 s`**.
* **`llguidance` Lark (`e138ba0b`):** energia lorda media / ECPC **`543,84 J`** (incrementale **`445,77 J`**), latenza media **`16,51 s`** (`+15,5%` rispetto a `GBNF` su CPU).
* **KV-Cache (`Insurance`, `n=16`):** il riutilizzo del prefisso statico di sistema riduce l'energia di `B5` del `-41,4%` su `Qwen3.5:4B` (`934,6 J -> 548,1 J`) e fino a `261,5 J` in `B6` a cache calda.
* **Separazione dai modelli cloud:** il riferimento `Nemotron 120B` (`3.158,8 J` stimati) appartiene al dominio `cloud_server` (modello Roofline Tier-2 `UNCERTAIN`) ed è sempre mantenuto separato dalle misure fisiche `cpu_package`.

---

## 5. Limiti e Ambito delle Conclusioni
Nel perimetro studiato (tre reti bayesiane discrete standard: *Insurance*, *Asia*, *Sachs*, con catalogo esplicito di variabili e stati), l'abbinamento di decodifica vincolata (`GBNF`/`llguidance`), verificatore simbolico pre-solver a 8 invarianti e oracolo causale esatto certificato a 4 motori ha mostrato prestazioni elevate su `Qwen3.5:4B` (`32/32`, IC 95% Wilson `[89,3%–100,0%]` sul campione storico del 12 dicembre, con `16/16` già allineati su *Insurance* e `16` task *Asia*/*Sachs* da rivalidare su split `held-out` e `baseline-v2` completo). La generalizzazione di questi risultati oltre le reti bayesiane discrete non è ancora dimostrata sperimentalmente e costituisce materia di lavori futuri.
