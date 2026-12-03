"""Local HTTP Sensor Bridge exposing hardware telemetry to UI or external clients.

Binds strictly to 127.0.0.1 by default, handles CORS preflight for local browser
applets, and isolates HTTP transport as an optional replaceable adapter.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from math import hypot
import os
from pathlib import Path
import re
from statistics import median
from threading import RLock
import time
from typing import Any, Callable
from urllib.parse import urlparse
from uuid import uuid4

from ..domain import (
    BaselineAnalysisEvidence,
    EnergyKind,
    EnergyQuantity,
    EnergyReading,
    MeasurementResult,
    MeasurementStatus,
    TimeInterval,
    WorkloadUsage,
    WorkloadUsageStatus,
)
from ..ports import EnergySource
from ..protocol.acquisition import (
    AdaptiveBaselineWindowCollector,
    AdaptiveWindowConfig,
    ContinuousPowerRecorder,
    CumulativeCounterPowerSampler,
)
from ..protocol.baseline import BaselineProtocolConfig, SessionBaselineAnalyzer
from ..protocol.gating import (
    MetrologicalGateConfig,
    evaluate_quality_gate,
    propagate_incremental_uncertainty_j,
)
from ..protocol.quiescence import EnvironmentQuiescenceProbe, ExecutionEnvironmentMode
from ..protocol.session import BaselineSessionResult, BaselineSessionWorkflow
from ..providers.factory import create_energy_source, probe_capabilities


@dataclass
class _ActiveBridgeSession:
    session_id: str
    profile_id: str
    source: EnergySource
    workflow: BaselineSessionWorkflow
    pre_block_means: list[float]
    start_reading: EnergyReading
    recorder: ContinuousPowerRecorder | None
    baseline_protocol: str
    environment_mode: ExecutionEnvironmentMode
    created_monotonic_s: float = field(default_factory=time.monotonic)


class BridgeCoordinator:
    """Thread-safe coordinator managing `/probe`, `/session/begin`, `/session/{id}/finish`."""

    def __init__(
        self,
        *,
        source_factory: Callable[[], EnergySource] = create_energy_source,
        capability_prober: Callable[[], dict[str, Any]] | None = None,
        quiescence_probe: EnvironmentQuiescenceProbe | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleeper: Callable[[float], None] = time.sleep,
        gate_config: MetrologicalGateConfig | None = None,
        results_dir: str | os.PathLike[str] = "casualwatt_v2_runs/ui_results",
    ):
        self._source_factory = source_factory
        self._capability_prober = capability_prober or probe_capabilities
        self._quiescence_probe = quiescence_probe or EnvironmentQuiescenceProbe()
        self._clock = clock
        self._sleeper = sleeper
        self._gate_config = gate_config or MetrologicalGateConfig()
        self._results_dir = Path(results_dir).resolve()
        self._lock = RLock()
        self._sessions: dict[str, _ActiveBridgeSession] = {}

    def probe(self, *, environment_mode: str = "quiet_lab") -> dict[str, Any]:
        mode = (
            ExecutionEnvironmentMode(environment_mode)
            if environment_mode in {m.value for m in ExecutionEnvironmentMode}
            else ExecutionEnvironmentMode.QUIET_LAB
        )
        quiescence = self._quiescence_probe.check(mode=mode, sample_cpu_s=0.05)

        try:
            caps = self._capability_prober()
        except Exception as exc:
            return {
                "available": False,
                "provider": "unavailable",
                "domain": "unavailable",
                "error": f"{type(exc).__name__}: {exc}",
                "capabilities": {},
                "quiescence": quiescence.as_dict(),
            }

        caps_dict = {
            name: (desc.as_dict() if hasattr(desc, "as_dict") else desc)
            for name, desc in caps.items()
        }
        primary = caps_dict.get("cpu_package")
        selected = primary if (primary and primary.get("available")) else None
        if selected is None:
            for item in caps_dict.values():
                if isinstance(item, dict) and item.get("available"):
                    selected = item
                    break

        return {
            "available": bool(selected and selected.get("available")),
            "provider": selected.get("method", "unavailable") if selected else "unavailable",
            "domain": selected.get("domain", "unavailable") if selected else "unavailable",
            "capabilities": caps_dict,
            "quiescence": quiescence.as_dict(),
        }

    def begin_session(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        opts = payload or {}
        session_id = str(opts.get("session_id") or f"cw-{uuid4().hex[:12]}")
        profile_id = str(opts.get("profile_id") or "bridge-default")
        baseline_protocol = str(opts.get("baseline_protocol") or "baseline_v2")
        capture_post = baseline_protocol != "baseline_legacy_v1"
        baseline_type = str(opts.get("baseline_type") or "system_idle")
        if baseline_type not in {"system_idle", "resident_floor"}:
            baseline_type = "system_idle"

        env_raw = str(opts.get("environment_mode") or "quiet_lab")
        env_mode = (
            ExecutionEnvironmentMode(env_raw)
            if env_raw in {m.value for m in ExecutionEnvironmentMode}
            else ExecutionEnvironmentMode.QUIET_LAB
        )

        blocks_per_phase = int(opts.get("baseline_blocks") or 3)
        max_blocks = max(blocks_per_phase, int(opts.get("baseline_max_blocks") or 8))
        min_samples = int(opts.get("min_samples") or 6)
        sample_interval_s = float(opts.get("sample_interval_s") or 0.5)
        min_duration_s = float(opts.get("min_duration_s") or 3.0)
        max_duration_s = max(min_duration_s, float(opts.get("max_duration_s") or 15.0))
        cooldown_s = float(opts.get("cooldown_s") or 0.0)
        record_curve = bool(opts.get("record_curve", True))
        curve_interval_s = max(0.01, float(opts.get("curve_interval_s") or 0.05))

        quiescence = self._quiescence_probe.check(mode=env_mode, sample_cpu_s=0.05)

        source = self._source_factory()
        try:
            sampler = CumulativeCounterPowerSampler(
                source,
                minimum_interval_s=sample_interval_s,
                sleeper=self._sleeper,
            )
            acq_cfg = AdaptiveWindowConfig(
                min_duration_s=min_duration_s,
                max_duration_s=max_duration_s,
                sample_interval_s=sample_interval_s,
                min_samples=min_samples,
                stability_tail_samples=min(min_samples, 3),
                max_tail_cv_percent=float(opts.get("max_cv_percent") or 10.0),
            )
            collector = AdaptiveBaselineWindowCollector(
                sampler, acq_cfg, clock=self._clock, sleeper=self._sleeper
            )
            proto_cfg = BaselineProtocolConfig(
                protocol_version="baseline-legacy-v1" if not capture_post else "baseline-v2",
                min_samples_per_window=min_samples,
                min_window_duration_s=min_duration_s,
                max_cv_percent=float(opts.get("max_cv_percent") or 10.0),
                max_pre_post_drift_percent=float(opts.get("max_drift_percent") or 15.0),
                baseline_type=baseline_type,
            )
            analyzer = SessionBaselineAnalyzer(proto_cfg)
            sample_probe = source.read()
            workflow = BaselineSessionWorkflow(
                session_id=session_id,
                profile_id=profile_id,
                method=getattr(source, "method", sample_probe.method),
                domain=getattr(source, "domain", sample_probe.domain),
                collector=collector,
                analyzer=analyzer,
                blocks_per_phase=blocks_per_phase,
                max_blocks_per_phase=max_blocks,
                capture_post_phase=capture_post,
                cooldown_s=cooldown_s,
                sleeper=self._sleeper,
            )
            workflow.begin()
            pre_means = [
                round(float(median(blk.window.powers_w)), 4)
                for blk in workflow._pre_blocks
                if blk.window is not None
            ]
            recorder = (
                ContinuousPowerRecorder(source, interval_s=curve_interval_s)
                if record_curve
                else None
            )
            start_reading = source.read()
            if recorder is not None:
                recorder.start()
        except Exception:
            close = getattr(source, "close", None)
            if callable(close):
                close()
            raise

        active = _ActiveBridgeSession(
            session_id=session_id,
            profile_id=profile_id,
            source=source,
            workflow=workflow,
            pre_block_means=pre_means,
            start_reading=start_reading,
            recorder=recorder,
            baseline_protocol=baseline_protocol,
            environment_mode=env_mode,
        )
        with self._lock:
            self._sessions[session_id] = active

        return {
            "session_id": session_id,
            "profile_id": profile_id,
            "method": start_reading.method,
            "domain": start_reading.domain,
            "counter_id": start_reading.counter_id,
            "baseline_protocol": baseline_protocol,
            "baseline_type": baseline_type,
            "pre_block_means": pre_means,
            "pre_median_w": round(float(median(pre_means)), 4) if pre_means else None,
            "quiescence": quiescence.as_dict(),
            "start_reading_j": start_reading.value_j,
        }

    def finish_session(self, session_id: str) -> dict[str, Any] | None:
        with self._lock:
            active = self._sessions.pop(session_id, None)
        if active is None:
            return None

        recorder_samples = ()
        try:
            if active.recorder is not None:
                recorder_samples = active.recorder.stop()
            end_reading = active.source.read()
            session_result: BaselineSessionResult = active.workflow.finish()
        finally:
            close = getattr(active.source, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:
                    pass

        post_means = [
            round(float(median(blk.window.powers_w)), 4)
            for blk in session_result.post_acquisitions
            if blk.window is not None
        ]

        duration_s = end_reading.monotonic_s - active.start_reading.monotonic_s
        gross_j = end_reading.value_j - active.start_reading.value_j
        gross_u = (
            hypot(active.start_reading.uncertainty_j, end_reading.uncertainty_j)
            if active.start_reading.uncertainty_j is not None and end_reading.uncertainty_j is not None
            else None
        )

        analysis = session_result.analysis
        snapshot = analysis.snapshot if analysis is not None else None
        baseline_j = snapshot.power_w * duration_s if snapshot is not None else None
        incremental_j = (gross_j - baseline_j) if baseline_j is not None else None
        inc_u = (
            propagate_incremental_uncertainty_j(
                gross_uncertainty_j=gross_u,
                baseline_uncertainty_w=snapshot.uncertainty_w,
                duration_s=duration_s,
            )
            if snapshot is not None
            else None
        )

        gross_q = (
            EnergyQuantity(gross_j, EnergyKind.MEASURED, end_reading.method, end_reading.domain, gross_u)
            if duration_s > 0
            else None
        )
        inc_q = (
            EnergyQuantity(
                incremental_j, EnergyKind.DERIVED, "gross_minus_session_baseline", end_reading.domain, inc_u
            )
            if incremental_j is not None
            else None
        )
        analysis_evidence = (
            BaselineAnalysisEvidence(
                pre_median_w=analysis.pre_median_w,
                post_median_w=analysis.post_median_w,
                pre_cv_percent=analysis.pre_cv_percent,
                post_cv_percent=analysis.post_cv_percent,
                pre_post_drift_percent=analysis.pre_post_drift_percent,
                estimator_standard_error_w=analysis.estimator_standard_error_w,
                conservative_semi_range_w=analysis.conservative_semi_range_w,
                reasons=analysis.reasons,
            )
            if analysis is not None
            else None
        )
        quality = evaluate_quality_gate(
            gross_energy=gross_q,
            incremental_energy=inc_q,
            baseline=snapshot,
            baseline_analysis=analysis_evidence,
            duration_s=duration_s if duration_s > 0 else None,
            config=self._gate_config,
        )

        return {
            "session_id": session_id,
            "method": end_reading.method,
            "domain": end_reading.domain,
            "counter_id": end_reading.counter_id,
            "duration_s": duration_s,
            "gross_energy_j": gross_j,
            "gross_uncertainty_j": gross_u,
            "baseline_power_w": snapshot.power_w if snapshot else None,
            "baseline_uncertainty_w": snapshot.uncertainty_w if snapshot else None,
            "baseline_stability": snapshot.stability if snapshot else "unavailable",
            "baseline_type": snapshot.baseline_type if snapshot else None,
            "baseline_energy_j": baseline_j,
            "incremental_energy_j": incremental_j,
            "incremental_uncertainty_j": inc_u,
            "conservative_semi_range_w": analysis.conservative_semi_range_w if analysis else None,
            "pre_block_means": active.pre_block_means,
            "post_block_means": post_means,
            "pre_median_w": analysis.pre_median_w if analysis else None,
            "post_median_w": analysis.post_median_w if analysis else None,
            "pre_cv_percent": analysis.pre_cv_percent if analysis else None,
            "post_cv_percent": analysis.post_cv_percent if analysis else None,
            "drift_percent": analysis.pre_post_drift_percent if analysis else None,
            "snr": quality.snr,
            "raw_status": (quality.raw_status.value if quality.raw_status else "UNAVAILABLE"),
            "quality_verdict": quality.verdict.value,
            "reasons": list(quality.reasons),
            "samples": [
                {"monotonic_s": s.monotonic_s, "power_w": s.power_w}
                for s in recorder_samples
            ],
        }

    def _safe_result_path(self, result_id: str) -> Path:
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,120}", result_id):
            raise ValueError("invalid result_id")
        self._results_dir.mkdir(parents=True, exist_ok=True)
        resolved = (self._results_dir / f"{result_id}.json").resolve()
        if not str(resolved).startswith(str(self._results_dir) + os.sep):
            raise ValueError("path escapes results directory")
        return resolved

    def save_result_file(self, payload: dict[str, Any]) -> dict[str, Any]:
        raw_id = str(payload.get("runId") or payload.get("experimentId") or payload.get("id") or f"res-{uuid4().hex[:10]}")
        safe_id = re.sub(r"[^A-Za-z0-9._-]", "_", raw_id)[:100] or f"res-{uuid4().hex[:10]}"
        target = self._safe_result_path(safe_id)
        enriched = {
            "savedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "fileId": safe_id,
            **payload,
        }
        with self._lock:
            target.write_text(json.dumps(enriched, indent=2, ensure_ascii=False), encoding="utf-8")
        return {"file_id": safe_id, "file_name": target.name, "saved_at_utc": enriched["savedAtUtc"]}

    def list_result_files(self) -> list[dict[str, Any]]:
        if not self._results_dir.exists():
            return []
        entries: list[dict[str, Any]] = []
        for fp in sorted(self._results_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            try:
                data = json.loads(fp.read_text(encoding="utf-8"))
                entries.append({
                    "file_id": fp.stem,
                    "file_name": fp.name,
                    "saved_at_utc": data.get("savedAtUtc") or data.get("wallTimeUtc"),
                    "kind": data.get("reportKind") or ("comparison" if "candidates" in data else "single_run"),
                    "title": data.get("title") or data.get("modelName") or fp.stem,
                    "quality_verdict": data.get("qualityStatus") or data.get("quality_verdict"),
                    "raw_status": data.get("rawStatus") or data.get("raw_status"),
                    "size_bytes": fp.stat().st_size,
                })
            except Exception:
                continue
        return entries

    def load_result_file(self, file_id: str) -> dict[str, Any] | None:
        target = self._safe_result_path(file_id)
        if not target.is_file():
            return None
        return json.loads(target.read_text(encoding="utf-8"))


class BridgeServer(ThreadingHTTPServer):
    daemon_threads = True


def create_bridge_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    *,
    coordinator: BridgeCoordinator | None = None,
) -> BridgeServer:
    """Create the localhost HTTP bridge server."""
    coord = coordinator or BridgeCoordinator()

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            return  # silent stdout unless debugging

        def _send_cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header(
                "Access-Control-Allow-Headers",
                "Content-Type, Authorization, Access-Control-Request-Private-Network",
            )
            self.send_header("Access-Control-Allow-Private-Network", "true")

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
            self.send_response(code)
            self._send_cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            if not raw.strip():
                return {}
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                raise ValueError("JSON request body must be an object")
            return parsed

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self._send_cors()
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            if path == "/health":
                self._send_json(200, {"status": "ok", "service": "casualwatt-sensor-bridge"})
                return
            if path == "/probe":
                self._send_json(200, coord.probe())
                return
            if path == "/results":
                self._send_json(200, {"results": coord.list_result_files()})
                return
            parts = [p for p in path.split("/") if p]
            if len(parts) == 2 and parts[0] == "results":
                try:
                    loaded = coord.load_result_file(parts[1])
                    if loaded is None:
                        self._send_json(404, {"error": f"result not found: {parts[1]}"})
                        return
                    self._send_json(200, loaded)
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            self._send_json(404, {"error": f"unknown GET endpoint: {path}"})

        def do_POST(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            if path == "/session/begin":
                try:
                    body = self._read_json_body()
                    result = coord.begin_session(body)
                    self._send_json(200, result)
                except Exception as exc:
                    self._send_json(400, {"error": f"{type(exc).__name__}: {exc}"})
                return

            if path == "/results":
                try:
                    body = self._read_json_body()
                    saved = coord.save_result_file(body)
                    self._send_json(201, saved)
                except Exception as exc:
                    self._send_json(400, {"error": f"{type(exc).__name__}: {exc}"})
                return

            parts = [p for p in path.split("/") if p]
            if len(parts) == 3 and parts[0] == "session" and parts[2] == "finish":
                session_id = parts[1]
                try:
                    result = coord.finish_session(session_id)
                    if result is None:
                        self._send_json(404, {"error": f"session not found: {session_id}"})
                        return
                    self._send_json(200, result)
                except Exception as exc:
                    self._send_json(500, {"error": f"{type(exc).__name__}: {exc}"})
                return

            self._send_json(404, {"error": f"unknown POST endpoint: {path}"})

    return BridgeServer((host, port), _Handler)
