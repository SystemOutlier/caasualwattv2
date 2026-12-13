"""Local HTTP Sensor Bridge exposing hardware telemetry to UI or external clients.

Binds strictly to 127.0.0.1 by default, handles CORS preflight for local browser
applets, and isolates HTTP transport as an optional replaceable adapter.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
from math import hypot, isfinite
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
from ..measurement.phases import (
    PhaseCheckpoint,
    aggregate_phase_breakdown,
    normalize_phase_name,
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
    propagate_dual_incremental_uncertainty,
    propagate_incremental_uncertainty_j,
)
from ..protocol.quiescence import EnvironmentQuiescenceProbe, ExecutionEnvironmentMode
from ..protocol.session import BaselineSessionResult, BaselineSessionWorkflow
from ..providers.factory import create_energy_source, probe_capabilities


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def resolve_baseline_protocol_defaults(baseline_protocol: str) -> dict[str, Any]:
    """Return non-shortened protocol defaults for V3 baseline-v2 and P1.3 legacy 3x30s."""
    normalized = baseline_protocol.strip().lower()
    if normalized in {"baseline_legacy_v1", "baseline-legacy-v1", "p1.3", "p1_3"}:
        return {
            "protocol_id": "baseline_legacy_v1",
            "protocol_version": "baseline-legacy-v1",
            "capture_post": False,
            "blocks_per_phase": 3,
            "max_blocks_per_phase": 6,
            "min_samples": 15,
            "sample_interval_s": 1.0,
            "min_duration_s": 30.0,
            "max_duration_s": 45.0,
            "max_cv_percent": 10.0,
            "max_drift_percent": 15.0,
        }
    return {
        "protocol_id": "baseline_v2",
        "protocol_version": "baseline-v2",
        "capture_post": True,
        "blocks_per_phase": 3,
        "max_blocks_per_phase": 8,
        "min_samples": 6,
        "sample_interval_s": 0.5,
        "min_duration_s": 3.0,
        "max_duration_s": 15.0,
        "max_cv_percent": 10.0,
        "max_drift_percent": 15.0,
    }


MAX_BRIDGE_GATE_CV_PERCENT = 50.0
MAX_BRIDGE_GATE_DRIFT_PERCENT = 40.0
MIN_BRIDGE_GATE_PERCENT = 1.0


def resolve_session_gate_config(
    *,
    environment_mode: ExecutionEnvironmentMode,
    base_gate: MetrologicalGateConfig,
    raw_valid_max_cv: Any = None,
    raw_valid_max_drift: Any = None,
) -> tuple[MetrologicalGateConfig, str]:
    """Resolve session MetrologicalGateConfig from environment mode and optional bounded UI overrides."""
    if environment_mode == ExecutionEnvironmentMode.REAL_WORLD:
        default_cv = 25.0
        default_drift = 20.0
    else:
        default_cv = base_gate.valid_max_cv_percent
        default_drift = base_gate.valid_max_drift_percent

    def _parse_bounded(raw: Any, label: str, max_cap: float, fallback: float) -> float:
        if raw is None or raw == "":
            return fallback
        try:
            val = float(raw)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{label} must be a valid number") from exc
        if not isfinite(val) or val < MIN_BRIDGE_GATE_PERCENT or val > max_cap:
            raise ValueError(
                f"{label} must be between {MIN_BRIDGE_GATE_PERCENT:.0f}% and {max_cap:.0f}%"
            )
        return round(val, 2)

    valid_cv = _parse_bounded(raw_valid_max_cv, "gate_valid_max_cv_percent", MAX_BRIDGE_GATE_CV_PERCENT, default_cv)
    valid_drift = _parse_bounded(
        raw_valid_max_drift,
        "gate_valid_max_drift_percent",
        MAX_BRIDGE_GATE_DRIFT_PERCENT,
        default_drift,
    )

    if abs(valid_cv - 10.0) < 1e-9 and abs(valid_drift - 15.0) < 1e-9:
        preset = "quiet_lab_strict"
    elif abs(valid_cv - 25.0) < 1e-9 and abs(valid_drift - 20.0) < 1e-9:
        preset = "real_world_desktop"
    else:
        preset = "custom"

    uncertain_cv = (
        max(valid_cv, base_gate.uncertain_max_cv_percent)
        if raw_valid_max_cv is None and environment_mode == ExecutionEnvironmentMode.QUIET_LAB
        else valid_cv
    )
    uncertain_drift = (
        max(valid_drift, base_gate.uncertain_max_drift_percent)
        if raw_valid_max_drift is None and environment_mode == ExecutionEnvironmentMode.QUIET_LAB
        else valid_drift
    )

    cfg = MetrologicalGateConfig(
        valid_max_cv_percent=valid_cv,
        uncertain_max_cv_percent=uncertain_cv,
        valid_max_drift_percent=valid_drift,
        uncertain_max_drift_percent=uncertain_drift,
        min_snr_valid=base_gate.min_snr_valid,
        min_duration_s=base_gate.min_duration_s,
    )
    return cfg, preset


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
    protocol_version: str
    protocol_params: dict[str, Any]
    environment_mode: ExecutionEnvironmentMode
    gate_config: MetrologicalGateConfig
    gate_preset: str
    execution_mode: str
    web_server_active: bool
    ui_active: bool
    started_at_utc: str
    pre_quiescence: dict[str, Any]
    created_monotonic_s: float = field(default_factory=time.monotonic)
    checkpoints: list[PhaseCheckpoint] = field(default_factory=list)


class BridgeCoordinator:
    """Thread-safe coordinator managing `/probe`, `/session/begin`, `/session/{id}/mark`, `/session/{id}/finish`."""

    def __init__(
        self,
        *,
        source_factory: Callable[[], EnergySource] = create_energy_source,
        capability_prober: Callable[[], dict[str, Any]] | None = None,
        quiescence_probe: EnvironmentQuiescenceProbe | None = None,
        clock: Callable[[], float] = time.perf_counter,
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
        raw_proto = str(opts.get("baseline_protocol") or "baseline_v2")
        proto_defaults = resolve_baseline_protocol_defaults(raw_proto)
        baseline_protocol = str(proto_defaults["protocol_id"])
        capture_post = bool(
            opts["capture_post"] if "capture_post" in opts else proto_defaults["capture_post"]
        )
        baseline_type = str(opts.get("baseline_type") or "system_idle")
        if baseline_type not in {"system_idle", "resident_floor"}:
            baseline_type = "system_idle"

        env_raw = str(opts.get("environment_mode") or "quiet_lab")
        env_mode = (
            ExecutionEnvironmentMode(env_raw)
            if env_raw in {m.value for m in ExecutionEnvironmentMode}
            else ExecutionEnvironmentMode.QUIET_LAB
        )

        raw_exec_mode = str(opts.get("execution_mode") or "live_interactive")
        execution_mode = (
            raw_exec_mode
            if raw_exec_mode in {"benchmark_headless", "live_interactive"}
            else "live_interactive"
        )
        ui_active = bool(opts.get("ui_active", execution_mode != "benchmark_headless"))
        web_server_active = bool(opts.get("web_server_active", ui_active))

        gate_opts = opts.get("gate_config") if isinstance(opts.get("gate_config"), dict) else {}
        raw_gate_cv = opts.get("gate_valid_max_cv_percent", gate_opts.get("valid_max_cv_percent"))
        raw_gate_drift = opts.get("gate_valid_max_drift_percent", gate_opts.get("valid_max_drift_percent"))
        session_gate_cfg, session_gate_preset = resolve_session_gate_config(
            environment_mode=env_mode,
            base_gate=self._gate_config,
            raw_valid_max_cv=raw_gate_cv,
            raw_valid_max_drift=raw_gate_drift,
        )

        blocks_per_phase = int(opts.get("baseline_blocks") or proto_defaults["blocks_per_phase"])
        max_blocks = max(
            blocks_per_phase,
            int(opts.get("baseline_max_blocks") or proto_defaults["max_blocks_per_phase"]),
        )
        min_samples = int(opts.get("min_samples") or proto_defaults["min_samples"])
        sample_interval_s = float(opts.get("sample_interval_s") or proto_defaults["sample_interval_s"])
        min_duration_s = float(opts.get("min_duration_s") or proto_defaults["min_duration_s"])
        max_duration_s = max(
            min_duration_s,
            float(opts.get("max_duration_s") or proto_defaults["max_duration_s"]),
        )
        max_cv_percent = float(
            opts.get("max_cv_percent")
            if opts.get("max_cv_percent") is not None
            else session_gate_cfg.valid_max_cv_percent
        )
        max_drift_percent = float(
            opts.get("max_drift_percent")
            if opts.get("max_drift_percent") is not None
            else session_gate_cfg.valid_max_drift_percent
        )
        cooldown_s = float(opts.get("cooldown_s") or 0.0)
        record_curve = bool(opts.get("record_curve", True))
        curve_interval_s = max(0.01, float(opts.get("curve_interval_s") or 0.05))

        quiescence = self._quiescence_probe.check(mode=env_mode, sample_cpu_s=0.05)
        started_at_utc = _utc_now_iso()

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
                max_tail_cv_percent=max_cv_percent,
            )
            collector = AdaptiveBaselineWindowCollector(
                sampler, acq_cfg, clock=self._clock, sleeper=self._sleeper
            )
            proto_cfg = BaselineProtocolConfig(
                protocol_version=str(proto_defaults["protocol_version"]),
                min_samples_per_window=min_samples,
                min_window_duration_s=min_duration_s,
                max_cv_percent=max_cv_percent,
                max_pre_post_drift_percent=max_drift_percent,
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

        gate_config_dict = {
            "preset": session_gate_preset,
            "valid_max_cv_percent": session_gate_cfg.valid_max_cv_percent,
            "valid_max_drift_percent": session_gate_cfg.valid_max_drift_percent,
            "min_snr_valid": session_gate_cfg.min_snr_valid,
            "ceiling_cv_percent": MAX_BRIDGE_GATE_CV_PERCENT,
            "ceiling_drift_percent": MAX_BRIDGE_GATE_DRIFT_PERCENT,
        }
        protocol_params = {
            "baseline_protocol": baseline_protocol,
            "protocol_version": proto_cfg.protocol_version,
            "baseline_type": baseline_type,
            "blocks_per_phase": blocks_per_phase,
            "max_blocks_per_phase": max_blocks,
            "min_samples": min_samples,
            "sample_interval_s": sample_interval_s,
            "min_duration_s": min_duration_s,
            "max_duration_s": max_duration_s,
            "max_cv_percent": max_cv_percent,
            "max_drift_percent": max_drift_percent,
            "capture_post": capture_post,
            "cooldown_s": cooldown_s,
            "curve_interval_s": curve_interval_s if record_curve else None,
            "gate_config": gate_config_dict,
        }
        active = _ActiveBridgeSession(
            session_id=session_id,
            profile_id=profile_id,
            source=source,
            workflow=workflow,
            pre_block_means=pre_means,
            start_reading=start_reading,
            recorder=recorder,
            baseline_protocol=baseline_protocol,
            protocol_version=proto_cfg.protocol_version,
            protocol_params=protocol_params,
            environment_mode=env_mode,
            gate_config=session_gate_cfg,
            gate_preset=session_gate_preset,
            execution_mode=execution_mode,
            web_server_active=web_server_active,
            ui_active=ui_active,
            started_at_utc=started_at_utc,
            pre_quiescence=quiescence.as_dict(),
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
            "protocol_version": proto_cfg.protocol_version,
            "protocol": protocol_params,
            "gate_config": gate_config_dict,
            "baseline_type": baseline_type,
            "execution_mode": execution_mode,
            "web_server_active": web_server_active,
            "ui_active": ui_active,
            "started_at_utc": started_at_utc,
            "pre_block_means": pre_means,
            "pre_median_w": round(float(median(pre_means)), 4) if pre_means else None,
            "quiescence": quiescence.as_dict(),
            "start_reading_j": start_reading.value_j,
        }

    def mark_phase(self, session_id: str, payload: dict[str, Any] | None = None) -> dict[str, Any] | None:
        """Record an immediate cumulative hardware counter checkpoint for a lifecycle phase transition."""
        opts = payload or {}
        raw_phase = opts.get("phase")
        if not raw_phase:
            raise ValueError("phase is required")
        phase = normalize_phase_name(str(raw_phase))
        event = str(opts.get("event") or "start").strip().lower()
        if event not in {"start", "end"}:
            raise ValueError("event must be 'start' or 'end'")
        metadata = opts.get("metadata")
        meta_dict = dict(metadata) if isinstance(metadata, dict) else {}

        with self._lock:
            active = self._sessions.get(session_id)
            if active is None:
                return None
            reading = active.source.read()
            wall_utc = _utc_now_iso()
            cp = PhaseCheckpoint(
                phase=phase,
                event=event,
                reading=reading,
                wall_time_utc=wall_utc,
                metadata=meta_dict,
            )
            active.checkpoints.append(cp)
            count = len(active.checkpoints)

        return {
            "session_id": session_id,
            "phase": phase.value,
            "event": event,
            "monotonic_s": reading.monotonic_s,
            "value_j": reading.value_j,
            "counter_id": reading.counter_id,
            "method": reading.method,
            "domain": reading.domain,
            "wall_time_utc": wall_utc,
            "checkpoint_count": count,
        }

    def finish_session(
        self,
        session_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        with self._lock:
            active = self._sessions.pop(session_id, None)
        if active is None:
            return None

        opts = payload or {}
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
        dual_budget = (
            propagate_dual_incremental_uncertainty(
                duration_s=duration_s,
                gross_standard_uncertainty_j=None,
                gross_qualified_for_gum=False,
                baseline_standard_uncertainty_w=snapshot.standard_uncertainty_w,
                baseline_qualified_for_gum=snapshot.standard_uncertainty_w is not None,
                gross_conservative_bound_j=None,
                baseline_conservative_bound_w=snapshot.conservative_bound_w,
                gross_unqualified_uncertainty_j=gross_u,
                independence_assumed=True,
            )
            if snapshot is not None
            else None
        )
        gross_semantics = "sensor_reported_unqualified" if gross_u is not None else "unavailable"
        gross_method = "counter_rss_unqualified" if gross_u is not None else "none"

        gross_q = (
            EnergyQuantity(
                gross_j,
                EnergyKind.MEASURED,
                end_reading.method,
                end_reading.domain,
                gross_u,
                uncertainty_semantics=gross_semantics,
                coverage_factor_k=None,
                qualified_for_gum=False,
                partial_gross_uncertainty_j=gross_u,
            )
            if duration_s > 0
            else None
        )
        if dual_budget is not None and dual_budget.standard_uncertainty_j is not None:
            inc_semantics = "gum_standard_k1"
        elif inc_u is not None:
            inc_semantics = "combined_unqualified_legacy_rss"
        elif gross_u is None and snapshot is not None and snapshot.uncertainty_w is not None:
            inc_semantics = "partial_baseline_only"
        elif gross_u is not None and (snapshot is None or snapshot.uncertainty_w is None):
            inc_semantics = "partial_gross_only"
        else:
            inc_semantics = "unavailable"
        inc_q = (
            EnergyQuantity(
                incremental_j,
                EnergyKind.DERIVED,
                "gross_minus_session_baseline",
                end_reading.domain,
                inc_u,
                uncertainty_semantics=inc_semantics,
                coverage_factor_k=1.0 if (dual_budget is not None and dual_budget.standard_uncertainty_j is not None) else None,
                qualified_for_gum=bool(dual_budget is not None and dual_budget.standard_uncertainty_j is not None),
                standard_uncertainty_j=dual_budget.standard_uncertainty_j if dual_budget else None,
                conservative_bound_j=dual_budget.conservative_bound_j if dual_budget else None,
                partial_baseline_standard_uncertainty_j=(
                    dual_budget.partial_baseline_standard_uncertainty_j if dual_budget else None
                ),
                partial_baseline_conservative_bound_j=(
                    dual_budget.partial_baseline_conservative_bound_j if dual_budget else None
                ),
                partial_gross_uncertainty_j=(
                    dual_budget.partial_gross_unqualified_uncertainty_j if dual_budget else None
                ),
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
            config=active.gate_config,
        )

        token_counts = opts.get("token_counts") if isinstance(opts.get("token_counts"), dict) else None
        ollama_durations = (
            opts.get("ollama_durations_s") if isinstance(opts.get("ollama_durations_s"), dict) else None
        )
        phase_breakdown = (
            aggregate_phase_breakdown(
                start_reading=active.start_reading,
                end_reading=end_reading,
                checkpoints=active.checkpoints,
                baseline=snapshot,
                baseline_analysis=analysis_evidence,
                gate_config=active.gate_config,
                token_counts=token_counts,
                ollama_durations_s=ollama_durations,
            )
            if active.checkpoints
            else None
        )

        post_quiescence = self._quiescence_probe.check(mode=active.environment_mode, sample_cpu_s=0.05)
        finished_at_utc = _utc_now_iso()

        actual_intervals = [
            float(s.actual_interval_s)
            for s in recorder_samples
            if s.actual_interval_s is not None
        ]
        sampling_stats = {
            "sample_count": len(recorder_samples),
            "requested_interval_s": (
                active.recorder.requested_interval_s if active.recorder is not None else None
            ),
            "actual_interval_min_s": (round(min(actual_intervals), 6) if actual_intervals else None),
            "actual_interval_median_s": (
                round(float(median(actual_intervals)), 6) if actual_intervals else None
            ),
            "actual_interval_max_s": (round(max(actual_intervals), 6) if actual_intervals else None),
            "recorder_errors": list(active.recorder.errors) if active.recorder is not None else [],
        }

        sample_rows = [
            {
                "seq": idx,
                "monotonic_s": s.monotonic_s,
                "timestamp_utc": s.timestamp_utc,
                "actual_interval_s": (
                    round(float(s.actual_interval_s), 6) if s.actual_interval_s is not None else None
                ),
                "requested_interval_s": s.requested_interval_s,
                "power_w": s.power_w,
                "counter_id": s.counter_end.counter_id if s.counter_end else end_reading.counter_id,
                "domain": s.counter_end.domain if s.counter_end else end_reading.domain,
                "method": s.counter_end.method if s.counter_end else end_reading.method,
            }
            for idx, s in enumerate(recorder_samples)
        ]

        return {
            "session_id": session_id,
            "method": end_reading.method,
            "domain": end_reading.domain,
            "counter_id": end_reading.counter_id,
            "duration_s": duration_s,
            "gross_energy_j": gross_j,
            "gross_uncertainty_j": gross_u,
            "gross_uncertainty_semantics": gross_semantics,
            "gross_uncertainty_coverage_k": None,
            "gross_uncertainty_qualified_for_gum": False,
            "gross_uncertainty_method": gross_method,
            "baseline_power_w": snapshot.power_w if snapshot else None,
            "baseline_uncertainty_w": snapshot.uncertainty_w if snapshot else None,
            "baseline_standard_uncertainty_w": snapshot.standard_uncertainty_w if snapshot else None,
            "baseline_standard_uncertainty_reason": (
                snapshot.standard_uncertainty_reason if snapshot else "baseline_unavailable"
            ),
            "baseline_conservative_bound_w": snapshot.conservative_bound_w if snapshot else None,
            "baseline_estimator_se_autocorrelation_accounted": (
                snapshot.estimator_se_autocorrelation_accounted if snapshot else False
            ),
            "baseline_stability": snapshot.stability if snapshot else "unavailable",
            "baseline_type": snapshot.baseline_type if snapshot else None,
            "baseline_energy_j": baseline_j,
            "incremental_energy_j": incremental_j,
            "incremental_uncertainty_j": inc_u,
            "incremental_uncertainty_budget": dual_budget.as_dict() if dual_budget else None,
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
            "gate_config": {
                "preset": active.gate_preset,
                "valid_max_cv_percent": active.gate_config.valid_max_cv_percent,
                "valid_max_drift_percent": active.gate_config.valid_max_drift_percent,
                "min_snr_valid": active.gate_config.min_snr_valid,
            },
            "protocol": active.protocol_params,
            "sampling_stats": sampling_stats,
            "provenance": {
                "acquisition_policy": "experiment_governed_only",
                "execution_mode": active.execution_mode,
                "web_server_active": active.web_server_active,
                "ui_active": active.ui_active,
                "environment_mode": active.environment_mode.value,
                "started_at_utc": active.started_at_utc,
                "finished_at_utc": finished_at_utc,
                "pre_quiescence": active.pre_quiescence,
                "post_quiescence": post_quiescence.as_dict(),
                "bridge_pid": os.getpid(),
            },
            "samples": sample_rows,
            "phase_breakdown": phase_breakdown.as_dict() if phase_breakdown is not None else None,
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


class _PayloadTooLargeError(ValueError):
    """Raised when an HTTP bridge request exceeds max_body_bytes."""


_LOOPBACK_ORIGIN_RE = re.compile(
    r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$",
    re.IGNORECASE,
)


def _origin_is_allowed(origin: str | None, extra_allowed: tuple[str, ...]) -> bool:
    if not origin:
        return False
    cleaned = origin.strip()
    if _LOOPBACK_ORIGIN_RE.fullmatch(cleaned):
        return True
    return cleaned in extra_allowed


def create_bridge_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    *,
    coordinator: BridgeCoordinator | None = None,
    allowed_origins: tuple[str, ...] | None = None,
    auth_token: str | None = None,
    max_body_bytes: int = 5 * 1024 * 1024,
) -> BridgeServer:
    """Create the localhost HTTP bridge server with allowlisted CORS, body cap, and optional Bearer auth."""
    coord = coordinator or BridgeCoordinator()
    env_origins = tuple(
        o.strip()
        for o in (os.environ.get("CASUALWATT_BRIDGE_ALLOWED_ORIGINS") or "").split(",")
        if o.strip()
    )
    extra_allowed_origins = tuple(allowed_origins) if allowed_origins is not None else env_origins
    expected_token = (
        auth_token if auth_token is not None else (os.environ.get("CASUALWATT_BRIDGE_TOKEN") or "").strip()
    ) or None
    body_limit = max(1024, int(max_body_bytes))

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            return  # silent stdout unless debugging

        def _resolve_allowed_origin(self) -> str | None:
            origin = self.headers.get("Origin")
            if origin and _origin_is_allowed(origin, extra_allowed_origins):
                return origin.strip()
            return None

        def _send_cors(self) -> None:
            allowed_origin = self._resolve_allowed_origin()
            if allowed_origin:
                self.send_header("Access-Control-Allow-Origin", allowed_origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header(
                    "Access-Control-Allow-Headers",
                    "Content-Type, Authorization, Access-Control-Request-Private-Network",
                )
                self.send_header("Access-Control-Allow-Private-Network", "true")

        def _check_auth(self) -> bool:
            if not expected_token:
                return True
            auth_header = (self.headers.get("Authorization") or "").strip()
            prefix = "Bearer "
            if not auth_header.startswith(prefix):
                return False
            provided = auth_header[len(prefix):].strip()
            return hmac.compare_digest(provided, expected_token)

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
            self.send_response(code)
            self._send_cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self) -> dict[str, Any]:
            raw_len = self.headers.get("Content-Length")
            if raw_len is None or raw_len == "":
                return {}
            try:
                length = int(raw_len)
            except ValueError as exc:
                raise ValueError("Invalid Content-Length header") from exc
            if length < 0:
                raise ValueError("Content-Length must be non-negative")
            if length > body_limit:
                raise _PayloadTooLargeError(
                    f"Request body exceeds maximum allowed size ({length} > {body_limit} bytes)"
                )
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            if not raw.strip():
                return {}
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                raise ValueError("JSON request body must be an object")
            return parsed

        def do_OPTIONS(self) -> None:  # noqa: N802
            if self.headers.get("Origin") and not self._resolve_allowed_origin():
                self.send_response(403)
                self.end_headers()
                return
            self.send_response(204)
            self._send_cors()
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            if path == "/health":
                with coord._lock:
                    active_sessions = len(coord._sessions)
                self._send_json(
                    200,
                    {
                        "status": "ok",
                        "service": "casualwatt-sensor-bridge",
                        "acquisition_policy": "experiment_governed_only",
                        "active_sessions": active_sessions,
                        "auth_required": bool(expected_token),
                    },
                )
                return
            if not self._check_auth():
                self._send_json(401, {"error": "Unauthorized: valid Bearer token required"})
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
            if not self._check_auth():
                self._send_json(401, {"error": "Unauthorized: valid Bearer token required"})
                return
            path = urlparse(self.path).path
            if path == "/session/begin":
                try:
                    body = self._read_json_body()
                    result = coord.begin_session(body)
                    self._send_json(200, result)
                except _PayloadTooLargeError as exc:
                    self._send_json(413, {"error": str(exc)})
                except Exception as exc:
                    self._send_json(400, {"error": f"{type(exc).__name__}: {exc}"})
                return

            if path == "/results":
                try:
                    body = self._read_json_body()
                    saved = coord.save_result_file(body)
                    self._send_json(201, saved)
                except _PayloadTooLargeError as exc:
                    self._send_json(413, {"error": str(exc)})
                except Exception as exc:
                    self._send_json(400, {"error": f"{type(exc).__name__}: {exc}"})
                return

            parts = [p for p in path.split("/") if p]
            if len(parts) == 3 and parts[0] == "session" and parts[2] == "mark":
                session_id = parts[1]
                try:
                    body = self._read_json_body()
                    result = coord.mark_phase(session_id, body)
                    if result is None:
                        self._send_json(404, {"error": f"session not found: {session_id}"})
                        return
                    self._send_json(200, result)
                except _PayloadTooLargeError as exc:
                    self._send_json(413, {"error": str(exc)})
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                except Exception as exc:
                    self._send_json(500, {"error": f"{type(exc).__name__}: {exc}"})
                return

            if len(parts) == 3 and parts[0] == "session" and parts[2] == "finish":
                session_id = parts[1]
                try:
                    body = self._read_json_body()
                    result = coord.finish_session(session_id, body)
                    if result is None:
                        self._send_json(404, {"error": f"session not found: {session_id}"})
                        return
                    self._send_json(200, result)
                except _PayloadTooLargeError as exc:
                    self._send_json(413, {"error": str(exc)})
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                except Exception as exc:
                    self._send_json(500, {"error": f"{type(exc).__name__}: {exc}"})
                return

            self._send_json(404, {"error": f"unknown POST endpoint: {path}"})

    return BridgeServer((host, port), _Handler)
