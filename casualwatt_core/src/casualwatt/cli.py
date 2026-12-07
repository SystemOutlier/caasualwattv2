"""Unified CasualWatt v2 CLI (probe, baseline-check, measure-ollama, measure-cmd, bridge, replay)."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from typing import Callable, Optional
from uuid import uuid4

from .attribution import SystemProcessTreeUsageObserver
from .bridge import create_bridge_server
from .domain import MeasurementStatus, WorkloadUsage, WorkloadUsageStatus
from .estimators import CloudEnergyOrchestrator, CloudEstimationRequest
from .evaluation.thesis_report import write_thesis_report_bundle
from .measurement import (
    CandidateSpec,
    ExperimentConfig,
    ExperimentTaskSpec,
    MeasurementRequest,
    MeasurementRunner,
    PairedExperimentOrchestrator,
    ValidationRule,
)
from .ports import EnergySource, WorkloadObserver
from .protocol import (
    AdaptiveBaselineWindowCollector,
    AdaptiveWindowConfig,
    BaselineProtocolConfig,
    CumulativeCounterPowerSampler,
    EnvironmentQuiescenceProbe,
    ExecutionEnvironmentMode,
    SessionBaselineAnalyzer,
)
from .providers import UnsupportedEnergyPlatform, create_energy_source, probe_capabilities
from .providers.errors import EnergySourceUnavailable
from .storage import CanonicalRunStore, RunManifest
from .workloads import OllamaBackend, SubprocessWorkloadAdapter


class _NoopObserver:
    def begin(self, workload_id: str) -> object:
        return workload_id

    def finish(self, observation: object) -> WorkloadUsage:
        del observation
        return WorkloadUsage(
            workload_cpu_s=None,
            system_busy_cpu_s=None,
            process_identity=None,
            provenance="noop-observer-v2",
            status=WorkloadUsageStatus.PROCESS_STATE_UNAVAILABLE,
            reasons=("process_observer_not_requested",),
        )


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _build_manifest(
    *,
    run_id: str,
    experiment_id: str,
    protocol_version: str,
    source: EnergySource,
    configuration: dict[str, object],
) -> RunManifest:
    return RunManifest(
        run_id=run_id,
        experiment_id=experiment_id,
        protocol_version=protocol_version,
        created_at_utc=_utc_now(),
        software_commit="casualwatt-v2",
        host_fingerprint="caller-supplied",
        platform=type(source).__name__,
        platform_version=sys.platform,
        source={
            "method": getattr(source, "method", "unknown"),
            "domain": getattr(source, "domain", "unknown"),
            "counter_id": getattr(source, "counter_id", "unknown"),
        },
        hardware={},
        configuration=configuration,
    )


def _build_baseline_factory(
    *,
    run_id: str,
    blocks: int,
    max_blocks: int,
    min_samples: int,
    min_duration: float,
    max_duration: float,
    sample_interval: float,
    max_cv: float,
    max_drift: float,
    drift_floor: float,
    baseline_type: str = "system_idle",
    capture_post_phase: bool = True,
    cooldown_s: float = 0.0,
) -> Callable[[MeasurementRequest, EnergySource], object]:
    proto = BaselineProtocolConfig(
        protocol_version="baseline-v2" if capture_post_phase else "baseline-legacy-v1",
        min_samples_per_window=min_samples,
        min_window_duration_s=min_duration,
        max_cv_percent=max_cv,
        max_pre_post_drift_percent=max_drift,
        relative_drift_floor_w=drift_floor,
        baseline_type=baseline_type,
    )
    acq = AdaptiveWindowConfig(
        min_duration_s=min_duration,
        max_duration_s=max_duration,
        sample_interval_s=sample_interval,
        min_samples=min_samples,
        stability_tail_samples=min(min_samples, 3),
        max_tail_cv_percent=max_cv,
    )

    from .protocol.session import BaselineSessionWorkflow

    def _factory(request: MeasurementRequest, source: EnergySource) -> BaselineSessionWorkflow:
        sampler = CumulativeCounterPowerSampler(source, minimum_interval_s=sample_interval)
        collector = AdaptiveBaselineWindowCollector(sampler, acq)
        analyzer = SessionBaselineAnalyzer(proto)
        return BaselineSessionWorkflow(
            session_id=request.session_id,
            profile_id=f"profile-{run_id}",
            method=getattr(source, "method", "unknown"),
            domain=getattr(source, "domain", "unknown"),
            collector=collector,
            analyzer=analyzer,
            blocks_per_phase=blocks,
            max_blocks_per_phase=max_blocks,
            capture_post_phase=capture_post_phase,
            cooldown_s=cooldown_s,
        )

    return _factory


def _add_baseline_flags(p: argparse.ArgumentParser) -> None:
    group = p.add_mutually_exclusive_group()
    group.add_argument("--baseline", dest="baseline", action="store_true", default=True)
    group.add_argument("--no-baseline", dest="baseline", action="store_false")
    p.add_argument(
        "--baseline-protocol",
        default="baseline-v2",
        choices=("baseline-v2", "baseline-legacy-v1", "p1.3"),
        help="Scientific baseline protocol preset (baseline-v2 3s+ pre/post, or p1.3/baseline-legacy-v1 3x30s)",
    )
    p.add_argument("--baseline-type", default="system_idle", choices=("system_idle", "resident_floor"))
    p.add_argument("--baseline-blocks", type=int, default=3)
    p.add_argument("--baseline-max-blocks", type=int, default=8)
    p.add_argument("--baseline-min-samples", type=int, default=None)
    p.add_argument("--baseline-min-duration", type=float, default=None)
    p.add_argument("--baseline-max-duration", type=float, default=None)
    p.add_argument("--baseline-sample-interval", type=float, default=None)
    p.add_argument("--baseline-max-cv", type=float, default=10.0)
    p.add_argument("--baseline-max-drift", type=float, default=15.0)
    p.add_argument("--baseline-drift-floor", type=float, default=1.0)
    p.add_argument("--cooldown", type=float, default=0.0)
    p.add_argument(
        "--execution-mode",
        default="benchmark_headless",
        choices=("benchmark_headless", "live_interactive"),
    )
    p.add_argument(
        "--web-server-active",
        action="store_true",
        default=False,
        help="Declare explicitly if the Express web server is running on the same host during benchmark execution",
    )


def _resolve_cli_baseline_params(args: argparse.Namespace) -> dict[str, object]:
    from .bridge.http_server import resolve_baseline_protocol_defaults

    defaults = resolve_baseline_protocol_defaults(args.baseline_protocol)
    min_dur = (
        float(args.baseline_min_duration)
        if args.baseline_min_duration is not None
        else float(defaults["min_duration_s"])
    )
    max_dur = (
        float(args.baseline_max_duration)
        if args.baseline_max_duration is not None
        else max(min_dur, float(defaults["max_duration_s"]))
    )
    min_samples = (
        int(args.baseline_min_samples)
        if args.baseline_min_samples is not None
        else int(defaults["min_samples"])
    )
    sample_interval = (
        float(args.baseline_sample_interval)
        if args.baseline_sample_interval is not None
        else float(defaults["sample_interval_s"])
    )
    return {
        "protocol_version": str(defaults["protocol_version"]),
        "capture_post_phase": bool(defaults["capture_post"]),
        "blocks": int(args.baseline_blocks),
        "max_blocks": max(int(args.baseline_blocks), int(args.baseline_max_blocks)),
        "min_samples": min_samples,
        "min_duration": min_dur,
        "max_duration": max_dur,
        "sample_interval": sample_interval,
        "max_cv": float(args.baseline_max_cv),
        "max_drift": float(args.baseline_max_drift),
        "drift_floor": float(args.baseline_drift_floor),
        "baseline_type": str(args.baseline_type),
        "cooldown_s": float(args.cooldown),
    }


def main(
    argv: Optional[list[str]] = None,
    *,
    source_factory: Callable[[], EnergySource] | None = None,
    observer: WorkloadObserver | None = None,
    inference: OllamaBackend | None = None,
    store: CanonicalRunStore | None = None,
) -> int:
    parser = argparse.ArgumentParser(prog="casualwatt", description="CasualWatt v2 Energy Metrology CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_probe = sub.add_parser("probe", help="Inspect CPU/GPU energy counter capability matrix")
    p_probe.add_argument("--platform", default=None)

    p_base = sub.add_parser("baseline-check", help="Run non-destructive OS quiescence audit")
    p_base.add_argument("--mode", default="quiet_lab", choices=("quiet_lab", "real_world"))

    p_ollama = sub.add_parser("measure-ollama", help="Measure one bounded Ollama inference")
    p_ollama.add_argument("--model", required=True)
    p_ollama.add_argument("--prompt", required=True)
    p_ollama.add_argument("--run-id", default=None)
    p_ollama.add_argument("--session-id", default=None)
    p_ollama.add_argument("--workload-id", default=None)
    p_ollama.add_argument("--experiment-id", default="casualwatt-v2-ollama")
    p_ollama.add_argument("--output-dir", default="casualwatt_v2_runs")
    p_ollama.add_argument("--temperature", type=float, default=0.0)
    p_ollama.add_argument("--num-predict", type=int, default=160)
    p_ollama.add_argument("--timeout", type=float, default=120.0)
    p_ollama.add_argument("--ollama-host", default=None)
    p_ollama.add_argument("--platform", default=None)
    _add_baseline_flags(p_ollama)

    p_cmd = sub.add_parser("measure-cmd", help="Measure an external CLI command/script as black-box")
    p_cmd.add_argument("cmd", nargs=argparse.REMAINDER, help="Command to run (e.g. -- python tool.py)")
    p_cmd.add_argument("--run-id", default=None)
    p_cmd.add_argument("--session-id", default=None)
    p_cmd.add_argument("--workload-id", default=None)
    p_cmd.add_argument("--experiment-id", default="casualwatt-v2-cmd")
    p_cmd.add_argument("--output-dir", default="casualwatt_v2_runs")
    p_cmd.add_argument("--platform", default=None)
    p_cmd.add_argument("--observer", default="process-tree", choices=("none", "process-tree"))
    _add_baseline_flags(p_cmd)

    p_bridge = sub.add_parser("bridge", help="Start optional localhost HTTP Sensor Bridge for Web UI")
    p_bridge.add_argument("--host", default="127.0.0.1")
    p_bridge.add_argument("--port", type=int, default=8765)

    p_replay = sub.add_parser("replay", help="Verify hash chain and recalculate stored run arithmetic")
    p_replay.add_argument("--output-dir", default="casualwatt_v2_runs")
    p_replay.add_argument("--run-id", required=True)
    p_replay.add_argument("--result-id", required=True)

    p_exp = sub.add_parser("experiment", help="Run paired multi-run experiment from a JSON spec file")
    p_exp.add_argument("--spec", required=True, help="Path to JSON experiment schema/spec file")
    p_exp.add_argument("--output-dir", default="casualwatt_v2_runs")
    p_exp.add_argument("--platform", default=None)
    _add_baseline_flags(p_exp)

    p_cloud = sub.add_parser(
        "cloud-estimate",
        help="Run unified Tier 1-5 cloud energy estimation (JSON output to stdout)",
    )
    p_cloud.add_argument("--provider", default="openai")
    p_cloud.add_argument("--model", required=False, default="")
    p_cloud.add_argument("--prompt-tokens", type=int, default=0)
    p_cloud.add_argument("--completion-tokens", type=int, default=0)
    p_cloud.add_argument("--duration-s", type=float, default=None)
    p_cloud.add_argument("--gpu", default=None)
    p_cloud.add_argument("--batch-size", type=int, default=1)
    p_cloud.add_argument("--tp", type=int, default=None)
    p_cloud.add_argument("--dtype-bytes", type=float, default=None)
    p_cloud.add_argument("--pue", type=float, default=None)
    p_cloud.add_argument("--zone", default="WOR")
    p_cloud.add_argument(
        "--stdin-json",
        action="store_true",
        default=False,
        help="Read request payload JSON from stdin instead of CLI flags",
    )

    p_trep = sub.add_parser(
        "thesis-report",
        help="Merge 1..N multi-environment campaign JSONs into LaTeX, Markdown, HTML, and lossless phases CSV",
    )
    p_trep.add_argument("inputs", nargs="+", help="One or more campaign JSON paths (Windows EMI, Linux RAPL, Colab T4)")
    p_trep.add_argument("--output-dir", default="thesis_results")
    p_trep.add_argument("--stem", default="thesis_multi_env")

    args = parser.parse_args(argv)

    if args.command == "probe":
        caps = probe_capabilities(platform_name=args.platform)
        print(json.dumps({k: v.as_dict() for k, v in caps.items()}, indent=2))
        return 0

    if args.command == "baseline-check":
        report = EnvironmentQuiescenceProbe().check(mode=ExecutionEnvironmentMode(args.mode))
        print(json.dumps(report.as_dict(), indent=2))
        return 0 if report.quiet_ready else 2

    if args.command == "bridge":
        server = create_bridge_server(host=args.host, port=args.port)
        print(f"CasualWatt Sensor Bridge listening on http://{args.host}:{args.port}")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            server.shutdown()
        return 0

    if args.command == "replay":
        run_store = store or CanonicalRunStore(args.output_dir)
        out = run_store.replay_measurement(args.run_id, args.result_id)
        print(json.dumps(out, indent=2))
        return 0

    if args.command == "cloud-estimate":
        payload: dict[str, object] = {}
        if args.stdin_json:
            raw_stdin = sys.stdin.read().strip()
            if raw_stdin:
                payload = dict(json.loads(raw_stdin))
        model_name = str(payload.get("model") or payload.get("model_name") or args.model or "").strip()
        if not model_name:
            print(json.dumps({"status": "UNAVAILABLE", "tier": "tier_5_unavailable", "unavailable_reason": "model_name_required"}))
            return 0
        duration_raw = payload.get("duration_s", args.duration_s)
        duration_s = float(duration_raw) if duration_raw is not None else None
        prompt_raw = payload.get("prompt_tokens", args.prompt_tokens)
        completion_raw = payload.get("completion_tokens", args.completion_tokens)
        batch_raw = payload.get("batch_size", args.batch_size)
        req = CloudEstimationRequest(
            provider=str(payload.get("provider") or args.provider),
            model_name=model_name,
            prompt_tokens=int(prompt_raw) if prompt_raw is not None else 0,
            completion_tokens=int(completion_raw) if completion_raw is not None else 0,
            duration_s=duration_s,
            gpu_id=(str(payload["gpu_id"]) if payload.get("gpu_id") else args.gpu),
            batch_size=int(batch_raw) if batch_raw is not None else 1,
            tp_override=(int(payload["tp"]) if payload.get("tp") is not None else args.tp),
            dtype_bytes_override=(float(payload["dtype_bytes"]) if payload.get("dtype_bytes") is not None else args.dtype_bytes),
            pue_override=(float(payload["pue"]) if payload.get("pue") is not None else args.pue),
            electricity_mix_zone=str(payload.get("electricity_mix_zone") or args.zone or "WOR"),
        )
        res = CloudEnergyOrchestrator().estimate(req)
        print(json.dumps(res.to_dict(), indent=2))
        return 0

    if args.command == "thesis-report":
        campaigns = [json.loads(Path(p).read_text(encoding="utf-8")) for p in args.inputs]
        written = write_thesis_report_bundle(campaigns, Path(args.output_dir), stem=args.stem)
        print(json.dumps({k: str(v) for k, v in written.items()}, indent=2))
        return 0

    if args.command == "experiment":
        spec_data = json.loads(Path(args.spec).read_text(encoding="utf-8"))
        exp_id = str(spec_data.get("experiment_id") or f"exp-{uuid4().hex[:8]}")
        candidates = tuple(
            CandidateSpec(
                candidate_id=str(c["candidate_id"]),
                label=str(c.get("label") or c["candidate_id"]),
                backend_type=str(c.get("backend_type") or "ollama"),
                model=c.get("model"),
                command=tuple(c.get("command") or ()),
                configuration=dict(c.get("configuration") or {}),
            )
            for c in spec_data["candidates"]
        )
        tasks = tuple(
            ExperimentTaskSpec(
                task_id=str(t["task_id"]),
                prompt=str(t["prompt"]),
                category=str(t.get("category") or "general"),
                validation_rule=ValidationRule(**(t.get("validation_rule") or {})),
                metadata=dict(t.get("metadata") or {}),
            )
            for t in spec_data["tasks"]
        )
        cfg = ExperimentConfig(
            experiment_id=exp_id,
            candidates=candidates,
            tasks=tasks,
            replicates=int(spec_data.get("replicates") or 2),
            warmup_runs=int(spec_data.get("warmup_runs") or 1),
            include_isolated_cold_load=bool(spec_data.get("include_isolated_cold_load", False)),
            cooldown_s=float(spec_data.get("cooldown_s") or 0.0),
            seed=int(spec_data.get("seed") or 20261202),
            energy_basis=str(spec_data.get("energy_basis") or "incremental_energy"),
            output_dir=args.output_dir,
        )
        factory = source_factory or (lambda: create_energy_source(platform_name=args.platform))
        b_params = _resolve_cli_baseline_params(args) if args.baseline else None
        b_factory = (
            _build_baseline_factory(
                run_id=exp_id,
                blocks=int(b_params["blocks"]),
                max_blocks=int(b_params["max_blocks"]),
                min_samples=int(b_params["min_samples"]),
                min_duration=float(b_params["min_duration"]),
                max_duration=float(b_params["max_duration"]),
                sample_interval=float(b_params["sample_interval"]),
                max_cv=float(b_params["max_cv"]),
                max_drift=float(b_params["max_drift"]),
                drift_floor=float(b_params["drift_floor"]),
                baseline_type=str(b_params["baseline_type"]),
                capture_post_phase=bool(b_params["capture_post_phase"]),
                cooldown_s=float(b_params["cooldown_s"]),
            )
            if b_params is not None
            else None
        )
        orch = PairedExperimentOrchestrator(
            observer=observer or _NoopObserver(),
            source_factory=factory,
            baseline_session_factory=b_factory,
        )
        summary = orch.run(cfg)
        summary_dict = summary.as_dict()
        summary_dict["operational_provenance"] = {
            "execution_mode": args.execution_mode,
            "web_server_active": bool(args.web_server_active),
            "baseline_protocol": b_params["protocol_version"] if b_params else "disabled",
            "baseline_params": b_params,
            "recorded_at_utc": _utc_now(),
        }
        Path(summary.summary_path).write_text(json.dumps(summary_dict, indent=2), encoding="utf-8")
        print(json.dumps(summary_dict, indent=2))
        return 0

    run_id = args.run_id or f"run-{uuid4().hex[:12]}"
    session_id = args.session_id or f"session-{uuid4().hex[:12]}"
    workload_id = args.workload_id or f"workload-{uuid4().hex[:12]}"

    factory = source_factory or (lambda: create_energy_source(platform_name=args.platform))
    try:
        source = factory()
    except (UnsupportedEnergyPlatform, EnergySourceUnavailable) as exc:
        print(f"casualwatt: energy source unavailable: {exc}", file=sys.stderr)
        return 2

    run_store = store or CanonicalRunStore(args.output_dir)
    b_params = _resolve_cli_baseline_params(args) if args.baseline else None
    baseline_factory = (
        _build_baseline_factory(
            run_id=run_id,
            blocks=int(b_params["blocks"]),
            max_blocks=int(b_params["max_blocks"]),
            min_samples=int(b_params["min_samples"]),
            min_duration=float(b_params["min_duration"]),
            max_duration=float(b_params["max_duration"]),
            sample_interval=float(b_params["sample_interval"]),
            max_cv=float(b_params["max_cv"]),
            max_drift=float(b_params["max_drift"]),
            drift_floor=float(b_params["drift_floor"]),
            baseline_type=str(b_params["baseline_type"]),
            capture_post_phase=bool(b_params["capture_post_phase"]),
            cooldown_s=float(b_params["cooldown_s"]),
        )
        if b_params is not None
        else None
    )
    operational_meta = {
        "execution_mode": args.execution_mode,
        "web_server_active": bool(args.web_server_active),
        "baseline_protocol": b_params["protocol_version"] if b_params else "disabled",
        "baseline_min_duration_s": b_params["min_duration"] if b_params else None,
        "recorded_at_utc": _utc_now(),
    }

    if args.command == "measure-ollama":
        backend = inference or OllamaBackend(host=args.ollama_host, timeout_s=args.timeout)
        req = MeasurementRequest(
            workload_id=workload_id,
            method=getattr(source, "method", "unknown"),
            domain=getattr(source, "domain", "unknown"),
            session_id=session_id,
            result_id=f"result-{uuid4().hex[:12]}",
            run_id=run_id,
            metadata=operational_meta,
            configuration={
                "model": args.model,
                "temperature": args.temperature,
                "num_predict": args.num_predict,
                **operational_meta,
            },
        )
        runner = MeasurementRunner(
            observer=observer or _NoopObserver(),
            source_factory=lambda: source,
            baseline_session_factory=baseline_factory,
        )
        result = runner.run(
            req,
            prepare=lambda: None,
            start=lambda: None,
            completion=lambda: backend.run(
                model=args.model,
                prompt=args.prompt,
                temperature=args.temperature,
                num_predict=args.num_predict,
            ),
            cleanup=lambda: None,
        )
        manifest = _build_manifest(
            run_id=run_id,
            experiment_id=args.experiment_id,
            protocol_version=req.protocol_version,
            source=source,
            configuration=dict(req.configuration),
        )
    else:
        cmd_tokens = [tok for tok in args.cmd if tok != "--"]
        if not cmd_tokens:
            print("casualwatt: measure-cmd requires a command after --", file=sys.stderr)
            return 1
        adapter = SubprocessWorkloadAdapter(cmd_tokens)
        used_observer = observer or (
            SystemProcessTreeUsageObserver(root_pid=lambda _wid: adapter.current_pid)
            if args.observer == "process-tree"
            else _NoopObserver()
        )
        req = MeasurementRequest(
            workload_id=workload_id,
            method=getattr(source, "method", "unknown"),
            domain=getattr(source, "domain", "unknown"),
            session_id=session_id,
            result_id=f"result-{uuid4().hex[:12]}",
            run_id=run_id,
            metadata=operational_meta,
            configuration={"command": cmd_tokens, **operational_meta},
        )
        runner = MeasurementRunner(
            observer=used_observer,
            source_factory=lambda: source,
            baseline_session_factory=baseline_factory,
        )
        result = runner.run(
            req,
            prepare=adapter.prepare,
            start=adapter.start,
            completion=adapter.complete,
            cleanup=adapter.cleanup,
        )
        manifest = _build_manifest(
            run_id=run_id,
            experiment_id=args.experiment_id,
            protocol_version=req.protocol_version,
            source=source,
            configuration=dict(req.configuration),
        )

    run_store.create_run(manifest)
    run_store.append_result(result)
    csv_text = run_store.export_csv(run_id)
    csv_path = Path(args.output_dir) / run_id / "result.csv"
    csv_path.write_text(csv_text, encoding="utf-8")
    verdict = result.quality.verdict.value if result.quality else "unknown"
    gross = "n/a" if result.gross_energy is None else f"{result.gross_energy.joules:.6f}"
    inc = "n/a" if result.incremental_energy is None else f"{result.incremental_energy.joules:.6f}"
    print(f"casualwatt: status={result.status.value} verdict={verdict} gross_j={gross} inc_j={inc} csv={csv_path}")
    return 0 if result.status != MeasurementStatus.WORKLOAD_FAILED else 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
