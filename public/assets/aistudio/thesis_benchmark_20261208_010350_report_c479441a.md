# Report Sperimentale Multi-Ambiente — CasualWatt

- **Generato (UTC)**: `2026-12-08T01:17:42Z`
- **Schema**: `casualwatt.multi-env-thesis-report/1.0`
- **Repliche totali**: `144` | **Segmenti 5-fasi salvati**: `288`

## 1. Ambienti Sperimentali e Sensori Hardware

| # | Ambiente | OS / Host | Sensore | Dominio | Quiescenza | Run | Profili 5-Fasi |
|---|---|---|---|---|---:|---:|---:|
| 1 | Linux Live USB — CPU (Linux RAPL) | Linux 6.14.0-37-generic | `rapl` | `cpu_package` | Non pronto | 144 | 0 |

## 2. Riepilogo Energetico e Accuratezza (Partizionato per Dominio)

| Ambiente | Modello | Baseline | Acc. % (Wilson 95% CI) | Latenza (s) | Gross (J) | Net (J) ± u | J/tok | ECPC (J) | Valid % |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| Linux Live USB — CPU (Linux RAPL) | `hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest` | `baseline-v2` | 100.0% [79.6, 100.0] | 21.01 | 555.053 | 181.461 | 0.2376 | 182.637 | 0.0% |
| Linux Live USB — CPU (Linux RAPL) | `llama3.2:3b` | `baseline-v2` | 40.0% [19.8, 64.2] | 17.66 | 498.651 | 216.243 | 1.2708 | 470.963 | 0.0% |
| Linux Live USB — CPU (Linux RAPL) | `functiongemma:270m-it-fp16` | `baseline-v2` | 0.0% [0.0, 20.4] | 0.74 | 20.437 | 8.738 | 0.4039 | n/a | 0.0% |
| Linux Live USB — CPU (Linux RAPL) | `llama3.1:8b` | `baseline-v2` | 60.0% [35.8, 80.2] | 31.12 | 935.120 | 988.727 | 4.5646 | 1462.241 | 0.0% |
| Linux Live USB — CPU (Linux RAPL) | `hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest` | `baseline-legacy-v1` | 100.0% [79.6, 100.0] | 14.53 | 459.065 | 370.347 | 0.5125 | 401.522 | 0.0% |
| Linux Live USB — CPU (Linux RAPL) | `llama3.2:3b` | `baseline-legacy-v1` | 40.0% [19.8, 64.2] | 13.81 | 460.599 | 444.044 | 1.7008 | 842.919 | 0.0% |
| Linux Live USB — CPU (Linux RAPL) | `functiongemma:270m-it-fp16` | `baseline-legacy-v1` | 0.0% [0.0, 20.4] | 0.64 | 18.940 | 16.027 | 0.4107 | n/a | 0.0% |
| Linux Live USB — CPU (Linux RAPL) | `llama3.1:8b` | `baseline-legacy-v1` | 60.0% [35.8, 80.2] | 27.58 | 924.295 | 973.023 | 4.1206 | 1238.184 | 0.0% |

## 4. Confronto Protocolli Baseline (`baseline-v2` Pre/Post vs `baseline-legacy-v1` Pre-Only)

| Ambiente | Modello | P_base v2 (W) | P_base v1 (W) | E_inc v2 (J) | E_inc v1 (J) | Δ E_inc (%) | Drift v2 (%) |
|---|---|---:|---:|---:|---:|---:|---:|
| Linux Live USB — CPU (Linux RAPL) | `hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest` | 17.82 | 6.24 | 181.461 | n/a | n/a | 2.18% |
| Linux Live USB — CPU (Linux RAPL) | `llama3.2:3b` | 16.53 | 5.41 | 216.243 | n/a | n/a | 3.48% |
| Linux Live USB — CPU (Linux RAPL) | `functiongemma:270m-it-fp16` | 15.45 | 5.24 | n/a | n/a | n/a | 7.88% |
| Linux Live USB — CPU (Linux RAPL) | `llama3.1:8b` | 5.36 | 5.47 | n/a | n/a | n/a | 7.09% |

## 6. Frontiere di Pareto (Strettamente Partizionate per Dominio)

- **Linux Live USB — CPU (Linux RAPL)** (`rapl` / `cpu_package` / `baseline-v2`): Frontiera ottima = `hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest`
- **Linux Live USB — CPU (Linux RAPL)** (`rapl` / `cpu_package` / `baseline-legacy-v1`): Frontiera ottima = `hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest`
