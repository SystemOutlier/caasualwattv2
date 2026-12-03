# CasualWatt v2

**CasualWatt** is a modular metrological framework and interactive web workbench for profiling, benchmarking, and auditing the energy consumption, token velocity, carbon footprint, and **ECPC (Energy Cost per Correct Answer)** of both **local LLMs (via Ollama)** and **cloud LLMs (via server-side proxy)**.

> **Architectural Boundary**: CasualWatt is an independent measurement & evaluation instrument. External systems under test (e.g., MUDILab) are invoked purely as black-box workloads and never imported into `casualwatt_core` or the web workbench.

---

## Core Architecture

1. **Python Metrological Core (`casualwatt_core/src/casualwatt`)**
   - **Typed Estimands & Zero-Clamping**: Strictly separates `gross`, `incremental` (`E_inc = E_gross - P_base * t`, signed and never clamped to `0`), `allocated`, `cloud_server`, `network_nic`, and isolated `judge_energy_j`.
   - **Pre/Post Baseline & Quiescence Audit**: Session-matched adaptive pre/post idle baseline (`baseline-v2`) with conservative $n=3$ semi-range uncertainty propagation and `EnvironmentQuiescenceProbe` (`ac_power`, `cpu_busy_pct`, active power plan).
   - **5-State Raw Quality Gate → 3-State UI Mapping**: Assigns `VALID`, `QUALIFIED`, `INCONCLUSIVE`, `INVALID`, `UNAVAILABLE` (`raw_status`) and deterministically maps to UI badges (`VALID`, `UNCERTAIN`, `UNAVAILABLE`) while preserving `raw_status` in JSON and CSV exports.
   - **Hardware Sensor Providers**:
     - Windows EMI (`SetupAPI` / `RAPL` channels) & Linux `powercap` RAPL with wrap-around correction
     - NVIDIA NVML prioritizing cumulative `nvmlDeviceGetTotalEnergyConsumption` (mJ) for windows $\ge 1.0\text{ s}$ with sub-second trapezoidal power fallback
     - Secondary GPU adapters: NVIDIA DCGM, Linux AMDGPU `hwmon`, Windows AMD ADL
   - **Multi-Run Paired Experiment Orchestrator (`casualwatt experiment`)**: Isolated cold-load, discarded warm-up, paired task replicates, declarative validation (`non_empty`, `json_keys`, `regex`, `substring`), Wilson 95% CI, and non-dominated Pareto frontier.

2. **Local Sensor Bridge (`127.0.0.1:8765`)**
   - Exposes `/health`, `/probe` (capability matrix + quiescence), `/session/begin`, `/session/{id}/finish`, and path-confined `/results` endpoints.
   - Sends CORS and Chrome/Edge **Private Network Access** (`Access-Control-Allow-Private-Network: true`) headers on all responses.

3. **Full-Stack Web Workbench (`server.ts` + React SPA)**
   - **Live Test Bench**: Switch between **Local Ollama** and **EcoLogits Cloud Providers** (`gemini`, `openai`, `azure_openai`, `anthropic`, `mistral`, `cohere`, `huggingface`, `litellm` via `/api/cloud/generate`, plus `bytedance`, `kling_ai`, `runway` for EcoLogits analytical `video_impacts`) using server env vars — zero API keys in browser.
   - **Pareto & Multi-Model Comparator**: Run live paired comparisons across 2–4 local and/or cloud models over shared test schemas, computing empirical accuracy, ECPC, Wilson CI, and Pareto frontier.
   - **Custom Test Schemas & G-H-D-A Suite**: Build, edit, and import/export `.json` / `.jsonl` test suites with declarative `json_keys`, `regex`, `substring`, or `non_empty` rules.
   - **Results & Report Page (`Results Viewer`)**: Reads archived result files from `casualwatt_v2_runs/ui_results/` (`/api/results`) and the Python Bridge, loads local `.json`/`.jsonl` files, and exports canonical CSV, JSON, and standalone HTML reports.

---

## Quick Start

### 1. Web UI & Server Proxy (Port 3000)

Copy `.env.example` to `.env` and optionally configure any server-side EcoLogits cloud provider keys (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY` + `AZURE_OPENAI_ENDPOINT`, `ANTHROPIC_API_KEY`, `MISTRAL_API_KEY`, `COHERE_API_KEY`, `HF_TOKEN`, `LITELLM_API_KEY` + `LITELLM_BASE_URL`):

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### 2. Local Python Sensor Bridge & CLI

```bash
# Run unit tests
PYTHONPATH=casualwatt_core/src python3 -m unittest discover -s casualwatt_core/tests -v

# Probe local hardware channels & quiescence
PYTHONPATH=casualwatt_core/src python3 -m casualwatt.cli probe

# Start Sensor Bridge for real hardware counters in the Web UI
PYTHONPATH=casualwatt_core/src python3 -m casualwatt.cli bridge --host 127.0.0.1 --port 8765
```

### 3. Saving to GitHub

Use the **Save to GitHub** action in AI Studio targeting `casualwattv2`. GitHub Actions (`.github/workflows/ci.yml`) automatically verifies both the Python test suite/CLI and the TypeScript/Vite build on push and pull requests.
