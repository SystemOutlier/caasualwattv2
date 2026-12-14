# Validazione Sperimentale, Studio di Ablazione e Analisi di Robustezza della Strategia B5

## 1. Introduzione e Campagna Confermativa Congelata (`held-out`, 128 Run Certificati)
La validazione confermativa condotta sullo Small Language Model (SLM) locale **Qwen 3.5 (4B)** (`qwen3.5:4b`, `Q4_K_M`, GGUF `a9d0a3e1...`) in ambiente Windows 11 (Intel Core i9-13900HK) con lettura dei contatori hardware CPU (`cpu_package`, Windows EMI v2 `RAPL_Package0_PKG`, protocollo `baseline-v2` completo pre+post sotto profilo `real_world_desktop` — badge interno `VALID`, non taratura esterna ISO/IEC GUM) ha valutato in modo rigoroso e riproducibile la **Strategia B5** (Decodifica Vincolata tramite `Ollama` JSON Schema, `llama-server` `GBNF` nativo o Grammatica Lark `llguidance` + Verificatore Semantico Pre-Solver a 8 invarianti) contro la baseline single-pass `B3`.

Su una batteria indipendente di **32 task `held-out` mai visti in fase di sviluppo** suddivisi su tre reti bayesiane discrete (*Insurance* 16 task, *Asia* 8 task, *Sachs* 8 task; `mudilab-oracle/2.3.0`, PNS non binari a coppia Li & Pearl 2024), i tre artefatti congelati (`ncas_heldout_paired_b3_b5_qwen35_4b_v2.json`, `ncas_heldout_b5_gbnf_qwen35_4b.json`, `ncas_heldout_b5_llguidance_qwen35_4b.json`) hanno superato l'audit crittografico `scripts/verify_ncas_campaign_alignment.py` con **`128/128 [ALIGNED_CERTIFIED]`** (`benchmarkManifestSha256 = 824ef191...`, `codeBundleSha256 = 5ef87bf0...`, `0 UNAVAILABLE`):

* **`Ollama B5` (`held-out`, `n=32`):** **`32/32` (`100,0%`, IC 95% Wilson `[89,28%–100,0%]`)** — `16/16` *Insurance*, `8/8` *Asia*, `8/8` *Sachs*, `16/16` Base e `16/16` Perturbata; energia lorda media **`547,84 J`** (mediana `500,88 J`), incrementale **`463,71 J`**, latenza **`17,63 s`** (`VALID`: `22/32` = `68,75%`, `VALID`-only `532,49 J` / `452,75 J`).
* **`Ollama B3` (`held-out` appaiato, `n=32`):** **`28/32` (`87,5%`, IC 95% `[71,93%–95,03%]`)** — `E_gross = 342,94 J` (mediana `313,72 J`), `E_inc = 286,77 J`, `ECPC_gross = 391,93 J`, latenza `10,52 s` (`VALID`: `20/32` = `62,5%`, `VALID`-only `340,58 J`).
* **`llama-server` `llguidance` Lark (`held-out`, `n=32`):** **`31/32` (`96,88%`, IC 95% `[84,26%–99,45%]`)** — `E_gross = 479,96 J` (mediana `437,26 J`), `E_inc = 430,02 J`, `ECPC_gross = 495,44 J`, latenza **`15,52 s`** (`VALID`: **`30/32` = `93,75%`**, `VALID`-only `484,67 J` / `434,64 J`, `0` drift oltre soglia, mediana `|drift| = 1,04%`).
* **`llama-server` `GBNF` nativo (`--no-llguidance`, `held-out`, `n=32`):** **`31/32` (`96,88%`, IC 95% `[84,26%–99,45%]`)** — `E_gross = 568,81 J` (mediana `508,58 J`), `E_inc = 490,16 J`, `ECPC_gross = 587,16 J`, latenza `18,29 s` (`VALID`: `29/32` = `90,62%`, `VALID`-only `555,38 J` / `482,66 J`).

> **Trasparenza storica e diagnostica metrologica (`baseline-v2`):**
> 1. **Separazione dalla campagna storica del 12 dicembre (`dev` su *Asia*/*Sachs*):** i precedenti run `B5` su `llama-server` (`fc73d141.json`, `471,01 J`, e `e138ba0b.json`, `543,84 J`, entrambi `32/32`, preceduti dai run pre-fix `5809cac9`/`6c6f3e76` al `28/32`) erano stati acquisiti su split `dev` per *Asia*/*Sachs* e con sola baseline pre-carico (`postMedianW = null`). Sul benchmark congelato `held-out` (`mudilab-oracle/2.3.0`) con `llama-server b1-59b716523` e `baseline-v2` completo, il rapporto fra i due backend si inverte in modo statisticamente significativo: **`llguidance` risparmia il `-15,62%` di energia lorda** (`Wilcoxon p = 1,38e-5`; `-9,50%`, `p = 0,000104` sul sottoinsieme `VALID` intersecato `n=27`) e il **`-15,15%` di latenza** (`p = 4,42e-6`) rispetto a `GBNF` nativo, mentre la differenza su `E_inc` (`-12,27%`, `p = 0,0837`; `VALID`-only `-7,56%`, `p = 0,1904`) non supera la soglia `0,05` per via del diverso livello idle di sessione (`3,22 W` vs `3,79 W`).
> 2. **Unico errore residuo su `llama-server` (`SACHS_CF04`):** entrambi i backend `llama-server` falliscono unicamente sul controfattuale `SACHS_CF04` (`grounding_missing_evidence`: target `PIP3` duplicato nell'input e mancato `contrast_state='AVG'`), che `Ollama B5` risolve invece correttamente al primo passaggio (`119` token, `0` repair).
> 3. **Ambito hardware Windows EMI:** `windows_emi.py` richiede EMI v2 e canale esposto con token `PKG` (non garantito su tutti gli host Windows 11); il badge `VALID` attesta il superamento delle soglie interne di stabilità del segnale e non una taratura ISO/IEC GUM.

---

## 2. Studio di Ablazione (Ablation Study) e Validazione Causale
La tabella seguente consolida i risultati misurati dai file JSON certificati (`ncas_frozen_heldout_summary.json` e `mudilab_paired_summary.json`), distinguendo chiaramente la campagna confermativa `held-out` dall'ablazione storica di scala:

| Strategia / Configurazione | Modello | Vincolo / Verificatore | Accuratezza Osservata (IC 95% Wilson) | Fonte Artefatto JSON |
| :--- | :--- | :--- | :---: | :--- |
| **`C0` (Baseline senza tool)** | SLM locali 0,6B–7B (`n=32` ciascuno) / Cloud 7B–111B (`n=24`) | Nessun tool, nessun vincolo | **`0/32` (`0,0%`)** locale; **`0/24` (`0,0%`)** `command-a`; **`1/24` (`4,2%`)** `command-r7b` | `mudilab_live_local_pc.json`, `mudilab_paired_summary.json` |
| **`B3` appaiato (`held-out`)** | `Qwen 3.5:4B` (`Ollama`, `n=32`) | JSON libero, nessun verificatore 8 invarianti | **`28/32` (`87,5%`, `[71,93%–95,03%]`)** | `ncas_heldout_paired_b3_b5_qwen35_4b_v2.json` (`342,94 J`) |
| **`B5` confermativo (`held-out`)** | `Qwen 3.5:4B` (`Ollama`, `n=32`) | JSON Schema + verificatore 8 invarianti | **`32/32` (`100,0%`, `[89,28%–100,0%]`)** | `ncas_heldout_paired_b3_b5_qwen35_4b_v2.json` (`547,84 J`) |
| **`B5` confermativo (`held-out`)** | `Qwen 3.5:4B` (`llama-server` `llguidance` / `GBNF`, `n=32`) | Grammatica Lark / GBNF + verificatore 8 invarianti | **`31/32` (`96,88%`, `[84,26%–99,45%]`)** | `ncas_heldout_b5_llguidance_qwen35_4b.json` (`479,96 J`), `ncas_heldout_b5_gbnf_qwen35_4b.json` (`568,81 J`) |
| **`B5` storica 12 Dic. (`dev` Asia/Sachs)** | `Qwen 3.5:4B` (`GBNF` / `llguidance`, `n=32`) | Grammatica + verificatore simbolico | `32/32` (`100,0%`, `[89,3%–100,0%]`) *(pre-fix: `28/32`)* | `fc73d141.json` (`471,01 J`), `e138ba0b.json` (`543,84 J`) |

### Interpretazione dei Risultati dell'Ablazione:
1. **Inadeguatezza di `C0`:** senza oracolo simbolico, l'inferenza numerica diretta entro tolleranza `0.0005` fallisce quasi sistematicamente (`0%–4,2%`).
2. **Guadagno appaiato `B5` vs `B3` su `held-out` (`n=32`):** `Ollama B5` elimina tutti e 4 gli errori residui di `B3` (`28/32 -> 32/32`, McNemar esatto `4–0`, `p = 0,125`, coerente con la potenza del campione `n=32`), a fronte di un incremento energetico statisticamente significativo (`E_gross +59,75%`, Wilcoxon `p = 1,11e-6`; `E_inc +61,70%`, `p = 1,11e-6`; latenza `+67,58%`, `p = 1,01e-6`), spiegabile con il campo *reasoning-first* (`98,3` vs `32,8` token in uscita).
3. **Efficienza della decodifica vincolata:** su `llama-server`, `llguidance` eguaglia l'accuratezza di `GBNF` (`31/32` ciascuno, McNemar `0–0`, `p = 1,0`) abbattendo energia lorda (`-15,62%`, `p = 1,38e-5`) e latenza (`-15,15%`, `p = 4,42e-6`) e superando anche `Ollama B5` su energia lorda (`-12,39%`, `p = 0,00185`) e latenza (`-11,98%`, `p = 0,000903`).

---

## 3. Robustezza su Reti Base vs Perturbate (`Dirichlet(1)`)
Il benchmark include varianti strutturali canoniche (`base`) e gemelle con CPT perturbate tramite distribuzione di Dirichlet (`perturbed`):
* **Conferma su `held-out` (`mudilab-oracle/2.3.0`):** `Ollama B5` mantiene **`16/16`** sulle reti canoniche e **`16/16`** sulle reti perturbate (`8/8` su ciascuno dei quattro rami di Pearl: `cond_prob`, `inter`, `coherence`, `counterfactual`). Anche `llama-server` (`GBNF` e `llguidance`) registra `16/16` su Base e `15/16` su Perturbata (unico errore: `SACHS_CF04`), confermando l'assenza di memorizzazione delle CPT.

---

## 4. Efficienza Energetica (Dominio Locale `cpu_package`, `baseline-v2` Completo)
Dai contatori hardware Windows EMI v2 / Intel RAPL (`cpu_package`, `baseline-v2` pre+post, `0 UNAVAILABLE`):
* **`llama-server` `llguidance` Lark (`held-out`):** `E_gross = 479,96 J` (`ECPC_gross = 495,44 J`), `E_inc = 430,02 J` (`ECPC_inc = 443,89 J`), latenza `15,52 s`; `VALID = 30/32` (`93,75%`, `VALID`-only `484,67 J` / `434,64 J`, `pre 3,22 W / post 3,23 W`, mediana `|drift| = 1,04%`).
* **`Ollama B5` (`held-out`):** `E_gross = 547,84 J` (`ECPC_gross = 547,84 J`), `E_inc = 463,71 J` (`ECPC_inc = 463,71 J`), latenza `17,63 s`; `VALID = 22/32` (`68,75%`, `VALID`-only `532,49 J` / `452,75 J`, `pre 4,75 W / post 4,72 W`, mediana `|drift| = 2,31%`).
* **`llama-server` `GBNF` nativo (`held-out`):** `E_gross = 568,81 J` (`ECPC_gross = 587,16 J`), `E_inc = 490,16 J` (`ECPC_inc = 505,97 J`), latenza `18,29 s`; `VALID = 29/32` (`90,62%`, `VALID`-only `555,38 J` / `482,66 J`, `pre 3,79 W / post 3,76 W`, mediana `|drift| = 1,21%`).
* **`Ollama B3` (`held-out`):** `E_gross = 342,94 J` (`ECPC_gross = 391,93 J`), `E_inc = 286,77 J` (`ECPC_inc = 327,73 J`), latenza `10,52 s`; `VALID = 20/32` (`62,5%`, `VALID`-only `340,58 J`).
* **KV-Cache (`Insurance`, `n=16`):** il riutilizzo del prefisso statico di sistema riduce l'energia di `B5` del `-41,4%` su `Qwen3.5:4B` (`934,6 J -> 548,1 J`) e fino a `261,5 J` in `B6` a cache calda.
* **Separazione dai modelli cloud:** il riferimento `Nemotron 120B` (`3.158,8 J` stimati complessivi; `8.983,3 J` medi sugli 8 controfattuali) appartiene al dominio `cloud_server` (modello Roofline Tier-2 `UNCERTAIN`) ed è sempre mantenuto separato dalle misure fisiche `cpu_package` (rapporto indicativo cross-dominio: `5,8×`–`6,6×` complessivo, `16,1×` sui controfattuali rispetto a `Ollama B5` `558,6 J`).

---

## 5. Generalizzazione Cross-Dominio (SCM Continui e Vincoli SMT) e Limiti Residui
Nel perimetro confermativo principale (tre reti bayesiane discrete standard: *Insurance*, *Asia*, *Sachs*, con catalogo esplicito di variabili e stati), la validazione su split `held-out` certificato (`mudilab-oracle/2.3.0`, `128/128 [ALIGNED_CERTIFIED]`, `baseline-v2` completo) conferma prestazioni elevate per `Qwen3.5:4B` con `B5`: **`32/32` (`100,0%`, IC 95% Wilson `[89,28%–100,0%]`)** su `Ollama` e **`31/32` (`96,88%`, IC 95% `[84,26%–99,45%]`)** su `llama-server` (`llguidance` e `GBNF`), con un netto vantaggio energetico di `llguidance` (`479,96 J`, `93,75%` `VALID`).

Per verificare la trasferibilità del paradigma NCAS oltre le reti bayesiane discrete senza alterare gli artefatti BIF congelati, la stessa pipeline (`Qwen3.5:4B` `Q4_K_M`, `llama-server`, Windows EMI v2 `cpu_package`) è stata estesa con **144 nuovi run hardware** (`135/144 VALID` = `93,8%`, `9/144 UNCERTAIN`, `0/144 UNAVAILABLE`) su due domini simbolici aggiuntivi:
* **Modelli Causali Strutturali (SCM) Continui Non Lineari (`scm_continuous_24`, 24 task: 12 base + 12 perturbati; 8 dev + 16 held-out):** `B5` raggiunge **`24/24` (`100,0%`, IC 95% `[86,2%–100,0%]`)** con `0` repair, `E_gross = 407,30 J` (`E_inc = 326,20 J`, `ECPC_gross = 407,30 J`, latenza `13,45 s`, `24/24 VALID`), rispetto a `C0` (`2/24 = 8,3%`, `1.730,03 J`, `ECPC = 20.760,39 J`; McNemar `22–0`, `p < 1e-6`, Wilcoxon `E_gross` `-76,46%`, `p = 1,94e-5`, riduzione ECPC `-51,0×`) e `B3` (`22/24 = 91,7%`, `443,64 J`, `ECPC = 483,97 J`).
* **Vincoli Logico-Aritmetici SMT (`smt_constraints_24`, 24 task: 12 base + 12 isomorfi; 8 dev + 16 held-out):** `B5` raggiunge **`23/24` (`95,8%`, IC 95% `[79,8%–99,3%]`; `11/12` base + `12/12` isomorfi; `2` repair su vincoli `OR`, unico errore residuo reale su `smt_09_base` vincolo `XOR`)** con `E_gross = 1.240,07 J` (`ECPC_gross = 1.293,99 J`), rispetto al collasso di `B3` (`0/24 = 0,0%`, `1.142,21 J`, `ECPC = ∞`; McNemar `23–0`, `p < 1e-6`) e a `C0` (`11/24 = 45,8%`, `138,27 J`, `ECPC = 301,67 J`; McNemar `12–0`, `p = 0,000488`).
* **Sintesi cross-dominio (`48` task):** `B5` totalizza **`47/48` (`97,9%`, IC 95% `[89,1%–99,6%]`)**, **`24/24` (`100,0%`)** sulle varianti anti-memorizzazione e **`31/32` (`96,9%`)** su `held-out`, confermando la separazione fra generalizzazione del paradigma simbolico (SCM e SMT) e profilo energetico dipendente dal dominio (vantaggio netto su calcolo continuo; compromesso accuratezza–energia su vincoli combinatori).

Restano oggetto di sviluppi futuri l'estensione a reti bayesiane su larga scala (`50–200+` nodi), l'ampliamento a ulteriori famiglie di SLM, la gestione di compiti aperti privi di oracolo simbolico e la validazione su host hardware eterogenei.

