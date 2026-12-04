# Reimplementazione scientifica indipendente in CasualWatt: ML.ENERGY, TokenPowerBench e SweetSpot

Questo documento registra la separazione formale tra **metodologia scientifica pubblicata**, **implementazione software autonoma** (zero dipendenze esterne, puro Python `>=3.10`), **provenienza dei parametri** e **verifica di licenze, dataset e brevetti**.

Nessuna riga di codice sorgente di terze parti è stata copiata né alcun dataset esterno è stato redistribuito all'interno di `casualwatt_core`.

---

## 1. SweetSpot (`casualwatt.estimators.sweetspot`)

- **Pubblicazione di riferimento**: H. Pizzini Cavagna, A. Proia, G. Madella, G. B. Esposito, F. Antici, D. Cesarini, Z. Kiziltan, A. Bartolini (2026), *"SweetSpot: An Analytical Model for Predicting Energy Efficiency of LLM Inference"*, `arXiv:2602.05695v2`, DOI `10.48550/arXiv.2602.05695`.
- **Verifica licenze e IP**:
  - Articolo arXiv: **CC BY 4.0**.
  - Dataset complementare su Zenodo (`10.5281/zenodo.18714476`): **CC BY 4.0**. Nessun dato Zenodo è incluso nel repository CasualWatt.
  - Brevetti / segreti commerciali: nessuno dichiarato nella pubblicazione; modello puramente analitico derivato dalle equazioni pubblicate (Sez. 4.1–4.3, 5.1.3).
- **Formule implementate**:
  - Integrazione trapezoidale (Sez. 5.1.3): $E_{\text{tot}} = \sum_i \frac{P_i + P_{i+1}}{2}(t_{i+1}-t_i)$.
  - Complessità computazionale (Sez. 4.1):
    - $F_{\text{prefill}} = L (24 n_{\text{in}} d^2 + 4 n_{\text{in}}^2 d)$
    - $F_{\text{decode}} = L \left(24 n_{\text{out}} d^2 + 4 d \left(n_{\text{out}} n_{\text{in}} + \frac{n_{\text{out}}(n_{\text{out}}-1)}{2}\right)\right)$
  - Traffico di memoria (Sez. 4.2):
    - $M_{\text{prefill}} = L (10 n_{\text{in}} d + 10 d^2 + 2 n_{\text{in}}^2 n_q)$
    - $M_{\text{decode}} = L \left(7 d n_{\text{out}} + 10 d^2 n_{\text{out}} + (n_q + d)\left(n_{\text{in}} n_{\text{out}} + \frac{n_{\text{out}}(n_{\text{out}}-1)}{2}\right)\right)$
  - Modello polinomiale completo (Eq. 5):
    $$E_{\text{tot}}(n_{\text{in}}, n_{\text{out}}) = \theta_0 n_{\text{out}} + \theta_1 n_{\text{in}}^2 + \theta_2 n_{\text{out}} n_{\text{in}} + \theta_3 n_{\text{in}} + \theta_4 n_{\text{out}}^2 + \theta_5$$
    $$E_{\text{tok}}(n_{\text{in}}, n_{\text{out}}) = \theta_0 + \frac{\theta_1 n_{\text{in}}^2}{n_{\text{out}}} + \theta_2 n_{\text{in}} + \frac{\theta_3 n_{\text{in}}}{n_{\text{out}}} + \theta_4 n_{\text{out}} + \frac{\theta_5}{n_{\text{out}}}$$
  - Lunghezza ottima analitica (Eq. 6):
    $$n_{\text{out}}^\ast(n_{\text{in}}) = \sqrt{\frac{\theta_1 n_{\text{in}}^2 + \theta_3 n_{\text{in}} + \theta_5}{\theta_4}} \quad (\theta_4 > 0,\ \text{numeratore} > 0)$$
- **Separazione metodo vs implementazione**:
  - Le equazioni pure sono funzioni stateless indipendenti dal solver;
  - `fit_sweetspot_model(...)` risolve i parametri $\theta_0\dots\theta_5$ tramite minimi quadrati pesati (obiettivo relativo su $E_{\text{tok}}$ o $E_{\text{tot}}$) con eliminazione gaussiana e pivoting parziale in puro Python;
  - `SweetSpotEstimator` emette `EnergyQuantity(kind=EnergyKind.MODELLED, domain="cloud_server", qualified_for_gum=False)` con controllo automatico di estrapolazione fuori dominio (`WARNING:EXTRAPOLATION_OUTSIDE_CALIBRATION_DOMAIN`) e provenienza esplicita dei parametri (`ParameterProvenance`).

---

## 2. ML.ENERGY (`casualwatt.estimators.ml_energy`)

- **Pubblicazione di riferimento**: J.-W. Chung, J. J. Ma, R. Wu, J. Liu, O. J. Kweon, Y. Xia, Z. Wu, M. Chowdhury (2025), *"The ML.ENERGY Benchmark: Toward Automated Inference Energy Measurement and Optimization"*, `arXiv:2505.06371v2`, DOI `10.48550/arXiv.2505.06371`.
- **Verifica licenze e IP**:
  - Articolo arXiv: `arXiv.org perpetual non-exclusive license`.
  - Repository di riferimento `ml-energy/benchmark`: **Apache License 2.0** (include clausola esplicita di *patent grant*). Nessun codice di terze parti copiato né dati della leaderboard redistribuiti.
- **Formule e algoritmi implementati**:
  - Batching sincrono / Diffusion (Eq. 1): $E_{\text{request}} = E_{\text{batch}} / B$.
  - Rilevazione dello stato stazionario in *iteration-level batching* (Sez. 3.2): individuazione dell'intervallo contiguo massimo $[t_{\text{ss,start}}, t_{\text{ss,end}}]$ con occupazione batch satura a $B_{\max}$ (escludendo ramp-up e ramp-down; *fail-closed* `None` se la saturazione non viene raggiunta).
  - Attribuzione energetica steady-state (Eq. 2):
    $$\bar{e}_{\text{tok,steady}} = \frac{E_{\text{steady}}}{\text{Tokens}_{\text{steady}}}, \qquad \bar{E}_{\text{request}} = \bar{e}_{\text{tok,steady}} \times \frac{1}{N}\sum_{i=1}^N \text{Tokens}_{\text{request}, i}$$
  - Metriche derivate di servizio (Sez. 3.4): $\bar{P}_{\text{steady}} = E_{\text{steady}} / \Delta t_{\text{steady}}$, Throughput/Watt, costo elettrico e $CO_2\text{e}$ operativa opzionali.
  - Ottimizzazione Pareto Tempo–Energia *application-aware* (Sez. 3.3): selezione automatica della metrica di latenza coerente con lo SLA (TPOT medio per chat in streaming vs tempo totale di completamento per codice/batch/diffusion) e raccomandazione di $\arg\min E_{\text{request}}$ soggetto a $\text{latency} \le T_{\text{target}}$ su dominio energetico omogeneo.

---

## 3. TokenPowerBench (`casualwatt.estimators.tokenpowerbench`)

- **Pubblicazione di riferimento**: C. Niu, W. Zhang, J. Li, Y. Zhao, T. Wang, X. Wang, Y. Chen (2025 / AAAI '26), *"TokenPowerBench: Benchmarking the Power Consumption of LLM Inference"*, `arXiv:2512.03024v1`, DOI `10.48550/arXiv.2512.03024`.
- **Verifica licenze e IP (vincolo restrittivo rilevato)**:
  - Articolo arXiv: `arXiv.org perpetual non-exclusive license`.
  - Repository GitHub `chenxuniu/TokenPowerBench`: **nessuna licenza verificabile rilevata (`license=None` via GitHub API)**.
  - Azione adottata: **ispezione, copia e redistribuzione del repository e dei dataset rigorosamente vietate**. L'implementazione è stata sviluppata in modalità *clean-room* esclusivamente dalle definizioni matematiche pubblicate nelle Sezioni 3–4 dell'articolo `arXiv:2512.03024v1`, ed è registrata in `TOKENPOWERBENCH_METHOD_RECORD` con stato `LicenseAuditStatus.UNLICENSED_DO_NOT_COPY_OR_REDISTRIBUTE` per codice e dataset esterni.
- **Formule e modelli implementati**:
  - Scomposizione temporale allineata alle fasi (Eq. 1): $E_{\text{total}} = E_{\text{Prefill}} + E_{\text{Decode}}$, mediante integrazione trapezoidale con interpolazione lineare esatta sui confini $[t_{\text{prefill}}, t_{\text{TTFT}}, t_{\text{decode\_end}}]$ (conservazione esatta dell'integrale tra fase prefill, decode e totale).
  - Scomposizione spaziale a 3 livelli (Eq. 2): $E_{\text{total}} = E_{\text{GPU}} + E_{\text{CPU}} + E_{\text{DRAM}} + E_{\text{Others}}$, con gerarchia `LEVEL1_ACCELERATOR` / `LEVEL2_NODE` / `LEVEL3_FACILITY` e emissione di `EnergyQuantity` su domini disgiunti anti-doppio conteggio.
  - Metriche normalizzate e squilibrio multi-GPU: `energy_per_output_token_j`, `decode_energy_per_output_token_j`, `prefill_energy_per_prompt_token_j`, `edp_j_s`, `compute_device_power_imbalance` (rapporto max/min, CV, indice di fairness di Jain per configurazioni TP/PP) e confronto parametrico (`summarize_sensitivity_sweep` per dense/MoE, quantizzazione, batch size, lunghezza contesto).
