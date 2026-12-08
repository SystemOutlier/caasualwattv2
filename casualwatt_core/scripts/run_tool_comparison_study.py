"""Cross-Tool Empirical Comparison Study for CasualWatt V4 (Windows 11 CPU & Cloud).

Implements an apples-to-apples, fail-closed comparison across all applicable tools
from the thesis State of the Art on Windows 11 CPU and Cloud inference:

Local Windows 11 CPU (domain = cpu_package):
  1. CasualWatt V4 (Windows EMI cumulative counter + baseline-v2 pre/post, CV/Drift gate)
  2. CodeCarbon Default (OfflineEmissionsTracker, measure_power_secs=15.0)
  3. CodeCarbon High-Frequency (OfflineEmissionsTracker, measure_power_secs=0.5)
  4. EnergiBridge CLI (auto-probed; runs isolated worker if binary + MSR driver ready)
  5. Scaphandre CLI (auto-probed; runs host + PID attribution if ScaphandreDrv ready)
  6. Post-hoc analytical benchmarks on acquired Windows 11 runs:
     - SweetSpot Eq. (5) calibrated fit & out-of-sample cross-validation
     - TokenPowerBench EDP (E_inc * latency_s) & TTFT phase asymmetry proxy

Structural OS Exclusions (probed dynamically, never fabricated):
  - pyJoules & PowerAPI/SmartWatts (Linux /sys/class/powercap & perf_event only)
  - NVIDIA NVML / AMD AMDSMI (GPU domain; probed & strictly separated from cpu_package)

Cloud APIs (domain = cloud_server, domain = network, plus local client host domain):
  1. CasualWatt CloudEnergyOrchestrator (Tier 2 Analytical Roofline PUE=1.2 vs Tier 3 EcoLogits)
  2. EcoLogits Direct (llm_impacts WITH real request_latency vs WITHOUT request_latency)
  3. Local Client Wait Comparison (CasualWatt EMI vs CodeCarbon 0.5s during Cloud HTTP wait)
  4. CasualWatt Network V3.2 (UTF-8 payload & real latency across 5 profiles + Mytton ISP/CPE)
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
import time
from typing import Any, Iterator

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
    NetworkEnergyEstimator,
    NetworkPowerModelParams,
    fit_sweetspot_model,
    sweetspot_complete_e_tok_j,
)
from casualwatt.evaluation.cleanroom_benchmarks import CleanRoomTaskSpec  # noqa: E402
from casualwatt.measurement import MeasurementRequest, MeasurementRunner  # noqa: E402
from casualwatt.protocol import EnvironmentQuiescenceProbe, ExecutionEnvironmentMode  # noqa: E402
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


def _cv_pct(vals: list[float]) -> float | None:
    if len(vals) < 2:
        return None
    m = statistics.mean(vals)
    if m == 0:
        return None
    return (statistics.stdev(vals) / abs(m)) * 100.0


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
        return ToolProbeStatus(
            tool_id="ecologits",
            applicable_on_os=True,
            available=True,
            reason="ok",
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
    exe = explicit_path or shutil.which("energibridge") or shutil.which("energibridge.exe")
    if not exe:
        return ToolProbeStatus(
            tool_id="energibridge",
            applicable_on_os=True,
            available=False,
            reason="binary_not_found_in_PATH (optional: winget/GitHub tdurieux/EnergiBridge + PawnIO/LHM driver)",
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
    exe = explicit_path or shutil.which("scaphandre") or shutil.which("scaphandre.exe")
    if not exe:
        return ToolProbeStatus(
            tool_id="scaphandre",
            applicable_on_os=True,
            available=False,
            reason="binary_not_found_in_PATH (optional: scaphandre + ScaphandreDrv driver in Admin)",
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

    # CasualWatt primary host sensor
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
        "sweetspot_eq5": ToolProbeStatus(
            tool_id="sweetspot_eq5",
            applicable_on_os=True,
            available=True,
            reason="clean-room Tier 4 estimator built-in",
            binary_or_version="casualwatt.estimators.sweetspot",
        ),
        "tokenpowerbench": ToolProbeStatus(
            tool_id="tokenpowerbench",
            applicable_on_os=True,
            available=True,
            reason="clean-room EDP + phase proxy built-in",
            binary_or_version="casualwatt.estimators.tokenpowerbench",
        ),
        "network_v32": ToolProbeStatus(
            tool_id="network_v32",
            applicable_on_os=True,
            available=True,
            reason="Network V3.2 built-in",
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
# 2. Local Tool Runners (CasualWatt V4, CodeCarbon 15s/0.5s, EnergiBridge, Scaphandre)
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


def _run_casualwatt_local(
    *,
    source_factory: Any,
    baseline_factory: Any,
    ollama: OllamaBackend,
    model_name: str,
    task: CleanRoomTaskSpec,
    rep: int,
    num_predict: int,
    temperature: float,
    no_think: bool,
) -> dict[str, Any]:
    src = source_factory()
    runner = MeasurementRunner(
        observer=rtb._NoopObserver(),
        source_factory=lambda: src,
        baseline_session_factory=baseline_factory,
    )
    outcome: dict[str, Any] = {}
    req = MeasurementRequest(
        workload_id=f"cmp-{model_name}-{task.id}-r{rep}",
        method=getattr(src, "method", "unknown"),
        domain=getattr(src, "domain", "unknown"),
        session_id=f"sess-cmp-{uuid4_hex()}",
        result_id=f"res-cmp-{uuid4_hex()}",
        run_id="tool-comparison-study",
        metadata={"baseline_protocol": "baseline-v2"},
        configuration={"model": model_name, "temperature": temperature, "num_predict": num_predict},
    )

    def _complete() -> None:
        outcome.update(
            ollama.run(
                model=model_name,
                prompt=task.prompt,
                temperature=temperature,
                num_predict=num_predict,
                think=(False if no_think else None),
            )
        )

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
    tok_out = int(outcome.get("completion_tokens") or 0)
    edp = (inc_j * lat_s) if (inc_j is not None and inc_j >= 0.0) else None
    cv_max = None
    if bs_analysis is not None:
        cvs = [v for v in (bs_analysis.pre_cv_percent, bs_analysis.post_cv_percent) if v is not None]
        cv_max = max(cvs) if cvs else None
    return {
        "tool": "casualwatt_v4",
        "model_name": model_name,
        "prompt_id": task.id,
        "task_class": task.task_class,
        "replicate": rep,
        "status": "ok" if result.status != MeasurementStatus.WORKLOAD_FAILED else "error",
        "measurement_status": result.status.value,
        "verdict": result.quality.verdict.value if result.quality else "unknown",
        "domain": getattr(src, "domain", "cpu_package"),
        "method": getattr(src, "method", "emi-counter"),
        "latency_s": lat_s,
        "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
        "eval_duration_s": float(outcome.get("eval_duration_s") or 0.0),
        "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
        "completion_tokens": tok_out,
        "gross_energy_j": gross_j,
        "net_energy_j": inc_j,
        "ram_energy_j": None,
        "baseline_power_w": float(base.power_w) if base is not None else None,
        "baseline_cv_pct": float(cv_max) if cv_max is not None else None,
        "baseline_drift_pct": (
            float(bs_analysis.pre_post_drift_percent)
            if bs_analysis is not None and bs_analysis.pre_post_drift_percent is not None
            else None
        ),
        "edp_j_s": edp,
        "e_per_tok_j": (inc_j / tok_out) if (inc_j is not None and tok_out > 0) else None,
        "auto_correct": ev.auto_correct,
        "blind_zone_zero": False,
        "notes": ",".join(result.quality.reasons) if result.quality else "",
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
            )
        )
    finally:
        tracker.stop()
    wall_s = time.monotonic() - t0
    cc = _extract_codecarbon_metrics(tracker, wall_s)
    text = str(outcome.get("text") or "")
    thinking = str(outcome.get("thinking") or "")
    ev = rtb.evaluate_task_response(task, text, thinking)
    return {
        "tool": tool_id,
        "model_name": model_name,
        "prompt_id": task.id,
        "task_class": task.task_class,
        "replicate": rep,
        "status": "ok",
        "verdict": "BLIND_ZERO" if cc["blind_zone_zero"] else "GROSS_ONLY",
        "domain": "cpu_package+ram_modelled",
        "method": f"codecarbon_polling_{measure_power_secs}s",
        "latency_s": float(outcome.get("latency_s") or wall_s),
        "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
        "eval_duration_s": float(outcome.get("eval_duration_s") or 0.0),
        "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
        "completion_tokens": int(outcome.get("completion_tokens") or 0),
        "gross_energy_j": cc["cpu_energy_j"],
        "net_energy_j": None,
        "ram_energy_j": cc["ram_energy_j"],
        "total_with_ram_j": cc["total_energy_j"],
        "tracking_mode": cc["tracking_mode"],
        "baseline_power_w": None,
        "baseline_cv_pct": None,
        "baseline_drift_pct": None,
        "edp_j_s": None,
        "e_per_tok_j": (
            cc["cpu_energy_j"] / int(outcome["completion_tokens"])
            if cc["cpu_energy_j"] is not None and int(outcome.get("completion_tokens") or 0) > 0
            else None
        ),
        "auto_correct": ev.auto_correct,
        "blind_zone_zero": cc["blind_zone_zero"],
        "notes": f"tracking_mode={cc['tracking_mode']} wall_s={wall_s:.3f}",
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
        return {
            "tool": "energibridge",
            "model_name": model_name,
            "prompt_id": task.id,
            "task_class": task.task_class,
            "replicate": rep,
            "status": "ok" if proc.returncode == 0 and energy_j is not None else "error",
            "verdict": "GROSS_ONLY" if energy_j is not None else "UNAVAILABLE",
            "domain": "cpu_package",
            "method": f"energibridge_msr ({src_note})",
            "latency_s": float(outcome.get("latency_s") or wall_s),
            "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
            "eval_duration_s": float(outcome.get("eval_duration_s") or 0.0),
            "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
            "completion_tokens": int(outcome.get("completion_tokens") or 0),
            "gross_energy_j": energy_j,
            "net_energy_j": None,
            "ram_energy_j": None,
            "baseline_power_w": None,
            "baseline_cv_pct": None,
            "baseline_drift_pct": None,
            "edp_j_s": None,
            "e_per_tok_j": (
                energy_j / int(outcome["completion_tokens"])
                if energy_j is not None and int(outcome.get("completion_tokens") or 0) > 0
                else None
            ),
            "auto_correct": ev.auto_correct if ev else None,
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
        return {
            "tool": "scaphandre",
            "model_name": model_name,
            "prompt_id": task.id,
            "task_class": task.task_class,
            "replicate": rep,
            "status": "ok" if host_j is not None else "error",
            "verdict": "PID_PROPORTIONAL" if host_j is not None else "UNAVAILABLE",
            "domain": "cpu_package+pid_proportional",
            "method": "scaphandre_json",
            "latency_s": float(outcome.get("latency_s") or wall_s),
            "prompt_eval_duration_s": float(outcome.get("prompt_eval_duration_s") or 0.0),
            "eval_duration_s": float(outcome.get("eval_duration_s") or 0.0),
            "prompt_tokens": int(outcome.get("prompt_tokens") or 0),
            "completion_tokens": int(outcome.get("completion_tokens") or 0),
            "gross_energy_j": host_j,
            "net_energy_j": pid_j,
            "ram_energy_j": None,
            "baseline_power_w": None,
            "baseline_cv_pct": None,
            "baseline_drift_pct": None,
            "edp_j_s": None,
            "e_per_tok_j": None,
            "auto_correct": ev.auto_correct,
            "blind_zone_zero": False,
            "notes": f"pid_attributed_ollama_j={_fmt(pid_j, 3)} samples={int(samples)}",
        }


def uuid4_hex() -> str:
    from uuid import uuid4

    return uuid4().hex[:10]


# =============================================================================
# 3. Cloud Cross-Tool Comparison (Tier 2 Roofline vs EcoLogits With/No Latency + Client + Network)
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


def _compute_network_v32(prompt_text: str, response_text: str, latency_s: float) -> dict[str, Any]:
    est = NetworkEnergyEstimator()
    req_b = len((prompt_text or "").encode("utf-8"))
    res_b = len((response_text or "").encode("utf-8"))
    tot_b = req_b + res_b
    bitrate_kbps = (tot_b * 8.0 / 1000.0) / max(latency_s, 1e-6)
    bitrate_mbps = bitrate_kbps / 1000.0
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


# =============================================================================
# 4. Post-Hoc SweetSpot Eq. (5) & TokenPowerBench Verification
# =============================================================================

def _evaluate_sweetspot_loocv(rows: list[dict[str, Any]], energy_key: str, group_label: str) -> dict[str, Any]:
    pts: list[CalibrationPoint] = []
    for r in rows:
        n_in = r.get("prompt_tokens")
        n_out = r.get("completion_tokens")
        e_j = r.get(energy_key)
        if isinstance(n_in, int) and isinstance(n_out, int) and n_out > 0 and e_j is not None and float(e_j) > 0.0:
            pts.append(CalibrationPoint(n_in=int(n_in), n_out=int(n_out), observed_total_energy_j=float(e_j)))
    if len(pts) < 6:
        return {"group": group_label, "status": "insufficient_points", "n_points": len(pts)}
    try:
        fitted = fit_sweetspot_model(pts, objective="relative_e_tok", ridge_lambda=1e-4)
    except Exception as exc:
        return {"group": group_label, "status": f"fit_error:{exc}", "n_points": len(pts)}

    loocv_errs: list[float] = []
    if len(pts) >= 7:
        for i in range(len(pts)):
            train = pts[:i] + pts[i + 1 :]
            test = pts[i]
            try:
                m_cv = fit_sweetspot_model(train, objective="relative_e_tok", ridge_lambda=1e-4)
                pred_e_tok = sweetspot_complete_e_tok_j(m_cv.params, test.n_in, test.n_out)
                err_pct = abs(pred_e_tok - test.observed_e_tok_j) / test.observed_e_tok_j * 100.0
                if math.isfinite(err_pct):
                    loocv_errs.append(err_pct)
            except Exception:
                continue

    return {
        "group": group_label,
        "status": "ok",
        "n_points": len(pts),
        "in_sample_mape_pct": fitted.mape_percent,
        "in_sample_smape_pct": fitted.smape_percent,
        "in_sample_rmse_e_tok_j": fitted.rmse_e_tok_j,
        "loocv_mape_pct": _mean(loocv_errs),
        "loocv_median_ape_pct": _median(loocv_errs),
        "loocv_folds": len(loocv_errs),
    }


# =============================================================================
# 5. Aggregation & Markdown/CSV Export
# =============================================================================

def _summarize_local(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for r in records:
        groups.setdefault((str(r["model_name"]), str(r["tool"])), []).append(r)
    out: list[dict[str, Any]] = []
    for (model_name, tool), rows in sorted(groups.items()):
        ok_rows = [r for r in rows if r.get("status") == "ok"]
        lats = [float(r["latency_s"]) for r in ok_rows if r.get("latency_s") is not None]
        gross = [float(r["gross_energy_j"]) for r in ok_rows if r.get("gross_energy_j") is not None]
        net = [float(r["net_energy_j"]) for r in ok_rows if r.get("net_energy_j") is not None]
        ram = [float(r["ram_energy_j"]) for r in ok_rows if r.get("ram_energy_j") is not None]
        edps = [float(r["edp_j_s"]) for r in ok_rows if r.get("edp_j_s") is not None]
        valid_n = sum(1 for r in ok_rows if r.get("verdict") == "valid")
        blind_n = sum(1 for r in ok_rows if r.get("blind_zone_zero") is True)
        acc_vals = [1.0 if r["auto_correct"] else 0.0 for r in ok_rows if r.get("auto_correct") is not None]
        out.append(
            {
                "model_name": model_name,
                "tool": tool,
                "n_runs": len(ok_rows),
                "accuracy_pct": (_mean(acc_vals) * 100.0) if acc_vals else None,
                "latency_mean_s": _mean(lats),
                "gross_energy_mean_j": _mean(gross),
                "gross_energy_cv_pct": _cv_pct(gross),
                "net_energy_mean_j": _mean(net),
                "ram_energy_mean_j": _mean(ram),
                "edp_mean_j_s": _mean(edps),
                "valid_count": valid_n,
                "blind_zero_count": blind_n,
            }
        )
    return out


def _summarize_cloud(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for r in records:
        groups.setdefault(str(r["target_id"]), []).append(r)
    out: list[dict[str, Any]] = []
    for target_id, rows in sorted(groups.items()):
        ok_rows = [r for r in rows if r.get("status") == "ok"]
        if not ok_rows:
            out.append({"target_id": target_id, "ok_runs": 0, "total_runs": len(rows)})
            continue
        acc = [1.0 if r["auto_correct"] else 0.0 for r in ok_rows if r.get("auto_correct") is not None]
        cw_e = [float(r["cw_cloud_j"]) for r in ok_rows if r.get("cw_cloud_j") is not None]
        eco_lat = [float(r["ecologits_with_latency_j"]) for r in ok_rows if r.get("ecologits_with_latency_j") is not None]
        eco_nolat = [float(r["ecologits_no_latency_j"]) for r in ok_rows if r.get("ecologits_no_latency_j") is not None]
        cli_cw = [float(r["client_cw_net_j"]) for r in ok_rows if r.get("client_cw_net_j") is not None]
        cli_cc = [float(r["client_cc_cpu_j"]) for r in ok_rows if r.get("client_cc_cpu_j") is not None]
        net_ct = [float(r["net_v32"]["carbon_trust_2021_fixed_j"]) for r in ok_rows]
        net_swdm = [float(r["net_v32"]["swdm_v4_2024_global_network_j"]) for r in ok_rows]
        net_isp = [float(r["net_v32"]["mytton_isp_0_15w_j"]) for r in ok_rows]
        net_cpe = [float(r["net_v32"]["mytton_cpe_10w_j"]) for r in ok_rows]
        out.append(
            {
                "target_id": target_id,
                "cw_tier": ok_rows[0].get("cw_tier"),
                "ok_runs": len(ok_rows),
                "total_runs": len(rows),
                "accuracy_pct": (_mean(acc) * 100.0) if acc else None,
                "latency_mean_s": _mean([float(r["latency_s"]) for r in ok_rows]),
                "cw_cloud_mean_j": _mean(cw_e),
                "ecologits_with_latency_mean_j": _mean(eco_lat),
                "ecologits_no_latency_mean_j": _mean(eco_nolat),
                "client_cw_net_mean_j": _mean(cli_cw),
                "client_cc_cpu_mean_j": _mean(cli_cc),
                "net_ct_fixed_mean_j": _mean(net_ct),
                "net_swdm_v4_mean_j": _mean(net_swdm),
                "net_mytton_isp_mean_j": _mean(net_isp),
                "net_mytton_cpe_mean_j": _mean(net_cpe),
            }
        )
    return out


def _write_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    cols = list(rows[0].keys())
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in rows:
            w.writerow(r)


def _write_markdown_report(
    *,
    path: Path,
    payload: dict[str, Any],
) -> None:
    lines: list[str] = []
    lines.append("# CasualWatt V4 — Studio Comparativo Diretto su Windows 11 CPU & Cloud\n")
    host = payload["host"]
    lines.append(f"- **Host:** `{host['system']} {host['release']}` (`{host['processor']}`, Python `{host['python_version']}`)")
    lines.append(f"- **Generato (UTC):** `{payload['finished_at_utc']}`\n")

    lines.append("## 1. Stato dei Tool dello Stato dell'Arte (Probe Dinamico)\n")
    lines.append("| Tool / Framework | Applicabile su OS | Disponibile | Versione / Sorgente | Motivo / Nota |")
    lines.append("| :--- | :---: | :---: | :--- | :--- |")
    for t in payload["tool_probes"].values():
        lines.append(
            f"| `{t['tool_id']}` | `{t['applicable_on_os']}` | `{t['available']}` | "
            f"`{t['binary_or_version'] or '-'}` | {t['reason']} |"
        )
    lines.append("")

    if payload["local_summary"]:
        lines.append("## 2. Confronto Locale Windows 11 CPU (`cpu_package`)\n")
        lines.append("| Modello | Strumento | Run | Acc. % | Lat. (s) | $E_{\\text{gross}}$ (J) | CV % | $E_{\\text{inc/PID}}$ (J) | RAM statica (J) | EDP (J·s) | Zero Blind |")
        lines.append("| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
        for r in payload["local_summary"]:
            lines.append(
                f"| `{r['model_name']}` | `{r['tool']}` | `{r['n_runs']}` | `{_fmt(r['accuracy_pct'], 1)}` | "
                f"`{_fmt(r['latency_mean_s'], 2)}` | `{_fmt(r['gross_energy_mean_j'], 3)}` | `{_fmt(r['gross_energy_cv_pct'], 1)}` | "
                f"`{_fmt(r['net_energy_mean_j'], 3)}` | `{_fmt(r['ram_energy_mean_j'], 3)}` | `{_fmt(r['edp_mean_j_s'], 1)}` | `{r['blind_zero_count']}` |"
            )
        lines.append("")

    if payload["sweetspot_checks"]:
        lines.append("## 3. Verifica SweetSpot Eq. (5) sui Dati Raccolti (In-Sample + LOOCV)\n")
        lines.append("| Gruppo | Punti | Stato | MAPE In-Sample (%) | LOOCV MAPE (%) | LOOCV Mediana (%) |")
        lines.append("| :--- | :---: | :---: | :---: | :---: | :---: |")
        for s in payload["sweetspot_checks"]:
            lines.append(
                f"| `{s['group']}` | `{s['n_points']}` | `{s['status']}` | "
                f"`{_fmt(s.get('in_sample_mape_pct'), 2)}` | `{_fmt(s.get('loocv_mape_pct'), 2)}` | `{_fmt(s.get('loocv_median_ape_pct'), 2)}` |"
            )
        lines.append("")

    if payload["cloud_summary"]:
        lines.append("## 4. Confronto Cloud (`cloud_server`, `network`, Client Locale)\n")
        lines.append("| Target Cloud | Tier CW | OK/Tot | Lat. (s) | CasualWatt (J) | EcoLogits (lat.) (J) | EcoLogits (no-lat.) (J) | Client CW Net (J) | Client CodeCarbon (J) | Rete CT Fixed (J) | Rete CPE 10 W (J) |")
        lines.append("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
        for r in payload["cloud_summary"]:
            if r.get("ok_runs", 0) == 0:
                lines.append(f"| `{r['target_id']}` | - | `0/{r['total_runs']}` | - | - | - | - | - | - | - | - |")
                continue
            lines.append(
                f"| `{r['target_id']}` | `{r['cw_tier']}` | `{r['ok_runs']}/{r['total_runs']}` | `{_fmt(r['latency_mean_s'], 2)}` | "
                f"`{_fmt(r['cw_cloud_mean_j'], 3)}` | `{_fmt(r['ecologits_with_latency_mean_j'], 3)}` | `{_fmt(r['ecologits_no_latency_mean_j'], 3)}` | "
                f"`{_fmt(r['client_cw_net_mean_j'], 3)}` | `{_fmt(r['client_cc_cpu_mean_j'], 3)}` | "
                f"`{_fmt(r['net_ct_fixed_mean_j'], 5)}` | `{_fmt(r['net_mytton_cpe_mean_j'], 3)}` |"
            )
        lines.append("")

    path.write_text("\n".join(lines), encoding="utf-8")


# =============================================================================
# 6. CLI & Execution Entrypoints
# =============================================================================

def _run_internal_ollama_worker(args: argparse.Namespace) -> int:
    prompt_text = Path(args.prompt_file).read_text(encoding="utf-8")
    backend = OllamaBackend(host=args.ollama_host, timeout_s=args.timeout)
    res = backend.run(
        model=args.model,
        prompt=prompt_text,
        temperature=args.temperature,
        num_predict=args.num_predict,
        think=(False if args.no_think else None),
    )
    Path(args.out_json).write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
    return 0


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="CasualWatt V4 Cross-Tool Comparison Study (Windows 11 CPU & Cloud)")
    p.add_argument("--probe-only", action="store_true", help="Only probe SOTA tool availability and exit")
    p.add_argument("--only-local", action="store_true", help="Skip Cloud comparison")
    p.add_argument("--only-cloud", action="store_true", help="Skip Local Ollama comparison")
    p.add_argument("--suite", default="quick", choices=("quick", "thesis", "full"))
    p.add_argument("--runs", type=int, default=3, help="Alternating paired replicates per prompt and tool")
    p.add_argument("--warmup", type=int, default=1, help="Warmup runs per local model before measuring")
    p.add_argument("--num-predict", type=int, default=1024)
    p.add_argument("--cloud-max-tokens", type=int, default=1024)
    p.add_argument("--temperature", type=float, default=0.0)
    p.add_argument("--no-think", action="store_true", default=False)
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
    p.add_argument("--baseline-blocks", type=int, default=2)
    p.add_argument("--baseline-min-duration", type=float, default=2.0)
    p.add_argument("--baseline-max-cv", type=float, default=10.0)
    p.add_argument("--baseline-max-drift", type=float, default=15.0)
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
    tasks = rtb.select_benchmark_tasks(args.suite)
    local_models = rtb._parse_local_models(args.local_models) if args.local_models else list(DEFAULT_LOCAL_MODELS)
    cloud_targets = [] if args.only_local else _resolve_comparison_cloud_targets(args)

    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    local_records: list[dict[str, Any]] = []
    cloud_records: list[dict[str, Any]] = []

    with _windows_high_res_timer():
        # =====================================================================
        # PART A: LOCAL CPU BENCHMARK (Windows 11 EMI vs CodeCarbon vs EnergiBridge vs Scaphandre)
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
            print(f"[LOCAL] Strumenti attivi in ordine alternato: {active_local_tools}")

            source_factory = lambda: create_energy_source(platform_name=args.platform)
            baseline_factory = rtb._build_baseline_factory(
                run_id="tool-comparison",
                protocol_version="baseline-v2",
                capture_post_phase=True,
                blocks=args.baseline_blocks,
                min_duration_s=args.baseline_min_duration,
                max_duration_s=max(args.baseline_min_duration, 6.0),
                sample_interval_s=0.2,
                cooldown_s=1.0,
                max_cv_percent=args.baseline_max_cv,
                max_drift_percent=args.baseline_max_drift,
            )

            for model_name in active_local:
                for w in range(args.warmup):
                    print(f"  [WARMUP {w + 1}/{args.warmup}] {model_name} ...")
                    try:
                        ollama.run(model=model_name, prompt="Rispondi OK.", temperature=0.0, num_predict=16)
                    except Exception as exc:
                        print(f"  [WARMUP ERR] {exc}")

                for t_idx, task in enumerate(tasks):
                    for rep in range(1, args.runs + 1):
                        # Rotate tool execution order (ABAB balanced) to eliminate drift bias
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
                            print(
                                f"  [{model_name} | {task.id} | r{rep} | {tool_id:15s}] "
                                f"lat={_fmt(rec.get('latency_s'), 2, 's')} "
                                f"gross={_fmt(rec.get('gross_energy_j'), 3, 'J')} "
                                f"net={_fmt(rec.get('net_energy_j'), 3, 'J')} "
                                f"verdict={rec.get('verdict')}"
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
                min_duration_s=1.2,
                max_duration_s=3.0,
                sample_interval_s=0.2,
                cooldown_s=0.5,
                max_cv_percent=args.baseline_max_cv,
                max_drift_percent=args.baseline_max_drift,
            )

            for target in cloud_targets:
                target_id = f"{target.provider}:{target.model_name}"
                for task in tasks:
                    for rep in range(1, args.runs + 1):
                        client_cw_net_j: float | None = None
                        client_cw_gross_j: float | None = None
                        client_cc_cpu_j: float | None = None
                        client_cc_ram_j: float | None = None
                        api_res: dict[str, Any] = {}
                        err_msg: str | None = None

                        # Alternate client-wait observer per replicate (EMI vs CodeCarbon) without interfering
                        use_cc_client = cc_client_avail and (rep % 2 == 0 or not cw_client_avail)
                        try:
                            if not use_cc_client and cw_client_avail:
                                src = create_energy_source(platform_name=args.platform)
                                runner = MeasurementRunner(
                                    observer=rtb._NoopObserver(),
                                    source_factory=lambda: src,
                                    baseline_session_factory=client_baseline_factory,
                                )
                                req = MeasurementRequest(
                                    workload_id=f"cloud-cli-{target.model_name}-{task.id}-r{rep}",
                                    method=getattr(src, "method", "emi-counter"),
                                    domain=getattr(src, "domain", "cpu_package"),
                                    session_id=f"sess-cli-{uuid4_hex()}",
                                    result_id=f"res-cli-{uuid4_hex()}",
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

                        if err_msg:
                            cloud_records.append(
                                {
                                    "target_id": target_id,
                                    "provider": target.provider,
                                    "model_name": target.model_name,
                                    "prompt_id": task.id,
                                    "replicate": rep,
                                    "status": "error",
                                    "error": err_msg,
                                }
                            )
                            print(f"  [{target_id} | {task.id} | r{rep}] ERROR: {err_msg}")
                            continue

                        text = str(api_res.get("text") or "")
                        thinking = str(api_res.get("thinking") or "")
                        ev = rtb.evaluate_task_response(task, text, thinking)
                        n_in = int(api_res["prompt_tokens"])
                        n_out = max(1, int(api_res["completion_tokens"]))
                        lat_s = float(api_res["latency_s"])

                        cw_est = cloud_orch.estimate(
                            CloudEstimationRequest(
                                provider=target.provider,
                                model_name=target.model_name,
                                prompt_tokens=n_in,
                                completion_tokens=n_out,
                                duration_s=lat_s,
                                gpu_id=args.gpu_id,
                                electricity_mix_zone=args.zone,
                            )
                        )
                        eco_with_lat = eco_direct.estimate_detailed(
                            provider=target.provider,
                            model_name=target.model_name,
                            prompt_tokens=n_in,
                            completion_tokens=n_out,
                            duration_s=lat_s,
                            electricity_mix_zone=args.zone,
                        )
                        eco_no_lat = eco_direct.estimate_detailed(
                            provider=target.provider,
                            model_name=target.model_name,
                            prompt_tokens=n_in,
                            completion_tokens=n_out,
                            duration_s=None,
                            electricity_mix_zone=args.zone,
                        )
                        net_v32 = _compute_network_v32(task.prompt, text, lat_s)

                        rec_c = {
                            "target_id": target_id,
                            "provider": target.provider,
                            "model_name": target.model_name,
                            "prompt_id": task.id,
                            "replicate": rep,
                            "status": "ok",
                            "latency_s": lat_s,
                            "prompt_tokens": n_in,
                            "completion_tokens": n_out,
                            "auto_correct": ev.auto_correct,
                            "cw_tier": cw_est.tier,
                            "cw_cloud_j": cw_est.total_energy_j,
                            "cw_it_j": cw_est.it_energy_j,
                            "cw_envelope_j": cw_est.scenario_envelope_semi_width_j or cw_est.uncertainty_j,
                            "ecologits_with_latency_j": eco_with_lat.total_energy_j,
                            "ecologits_with_latency_unc_j": eco_with_lat.uncertainty_semi_width_j,
                            "ecologits_no_latency_j": eco_no_lat.total_energy_j,
                            "ecologits_no_latency_unc_j": eco_no_lat.uncertainty_semi_width_j,
                            "client_cw_gross_j": client_cw_gross_j,
                            "client_cw_net_j": client_cw_net_j,
                            "client_cc_cpu_j": client_cc_cpu_j,
                            "client_cc_ram_j": client_cc_ram_j,
                            "net_v32": net_v32,
                        }
                        cloud_records.append(rec_c)
                        print(
                            f"  [{target_id} | {task.id} | r{rep}] lat={lat_s:.2f}s tok={n_in}/{n_out} "
                            f"cw={_fmt(cw_est.total_energy_j, 2, 'J')}({cw_est.tier}) "
                            f"eco_lat={_fmt(eco_with_lat.total_energy_j, 2, 'J')} "
                            f"eco_nolat={_fmt(eco_no_lat.total_energy_j, 2, 'J')} "
                            f"cli_emi={_fmt(client_cw_net_j, 2, 'J')} cli_cc={_fmt(client_cc_cpu_j, 2, 'J')}"
                        )
                        if args.cloud_cooldown > 0:
                            time.sleep(args.cloud_cooldown)

    # =========================================================================
    # PART C: POST-HOC SWEETSPOT Eq. (5) & TOKENPOWERBENCH CHECKS
    # =========================================================================
    sweetspot_checks: list[dict[str, Any]] = []
    for m_name in sorted({str(r["model_name"]) for r in local_records if r.get("tool") == "casualwatt_v4" and r.get("status") == "ok"}):
        sub_cw = [r for r in local_records if r.get("tool") == "casualwatt_v4" and r.get("model_name") == m_name and r.get("status") == "ok"]
        sweetspot_checks.append(_evaluate_sweetspot_loocv(sub_cw, "net_energy_j", f"local_cw_net:{m_name}"))
        sub_cc = [r for r in local_records if r.get("tool") == "codecarbon_0_5s" and r.get("model_name") == m_name and r.get("status") == "ok"]
        if sub_cc:
            sweetspot_checks.append(_evaluate_sweetspot_loocv(sub_cc, "gross_energy_j", f"local_cc_cpu:{m_name}"))

    for t_id in sorted({str(r["target_id"]) for r in cloud_records if r.get("status") == "ok" and r.get("cw_tier") == "tier_2_roofline_analytical"}):
        sub_t2 = [r for r in cloud_records if r.get("target_id") == t_id and r.get("status") == "ok"]
        sweetspot_checks.append(_evaluate_sweetspot_loocv(sub_t2, "cw_cloud_j", f"cloud_tier2:{t_id}"))

    local_summary = _summarize_local(local_records)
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
        "capabilities": caps,
        "quiescence": quiescence,
        "local_records": local_records,
        "local_summary": local_summary,
        "cloud_records": cloud_records,
        "cloud_summary": cloud_summary,
        "sweetspot_checks": sweetspot_checks,
    }

    json_path = output_dir / f"tool_comparison_{stamp}.json"
    local_csv = output_dir / f"tool_comparison_{stamp}_local_summary.csv"
    cloud_csv = output_dir / f"tool_comparison_{stamp}_cloud_summary.csv"
    md_path = output_dir / f"tool_comparison_{stamp}_report.md"

    json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    _write_csv(local_csv, local_summary)
    _write_csv(cloud_csv, cloud_summary)
    _write_markdown_report(path=md_path, payload=payload)

    print("\n========================================================================")
    print(" RISULTATI CONFRONTO MULTI-STRUMENTO SALVATI:")
    print(f"   JSON completo    : {json_path}")
    print(f"   CSV locale       : {local_csv}")
    print(f"   CSV cloud        : {cloud_csv}")
    print(f"   Report Markdown  : {md_path}")
    print("========================================================================")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
