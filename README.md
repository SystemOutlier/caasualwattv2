<div align="center">

<pre>
<code style="color: #2ea043;">
 ██████╗ █████╗ ███████╗██╗   ██╗ █████╗ ██╗     ██╗    ██╗ █████╗ ████████╗████████╗
██╔════╝██╔══██╗██╔════╝██║   ██║██╔══██╗██║     ██║    ██║██╔══██╗╚══██╔══╝╚══██╔══╝
██║     ███████║███████╗██║   ██║███████║██║     ██║ █╗ ██║███████║   ██║      ██║   
██║     ██╔══██║╚════██║██║   ██║██╔══██║██║     ██║███╗██║██╔══██║   ██║      ██║   
╚██████╗██║  ██║███████║╚██████╔╝██║  ██║███████╗╚███╔███╔╝██║  ██║   ██║      ██║   
 ╚═════╝╚═╝  ╚═╝╚══════╝ ╚═════╝ ╚═╝  ╚═╝╚══════╝ ╚══╝╚══╝ ╚═╝  ╚═╝   ╚═╝      ╚═╝   
      measure the joules · attribute the cost    ⚡  reproducible AI energy metrology
</code>
</pre>

<p>
  <a href="#prerequisites">
    <img src="https://img.&#115;hields.io/badge/Python-3.11%2B-blue?logo=python&logoColor=white" alt="Python 3.11+">
  </a>
  <a href="LICENSE">
    <img src="https://img.&#115;hields.io/badge/License-Custom-green" alt="License">
  </a>  
</p>
<p>
  <strong>English</strong> | <a href="README.it.md">Italiano</a>
</p>


</div>


**A modular workbench for profiling, benchmarking, and auditing AI inference energy.**

CasualWatt makes energy costs transparent and reproducible. Rather than reporting a single number, it isolates hardware domains, separates physical readings from estimates, and splits execution into five stages.

<div align="center">
  <img src="https://github.com/user-attachments/assets/0ffdf153-b225-4c23-bac7-510dc34062d9"  width="75%">
</div>



---

## Core Capabilities

* **Cross-Platform Sensors:** Reads CPU and GPU counters across Linux, Windows, NVIDIA, and AMD hardware.
* **Five-Stage Decomposition:** Tracks power across `cold_load`, `warm_up`, `prefill`, `decode`, and `teardown`.
* **Quality-Gated Metrology:** Uses pre/post baseline checks and five validation states to flag noisy readings.
* **Domain Separation:** Keeps physical sensor data strictly separate from cloud allocations and analytical models.
* **Joint Efficiency Metrics:** Evaluates models using Energy Cost per Correct Answer (ECPC) and Pareto frontiers.

---

## Quick Start

### Prerequisites
* **Python 3.11+** and **Node.js**
* **Ollama** (optional, for running local LLMs)
* **Elevated permissions** (optional, required by some OS power counters like Windows EMI or Linux RAPL)

### 1. Clone and Setup Web App
```bash
git clone https://github.com/SystemOutlier/casualwatt
cd casualwatt
npm install
```
*(Optional)* Copy `.env.example` to `.env` to add cloud API credentials.

### 2. Create Environment & Install Core

**Linux / macOS:**
```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e "./casualwatt_core[system,gpu-nvidia]"
```

**Windows (PowerShell):**
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".\casualwatt_core[system,gpu-nvidia]"
```

### 3. Probe Sensors & Launch
```bash
# Inspect available hardware counters
casualwatt probe

# Terminal 1: Start the local sensor bridge (run as Admin/sudo if sensors require it)
casualwatt bridge --host 127.0.0.1 --port 8765

# Terminal 2: Launch the web workbench
npm run dev
```
Open `http://localhost:3000` in your browser.

---

## System Architecture

```text
                  ┌──────────────────────────────────────┐
                  │            Web Workbench             │
                  │   (React + TypeScript + Express)     │
                  └──────┬───────────┬────────────┬──────┘
                         │           │            │
          ┌──────────────┘           │            └──────────────┐
          ▼ HTTP REST                ▼ Local API                 ▼ Server Proxy
┌──────────────────┐       ┌──────────────────┐        ┌──────────────────┐
│  Sensor Bridge   │       │  Local Runtime   │        │ Cloud Estimators │
│ (127.0.0.1:8765) │       │     (Ollama)     │        │   (EcoLogits)    │
└────────┬─────────┘       └──────────────────┘        └──────────────────┘
         │
         ▼
┌──────────────────────────────────────┐
│      Python Metrological Core        │
│          (casualwatt_core)           │
└──────────────────┬───────────────────┘
                   │
                   ▼
┌──────────────────────────────────────┐
│          Hardware Counters           │
│     (RAPL / EMI / NVML / AMD)        │
└──────────────────────────────────────┘
```


* **Metrological Core:** Handles counter acquisition, baseline calibration, quality gates, and statistical exports.
* **Sensor Bridge:** Exposes hardware probes and session lifecycle endpoints over a local HTTP API.
* **Web Workbench:** Interactive UI for running benchmarks, inspecting phases, and plotting Pareto curves.

---

## Methodology & Metrics

### Incremental Phase Energy
Energy per stage $k$ is computed from cumulative hardware counter checkpoints $C(t)$:

$$E_{\mathrm{gross},k} = C(t_k) - C(t_{k-1})$$

$$E_{\mathrm{inc},k} = E_{\mathrm{gross},k} - P_{\mathrm{base}}\Delta t_k$$

Signed incremental values are kept without zero-clamping to prevent artificial positive bias. Each reading carries its provenance (physical vs. modelled) and a quality state (`VALID`, `QUALIFIED`, `INCONCLUSIVE`, `INVALID`, or `UNAVAILABLE`).

### Energy Cost per Correct Answer (ECPC)
To evaluate efficiency alongside response accuracy:

$$\text{ECPC} = \frac{\text{Total Energy (J)}}{\text{Correct Answers}}$$

---
### Five-Phase Lifecycle Breakdown

CasualWatt decomposes inference execution into five canonical stages to isolate initialization and termination overhead from active token generation:

| Phase | Scope | Primary Measurement Goal |
| :--- | :--- | :--- |
| **`cold_load`** | Model loading and transfer to RAM/VRAM | Quantify cold-start memory overhead |
| **`warm_up`** | Runtime initialization, kernel prep, and cache setup | Isolate transient startup costs |
| **`prefill`** | Input prompt ingestion and KV-cache population | Measure prompt-processing energy |
| **`decode`** | Autoregressive output token generation | Measure per-token generation energy |
| **`teardown`** | Model unloading and post-execution power tail | Capture resource-release overhead |

*Note: On remote cloud APIs, `cold_load`, `warm_up`, and `teardown` are not observable from the client; only `prefill` and `decode` are analytically estimated when provider metadata is available.*

---

## Scientific Scope & Limitations

To ensure transparent interpretation of experimental benchmarks, CasualWatt enforces strict boundaries between physical telemetry and modelled estimates:

* **Platform Counter Variance:** Hardware interfaces (Intel RAPL, Windows EMI, NVML, AMD) differ in sampling rates, domains covered (e.g., package vs. DRAM), and driver permissions.
* **Operational vs. Metrological Validity:** Passing automated quality gates (`VALID`) confirms baseline stability and sensor consistency, not traceable laboratory-grade calibration.
* **Cloud Observability Limits:** Remote cloud server power counters are inaccessible to clients; cloud figures rely on analytical proxies (e.g., EcoLogits) and hardware assumptions.
* **Temporal Resolution:** Accurate phase-level attribution requires sufficient stage duration relative to the underlying hardware counter refresh interval.
* **Cross-Hardware Comparability:** Results collected across distinct architectures must be interpreted alongside their provenance tags and measurement boundaries.

---

## Case Study: NCAS

This repository includes experimental workloads for **NCAS**, an external neuro-symbolic suite combining small language models with Bayesian inference and symbolic verification. CasualWatt evaluates NCAS as a black-box workload to compare its energy footprint against standard prompting. *(See `docs/` for full details).*

---

## Testing & Repository Structure

Run the test suite and verify the web build:

```bash
# Python tests (Linux & Windows)
python -m pytest casualwatt_core/tests -v

# Web application build
npm run build
```

* `casualwatt_core/` — Python measurement engine, CLI, and test suite
* `src/` & `server.ts` — React workbench and Express API proxy
* `docs/` — Technical documentation and case study notes
* `tesi_latex/` — LaTeX source files for the accompanying thesis
* `casualwatt.ipynb` — Exploratory analysis notebook

---

---

## Academic Context & Dual Licensing

CasualWatt was developed as an academic research and thesis project (LaTeX sources are available in `tesi_latex/`).

This software is distributed under a **Dual Licensing** model:

* **Academic & Open-Source Use (AGPLv3):** Free for students, researchers, and open-source projects under the GNU Affero General Public License v3.0. Any derivative work or network-hosted service incorporating CasualWatt must also be released under AGPLv3.
* **Commercial Use:** Integrating CasualWatt into proprietary software, closed-source enterprise workflows, or commercial cloud services without disclosing source code requires a **Commercial License**.

For commercial licensing inquiries, please contact the author at **systemoutlier.mind@gmail.com**.
