
# CasualWatt

### A Scientific Framework for Energy Measurement, Attribution, and Efficiency Evaluation of AI Inference

**CasualWatt** is an open-source, modular framework designed to measure, analyze, and evaluate the energy consumption of Artificial Intelligence inference systems.

Its primary objective is to make the energy cost of AI inference more transparent, measurable, and reproducible, enabling researchers and developers to investigate the relationship between model accuracy, computational efficiency, and energy consumption.

Unlike tools that report only aggregate energy consumption, CasualWatt provides a structured measurement methodology that distinguishes physical energy domains, separates direct measurements from analytical estimates, and decomposes the inference lifecycle into five phases.

The framework supports local hardware measurements, cloud energy estimation, experimental benchmarking, and joint accuracy-energy evaluation.

---

## Table of Contents

- [Research Motivation](#research-motivation)
- [Main Contributions](#main-contributions)
- [Five-Phase Energy Measurement](#five-phase-energy-measurement)
- [Measurement Architecture](#measurement-architecture)
- [Energy Measurement and Quality Assessment](#energy-measurement-and-quality-assessment)
- [Accuracy and Energy Evaluation](#accuracy-and-energy-evaluation)
- [NCAS: Neuro-Symbolic Causal Assessment Suite](#ncas-neuro-symbolic-causal-assessment-suite)
- [Architecture](#architecture)
- [Supported Environments](#supported-environments)
- [Installation and Quick Start](#installation-and-quick-start)
- [Running Tests](#running-tests)
- [Research Reproducibility](#research-reproducibility)
- [Scientific Scope and Limitations](#scientific-scope-and-limitations)
- [Repository Structure](#repository-structure)

---

## Research Motivation

The increasing adoption of Large Language Models (LLMs) and Small Language Models (SLMs) raises an important question:

**How much energy does an AI system actually consume to produce a correct answer?**

Traditional model evaluation focuses primarily on accuracy, latency, throughput, and financial cost. However, these metrics do not fully describe the computational and environmental cost of inference.

Energy consumption is particularly difficult to compare because:

- Different hardware platforms expose different energy counters and measurement interfaces.
- Background activity and thermal variations can affect measurements.
- Model loading, initialization, prompt processing, token generation, and unloading have different energy profiles.
- Cloud inference infrastructure is generally not directly observable by the client.
- A lower energy consumption does not necessarily imply equivalent answer quality.

CasualWatt addresses these issues through a measurement and evaluation framework that explicitly distinguishes what is physically measured, what is estimated, and what cannot be reliably observed.

## Main Contributions

The project is organized around the following contributions.

### 1. Cross-platform energy measurement

Integration of hardware energy-monitoring interfaces for local CPU and GPU measurement.

Supported measurement paths include:

- Windows Energy Metering Interface (EMI).
- Linux Powercap / Intel RAPL.
- NVIDIA NVML energy counters.
- AMD GPU monitoring interfaces.
- Additional system and GPU telemetry sources where available.

The framework is designed to operate on real consumer hardware, subject to the capabilities and limitations of each platform.

### 2. Five-phase inference lifecycle decomposition

CasualWatt introduces a structured decomposition of inference energy into five canonical phases:

1. `cold_load`
2. `warm_up`
3. `prefill`
4. `decode`
5. `teardown`

This allows researchers to investigate not only the energy required to generate tokens, but also the initialization and termination costs associated with model execution.

### 3. Baseline stability and measurement quality

The framework implements a pre/post baseline methodology, system quiescence checks, quality gates, and uncertainty-related diagnostics.

Measurements are classified according to their quality and provenance rather than automatically treating every collected value as equally reliable.

### 4. Separation of physical energy domains

CasualWatt maintains an explicit distinction between:

- CPU package energy.
- GPU board energy.
- Network energy.
- Remote cloud-server energy.
- Modelled or allocated energy.

Direct hardware measurements are kept separate from analytical estimates and model-based allocations.

Unavailable measurements are not silently converted into zero-energy values.

### 5. Joint accuracy-energy evaluation

CasualWatt connects model performance with computational and energy costs.

The framework supports:

- Accuracy evaluation against declarative test specifications.
- Energy Cost per Correct Answer (ECPC).
- Paired model comparisons.
- Statistical confidence intervals.
- Multi-model benchmarking.
- Pareto frontier analysis.

The objective is to evaluate not only which model produces the correct answer, but also how much energy is required to obtain it.

---

## Five-Phase Energy Measurement

One of the main features of CasualWatt is its ability to analyze the energy consumption of the inference lifecycle through five distinct phases.

| Phase | Description | Main purpose |
|---|---|---|
| `cold_load` | Model loading and transfer into memory or GPU memory | Measure initialization overhead |
| `warm_up` | Runtime initialization, kernel preparation, cache allocation, and stabilization | Identify transient costs |
| `prefill` | Processing of the input prompt | Measure input-processing energy |
| `decode` | Autoregressive generation of output tokens | Measure token-generation energy |
| `teardown` | Model unloading and post-execution power tail | Measure termination overhead |

### Per-phase metrics

For each phase, where supported by the measurement source, CasualWatt can calculate:

- Gross energy consumption (J).
- Incremental energy consumption (J).
- Phase duration (s).
- Average power (W).
- Energy per input token.
- Energy per output token.
- Measurement provenance and quality status.

### Hardware checkpoint methodology

The phase measurement system uses cumulative hardware energy-counter checkpoints.

For two consecutive checkpoints:

\[
E_{\mathrm{gross},k}=C(t_k)-C(t_{k-1})
\]

where:

- \(C(t_k)\) is the cumulative energy-counter reading.
- \(E_{\mathrm{gross},k}\) is the gross energy consumed during phase \(k\).

Incremental energy is calculated by subtracting the estimated baseline contribution:

\[
E_{\mathrm{inc},k}
=
E_{\mathrm{gross},k}
-
P_{\mathrm{base}}\Delta t_k
\]

Signed incremental values are preserved, including negative values. This avoids introducing artificial positive energy through zero-clamping.

The framework also checks the consistency of the phase-level energy accounting against the total session measurement.

### Measurement applicability

The availability of the five phases depends on the execution environment.

- **Instrumented local execution:** all five phases can be measured through hardware counter checkpoints when the relevant sensors and quality gates permit it.
- **Simulated execution:** phase values are modelled and must not be interpreted as direct physical measurements.
- **Remote cloud APIs:** model loading, warm-up, and teardown are generally not observable by the client. Prefill and decode may be estimated when sufficient provider or model information is available.

A phase being present in the data structure does not automatically mean that it has been physically measured.

---

## Measurement Architecture

CasualWatt separates the measurement infrastructure from the systems being evaluated.

Its architecture consists of three principal layers.

### Python Metrological Core

Located in:

`casualwatt_core/src/casualwatt`

Responsible for:

- Hardware energy acquisition.
- Baseline calibration and stability analysis.
- Measurement quality assessment.
- Energy attribution and accounting.
- Phase-level energy decomposition.
- Experimental orchestration.
- Data validation and export.

### Local Sensor Bridge

The Sensor Bridge exposes local hardware capabilities to the web application through an HTTP interface.

Default endpoint:

`127.0.0.1:8765`

Main endpoints include:

- `/health`
- `/probe`
- `/session/begin`
- `/session/{id}/finish`
- `/results`

It provides hardware capability information, system diagnostics, measurement session management, and access to collected results.

### Web Workbench

The React and TypeScript interface, served through the Express backend, provides an interactive environment for:

- Running inference experiments.
- Comparing local and cloud models.
- Configuring test suites.
- Inspecting energy measurements.
- Analyzing model accuracy.
- Visualizing energy efficiency and Pareto frontiers.
- Exporting experimental results.

---

## Energy Measurement and Quality Assessment

CasualWatt distinguishes the numerical result of a measurement from the quality and provenance of that result.

### Baseline methodology

The baseline system is designed to characterize background energy consumption before and after the experimental workload.

The pre/post methodology helps identify environmental drift and background activity that could affect the measurement.

### Quality states

The raw measurement quality system uses five states:

| State | Meaning |
|---|---|
| `VALID` | Measurement passed the applicable quality gates |
| `QUALIFIED` | Measurement is usable with documented limitations |
| `INCONCLUSIVE` | Available evidence is insufficient |
| `INVALID` | Measurement failed the applicable validation criteria |
| `UNAVAILABLE` | Required measurement data is not available |

The interface may map these raw states into simplified visual indicators while preserving the original status in exported data.

### Measurement provenance

CasualWatt distinguishes direct hardware-counter measurements from modelled or analytically estimated values.

This distinction is essential when comparing local execution with remote cloud inference.

---

## Accuracy and Energy Evaluation

CasualWatt is designed to evaluate model quality and energy consumption together.

A central metric is:

### Energy Cost per Correct Answer (ECPC)

\[
ECPC =
\frac{\text{Total Energy Consumption}}
{\text{Number of Correct Answers}}
\]

This metric connects answer correctness with the energy required to obtain it.

The framework also supports:

- Empirical accuracy.
- Paired experimental comparisons.
- Wilson confidence intervals.
- Statistical comparisons where the experimental design supports them.
- Multi-model evaluation.
- Pareto frontier analysis.

The objective is to identify configurations that offer a favorable balance between accuracy and energy consumption, rather than optimizing either metric in isolation.

---

## NCAS: Neuro-Symbolic Causal Assessment Suite

**NCAS (Neuro-Symbolic Causal Assessment Suite)** is a separate neuro-symbolic software suite used as an experimental case study within the CasualWatt research project.

It addresses a different problem: how to combine compact language models with exact symbolic reasoning mechanisms to solve causal reasoning tasks reliably.

NCAS integrates:

- A local Small Language Model (SLM).
- An exact causal inference oracle.
- Discrete Bayesian network reasoning.
- Constrained decoding.
- Symbolic output verification.
- Deterministic orchestration strategies.
- Experimental evaluation and held-out testing.

Its causal oracle is independently verified through four inference engines.

The neuro-symbolic architecture progressively combines language-model interpretation with formal constraints and symbolic verification.

### Research objective

NCAS investigates whether a compact local language model, combined with exact symbolic reasoning and constrained generation, can achieve reliable causal reasoning while reducing the computational and energy cost compared with direct language-model inference.

### Relationship between CasualWatt and NCAS

The two systems have distinct responsibilities:

- **CasualWatt** provides the measurement, benchmarking, and energy-evaluation infrastructure.
- **NCAS** is the neuro-symbolic system evaluated as a black-box experimental workload.

This separation allows the measurement framework to remain independent of the specific system under test.

NCAS is therefore an application and experimental case study, not a dependency of the CasualWatt metrological core.

---

## Architecture

```text
                    RESEARCH EXPERIMENT
                           |
             +-------------+-------------+
             |                           |
       CasualWatt                    NCAS
  Measurement Framework       Neuro-Symbolic Suite
             |                           |
   +---------+---------+       +---------+---------+
   |         |         |       |         |         |
 Sensors  Baseline  Evaluation SLM    Causal    Symbolic
   |       Analysis   Engine          Oracle   Verification
   |         |         |       |         |         |
   +---------+---------+       +---------+---------+
             |                           |
      Energy / Quality              Correctness /
        Measurements                Reasoning Results
             |                           |
             +-------------+-------------+
                           |
                 Joint Experimental
                  Analysis
              Accuracy / Energy / Cost
```

---

## Supported Environments

### Local execution

| Environment | Measurement technology |
|---|---|
| Windows 11 | Windows Energy Metering Interface (EMI) |
| Linux | Powercap / Intel RAPL |
| NVIDIA GPUs | NVML energy counters |
| AMD GPUs | Available AMD monitoring interfaces |

Actual measurement availability depends on hardware support, operating-system permissions, drivers, and sensor reliability.

### Local language-model inference

The web workbench supports local inference through Ollama.

### Cloud inference

The server-side cloud integration supports configured providers through the application proxy and associated EcoLogits integrations.

Cloud energy values are estimates or provider-derived values, not direct measurements of the remote server's physical energy counters.

---

## Installation and Quick Start

### Requirements

- Python 3.11 or newer.
- Node.js and npm.
- A supported operating system and hardware configuration for physical energy measurements.
- Ollama for local model inference, when required.
- API credentials for cloud providers, when required.

### 1. Clone the repository

```bash
git clone https://github.com/SystemOutlier/casualwatt.git
cd casualwatt
```

### 2. Install the web application

```bash
npm install
```

Optionally configure server-side provider credentials by copying `.env.example` to `.env`.

Do not place API keys in frontend code or commit credentials to the repository.

Start the application:

```bash
npm run dev
```

Open:

```text
http://localhost:3000
```

### 3. Install Python dependencies

The Python core can be installed in editable mode:

```bash
python -m pip install -e ./casualwatt_core
```

Optional dependencies can be installed according to the hardware and integrations required.

For example:

```bash
python -m pip install -e "./casualwatt_core[system,gpu-nvidia]"
```

### 4. Probe local hardware

```bash
casualwatt probe
```

This command inspects available hardware measurement capabilities and system conditions.

### 5. Start the Sensor Bridge

```bash
casualwatt bridge --host 127.0.0.1 --port 8765
```

The web application can then communicate with the local measurement service.

---

## Running Tests

The Python test suite can be executed with:

```bash
python -m pytest casualwatt_core/tests -v
```

Alternatively, using the standard library test runner:

```bash
PYTHONPATH=casualwatt_core/src python -m unittest discover -s casualwatt_core/tests -v
```

Build and validate the web application:

```bash
npm run build
```

The repository also includes automated GitHub Actions workflows for continuous integration.

---

## Research Reproducibility

Reproducibility is a central design objective of CasualWatt.

The framework is designed to preserve:

- Experimental configurations.
- Model and hardware identification.
- Measurement source and provenance.
- Baseline diagnostics.
- Measurement quality states.
- Raw experimental records.
- Statistical evaluation outputs.
- Exportable JSON, JSONL, CSV, and HTML reports where supported.

The objective is to make experimental results inspectable and to support independent replication on compatible hardware.

---

## Scientific Scope and Limitations

CasualWatt distinguishes between direct measurement, analytical estimation, and modelled attribution.

Some important limitations must be considered when interpreting results:

1. Hardware energy counters have platform-specific capabilities and measurement limitations.
2. A measurement passing operational quality gates is not, by itself, proof of traceable absolute accuracy.
3. Physical measurement of remote cloud infrastructure is generally unavailable to the client.
4. Cloud energy estimates depend on assumptions about hardware, model architecture, utilization, and infrastructure.
5. Phase-level physical measurement requires appropriate sensor resolution and sufficient phase duration.
6. Results obtained on different hardware platforms must be interpreted according to their measurement domains and provenance.

These distinctions are intentional: the framework aims to avoid presenting estimates or unavailable telemetry as direct physical measurements.

---

## Repository Structure

```text
casualwatt/
│
├── casualwatt_core/
│   ├── src/
│   │   └── casualwatt/
│   ├── tests/
│   └── scripts/
│
├── docs/
│   └── Research and technical documentation
│
├── scripts/
│
├── src/
│   └── Web application components
│
├── server.ts
├── package.json
├── .env.example
└── README.md
```

---

## Project

**CasualWatt**  
An open-source research and software project focused on energy measurement and efficiency evaluation for AI inference systems.

Repository:  
https://github.com/SystemOutlier/casualwatt

---

*CasualWatt aims to contribute to reproducible and scientifically grounded energy evaluation of Artificial Intelligence systems.*
