"""Cross-Tool Empirical Comparison Study for CasualWatt V4 (Windows 11 CPU & Cloud).

Implements an apples-to-apples, fail-closed empirical comparison across all applicable
tools from the thesis State of the Art on Windows 11 CPU and Cloud inference:

Local Windows 11 CPU (domain = cpu_package):
  1. CasualWatt V4 (Windows EMI cumulative counter + baseline-v2 pre/post bracketing,
     5-state quality gate, GUM/P4.12 dual uncertainty budget, ECPC, zero-overhead
     baseline-v2 vs baseline-legacy-v1 audit)
  2. TokenPowerBench clean-room Eq. (1) phase-aligned integration (independent
     background EMI trace + streaming TTFT timestamp -> E_prefill / E_decode / Peak W / EDP)
  3. CodeCarbon Default (OfflineEmissionsTracker, measure_power_secs=15.0)
  4. CodeCarbon High-Frequency (OfflineEmissionsTracker, measure_power_secs=0.5)
  5. EnergiBridge CLI (auto-probed on PATH & common Win11 locations; runs isolated worker
     if binary + PawnIO/LHM driver ready)
  6. Scaphandre CLI (auto-probed on PATH & common Win11 locations; runs host + PID
     proportional attribution if ScaphandreDrv ready)
  7. Post-hoc analytical frameworks on acquired Windows 11 runs:
     - SweetSpot Eq. (5) & Eq. (6) calibrated fit + deduplicated LOOCV verification
     - ML.ENERGY Benchmark 2D Time-Energy / Accuracy-ECPC Pareto & tok/s/W efficiency

Structural OS Exclusions (probed dynamically, never fabricated):
  - pyJoules & PowerAPI/SmartWatts (Linux /sys/class/powercap & perf_event only)
  - NVIDIA NVML / AMD AMDSMI (GPU domain; strictly separated from cpu_package)

Cloud APIs (domain = cloud_server, domain = network, plus local client host domain):
  1. CasualWatt CloudEnergyOrchestrator (Tier 2 Analytical Roofline PUE=1.2 vs Tier 3 EcoLogits)
  2. EcoLogits Direct (llm_impacts WITH real request_latency vs WITHOUT request_latency)
  3. Local Client Wait Comparison (CasualWatt EMI vs CodeCarbon 0.5s during Cloud HTTP wait)
  4. CasualWatt Network V3.2 (UTF-8 payload & real latency across 4 profiles + Mytton ISP/CPE)
  5. SweetSpot Eq. (5) fit on live Cloud Tier 2 Roofline runs (Tier 2 <-> Tier 4 equivalence)
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import csv
from dataclasses import dataclass
from datetime import datetime, timezone
import inspect
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
from threading import Event, Lock, Thread
import time
from typing import Any, Callable, Iterator
from uuid import uuid4

_SCRIPT_DIR = Path(__file__).resolve().parent
_CORE_SRC = _SCRIPT_DIR.parent / "src"
_REPO_ROOT = _SCRIPT_DIR.parent.parent
for _p in (str(_CORE_SRC), str(_SCRIPT_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import run_thesis_benchmark as rtb  # noqa: E402
from casualwatt.domain import MeasurementStatus  # noqa: E402
from casualwatt.estimators import (  # noqa: E402
    CalibrationPoint,
    CloudEnergyOrchestrator,
    CloudEstimationRequest,
    EcoloCloudEstimator,
    InferencePhaseWindow,
    MlEnergyConfigPoint,
    NetworkEnergyEstimator,
    NetworkPowerModelParams,
    PowerTraceSample,
    align_phase_power_trace,
    build_time_energy_pareto_frontier,
    fit_sweetspot_model,
    sweetspot_complete_e_tok_j,
    sweetspot_optimal_output_tokens,
)
from casualwatt.evaluation.cleanroom_benchmarks import (  # noqa: E402
    MAEF_CLEANROOM_PROVENANCE,
    CleanRoomTaskSpec,
)
from casualwatt.measurement import MeasurementRequest, MeasurementRunner  # noqa: E402
from casualwatt.protocol import (  # noqa: E402
    BaselineProtocolConfig,
    BaselineWindow,
    EnvironmentQuiescenceProbe,
    ExecutionEnvironmentMode,
    MetrologicalGateConfig,
    PowerObservation,
)
from casualwatt.protocol.baseline import compare_baseline_protocols  # noqa: E402
from casualwatt.providers import UnsupportedEnergyPlatform, create_energy_source, probe_capabilities  # noqa: E402
from casualwatt.providers.errors import EnergySourceUnavailable  # noqa: E402
from casualwatt.workloads.ollama import OllamaBackend  # noqa: E402


DEFAULT_LOCAL_MODELS: tuple[str, ...] = (
    "functiongemma:270m-it-fp16",
    "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest",
    "llama3.2:3b",
)

DEFAULT_OPENROUTER_MODELS: tuple[str, ...] = (
    "meta-llama/llama-3.1-8b-instruct",
    "deepseek/deepseek-chat",
    "openai/gpt-4o-mini",
)

NETWORK_PROFILE_IDS: tuple[str, ...] = (
    "carbon_trust_2021_fixed",
    "swdm_v4_2024_global_network",
    "carbon_trust_2021_mobile",
    "aslan_2018_fixed_2015",
)


# Additional deterministic clean-room length-sweep tasks (ensure >= 6 distinct (n_in, n_out) points
# for SweetSpot Eq. (5) even when running --suite quick --length-sweep).
LENGTH_SWEEP_TASKS: tuple[CleanRoomTaskSpec, ...] = (
    CleanRoomTaskSpec(
        id="cmp_sweep_short_math",
        name="Length Sweep Short Arithmetic (~40 in / ~10 out)",
        category="Mathematical Reasoning",
        category_it="Sweep Lunghezza Breve",
        domain_group="reasoning",
        difficulty="easy",
        language="it",
        task_class="numeric_exact_or_tol",
        evaluation_mode="ground_truth",
        validation_mode="numeric",
        provenance=MAEF_CLEANROOM_PROVENANCE,
        prompt="Un nodo edge consuma 25 W per 120 secondi. Quanti Joule totali consuma? Rispondi solo con il numero.",
        expected_ground_truth="3000",
        expected_output=3000.0,
        numeric_spec={"expected": 3000.0, "absolute_tolerance": 0.1, "relative_tolerance": 0.0, "unit": "J"},
        tags=("clean-room", "length-sweep"),
    ),
    CleanRoomTaskSpec(
        id="cmp_sweep_med_extract",
        name="Length Sweep Medium Structured Telemetry (~140 in / ~60 out)",
        category="Information Extraction",
        category_it="Sweep Lunghezza Media",
        domain_group="data",
        difficulty="medium",
        language="it",
        task_class="structured_json_value",
        evaluation_mode="ground_truth",
        validation_mode="json_exact",
        provenance=MAEF_CLEANROOM_PROVENANCE,
        prompt=(
            "Analizza questo estratto di telemetria hardware su nodo Windows 11:\n"
            "- Finestra pre: potenza media 14.2 W, durata 3.0 s, campioni 6, CV 4.1%.\n"
            "- Workload: modello llama3.2:3b, prompt_tokens 140, completion_tokens 60, latenza 1.80 s, energia lorda 58.6 J.\n"
            "- Finestra post: potenza media 14.4 W, drift 1.4%.\n"
            "Calcola l'energia baseline (14.3 * 1.80 = 25.74 J) e l'energia netta (58.6 - 25.74 = 32.86 J). "
            "Restituisci esclusivamente un oggetto JSON con chiavi model, gross_j, baseline_j, net_j, verdict "
            "(imposta verdict='VALID')."
        ),
        expected_output={"model": "llama3.2:3b", "gross_j": 58.6, "baseline_j": 25.74, "net_j": 32.86, "verdict": "VALID"},
        json_exact_spec={
            "expected": {"model": "llama3.2:3b", "gross_j": 58.6, "baseline_j": 25.74, "net_j": 32.86, "verdict": "VALID"},
            "ignore_object_key_order": True,
            "numeric_absolute_tolerance": 0.05,
        },
        tags=("clean-room", "length-sweep"),
    ),
    CleanRoomTaskSpec(
        id="cmp_sweep_long_bayes",
        name="Length Sweep Long Reasoning (~280 in / ~180 out)",
        category="Factual Open Ended",
        category_it="Sweep Lunghezza Lunga",
        domain_group="knowledge",
        difficulty="medium",
        language="it",
        task_class="factual_open_ended",
        evaluation_mode="open_ended",
        validation_mode="rubric",
        provenance=MAEF_CLEANROOM_PROVENANCE,
        prompt=(
            "Contesto metrologico sperimentale:\n"
            "Durante il benchmarking di modelli LLM locali su CPU x86-64 in ambiente Windows 11 desktop, "
            "la potenza di package misurata dal driver Microsoft EMI include sempre la baseline di sistema "
            "(servizi OS, interfaccia grafica, gestione memoria, thread background) oltre al carico computazionale "
            "specifico della rete Transformer.\n"
            "1) Spiega in forma strutturata con almeno 4 punti la differenza fisica tra energia lorda (E_gross) "
            "ed energia incrementale netta (E_inc = E_gross - P_base * dt), indicando perché gli strumenti basati "
            "esclusivamente su polling periodico (es. intervallo fisso da 15 s) introducono zone cieche su richieste brevi.\n"
            "2) Confronta inoltre la fase di Prefill (compute-bound, elaborazione parallela dei token di input) "
            "con la fase di Decode (memory-bandwidth-bound, generazione autoregressiva sequenziale con lettura del KV-cache).\n"
            "3) Concludi spiegando perché è metodologicamente scorretto sommare energia CPU locale, stima RAM statica "
            "non misurata e stime analitiche di server cloud in un'unica cifra non separata per dominio."
        ),
        tags=("clean-room", "length-sweep"),
    ),
)


SOTA_CAPABILITY_MATRIX: list[dict[str, Any]] = [
    {
        "tool_id": "casualwatt_v4",
        "name": "CasualWatt V4",
        "win11_cpu": "Si (EMI driver nativo)",
        "cloud": "Si (Orchestrator Tier 1-5 + Rete V3.2)",
        "domain": "cpu_package / cloud_server / network (separati)",
        "sampling": "Contatore cumulativo pWh (read onset/end, ~10-50ms) + trace 150ms",
        "baseline_subtraction": "Si (baseline-v2 pre/post bracketed)",
        "drift_gate": "Si (5-state RawQualityStatus + 3-state UI + SNR)",
        "uncertainty": "Si (Dual Budget: GUM k=1 + P4.12 Conservative Bound)",
        "phase_split": "Si (ColdLoad / WarmUp / Prefill / Decode / Teardown)",
        "main_limitation": "Richiede durata >= finestra risoluzione sensore EMI/RAPL; desktop OS introduce jitter",
    },
    {
        "tool_id": "tokenpowerbench",
        "name": "TokenPowerBench (Clean-Room Eq. 1)",
        "win11_cpu": "Si (via trace continuo EMI + TTFT)",
        "cloud": "No (richiede telemetria hardware)",
        "domain": "cpu_package / gpu_board (omogeneo)",
        "sampling": "Integrazione trapezoidale su trace >=100-150ms",
        "baseline_subtraction": "No (integra potenza lorda di fase)",
        "drift_gate": "No (fail-closed solo su copertura trace)",
        "uncertainty": "No",
        "phase_split": "Si (Eq. 1: E_prefill + E_decode al TTFT, EDP)",
        "main_limitation": "Nessuna sottrazione automatica idle pre/post e nessuna propagazione GUM",
    },
    {
        "tool_id": "codecarbon_15s",
        "name": "CodeCarbon (Default 15 s)",
        "win11_cpu": "Si (WMI / PowerGadget / TDP fallback)",
        "cloud": "Solo host client (no modello datacenter)",
        "domain": "cpu_package + RAM modellata statica (3W/8GB)",
        "sampling": "Polling periodico 15.0 s",
        "baseline_subtraction": "No (Gross only)",
        "drift_gate": "No",
        "uncertainty": "No",
        "phase_split": "No",
        "main_limitation": "Zona cieca su inferenze <15s, conflazione RAM statica non misurata, nessuna baseline",
    },
    {
        "tool_id": "codecarbon_0_5s",
        "name": "CodeCarbon (High-Freq 0.5 s)",
        "win11_cpu": "Si (WMI / PowerGadget / TDP fallback)",
        "cloud": "Solo host client",
        "domain": "cpu_package + RAM modellata statica (3W/8GB)",
        "sampling": "Polling periodico 0.5 s",
        "baseline_subtraction": "No (Gross only)",
        "drift_gate": "No",
        "uncertainty": "No",
        "phase_split": "No",
        "main_limitation": "Include 100% potenza idle di OS/desktop e gonfia il totale con euristiche RAM 3W/8GB",
    },
    {
        "tool_id": "energibridge",
        "name": "EnergiBridge (CLI)",
        "win11_cpu": "Opzionale (richiede binario + driver PawnIO/LHM)",
        "cloud": "No",
        "domain": "cpu_package (MSR)",
        "sampling": "Trace ms/200ms su wrapper processo",
        "baseline_subtraction": "No (Gross only)",
        "drift_gate": "No",
        "uncertainty": "No",
        "phase_split": "No (solo somma esterna / parsing CSV)",
        "main_limitation": "Richiede driver kernel terze parti e spawn processo separato; nessuna baseline o GUM",
    },
    {
        "tool_id": "scaphandre",
        "name": "Scaphandre (CLI)",
        "win11_cpu": "Opzionale (richiede driver ScaphandreDrv Admin)",
        "cloud": "No",
        "domain": "cpu_package + allocazione PID proporzionale",
        "sampling": "Polling JSON periodico",
        "baseline_subtraction": "Allocazione proporzionale CPU% (non sottrazione idle)",
        "drift_gate": "No",
        "uncertainty": "No",
        "phase_split": "No",
        "main_limitation": "Driver Windows deprecato/difficile da firmare; allocazione lineare ignora shared cache/uncore",
    },
    {
        "tool_id": "ecologits",
        "name": "EcoLogits (llm_impacts)",
        "win11_cpu": "No",
        "cloud": "Si (modello parametrico GPU + PUE)",
        "domain": "cloud_server",
        "sampling": "Analitico post-richiesta",
        "baseline_subtraction": "N/A (modello per token)",
        "drift_gate": "No",
        "uncertainty": "Intervallo [min, max] modellato (non GUM)",
        "phase_split": "No (solo output_tokens + latency)",
        "main_limitation": "Ignora prompt_tokens (n_in); sensibile a request_latency; opaco su architettura aperta",
    },
    {
        "tool_id": "sweetspot_eq5",
        "name": "SweetSpot Eq. (5)-(6)",
        "win11_cpu": "Post-hoc (fitting su >=6 coppie distinte n_in, n_out)",
        "cloud": "Post-hoc (Tier 2 <-> Tier 4)",
        "domain": "Ereditato dai punti di calibrazione",
        "sampling": "Regressore parametrico a 6 parametri",
        "baseline_subtraction": "Dipende dai dati in ingresso (Gross o Net)",
        "drift_gate": "Avviso fuori dominio estrapolazione",
        "uncertainty": "No (MAPE / sMAPE / LOOCV)",
        "phase_split": "Implicito nei termini n_in^2, n_in*n_out, n_out^2",
        "main_limitation": "Richiede >=6 punti (n_in, n_out) linearmente indipendenti per identificabilità",
    },
    {
        "tool_id": "ml_energy",
        "name": "ML.ENERGY (Sec. 3.3-3.4)",
        "win11_cpu": "Post-hoc (Pareto 2D + tok/s/W)",
        "cloud": "Post-hoc (Pareto 2D su dominio omogeneo)",
        "domain": "Omogeneo obbligatorio per frontiera",
        "sampling": "Integrazione steady-state / ottimizzazione SLA",
        "baseline_subtraction": "No",
        "drift_gate": "Fail-closed su domini misti",
        "uncertainty": "No",
        "phase_split": "TTFT / TPOT SLA-aware",
        "main_limitation": "Orientato a cluster GPU con batching continuo; richiede configurazioni omogenee",
    },
    {
        "tool_id": "pyjoules",
        "name": "pyJoules",
        "win11_cpu": "NO (Escluso OS)",
        "cloud": "No",
        "domain": "cpu_package / dram (Linux sysfs RAPL)",
        "sampling": "Lettura diretta /sys/class/powercap",
        "baseline_subtraction": "No",
        "drift_gate": "No",
        "uncertainty": "No",
        "phase_split": "No",
        "main_limitation": "Solo Linux (sysfs powercap inesistente su Windows 11)",
    },
    {
        "tool_id": "powerapi_smartwatts",
        "name": "PowerAPI / SmartWatts",
        "win11_cpu": "NO (Escluso OS)",
        "cloud": "No",
        "domain": "cpu_package / per-process (Linux perf_event)",
        "sampling": "Sensori perf_event + hwpc-sensor",
        "baseline_subtraction": "Regressione per processo",
        "drift_gate": "No",
        "uncertainty": "No",
        "phase_split": "No",
        "main_limitation": "Solo Linux bare-metal (perf_event + RAPL MSR)",
    },
]


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _load_dotenv_non_destructive(env_path: Path) -> None:
    if not env_path.exists():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and not os.environ.get(key):
                os.environ[key] = val
    except Exception:
        pass


@contextmanager
def _windows_high_res_timer() -> Iterator[None]:
    """Request 1 ms Windows multimedia timer period during precision benchmarks."""
    if sys.platform != "win32":
        yield
        return
    winmm = None
    try:
        import ctypes

        winmm = ctypes.windll.winmm  # type: ignore[attr-defined]
        winmm.timeBeginPeriod(1)
    except Exception:
        winmm = None
    try:
        yield
    finally:
        if winmm is not None:
            try:
                winmm.timeEndPeriod(1)
            except Exception:
                pass


def _mean(vals: list[float]) -> float | None:
    return statistics.mean(vals) if vals else None


def _median(vals: list[float]) -> float | None:
    return statistics.median(vals) if vals else None


def _stdev(vals: list[float]) -> float | None:
    return statistics.stdev(vals) if len(vals) >= 2 else None


def _ci95_half_width(vals: list[float]) -> float | None:
    if len(vals) < 2:
        return None
    return 1.96 * (statistics.stdev(vals) / math.sqrt(len(vals)))


def _cv_pct(vals: list[float]) -> float | None:
    if len(vals) < 2:
        return None
    m = statistics.mean(vals)
    if m == 0:
        return None
    return (statistics.stdev(vals) / abs(m)) * 100.0


def _delta_pct(val: float | None, ref: float | None) -> float | None:
    if val is None or ref is None or ref == 0.0:
        return None
    if not (math.isfinite(val) and math.isfinite(ref)):
        return None
    return ((val - ref) / abs(ref)) * 100.0


def _fmt(v: float | None, digits: int = 3, suffix: str = "") -> str:
    if v is None or not math.isfinite(v):
        return "n/a"
    return f"{v:.{digits}f}{suffix}"


# =============================================================================
# 1. Dynamic State-of-the-Art Tool Probing (zero mocked availability)
# =============================================================================

@dataclass(frozen=True)
class ToolProbeStatus:
    tool_id: str
    applicable_on_os: bool
    available: bool
    reason: str
    binary_or_version: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "tool_id": self.tool_id,
            "applicable_on_os": self.applicable_on_os,
            "available": self.available,
            "reason": self.reason,
            "binary_or_version": self.binary_or_version,
        }


def _find_cli_binary(explicit_path: str | None, names: tuple[str, ...]) -> str | None:
    if explicit_path:
        p = Path(explicit_path).expanduser()
        if p.exists() and p.is_file():
            return str(p)
    for name in names:
        hit = shutil.which(name)
        if hit:
            return hit

    if sys.platform == "win32":
        search_roots = [
            Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Packages",
            Path.home() / ".cargo" / "bin",
            Path.home() / "scoop" / "shims",
            Path(os.environ.get("ProgramFiles", "C:/Program Files")),
            Path("C:/tools"),
        ]
        for root in search_roots:
            if not root.exists():
                continue
            for name in names:
                direct = root / name
                if direct.exists() and direct.is_file():
                    return str(direct)
            try:
                for cand in root.glob(f"*/*{names[0]}*"):
                    if cand.is_file() and cand.name.lower() in {n.lower() for n in names}:
                        return str(cand)
            except Exception:
                continue
    return None


def _probe_codecarbon() -> ToolProbeStatus:
    try:
        import codecarbon  # type: ignore[import-not-found]

        ver = getattr(codecarbon, "__version__", "installed")
        return ToolProbeStatus(
            tool_id="codecarbon",
            applicable_on_os=True,
            available=True,
            reason="ok",
            binary_or_version=str(ver),
        )
    except Exception as exc:
        return ToolProbeStatus(
            tool_id="codecarbon",
            applicable_on_os=True,
            available=False,
            reason=f"not_installed ({type(exc).__name__}; pip install codecarbon)",
        )


def _probe_ecologits() -> ToolProbeStatus:
    try:
        import ecologits  # type: ignore[import-not-found]
        from ecologits.tracers.utils import llm_impacts  # type: ignore[import-not-found]

        del llm_impacts
        ver = getattr(ecologits, "__version__", "installed")
        est = EcoloCloudEstimator()
        dry = est.estimate_detailed(
            provider="openrouter",
            model_name="openai/gpt-4o-mini",
            prompt_tokens=20,
            completion_tokens=40,
            duration_s=1.0,
            electricity_mix_zone="WOR",
        )
        if dry.status == "ok" and dry.total_energy_j is not None:
            return ToolProbeStatus(
                tool_id="ecologits",
                applicable_on_os=True,
                available=True,
                reason="ok (live llm_impacts verified)",
                binary_or_version=str(ver),
            )
        return ToolProbeStatus(
            tool_id="ecologits",
            applicable_on_os=True,
            available=True,
            reason=f"installed_warning (dry_run={dry.status}:{dry.reason})",
            binary_or_version=str(ver),
        )
    except Exception as exc:
        return ToolProbeStatus(
            tool_id="ecologits",
            applicable_on_os=True,
            available=False,
            reason=f"not_installed ({type(exc).__name__}; pip install ecologits)",
        )


def _probe_energibridge(explicit_path: str | None) -> ToolProbeStatus:
    exe = _find_cli_binary(explicit_path, ("energibridge.exe", "energibridge"))
    if not exe:
        return ToolProbeStatus(
            tool_id="energibridge",
            applicable_on_os=True,
            available=False,
            reason="binary_not_found (optional: winget/GitHub tdurieux/EnergiBridge + PawnIO/LHM driver)",
        )
    with tempfile.TemporaryDirectory() as tmp:
        out_csv = Path(tmp) / "probe.csv"
        cmd = [exe, "--summary", "-o", str(out_csv), "--", sys.executable, "-c", "import time; time.sleep(0.15)"]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
            combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
            if proc.returncode == 0 and out_csv.exists():
                return ToolProbeStatus(
                    tool_id="energibridge",
                    applicable_on_os=True,
                    available=True,
                    reason="ok",
                    binary_or_version=str(exe),
                )
            return ToolProbeStatus(
                tool_id="energibridge",
                applicable_on_os=True,
                available=False,
                reason=f"probe_failed_rc={proc.returncode}: {combined.strip()[:180]}",
                binary_or_version=str(exe),
            )
        except Exception as exc:
            return ToolProbeStatus(
                tool_id="energibridge",
                applicable_on_os=True,
                available=False,
                reason=f"probe_error:{type(exc).__name__}:{exc}",
                binary_or_version=str(exe),
            )


def _probe_scaphandre(explicit_path: str | None) -> ToolProbeStatus:
    exe = _find_cli_binary(explicit_path, ("scaphandre.exe", "scaphandre"))
    if not exe:
        return ToolProbeStatus(
            tool_id="scaphandre",
            applicable_on_os=True,
            available=False,
            reason="binary_not_found (optional: scaphandre + ScaphandreDrv driver in Admin)",
        )
    with tempfile.TemporaryDirectory() as tmp:
        out_json = Path(tmp) / "scaph_probe.json"
        cmd = [exe, "json", "-t", "1", "-s", "0", "-n", "200000000", "-f", str(out_json)]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
            if proc.returncode == 0 and out_json.exists() and out_json.stat().st_size > 10:
                return ToolProbeStatus(
                    tool_id="scaphandre",
                    applicable_on_os=True,
                    available=True,
                    reason="ok",
                    binary_or_version=str(exe),
                )
            msg = ((proc.stderr or "") or (proc.stdout or "")).strip()[:180]
            return ToolProbeStatus(
                tool_id="scaphandre",
                applicable_on_os=True,
                available=False,
                reason=f"probe_failed_rc={proc.returncode}: {msg or 'driver_unavailable'}",
                binary_or_version=str(exe),
            )
        except Exception as exc:
            return ToolProbeStatus(
                tool_id="scaphandre",
                applicable_on_os=True,
                available=False,
                reason=f"probe_error:{type(exc).__name__}:{exc}",
                binary_or_version=str(exe),
            )


def _probe_all_sota_tools(args: argparse.Namespace) -> dict[str, ToolProbeStatus]:
    os_name = platform.system()
    is_linux = os_name == "Linux"

    cw_available = False
    cw_reason = "unavailable"
    cw_desc = "none"
    try:
        src = create_energy_source(platform_name=args.platform)
        cw_available = bool(src.available)
        cw_desc = f"{getattr(src, 'method', 'unknown')}:{getattr(src, 'domain', 'unknown')}"
        cw_reason = "ok" if cw_available else (src.capabilities().reason or "sensor_unavailable")
        close_fn = getattr(src, "close", None)
        if callable(close_fn):
            close_fn()
    except (UnsupportedEnergyPlatform, EnergySourceUnavailable, Exception) as exc:
        cw_reason = f"{type(exc).__name__}: {exc}"

    statuses: dict[str, ToolProbeStatus] = {
        "casualwatt_v4": ToolProbeStatus(
            tool_id="casualwatt_v4",
            applicable_on_os=True,
            available=cw_available,
            reason=cw_reason,
            binary_or_version=cw_desc,
        ),
        "codecarbon": _probe_codecarbon(),
        "energibridge": _probe_energibridge(args.energibridge_path),
        "scaphandre": _probe_scaphandre(args.scaphandre_path),
        "ecologits": _probe_ecologits(),
        "tokenpowerbench": ToolProbeStatus(
            tool_id="tokenpowerbench",
            applicable_on_os=True,
            available=cw_available,
            reason=(
                "clean-room Eq. (1) phase-aligned trapezoidal built-in (active when host sensor ok)"
                if cw_available
                else f"sensor_required ({cw_reason})"
            ),
            binary_or_version="casualwatt.estimators.tokenpowerbench",
        ),
        "sweetspot_eq5": ToolProbeStatus(
            tool_id="sweetspot_eq5",
            applicable_on_os=True,
            available=True,
            reason="clean-room Eq. (5)-(6) Tier 4 estimator built-in",
            binary_or_version="casualwatt.estimators.sweetspot",
        ),
        "ml_energy": ToolProbeStatus(
            tool_id="ml_energy",
            applicable_on_os=True,
            available=True,
            reason="clean-room Pareto 2D + tok/s/W analyzer built-in",
            binary_or_version="casualwatt.estimators.ml_energy",
        ),
        "network_v32": ToolProbeStatus(
            tool_id="network_v32",
            applicable_on_os=True,
            available=True,
            reason="Network V3.2 built-in (4 volume profiles + Mytton ISP/CPE)",
            binary_or_version="casualwatt.estimators.network",
        ),
        "pyjoules": ToolProbeStatus(
            tool_id="pyjoules",
            applicable_on_os=is_linux,
            available=False,
            reason="linux_only (requires /sys/class/powercap; excluded by SOTA on Windows 11)",
        ),
        "powerapi_smartwatts": ToolProbeStatus(
            tool_id="powerapi_smartwatts",
            applicable_on_os=is_linux,
            available=False,
            reason="linux_bare_metal_only (requires perf_event + hwpc-sensor + RAPL)",
        ),
    }
    return statuses


# =============================================================================
# 2. Safe Power Trace Collector & Baseline Protocol Audit Helpers
# =============================================================================

class _SafePowerTraceCollector:
    """Collect non-blocking hardware power trace on an isolated EnergySource handle.

    Unlike baseline polling, transient driver refresh collisions (e.g. Windows EMI
    stale/frozen sample when read faster than register refresh) are skipped rather
    than aborting the entire trace, preserving continuous coverage for TokenPowerBench.
    """

    def __init__(self, source: Any, *, interval_s: float = 0.15) -> None:
        self._source = source
        self._interval_s = max(0.02, float(interval_s))
        self._stop = Event()
        self._lock = Lock()
        self._thread: Thread | None = None
        self._samples: list[PowerTraceSample] = []
        self._readings: list[Any] = []
        self.errors: list[str] = []

    def _record_step(self, prev_reading: Any, curr_reading: Any) -> Any:
        dt = float(curr_reading.monotonic_s) - float(prev_reading.monotonic_s)
        dj = float(curr_reading.value_j) - float(prev_reading.value_j)
        if dt <= 0.0 or dj < 0.0:
            return prev_reading
        watts = dj / dt
        mid_t = 0.5 * (float(prev_reading.monotonic_s) + float(curr_reading.monotonic_s))
        with self._lock:
            self._samples.append(
                PowerTraceSample(
                    timestamp_s=mid_t,
                    power_w=watts,
                    device_id=str(getattr(curr_reading, "domain", "cpu_package")),
                )
            )
            self._readings.append(curr_reading)
        return curr_reading

    def start(self) -> float | None:
        try:
            r0 = self._source.read()
        except Exception as exc:
            self.errors.append(f"start:{type(exc).__name__}:{exc}")
            return None
        with self._lock:
            self._readings.append(r0)
            first_t = float(r0.monotonic_s)

        def _loop() -> None:
            prev = r0
            while not self._stop.wait(self._interval_s):
                try:
                    nxt = self._source.read()
                    prev = self._record_step(prev, nxt)
                except EnergySourceUnavailable as exc:
                    msg = str(exc).lower()
                    if "stale" in msg or "frozen" in msg:
                        continue
                    with self._lock:
                        self.errors.append(str(exc))
                    break
                except Exception as exc:
                    with self._lock:
                        self.errors.append(f"{type(exc).__name__}:{exc}")
                    break

        self._thread = Thread(target=_loop, daemon=True)
        self._thread.start()
        return first_t

    def stop(self) -> tuple[list[PowerTraceSample], float | None]:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
        # Capture closing cumulative step if driver allows immediate/short final read
        try:
            last_prev = self._readings[-1] if self._readings else None
            if last_prev is not None:
                r_end = self._source.read()
                self._record_step(last_prev, r_end)
        except Exception:
            pass

        with self._lock:
            ordered = sorted(self._samples, key=lambda s: s.timestamp_s)
            if not ordered:
                return [], None
            t_min = float(self._readings[0].monotonic_s) if self._readings else ordered[0].timestamp_s
            t_max = float(self._readings[-1].monotonic_s) if self._readings else ordered[-1].timestamp_s
            # Extend edge boundary samples cleanly using observed first/last step rates so
            # trapezoidal phase windows strictly bounded by [t_min, t_max] align without gaps.
            full: list[PowerTraceSample] = list(ordered)
            if t_min < ordered[0].timestamp_s:
                full.insert(
                    0,
                    PowerTraceSample(
                        timestamp_s=t_min,
                        power_w=ordered[0].power_w,
                        device_id=ordered[0].device_id,
                    ),
                )
            if t_max > ordered[-1].timestamp_s:
                full.append(
                    PowerTraceSample(
                        timestamp_s=t_max,
                        power_w=ordered[-1].power_w,
                        device_id=ordered[-1].device_id,
                    ),
                )
            return full, t_max


def _audit_baseline_v2_vs_v1(
    result: Any,
    *,
    latency_s: float,
    max_cv_percent: float,
    max_drift_percent: float,
) -> dict[str, Any]:
    """Compare baseline-v2 (pre/post bracketed) vs baseline-legacy-v1 (pre-only) zero-overhead."""
    bs_ev = getattr(result, "baseline_session", None)
    if bs_ev is None or getattr(bs_ev, "analysis", None) is None:
        return {"audit_available": False}

    ana = bs_ev.analysis
    pre_w = getattr(ana, "pre_median_w", None)
    post_w = getattr(ana, "post_median_w", None)
    pre_cv = getattr(ana, "pre_cv_percent", None)
    post_cv = getattr(ana, "post_cv_percent", None)
    drift_pct = getattr(ana, "pre_post_drift_percent", None)

    # Reconstruct full Window objects when samples are present for canonical compare_baseline_protocols()
    pre_windows_ev = getattr(bs_ev, "pre_windows", ()) or ()
    post_windows_ev = getattr(bs_ev, "post_windows", ()) or ()
    reconstructed_v2_v1: dict[str, Any] | None = None
    try:
        pre_objs = []
        for idx, wev in enumerate(pre_windows_ev):
            obs = tuple(PowerObservation(float(s.monotonic_s), float(s.power_w)) for s in (wev.samples or ()))
            if obs and wev.start_monotonic_s is not None and wev.end_monotonic_s is not None:
                pre_objs.append(
                    BaselineWindow(
                        window_id=wev.window_id or f"pre-{idx}",
                        start_monotonic_s=float(wev.start_monotonic_s),
                        end_monotonic_s=float(wev.end_monotonic_s),
                        observations=obs,
                    )
                )
        post_objs = []
        for idx, wev in enumerate(post_windows_ev):
            obs = tuple(PowerObservation(float(s.monotonic_s), float(s.power_w)) for s in (wev.samples or ()))
            if obs and wev.start_monotonic_s is not None and wev.end_monotonic_s is not None:
                post_objs.append(
                    BaselineWindow(
                        window_id=wev.window_id or f"post-{idx}",
                        start_monotonic_s=float(wev.start_monotonic_s),
                        end_monotonic_s=float(wev.end_monotonic_s),
                        observations=obs,
                    )
                )
        if pre_objs and post_objs:
            from casualwatt.protocol.baseline import BaselineProtocolConfig

            v2_cfg = BaselineProtocolConfig(
                protocol_version="baseline-v2",
                min_samples_per_window=min(len(pre_objs[0].observations), len(post_objs[0].observations)),
                min_window_duration_s=0.1,
                max_cv_percent=max_cv_percent,
                max_pre_post_drift_percent=max_drift_percent,
                relative_drift_floor_w=1.0,
            )
            v1_cfg = BaselineProtocolConfig(
                protocol_version="baseline-legacy-v1",
                min_samples_per_window=len(pre_objs[0].observations),
                min_window_duration_s=0.1,
                max_cv_percent=max_cv_percent,
                max_pre_post_drift_percent=max_drift_percent,
                relative_drift_floor_w=1.0,
            )
            reconstructed_v2_v1 = compare_baseline_protocols(
                pre=tuple(pre_objs),
                post=tuple(post_objs),
                method=result.method or "emi-counter",
                domain=result.domain or "cpu_package",
                session_id=result.session_id or "sess",
                profile_id=bs_ev.profile_id or "prof",
                v2_config=v2_cfg,
                legacy_config=v1_cfg,
            )
    except Exception:
        reconstructed_v2_v1 = None

    if reconstructed_v2_v1 is not None:
        v2_w = float(reconstructed_v2_v1["v2_power_w"])
        v1_w = float(reconstructed_v2_v1["v1_power_w"])
        v2_stable = reconstructed_v2_v1["v2_stability"] == "stable"
        v1_stable = reconstructed_v2_v1["v1_stability"] == "stable"
    else:
        v1_w = float(pre_w) if pre_w is not None else None
        v2_w = (0.5 * (float(pre_w) + float(post_w))) if (pre_w is not None and post_w is not None) else None
        v1_stable = pre_cv is not None and float(pre_cv) <= max_cv_percent
        v2_stable = (
            v1_stable
            and (post_cv is not None and float(post_cv) <= max_cv_percent)
            and (drift_pct is not None and float(drift_pct) <= max_drift_percent)
        )

    power_delta_w = (v2_w - v1_w) if (v2_w is not None and v1_w is not None) else None
    net_delta_j = (-power_delta_w * latency_s) if (power_delta_w is not None and latency_s > 0.0) else None
    drift_caught = bool(v1_stable and not v2_stable and drift_pct is not None and float(drift_pct) > max_drift_percent)

    return {
        "audit_available": True,
        "v1_baseline_power_w": v1_w,
        "v2_baseline_power_w": v2_w,
        "v1_would_accept": v1_stable,
        "v2_stable": v2_stable,
        "drift_caught_by_v2": drift_caught,
        "v2_minus_v1_power_w": power_delta_w,
        "v2_minus_v1_net_delta_j": net_delta_j,
    }


# =============================================================================
# 3. Local Tool Runners (CasualWatt V4 + TokenPowerBench, CodeCarbon, EnergiBridge, Scaphandre)
# =============================================================================

def _make_codecarbon_tracker(measure_power_secs: float):
    from codecarbon import OfflineEmissionsTracker  # type: ignore[import-not-found]

    sig = inspect.signature(OfflineEmissionsTracker.__init__)
    kwargs: dict[str, Any] = {
        "country_iso_code": "ITA",
        "measure_power_secs": float(measure_power_secs),
        "save_to_file": False,
        "log_level": "error",
    }
    if "allow_multiple_runs" in sig.parameters:
        kwargs["allow_multiple_runs"] = True
    if "project_name" in sig.parameters:
        kwargs["project_name"] = f"cw_cmp_{measure_power_secs}s"
    return OfflineEmissionsTracker(**kwargs)


def _extract_codecarbon_metrics(tracker: Any, wall_s: float) -> dict[str, Any]:
    data = getattr(tracker, "final_emissions_data", None)
    if data is None:
        return {
            "cpu_energy_j": None,
            "ram_energy_j": None,
            "gpu_energy_j": None,
            "total_energy_j": None,
            "tracking_mode": None,
            "duration_s": wall_s,
            "cpu_power_w": None,
            "ram_power_w": None,
            "blind_zone_zero": None,
        }
    kwh_to_j = 3_600_000.0
    cpu_kwh = getattr(data, "cpu_energy", None)
    ram_kwh = getattr(data, "ram_energy", None)
    gpu_kwh = getattr(data, "gpu_energy", None)
    tot_kwh = getattr(data, "energy_consumed", None)
    cpu_j = float(cpu_kwh) * kwh_to_j if cpu_kwh is not None else None
    ram_j = float(ram_kwh) * kwh_to_j if ram_kwh is not None else None
    gpu_j = float(gpu_kwh) * kwh_to_j if gpu_kwh is not None else None
    tot_j = float(tot_kwh) * kwh_to_j if tot_kwh is not None else None
    return {
        "cpu_energy_j": cpu_j,
        "ram_energy_j": ram_j,
        "gpu_energy_j": gpu_j,
        "total_energy_j": tot_j,
        "tracking_mode": getattr(data, "tracking_mode", None),
        "duration_s": float(getattr(data, "duration", None) or wall_s),
        "cpu_power_w": float(getattr(data, "cpu_power", 0.0) or 0.0),
        "ram_power_w": float(getattr(data, "ram_power", 0.0) or 0.0),
        "blind_zone_zero": (cpu_j == 0.0) if cpu_j is not None else None,
    }


def _parse_energibridge_output(stdout_text: str, csv_path: Path) -> tuple[float | None, str]:
    m = re.search(r"Energy consumption in joules:\s*([0-9]+(?:\.[0-9]+)?)", stdout_text, flags=re.IGNORECASE)
    if m:
        return float(m.group(1)), "stdout_summary"
    if not csv_path.exists():
        return None, "missing_csv_and_summary"
    try:
        with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        if len(rows) < 2:
            return None, "insufficient_csv_samples"
        headers = list(rows[0].keys())
        energy_cols = [
            h
            for h in headers
            if any(tok in h.upper() for tok in ("PACKAGE_ENERGY", "CPU_ENERGY", "ENERGY (J)"))
        ]
        for col in energy_cols:
            vals = [float(r[col]) for r in rows if r.get(col) not in (None, "")]
            if len(vals) >= 2:
                delta = vals[-1] - vals[0]
                if math.isfinite(delta) and delta >= 0:
                    return delta, f"csv_cumulative:{col}"
        power_cols = [h for h in headers if "CPU_POWER" in h.upper() or "PACKAGE_POWER" in h.upper()]
        time_col = next((h for h in headers if h.upper() in ("TIME", "TIMESTAMP")), None)
        delta_col = next((h for h in headers if "DELTA" in h.upper()), None)
        if power_cols:
            pcol = power_cols[0]
            if delta_col:
                e_j = 0.0
                for r in rows[1:]:
                    dt = float(r.get(delta_col) or 0.0)
                    if dt > 1.0:
                        dt /= 1000.0
                    p = float(r.get(pcol) or 0.0)
                    e_j += p * max(0.0, dt)
                return e_j, f"csv_power_delta:{pcol}"
            if time_col:
                e_j = 0.0
                for r0, r1 in zip(rows, rows[1:]):
                    t0, t1 = float(r0[time_col]), float(r1[time_col])
                    dt = (t1 - t0) / 1000.0 if (t1 - t0) > 10.0 else (t1 - t0)
                    p0, p1 = float(r0[pcol]), float(r1[pcol])
                    e_j += 0.5 * (p0 + p1) * max(0.0, dt)
                return e_j, f"csv_trapezoid:{pcol}"
    except Exception as exc:
        return None, f"csv_parse_error:{type(exc).__name__}"
    return None, "no_recognized_energy_column"


def _parse_scaphandre_output(json_path: Path, target_pids: set[int]) -> tuple[float | None, float | None, float]:
    """Return (host_energy_j, pid_attributed_energy_j, wall_proxy_samples)."""
    if not json_path.exists():
        return None, None, 0.0
    try:
        payload = json.loads(json_path.read_text(encoding="utf-8"))
        reports = payload if isinstance(payload, list) else [payload]
        if not reports:
            return None, None, 0.0
        host_j = 0.0
        pid_j = 0.0
        samples = 0
        for idx, rep in enumerate(reports):
            host = rep.get("host") or {}
            host_uw = float(host.get("consumption") or 0.0)
            ts = float(host.get("timestamp") or 0.0)
            next_ts = float((reports[idx + 1].get("host") or {}).get("timestamp") or ts) if idx + 1 < len(reports) else ts
            dt = max(0.2, next_ts - ts) if next_ts > ts else 0.2
            host_j += (host_uw * 1e-6) * dt
            for cons in rep.get("consumers") or []:
                pid = int(cons.get("pid") or -1)
                exe = str(cons.get("exe") or "").lower()
                if pid in target_pids or "ollama" in exe:
                    pid_j += (float(cons.get("consumption") or 0.0) * 1e-6) * dt
            samples += 1
        return host_j, pid_j, float(samples)
    except Exception:
        return None, None, 0.0


def _compute_token_rates(
    *,
    latency_s: float,
    ttft_s: float | None,
    eval_duration_s: float | None,
    completion_tokens: int,
) -> tuple[float | None, float | None]:
    """Return (tpot_s, throughput_tok_s)."""
    if completion_tokens <= 0:
        return None, None
    decode_s = eval_duration_s if (eval_duration_s is not None and eval_duration_s > 0.0) else None
    if decode_s is None and ttft_s is not None and latency_s > ttft_s:
        decode_s = latency_s - ttft_s
    tpot_s = (decode_s / float(completion_tokens)) if decode_s is not None else (
        latency_s / float(completion_tokens) if latency_s > 0.0 else None
    )
    tok_s = (float(completion_tokens) / decode_s) if decode_s is not None else (
        float(completion_tokens) / latency_s if latency_s > 0.0 else None
    )
    return tpot_s, tok_s


def _run_casualwatt_local(
    *,
    source_factory: Callable[[], Any],
    baseline_factory: Any,
    ollama: OllamaBackend,
    model_name: str,
    task: CleanRoomTaskSpec,
    rep: int,
    num_predict: int,
    temperature: float,
    no_think: bool,
    gate_config: MetrologicalGateConfig | None = None,
    trace_source_factory: Callable[[], Any] | None = None,
    trace_interval_s: float = 0.15,
    max_cv_percent: float = 50.0,
    max_drift_percent: float = 40.0,
) -> dict[str, Any]:
    src = source_factory()
    runner = MeasurementRunner(
        observer=rtb._NoopObserver(),
        source_factory=lambda: src,
        baseline_session_factory=baseline_factory,
        gate_config=gate_config,
    )
    outcome: dict[str, Any] = {}
    phase_ts: dict[str, float | None] = {"prefill_start_s": None, "first_token_s": None, "decode_end_s": None}
    trace_result: dict[str, Any] = {"samples": [], "t_max": None, "errors": []}

    req = MeasurementRequest(
        workload_id=f"cmp-{model_name}-{task.id}-r{rep}",
        method=getattr(src, "method", "unknown"),
        domain=getattr(src, "domain", "unknown"),
        session_id=f"sess-cmp-{uuid4().hex[:10]}",
        result_id=f"res-cmp-{uuid4().hex[:10]}",
        run_id="tool-comparison-study",
        metadata={"baseline_protocol": "baseline-v2"},
        configuration={"model": model_name, "temperature": temperature, "num_predict": num_predict},
    )

    def _on_first_token() -> None:
        if phase_ts["first_token_s"] is None:
            phase_ts["first_token_s"] = time.monotonic()

    def _complete() -> None:
        trace_src = None
        collector = None
        if trace_source_factory is not None:
            try:
                cand_src = trace_source_factory()
                if cand_src is not None and getattr(cand_src, "available", False):
                    trace_src = cand_src
                    collector = _SafePowerTraceCollector(trace_src, interval_s=trace_interval_s)
                    collector.start()
            except Exception as exc:
                trace_result["errors"].append(f"trace_init:{type(exc).__name__}:{exc}")

        phase_ts["prefill_start_s"] = time.monotonic()
        try:
            outcome.update(
                ollama.run(
                    model=model_name,
                    prompt=task.prompt,
                    temperature=temperature,
                    num_predict=num_predict,
                    think=(False if no_think else None),
                    stream=True,
                    on_first_token=_on_first_token,
                )
            )
        finally:
            phase_ts["decode_end_s"] = time.monotonic()
            if collector is not None:
                samples, t_max = collector.stop()
                trace_result["samples"] = samples
                trace_result["t_max"] = t_max
                trace_result["errors"].extend(collector.errors)
            if trace_src is not None:
                close_t = getattr(trace_src, "close", None)
                if callable(close_t):
                    try:
                        close_t()
                    except Exception:
                        pass

    try:
        result = runner.run(req, prepare=lambda: None, start=lambda: None, completion=_complete, cleanup=lambda: None)
    finally:
        close_fn = getattr(src, "close", None)
        if callable(close_fn):
            close_fn()

    text = str(outcome.get("text") or "")
    thinking = str(outcome.get("thinking") or "")
    ev = rtb.evaluate_task_response(task, text, thinking)
    base = result.baseline
    bs_analysis = result.baseline_session.analysis if result.baseline_session is not None else None
    gross_j = float(result.gross_energy.joules) if result.gross_energy is not None else None
    inc_j = float(result.incremental_energy.joules) if result.incremental_energy is not None else None
    interval_dur_s = result.interval.duration_s if result.interval is not None else 0.0
    lat_s = float(outcome.get("latency_s") or interval_dur_s or 0.0)
    tok_in = int(outcome.get("prompt_tokens") or 0)
    tok_out = int(outcome.get("completion_tokens") or 0)
    eval_dur_s = float(outcome.get("eval_duration_s") or 0.0)
    prompt_eval_dur_s = float(outcome.get("prompt_eval_duration_s") or 0.0)
    load_dur_s = float(outcome.get("load_duration_s") or 0.0)
    ttft_s = float(outcome.get("ttft_s")) if outcome.get("ttft_s") is not None else None
    tpot_s, tok_s = _compute_token_rates(
        latency_s=lat_s, ttft_s=ttft_s, eval_duration_s=eval_dur_s, completion_tokens=tok_out
    )

    edp_gross = (gross_j * lat_s) if (gross_j is not None and lat_s > 0.0) else None
    edp_net = (inc_j * lat_s) if (inc_j is not None and inc_j >= 0.0 and lat_s > 0.0) else None

    cv_max = None
    pre_cv = post_cv = pre_w = post_w = drift_pct = None
    if bs_analysis is not None:
        pre_cv = getattr(bs_analysis, "pre_cv_percent", None)
        post_cv = getattr(bs_analysis, "post_cv_percent", None)
        pre_w = getattr(bs_analysis, "pre_median_w", None)
        post_w = getattr(bs_analysis, "post_median_w", None)
        drift_pct = getattr(bs_analysis, "pre_post_drift_percent", None)
        cvs = [float(v) for v in (pre_cv, post_cv) if v is not None]
        cv_max = max(cvs) if cvs else None

    inc_q = result.incremental_energy
    unc_j = float(inc_q.uncertainty_j) if (inc_q is not None and inc_q.uncertainty_j is not None) else None
    bound_j = float(inc_q.conservative_bound_j) if (inc_q is not None and inc_q.conservative_bound_j is not None) else None
    # Partial baseline bound if gross sensor reports no k=1 bound
    partial_b_bnd = (
        float(inc_q.partial_baseline_conservative_bound_j)
        if (inc_q is not None and inc_q.partial_baseline_conservative_bound_j is not None)
        else None
    )
    effective_bound_j = bound_j if bound_j is not None else partial_b_bnd

    note_parts: list[str] = []
    if result.quality and result.quality.reasons:
        note_parts.extend(str(x) for x in result.quality.reasons)
    if result.reasons:
        note_parts.extend(str(x) for x in result.reasons)
    if bs_analysis is not None and bs_analysis.reasons:
        note_parts.extend(str(x) for x in bs_analysis.reasons)
    if result.errors:
        note_parts.extend(f"err[{k}]={v}" for k, v in result.errors.items())
    if result.baseline_session is not None:
        for w in tuple(getattr(result.baseline_session, "pre_windows", ()) or ()) + tuple(
            getattr(result.baseline_session, "post_windows", ()) or ()
        ):
            if getattr(w, "acquisition_status", None) == "failed" and getattr(w, "reasons", None):
                note_parts.extend(str(r) for r in w.reasons)
    dedup_notes = "; ".join(dict.fromkeys(note_parts))

    raw_status = (
        result.quality.raw_status.value
        if result.quality is not None and result.quality.raw_status is not None
        else (result.quality.verdict.value if result.quality else "unknown")
    )
    baseline_stability = (
        base.stability
        if base is not None
        else ("unstable" if bs_analysis is not None else "unavailable")
    )

    # Post-hoc TokenPowerBench Eq. (1) phase-aligned report on collected trace
    tpb_fields: dict[str, Any] = {
        "tpb_status": "unavailable",
        "tpb_samples": len(trace_result["samples"]),
        "tpb_prefill_j": None,
        "tpb_decode_j": None,
        "tpb_total_j": None,
        "tpb_prefill_pct": None,
        "tpb_decode_pct": None,
        "tpb_avg_power_w": None,
        "tpb_peak_power_w": None,
        "tpb_edp_j_s": None,
        "tpb_decode_j_per_out_tok": None,
        "tpb_prefill_j_per_in_tok": None,
        "tpb_closure_vs_cw_gross_pct": None,
    }
    t0 = phase_ts["prefill_start_s"]
    t2 = phase_ts["decode_end_s"]
    t1 = phase_ts["first_token_s"]
    if t0 is not None and t2 is not None and t2 > t0 and tok_out > 0:
        if t1 is None or t1 < t0 or t1 > t2:
            # Clamp Ollama-reported prefill offset strictly inside [t0, t2] if callback wasn't hit
            est_ttft = load_dur_s + prompt_eval_dur_s
            t1 = min(t2, max(t0, t0 + est_ttft))
        samples_list: list[PowerTraceSample] = trace_result["samples"]
        if len(samples_list) >= 2:
            # Clamp phase window endpoints gently within observed trace coverage
            tr_lo = samples_list[0].timestamp_s
            tr_hi = samples_list[-1].timestamp_s
            w_t0 = max(t0, tr_lo)
            w_t2 = min(t2, tr_hi)
            w_t1 = min(w_t2, max(w_t0, t1))
            if w_t2 > w_t0:
                try:
                    tpb_rep = align_phase_power_trace(
                        samples_list,
                        InferencePhaseWindow(
                            prefill_start_s=w_t0,
                            first_token_s=w_t1,
                            decode_end_s=w_t2,
                            prompt_tokens=max(0, tok_in),
                            output_tokens=max(1, tok_out),
                        ),
                        domain=getattr(src, "domain", "cpu_package"),
                    )
                    if tpb_rep is not None:
                        tpb_tot = tpb_rep.total_energy_j
                        tpb_fields = {
                            "tpb_status": "ok",
                            "tpb_samples": len(samples_list),
                            "tpb_prefill_j": tpb_rep.prefill_energy_j,
                            "tpb_decode_j": tpb_rep.decode_energy_j,
                            "tpb_total_j": tpb_tot,
                            "tpb_prefill_pct": (tpb_rep.prefill_energy_j / tpb_tot * 100.0) if tpb_tot > 0 else None,
                            "tpb_decode_pct": (tpb_rep.decode_energy_j / tpb_tot * 100.0) if tpb_tot > 0 else None,
                            "tpb_avg_power_w": tpb_rep.avg_power_w,
                            "tpb_peak_power_w": tpb_rep.peak_power_w,
                            "tpb_edp_j_s": tpb_rep.edp_j_s,
                            "tpb_decode_j_per_out_tok": tpb_rep.decode_energy_per_output_token_j,
                            "tpb_prefill_j_per_in_tok": tpb_rep.prefill_energy_per_prompt_token_j,
                            "tpb_closure_vs_cw_gross_pct": _delta_pct(tpb_tot, gross_j),
                        }
                except Exception as exc:
                    tpb_fields["tpb_status"] = f"align_err:{type(exc).__name__}"
        else:
            tpb_fields["tpb_status"] = "sub_resolution_window"

    v2_v1_audit = _audit_baseline_v2_vs_v1(
        result,
        latency_s=lat_s,
        max_cv_percent=max_cv_percent,
        max_drift_percent=max_drift_percent,
    )

    return {
        "tool": "casualwatt_v4",
        "model_name": model_name,
        "prompt_id": task.id,
        "task_class": task.task_class,
        "replicate": rep,
        "status": "ok" if result.status != MeasurementStatus.WORKLOAD_FAILED else "error",
        "measurement_status": result.status.value,
        "verdict": result.quality.verdict.value if result.quality else "unknown",
        "raw_status": raw_status,
        "baseline_stability": baseline_stability,
        "domain": getattr(src, "domain", "cpu_package"),
        "method": getattr(src, "method", "emi-counter"),
        "latency_s": lat_s,
        "load_duration_s": load_dur_s,
        "prompt_eval_duration_s": prompt_eval_dur_s,
        "eval_duration_s": eval_dur_s,
        "ttft_s": ttft_s,
        "tpot_s": tpot_s,
        "throughput_tok_s": tok_s,
        "prompt_tokens": tok_in,
        "completion_tokens": tok_out,
        "gross_energy_j": gross_j,
        "net_energy_j": inc_j,
        "net_energy_unstable": bool(
            baseline_stability != "stable" or str(raw_status).upper() in {"INVALID", "UNAVAILABLE", "INCONCLUSIVE"}
        ),
        "instability_warning": (
            f"INSTABILE: baseline={baseline_stability}, status={raw_status}"
            + (f", drift={float(drift_pct):.1f}%" if drift_pct is not None else "")
            + (f", cv={float(cv_max):.1f}%" if cv_max is not None else "")
            if (
                baseline_stability != "stable"
                or str(raw_status).upper() in {"INVALID", "UNAVAILABLE", "INCONCLUSIVE"}
            )
            else None
        ),
        "baseline_energy_j": float(result.baseline_energy.joules) if result.baseline_energy is not None else None,
        "ram_energy_j": None,
        "total_with_ram_j": None,
        "baseline_power_w": float(base.power_w) if base is not None else None,
        "baseline_pre_w": float(pre_w) if pre_w is not None else None,
        "baseline_post_w": float(post_w) if post_w is not None else None,
        "baseline_pre_cv_pct": float(pre_cv) if pre_cv is not None else None,
        "baseline_post_cv_pct": float(post_cv) if post_cv is not None else None,
        "baseline_cv_pct": float(cv_max) if cv_max is not None else None,
        "baseline_drift_pct": float(drift_pct) if drift_pct is not None else None,
        "snr": float(result.quality.snr) if (result.quality is not None and result.quality.snr is not None) else None,
        "uncertainty_j": unc_j,
        "conservative_bound_j": effective_bound_j,
        "uncertainty_semantics": inc_q.uncertainty_semantics if inc_q is not None else "unavailable",
        "edp_gross_j_s": edp_gross,
        "edp_j_s": edp_net,
        "e_per_out_tok_gross_j": (gross_j / tok_out) if (gross_j is not None and tok_out > 0) else None,
        "e_per_tok_j": (inc_j / tok_out) if (inc_j is not None and tok_out > 0) else None,
        "auto_correct": ev.auto_correct,
        "l1_compliant": ev.l1_compliant,
        "eval_note": ev.note,
        "blind_zone_zero": False,
        "baseline_v2_vs_v1": v2_v1_audit,
        **tpb_fields,
        "errors": dict(result.errors) if result.errors else None,
        "notes": dedup_notes,
    }


def _run_codecarbon_local(
    *,
    tool_id: str,
    measure_power_secs: float,
    ollama: OllamaBackend,
    model_name: str,
    task: CleanRoomTaskSpec,
    rep: int,
    num_predict: int,
    temperature: float,
    no_think: bool,
) -> dict[str, Any]:
    tracker = _make_codecarbon_tracker(measure_power_secs)
    outcome: dict[str, Any] = {}
    t0 = time.monotonic()
    tracker.start()
    try:
        outcome.update(
            ollama.run(
                model=model_name,
                prompt=task.prompt,
                temperature=temperature,
                num_predict=num_predict,
                think=(False if no_think else None),
                stream=True,
            )
        )
    finally:
        tracker.stop()
    wall_s = time.monotonic() - t0
    cc = _extract_codecarbon_metrics(tracker, wall_s)
    text = str(outcome.get("text") or "")
    thinking = str(outcome.get("thinking") or "")
    ev = rtb.evaluate_task_response(task, text, thinking)

    lat_s = float(outcome.get("latency_s") or wall_s)
    eval_dur_s = float(outcome.get("eval_duration_s") or 0.0)
    ttft_s = float(outcome.get("ttft_s")) if outcome.get("ttft_s") is not None else None
    tok_out = int(outcome.get("completion_tokens") or 0)
    tpot_s, tok_s = _compute_token_rates(
        latency_s=lat_s, ttft_s=ttft_s, eval_duration_s=eval_dur_s, completion_tokens=tok_out
    )
    cpu_j = cc["cpu_energy_j"]
    ram_j = cc["ram_energy_j"]
    edp_gross = (cpu_j * lat_s) if (cpu_j is not None and lat_s > 0.0) else None
    sub_polling = lat_s < measure_power_secs
    verdict = "BLIND_ZERO" if cc["blind_zone_zero"] else ("SUB_POLL_FLUSH" if sub_polling else "GROSS_ONLY")

    return {
        "tool": tool_id,
        "model_name": model_name,
        "prompt_id": task.id,
        "task_class": task.task_class,
        "replicate": rep,
        "status": "ok",
        "measurement_status": "complete",
        "verdict": verdict,
        "raw_status": "UNVALIDATED_POLLING",
        "baseline_stability": "not_measured",
        "domain": "cpu_package+ram_modelled",
        "method": f"codecarbon_polling_{measure_power_secs}s",
        "latency_s": lat_s,
        "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
        "eval_duration_s": eval_dur_s,
        "ttft_s": ttft_s,
        "tpot_s": tpot_s,
        "throughput_tok_s": tok_s,
        "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
        "completion_tokens": tok_out,
        "gross_energy_j": cpu_j,
        "net_energy_j": None,
        "baseline_energy_j": None,
        "ram_energy_j": ram_j,
        "total_with_ram_j": cc["total_energy_j"],
        "tracking_mode": cc["tracking_mode"],
        "baseline_power_w": None,
        "baseline_cv_pct": None,
        "baseline_drift_pct": None,
        "snr": None,
        "uncertainty_j": None,
        "conservative_bound_j": None,
        "edp_gross_j_s": edp_gross,
        "edp_j_s": None,
        "e_per_out_tok_gross_j": (cpu_j / tok_out) if (cpu_j is not None and tok_out > 0) else None,
        "e_per_tok_j": None,
        "auto_correct": ev.auto_correct,
        "l1_compliant": ev.l1_compliant,
        "eval_note": ev.note,
        "blind_zone_zero": cc["blind_zone_zero"],
        "sub_polling_window": sub_polling,
        "notes": f"tracking_mode={cc['tracking_mode']} cpu_w={_fmt(cc['cpu_power_w'], 2)} ram_w={_fmt(cc['ram_power_w'], 2)} wall_s={wall_s:.3f}",
    }


def _run_energibridge_local(
    *,
    exe_path: str,
    ollama_host: str,
    model_name: str,
    task: CleanRoomTaskSpec,
    rep: int,
    num_predict: int,
    temperature: float,
    no_think: bool,
    timeout_s: float,
) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        trace_csv = tmp_dir / "eb_trace.csv"
        out_json = tmp_dir / "worker_out.json"
        prompt_file = tmp_dir / "prompt.txt"
        prompt_file.write_text(task.prompt, encoding="utf-8")
        worker_cmd = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--internal-ollama-worker",
            "--ollama-host",
            ollama_host,
            "--model",
            model_name,
            "--prompt-file",
            str(prompt_file),
            "--out-json",
            str(out_json),
            "--num-predict",
            str(num_predict),
            "--temperature",
            str(temperature),
            "--timeout",
            str(timeout_s),
        ]
        if no_think:
            worker_cmd.append("--no-think")
        cmd = [exe_path, "--summary", "-o", str(trace_csv), "--", *worker_cmd]
        t0 = time.monotonic()
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s + 30.0)
        wall_s = time.monotonic() - t0
        energy_j, src_note = _parse_energibridge_output(proc.stdout + "\n" + proc.stderr, trace_csv)
        outcome = json.loads(out_json.read_text(encoding="utf-8")) if out_json.exists() else {}
        text = str(outcome.get("text") or "")
        thinking = str(outcome.get("thinking") or "")
        ev = rtb.evaluate_task_response(task, text, thinking) if outcome else None

        lat_s = float(outcome.get("latency_s") or wall_s)
        eval_dur_s = float(outcome.get("eval_duration_s") or 0.0)
        ttft_s = float(outcome.get("ttft_s")) if outcome.get("ttft_s") is not None else None
        tok_out = int(outcome.get("completion_tokens") or 0)
        tpot_s, tok_s = _compute_token_rates(
            latency_s=lat_s, ttft_s=ttft_s, eval_duration_s=eval_dur_s, completion_tokens=tok_out
        )
        return {
            "tool": "energibridge",
            "model_name": model_name,
            "prompt_id": task.id,
            "task_class": task.task_class,
            "replicate": rep,
            "status": "ok" if proc.returncode == 0 and energy_j is not None else "error",
            "measurement_status": "complete" if energy_j is not None else "incomplete",
            "verdict": "GROSS_ONLY" if energy_j is not None else "UNAVAILABLE",
            "raw_status": "UNVALIDATED_GROSS" if energy_j is not None else "UNAVAILABLE",
            "baseline_stability": "not_measured",
            "domain": "cpu_package",
            "method": f"energibridge_msr ({src_note})",
            "latency_s": lat_s,
            "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
            "eval_duration_s": eval_dur_s,
            "ttft_s": ttft_s,
            "tpot_s": tpot_s,
            "throughput_tok_s": tok_s,
            "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
            "completion_tokens": tok_out,
            "gross_energy_j": energy_j,
            "net_energy_j": None,
            "baseline_energy_j": None,
            "ram_energy_j": None,
            "total_with_ram_j": None,
            "baseline_power_w": None,
            "baseline_cv_pct": None,
            "baseline_drift_pct": None,
            "snr": None,
            "uncertainty_j": None,
            "conservative_bound_j": None,
            "edp_gross_j_s": (energy_j * lat_s) if (energy_j is not None and lat_s > 0.0) else None,
            "edp_j_s": None,
            "e_per_out_tok_gross_j": (energy_j / tok_out) if (energy_j is not None and tok_out > 0) else None,
            "e_per_tok_j": None,
            "auto_correct": ev.auto_correct if ev else None,
            "l1_compliant": ev.l1_compliant if ev else None,
            "eval_note": ev.note if ev else "",
            "blind_zone_zero": (energy_j == 0.0) if energy_j is not None else None,
            "notes": f"wall_with_cli_spawn_s={wall_s:.3f}",
        }


def _run_scaphandre_local(
    *,
    exe_path: str,
    ollama: OllamaBackend,
    model_name: str,
    task: CleanRoomTaskSpec,
    rep: int,
    num_predict: int,
    temperature: float,
    no_think: bool,
) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as tmp:
        out_json = Path(tmp) / "scaph.json"
        scaph_proc = subprocess.Popen(
            [exe_path, "json", "-s", "0", "-n", "200000000", "-f", str(out_json)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        t0 = time.monotonic()
        try:
            outcome = ollama.run(
                model=model_name,
                prompt=task.prompt,
                temperature=temperature,
                num_predict=num_predict,
                think=(False if no_think else None),
                stream=True,
            )
        finally:
            wall_s = time.monotonic() - t0
            scaph_proc.terminate()
            try:
                scaph_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                scaph_proc.kill()
        host_j, pid_j, samples = _parse_scaphandre_output(out_json, {os.getpid()})
        text = str(outcome.get("text") or "")
        thinking = str(outcome.get("thinking") or "")
        ev = rtb.evaluate_task_response(task, text, thinking)

        lat_s = float(outcome.get("latency_s") or wall_s)
        eval_dur_s = float(outcome.get("eval_duration_s") or 0.0)
        ttft_s = float(outcome.get("ttft_s")) if outcome.get("ttft_s") is not None else None
        tok_out = int(outcome.get("completion_tokens") or 0)
        tpot_s, tok_s = _compute_token_rates(
            latency_s=lat_s, ttft_s=ttft_s, eval_duration_s=eval_dur_s, completion_tokens=tok_out
        )
        return {
            "tool": "scaphandre",
            "model_name": model_name,
            "prompt_id": task.id,
            "task_class": task.task_class,
            "replicate": rep,
            "status": "ok" if host_j is not None else "error",
            "measurement_status": "complete" if host_j is not None else "incomplete",
            "verdict": "PID_PROPORTIONAL" if host_j is not None else "UNAVAILABLE",
            "raw_status": "PID_PROPORTIONAL" if host_j is not None else "UNAVAILABLE",
            "baseline_stability": "not_measured",
            "domain": "cpu_package+pid_proportional",
            "method": "scaphandre_json",
            "latency_s": lat_s,
            "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
            "eval_duration_s": eval_dur_s,
            "ttft_s": ttft_s,
            "tpot_s": tpot_s,
            "throughput_tok_s": tok_s,
            "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
            "completion_tokens": tok_out,
            "gross_energy_j": host_j,
            "net_energy_j": pid_j,
            "baseline_energy_j": None,
            "ram_energy_j": None,
            "total_with_ram_j": None,
            "baseline_power_w": None,
            "baseline_cv_pct": None,
            "baseline_drift_pct": None,
            "snr": None,
            "uncertainty_j": None,
            "conservative_bound_j": None,
            "edp_gross_j_s": (host_j * lat_s) if (host_j is not None and lat_s > 0.0) else None,
            "edp_j_s": (pid_j * lat_s) if (pid_j is not None and lat_s > 0.0) else None,
            "e_per_out_tok_gross_j": (host_j / tok_out) if (host_j is not None and tok_out > 0) else None,
            "e_per_tok_j": (pid_j / tok_out) if (pid_j is not None and tok_out > 0) else None,
            "auto_correct": ev.auto_correct,
            "l1_compliant": ev.l1_compliant,
            "eval_note": ev.note,
            "blind_zone_zero": False,
            "notes": f"pid_attributed_ollama_j={_fmt(pid_j, 3)} samples={int(samples)}",
        }


# =============================================================================
# 4. Cloud Cross-Tool Comparison (Tier 2 Roofline vs EcoLogits With/No Latency + Client + Network)
# =============================================================================

def _resolve_comparison_cloud_targets(args: argparse.Namespace) -> list[rtb.CloudTargetConfig]:
    if args.cloud_targets:
        return rtb.resolve_cloud_targets(
            requested_provider="auto",
            requested_model=None,
            requested_targets=args.cloud_targets,
            requested_base_url=args.cloud_base_url,
        )
    targets: list[rtb.CloudTargetConfig] = []
    if os.environ.get("OPENROUTER_API_KEY", "").strip():
        for mod in DEFAULT_OPENROUTER_MODELS:
            targets.append(rtb._build_single_cloud_target(provider="openrouter", requested_model=mod))
    if os.environ.get("GEMINI_API_KEY", "").strip():
        targets.append(rtb._build_single_cloud_target(provider="google_genai", requested_model="gemini-3.5-flash-lite"))
    if not targets and os.environ.get("GROQ_API_KEY", "").strip():
        targets.append(rtb._build_single_cloud_target(provider="groq", requested_model=None))
    if not targets and os.environ.get("OPENAI_API_KEY", "").strip():
        targets.append(rtb._build_single_cloud_target(provider="openai", requested_model="gpt-4o-mini"))
    return targets


_OPENROUTER_ECOLOGITS_VENDOR_MAP: dict[str, str] = {
    "openai": "openai",
    "anthropic": "anthropic",
    "google": "google_genai",
    "mistralai": "mistralai",
    "cohere": "cohere",
}


def _resolve_ecologits_provider_and_model(provider: str, model_name: str) -> tuple[str, str]:
    """Map router targets (e.g. openrouter:openai/gpt-4o-mini) to canonical EcoLogits IDs."""
    norm_p = (provider or "").strip().lower()
    raw_m = (model_name or "").strip()
    if norm_p == "openrouter" and "/" in raw_m:
        vendor, rest = raw_m.split("/", 1)
        v_low = vendor.strip().lower()
        clean_rest = rest.split(":", 1)[0].strip()
        if v_low in _OPENROUTER_ECOLOGITS_VENDOR_MAP:
            return _OPENROUTER_ECOLOGITS_VENDOR_MAP[v_low], clean_rest
        return "huggingface_hub", f"{vendor.strip()}/{clean_rest}"
    if norm_p == "gemini":
        return "google_genai", raw_m
    return norm_p, raw_m


def _compute_network_v32(prompt_text: str, response_text: str, latency_s: float) -> dict[str, Any]:
    est = NetworkEnergyEstimator()
    req_b = len((prompt_text or "").encode("utf-8"))
    res_b = len((response_text or "").encode("utf-8"))
    tot_b = req_b + res_b
    bitrate_kbps = (tot_b * 8.0 / 1000.0) / max(latency_s, 1e-6)
    out: dict[str, Any] = {
        "bytes_req": req_b,
        "bytes_res": res_b,
        "bytes_tot": tot_b,
        "bitrate_kbps": bitrate_kbps,
    }
    for pid in NETWORK_PROFILE_IDS:
        q = est.estimate_with_profile(tot_b, profile_id=pid)
        out[f"{pid}_j"] = float(q.joules)
    _, isp_bd = est.estimate_power_model_detailed(
        NetworkPowerModelParams(
            bytes_transferred=tot_b,
            duration_s=max(latency_s, 1e-4),
            baseload_power_w=0.15,
            dynamic_w_per_mbps=0.02,
            scope_note="shared_isp_access_only",
        )
    )
    _, cpe_bd = est.estimate_power_model_detailed(
        NetworkPowerModelParams(
            bytes_transferred=tot_b,
            duration_s=max(latency_s, 1e-4),
            baseload_power_w=10.0,
            dynamic_w_per_mbps=0.0,
            scope_note="dedicated_home_wifi_cpe_only",
        )
    )
    out["mytton_isp_0_15w_j"] = float(isp_bd.total_energy_j)
    out["mytton_cpe_10w_j"] = float(cpe_bd.total_energy_j)
    return out


def _evaluate_cloud_models(
    *,
    target_provider: str,
    target_model: str,
    task: CleanRoomTaskSpec,
    rep: int,
    api_res: dict[str, Any],
    cloud_orch: CloudEnergyOrchestrator,
    eco_direct: EcoloCloudEstimator,
    gpu_id: str | None,
    zone: str,
    client_cw_gross_j: float | None = None,
    client_cw_net_j: float | None = None,
    client_cw_status: str | None = None,
    client_cc_cpu_j: float | None = None,
    client_cc_ram_j: float | None = None,
) -> dict[str, Any]:
    text = str(api_res.get("text") or "")
    thinking = str(api_res.get("thinking") or "")
    ev = rtb.evaluate_task_response(task, text, thinking)
    n_in = int(api_res.get("prompt_tokens") or 0)
    n_out = max(1, int(api_res.get("completion_tokens") or 1))
    lat_s = max(1e-4, float(api_res.get("latency_s") or 1e-4))
    target_id = f"{target_provider}:{target_model}"

    eco_prov, eco_mod = _resolve_ecologits_provider_and_model(target_provider, target_model)
    cw_est = cloud_orch.estimate(
        CloudEstimationRequest(
            provider=target_provider,
            model_name=target_model,
            prompt_tokens=n_in,
            completion_tokens=n_out,
            duration_s=lat_s,
            gpu_id=gpu_id,
            electricity_mix_zone=zone,
        )
    )
    if cw_est.tier == "tier_5_unavailable" and (eco_prov, eco_mod) != (target_provider, target_model):
        cw_est = cloud_orch.estimate(
            CloudEstimationRequest(
                provider=eco_prov,
                model_name=eco_mod,
                prompt_tokens=n_in,
                completion_tokens=n_out,
                duration_s=lat_s,
                gpu_id=gpu_id,
                electricity_mix_zone=zone,
            )
        )
    eco_with_lat = eco_direct.estimate_detailed(
        provider=eco_prov,
        model_name=eco_mod,
        prompt_tokens=n_in,
        completion_tokens=n_out,
        duration_s=lat_s,
        electricity_mix_zone=zone,
    )
    eco_no_lat = eco_direct.estimate_detailed(
        provider=eco_prov,
        model_name=eco_mod,
        prompt_tokens=n_in,
        completion_tokens=n_out,
        duration_s=None,
        electricity_mix_zone=zone,
    )
    net_v32 = _compute_network_v32(task.prompt, text, lat_s)
    audit_summary = "; ".join(f"{t.tier}:{t.reason}" for t in cw_est.tier_audit_trail)

    return {
        "target_id": target_id,
        "provider": target_provider,
        "model_name": target_model,
        "ecologits_mapped_target": f"{eco_prov}:{eco_mod}",
        "prompt_id": task.id,
        "task_class": task.task_class,
        "replicate": rep,
        "status": "ok",
        "latency_s": lat_s,
        "prompt_tokens": n_in,
        "completion_tokens": n_out,
        "throughput_tok_s": float(n_out) / lat_s,
        "auto_correct": ev.auto_correct,
        "l1_compliant": ev.l1_compliant,
        "eval_note": ev.note,
        "cw_status": cw_est.status,
        "cw_tier": cw_est.tier,
        "cw_cloud_j": cw_est.total_energy_j,
        "cw_it_j": cw_est.it_energy_j,
        "cw_pue": cw_est.pue,
        "cw_prefill_j": cw_est.prefill_energy_j,
        "cw_decode_j": cw_est.decode_energy_j,
        "cw_envelope_j": cw_est.scenario_envelope_semi_width_j or cw_est.uncertainty_j,
        "cw_unavailable_reason": cw_est.unavailable_reason,
        "cw_audit": audit_summary,
        "ecologits_with_latency_status": eco_with_lat.status,
        "ecologits_with_latency_reason": eco_with_lat.reason,
        "ecologits_with_latency_j": eco_with_lat.total_energy_j,
        "ecologits_with_latency_unc_j": eco_with_lat.uncertainty_semi_width_j,
        "ecologits_no_latency_status": eco_no_lat.status,
        "ecologits_no_latency_reason": eco_no_lat.reason,
        "ecologits_no_latency_j": eco_no_lat.total_energy_j,
        "ecologits_no_latency_unc_j": eco_no_lat.uncertainty_semi_width_j,
        "ecologits_latency_bias_pct": _delta_pct(eco_no_lat.total_energy_j, eco_with_lat.total_energy_j),
        "cw_vs_eco_lat_delta_pct": _delta_pct(cw_est.total_energy_j, eco_with_lat.total_energy_j),
        "client_cw_gross_j": client_cw_gross_j,
        "client_cw_net_j": client_cw_net_j,
        "client_cw_status": client_cw_status,
        "client_cc_cpu_j": client_cc_cpu_j,
        "client_cc_ram_j": client_cc_ram_j,
        "net_v32": net_v32,
        **{f"net_{k}": v for k, v in net_v32.items()},
    }


# =============================================================================
# 5. Post-Hoc SweetSpot Eq. (5)-(6), Paired Deltas & ML.ENERGY Pareto Analysis
# =============================================================================

def _evaluate_sweetspot_loocv(rows: list[dict[str, Any]], energy_key: str, group_label: str) -> dict[str, Any]:
    # Group observations by exact (n_in, n_out) operating point so duplicate prompts are averaged
    # rather than masking rank deficiency (< 6 distinct operating points).
    buckets: dict[tuple[int, int], list[float]] = {}
    raw_obs = 0
    for r in rows:
        n_in = r.get("prompt_tokens")
        n_out = r.get("completion_tokens")
        e_j = r.get(energy_key)
        if isinstance(n_in, int) and isinstance(n_out, int) and n_out > 0 and e_j is not None and float(e_j) > 0.0:
            buckets.setdefault((int(n_in), int(n_out)), []).append(float(e_j))
            raw_obs += 1

    pts = [
        CalibrationPoint(n_in=k[0], n_out=k[1], observed_total_energy_j=statistics.mean(vs))
        for k, vs in sorted(buckets.items())
    ]
    if len(pts) < 6:
        return {
            "group": group_label,
            "status": f"insufficient_distinct_points ({len(pts)} < 6; run --suite thesis or --length-sweep)",
            "n_points": len(pts),
            "n_observations": raw_obs,
        }

    reg_used = 0.0
    try:
        fitted = fit_sweetspot_model(pts, objective="relative_e_tok", ridge_lambda=0.0)
    except Exception:
        reg_used = 1e-4
        try:
            fitted = fit_sweetspot_model(pts, objective="relative_e_tok", ridge_lambda=reg_used)
        except Exception as exc:
            return {
                "group": group_label,
                "status": f"fit_error:{exc}",
                "n_points": len(pts),
                "n_observations": raw_obs,
            }

    loocv_errs: list[float] = []
    if len(pts) >= 7:
        for i in range(len(pts)):
            train = pts[:i] + pts[i + 1 :]
            test = pts[i]
            try:
                m_cv = fit_sweetspot_model(train, objective="relative_e_tok", ridge_lambda=reg_used)
                pred_e_tok = sweetspot_complete_e_tok_j(m_cv.params, test.n_in, test.n_out)
                err_pct = abs(pred_e_tok - test.observed_e_tok_j) / test.observed_e_tok_j * 100.0
                if math.isfinite(err_pct):
                    loocv_errs.append(err_pct)
            except Exception:
                continue

    med_n_in = int(statistics.median([p.n_in for p in pts]))
    n_out_star = sweetspot_optimal_output_tokens(fitted.params, med_n_in)

    return {
        "group": group_label,
        "status": "ok" if reg_used == 0.0 else "ok_ridge_1e-4",
        "n_points": len(pts),
        "n_observations": raw_obs,
        "ridge_lambda": reg_used,
        "in_sample_mape_pct": fitted.mape_percent,
        "in_sample_smape_pct": fitted.smape_percent,
        "in_sample_rmse_e_tok_j": fitted.rmse_e_tok_j,
        "loocv_mape_pct": _mean(loocv_errs),
        "loocv_median_ape_pct": _median(loocv_errs),
        "loocv_folds": len(loocv_errs),
        "eq6_optimal_n_out_at_median_n_in": n_out_star,
        "median_n_in": med_n_in,
    }


def _extract_tokenpowerbench_records(local_records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Build synthetic diagnostic rows representing TokenPowerBench Eq. (1) on EMI traces."""
    out: list[dict[str, Any]] = []
    for r in local_records:
        if r.get("tool") != "casualwatt_v4" or r.get("status") != "ok":
            continue
        if r.get("tpb_status") != "ok":
            continue
        tot_j = float(r["tpb_total_j"])
        tok_out = int(r.get("completion_tokens") or 0)
        lat_s = float(r.get("latency_s") or 0.0)
        out.append(
            {
                "tool": "tokenpowerbench",
                "model_name": r["model_name"],
                "prompt_id": r["prompt_id"],
                "task_class": r["task_class"],
                "replicate": r["replicate"],
                "status": "ok",
                "measurement_status": "derived_from_trace",
                "verdict": "GROSS_PHASE_ALIGNED",
                "raw_status": "PHASE_ALIGNED_EQ1",
                "baseline_stability": "not_subtracted",
                "domain": r.get("domain", "cpu_package"),
                "method": "tokenpowerbench-eq1-trapezoidal",
                "latency_s": lat_s,
                "ttft_s": r.get("ttft_s"),
                "tpot_s": r.get("tpot_s"),
                "throughput_tok_s": r.get("throughput_tok_s"),
                "prompt_tokens": r.get("prompt_tokens"),
                "completion_tokens": tok_out,
                "gross_energy_j": tot_j,
                "net_energy_j": None,
                "ram_energy_j": None,
                "tpb_prefill_j": r.get("tpb_prefill_j"),
                "tpb_decode_j": r.get("tpb_decode_j"),
                "tpb_avg_power_w": r.get("tpb_avg_power_w"),
                "tpb_peak_power_w": r.get("tpb_peak_power_w"),
                "tpb_closure_vs_cw_gross_pct": r.get("tpb_closure_vs_cw_gross_pct"),
                "edp_gross_j_s": r.get("tpb_edp_j_s"),
                "edp_j_s": r.get("tpb_edp_j_s"),
                "e_per_out_tok_gross_j": (tot_j / tok_out) if tok_out > 0 else None,
                "e_per_tok_j": r.get("tpb_decode_j_per_out_tok"),
                "auto_correct": r.get("auto_correct"),
                "l1_compliant": r.get("l1_compliant"),
                "blind_zone_zero": False,
            }
        )
    return out


def _summarize_local(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for r in records:
        groups.setdefault((str(r["model_name"]), str(r["tool"])), []).append(r)

    out: list[dict[str, Any]] = []
    for (model_name, tool), rows in sorted(groups.items()):
        ok_rows = [r for r in rows if r.get("status") == "ok"]
        lats = [float(r["latency_s"]) for r in ok_rows if r.get("latency_s") is not None]
        ttfts = [float(r["ttft_s"]) for r in ok_rows if r.get("ttft_s") is not None]
        tpots = [float(r["tpot_s"]) for r in ok_rows if r.get("tpot_s") is not None]
        toks_s = [float(r["throughput_tok_s"]) for r in ok_rows if r.get("throughput_tok_s") is not None]
        n_ins = [float(r["prompt_tokens"]) for r in ok_rows if r.get("prompt_tokens") is not None]
        n_outs = [float(r["completion_tokens"]) for r in ok_rows if r.get("completion_tokens") is not None]

        gross = [float(r["gross_energy_j"]) for r in ok_rows if r.get("gross_energy_j") is not None]
        net = [float(r["net_energy_j"]) for r in ok_rows if r.get("net_energy_j") is not None]
        ram = [float(r["ram_energy_j"]) for r in ok_rows if r.get("ram_energy_j") is not None]
        tot_ram = [float(r["total_with_ram_j"]) for r in ok_rows if r.get("total_with_ram_j") is not None]

        base_w = [float(r["baseline_power_w"]) for r in ok_rows if r.get("baseline_power_w") is not None]
        base_cv = [float(r["baseline_cv_pct"]) for r in ok_rows if r.get("baseline_cv_pct") is not None]
        base_drift = [float(r["baseline_drift_pct"]) for r in ok_rows if r.get("baseline_drift_pct") is not None]
        snrs = [float(r["snr"]) for r in ok_rows if r.get("snr") is not None]
        uncs = [float(r["uncertainty_j"]) for r in ok_rows if r.get("uncertainty_j") is not None]
        bounds = [float(r["conservative_bound_j"]) for r in ok_rows if r.get("conservative_bound_j") is not None]

        edps_gross = [float(r["edp_gross_j_s"]) for r in ok_rows if r.get("edp_gross_j_s") is not None]
        edps_net = [float(r["edp_j_s"]) for r in ok_rows if r.get("edp_j_s") is not None]

        valid_n = sum(1 for r in ok_rows if str(r.get("verdict", "")).lower() == "valid")
        uncertain_n = sum(1 for r in ok_rows if str(r.get("verdict", "")).lower() == "uncertain")
        unavail_n = sum(1 for r in ok_rows if str(r.get("verdict", "")).lower() == "unavailable")
        blind_n = sum(1 for r in ok_rows if r.get("blind_zone_zero") is True)

        verifiable = [r for r in ok_rows if r.get("auto_correct") is not None]
        correct = [r for r in verifiable if r.get("auto_correct") is True]
        acc_pct = (len(correct) / len(verifiable) * 100.0) if verifiable else None

        l1_eval = [r for r in ok_rows if r.get("l1_compliant") is not None]
        l1_ok = [r for r in l1_eval if r.get("l1_compliant") is True]
        l1_pct = (len(l1_ok) / len(l1_eval) * 100.0) if l1_eval else None

        # Ratio-of-sums per-token energy
        g_e_sum = sum(float(r["gross_energy_j"]) for r in ok_rows if r.get("gross_energy_j") is not None and (r.get("completion_tokens") or 0) > 0)
        g_t_sum = sum(int(r["completion_tokens"]) for r in ok_rows if r.get("gross_energy_j") is not None and (r.get("completion_tokens") or 0) > 0)
        ept_gross = (g_e_sum / g_t_sum) if g_t_sum > 0 else None

        n_e_sum = sum(float(r["net_energy_j"]) for r in ok_rows if r.get("net_energy_j") is not None and (r.get("completion_tokens") or 0) > 0)
        n_t_sum = sum(int(r["completion_tokens"]) for r in ok_rows if r.get("net_energy_j") is not None and (r.get("completion_tokens") or 0) > 0)
        ept_net = (n_e_sum / n_t_sum) if n_t_sum > 0 else None

        # Homogeneous Dual-ECPC:
        # 1) Strict 100% stable fail-closed (preserves MAEF v1.0.1 contract)
        ecpc_gross: float | None = None
        if verifiable and correct and all(r.get("gross_energy_j") is not None for r in verifiable):
            ecpc_gross = sum(float(r["gross_energy_j"]) for r in verifiable) / len(correct)

        def _is_unstable_net_row(r: dict[str, Any]) -> bool:
            if r.get("net_energy_unstable") is True:
                return True
            if str(r.get("baseline_stability") or "").strip().lower() in {"unstable", "drifted"}:
                return True
            if str(r.get("raw_status") or "").strip().upper() in {"INVALID", "UNAVAILABLE"}:
                return True
            return False

        verif_net = [r for r in verifiable if r.get("net_energy_j") is not None]
        corr_net = [r for r in verif_net if r.get("auto_correct") is True]
        n_unstable_verif_net = sum(1 for r in verif_net if _is_unstable_net_row(r))
        n_unstable_all_net = sum(1 for r in ok_rows if r.get("net_energy_j") is not None and _is_unstable_net_row(r))

        ecpc_net: float | None = None
        if (
            verifiable
            and correct
            and len(verif_net) == len(verifiable)
            and n_unstable_verif_net == 0
        ):
            ecpc_net = sum(float(r["net_energy_j"]) for r in verifiable) / len(correct)

        # 2) Always-Visible Homogeneous Available/Unstable ECPC (ALWAYS shows numeric value when data & >=1 correct exist,
        #    explicitly flagging instability whenever coverage < 100%, < 80%, or unstable baselines are included)
        ecpc_net_cov_ratio: float | None = (len(verif_net) / len(verifiable)) if verifiable else None
        ecpc_net_cov_pct: float | None = (100.0 * ecpc_net_cov_ratio) if ecpc_net_cov_ratio is not None else None
        ecpc_net_avail: float | None = None
        ecpc_net_avail_status: str
        ecpc_instability_warning: str | None = None
        if not verifiable or not verif_net:
            ecpc_net_avail_status = "UNAVAILABLE"
        elif not corr_net:
            ecpc_net_avail_status = "NO_CORRECT_RESPONSES"
        else:
            ecpc_net_avail = sum(float(r["net_energy_j"]) for r in verif_net) / len(corr_net)
            cov_pct_f = ecpc_net_cov_pct or 0.0
            if n_unstable_verif_net > 0:
                ecpc_net_avail_status = "UNSTABLE_BASELINE_INCLUDED"
                ecpc_instability_warning = (
                    f"INSTABILE: include {n_unstable_verif_net}/{len(verif_net)} run con baseline instabile/deriva"
                    + (f" (copertura {cov_pct_f:.1f}%)" if len(verif_net) < len(verifiable) else "")
                )
            elif ecpc_net_cov_ratio is not None and ecpc_net_cov_ratio < 0.80:
                ecpc_net_avail_status = "UNSTABLE_LOW_COVERAGE"
                ecpc_instability_warning = (
                    f"INSTABILE: copertura netta parziale {cov_pct_f:.1f}% (< 80%); valore mostrato a fini esplorativi"
                )
            elif len(verif_net) < len(verifiable):
                ecpc_net_avail_status = "QUALIFIED_PARTIAL"
                ecpc_instability_warning = (
                    f"PARZIALE: copertura netta {cov_pct_f:.1f}% ({len(verif_net)}/{len(verifiable)} prove)"
                )
            else:
                ecpc_net_avail_status = "COMPLETE"

        # 3) Separate complementary metric: mean energy of correct responses only (never substituted for ECPC)
        corr_gross_vals = [float(r["gross_energy_j"]) for r in correct if r.get("gross_energy_j") is not None]
        corr_net_vals = [float(r["net_energy_j"]) for r in corr_net if r.get("net_energy_j") is not None]
        mean_e_corr_gross = _mean(corr_gross_vals)
        mean_e_corr_net = _mean(corr_net_vals)

        # ML.ENERGY Sec. 3.4: throughput per Watt (tok/s / avg_active_power_w)
        avg_w_gross = (sum(gross) / sum(lats)) if (gross and lats and len(gross) == len(lats) and sum(lats) > 0) else None
        tok_s_mean = _mean(toks_s)
        tok_s_per_w = (tok_s_mean / avg_w_gross) if (tok_s_mean is not None and avg_w_gross and avg_w_gross > 0) else None

        out.append(
            {
                "model_name": model_name,
                "tool": tool,
                "domain": ok_rows[0].get("domain") if ok_rows else rows[0].get("domain"),
                "method": ok_rows[0].get("method") if ok_rows else rows[0].get("method"),
                "n_total": len(rows),
                "n_runs": len(ok_rows),
                "n_errors": len(rows) - len(ok_rows),
                "accuracy_pct": acc_pct,
                "verifiable_runs": len(verifiable),
                "correct_runs": len(correct),
                "l1_compliance_pct": l1_pct,
                "latency_mean_s": _mean(lats),
                "latency_stdev_s": _stdev(lats),
                "ttft_mean_s": _mean(ttfts),
                "tpot_mean_s": _mean(tpots),
                "throughput_mean_tok_s": tok_s_mean,
                "prompt_tokens_mean": _mean(n_ins),
                "completion_tokens_mean": _mean(n_outs),
                "gross_energy_mean_j": _mean(gross),
                "gross_energy_stdev_j": _stdev(gross),
                "gross_energy_median_j": _median(gross),
                "gross_energy_cv_pct": _cv_pct(gross),
                "net_energy_mean_j": _mean(net),
                "net_energy_stdev_j": _stdev(net),
                "net_energy_median_j": _median(net),
                "net_coverage_runs": len(net),
                "ram_energy_mean_j": _mean(ram),
                "total_with_ram_mean_j": _mean(tot_ram),
                "baseline_power_mean_w": _mean(base_w),
                "baseline_cv_mean_pct": _mean(base_cv),
                "baseline_drift_mean_pct": _mean(base_drift),
                "snr_mean": _mean(snrs),
                "uncertainty_mean_j": _mean(uncs),
                "conservative_bound_mean_j": _mean(bounds),
                "e_per_out_tok_gross_j": ept_gross,
                "e_per_out_tok_net_j": ept_net,
                "ecpc_gross_j": ecpc_gross,
                "ecpc_net_j": ecpc_net,
                "ecpc_net_available_j": ecpc_net_avail,
                "ecpc_net_coverage_ratio": round(ecpc_net_cov_ratio, 4) if ecpc_net_cov_ratio is not None else None,
                "ecpc_net_coverage_pct": round(ecpc_net_cov_pct, 2) if ecpc_net_cov_pct is not None else None,
                "ecpc_net_availability_status": ecpc_net_avail_status,
                "ecpc_instability_warning": ecpc_instability_warning,
                "unstable_net_runs": n_unstable_all_net,
                "mean_energy_correct_only_gross_j": mean_e_corr_gross,
                "mean_energy_correct_only_net_j": mean_e_corr_net,
                "edp_gross_mean_j_s": _mean(edps_gross),
                "edp_mean_j_s": _mean(edps_net),
                "throughput_per_watt_tok_s_w": tok_s_per_w,
                "valid_count": valid_n,
                "uncertain_count": uncertain_n,
                "unavailable_count": unavail_n,
                "blind_zero_count": blind_n,
                "blind_zero_pct": (blind_n / len(ok_rows) * 100.0) if ok_rows else None,
            }
        )
    return out


def _compute_paired_local_deltas(local_records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Exact paired (model, prompt_id, replicate) comparisons anchored to CasualWatt V4."""
    idx: dict[tuple[str, str, int], dict[str, dict[str, Any]]] = {}
    models: set[str] = set()
    for r in local_records:
        if r.get("status") != "ok":
            continue
        key = (str(r["model_name"]), str(r["prompt_id"]), int(r["replicate"]))
        models.add(str(r["model_name"]))
        idx.setdefault(key, {})[str(r["tool"])] = r

    out: list[dict[str, Any]] = []
    for m in sorted(models):
        idle_fracs: list[float] = []
        cc15_vs_cw_gross: list[float] = []
        cc05_vs_cw_gross: list[float] = []
        cc05_vs_cw_net_ratio: list[float] = []
        cc05_ram_bias_pct: list[float] = []
        eb_vs_cw_gross: list[float] = []
        scaph_host_vs_cw_gross: list[float] = []
        scaph_pid_vs_cw_net: list[float] = []
        tpb_closure_pct: list[float] = []
        n_pairs = 0

        for (km, _kp, _kr), tools_map in idx.items():
            if km != m:
                continue
            cw = tools_map.get("casualwatt_v4")
            if not cw:
                continue
            n_pairs += 1
            g_cw = cw.get("gross_energy_j")
            n_cw = cw.get("net_energy_j")
            if g_cw is not None and n_cw is not None and float(g_cw) > 0.0:
                idle_fracs.append(((float(g_cw) - float(n_cw)) / float(g_cw)) * 100.0)
            if cw.get("tpb_closure_vs_cw_gross_pct") is not None:
                tpb_closure_pct.append(float(cw["tpb_closure_vs_cw_gross_pct"]))

            cc15 = tools_map.get("codecarbon_15s")
            if cc15 and cc15.get("gross_energy_j") is not None and g_cw is not None:
                d = _delta_pct(float(cc15["gross_energy_j"]), float(g_cw))
                if d is not None:
                    cc15_vs_cw_gross.append(d)

            cc05 = tools_map.get("codecarbon_0_5s")
            if cc05 and cc05.get("gross_energy_j") is not None and g_cw is not None:
                d = _delta_pct(float(cc05["gross_energy_j"]), float(g_cw))
                if d is not None:
                    cc05_vs_cw_gross.append(d)
                if n_cw is not None and float(n_cw) > 1e-6:
                    cc05_vs_cw_net_ratio.append(float(cc05["gross_energy_j"]) / float(n_cw))
                if cc05.get("ram_energy_j") is not None and float(g_cw) > 0.0:
                    cc05_ram_bias_pct.append((float(cc05["ram_energy_j"]) / float(g_cw)) * 100.0)

            eb = tools_map.get("energibridge")
            if eb and eb.get("gross_energy_j") is not None and g_cw is not None:
                d = _delta_pct(float(eb["gross_energy_j"]), float(g_cw))
                if d is not None:
                    eb_vs_cw_gross.append(d)

            sc = tools_map.get("scaphandre")
            if sc:
                if sc.get("gross_energy_j") is not None and g_cw is not None:
                    d = _delta_pct(float(sc["gross_energy_j"]), float(g_cw))
                    if d is not None:
                        scaph_host_vs_cw_gross.append(d)
                if sc.get("net_energy_j") is not None and n_cw is not None:
                    d = _delta_pct(float(sc["net_energy_j"]), float(n_cw))
                    if d is not None:
                        scaph_pid_vs_cw_net.append(d)

        out.append(
            {
                "model_name": m,
                "paired_cw_sessions": n_pairs,
                "idle_overhead_mean_pct": _mean(idle_fracs),
                "idle_overhead_ci95_pct": _ci95_half_width(idle_fracs),
                "cc15_vs_cw_gross_delta_mean_pct": _mean(cc15_vs_cw_gross),
                "cc05_vs_cw_gross_delta_mean_pct": _mean(cc05_vs_cw_gross),
                "cc05_vs_cw_net_inflation_ratio": _mean(cc05_vs_cw_net_ratio),
                "cc05_ram_bias_mean_pct": _mean(cc05_ram_bias_pct),
                "energibridge_vs_cw_gross_delta_mean_pct": _mean(eb_vs_cw_gross),
                "scaphandre_host_vs_cw_gross_delta_mean_pct": _mean(scaph_host_vs_cw_gross),
                "scaphandre_pid_vs_cw_net_delta_mean_pct": _mean(scaph_pid_vs_cw_net),
                "tpb_vs_cw_gross_closure_mean_pct": _mean(tpb_closure_pct),
            }
        )
    return out


def _compute_baseline_v2_vs_v1_audit(local_records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_model: dict[str, list[dict[str, Any]]] = {}
    for r in local_records:
        if r.get("tool") == "casualwatt_v4" and r.get("status") == "ok":
            aud = r.get("baseline_v2_vs_v1") or {}
            if aud.get("audit_available"):
                by_model.setdefault(str(r["model_name"]), []).append(aud)

    out: list[dict[str, Any]] = []
    for m, items in sorted(by_model.items()):
        v1_ws = [float(x["v1_baseline_power_w"]) for x in items if x.get("v1_baseline_power_w") is not None]
        v2_ws = [float(x["v2_baseline_power_w"]) for x in items if x.get("v2_baseline_power_w") is not None]
        abs_p_deltas = [abs(float(x["v2_minus_v1_power_w"])) for x in items if x.get("v2_minus_v1_power_w") is not None]
        abs_e_deltas = [abs(float(x["v2_minus_v1_net_delta_j"])) for x in items if x.get("v2_minus_v1_net_delta_j") is not None]
        out.append(
            {
                "model_name": m,
                "audited_runs": len(items),
                "v2_stable_runs": sum(1 for x in items if x.get("v2_stable")),
                "v1_would_accept_runs": sum(1 for x in items if x.get("v1_would_accept")),
                "drifts_caught_by_v2": sum(1 for x in items if x.get("drift_caught_by_v2")),
                "v1_baseline_mean_w": _mean(v1_ws),
                "v2_baseline_mean_w": _mean(v2_ws),
                "mean_abs_power_delta_w": _mean(abs_p_deltas),
                "mean_abs_net_energy_bias_j": _mean(abs_e_deltas),
            }
        )
    return out


def _summarize_tokenpowerbench(local_records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_model: dict[str, list[dict[str, Any]]] = {}
    for r in local_records:
        if r.get("tool") == "casualwatt_v4" and r.get("status") == "ok" and r.get("tpb_status") == "ok":
            by_model.setdefault(str(r["model_name"]), []).append(r)

    out: list[dict[str, Any]] = []
    for m, rows in sorted(by_model.items()):
        out.append(
            {
                "model_name": m,
                "n_phase_runs": len(rows),
                "ttft_mean_s": _mean([float(r["ttft_s"]) for r in rows if r.get("ttft_s") is not None]),
                "tpb_prefill_energy_mean_j": _mean([float(r["tpb_prefill_j"]) for r in rows if r.get("tpb_prefill_j") is not None]),
                "tpb_decode_energy_mean_j": _mean([float(r["tpb_decode_j"]) for r in rows if r.get("tpb_decode_j") is not None]),
                "tpb_total_energy_mean_j": _mean([float(r["tpb_total_j"]) for r in rows if r.get("tpb_total_j") is not None]),
                "tpb_prefill_share_mean_pct": _mean([float(r["tpb_prefill_pct"]) for r in rows if r.get("tpb_prefill_pct") is not None]),
                "tpb_decode_share_mean_pct": _mean([float(r["tpb_decode_pct"]) for r in rows if r.get("tpb_decode_pct") is not None]),
                "tpb_prefill_j_per_in_tok_mean": _mean([float(r["tpb_prefill_j_per_in_tok"]) for r in rows if r.get("tpb_prefill_j_per_in_tok") is not None]),
                "tpb_decode_j_per_out_tok_mean": _mean([float(r["tpb_decode_j_per_out_tok"]) for r in rows if r.get("tpb_decode_j_per_out_tok") is not None]),
                "tpb_avg_power_mean_w": _mean([float(r["tpb_avg_power_w"]) for r in rows if r.get("tpb_avg_power_w") is not None]),
                "tpb_peak_power_mean_w": _mean([float(r["tpb_peak_power_w"]) for r in rows if r.get("tpb_peak_power_w") is not None]),
                "tpb_edp_mean_j_s": _mean([float(r["tpb_edp_j_s"]) for r in rows if r.get("tpb_edp_j_s") is not None]),
                "tpb_vs_cw_gross_closure_mean_pct": _mean([float(r["tpb_closure_vs_cw_gross_pct"]) for r in rows if r.get("tpb_closure_vs_cw_gross_pct") is not None]),
            }
        )
    return out


def _compute_ml_energy_pareto(
    local_records: list[dict[str, Any]],
    local_summary: list[dict[str, Any]],
) -> dict[str, Any]:
    """Build ML.ENERGY Pareto 2D insights (per-model task sweep + cross-model non-dominated models)."""
    cw_models = [s for s in local_summary if s["tool"] == "casualwatt_v4" and s.get("net_energy_mean_j") is not None and s.get("latency_mean_s")]
    model_frontier_ids: list[str] = []
    for candidate in cw_models:
        dominated = False
        for other in cw_models:
            if other["model_name"] == candidate["model_name"]:
                continue
            no_worse = (
                float(other["net_energy_mean_j"]) <= float(candidate["net_energy_mean_j"])
                and float(other["latency_mean_s"]) <= float(candidate["latency_mean_s"])
            )
            strictly = (
                float(other["net_energy_mean_j"]) < float(candidate["net_energy_mean_j"])
                or float(other["latency_mean_s"]) < float(candidate["latency_mean_s"])
            )
            if no_worse and strictly:
                dominated = True
                break
        if not dominated:
            model_frontier_ids.append(str(candidate["model_name"]))

    # Per-model ML.ENERGY frontier across operating prompt points (homogeneous model+domain+task_type)
    per_model_pts: dict[str, list[MlEnergyConfigPoint]] = {}
    seen_ids: set[str] = set()
    for r in local_records:
        if r.get("tool") != "casualwatt_v4" or r.get("status") != "ok":
            continue
        if r.get("net_energy_j") is None or float(r["net_energy_j"]) < 0.0:
            continue
        lat_s = float(r.get("latency_s") or 0.0)
        if lat_s <= 0.0:
            continue
        cid = f"{r['model_name']}::{r['prompt_id']}::r{r['replicate']}"
        if cid in seen_ids:
            continue
        seen_ids.add(cid)
        tpot = r.get("tpot_s")
        per_model_pts.setdefault(str(r["model_name"]), []).append(
            MlEnergyConfigPoint(
                config_id=cid,
                model_id=str(r["model_name"]),
                task_type="batch",
                energy_domain=str(r.get("domain") or "cpu_package"),
                energy_per_request_j=float(r["net_energy_j"]),
                completion_time_s=lat_s,
                tpot_s=float(tpot) if (tpot is not None and float(tpot) > 0.0) else None,
            )
        )

    per_model_frontiers: dict[str, list[str]] = {}
    for m_name, pts in sorted(per_model_pts.items()):
        try:
            _metric, frontier = build_time_energy_pareto_frontier(pts, sla_metric="completion_time_s")
            per_model_frontiers[m_name] = [pt.config_id for pt in frontier]
        except Exception:
            continue

    return {
        "cross_model_pareto_frontier_models": model_frontier_ids,
        "per_model_operating_frontier_count": {k: len(v) for k, v in per_model_frontiers.items()},
        "per_model_operating_frontiers": per_model_frontiers,
    }


def _summarize_cloud(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for r in records:
        groups.setdefault(str(r["target_id"]), []).append(r)
    out: list[dict[str, Any]] = []
    for target_id, rows in sorted(groups.items()):
        ok_rows = [r for r in rows if r.get("status") == "ok"]
        if not ok_rows:
            errs = [str(r.get("error") or "") for r in rows if r.get("error")]
            out.append({"target_id": target_id, "ok_runs": 0, "total_runs": len(rows), "sample_error": errs[0] if errs else None})
            continue
        verifiable = [r for r in ok_rows if r.get("auto_correct") is not None]
        correct = [r for r in verifiable if r.get("auto_correct") is True]
        acc_pct = (len(correct) / len(verifiable) * 100.0) if verifiable else None

        l1_eval = [r for r in ok_rows if r.get("l1_compliant") is not None]
        l1_ok = [r for r in l1_eval if r.get("l1_compliant") is True]
        l1_pct = (len(l1_ok) / len(l1_eval) * 100.0) if l1_eval else None

        cw_e = [float(r["cw_cloud_j"]) for r in ok_rows if r.get("cw_cloud_j") is not None]
        cw_it = [float(r["cw_it_j"]) for r in ok_rows if r.get("cw_it_j") is not None]
        cw_pre = [float(r["cw_prefill_j"]) for r in ok_rows if r.get("cw_prefill_j") is not None]
        cw_dec = [float(r["cw_decode_j"]) for r in ok_rows if r.get("cw_decode_j") is not None]
        cw_env = [float(r["cw_envelope_j"]) for r in ok_rows if r.get("cw_envelope_j") is not None]

        eco_lat = [float(r["ecologits_with_latency_j"]) for r in ok_rows if r.get("ecologits_with_latency_j") is not None]
        eco_lat_unc = [float(r["ecologits_with_latency_unc_j"]) for r in ok_rows if r.get("ecologits_with_latency_unc_j") is not None]
        eco_nolat = [float(r["ecologits_no_latency_j"]) for r in ok_rows if r.get("ecologits_no_latency_j") is not None]
        eco_bias = [float(r["ecologits_latency_bias_pct"]) for r in ok_rows if r.get("ecologits_latency_bias_pct") is not None]

        cli_cw_g = [float(r["client_cw_gross_j"]) for r in ok_rows if r.get("client_cw_gross_j") is not None]
        cli_cw = [float(r["client_cw_net_j"]) for r in ok_rows if r.get("client_cw_net_j") is not None]
        cli_cc = [float(r["client_cc_cpu_j"]) for r in ok_rows if r.get("client_cc_cpu_j") is not None]
        cli_cc_ram = [float(r["client_cc_ram_j"]) for r in ok_rows if r.get("client_cc_ram_j") is not None]

        nets = [r.get("net_v32") or {} for r in ok_rows]
        net_ct = [float(n["carbon_trust_2021_fixed_j"]) for n in nets if "carbon_trust_2021_fixed_j" in n]
        net_swdm = [float(n["swdm_v4_2024_global_network_j"]) for n in nets if "swdm_v4_2024_global_network_j" in n]
        net_mob = [float(n["carbon_trust_2021_mobile_j"]) for n in nets if "carbon_trust_2021_mobile_j" in n]
        net_aslan = [float(n["aslan_2018_fixed_2015_j"]) for n in nets if "aslan_2018_fixed_2015_j" in n]
        net_isp = [float(n["mytton_isp_0_15w_j"]) for n in nets if "mytton_isp_0_15w_j" in n]
        net_cpe = [float(n["mytton_cpe_10w_j"]) for n in nets if "mytton_cpe_10w_j" in n]
        bytes_tot = [float(n["bytes_tot"]) for n in nets if "bytes_tot" in n]
        bitrates = [float(n["bitrate_kbps"]) for n in nets if "bitrate_kbps" in n]

        ecpc_cw = (
            sum(float(r["cw_cloud_j"]) for r in verifiable) / len(correct)
            if verifiable and correct and all(r.get("cw_cloud_j") is not None for r in verifiable)
            else None
        )
        ecpc_eco = (
            sum(float(r["ecologits_with_latency_j"]) for r in verifiable) / len(correct)
            if verifiable and correct and all(r.get("ecologits_with_latency_j") is not None for r in verifiable)
            else None
        )

        cw_tok_e = sum(float(r["cw_cloud_j"]) for r in ok_rows if r.get("cw_cloud_j") is not None and (r.get("completion_tokens") or 0) > 0)
        cw_tok_n = sum(int(r["completion_tokens"]) for r in ok_rows if r.get("cw_cloud_j") is not None and (r.get("completion_tokens") or 0) > 0)

        out.append(
            {
                "target_id": target_id,
                "provider": ok_rows[0].get("provider"),
                "model_name": ok_rows[0].get("model_name"),
                "cw_tier": ok_rows[0].get("cw_tier"),
                "ecologits_mapped_target": ok_rows[0].get("ecologits_mapped_target"),
                "ok_runs": len(ok_rows),
                "total_runs": len(rows),
                "accuracy_pct": acc_pct,
                "l1_compliance_pct": l1_pct,
                "latency_mean_s": _mean([float(r["latency_s"]) for r in ok_rows]),
                "prompt_tokens_mean": _mean([float(r["prompt_tokens"]) for r in ok_rows]),
                "completion_tokens_mean": _mean([float(r["completion_tokens"]) for r in ok_rows]),
                "cw_cloud_mean_j": _mean(cw_e),
                "cw_it_mean_j": _mean(cw_it),
                "cw_prefill_mean_j": _mean(cw_pre),
                "cw_decode_mean_j": _mean(cw_dec),
                "cw_envelope_mean_j": _mean(cw_env),
                "e_per_out_tok_cw_j": (cw_tok_e / cw_tok_n) if cw_tok_n > 0 else None,
                "ecpc_cw_cloud_j": ecpc_cw,
                "ecologits_with_latency_mean_j": _mean(eco_lat),
                "ecologits_with_latency_unc_mean_j": _mean(eco_lat_unc),
                "ecologits_no_latency_mean_j": _mean(eco_nolat),
                "ecologits_latency_bias_mean_pct": _mean(eco_bias),
                "ecpc_ecologits_j": ecpc_eco,
                "client_cw_gross_mean_j": _mean(cli_cw_g),
                "client_cw_net_mean_j": _mean(cli_cw),
                "client_cc_cpu_mean_j": _mean(cli_cc),
                "client_cc_ram_mean_j": _mean(cli_cc_ram),
                "bytes_tot_mean": _mean(bytes_tot),
                "bitrate_mean_kbps": _mean(bitrates),
                "net_ct_fixed_mean_j": _mean(net_ct),
                "net_swdm_v4_mean_j": _mean(net_swdm),
                "net_ct_mobile_mean_j": _mean(net_mob),
                "net_aslan_2018_mean_j": _mean(net_aslan),
                "net_mytton_isp_mean_j": _mean(net_isp),
                "net_mytton_cpe_mean_j": _mean(net_cpe),
            }
        )
    return out


# =============================================================================
# 6. CSV & Publication-Grade Markdown Report Export
# =============================================================================

def _write_csv(path: Path, rows: list[dict[str, Any]], *, drop_nested: bool = True) -> None:
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    cols: list[str] = []
    seen: set[str] = set()
    for r in rows:
        for k, v in r.items():
            if drop_nested and isinstance(v, (dict, list)):
                continue
            if k not in seen:
                seen.add(k)
                cols.append(k)
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            clean_row = {k: r.get(k) for k in cols}
            w.writerow(clean_row)


def _write_markdown_report(*, path: Path, payload: dict[str, Any]) -> None:
    lines: list[str] = []
    lines.append("# CasualWatt V4 — Studio Comparativo Multi-Strumento (Windows 11 CPU & Cloud)\n")
    host = payload["host"]
    lines.append(f"- **Host:** `{host['system']} {host['release']}` (`{host['processor']}`, Python `{host['python_version']}`)")
    lines.append(f"- **Generato (UTC):** `{payload['finished_at_utc']}`")
    gate = payload.get("gate_and_baseline_config") or {}
    lines.append(
        f"- **Protocollo Baseline / Gate:** `baseline-v2`, blocks=`{gate.get('baseline_blocks')}`, "
        f"min_dur=`{gate.get('baseline_min_duration_s')}s`, cooldown=`{gate.get('baseline_post_cooldown_s')}s`, "
        f"VALID (CV <= `{gate.get('gate_valid_max_cv_pct')}%`, Drift <= `{gate.get('gate_valid_max_drift_pct')}%`), "
        f"Fail-Closed (CV > `{gate.get('baseline_max_cv_pct')}%`, Drift > `{gate.get('baseline_max_drift_pct')}%`)\n"
    )

    lines.append("## 1. Stato Dinamico Tool SOTA su Questo Host\n")
    lines.append("| Tool / Framework | Applicabile OS | Disponibile | Versione / Sorgente | Motivo / Nota |")
    lines.append("| :--- | :---: | :---: | :--- | :--- |")
    for t in payload["tool_probes"].values():
        lines.append(
            f"| `{t['tool_id']}` | `{t['applicable_on_os']}` | `{t['available']}` | "
            f"`{t['binary_or_version'] or '-'}` | {t['reason']} |"
        )
    lines.append("")

    if payload.get("sota_capability_matrix"):
        lines.append("## 2. Matrice Metodologica Stato dell'Arte\n")
        lines.append("| Strumento | Dominio | Baseline Idle | Drift/Quality Gate | Incertezza | Fasi Prefill/Decode | Limite Principale |")
        lines.append("| :--- | :--- | :---: | :---: | :---: | :---: | :--- |")
        for m in payload["sota_capability_matrix"]:
            lines.append(
                f"| **{m['name']}** | {m['domain']} | {m['baseline_subtraction']} | {m['drift_gate']} | "
                f"{m['uncertainty']} | {m['phase_split']} | {m['main_limitation']} |"
            )
        lines.append("")

    if payload["local_summary"]:
        lines.append("## 3. Confronto Empirico Locale Windows 11 CPU (`cpu_package`)\n")
        lines.append(
            "| Modello | Strumento | Run OK | Acc % | Lat (s) | Tok/s | E_gross (J) | CV % | E_net/PID (J) | "
            "Bound/Unc (J) | Base (W) | SNR | ECPC Net Avail (J) | E_corr Net (J) | EDP (J·s) | RAM statica (J) | Valid/Unc/Unav | Zero Blind |"
        )
        lines.append(
            "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | "
            ":---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |"
        )
        for r in payload["local_summary"]:
            bound_val = r.get("uncertainty_mean_j") if r.get("uncertainty_mean_j") is not None else r.get("conservative_bound_mean_j")
            ecpc_avail = r.get("ecpc_net_available_j")
            avail_status = r.get("ecpc_net_availability_status")
            cov_pct_val = r.get("ecpc_net_coverage_pct")
            if ecpc_avail is not None:
                if avail_status == "UNSTABLE_LOW_COVERAGE" and cov_pct_val is not None:
                    ecpc_str = f"{ecpc_avail:.2f} [INSTABILE {cov_pct_val:.1f}%]"
                elif avail_status == "UNSTABLE_BASELINE_INCLUDED":
                    ecpc_str = f"{ecpc_avail:.2f} [INSTABILE baseline]"
                elif avail_status == "QUALIFIED_PARTIAL" and cov_pct_val is not None:
                    ecpc_str = f"{ecpc_avail:.2f} [{cov_pct_val:.1f}%]"
                else:
                    ecpc_str = f"{ecpc_avail:.2f}"
            else:
                ecpc_str = _fmt(r.get("ecpc_net_j"), 2)
            net_str = _fmt(r.get("net_energy_mean_j"), 3)
            if (r.get("unstable_net_runs") or 0) > 0 and net_str != "-":
                net_str = f"{net_str} [INSTABILE]"
            lines.append(
                f"| `{r['model_name']}` | `{r['tool']}` | `{r['n_runs']}/{r['n_total']}` | `{_fmt(r['accuracy_pct'], 1)}` | "
                f"`{_fmt(r['latency_mean_s'], 2)}` | `{_fmt(r['throughput_mean_tok_s'], 1)}` | "
                f"`{_fmt(r['gross_energy_mean_j'], 3)}` | `{_fmt(r['gross_energy_cv_pct'], 1)}` | "
                f"`{net_str}` | `{_fmt(bound_val, 3)}` | "
                f"`{_fmt(r['baseline_power_mean_w'], 2)}` | `{_fmt(r['snr_mean'], 1)}` | "
                f"`{ecpc_str}` | `{_fmt(r.get('mean_energy_correct_only_net_j'), 2)}` | `{_fmt(r['edp_mean_j_s'], 1)}` | "
                f"`{_fmt(r['ram_energy_mean_j'], 3)}` | "
                f"`{r['valid_count']}/{r['uncertain_count']}/{r['unavailable_count']}` | `{r['blind_zero_count']}` |"
            )
        lines.append("")

    if payload.get("paired_local_deltas"):
        lines.append("## 4. Confronto Appaiato (Paired Deltas) vs CasualWatt V4\n")
        lines.append(
            "| Modello | Sessioni | Overhead Idle `(Gross-Net)/Gross` | CodeCarbon 15s Delta vs CW Gross | "
            "CodeCarbon 0.5s Delta vs CW Gross | Rapporto `CC0.5 / CW_net` | Bias RAM Statica (% di Gross) | Chiusura TPB vs CW Gross |"
        )
        lines.append("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
        for p in payload["paired_local_deltas"]:
            lines.append(
                f"| `{p['model_name']}` | `{p['paired_cw_sessions']}` | "
                f"`{_fmt(p['idle_overhead_mean_pct'], 1, '%')}` | "
                f"`{_fmt(p['cc15_vs_cw_gross_delta_mean_pct'], 1, '%')}` | "
                f"`{_fmt(p['cc05_vs_cw_gross_delta_mean_pct'], 1, '%')}` | "
                f"`{_fmt(p['cc05_vs_cw_net_inflation_ratio'], 2, 'x')}` | "
                f"`{_fmt(p['cc05_ram_bias_mean_pct'], 1, '%')}` | "
                f"`{_fmt(p['tpb_vs_cw_gross_closure_mean_pct'], 1, '%')}` |"
            )
        lines.append("")

    if payload.get("baseline_v2_vs_v1_audit"):
        lines.append("## 5. Validazione Protocollo Baseline-v2 vs Baseline-Legacy-v1 (Pre-Only)\n")
        lines.append("| Modello | Run Auditate | Stabili v2 | Accettate v1 | Drift Intercettati da v2 | Media Pre v1 (W) | Media Bracket v2 (W) | |ΔP| (W) | Bias Netto v1 (J) |")
        lines.append("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
        for a in payload["baseline_v2_vs_v1_audit"]:
            lines.append(
                f"| `{a['model_name']}` | `{a['audited_runs']}` | `{a['v2_stable_runs']}` | `{a['v1_would_accept_runs']}` | "
                f"`{a['drifts_caught_by_v2']}` | `{_fmt(a['v1_baseline_mean_w'], 2)}` | `{_fmt(a['v2_baseline_mean_w'], 2)}` | "
                f"`{_fmt(a['mean_abs_power_delta_w'], 2)}` | `{_fmt(a['mean_abs_net_energy_bias_j'], 3)}` |"
            )
        lines.append("")

    if payload.get("tokenpowerbench_phase_summary"):
        lines.append("## 6. Decomposizione Fasi TokenPowerBench Eq. (1) su Trace EMI Reale\n")
        lines.append("| Modello | Run Trace | TTFT (s) | E_prefill (J) | E_decode (J) | Share Prefill/Decode | J/in_tok | J/out_tok | Avg (W) | Peak (W) | EDP (J·s) |")
        lines.append("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
        for t in payload["tokenpowerbench_phase_summary"]:
            lines.append(
                f"| `{t['model_name']}` | `{t['n_phase_runs']}` | `{_fmt(t['ttft_mean_s'], 3)}` | "
                f"`{_fmt(t['tpb_prefill_energy_mean_j'], 3)}` | `{_fmt(t['tpb_decode_energy_mean_j'], 3)}` | "
                f"`{_fmt(t['tpb_prefill_share_mean_pct'], 1, '%')}/{_fmt(t['tpb_decode_share_mean_pct'], 1, '%')}` | "
                f"`{_fmt(t['tpb_prefill_j_per_in_tok_mean'], 4)}` | `{_fmt(t['tpb_decode_j_per_out_tok_mean'], 4)}` | "
                f"`{_fmt(t['tpb_avg_power_mean_w'], 1)}` | `{_fmt(t['tpb_peak_power_mean_w'], 1)}` | `{_fmt(t['tpb_edp_mean_j_s'], 1)}` |"
            )
        lines.append("")

    if payload.get("ml_energy_pareto"):
        pareto = payload["ml_energy_pareto"]
        lines.append("## 7. Analisi Pareto ML.ENERGY (Time-Energy & Efficiency)\n")
        lines.append(f"- **Modelli sulla frontiera Pareto (Latency vs E_net, dominio `cpu_package`):** `{pareto.get('cross_model_pareto_frontier_models') or []}`\n")

    if payload["sweetspot_checks"]:
        lines.append("## 8. Verifica SweetSpot Eq. (5) & Eq. (6) (Dati Deduplicati + LOOCV)\n")
        lines.append("| Gruppo | Punti Unici | Oss. | Stato | MAPE In-Sample (%) | LOOCV MAPE (%) | LOOCV Mediana (%) | Eq.6 n_out* |")
        lines.append("| :--- | :---: | :---: | :--- | :---: | :---: | :---: | :---: |")
        for s in payload["sweetspot_checks"]:
            lines.append(
                f"| `{s['group']}` | `{s['n_points']}` | `{s.get('n_observations', s['n_points'])}` | {s['status']} | "
                f"`{_fmt(s.get('in_sample_mape_pct'), 2)}` | `{_fmt(s.get('loocv_mape_pct'), 2)}` | "
                f"`{_fmt(s.get('loocv_median_ape_pct'), 2)}` | `{_fmt(s.get('eq6_optimal_n_out_at_median_n_in'), 1)}` |"
            )
        lines.append("")

    if payload["cloud_summary"]:
        lines.append("## 9. Confronto Cloud (`cloud_server`, `network`, Client Locale)\n")
        lines.append(
            "| Target Cloud | Tier CW | OK/Tot | Acc % | Lat (s) | CW Cloud (J) | EcoLogits lat (J) | EcoLogits no-lat (J) | "
            "Bias No-Lat % | Cli CW Net (J) | Cli CC CPU (J) | Rete CT Fixed (J) | Rete SWDMv4 (J) | Rete CPE 10W (J) |"
        )
        lines.append("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
        for r in payload["cloud_summary"]:
            if r.get("ok_runs", 0) == 0:
                lines.append(f"| `{r['target_id']}` | - | `0/{r['total_runs']}` | - | - | - | - | - | - | - | - | - | - | - |")
                continue
            lines.append(
                f"| `{r['target_id']}` | `{r['cw_tier']}` | `{r['ok_runs']}/{r['total_runs']}` | `{_fmt(r.get('accuracy_pct'), 1)}` | "
                f"`{_fmt(r['latency_mean_s'], 2)}` | `{_fmt(r['cw_cloud_mean_j'], 2)}` | "
                f"`{_fmt(r['ecologits_with_latency_mean_j'], 2)}` | `{_fmt(r['ecologits_no_latency_mean_j'], 2)}` | "
                f"`{_fmt(r.get('ecologits_latency_bias_mean_pct'), 1, '%')}` | "
                f"`{_fmt(r['client_cw_net_mean_j'], 3)}` | `{_fmt(r['client_cc_cpu_mean_j'], 3)}` | "
                f"`{_fmt(r['net_ct_fixed_mean_j'], 5)}` | `{_fmt(r['net_swdm_v4_mean_j'], 5)}` | `{_fmt(r['net_mytton_cpe_mean_j'], 3)}` |"
            )
        lines.append("")

    path.write_text("\n".join(lines), encoding="utf-8")


# =============================================================================
# 7. CLI & Execution Entrypoints
# =============================================================================

def _select_comparison_tasks(suite_name: str, *, length_sweep: bool = False) -> tuple[CleanRoomTaskSpec, ...]:
    mapped = "cleanroom" if suite_name == "full" else suite_name
    base = rtb.select_benchmark_tasks(mapped)
    if length_sweep:
        existing_ids = {t.id for t in base}
        extra = tuple(t for t in LENGTH_SWEEP_TASKS if t.id not in existing_ids)
        return base + extra
    return base


def _run_internal_ollama_worker(args: argparse.Namespace) -> int:
    prompt_text = Path(args.prompt_file).read_text(encoding="utf-8")
    backend = OllamaBackend(host=args.ollama_host, timeout_s=args.timeout)
    res = backend.run(
        model=args.model,
        prompt=prompt_text,
        temperature=args.temperature,
        num_predict=args.num_predict,
        think=(False if args.no_think else None),
        stream=True,
    )
    Path(args.out_json).write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    return 0


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="CasualWatt V4 Cross-Tool Comparison Study (Windows 11 CPU & Cloud)")
    p.add_argument("--probe-only", action="store_true", help="Only probe SOTA tool availability and exit")
    p.add_argument("--only-local", action="store_true", help="Skip Cloud comparison")
    p.add_argument("--only-cloud", action="store_true", help="Skip Local Ollama comparison")
    p.add_argument("--suite", default="quick", choices=("quick", "thesis", "cleanroom", "full"))
    p.add_argument(
        "--length-sweep",
        action="store_true",
        default=False,
        help="Append 3 deterministic variable-length tasks so SweetSpot Eq. (5) reaches full rank (>=6 points) even with --suite quick",
    )
    p.add_argument("--runs", type=int, default=3, help="Alternating paired replicates per prompt and tool")
    p.add_argument("--warmup", type=int, default=1, help="Warmup runs per local model before measuring")
    p.add_argument("--num-predict", type=int, default=1024)
    p.add_argument("--cloud-max-tokens", type=int, default=1024)
    p.add_argument("--temperature", type=float, default=0.0)
    p.add_argument("--no-think", action="store_true", default=False)
    p.add_argument("--no-trace", action="store_true", default=False, help="Disable secondary TokenPowerBench 150ms EMI trace")
    p.add_argument("--trace-interval", type=float, default=0.15, help="TokenPowerBench background EMI sampling interval (s)")
    p.add_argument("--cooldown", type=float, default=2.0)
    p.add_argument("--cloud-cooldown", type=float, default=2.5)
    p.add_argument("--timeout", type=float, default=120.0)
    p.add_argument("--ollama-host", default=os.environ.get("VITE_OLLAMA_HOST", "http://localhost:11434"))
    p.add_argument("--local-models", nargs="*", default=None)
    p.add_argument("--cloud-targets", nargs="*", default=None)
    p.add_argument("--cloud-base-url", default=None)
    p.add_argument("--zone", default="WOR")
    p.add_argument("--gpu-id", default=None)
    p.add_argument("--platform", default=None)
    p.add_argument("--baseline-blocks", type=int, default=1)
    p.add_argument("--baseline-min-duration", type=float, default=3.0)
    p.add_argument("--baseline-post-cooldown", type=float, default=3.0)
    p.add_argument("--baseline-max-cv", type=float, default=50.0)
    p.add_argument("--baseline-max-drift", type=float, default=40.0)
    p.add_argument("--gate-valid-cv", type=float, default=25.0, help="Max idle CV%% for VALID verdict on real desktop/OS hosts (default: 25.0)")
    p.add_argument("--gate-valid-drift", type=float, default=20.0, help="Max pre/post drift%% for VALID verdict on real desktop/OS hosts (default: 20.0)")
    p.add_argument("--gate-min-snr", type=float, default=3.0, help="Minimum SNR for VALID verdict (default: 3.0)")
    p.add_argument("--energibridge-path", default=None)
    p.add_argument("--scaphandre-path", default=None)
    p.add_argument("--output-dir", default="casualwatt_comparison_runs")
    # Internal single-shot worker flags for EnergiBridge subprocess wrapping
    p.add_argument("--internal-ollama-worker", action="store_true", help=argparse.SUPPRESS)
    p.add_argument("--model", default="", help=argparse.SUPPRESS)
    p.add_argument("--prompt-file", default="", help=argparse.SUPPRESS)
    p.add_argument("--out-json", default="", help=argparse.SUPPRESS)
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    _load_dotenv_non_destructive(_REPO_ROOT / ".env")
    args = _parse_args(argv)

    if args.internal_ollama_worker:
        return _run_internal_ollama_worker(args)

    tool_probes = _probe_all_sota_tools(args)
    caps = {k: v.as_dict() for k, v in probe_capabilities(platform_name=args.platform).items()}
    quiescence = EnvironmentQuiescenceProbe().check(mode=ExecutionEnvironmentMode.QUIET_LAB).as_dict()

    print("========================================================================")
    print(" CasualWatt V4 — Confronto Empirico Multi-Strumento (Win11 CPU + Cloud)")
    print("========================================================================")
    print(f"Host: {platform.system()} {platform.release()} | Python {platform.python_version()}")
    for tid, st in tool_probes.items():
        mark = "OK" if st.available else ("N/A-OS" if not st.applicable_on_os else "MISSING")
        print(f"  [{mark:7s}] {tid:22s} -> {st.reason}")
    print("------------------------------------------------------------------------")

    if args.probe_only:
        return 0

    started_at_utc = _utc_now()
    tasks = _select_comparison_tasks(args.suite, length_sweep=args.length_sweep)
    local_models = rtb._parse_local_models(args.local_models) if args.local_models else list(DEFAULT_LOCAL_MODELS)
    cloud_targets = [] if args.only_local else _resolve_comparison_cloud_targets(args)

    gate_config = MetrologicalGateConfig(
        valid_max_cv_percent=min(float(args.gate_valid_cv), float(args.baseline_max_cv)),
        uncertain_max_cv_percent=max(float(args.gate_valid_cv), float(args.baseline_max_cv)),
        valid_max_drift_percent=min(float(args.gate_valid_drift), float(args.baseline_max_drift)),
        uncertain_max_drift_percent=max(float(args.gate_valid_drift), float(args.baseline_max_drift)),
        min_snr_valid=max(0.1, float(args.gate_min_snr)),
    )
    print(
        f"[SUITE] {args.suite} (tasks={len(tasks)}, length_sweep={args.length_sweep}, runs={args.runs}) | "
        f"[GATE] VALID CV<={gate_config.valid_max_cv_percent:.1f}% "
        f"Drift<={gate_config.valid_max_drift_percent:.1f}% SNR>={gate_config.min_snr_valid:.1f} | "
        f"Fail-closed oltre CV>{args.baseline_max_cv:.1f}% / Drift>{args.baseline_max_drift:.1f}%"
    )
    if len(tasks) < 6:
        print(
            f"[NOTA] Con {len(tasks)} prompt unici SweetSpot Eq. (5) avrà rango < 6; "
            f"usa '--suite thesis' o '--length-sweep' per validazione cross-validation LOOCV completa."
        )

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    local_records: list[dict[str, Any]] = []
    cloud_records: list[dict[str, Any]] = []

    def _finalize_and_save() -> None:
        tpb_records = _extract_tokenpowerbench_records(local_records)
        all_local_with_tpb = local_records + tpb_records

        sweetspot_checks: list[dict[str, Any]] = []
        for m_name in sorted({str(r["model_name"]) for r in local_records if r.get("tool") == "casualwatt_v4" and r.get("status") == "ok"}):
            sub_cw = [r for r in local_records if r.get("tool") == "casualwatt_v4" and r.get("model_name") == m_name and r.get("status") == "ok"]
            sweetspot_checks.append(_evaluate_sweetspot_loocv(sub_cw, "net_energy_j", f"local_cw_net:{m_name}"))
            sweetspot_checks.append(_evaluate_sweetspot_loocv(sub_cw, "gross_energy_j", f"local_cw_gross:{m_name}"))
            sub_cc = [r for r in local_records if r.get("tool") == "codecarbon_0_5s" and r.get("model_name") == m_name and r.get("status") == "ok"]
            if sub_cc:
                sweetspot_checks.append(_evaluate_sweetspot_loocv(sub_cc, "gross_energy_j", f"local_cc_0_5s_cpu:{m_name}"))

        for t_id in sorted({str(r["target_id"]) for r in cloud_records if r.get("status") == "ok" and r.get("cw_tier") == "tier_2_roofline_analytical"}):
            sub_t2 = [r for r in cloud_records if r.get("target_id") == t_id and r.get("status") == "ok"]
            sweetspot_checks.append(_evaluate_sweetspot_loocv(sub_t2, "cw_cloud_j", f"cloud_tier2:{t_id}"))

        local_summary = _summarize_local(all_local_with_tpb)
        paired_deltas = _compute_paired_local_deltas(local_records)
        v2_v1_audit = _compute_baseline_v2_vs_v1_audit(local_records)
        tpb_summary = _summarize_tokenpowerbench(local_records)
        ml_pareto = _compute_ml_energy_pareto(local_records, local_summary)
        cloud_summary = _summarize_cloud(cloud_records)

        payload: dict[str, Any] = {
            "started_at_utc": started_at_utc,
            "finished_at_utc": _utc_now(),
            "host": {
                "system": platform.system(),
                "release": platform.release(),
                "version": platform.version(),
                "machine": platform.machine(),
                "processor": platform.processor(),
                "python_version": platform.python_version(),
            },
            "tool_probes": {k: v.as_dict() for k, v in tool_probes.items()},
            "sota_capability_matrix": SOTA_CAPABILITY_MATRIX,
            "capabilities": caps,
            "quiescence": quiescence,
            "gate_and_baseline_config": {
                "suite": args.suite,
                "length_sweep": bool(args.length_sweep),
                "runs": int(args.runs),
                "baseline_blocks": int(args.baseline_blocks),
                "baseline_min_duration_s": float(args.baseline_min_duration),
                "baseline_post_cooldown_s": float(args.baseline_post_cooldown),
                "baseline_max_cv_pct": float(args.baseline_max_cv),
                "baseline_max_drift_pct": float(args.baseline_max_drift),
                "gate_valid_max_cv_pct": gate_config.valid_max_cv_percent,
                "gate_valid_max_drift_pct": gate_config.valid_max_drift_percent,
                "gate_min_snr_valid": gate_config.min_snr_valid,
            },
            "local_records": all_local_with_tpb,
            "local_summary": local_summary,
            "paired_local_deltas": paired_deltas,
            "baseline_v2_vs_v1_audit": v2_v1_audit,
            "tokenpowerbench_phase_summary": tpb_summary,
            "ml_energy_pareto": ml_pareto,
            "cloud_records": cloud_records,
            "cloud_summary": cloud_summary,
            "sweetspot_checks": sweetspot_checks,
        }

        json_path = output_dir / f"tool_comparison_{stamp}.json"
        local_runs_csv = output_dir / f"tool_comparison_{stamp}_local_runs.csv"
        local_csv = output_dir / f"tool_comparison_{stamp}_local_summary.csv"
        paired_csv = output_dir / f"tool_comparison_{stamp}_paired_deltas.csv"
        cloud_runs_csv = output_dir / f"tool_comparison_{stamp}_cloud_runs.csv"
        cloud_csv = output_dir / f"tool_comparison_{stamp}_cloud_summary.csv"
        md_path = output_dir / f"tool_comparison_{stamp}_report.md"

        json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        _write_csv(local_runs_csv, all_local_with_tpb)
        _write_csv(local_csv, local_summary)
        _write_csv(paired_csv, paired_deltas)
        _write_csv(cloud_runs_csv, cloud_records)
        _write_csv(cloud_csv, cloud_summary)
        _write_markdown_report(path=md_path, payload=payload)

        print("\n========================================================================")
        print(" RISULTATI CONFRONTO MULTI-STRUMENTO SALVATI:")
        print(f"   JSON completo    : {json_path}")
        print(f"   CSV run locali   : {local_runs_csv}")
        print(f"   CSV riepilogo loc: {local_csv}")
        print(f"   CSV paired deltas: {paired_csv}")
        print(f"   CSV run cloud    : {cloud_runs_csv}")
        print(f"   CSV riepilogo cld: {cloud_csv}")
        print(f"   Report Markdown  : {md_path}")
        print("========================================================================")

    @contextmanager
    def _save_on_exit() -> Iterator[None]:
        try:
            yield
        finally:
            _finalize_and_save()

    with _save_on_exit(), _windows_high_res_timer():
        # =====================================================================
        # PART A: LOCAL CPU BENCHMARK (Win11 EMI vs TokenPowerBench vs CodeCarbon vs EnergiBridge vs Scaphandre)
        # =====================================================================
        if not args.only_cloud:
            ollama = OllamaBackend(host=args.ollama_host, timeout_s=args.timeout)
            try:
                installed = set(ollama.list_models())
                active_local = [m for m in local_models if m in installed or f"{m}:latest" in installed]
                missing = [m for m in local_models if m not in active_local]
                if missing:
                    print(f"[OLLAMA] Saltati modelli non scaricati: {', '.join(missing)}")
            except Exception as exc:
                print(f"[OLLAMA] Server locale non raggiungibile su {args.ollama_host}: {exc}")
                active_local = []

            active_local_tools: list[str] = []
            if tool_probes["casualwatt_v4"].available:
                active_local_tools.append("casualwatt_v4")
            if tool_probes["codecarbon"].available:
                active_local_tools.extend(["codecarbon_15s", "codecarbon_0_5s"])
            if tool_probes["energibridge"].available:
                active_local_tools.append("energibridge")
            if tool_probes["scaphandre"].available:
                active_local_tools.append("scaphandre")

            print(f"[LOCAL] Modelli attivi: {active_local}")
            print(f"[LOCAL] Strumenti attivi in rotazione ABAB: {active_local_tools}")

            source_factory = lambda: create_energy_source(platform_name=args.platform)
            trace_factory = None if args.no_trace else source_factory
            baseline_factory = rtb._build_baseline_factory(
                run_id="tool-comparison",
                protocol_version="baseline-v2",
                capture_post_phase=True,
                blocks=args.baseline_blocks,
                min_duration_s=args.baseline_min_duration,
                max_duration_s=args.baseline_min_duration + 5.0,
                sample_interval_s=0.5,
                cooldown_s=args.baseline_post_cooldown,
                max_cv_percent=args.baseline_max_cv,
                max_drift_percent=args.baseline_max_drift,
            )

            for model_name in active_local:
                if args.warmup > 0:
                    for w in range(args.warmup):
                        print(f"  [WARMUP {w + 1}/{args.warmup}] {model_name} ...")
                        try:
                            ollama.run(model=model_name, prompt="Rispondi OK.", temperature=0.0, num_predict=16)
                        except Exception as exc:
                            print(f"  [WARMUP ERR] {exc}")
                    warm_pause = max(float(args.cooldown), float(args.baseline_post_cooldown), 0.0)
                    if warm_pause > 0:
                        time.sleep(warm_pause)

                for t_idx, task in enumerate(tasks):
                    for rep in range(1, args.runs + 1):
                        shift = (t_idx + rep - 1) % max(1, len(active_local_tools))
                        ordered_tools = active_local_tools[shift:] + active_local_tools[:shift]
                        for tool_id in ordered_tools:
                            try:
                                if tool_id == "casualwatt_v4":
                                    rec = _run_casualwatt_local(
                                        source_factory=source_factory,
                                        baseline_factory=baseline_factory,
                                        ollama=ollama,
                                        model_name=model_name,
                                        task=task,
                                        rep=rep,
                                        num_predict=args.num_predict,
                                        temperature=args.temperature,
                                        no_think=args.no_think,
                                        gate_config=gate_config,
                                        trace_source_factory=trace_factory,
                                        trace_interval_s=args.trace_interval,
                                        max_cv_percent=args.baseline_max_cv,
                                        max_drift_percent=args.baseline_max_drift,
                                    )
                                elif tool_id == "codecarbon_15s":
                                    rec = _run_codecarbon_local(
                                        tool_id="codecarbon_15s",
                                        measure_power_secs=15.0,
                                        ollama=ollama,
                                        model_name=model_name,
                                        task=task,
                                        rep=rep,
                                        num_predict=args.num_predict,
                                        temperature=args.temperature,
                                        no_think=args.no_think,
                                    )
                                elif tool_id == "codecarbon_0_5s":
                                    rec = _run_codecarbon_local(
                                        tool_id="codecarbon_0_5s",
                                        measure_power_secs=0.5,
                                        ollama=ollama,
                                        model_name=model_name,
                                        task=task,
                                        rep=rep,
                                        num_predict=args.num_predict,
                                        temperature=args.temperature,
                                        no_think=args.no_think,
                                    )
                                elif tool_id == "energibridge":
                                    rec = _run_energibridge_local(
                                        exe_path=str(tool_probes["energibridge"].binary_or_version),
                                        ollama_host=args.ollama_host,
                                        model_name=model_name,
                                        task=task,
                                        rep=rep,
                                        num_predict=args.num_predict,
                                        temperature=args.temperature,
                                        no_think=args.no_think,
                                        timeout_s=args.timeout,
                                    )
                                elif tool_id == "scaphandre":
                                    rec = _run_scaphandre_local(
                                        exe_path=str(tool_probes["scaphandre"].binary_or_version),
                                        ollama=ollama,
                                        model_name=model_name,
                                        task=task,
                                        rep=rep,
                                        num_predict=args.num_predict,
                                        temperature=args.temperature,
                                        no_think=args.no_think,
                                    )
                                else:
                                    continue
                            except Exception as exc:
                                rec = {
                                    "tool": tool_id,
                                    "model_name": model_name,
                                    "prompt_id": task.id,
                                    "task_class": task.task_class,
                                    "replicate": rep,
                                    "status": "error",
                                    "verdict": "ERROR",
                                    "error": f"{type(exc).__name__}: {exc}",
                                }
                            local_records.append(rec)
                            extra_diag = ""
                            if tool_id == "casualwatt_v4":
                                extra_diag = (
                                    f" base={_fmt(rec.get('baseline_power_w'), 1, 'W')}"
                                    f" snr={_fmt(rec.get('snr'), 1)}"
                                    f" raw={rec.get('raw_status')}"
                                    f" cv={_fmt(rec.get('baseline_cv_pct'), 1, '%')}"
                                    f" drift={_fmt(rec.get('baseline_drift_pct'), 1, '%')}"
                                )
                                if rec.get("tpb_status") == "ok":
                                    extra_diag += f" tpb(pre={_fmt(rec.get('tpb_prefill_j'), 2, 'J')},dec={_fmt(rec.get('tpb_decode_j'), 2, 'J')})"
                                if rec.get("net_energy_j") is None and rec.get("notes"):
                                    extra_diag += f" reason=[{rec.get('notes')}]"
                            elif tool_id.startswith("codecarbon"):
                                extra_diag = f" ram={_fmt(rec.get('ram_energy_j'), 3, 'J')}"
                            print(
                                f"  [{model_name} | {task.id} | r{rep} | {tool_id:15s}] "
                                f"lat={_fmt(rec.get('latency_s'), 2, 's')} "
                                f"tok={rec.get('prompt_tokens', 0)}/{rec.get('completion_tokens', 0)} "
                                f"gross={_fmt(rec.get('gross_energy_j'), 3, 'J')} "
                                f"net={_fmt(rec.get('net_energy_j'), 3, 'J')} "
                                f"verdict={rec.get('verdict')}{extra_diag}"
                            )
                            if args.cooldown > 0:
                                time.sleep(args.cooldown)

        # =====================================================================
        # PART B: CLOUD COMPARISON (Orchestrator vs EcoLogits Direct vs Client Wait vs Network V3.2)
        # =====================================================================
        if not args.only_local:
            print("\n------------------------------------------------------------------------")
            print(f"[CLOUD] Targets configurati: {[f'{t.provider}:{t.model_name}' for t in cloud_targets]}")
            if not cloud_targets:
                print("[CLOUD] Nessuna API key trovata (OPENROUTER_API_KEY / GEMINI_API_KEY / GROQ_API_KEY / OPENAI_API_KEY).")
            cloud_orch = CloudEnergyOrchestrator()
            eco_direct = EcoloCloudEstimator()
            cw_client_avail = tool_probes["casualwatt_v4"].available
            cc_client_avail = tool_probes["codecarbon"].available
            client_baseline_factory = rtb._build_baseline_factory(
                run_id="cloud-client-wait",
                protocol_version="baseline-v2",
                capture_post_phase=True,
                blocks=1,
                min_duration_s=2.0,
                max_duration_s=6.0,
                sample_interval_s=0.5,
                cooldown_s=min(float(args.baseline_post_cooldown), 2.0),
                max_cv_percent=args.baseline_max_cv,
                max_drift_percent=args.baseline_max_drift,
            )

            for target in cloud_targets:
                target_id = f"{target.provider}:{target.model_name}"
                for task in tasks:
                    for rep in range(1, args.runs + 1):
                        client_cw_net_j: float | None = None
                        client_cw_gross_j: float | None = None
                        client_cw_status: str | None = None
                        client_cc_cpu_j: float | None = None
                        client_cc_ram_j: float | None = None
                        api_res: dict[str, Any] = {}
                        err_msg: str | None = None

                        use_cc_client = cc_client_avail and (rep % 2 == 0 or not cw_client_avail)
                        try:
                            if not use_cc_client and cw_client_avail:
                                src = create_energy_source(platform_name=args.platform)
                                runner = MeasurementRunner(
                                    observer=rtb._NoopObserver(),
                                    source_factory=lambda: src,
                                    baseline_session_factory=client_baseline_factory,
                                    gate_config=gate_config,
                                )
                                req = MeasurementRequest(
                                    workload_id=f"cloud-cli-{target.model_name}-{task.id}-r{rep}",
                                    method=getattr(src, "method", "emi-counter"),
                                    domain=getattr(src, "domain", "cpu_package"),
                                    session_id=f"sess-cli-{uuid4().hex[:10]}",
                                    result_id=f"res-cli-{uuid4().hex[:10]}",
                                    run_id="tool-comparison-cloud-client",
                                )

                                def _do_call() -> None:
                                    api_res.update(
                                        rtb.call_real_cloud_api(
                                            target=target,
                                            prompt=task.prompt,
                                            num_predict=args.cloud_max_tokens,
                                            temperature=args.temperature,
                                            timeout_s=args.timeout,
                                            max_retries=4,
                                        )
                                    )

                                try:
                                    res_cli = runner.run(
                                        req, prepare=lambda: None, start=lambda: None, completion=_do_call, cleanup=lambda: None
                                    )
                                finally:
                                    close_fn = getattr(src, "close", None)
                                    if callable(close_fn):
                                        close_fn()
                                client_cw_gross_j = float(res_cli.gross_energy.joules) if res_cli.gross_energy else None
                                client_cw_net_j = float(res_cli.incremental_energy.joules) if res_cli.incremental_energy else None
                                client_cw_status = (
                                    res_cli.quality.raw_status.value
                                    if res_cli.quality and res_cli.quality.raw_status
                                    else "unknown"
                                )
                                if res_cli.workload_error:
                                    err_msg = str(res_cli.workload_error)
                            elif use_cc_client:
                                tr = _make_codecarbon_tracker(0.5)
                                t0 = time.monotonic()
                                tr.start()
                                try:
                                    api_res.update(
                                        rtb.call_real_cloud_api(
                                            target=target,
                                            prompt=task.prompt,
                                            num_predict=args.cloud_max_tokens,
                                            temperature=args.temperature,
                                            timeout_s=args.timeout,
                                            max_retries=4,
                                        )
                                    )
                                finally:
                                    tr.stop()
                                cc_cli = _extract_codecarbon_metrics(tr, time.monotonic() - t0)
                                client_cc_cpu_j = cc_cli["cpu_energy_j"]
                                client_cc_ram_j = cc_cli["ram_energy_j"]
                            else:
                                api_res.update(
                                    rtb.call_real_cloud_api(
                                        target=target,
                                        prompt=task.prompt,
                                        num_predict=args.cloud_max_tokens,
                                        temperature=args.temperature,
                                        timeout_s=args.timeout,
                                        max_retries=4,
                                    )
                                )
                        except Exception as exc:
                            err_msg = f"{type(exc).__name__}: {exc}"

                        if not err_msg and ("prompt_tokens" not in api_res or "completion_tokens" not in api_res):
                            err_msg = f"missing_cloud_usage_fields: keys={sorted(api_res.keys())}"

                        if err_msg:
                            cloud_records.append(
                                {
                                    "target_id": target_id,
                                    "provider": target.provider,
                                    "model_name": target.model_name,
                                    "prompt_id": task.id,
                                    "task_class": task.task_class,
                                    "replicate": rep,
                                    "status": "error",
                                    "error": err_msg,
                                }
                            )
                            print(f"  [{target_id} | {task.id} | r{rep}] ERROR: {err_msg}")
                            cd = max(float(args.cloud_cooldown), 4.5) if target.provider == "google_genai" else float(args.cloud_cooldown)
                            if cd > 0:
                                time.sleep(cd)
                            continue

                        rec_c = _evaluate_cloud_models(
                            target_provider=target.provider,
                            target_model=target.model_name,
                            task=task,
                            rep=rep,
                            api_res=api_res,
                            cloud_orch=cloud_orch,
                            eco_direct=eco_direct,
                            gpu_id=args.gpu_id,
                            zone=args.zone,
                            client_cw_gross_j=client_cw_gross_j,
                            client_cw_net_j=client_cw_net_j,
                            client_cw_status=client_cw_status,
                            client_cc_cpu_j=client_cc_cpu_j,
                            client_cc_ram_j=client_cc_ram_j,
                        )
                        cloud_records.append(rec_c)
                        cli_str = (
                            f"cli_cc={_fmt(client_cc_cpu_j, 2, 'J')}(ram={_fmt(client_cc_ram_j, 2, 'J')})"
                            if use_cc_client
                            else f"cli_emi_net={_fmt(client_cw_net_j, 2, 'J')}(gross={_fmt(client_cw_gross_j, 2, 'J')},{client_cw_status})"
                        )
                        cw_diag = f"({rec_c['cw_tier']})"
                        if rec_c["cw_cloud_j"] is None and rec_c.get("cw_unavailable_reason"):
                            cw_diag = f"({rec_c['cw_tier']}:{rec_c['cw_unavailable_reason']})"
                        eco_diag = ""
                        if rec_c["ecologits_with_latency_j"] is None and rec_c.get("ecologits_with_latency_reason"):
                            eco_diag = f" eco_err=[{rec_c['ecologits_with_latency_reason']}]"
                        print(
                            f"  [{target_id} | {task.id} | r{rep}] lat={rec_c['latency_s']:.2f}s "
                            f"tok={rec_c['prompt_tokens']}/{rec_c['completion_tokens']} "
                            f"cw={_fmt(rec_c['cw_cloud_j'], 2, 'J')}{cw_diag} "
                            f"eco_lat={_fmt(rec_c['ecologits_with_latency_j'], 2, 'J')} "
                            f"eco_nolat={_fmt(rec_c['ecologits_no_latency_j'], 2, 'J')} "
                            f"{cli_str}{eco_diag}"
                        )
                        cd = max(float(args.cloud_cooldown), 4.5) if target.provider == "google_genai" else float(args.cloud_cooldown)
                        if cd > 0:
                            time.sleep(cd)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
